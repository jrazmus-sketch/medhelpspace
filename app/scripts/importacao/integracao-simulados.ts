/**
 * Integration scenarios of the Pegada INEP / Mini Simulados / Simulados 100Q import (Etapa I4) against the TEST COPY.
 *
 * It runs the REAL Server Actions (analyzeSimulados, writeSimuladoDrafts, cancelImport) with only two things replaced:
 * the signed-in editor and `revalidatePath`. Everything else is the app's own code talking to the copy's API
 * (http://127.0.0.1:56321) and database (127.0.0.1:56322). Refuses anything that is not 127.0.0.1.
 *
 * It WRITES drafts on the copy (that is the point) and CANCELS every import it makes; the cancelled import rows stay in
 * the log (history is never deleted). Publication is rehearsed inside ONE transaction that is rolled back, so the
 * published content of the copy never changes. It never calls publishImportPages (that would upload new figures to the
 * CDN); no scenario carries a new figure.
 *
 * Run from app/ (needs the copy running):
 *   node --import ./tests/helpers/alias-hook.mjs --experimental-test-module-mocks scripts/importacao/integracao-simulados.ts <fidelity-docx-dir> <karina-pegada.docx> <karina-mini.docx>
 */

import { mock } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import postgres from "postgres";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "..", "..");
const file = (...p: string[]) => pathToFileURL(path.join(APP, ...p)).href;
const plain = (...p: string[]) => path.join(APP, ...p);

// ── environment: the worktree's own .env.development.local (points at the copy), refused when it does not ──
for (const line of readFileSync(plain(".env.development.local"), "utf8").split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const COPY_API = /^http:\/\/127\.0\.0\.1:56321\/?$/;
const COPY_DB = /@127\.0\.0\.1:56322\//;
if (!COPY_API.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "") || !COPY_DB.test(process.env.DATABASE_URL ?? "")) {
  throw new Error("refusing to run: the environment does not point at the test copy (127.0.0.1:56321 / 56322)");
}
const sql = postgres(process.env.DATABASE_URL as string, { max: 1 });

const [fidDir, karinaPegada, karinaMini] = process.argv.slice(2);
if (!fidDir || !karinaPegada || !karinaMini) throw new Error("usage: integracao-simulados.ts <fidelity-docx-dir> <karina-pegada.docx> <karina-mini.docx>");

// ── the signed-in editor: a content admin of the copy ──
const [editor] = await sql`select id from profiles where role in ('super_admin','content_admin') order by role desc, created_at limit 1`;
if (!editor) throw new Error("no content admin in the copy");
const revalidated: string[] = [];
mock.module(file("src", "lib", "supabase", "server.ts"), {
  namedExports: {
    createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: { id: editor.id } } }) },
      from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { role: "super_admin" } }) }) }) }),
    }),
  },
});
mock.module(file("node_modules", "next", "cache.js"), { namedExports: { revalidatePath: (p: string) => void revalidated.push(p) } });

const { analyzeSimulados, writeSimuladoDrafts } = await import("@/actions/importacao-simulados");
const { cancelImport } = await import("@/actions/importacao");
const { readDocx } = await import("@/lib/import/docx-reader");
const { parseSimulados } = await import("@/lib/import/simulados");
type SimResource = import("@/lib/import/simulados").SimResource;
type ParsedSim = import("@/lib/import/simulados").ParsedSim;
type SimImportFileInput = import("@/lib/import/tipos-recursos").SimImportFileInput;

let failures = 0;
const ok = (cond: unknown, label: string, extra?: unknown) => {
  if (cond) console.log("  ok   ", label);
  else {
    failures++;
    console.log("  FAIL ", label, extra === undefined ? "" : JSON.stringify(extra).slice(0, 600));
  }
};

