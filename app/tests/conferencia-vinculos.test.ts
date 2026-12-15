/**
 * Conferência dos vínculos dos materiais (Karina 2026-12-14, section 6): the admin page /admin/vinculos, its five
 * actions, the dashboard tile, the old Revalida Up route and the import detail section. Pure logic is tested directly;
 * the rest is checked on the source (the screens need a signed-in browser session — see the browser check of the build).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  EXCEPTION_STATUSES,
  ISSUES,
  LINK_RESOURCES,
  PAGE_SIZE,
  RESOURCES,
  RPC_ERROR_CODES,
  STATUSES,
  buildQuery,
  cleanText,
  filterRows,
  parseFilters,
  rpcErrorCode,
  siteHrefOf,
  summarize,
  targetOf,
  technicalPendingCount,
  toCheckRow,
  toRowView,
  topicIndicationsFrom,
  indicationPending,
  totalOf,
  type CheckRow,
} from "@/lib/vinculos-materiais";

const ROOT = process.cwd();
// Line endings normalised: git may check files out with CRLF on Windows.
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8").split("\r\n").join("\n");
/** The code without its comments (the comments explain the rules, so they name the things the rules forbid). */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/ \/\/ .*$/gm, "");
const locale = (l: "pt-BR" | "en") => JSON.parse(read(`src/locales/admin/${l}.json`)) as Record<string, unknown>;
const PT = locale("pt-BR");
const EN = locale("en");

function at(tree: Record<string, unknown>, key: string): unknown {
  return key.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), tree);
}
function flatten(o: unknown, prefix = ""): Record<string, string> {
  if (typeof o === "string") return { [prefix]: o };
  if (!o || typeof o !== "object") return {};
  return Object.assign({}, ...Object.entries(o as Record<string, unknown>).map(([k, v]) => flatten(v, prefix ? `${prefix}.${k}` : k)));
}
const placeholders = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(",");

const FILES = {
  actions: "src/actions/vinculos-materiais.ts",
  page: "src/app/admin/vinculos/page.tsx",
  client: "src/app/admin/vinculos/vinculos-client.tsx",
  dialog: "src/app/admin/vinculos/acao-dialog.tsx",
  filters: "src/app/admin/vinculos/filtros-vinculos.tsx",
  history: "src/app/admin/vinculos/historico-vinculos.tsx",
  indications: "src/app/admin/vinculos/indicacoes-revisao.tsx",
  badge: "src/components/admin/material-status-badge.tsx",
  importClient: "src/app/admin/importar/[id]/vinculos-importacao-client.tsx",
  importServer: "src/app/admin/importar/[id]/vinculos-importacao.tsx",
  lib: "src/lib/vinculos-materiais.ts",
  libServer: "src/lib/vinculos-materiais-server.ts",
};

// ── fixtures ──────────────────────────────────────────────────────────────────────────────────────────────────

const topic = (id: number, name = `Tema ${id}`, specialty_id = 1, specialty = "Cardiologia") => ({ link_id: id * 10, topic_id: id, topic: name, specialty, specialty_id });
function row(o: Partial<CheckRow>): CheckRow {
  return {
    direction: "material", resource_type: "resumo", material_id: 1, title: "Material", container: null, slug: "material", specialty_id: 1,
    specialty: "Cardiologia", group_id: null, status: "aguardando_vinculacao", topics: [], exception: null, link_id: null, issue: null, page_id: 1, ...o,
  };
}
const ROWS: CheckRow[] = [
  row({ material_id: 1, title: "Arritmias", status: "vinculado", topics: [topic(7, "Arritmias")], page_id: 1 }),
  row({ material_id: 2, title: "Angina", status: "aguardando_vinculacao", page_id: 2 }),
  row({ material_id: 3, title: "Osteoartrite", status: "sem_tema", specialty_id: 12, specialty: "Reumatologia", exception: { status: "sem_tema", justification: "j", updated_at: null, updated_by: null }, page_id: 3 }),
  row({ resource_type: "medvoice", material_id: 4, title: "Oftalmologia", container: "Oftalmologia MedVoice", status: "excecao_intencional", exception: { status: "excecao_intencional", justification: "j", updated_at: null, updated_by: null }, page_id: 40 }),
  row({ resource_type: "flashcards", material_id: 50, title: "Grupo A", container: "Deck", group_id: 50, status: "vinculado", topics: [topic(8, "Angina")], page_id: 5 }),
  row({ resource_type: "audiocard", material_id: 60, title: "Aula A", container: "AudioCards", group_id: 50, status: "vinculado", topics: [topic(8, "Angina")], page_id: 6 }),
  row({ resource_type: "audiocard", material_id: 61, title: "Aula sem grupo", container: "AudioCards", group_id: null, status: "aguardando_vinculacao", page_id: 6 }),
  row({ direction: "vinculo", resource_type: "revalida_up", material_id: 9, title: "Página despublicada", status: "vinculo_inconsistente", topics: [topic(7, "Arritmias")], link_id: 70, issue: "material_nao_publicado", page_id: 9 }),
];

