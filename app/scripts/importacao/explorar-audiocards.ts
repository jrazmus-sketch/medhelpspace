/**
 * Read-only exploration: the names of Karina's real AudioCard deliveries (a folder of .mp3 files) analysed against the
 * test copy through the real action. Nothing is written. By default only the NAMES and sizes are used; with --hash the
 * bytes are also hashed (only hashed, never played or executed) and compared with the published audio, which reads
 * each matching file from the public CDN (a GET like any student's, after a HEAD that compares the sizes).
 *   node --import ./tests/helpers/alias-hook.mjs --experimental-test-module-mocks scripts/importacao/explorar-audiocards.ts <folder> [--hash]
 */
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
const { analyzeAudioImport } = await import("@/actions/importacao-audiocards");
const { looksLikeMp3 } = await import("@/lib/import/audiocards");

function walk(d: string): string[] {
  return readdirSync(d).flatMap((n) => {
    const p = path.join(d, n);
    return statSync(p).isDirectory() ? walk(p) : p.toLowerCase().endsWith(".mp3") ? [p] : [];
  });
}
const root = process.argv[2];
const hash = process.argv.includes("--hash");
const paths = statSync(root).isDirectory() ? walk(root) : [root];
const files = paths.map((p, seq) => {
  const st = statSync(p);
  let sha256: string | null = null;
  let mp3 = true;
  if (hash) {
    const bytes = new Uint8Array(readFileSync(p));
    sha256 = createHash("sha256").update(bytes).digest("hex");
    mp3 = looksLikeMp3(bytes);
  }
  return { seq, path: path.relative(root, p).split(path.sep).join("/"), size: st.size, sha256, mp3, readable: true };
});
const r = await analyzeAudioImport({ fileName: "entrega.zip", fileSha256: createHash("sha256").update("x").digest("hex"), fileSize: 1, mode: "lote", files, ignored: [] });
if (!r.ok) throw new Error(JSON.stringify(r));
const counts: Record<string, number> = {};
for (const a of r.items) counts[a.status] = (counts[a.status] ?? 0) + 1;
console.log("files", files.length, "statuses", counts, "hash", hash);
const codes: Record<string, number> = {};
for (const a of r.items) for (const i of a.issues) codes[i.issue.code] = (codes[i.issue.code] ?? 0) + 1;
console.log("issue codes", codes);
for (const a of r.items) {
  if (a.status === "sem_alteracoes") continue;
  console.log(a.status.padEnd(14), a.path.padEnd(70), "->", a.lesson ? `${a.lesson.specialty} · ${a.lesson.topic}` : "(none)", JSON.stringify(a.issues.map((i) => i.issue.code)), a.candidates.slice(0, 3).map((c) => `${c.specialty}·${c.topic}`).join(" | "));
}
await sql.end();