async function parsedOf(docx: string, resource: SimResource) {
  const bytes = new Uint8Array(readFileSync(docx));
  const p = parseSimulados(await readDocx(bytes), resource);
  return { parsed: p, sha: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, name: path.basename(docx) };
}
const inputOf = (resource: SimResource, f: { sha: string; size: number; name: string }, questions: ParsedSim[], mode: "individual" | "lote" = "lote"): SimImportFileInput => ({
  resource,
  fileName: f.name,
  fileSha256: f.sha,
  fileSize: f.size,
  templateVersion: 1,
  mode,
  questions,
});
const touch = (runs: { t: string }[]) => {
  runs[runs.length - 1] = { ...runs[runs.length - 1], t: runs[runs.length - 1].t + " (alteração de teste)" };
};

// ── numbers that must not move ──
async function snapshot() {
  const [q] = await sql`select count(*)::int n, md5(string_agg(id::text || ':' || page_id::text || ':' || position::text || ':' || md5(question || answers::text || coalesce(media_url,'') || coalesce(explanation_html,'')), ',' order by id)) h from quiz_questions where archived_at is null`;
  const [a] = await sql`select count(*)::int n from quiz_attempts`;
  const [f] = await sql`select count(*)::int n, md5(string_agg(flashcard_item_id::text || ':' || position::text, ',' order by position)) h from free_flashcard_deck`;
  const [d] = await sql`select count(*)::int n from content_drafts`;
  return { questions: q.n, questionsHash: q.h, attempts: a.n, freeDeck: f.n, freeDeckHash: f.h, drafts: d.n };
}

const before = await snapshot();
const imports: number[] = [];

console.log("1. Karina's real Pegada INEP file (Simulado 16 Q11, Simulado 25 Q23): the copy already has her 10/12 text");
{
  const f = await parsedOf(karinaPegada, "pegada_inep");
  ok(f.parsed.fileErrors.length === 0 && f.parsed.questions.length === 2, "read: 2 questions, no file error", f.parsed.fileErrors);
  const r = await analyzeSimulados(inputOf("pegada_inep", f, f.parsed.questions));
  ok(r.ok, "analysis runs", r);
  if (r.ok) ok(r.items.every((a) => a.status === "sem_alteracoes"), "both 'sem alterações' (nothing would be written)", r.items.map((a) => [a.number, a.status, a.issues.map((i) => i.issue.code)]));
  const w = await writeSimuladoDrafts(inputOf("pegada_inep", f, f.parsed.questions), f.parsed.questions.map((q) => ({ seq: q.seq, include: true })));
  ok(!w.ok && w.error === "NOTHING_SELECTED", "writing it is refused: nothing to write", w);
}

console.log("2. Karina's real Mini Simulados file (Pneumologia Simulado 3 Q5, Simulado 5 Q5)");
{
  const f = await parsedOf(karinaMini, "mini_simulados");
  ok(f.parsed.fileErrors.length === 0 && f.parsed.questions.length === 2, "read: 2 questions", f.parsed.fileErrors);
  const r = await analyzeSimulados(inputOf("mini_simulados", f, f.parsed.questions));
  ok(r.ok, "analysis runs", r);
  if (r.ok) ok(r.items.every((a) => a.status === "sem_alteracoes"), "both 'sem alterações'", r.items.map((a) => [a.number, a.status, a.issues.map((i) => i.issue.code)]));
}

