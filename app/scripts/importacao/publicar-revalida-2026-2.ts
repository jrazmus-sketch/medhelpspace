/**
 * Revalida 2026.2 — publication of the 100 official questions through Importação I1 (Karina 2026-12-14, e-mail
 * 1a2722580e4116ef: "SIM" to I1, image import, the PEGA REVALIDA protection, the 100 questions and the six topics).
 *
 * It runs the importer's own Server Actions in-process (analyzeImport → writeImportDrafts → publishImportPages), exactly
 * what the admin screen calls; the only thing replaced is the session (a content administrator: --user). The review
 * choices are the ones made on the copy on 13/12 and validated there:
 *   - topic of every new question = Karina's classification matrix (referencia-copia-validada.json, by topic name);
 *   - Q26 and Q60 (annulled, no letter in the file): internal letter A (never shown);
 *   - Q4, Q94, Q99: reused Inep cases confirmed as other questions (2024.2 Q49, 2024.2 Q74, 2025.1 Q44).
 * Anything else the analysis raises (an error, a "precisa de conferência", a blocked block, a different reused case)
 * stops the run before anything is written.
 *
 * Files, in order: Q01–Q43 with her PEGA symbols (sha256 952e0ad4…83a1), then Q44–Q100 (her original).
 *
 *   copy:        node --env-file=.env.development.local --import ./tests/helpers/alias-hook.mjs --experimental-test-module-mocks \
 *                  scripts/importacao/publicar-revalida-2026-2.ts --target copia --user <uuid>
 *                (needs the stand-in CDN on 127.0.0.1:5480: BUNNY_* point there)
 *   production:  node --env-file=<main checkout>/app/.env.local … --target producao --user <uuid> --confirmo-producao
 *
 * Refuses: a target whose database does not match, an edition 2026.2 already registered, the wrong file hashes.
 */
import { mock } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import dns from "node:dns";
import { pathToFileURL } from "node:url";

dns.setDefaultResultOrder("ipv4first"); // Bunny is unreachable over IPv6 from this machine

const args = process.argv.slice(2);
const arg = (k: string) => { const i = args.indexOf(k); return i === -1 ? null : args[i + 1]; };
const target = arg("--target");
const USER = arg("--user") ?? "";
const apiUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const cdn = process.env.BUNNY_CDN_BASE ?? "";
if (!/^[0-9a-f-]{36}$/.test(USER)) { console.error("--user <uuid> is required"); process.exit(2); }
if (target === "copia") {
  if (!/^http:\/\/127\.0\.0\.1:56321\b/.test(apiUrl)) { console.error(`copia: NEXT_PUBLIC_SUPABASE_URL is ${apiUrl}`); process.exit(2); }
  if (!/^http:\/\/127\.0\.0\.1:5480\//.test(cdn) || !/^http:\/\/127\.0\.0\.1:5480\//.test(process.env.BUNNY_STORAGE_ENDPOINT ?? "")) { console.error("copia: BUNNY_* must point at the stand-in CDN"); process.exit(2); }
} else if (target === "producao") {
  if (!args.includes("--confirmo-producao")) { console.error("producao needs --confirmo-producao"); process.exit(2); }
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co\b/.test(apiUrl)) { console.error(`producao: NEXT_PUBLIC_SUPABASE_URL is ${apiUrl}`); process.exit(2); }
  if (/127\.0\.0\.1|localhost/.test(cdn + (process.env.BUNNY_STORAGE_ENDPOINT ?? ""))) { console.error("producao: BUNNY_* point at a local stand-in"); process.exit(2); }
} else { console.error("--target copia|producao"); process.exit(2); }

const ROOT = "C:/Users/jrazm/claudebuilds/medhelpspace/parsed/importacao-2026-12-10/";
const FILES = [
  { path: ROOT + "revalida-2026-2/simbolos-pega/MedHelpSpace_Revalida_2026_2_Questoes_01_a_43_Revisadas_simbolos_PEGA.docx", sha: "952e0ad4f7cb7d65f1ad30c3eb19efcbed01e5967ce58803031adfd33f9783a1", first: 1, last: 43 },
  { path: ROOT + "revalida-2026-2/originais/MedHelpSpace_Revalida_2026_2_Questoes_44_a_100_Revisadas.docx", sha: null, first: 44, last: 100 },
];
const REF = JSON.parse(readFileSync(ROOT + "publicacao-2026-2/referencia-copia-validada.json", "utf8")) as Record<string, { topic: string; specialty: string; page: string }>;
const INTERNAL_LETTER: Record<number, string> = { 26: "A", 60: "A" };
const DISTINCT: Record<number, string> = { 4: "2024.2#49", 94: "2024.2#74", 99: "2025.1#44" };
const OUT_DIR = ROOT + "publicacao-2026-2";
mkdirSync(OUT_DIR, { recursive: true });

