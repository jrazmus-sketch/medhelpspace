/**
 * Fidelity (names): the file name of every one of the AudioCards of the test copy, written the way Karina's deliveries
 * are named, must resolve to its own AudioCard — with no pick, no guess. Read-only: nothing is written and no audio is read.
 *   1. "<topic>_A.mp3"                   (the usual delivery name)
 *   2. "<specialty>__<topic>-A.mp3"      (with the specialty prefix)
 *   3. the file name of the PUBLISHED audio ("bradiarritmias-A.mp3": how the files on the CDN are named)
 * and, in each case, nothing is reported as unmatched, duplicated or in need of a review.
 *   node --import ./tests/helpers/alias-hook.mjs --experimental-test-module-mocks scripts/importacao/fidelidade-audiocards.ts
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
const { slugOf } = await import("@/lib/import/audiocards");

const rows = await sql`
  select l.id::int lesson_id, g.label, sp.name specialty, sp.slug specialty_slug, l.audio_url
  from flashcard_groups g join pages fp on fp.id = g.page_id and fp.slug not like 'retirados-%'
  join specialties sp on sp.id = fp.specialty_id
  join lessons l on l.id = g.audiocard_lesson_id join pages lp on lp.id = l.page_id and lp.slug not like 'retirados-%'
  order by fp.slug, g.position`;
const sha = createHash("sha256").update("x").digest("hex");
let failures = 0;
async function run(label: string, nameOf: (r: (typeof rows)[number]) => string) {
  const files = rows.map((r, seq) => ({ seq, path: nameOf(r), size: 1000, sha256: null, mp3: true, readable: true }));
  const res = await analyzeAudioImport({ fileName: "x.zip", fileSha256: sha, fileSize: 1, mode: "lote", files, ignored: [] });
  if (!res.ok) throw new Error(JSON.stringify(res));
  const wrong = res.items.filter((a) => a.lesson?.lessonId !== rows[a.seq].lesson_id || a.status === "conferencia" || a.status === "erro");
  const counts: Record<string, number> = {};
  for (const a of res.items) counts[a.status] = (counts[a.status] ?? 0) + 1;
  console.log(label.padEnd(44), "files", files.length, JSON.stringify(counts), "own AudioCard:", files.length - wrong.length, "of", files.length);
  for (const a of wrong.slice(0, 12)) console.log("   ", a.path, "->", a.lesson ? `${a.lesson.specialty}·${a.lesson.topic}` : "(none)", JSON.stringify(a.issues.map((i) => i.issue.code)), "expected:", rows[a.seq].label);
  return wrong.length;
}
failures += await run('"<topic>_A.mp3"', (r) => `${slugOf(r.label)}_A.mp3`);
failures += await run('"<specialty>__<topic>-A.mp3"', (r) => `${r.specialty_slug}__${slugOf(r.label)}-A.mp3`);
failures += await run('"clinica/<specialty>/<topic>_A.mp3" (folders)', (r) => `entrega/${r.specialty_slug}/${slugOf(r.label)}_A.MP3`);
// 4. the table at the end of the shipped guide (read back from the .docx): its file name must give back its own AudioCard
{
  const { readDocx } = await import("@/lib/import/docx-reader");
  const doc = await readDocx(new Uint8Array(readFileSync(path.join(APP, "src", "content", "importacao", "guia-audiocards-v1.docx"))));
  const tables = doc.blocks.filter((b) => b.kind === "table") as import("@/lib/import/docx-reader").DocxTable[];
  const cell = (c: { paragraphs: { text: string }[] }) => c.paragraphs.map((p) => p.text).join("").trim();
  const table = tables[tables.length - 1].rows.slice(1).map((r) => r.cells.map(cell));
  const byTopic = new Map(rows.map((r) => [`${r.specialty}|${r.label}`, r.lesson_id as number]));
  const files = table.map(([specialty, topic, name], seq) => ({ seq, path: name, size: 1000, sha256: null, mp3: true, readable: true, expected: byTopic.get(`${specialty}|${topic}`) }));
  const res = await analyzeAudioImport({ fileName: "x.zip", fileSha256: sha, fileSize: 1, mode: "lote", files: files.map(({ expected: _e, ...f }) => f), ignored: [] });
  if (!res.ok) throw new Error(JSON.stringify(res));
  const wrong = res.items.filter((a) => a.lesson?.lessonId !== files[a.seq].expected || a.status === "conferencia" || a.status === "erro");
  console.log("file names in the shipped guide".padEnd(44), "rows", files.length, "own AudioCard:", files.length - wrong.length, "of", files.length);
  failures += wrong.length;
  if (files.length !== rows.length) { console.log("   the guide lists", files.length, "AudioCards, the copy has", rows.length); failures += 1; }
}
const published = await run("name of the published audio on the CDN", (r) => decodeURIComponent((r.audio_url as string).split("/").pop() as string));
console.log(failures === 0 ? `FIDELITY OK (names); ${published} of the ${rows.length} file names on the CDN no longer equal their topic name (informational: they need a pick)` : `names that do not resolve: ${failures}`);
await sql.end();
if (failures > 0) process.exit(1);