console.log("3. A changed comment and a changed answer key on a Pegada INEP page (Simulado 16): drafts, ids and order kept");
let draftPageId = 0;
{
  const f = await parsedOf(path.join(fidDir, "pegada-inep-16.docx"), "pegada_inep");
  ok(f.parsed.questions.length === 25, "read: 25 questions of the simulado", f.parsed.questions.length);
  const qs = structuredClone(f.parsed.questions);
  const q3 = qs.find((q) => q.number === 3) as ParsedSim;
  const q4 = qs.find((q) => q.number === 4) as ParsedSim;
  const first = (q3.comentario ?? []).find((b) => b.k === "p");
  if (first && first.k === "p") touch(first.runs);
  const wrongLetter = q4.options.map((o) => o.letter).find((l) => l !== q4.letter) as string;
  q4.letter = wrongLetter;
  const input = inputOf("pegada_inep", f, qs);
  const a = await analyzeSimulados(input);
  ok(a.ok, "analysis runs", a);
  if (!a.ok) throw new Error("analysis failed");
  const by = (n: number) => a.items.find((x) => x.number === n)!;
  ok(by(3).status === "alterado" && by(3).target?.changed.join() === "comentario", "Q3: alterado, only the comment", [by(3).status, by(3).target?.changed]);
  ok(by(4).target?.keyChange === true && by(4).issues.some((i) => i.issue.code === "KEY_CHANGE"), "Q4: answer-key change flagged (Etapa 3)");
  ok(a.items.filter((x) => x.status === "sem_alteracoes").length === 23, "the other 23 questions: sem alterações", a.items.map((x) => x.status));
  ok(a.items.every((x) => x.issues.some((i) => i.issue.code === "IN_60D") === false), "a Pegada INEP page is not a 60D page");
  const choices = a.items.map((x) => ({ seq: x.seq, include: x.status === "alterado" }));
  const w = await writeSimuladoDrafts(input, choices);
  ok(w.ok, "drafts written", w);
  if (!w.ok) throw new Error("write failed");
  imports.push(w.importId);
  ok(w.pages.length === 1 && w.pages[0].result === "ok" && w.pages[0].items === 2, "1 page, 2 questions", w.pages);
  draftPageId = w.pages[0].pageId;
  const [d] = await sql`select payload, base from content_drafts where page_id = ${draftPageId}`;
  const live = await sql`select id, position, question, answers, explanation_html from quiz_questions where page_id = ${draftPageId} and archived_at is null order by position, id`;
  const pq = (d.payload as { questions: { id: number; question: string; answers: { correct: boolean }[]; explanation_html: string }[] }).questions;
  ok(pq.length === live.length && pq.every((q, i) => q.id === Number(live[i].id)), "draft keeps every question id, in the same order");
  const diff = pq.filter((q, i) => q.explanation_html !== live[i].explanation_html || q.question !== live[i].question || JSON.stringify(q.answers) !== JSON.stringify(live[i].answers));
  ok(diff.length === 2, "only the 2 imported questions differ from the published ones", diff.length);
  const kc = await sql`select * from content_draft_key_changes(${draftPageId})`;
  ok(kc.length === 1, "the draft's answer-key change is reported by the Etapa 3 check (publication then asks the reason)", kc);
  const [ip] = await sql`select status, items from content_import_pages where import_id = ${w.importId}`;
  ok(ip.status === "rascunho" && (ip.items as unknown[]).length === 2, "import log: 1 page in rascunho, 2 items");

  console.log("   re-analysis while the draft exists");
  const again = await analyzeSimulados(input);
  ok(again.ok && again.items.filter((x) => x.status === "conferencia").length === 2 && again.items.every((x) => x.target?.skipped !== undefined), "the 2 questions wait for the page to be free (PAGE_HAS_DRAFT)", again.ok && again.items.map((x) => [x.number, x.status]));
  const dup = await writeSimuladoDrafts(input, choices);
  ok(!dup.ok || dup.pages.every((p) => p.result !== "ok"), "writing again over an existing draft is refused", dup);
}