const file = (...p: string[]) => pathToFileURL(path.join(process.cwd(), ...p)).href;
mock.module(file("src", "lib", "supabase", "server.ts"), {
  namedExports: {
    createClient: async () => {
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "order", "limit"]) chain[m] = () => chain;
      chain.single = async () => ({ data: { role: "super_admin" }, error: null });
      chain.maybeSingle = async () => ({ data: { role: "super_admin" }, error: null });
      return { auth: { getUser: async () => ({ data: { user: { id: USER } } }) }, from: () => chain };
    },
  },
});
mock.module(file("node_modules", "next", "cache.js"), { namedExports: { revalidatePath: () => undefined, revalidateTag: () => undefined } });

const { createAdminClient } = await import("@/lib/supabase/admin");
const { readDocx } = await import("@/lib/import/docx-reader");
const { parseOfficialQuestions } = await import("@/lib/import/questoes-oficiais");
const { isWritable, ALL_BLOCKS } = await import("@/lib/import/analise-questoes");
const actions = await import("@/actions/importacao");

const log: Record<string, unknown> = { target, user: USER, startedAt: new Date().toISOString(), files: [] as unknown[] };
const stop = (msg: string, extra?: unknown) => {
  log.stopped = msg;
  log.extra = extra;
  writeFileSync(path.join(OUT_DIR, `run-${target}-${Date.now()}.json`), JSON.stringify(log, null, 1));
  console.error("STOP:", msg, extra ? JSON.stringify(extra).slice(0, 2000) : "");
  process.exit(1);
};

const admin = createAdminClient();
// the user exists and is a content administrator
const { data: prof } = await admin.from("profiles").select("role").eq("id", USER).maybeSingle();
if (target === "producao" && (!prof || !["super_admin", "content_admin"].includes(String(prof.role)))) stop("user is not a content administrator on production");
const { count: already } = await admin.from("exam_questions").select("id", { count: "exact", head: true }).eq("edition", "2026.2");
if ((already ?? 0) > 0) stop(`edition 2026.2 already has ${already} registered question(s)`);

// topic ids by name + specialty on THIS database
const { data: topicRows } = await admin.from("topics").select("id, name, specialty:specialties(name)");
const topicId = new Map<string, number>();
for (const t of (topicRows ?? []) as unknown as { id: number; name: string; specialty: { name: string } | null }[]) topicId.set(`${t.name}|${t.specialty?.name ?? ""}`, Number(t.id));
const expectedTopic = (n: number): number => {
  const r = REF[String(n)];
  const id = r ? topicId.get(`${r.topic}|${r.specialty}`) : undefined;
  if (!id) stop(`no topic on this database for Q${n} (${r?.topic} / ${r?.specialty})`);
  return id!;
};