// ── pure logic ────────────────────────────────────────────────────────────────────────────────────────────────

describe("the check's vocabulary and logic", () => {
  it("summarises per resource: published, each situation, inconsistent links apart", () => {
    const s = summarize(ROWS);
    assert.equal(s.resumo.published, 3);
    assert.deepEqual([s.resumo.vinculado, s.resumo.aguardando_vinculacao, s.resumo.sem_tema], [1, 1, 1]);
    assert.equal(s.medvoice.excecao_intencional, 1);
    assert.equal(s.audiocard.published, 2);
    assert.equal(s.audiocard.aguardando_vinculacao, 1);
    assert.equal(s.revalida_up.published, 0, "an inconsistent link is not a published material");
    assert.equal(s.revalida_up.inconsistent, 1);
    const all = totalOf(s);
    assert.equal(all.published, 7);
    assert.equal(technicalPendingCount(all), 3, "waiting for a link (2) + inconsistent (1); decisions and exceptions are not technical");
  });

  it("opens on what is NOT linked, and on everything once a topic is chosen", () => {
    const f = parseFilters({});
    assert.equal(f.situacao, "nao_vinculados");
    const open = filterRows(ROWS, f, null);
    assert.ok(open.every((r) => r.status !== "vinculado"));
    assert.equal(open.length, 5);
    // technical pending items come first, then decisions, then intentional exceptions
    assert.deepEqual(open.slice(0, 3).map((r) => r.status), ["aguardando_vinculacao", "aguardando_vinculacao", "vinculo_inconsistente"]);
    assert.equal(open[open.length - 1].status, "excecao_intencional");
    assert.equal(parseFilters({ tema: "8" }).situacao, "todos");
    assert.equal(parseFilters({ situacao: "todos" }).situacao, "todos");
    assert.equal(filterRows(ROWS, parseFilters({ situacao: "todos" }), null).length, ROWS.length);
  });

  it("filters by resource, specialty, topic (materials whose topics include it) and import pages", () => {
    assert.equal(filterRows(ROWS, parseFilters({ recurso: "audiocard" }), null).length, 1);
    assert.equal(filterRows(ROWS, parseFilters({ especialidade: "12" }), null).map((r) => r.material_id).join(), "3");
    assert.deepEqual(filterRows(ROWS, parseFilters({ tema: "8" }), null).map((r) => r.resource_type).sort(), ["audiocard", "flashcards"]);
    assert.deepEqual(filterRows(ROWS, parseFilters({ tema: "7", especialidade: "12" }), null).map((r) => r.material_id).sort(), [1, 9], "with a topic chosen the specialty only scopes the topic list");
    assert.deepEqual(filterRows(ROWS, parseFilters({}), new Set([2, 40])).map((r) => r.material_id).sort(), [2, 4]);
  });

  it("reads any URL without failing, and writes only what is not the default", () => {
    const f = parseFilters({ recurso: ["flashcards", "x"], especialidade: "abc", tema: "-3", situacao: "nada", pg: "0", historico: "resumo:abc" });
    assert.equal(f.recurso, "flashcards");
    assert.equal(f.especialidade, null);
    assert.equal(f.tema, null);
    assert.equal(f.situacao, "nao_vinculados");
    assert.equal(f.pg, 1);
    assert.equal(f.historico, null);
    assert.equal(buildQuery(parseFilters({})), "");
    const q = parseFilters({ recurso: "medvoice", situacao: "sem_tema", importacao: "12", pg: "2", historico: "medvoice:55" });
    assert.deepEqual(parseFilters(Object.fromEntries(new URLSearchParams(buildQuery(q)))), q);
    assert.ok(PAGE_SIZE >= 25);
  });

  it("an AudioCard acts on its Flashcards group; without a group there is nothing to act on", () => {
    assert.deepEqual(targetOf(ROWS[5]), { resourceType: "flashcards", materialId: 50 });
    assert.equal(targetOf(ROWS[6]), null);
    assert.deepEqual(targetOf(ROWS[1]), { resourceType: "resumo", materialId: 2 });
    const view = toRowView(ROWS[5], { specialtySlugById: new Map([[1, "cardiologia"]]), groupTitleById: new Map([[50, "Grupo A"]]) });
    assert.equal(view.groupTitle, "Grupo A");
    assert.deepEqual(view.target, { resourceType: "flashcards", materialId: 50 });
  });

  it("links to the member site by specialty slug (lesson and group deep links), never for an inconsistent link", () => {
    assert.equal(siteHrefOf(ROWS[1], "cardiologia"), "/app/cardiologia/material");
    assert.equal(siteHrefOf(ROWS[4], "cardiologia"), "/app/cardiologia/material?grupo=50");
    assert.equal(siteHrefOf(ROWS[3], "outros"), "/app/outros/material?s=4");
    assert.equal(siteHrefOf(ROWS[7], "cardiologia"), null);
    assert.equal(siteHrefOf(ROWS[1], null), null);
  });

  it("recognises the database's error codes inside whatever an error carries", () => {
    for (const code of RPC_ERROR_CODES) {
      assert.equal(rpcErrorCode({ message: code, code: "P0001" }), code);
      assert.equal(rpcErrorCode(`error: ${code}`), code);
    }
    assert.equal(rpcErrorCode({ message: "connection reset" }), null);
    assert.equal(rpcErrorCode(null), null);
  });

  it("normalises a raw view row and rejects what is outside the vocabulary", () => {
    const ok = toCheckRow({ direction: "material", resource_type: "audiocard", material_id: "1656", status: "vinculado", topics: [{ link_id: 439, topic_id: "103", topic: "A", specialty: "B", specialty_id: 18 }], exception: null, page_id: 90248, group_id: 170 });
    assert.equal(ok?.material_id, 1656);
    assert.equal(ok?.topics[0].topic_id, 103);
    assert.equal(toCheckRow({ direction: "material", resource_type: "formula", status: "vinculado" }), null);
    assert.equal(toCheckRow({ direction: "material", resource_type: "resumo", status: "inventado" }), null);
  });

  it("texts are trimmed and capped; ids are positive integers", () => {
    assert.equal(cleanText("  motivo  "), "motivo");
    assert.equal(cleanText("x".repeat(2001)), null);
    assert.equal(cleanText(5), null);
    assert.equal(cleanText(undefined), null);
  });
});