console.log("4. Publication rehearsed in a transaction that is rolled back (nothing is published)");
async function rehearse(importId: number): Promise<{ result: { ok?: boolean; error?: string }; sameOrder: boolean; commentPublished: boolean }> {
  const [row] = await sql`select page_id from content_import_pages where import_id = ${importId}`;
  const [dr] = await sql`select revision from content_drafts where page_id = ${row.page_id}`;
  const pre = await sql`select id, position from quiz_questions where page_id = ${row.page_id} and archived_at is null order by position, id`;
  let out: { result: { ok?: boolean; error?: string }; sameOrder: boolean; commentPublished: boolean } | null = null;
  try {
    await sql.begin(async (tx) => {
      const [res] = await tx`select content_import_publish_group(${[row.page_id]}::bigint[], ${[dr.revision]}::int[], ${editor.id}::uuid) as r`;
      const post = await tx`select id, position, explanation_html from quiz_questions where page_id = ${row.page_id} and archived_at is null order by position, id`;
      out = {
        result: res.r,
        sameOrder: JSON.stringify(post.map((x) => [String(x.id), x.position])) === JSON.stringify(pre.map((x) => [String(x.id), x.position])),
        commentPublished: post.some((x) => String(x.explanation_html).includes("alteração de teste")),
      };
      throw new Error("ROLLBACK");
    });
  } catch (e) {
    if (!(e instanceof Error) || e.message !== "ROLLBACK") throw e;
  }
  const [still] = await sql`select count(*)::int n from quiz_questions where page_id = ${row.page_id} and explanation_html like '%alteração de teste%'`;
  ok(still.n === 0, "after the rollback: nothing of the test is published");
  return out as never;
}
{
  // (a) the draft with an answer-key change is NOT publishable in the batch: the reason is asked in the page editor (Etapa 3)
  const a = await rehearse(imports[0]);
  ok(a.result.ok === false && a.result.error === "KEY_CHANGE_UNCONFIRMED", "a draft with an answer-key change is refused by the group publication (Etapa 3 asks the reason)", a.result);
  ok((await cancelImport(imports[0])).ok, "that import is cancelled");
  // (b) the same page with only the comment change publishes, with the same question ids and positions
  const f = await parsedOf(path.join(fidDir, "pegada-inep-16.docx"), "pegada_inep");
  const qs = structuredClone(f.parsed.questions);
  const first = ((qs.find((q) => q.number === 3) as ParsedSim).comentario ?? []).find((b) => b.k === "p");
  if (first && first.k === "p") touch(first.runs);
  const w = await writeSimuladoDrafts(inputOf("pegada_inep", f, qs), qs.map((q) => ({ seq: q.seq, include: q.number === 3 })));
  ok(w.ok, "Q3 alone written as a draft", w);
  if (w.ok) {
    imports[0] = w.importId;
    const b = await rehearse(w.importId);
    ok(b.result.ok === true, "group publication accepts it", b.result);
    ok(b.sameOrder, "in the transaction: same question ids and positions after publishing");
    ok(b.commentPublished, "in the transaction: the imported comment is published");
  }
}

console.log("5. Identification errors: a number the page does not have, another source line, an unknown specialty, a gap in 100Q");
{
  const f = await parsedOf(path.join(fidDir, "pegada-inep-17.docx"), "pegada_inep");
  const qs = structuredClone(f.parsed.questions).slice(0, 3);
  qs[0].number = 26;
  if (qs[1].source) qs[1].source = { ...qs[1].source, original: qs[1].source.original + 1 };
  const r = await analyzeSimulados(inputOf("pegada_inep", f, qs));
  ok(r.ok && r.items[0].status === "erro" && r.items[0].issues.some((i) => i.issue.code === "NUMBER_NOT_IN_SIMULADO"), "Pegada Q26: number not in the simulado (composition does not change)", r.ok && r.items[0].issues);
  ok(r.ok && r.items[1].status === "erro" && r.items[1].issues.some((i) => i.issue.code === "SOURCE_DIFFERS"), "another source line: identification error", r.ok && r.items[1].issues);
  const m = await parsedOf(karinaMini, "mini_simulados");
  const mq = structuredClone(m.parsed.questions).slice(0, 1);
  mq[0].specialty = "Especialidade Inexistente";
  const mr = await analyzeSimulados(inputOf("mini_simulados", m, mq));
  ok(mr.ok && mr.items[0].status === "erro" && mr.items[0].issues.some((i) => i.issue.code === "SPECIALTY_NOT_FOUND"), "unknown specialty: identification error (nothing is created)", mr.ok && mr.items[0].issues);
}