for (const f of FILES) {
  const bytes = new Uint8Array(readFileSync(f.path));
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (f.sha && sha !== f.sha) stop(`${path.basename(f.path)}: sha256 ${sha} is not the validated file`);
  const doc = await readDocx(bytes);
  const parsed = parseOfficialQuestions(doc);
  const numbers = parsed.questions.map((q) => q.number);
  const want = Array.from({ length: f.last - f.first + 1 }, (_, i) => f.first + i);
  if (parsed.fileErrors.length) stop(`${path.basename(f.path)}: file errors`, parsed.fileErrors);
  if (JSON.stringify(numbers) !== JSON.stringify(want)) stop(`${path.basename(f.path)}: numbers ${numbers.join(",")}`);
  const input = { fileName: path.basename(f.path), fileSha256: sha, fileSize: bytes.length, templateVersion: parsed.templateVersion, mode: "lote" as const, questions: parsed.questions };

  // the review: same choices as on the copy, then a second analysis with them (as the screen does)
  const choices = new Map<number, { seq: number; include: boolean; blocks: typeof ALL_BLOCKS; topicOverride: number | null; internalLetter?: string | null; distinctFrom?: string | null }>();
  for (const q of parsed.questions) {
    const n = q.number!;
    choices.set(q.seq, { seq: q.seq, include: true, blocks: { ...ALL_BLOCKS }, topicOverride: expectedTopic(n), internalLetter: INTERNAL_LETTER[n] ?? null, distinctFrom: DISTINCT[n] ?? null });
  }
  const first = await actions.analyzeImport(input, [...choices.values()]);
  if (!first.ok) stop(`${input.fileName}: analysis ${first.error}`);
  const a1 = first as Extract<typeof first, { ok: true }>;
  const fileLog: Record<string, unknown> = { file: input.fileName, sha, questions: numbers.length, overridden: [] as unknown[], statuses: {} as Record<string, number> };
  const problems: unknown[] = [];
  for (const it of a1.items) {
    const n = it.number!;
    (fileLog.statuses as Record<string, number>)[it.status] = ((fileLog.statuses as Record<string, number>)[it.status] ?? 0) + 1;
    if (it.status !== "novo") problems.push({ n, status: it.status, issues: it.issues.map((i) => i.issue.code) });
    if (it.issues.some((i) => i.severity === "erro" || i.severity === "conferencia")) problems.push({ n, issues: it.issues.filter((i) => i.severity !== "info").map((i) => i.issue.code) });
    if (it.blockedBlocks.length) problems.push({ n, blocked: it.blockedBlocks });
    if (it.newTopicId !== expectedTopic(n)) problems.push({ n, newTopicId: it.newTopicId, expected: expectedTopic(n) });
    const sim = it.issues.find((i) => i.issue.code === "STEM_ALREADY_REGISTERED" || i.issue.code === "STEM_SIMILAR_CONFIRMED")?.issue.params as { edition?: string; number?: number } | undefined;
    if (sim && `${sim.edition}#${sim.number}` !== DISTINCT[n]) problems.push({ n, similarTo: sim, expected: DISTINCT[n] ?? null });
    if (!sim && DISTINCT[n]) problems.push({ n, expectedSimilar: DISTINCT[n], found: null });
    if (!isWritable(it, "ambos", ALL_BLOCKS)) problems.push({ n, writable: false });
  }
  if (problems.length) stop(`${input.fileName}: the analysis differs from the validated review`, problems);
  if (a1.items.length !== numbers.length) stop(`${input.fileName}: ${a1.items.length} items for ${numbers.length} questions`);

  // figures of the file (stem and comment), as the screen sends them
  const all = new Map<string, { bytes: Uint8Array; contentType: string; name: string }>();
  const para = (p: { images: { sha256: string; bytes?: Uint8Array; contentType: string; name: string }[] }) => { for (const im of p.images) if (im.bytes) all.set(im.sha256, { bytes: im.bytes, contentType: im.contentType, name: im.name }); };
  for (const b of doc.blocks) {
    if (b.kind === "p") para(b);
    else for (const r of b.rows) for (const c of r.cells) for (const p of c.paragraphs) para(p);
  }
  const shas = new Set<string>();
  for (const q of parsed.questions) {
    for (const s of q.stem) if (s.k === "image") shas.add(s.sha256);
    for (const sec of q.sections) for (const p of sec.paras) if (p.image) shas.add(p.image.sha256);
  }
  const images = [...shas].map((s) => { const im = all.get(s); if (!im) stop(`figure ${s} not in the file`); return { sha256: s, contentType: im!.contentType, name: im!.name, data: Buffer.from(im!.bytes).toString("base64") }; });
  fileLog.figures = images.length;

  const w = await actions.writeImportDrafts(input, [...choices.values()], "ambos", images);
  if (!w.ok) stop(`${input.fileName}: write ${w.error}`);
  const wr = w as Extract<typeof w, { ok: true }>;
  fileLog.importId = wr.importId;
  fileLog.skippedItems = wr.skippedItems;
  if (wr.skippedItems.length) stop(`${input.fileName}: skipped items ${wr.skippedItems.join(",")}`);
  const bad = wr.pages.filter((p) => (p as { result?: string }).result !== "ok");
  fileLog.draftPages = wr.pages.length;
  if (bad.length) stop(`${input.fileName}: draft pages refused`, bad);

  const { data: rows } = await admin.from("content_import_pages").select("page_id, status").eq("import_id", wr.importId);
  const pageIds = (rows ?? []).filter((r) => r.status === "rascunho").map((r) => Number(r.page_id));
  const pub = await actions.publishImportPages(wr.importId, pageIds);
  if (!pub.ok) stop(`${input.fileName}: publish ${pub.error}`);
  const pr = pub as Extract<typeof pub, { ok: true }>;
  const notOk = pr.pages.filter((p) => p.result !== "ok");
  fileLog.published = pr.pages.filter((p) => p.result === "ok").map((p) => ({ pageId: p.pageId, version: p.version }));
  (log.files as unknown[]).push(fileLog);
  if (notOk.length) stop(`${input.fileName}: pages not published`, notOk);
  console.log(`${input.fileName}: import #${wr.importId}, ${numbers.length} questions, ${images.length} figures, ${pr.pages.length} pages published`);
}

log.finishedAt = new Date().toISOString();
const outFile = path.join(OUT_DIR, `run-${target}-${Date.now()}.json`);
writeFileSync(outFile, JSON.stringify(log, null, 1));
console.log("OK", outFile);
process.exit(0);
