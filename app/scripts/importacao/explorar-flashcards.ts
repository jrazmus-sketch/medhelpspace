/** Read-only exploration: parse real Flashcards .docx files and analyse them against the copy (no write). */
import { mock } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import postgres from "postgres";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "..", "..");
const file = (...p: string[]) => pathToFileURL(path.join(APP, ...p)).href;
for (const line of readFileSync(path.join(APP, ".env.development.local"), "utf8").split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
if (!/^http:\/\/127\.0\.0\.1:56321\/?$/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "") || !/@127\.0\.0\.1:56322\//.test(process.env.DATABASE_URL ?? "")) throw new Error("refusing to run: not the test copy");
const sql = postgres(process.env.DATABASE_URL as string, { max: 1 });
const [editor] = await sql`select id from profiles where role in ('super_admin','content_admin') order by role desc, created_at limit 1`;
mock.module(file("src", "lib", "supabase", "server.ts"), {
  namedExports: { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: editor.id } } }) }, from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { role: "super_admin" } }) }) }) }) }) },
});
mock.module(file("node_modules", "next", "cache.js"), { namedExports: { revalidatePath: () => {} } });
const { analyzeFlashcards } = await import("@/actions/importacao-flashcards");
const { readDocx } = await import("@/lib/import/docx-reader");
const { parseFlashcards } = await import("@/lib/import/flashcards");

function walk(d: string): string[] {
  return readdirSync(d).flatMap((n) => {
    const p = path.join(d, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".docx") ? [p] : [];
  });
}
const root = process.argv[2];
const files = statSync(root).isDirectory() ? walk(root) : [root];
let seq = 0;
const cards: import("@/lib/import/flashcards").ParsedFcCard[] = [];
const bad: string[] = [];
for (const f of files) {
  const bytes = new Uint8Array(readFileSync(f));
  const pf = parseFlashcards(await readDocx(bytes));
  if (pf.fileIssues.length) bad.push(path.basename(f) + " " + JSON.stringify(pf.fileIssues));
  for (const c of pf.cards) cards.push({ ...c, seq: ++seq });
}
console.log("files", files.length, "cards", cards.length, "file-level problems", bad.length, bad.slice(0, 5));
const r = await analyzeFlashcards({ fileName: "x.docx", fileSha256: createHash("sha256").update("x").digest("hex"), fileSize: 1, templateVersion: 1, mode: "lote", cards });
if (!r.ok) throw new Error(JSON.stringify(r));
const counts: Record<string, number> = {};
for (const a of r.items) counts[a.status] = (counts[a.status] ?? 0) + 1;
console.log("statuses", counts);
const codes: Record<string, number> = {};
for (const a of r.items) for (const i of a.issues) codes[i.issue.code] = (codes[i.issue.code] ?? 0) + 1;
console.log("issue codes", codes);
const show = (st: string, n = 4) => r.items.filter((a) => a.status === st).slice(0, n).forEach((a) => console.log(st, a.specialty, "|", a.subject, "|", a.front.slice(0, 80), "|", JSON.stringify(a.issues.map((i) => i.issue.code)), a.target?.changed, a.candidates.map((c) => c.similarity + "%").join(",")));
for (const s of ["alterado", "conferencia", "erro", "novo"]) show(s);
console.log("distribution rows", r.distribution.length, "absent total", r.distribution.reduce((s, d) => s + d.absent, 0));
console.log(r.distribution.filter((d) => d.counts.sem_alteracoes !== (d.counts.novo + d.counts.alterado + d.counts.conferencia + d.counts.erro + d.counts.sem_alteracoes)).slice(0, 8).map((d) => `${d.title}: ${JSON.stringify(d.counts)} absent ${d.absent}`));
await sql.end();
