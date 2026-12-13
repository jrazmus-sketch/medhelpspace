/**
 * Fidelity test of the lesson importer (I2 + I3) — Karina's rule: "an import of an example generated from the CURRENT
 * content must yield 'sem alterações' for every item; any exception is reported and explained".
 *
 * For each resource it takes the corpus exported from the test database (every published lesson as the lesson model:
 * scripts/importacao/exportar-licoes.ts), writes ONE batch Word document with all of them (the same generator that
 * makes the downloadable templates: scripts/importacao/gerar-modelos-licoes.py --corpus), reads that document back with
 * the importer's own reader and parser, and runs the importer's own analysis (runPipeline: the server loader, the
 * picture comparison, the audio comparison) against the same database. Every item must come out "sem_alteracoes".
 *
 * Two passes: A) the document as the admin writes it (classification line, or "Página:"); B) with the "Slug:" line.
 * MedVoice audio: the text pass has no audio lines; a sample of lessons then gets its published audio (downloaded
 * from the CDN) as the file's audio and must come out "same".
 *
 * Read-only against the TEST environment: it refuses any API/database that is not 127.0.0.1. It writes only files
 * under <dir>.
 *
 * Run from app/ (env of the test environment, never production):
 *   node --env-file=.env.development.local --import ./tests/helpers/alias-hook.mjs scripts/importacao/fidelidade-licoes.ts <dir> [resource ...]
 * <dir> holds corpus-<resource>.json (exportar-licoes.ts). Writes <dir>/fidelidade-<resource>.json and prints a summary.
 * Exit code 1 when an item is not "sem_alteracoes" in pass B (pass A ambiguities are reported, not fatal).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import dns from "node:dns";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAdminClient } from "@/lib/supabase/admin";
import { readLessonsFile } from "@/lib/import/licoes/arquivo-licoes";
import { sanitizeLessonFile } from "@/lib/import/licoes/sanear";
import { runPipeline } from "@/lib/import/licoes/registro-server";
import { LESSON_RESOURCES, type LessonResource } from "@/lib/import/licoes/recursos";
import type { LessonFileInput } from "@/lib/import/licoes/tipos";
import { audioStem, publishedModel } from "@/lib/import/licoes/analise-licoes";
import { normBlocks, type Block } from "@/lib/import/licoes/modelo";
import { decorate, stripStructure } from "@/lib/import/licoes/recursos";

dns.setDefaultResultOrder("ipv4first"); // Bunny is unreachable over IPv6 from this machine

const apiUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
if (!/^http:\/\/127\.0\.0\.1:(56321|55321)\b/.test(apiUrl)) {
  console.error(`test environment only: NEXT_PUBLIC_SUPABASE_URL is ${apiUrl || "(empty)"}`);
  process.exit(2);
}
const args = process.argv.slice(2);
const mi = args.indexOf("--modelos");
const modelosDir = mi >= 0 ? args.splice(mi, 2)[1] : null; // --modelos <dir>: also analyse the downloadable templates and examples
const [dir, ...only] = args;
if (!dir) {
  console.error("usage: fidelidade-licoes.ts <dir> [resource ...] [--modelos <dir with the generated .docx>]");
  process.exit(2);
}
const FILE_STEM: Record<string, string> = { resumos: "resumos", revalida_up: "revalida-up", formula: "formula-medhelp", paginas_60d: "paginas-60d", medvoice: "medvoice" };
const resources = (only.length ? only : [...LESSON_RESOURCES]) as LessonResource[];
const GEN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../scripts/importacao/gerar-modelos-licoes.py");
const PYTHON = process.env.PYTHON ?? "python";

type CorpusLesson = { title: string; audioUrl: string | null; audioFile: string | null; lessonId: number; pageId: number; lossy: string[]; hasRaw: boolean };
type Row = { seq: number; title: string; status: string; codes: string[]; diff: string | null };

function generate(resource: LessonResource, withSlug: boolean): string {
  const src = path.join(dir, `corpus-${resource}.json`);
  let corpus = JSON.parse(readFileSync(src, "utf8"));
  if (resource === "medvoice") {
    // text pass: no audio lines (the audio has its own sample below)
    corpus = { ...corpus, lessons: corpus.lessons.map((l: CorpusLesson) => ({ ...l, audioFile: null })) };
  }
  const tmp = path.join(dir, `corpus-${resource}-texto.json`);
  writeFileSync(tmp, JSON.stringify(corpus));
  const out = path.join(dir, `corpus-${resource}${withSlug ? "-slug" : ""}.docx`);
  const r = spawnSync(PYTHON, ["-P", GEN, "--corpus", tmp, "--out", out, ...(withSlug ? ["--slug"] : [])], { env: { ...process.env, PYTHONIOENCODING: "utf-8" }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`generator failed: ${r.stderr || r.stdout}`);
  return out;
}

async function analyze(resource: LessonResource, docx: string, tweak?: (input: LessonFileInput) => void) {
  const bytes = new Uint8Array(readFileSync(docx));
  const read = await readLessonsFile(resource, "lote", path.basename(docx), bytes);
  if (!read.ok) throw new Error(`reader: ${read.error}`);
  if (tweak) tweak(read.input);
  const clean = sanitizeLessonFile(read.input);
  if (!clean || clean === "TOO_MANY") throw new Error(`sanitizer refused the file (${String(clean)})`);
  const images = new Map<string, { bytes: Uint8Array; contentType: string; name: string }>();
  for (const im of clean.images) {
    const b = read.imageBytes.get(im.sha256);
    if (b) images.set(im.sha256, { bytes: b, contentType: im.contentType, name: im.name });
  }
  const admin = createAdminClient();
  const { items, registry } = await runPipeline(admin, clean, new Map(), images);
  return { input: clean, items, registry, fileIssues: clean.fileIssues.map((i) => i.code) };
}

/** First block (canonical form) where the published body and the file's body differ: what text alone does not show. */
function blockDiff(resource: LessonResource, published: string, fileBlocks: Block[]): string | null {
  const a = normBlocks(publishedModel(published, resource).blocks).map((b) => JSON.stringify(b));
  const b = normBlocks(stripStructure(decorate(fileBlocks, resource), resource)).map((x) => JSON.stringify(x));
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? "") !== (b[i] ?? "")) return `block ${i + 1}: published ${(a[i] ?? "(none)").slice(0, 300)} / file ${(b[i] ?? "(none)").slice(0, 300)}`;
  return null;
}

