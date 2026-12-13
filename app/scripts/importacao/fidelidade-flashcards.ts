/**
 * Fidelity test of the Flashcards import (Etapa I5): a Word file made from the CURRENT published content of every deck
 * (scripts/importacao/gerar-modelos-flashcards.py --fidelidade) must be read and analysed, with the app's own code, as
 * "sem alterações" for EVERY card. Read-only: it calls analyzeFlashcards only (nothing is written).
 *
 *   node --import ./tests/helpers/alias-hook.mjs --experimental-test-module-mocks scripts/importacao/fidelidade-flashcards.ts <dir-with-the-18-docx>
 *   node ... scripts/importacao/fidelidade-flashcards.ts --exemplos            (the shipped examples and blank models)
 */
import { mock } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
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

const arg = process.argv[2];
let failures = 0;
async function analyse(docx: string) {
  const bytes = new Uint8Array(readFileSync(docx));
  const pf = parseFlashcards(await readDocx(bytes));
  const sha = createHash("sha256").update(bytes).digest("hex");
  const r = await analyzeFlashcards({ fileName: path.basename(docx), fileSha256: sha, fileSize: bytes.length, templateVersion: pf.templateVersion, mode: "lote", cards: pf.cards });
  return { pf, r };
}

if (arg === "--exemplos") {
  const dir = path.join(APP, "src", "content", "importacao");
  for (const f of readdirSync(dir).filter((n) => /flashcards-.*\.docx$/.test(n) && !n.startsWith("guia"))) {
    const { pf, r } = await analyse(path.join(dir, f));
    if (!r.ok) {
      console.log(f, "analysis failed", r);
      failures++;
      continue;
    }
    const st: Record<string, number> = {};
    for (const a of r.items) st[a.status] = (st[a.status] ?? 0) + 1;
    const isModel = f.startsWith("modelo");
    const good = isModel ? r.items.length > 0 && r.items.every((a) => a.status === "erro" && a.issues.some((i) => i.issue.code === "PLACEHOLDER_LEFT")) : r.items.length > 0 && r.items.every((a) => a.status === "sem_alteracoes");
    console.log(good ? "  ok  " : "  FAIL", f, `template ${pf.templateId} v${pf.templateVersion}`, `${pf.topics.length} topics`, JSON.stringify(st), isModel ? "(blank model: every card refused as a placeholder)" : "(example: every card unchanged)");
    if (!good) failures++;
  }
} else {
  const dir = arg;
  let total = 0;
  const counts: Record<string, number> = {};
  const notices: Record<string, number> = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".docx")).sort()) {
    const { pf, r } = await analyse(path.join(dir, f));
    if (!r.ok) {
      console.log(f, "analysis failed", r);
      failures++;
      continue;
    }
    const bad = r.items.filter((a) => a.status !== "sem_alteracoes");
    total += r.items.length;
    for (const a of r.items) {
      counts[a.status] = (counts[a.status] ?? 0) + 1;
      for (const i of a.issues) notices[i.issue.code] = (notices[i.issue.code] ?? 0) + 1;
    }
    if (pf.fileIssues.length) {
      console.log("  FILE", f, JSON.stringify(pf.fileIssues));
      failures++;
    }
    if (bad.length) {
      failures++;
      console.log("  FAIL", f, `${bad.length} of ${r.items.length}`, bad.slice(0, 3).map((a) => `${a.status} ${a.subject} #${a.number}: ${a.front.slice(0, 60)} ${JSON.stringify(a.issues.map((i) => i.issue.code))}`));
    }
  }
  console.log("cards", total, JSON.stringify(counts), "issue codes", JSON.stringify(notices));
}
console.log(failures === 0 ? "FIDELITY OK" : `FIDELITY FAILURES: ${failures}`);
await sql.end();
if (failures) process.exitCode = 1;