// ── the five actions ──────────────────────────────────────────────────────────────────────────────────────────

describe("the actions", () => {
  const src = stripComments(read(FILES.actions));
  const exported = [...src.matchAll(/export async function (\w+)\(/g)].map((m) => m[1]);
  const bodyOf = (fn: string) => {
    const i = src.indexOf(`export async function ${fn}(`);
    const next = src.indexOf("\nexport async function ", i + 10);
    return src.slice(i, next < 0 ? undefined : next);
  };

  it("are exactly the seven, each calling exactly its own database function", () => {
    const expected: Record<string, string> = {
      createMaterialLink: "material_link_create",
      moveMaterialLink: "material_link_move",
      removeMaterialLink: "material_link_delete",
      setMaterialException: "material_exception_set",
      clearMaterialException: "material_exception_clear",
      setReviewIndication: "review_indication_set",
      clearReviewIndication: "review_indication_clear",
    };
    assert.deepEqual([...exported].sort(), Object.keys(expected).sort());
    for (const [fn, rpc] of Object.entries(expected)) {
      const calls = [...bodyOf(fn).matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1]);
      assert.deepEqual(calls, [rpc], fn);
    }
    const all = [...src.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1]);
    assert.equal(all.length, 7, "no other database call");
  });

  it("re-check the content role (super_admin, content_admin) before anything, in every action", () => {
    assert.match(src, /const CONTENT_ROLES = \["super_admin", "content_admin"\];/);
    for (const fn of exported) {
      const body = bodyOf(fn);
      const gate = body.indexOf("await requireContentEditor()");
      assert.ok(gate > 0, `${fn} has no role check`);
      assert.ok(gate < body.indexOf(".rpc("), `${fn} checks the role after the call`);
      assert.match(body, /if \(!actor\) return forbidden;/, fn);
      assert.match(body, /p_actor: actor/, `${fn} must pass the signed-in user as the actor`);
    }
    assert.match(src, /auth\.getUser\(\)/, "the user is validated with Supabase Auth, not read from the request");
  });

  it("never write topic_content or the exception table themselves", () => {
    assert.doesNotMatch(src, /topic_content/);
    assert.doesNotMatch(src, /material_link_exceptions|material_link_history/);
    assert.doesNotMatch(src, /\.(insert|upsert|update|delete)\(/);
    assert.doesNotMatch(src, /\.from\(\s*"topics"/, "the topic comes from the person's choice, never looked up from a name");
  });

  it("return a discriminated value and never throw to the client", () => {
    assert.doesNotMatch(src, /\bthrow\b/);
    for (const fn of exported) {
      const body = bodyOf(fn);
      assert.match(body, /catch \{\s*return \{ ok: false, error: "failed" \};/, fn);
    }
    assert.match(src, /revalidatePath\("\/admin\/vinculos"\)/);
    assert.match(src, /revalidatePath\("\/admin"\)/);
  });

  it("require a reason where the database does, before calling it", () => {
    assert.match(bodyOf("removeMaterialLink"), /MOTIVO_OBRIGATORIO/);
    assert.match(bodyOf("clearMaterialException"), /MOTIVO_OBRIGATORIO/);
    assert.match(bodyOf("setMaterialException"), /JUSTIFICATIVA_OBRIGATORIA/);
  });
});

// ── no name-based linking ─────────────────────────────────────────────────────────────────────────────────────

describe("nothing links, or suggests a topic, by a material's name (Karina forbade it)", () => {
  const code = Object.values(FILES).map((f) => stripComments(read(f))).join("\n");

  it("has no name matching in the page, the dialog, the actions or the lib", () => {
    assert.doesNotMatch(code, /\.ilike\(|levenshtein|similarity|fuzzy|normName|stringSimilarity|slugify/i);
    assert.doesNotMatch(code, /topics\.(find|filter)\([^)]*\.(title|name)\s*(===|\.includes|\.startsWith)[^)]*(row|material|r)\.title/);
    assert.doesNotMatch(code, /topic[A-Za-z]*\s*=\s*topics\.find\([^)]*title/i);
  });

  it("starts the specialty and topic selects empty, and only offers the topics of the chosen specialty", () => {
    const dialog = read(FILES.dialog);
    assert.match(dialog, /const \[specialtyId, setSpecialtyId\] = useState\(""\);/);
    assert.match(dialog, /const \[topicId, setTopicId\] = useState\(""\);/);
    assert.match(dialog, /topics\.filter\(\(x\) => x\.specialtyId === Number\(specialtyId\)\)/);
    assert.match(dialog, /vinculos\.dialog\.noAuto/);
  });

  it("asks for an explicit confirmation that restates the material and the topic, and a reason box", () => {
    const dialog = read(FILES.dialog);
    assert.match(dialog, /type="checkbox"/);
    assert.match(dialog, /vinculos\.dialog\.confirm\.link", \{ material, topic:/);
    assert.match(dialog, /vinculos\.dialog\.confirm\.move", \{ material, from:/);
    assert.match(dialog, /vinculos\.dialog\.confirm\.remove", \{ material, topic:/);
    assert.match(dialog, /<textarea/);
    assert.match(dialog, /disabled=\{!valid \|\| !confirmed \|\| pending \|\| !ready\}/);
    for (const k of ["link", "move", "remove", "exceptionSet", "exceptionEdit", "exceptionClear"]) {
      const pt = at(PT, `vinculos.dialog.confirm.${k}`) as string;
      assert.match(pt, /«\{\{material\}\}»/, `${k} restates the material`);
    }
    for (const k of ["link", "move", "remove"]) assert.match(at(PT, `vinculos.dialog.confirm.${k}`) as string, /\{\{(topic|to)\}\}/, `${k} restates the topic`);
  });
});

// ── the pages and the routes ──────────────────────────────────────────────────────────────────────────────────

describe("the page, the old route, the dashboard and the sidebar", () => {
  it("/admin/vinculos is gated to the content roles before it reads anything, and reads with the service role", () => {
    const page = read(FILES.page);
    assert.ok(page.indexOf("await requireContentAdminPage()") > 0);
    assert.ok(page.indexOf("await requireContentAdminPage()") < page.indexOf("createAdminClient()"));
    const gate = read("src/lib/clinact/admin-gate.ts");
    assert.match(gate, /const CONTENT_ROLES = \["super_admin", "content_admin"\];/);
    assert.match(page, /export const dynamic = "force-dynamic";/);
    assert.match(page, /title: "Conferência dos vínculos dos materiais"/);
    assert.equal(at(PT, "vinculos.title"), "Conferência dos vínculos dos materiais");
    assert.match(read(FILES.libServer), /from\("material_link_check"\)/);
    assert.match(read(FILES.libServer), /from\("material_link_history"\)[\s\S]*limit\(HISTORY_LIMIT\)/);
  });

  it("the filters are the URL (the server filters): resource, specialty, topic and situation", () => {
    const f = read(FILES.filters);
    assert.match(f, /router\.push\(`\/admin\/vinculos\$\{buildQuery\(next\)\}`\)/);
    for (const k of ["resource", "specialty", "topic", "situation"]) assert.match(f, new RegExp(`vinculos\\.filters\\.${k}"`));
    assert.match(read(FILES.page), /parseFilters\(await searchParams\)/);
    assert.match(read(FILES.page), /filterRows\(rows, filters, importPages\)/);
  });

  it("/admin/revalida-up redirects to the new page filtered on Revalida Up, and the old client is gone", () => {
    const old = read("src/app/admin/revalida-up/page.tsx");
    assert.match(old, /redirect\("\/admin\/vinculos\?recurso=revalida_up"\)/);
    assert.doesNotMatch(old, /revalida_up_link_check/);
    assert.equal(existsSync(path.join(ROOT, "src/app/admin/revalida-up/revalida-up-links-client.tsx")), false);
    // …and the parameter it sends is one the new page understands
    assert.equal(parseFilters({ recurso: "revalida_up" }).recurso, "revalida_up");
  });

  it("the dashboard tile counts the new view's technical pending items and links to the new page", () => {
    const stats = read("src/lib/admin/dashboard-stats.ts");
    assert.match(stats, /from\("material_link_check"\)[\s\S]*\.in\("status", \["aguardando_vinculacao", "vinculo_inconsistente"\]\)/);
    assert.doesNotMatch(stats, /revalida_up_link_check/);
    assert.match(stats, /materialLinkIssues: linkRes\.error \? 0 : linkRes\.count \?\? 0/, "0 where the view is absent");
    const tile = read("src/app/admin/dashboard-client.tsx");
    assert.match(tile, /href="\/admin\/vinculos" icon=\{Unlink\} count=\{actions\.materialLinkIssues\}/);
    assert.match(tile, /canSeeContent && actions\.materialLinkIssues > 0/);
    assert.doesNotMatch(tile, /\/admin\/revalida-up/);
    const dash = read("src/app/admin/page.tsx");
    assert.match(dash, /const CONTENT_ROLES = \["super_admin", "content_admin"\];/);
    assert.match(dash, /canSeeContent=\{canSeeContent\}/);
  });

  it("the sidebar lists it for super_admin and content_admin only, under the content group", () => {
    const header = read("src/components/layout/admin-header.tsx");
    const contentGroup = header.slice(header.indexOf('id: "content"'), header.indexOf('id: "people"'));
    assert.match(contentGroup, /href: "\/admin\/vinculos", label: t\("nav\.materialLinks"\), show: isSuperAdmin\(\) \|\| isContentAdmin\(\)/);
    assert.equal(typeof at(PT, "nav.materialLinks"), "string");
    assert.equal(typeof at(EN, "nav.materialLinks"), "string");
  });
});

// ── the import detail ─────────────────────────────────────────────────────────────────────────────────────────

describe("the import detail's 'Vínculos com o Meu Plano' section", () => {
  it("is on the Resumos / Revalida Up / MedVoice, Flashcards and AudioCards imports", () => {
    const page = read("src/app/admin/importar/[id]/page.tsx");
    assert.equal((page.match(/<VinculosImportacao /g) ?? []).length, 3, "lesson resources, flashcards, audiocards");
    assert.match(page, /resource === "audiocards"[\s\S]*<VinculosImportacao importId=\{importId\} resource=\{resource\} \/>/);
    const server = read(FILES.libServer);
    for (const [imp, res] of [["resumos", "resumo"], ["revalida_up", "revalida_up"], ["medvoice", "medvoice"], ["flashcards", "flashcards"], ["audiocards", "audiocard"]]) {
      assert.match(server, new RegExp(`${imp}: "${res}"`), imp);
    }
    assert.doesNotMatch(server, /formula:|paginas_60d:|questoes/, "only the resources that have Meu Plano links");
  });

  it("lists the materials of the pages the import PUBLISHED, matched on page_id, that are not linked", () => {
    const server = read(FILES.libServer);
    assert.match(server, /from\("content_import_pages"\)\.select\("page_id"\)\.eq\("import_id", importId\)\.eq\("status", "publicada"\)/);
    assert.match(server, /\.in\("page_id", pageIds\.slice\(i, i \+ 100\)\)/);
    assert.match(server, /r\.status !== "vinculado"/);
    assert.match(read(FILES.importServer), /createAdminClient\(\)/);
    const client = read(FILES.importClient);
    assert.match(client, /vinculos\.import\.allLinked/);
    assert.match(client, /\/admin\/vinculos\$\{buildQuery\(/);
    assert.match(client, /importacao: importId/);
  });

  it("says the publication is not blocked and that links are never created automatically (both languages)", () => {
    assert.match(at(PT, "vinculos.import.rule") as string, /não bloqueia a publicação/);
    assert.match(at(PT, "vinculos.import.rule") as string, /nunca cria vínculos automaticamente/);
    assert.match(at(EN, "vinculos.import.rule") as string, /does not block the publication/);
    assert.match(at(EN, "vinculos.import.rule") as string, /never creates links automatically/);
  });

  it("extends the MedVoice notice with a pointer to the check and keeps the rest of it", () => {
    const pt = Object.entries(flatten(PT)).find(([k]) => k.endsWith("MEDVOICE_LINKS_NOT_CREATED"))?.[1];
    const en = Object.entries(flatten(EN)).find(([k]) => k.endsWith("MEDVOICE_LINKS_NOT_CREATED"))?.[1];
    assert.match(String(pt), /^Os vínculos do tema com o Meu Plano não são criados pela importação\. /);
    assert.match(String(pt), /Conferência dos vínculos dos materiais/);
    assert.match(String(en), /^The topic's links to Meu Plano are not created by the import\. /);
    assert.match(String(en), /Link check for study materials/);
  });
});

// ── the texts ─────────────────────────────────────────────────────────────────────────────────────────────────

describe("every new admin string exists in both locales", () => {
  it("has a pt-BR and an en text for every error the database functions raise, and the three of the action", () => {
    for (const code of [...RPC_ERROR_CODES, "forbidden", "invalid", "failed"]) {
      for (const [name, tree] of [["pt-BR", PT], ["en", EN]] as const) {
        const text = at(tree, `vinculos.errors.${code}`);
        assert.ok(typeof text === "string" && text.length > 10, `${name}: vinculos.errors.${code}`);
      }
    }
  });

  it("the database codes in the lib are the ones the schema patch raises (when the patch is present)", { skip: !existsSync(path.join(ROOT, "..", "schema-patch-conferencia-vinculos-2026-12-15.sql")) }, () => {
    const sql = readFileSync(path.join(ROOT, "..", "schema-patch-conferencia-vinculos-2026-12-15.sql"), "utf8");
    const raised = [...new Set([...sql.matchAll(/RAISE EXCEPTION '([A-Z_]+)'/g)].map((m) => m[1]))].sort();
    assert.deepEqual(raised, [...RPC_ERROR_CODES].sort());
    for (const rpc of ["material_link_create", "material_link_move", "material_link_delete", "material_exception_set", "material_exception_clear", "review_indication_set", "review_indication_clear"]) {
      assert.match(sql, new RegExp(`FUNCTION ${rpc}\\(`), rpc);
    }
  });

  it("both locales hold the same keys under vinculos, with the same placeholders and no empty text", () => {
    const pt = flatten(PT.vinculos, "vinculos");
    const en = flatten(EN.vinculos, "vinculos");
    assert.deepEqual(Object.keys(pt).sort(), Object.keys(en).sort());
    assert.ok(Object.keys(pt).length > 100);
    for (const [k, v] of Object.entries(pt)) {
      assert.ok(v.trim().length > 0, `pt-BR ${k} is empty`);
      assert.ok(en[k].trim().length > 0, `en ${k} is empty`);
      assert.equal(placeholders(en[k]), placeholders(v), `placeholders of ${k}`);
    }
  });

  it("every vinculos.* / nav / dashboard key the new screens use exists in both locales", () => {
    const sources = Object.values(FILES).map((f) => read(f)).join("\n") + read("src/components/layout/admin-header.tsx") + read("src/app/admin/dashboard-client.tsx");
    const literal = new Set([...sources.matchAll(/\bt\(\s*"((?:vinculos\.|nav\.materialLinks|dashboard\.materialLinks|common\.(?:close|cancel|loading))[A-Za-z0-9_.]*)"/g)].map((m) => m[1]));
    assert.ok(literal.size > 60, `only ${literal.size} literal keys found`);
    for (const key of literal) {
      assert.equal(typeof at(PT, key), "string", `pt-BR is missing ${key}`);
      assert.equal(typeof at(EN, key), "string", `en is missing ${key}`);
    }
    // keys built from a value: every possible value has its text
    const dynamic: Record<string, readonly string[]> = {
      "vinculos.status": STATUSES,
      "vinculos.resources": RESOURCES,
      "vinculos.issue": ISSUES,
      "vinculos.errors": [...RPC_ERROR_CODES, "forbidden", "invalid", "failed"],
      "vinculos.dialog.title": ["link", "move", "remove", "exceptionSet", "exceptionEdit", "exceptionClear"],
      "vinculos.dialog.submit": ["link", "move", "remove", "exceptionSet", "exceptionClear"],
      "vinculos.dialog.saved": ["link", "move", "remove", "exceptionSet", "exceptionClear"],
      "vinculos.dialog.exceptionHelp": EXCEPTION_STATUSES,
      "vinculos.history.actions": ["vinculo_criado", "vinculo_alterado", "vinculo_removido", "excecao_registrada", "excecao_alterada", "excecao_removida", "indicacao_definida", "indicacao_alterada", "indicacao_removida"],
      "vinculos.history.sources": ["painel", "patch", "sistema", "importacao"],
    };
    for (const [prefix, values] of Object.entries(dynamic)) {
      assert.ok(sources.includes("`" + prefix + ".${") || sources.includes("`" + prefix + "."), `${prefix} is used with a value`);
      for (const v of values) {
        assert.equal(typeof at(PT, `${prefix}.${v}`), "string", `pt-BR is missing ${prefix}.${v}`);
        assert.equal(typeof at(EN, `${prefix}.${v}`), "string", `en is missing ${prefix}.${v}`);
      }
    }
    assert.deepEqual([...LINK_RESOURCES].sort(), RESOURCES.filter((r) => r !== "audiocard").sort());
  });

  it("no admin string is hardcoded in the new screens (Portuguese words outside t())", () => {
    for (const f of [FILES.client, FILES.dialog, FILES.filters, FILES.history, FILES.indications, FILES.importClient, FILES.badge]) {
      const jsxText = [...read(f).matchAll(/>([^<>{}\n]*[A-Za-zÀ-ÿ]{3,}[^<>{}\n]*)</g)].map((m) => m[1].trim()).filter(Boolean);
      assert.deepEqual(jsxText, [], `${f} has hardcoded text`);
    }
  });

  it("uses no literal colours (hex / rgb) in the new screens", () => {
    for (const f of [FILES.client, FILES.dialog, FILES.filters, FILES.history, FILES.indications, FILES.importClient, FILES.badge]) {
      assert.doesNotMatch(read(f), /#[0-9a-fA-F]{3,8}\b|rgba?\(/, f);
    }
  });
});

// ── Material indicated in Revisão (Karina 2026-12-15, 1a27746febf5f7fa) ────────────────────────────────────────
describe("the Resumo indicated in Revisão follows pedagogical relevance, not link order (Karina 2026-12-15)", () => {
  const resumoRow = (id: number, title: string, topics: [number, number, string][]): CheckRow => ({
    direction: "material", resource_type: "resumo", material_id: id, title, container: null, slug: null, specialty_id: 1,
    specialty: "Reumatologia", group_id: null, status: "vinculado",
    topics: topics.map(([link_id, topic_id, topic]) => ({ link_id, topic_id, topic, specialty: "Reumatologia", specialty_id: 1 })),
    exception: null, link_id: null, issue: null, page_id: id,
  });

  it("lists only topics with more than one Resumo, in link order, with their indication", () => {
    const rows = [
      resumoRow(10, "Gota Resumos", [[900, 227, "Monoartrite Aguda"]]),
      resumoRow(11, "Artrite Reumatoide Resumos", [[100, 300, "Artrite Reumatoide"]]),
      resumoRow(12, "Outro Resumos", [[50, 227, "Monoartrite Aguda"]]),
    ];
    const out = topicIndicationsFrom(rows, [{ topicId: 227, pageId: 12, justification: "x" }]);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].resumos.map((r) => r.pageId), [12, 10]);
    assert.equal(out[0].indicated?.pageId, 12);
    assert.equal(indicationPending(out[0]), false);
    assert.equal(indicationPending({ ...out[0], indicated: null }), true);
    assert.equal(indicationPending({ ...out[0], indicated: { pageId: 99, justification: "x" } }), true);
  });

  it("Revisão reads the question's indication first, then the topic's, then the existing rules", () => {
    const q = stripComments(read("src/lib/review/queries.ts"));
    assert.match(q, /review_material_indications[\s\S]*eq\("scope", "questao"\)/);
    assert.match(q, /review_material_indications[\s\S]*eq\("scope", "tema"\)/);
    const loop = q.slice(q.indexOf("for (const q of questions)"));
    assert.ok(loop.indexOf("indicatedForExam") < loop.indexOf("pickRemediation("), "the question's indication comes before the rules");
    // the topic's indication is set before the link-order loop, which only fills what is still empty (??=)
    assert.ok(q.indexOf("indicatedForTopic.get(") < q.indexOf("cur.resumoHref ??= href"));
  });

  it("the actions call only the two database functions, check the role, and require a justification / reason", () => {
    const a = stripComments(read(FILES.actions));
    for (const fn of ["setReviewIndication", "clearReviewIndication"]) {
      const body = a.slice(a.indexOf(`export async function ${fn}`));
      const end = body.indexOf("\nexport ", 10);
      const own = end > 0 ? body.slice(0, end) : body;
      assert.match(own, /requireContentEditor\(\)/, fn);
      assert.doesNotMatch(own, /\.from\(/, `${fn} writes no table directly`);
    }
    assert.match(a, /rpc\("review_indication_set"/);
    assert.match(a, /rpc\("review_indication_clear"/);
  });

  it("the indication screen pre-selects nothing for a topic without an indication", () => {
    const src = read(FILES.indications);
    assert.match(src, /useState\(item\.indicated \? String\(item\.indicated\.pageId\) : ""\)/);
  });

  it("the patches seed Q96 2026.1 → Artrite Infecciosa and the four topics keep the Resumo they already had (when present)", { skip: !existsSync(path.join(ROOT, "..", "schema-patch-vinculos-materiais-bc-2026-12-15.sql")) }, () => {
    const bc = readFileSync(path.join(ROOT, "..", "schema-patch-vinculos-materiais-bc-2026-12-15.sql"), "utf8");
    assert.match(bc, /\('questao', NULL, NULL, '2026\.1', 96, 'Artrite Infecciosa Resumos'/);
    for (const [topic, resumo] of [["AVC Isquêmico", "AVC Isquêmico Resumos"], ["Infecções Neurológicas", "Infecções Neurológicas Resumos"], ["Doenças Orificiais", "Doenças Orificiais Resumos"], ["Estudos Epidemiológicos", "Estudos Epidemiológicos Resumos"]]) {
      assert.ok(bc.includes(`'${topic}', NULL, NULL, '${resumo}'`), topic);
    }
    const conf = readFileSync(path.join(ROOT, "..", "schema-patch-conferencia-vinculos-2026-12-15.sql"), "utf8");
    assert.match(conf, /'Avaliação da Dor Torácica', 'excecao_intencional'/);
    assert.doesNotMatch(conf, /'aguardando_decisao',\s*\n\s*'/);
  });
});