function firstDiff(before: string[], after: string[]): string | null {
  const n = Math.max(before.length, after.length);
  for (let i = 0; i < n; i++) if ((before[i] ?? "") !== (after[i] ?? "")) return `line ${i + 1}: published «${(before[i] ?? "").slice(0, 120)}» / file «${(after[i] ?? "").slice(0, 120)}»`;
  return null;
}

async function pass(resource: LessonResource, withSlug: boolean) {
  const docx = generate(resource, withSlug);
  const { input, items, registry, fileIssues } = await analyze(resource, docx);
  const rows: Row[] = items.map((it) => {
    let diff: string | null = null;
    if (it.status !== "sem_alteracoes") {
      diff = firstDiff(it.before, it.after);
      const lesson = it.page && it.lesson ? registry.pages.find((p) => p.id === it.page!.id)?.lessons.find((l) => l.id === it.lesson!.id) : null;
      const src = input.lessons.find((l) => l.seq === it.seq);
      if (lesson && src) diff = [diff, blockDiff(resource, lesson.bodyHtml, src.blocks)].filter(Boolean).join(" || ") || null;
    }
    return { seq: it.seq, title: it.title, status: it.status, codes: it.issues.map((i) => i.code), diff };
  });
  const tally: Record<string, number> = {};
  for (const r of rows) tally[r.status] = (tally[r.status] ?? 0) + 1;
  const codes: Record<string, number> = {};
  for (const r of rows) if (r.status !== "sem_alteracoes") for (const c of new Set(r.codes)) codes[c] = (codes[c] ?? 0) + 1;
  return { lessons: input.lessons.length, fileIssues, tally, codes, exceptions: rows.filter((r) => r.status !== "sem_alteracoes") };
}