console.log("6. Simulados 100Q: a question that continues the sequence is appended; a gap is refused; the 60D notice shows");
{
  const f = await parsedOf(path.join(HERE, "..", "..", "src", "content", "importacao", "exemplo-simulados-100q-lote-v1.docx"), "simulados_100q");
  const all = f.parsed.questions;
  ok(all.length === 4, "the example has 4 fictitious questions", all.length);
  const q1 = structuredClone(all[0]);
  const gap = structuredClone(all[1]);
  gap.number = 3;
  const r = await analyzeSimulados(inputOf("simulados_100q", f, [q1, gap]));
  ok(r.ok, "analysis runs", r);
  if (r.ok) {
    ok(r.items[0].status === "novo" && r.items[0].issues.some((i) => i.issue.code === "IN_60D"), "Q1: novo, with the 'also in MedHelp 60D' notice", r.items[0].issues);
    ok(r.items[1].status === "erro" && r.items[1].issues.some((i) => i.issue.code === "NUMBER_NOT_CONTIGUOUS"), "Q3 without Q2: refused (not contiguous)", r.items[1].issues);
    const w = await writeSimuladoDrafts(inputOf("simulados_100q", f, [q1]), [{ seq: q1.seq, include: true }]);
    ok(w.ok, "Q1 written as a draft", w);
    if (w.ok) {
      imports.push(w.importId);
      const [d] = await sql`select payload from content_drafts where page_id = ${w.pages[0].pageId}`;
      const pq = (d.payload as { questions: { id: number | null; question: string }[] }).questions;
      ok(pq.length === 1 && pq[0].id === null && pq[0].question.includes("Questão 1"), "draft: one new question (id null until publication)", pq.length);
      const [ip] = await sql`select items from content_import_pages where import_id = ${w.importId}`;
      ok((ip.items as { change: string; edition: string }[])[0].change === "nova", "import log: item 'nova'", ip.items);
      // publication rehearsed (rolled back): the new question gets its id and position 1; the page had none before
      const pageId = w.pages[0].pageId;
      const [dr] = await sql`select revision from content_drafts where page_id = ${pageId}`;
      const [before100] = await sql`select count(*)::int n from quiz_questions where page_id = ${pageId}`;
      try {
        await sql.begin(async (tx) => {
          const [res] = await tx`select content_import_publish_group(${[pageId]}::bigint[], ${[dr.revision]}::int[], ${editor.id}::uuid) as r`;
          const rows = await tx`select id, position from quiz_questions where page_id = ${pageId} and archived_at is null`;
          ok(res.r.ok === true && rows.length === 1 && rows[0].position === 1, "in the transaction: the question is published as the page's first question", [res.r, rows]);
          throw new Error("ROLLBACK");
        });
      } catch (e) {
        if (!(e instanceof Error) || e.message !== "ROLLBACK") throw e;
      }
      const [after100] = await sql`select count(*)::int n from quiz_questions where page_id = ${pageId}`;
      ok(before100.n === 0 && after100.n === 0, "after the rollback: the 100Q page still has no question");
    }
  }
}

console.log("7. Cancel every import of this run: the drafts go, the published content and the students' records do not move");
for (const id of imports) {
  const c = await cancelImport(id);
  ok(c.ok && c.discarded.length >= 1 && c.kept.length === 0, `import #${id} cancelled`, c);
}
const after = await snapshot();
ok(JSON.stringify(after) === JSON.stringify(before), "published questions, quiz_attempts, free_flashcard_deck and drafts: identical to before", { before, after });

await sql.end();
console.log(failures ? `\n${failures} FAILED` : "\nall scenarios passed");
process.exit(failures ? 1 : 0);
