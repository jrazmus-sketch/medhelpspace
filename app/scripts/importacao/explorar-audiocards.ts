/**
 * Read-only exploration: the names of Karina's real AudioCard deliveries (a folder of .mp3 files) analysed against the
 * test copy through the real action. Nothing is written. By default only the NAMES and sizes are used; with --hash the
 * bytes are also hashed (only hashed, never played or executed) and compared with the published audio, which reads
 * each matching file from the public CDN (a GET like any student's, after a HEAD that compares the sizes).
 *   node --import ./tests/helpers/alias-hook.mjs --experimental-test-module-mocks scripts/importacao/explorar-audiocards.ts <folder> [--hash]
 *
 * With a real delivery .zip instead of a folder, the zip is read the way the browser reads it (central directory, one entry
 * at a time, hashed and compared with the published audio) and, with --store-and-cancel[=N], at most N of its writable
 * files are sent to the protected storage through the real actions and the import is cancelled again straight away
 * (nothing is published: the publication function is not even imported here).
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
const A = await import("@/actions/importacao-audiocards");
const { analyzeAudioImport } = A;
const { looksLikeMp3 } = await import("@/lib/import/audiocards");
const { inspectAudioZip } = await import("@/lib/import/zip-audio");
const { readZipEntry } = await import("@/lib/import/zip-leitor");
const { openAsBlob } = await import("node:fs");

function walk(d: string): string[] {
  return readdirSync(d).flatMap((n) => {
    const p = path.join(d, n);
    return statSync(p).isDirectory() ? walk(p) : p.toLowerCase().endsWith(".mp3") ? [p] : [];
  });
}
const root = process.argv[2];
const hash = process.argv.includes("--hash");
const isZip = /\.zip$/i.test(root);
let files: { seq: number; path: string; size: number; sha256: string | null; mp3: boolean; readable: boolean }[];
let zipBlob: Blob | null = null;
let zipInfo: Awaited<ReturnType<typeof inspectAudioZip>> | null = null;
if (isZip) {
  zipBlob = await openAsBlob(root);
  const t0 = Date.now();
  zipInfo = await inspectAudioZip(zipBlob);
  files = zipInfo.files;
  const reasons: Record<string, number> = {};
  for (const g of zipInfo.ignored) reasons[g.reason] = (reasons[g.reason] ?? 0) + 1;
  console.log("zip", path.basename(root), "MP3 entries", files.length, "left out", JSON.stringify(reasons), "read in", Math.round((Date.now() - t0) / 1000), "s; unreadable:", files.filter((f) => !f.readable).length, "not mp3 content:", files.filter((f) => !f.mp3).length);
} else {
  const paths = statSync(root).isDirectory() ? walk(root) : [root];
  files = paths.map((p, seq) => {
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
}
const input = { fileName: path.basename(root), fileSha256: zipInfo?.manifestSha ?? createHash("sha256").update("x").digest("hex"), fileSize: zipBlob?.size ?? 1, mode: (files.length === 1 ? "individual" : "lote") as "individual" | "lote", files, ignored: zipInfo?.ignored ?? [] };
const r = await analyzeAudioImport(input);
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
const storeN = process.argv.find((a) => a.startsWith("--store-and-cancel"));
if (storeN && zipBlob && zipInfo) {
  const n = Number(storeN.split("=")[1] ?? 3);
  const chosen = r.items.filter((a) => a.status === "novo" || a.status === "alterado").slice(0, n);
  const started = await A.startAudioImport(input, chosen.map((a) => ({ seq: a.seq, include: true })));
  if (!started.ok) {
    console.log("nothing was stored:", started.error, "(no file of this zip is writable)");
    await sql.end();
    process.exit(0);
  }
  for (const q of started.queue) {
    const bytes = await readZipEntry(zipBlob, zipInfo.entries.get(q.seq)!);
    const body = new FormData();
    body.set("importId", String(started.importId));
    body.set("seq", String(q.seq));
    body.set("file", new File([bytes as BlobPart], path.basename(q.path), { type: "audio/mpeg" }));
    console.log("stored", path.basename(q.path), JSON.stringify(await A.uploadAudioImportFile(body)), Math.round(bytes.length / 1024), "KB");
  }
  const [{ n: pend }] = await sql`select count(*)::int n from lesson_audio_pending`;
  const [{ n: objs }] = await sql`select count(*)::int n from storage.objects where bucket_id = 'audio-rascunho'`;
  console.log("pending rows", pend, "protected objects", objs);
  console.log("cancel", JSON.stringify(await A.cancelAudioImport(started.importId)));
  const [{ n: pend2 }] = await sql`select count(*)::int n from lesson_audio_pending`;
  const [{ n: objs2 }] = await sql`select count(*)::int n from storage.objects where bucket_id = 'audio-rascunho'`;
  console.log("after cancel: pending rows", pend2, "protected objects", objs2);
}
await sql.end();