async function audioSample(resource: LessonResource): Promise<unknown> {
  const corpus = JSON.parse(readFileSync(path.join(dir, `corpus-${resource}.json`), "utf8")) as { lessons: CorpusLesson[] };
  const picks = corpus.lessons.filter((l) => l.audioUrl).slice(0, 3);
  const downloaded: { title: string; name: string; size: number; sha256: string }[] = [];
  for (const l of picks) {
    try {
      const res = await fetch(l.audioUrl!);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      downloaded.push({ title: l.title, name: `${audioStem(l.audioUrl)}_M.mp3`, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    } catch (e) {
      return { checked: false, reason: `the CDN could not be reached (${(e as Error).message})` };
    }
  }
  const docx = generate(resource, true);
  const { items } = await analyze(resource, docx, (input) => {
    for (const d of downloaded) {
      const lesson = input.lessons.find((l) => l.title === d.title);
      if (lesson) lesson.audioFile = d.name;
      input.audios.push({ name: d.name, size: d.size, sha256: d.sha256 });
    }
  });
  return {
    checked: true,
    samples: downloaded.map((d) => {
      const it = items.find((x) => x.title === d.title);
      return { title: d.title, audio: it?.audio.state ?? "no item", status: it?.status ?? null };
    }),
  };
}

/** The downloadable files: the examples must import as "sem alterações"; the blank templates must be read without a crash. */
async function templates(resource: LessonResource, mode: "individual" | "lote"): Promise<unknown> {
  const out: Record<string, unknown> = {};
  for (const kind of ["exemplo", "modelo"]) {
    const file = path.join(modelosDir!, `${kind}-${FILE_STEM[resource]}-${mode}-v1.docx`);
    const { input, items, fileIssues } = await analyze(resource, file);
    const tally: Record<string, number> = {};
    for (const it of items) tally[it.status] = (tally[it.status] ?? 0) + 1;
    out[`${kind}-${mode}`] = {
      lessons: input.lessons.length,
      tally,
      fileIssues,
      codes: [...new Set(items.flatMap((i) => i.issues.map((x) => x.code)))],
      exceptions: kind === "exemplo" ? items.filter((i) => i.status !== "sem_alteracoes").map((i) => ({ title: i.title, status: i.status, codes: i.issues.map((x) => x.code) })) : undefined,
    };
  }
  return out;
}

let failed = false;
for (const resource of resources) {
  const started = Date.now();
  const result: Record<string, unknown> = { resource };
  try {
    result.passA = await pass(resource, false);
    result.passB = await pass(resource, true);
    if (resource === "medvoice") result.audio = await audioSample(resource);
    if (modelosDir) result.templates = { individual: await templates(resource, "individual"), lote: await templates(resource, "lote") };
  } catch (e) {
    result.error = (e as Error).message;
    failed = true;
  }
  writeFileSync(path.join(dir, `fidelidade-${resource}.json`), JSON.stringify(result, null, 1));
  const b = result.passB as { lessons: number; tally: Record<string, number>; exceptions: Row[] } | undefined;
  const a = result.passA as { lessons: number; tally: Record<string, number> } | undefined;
  console.log(`\n== ${resource} (${Math.round((Date.now() - started) / 1000)} s) ==`);
  if (result.error) console.log("ERROR", result.error);
  if (a) console.log("pass A (classification / page):", JSON.stringify(a.tally));
  if (b) {
    console.log("pass B (with slug):", JSON.stringify(b.tally));
    for (const e of b.exceptions.slice(0, 12)) console.log(`  - [${e.status}] ${e.title}: ${[...new Set(e.codes)].join(", ")}${e.diff ? ` | ${e.diff}` : ""}`);
    if (b.exceptions.length) failed = true;
  }
  if (result.audio) console.log("audio sample:", JSON.stringify(result.audio));
  if (result.templates) {
    for (const [mode, byKind] of Object.entries(result.templates as Record<string, Record<string, { lessons: number; tally: Record<string, number>; codes: string[]; fileIssues: string[]; exceptions?: unknown[] }>>)) {
      for (const [k, v] of Object.entries(byKind)) {
        console.log(`  ${k}: ${v.lessons} lessons ${JSON.stringify(v.tally)} fileIssues=${v.fileIssues.join(",") || "-"}${k.startsWith("modelo") ? ` codes=${v.codes.join(",")}` : ""}`);
        if (k.startsWith("exemplo") && v.exceptions?.length) { console.log("    EXCEPTIONS", JSON.stringify(v.exceptions)); failed = true; }
      }
      void mode;
    }
  }
}
process.exit(failed ? 1 : 0);
