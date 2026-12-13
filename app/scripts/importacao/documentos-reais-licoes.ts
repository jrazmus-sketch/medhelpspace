/**
 * Lesson import (I2 + I3): runs Karina's REAL documents through the importer's own reader and analysis against the
 * TEST database (the production copy), and prints what the review screen would show. Read-only: nothing is written,
 * the documents are only read, never executed. Refuses any API that is not 127.0.0.1.
 *
 * Run from app/ (env of the test environment):
 *   node --env-file=.env.development.local --import ./tests/helpers/alias-hook.mjs scripts/importacao/documentos-reais-licoes.ts <resource> <mode> <path> [<path> ...]
 *
 *   <resource>  resumos | revalida_up | formula | paginas_60d | medvoice
 *   <mode>      individual | lote
 *   <path>      a .docx, a .zip, or a DIRECTORY (MedVoice: every .docx and .mp3 directly inside it become one .zip, as
 *               Karina sends them; other resources: every .docx of the directory, one analysis per file)
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import dns from "node:dns";
import path from "node:path";
import { zipSync } from "fflate";
import { createAdminClient } from "@/lib/supabase/admin";
import { readLessonsFile } from "@/lib/import/licoes/arquivo-licoes";
import { sanitizeLessonFile } from "@/lib/import/licoes/sanear";
import { runPipeline } from "@/lib/import/licoes/registro-server";
import { isLessonResource, type LessonResource } from "@/lib/import/licoes/recursos";
import { publishedModel } from "@/lib/import/licoes/analise-licoes";
import { decorate, stripStructure } from "@/lib/import/licoes/recursos";
import { normBlocks } from "@/lib/import/licoes/modelo";

dns.setDefaultResultOrder("ipv4first");

if (!/^http:\/\/127\.0\.0\.1:(56321|55321)\b/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "")) {
  console.error(`test environment only: NEXT_PUBLIC_SUPABASE_URL is ${process.env.NEXT_PUBLIC_SUPABASE_URL ?? "(empty)"}`);
  process.exit(2);
}
const [, , resourceArg, modeArg, ...paths] = process.argv;
if (!isLessonResource(resourceArg) || (modeArg !== "individual" && modeArg !== "lote") || !paths.length) {
  console.error("usage: documentos-reais-licoes.ts <resource> <individual|lote> <path|dir> ...");
  process.exit(2);
}
const resource: LessonResource = resourceArg;
const mode = modeArg;

async function run(label: string, bytes: Uint8Array) {
  const read = await readLessonsFile(resource, mode, label, bytes);
  if (!read.ok) {
    console.log(`\n### ${label}: not read (${read.error})`);
    return;
  }
  const clean = sanitizeLessonFile(read.input);
  if (!clean || clean === "TOO_MANY") {
    console.log(`\n### ${label}: refused by the sanitizer (${String(clean)})`);
    return;
  }
  const images = new Map<string, { bytes: Uint8Array; contentType: string; name: string }>();
  for (const im of clean.images) {
    const b = read.imageBytes.get(im.sha256);
    if (b) images.set(im.sha256, { bytes: b, contentType: im.contentType, name: im.name });
  }
  const { items, registry } = await runPipeline(createAdminClient(), clean, new Map(), images);
  const tally: Record<string, number> = {};
  for (const it of items) tally[it.status] = (tally[it.status] ?? 0) + 1;
  console.log(`\n### ${label}: ${clean.lessons.length} lesson(s) ${JSON.stringify(tally)}  file issues: ${clean.fileIssues.map((i) => i.code).join(", ") || "-"}; ignored sections: ${clean.ignored.map((g) => g.title).join(", ") || "-"}; audios: ${clean.audios.length}`);
  for (const it of items) {
    const lesson = it.page && it.lesson ? registry.pages.find((p) => p.id === it.page!.id)?.lessons.find((l) => l.id === it.lesson!.id) : null;
    const src = clean.lessons.find((l) => l.seq === it.seq);
    let diff = "";
    if (it.status !== "sem_alteracoes" && lesson && src) {
      const a = normBlocks(publishedModel(lesson.bodyHtml, resource).blocks).map((b) => JSON.stringify(b));
      const b = normBlocks(stripStructure(decorate(src.blocks, resource), resource)).map((x) => JSON.stringify(x));
      let n = 0;
      const diffs: string[] = [];
      for (let i = 0; i < Math.max(a.length, b.length) && n < 2; i++) {
        if ((a[i] ?? "") !== (b[i] ?? "")) {
          diffs.push(`block ${i + 1}: published ${(a[i] ?? "(none)").slice(0, 220)} / file ${(b[i] ?? "(none)").slice(0, 220)}`);
          n++;
        }
      }
      diff = ` [blocks published ${a.length}, file ${b.length}] ${diffs.join(" || ")}`;
    }
    console.log(`  - [${it.status}] "${it.title}" -> ${it.page ? `${it.page.title} (#${it.page.id})` : "no page"} via ${it.matchedBy}; ${it.issues.map((i) => i.code + (i.params && ["UNSUPPORTED_OBJECT", "HIGHLIGHT_NOT_REPRODUCED", "FORMAT_NOT_REPRODUCED", "HEADING_LEVEL", "AUDIO_MISSING_FILE", "PAGE_HAS_DRAFT"].includes(i.code) ? `(${Object.values(i.params).join(" / ")})` : "")).join(", ")}${diff}`);
  }
}

function readZipOf(dir: string): Uint8Array {
  const files: Record<string, [Uint8Array, { level: 0 }]> = {};
  for (const f of readdirSync(dir)) {
    if (!/\.(docx|mp3)$/i.test(f)) continue;
    files[f] = [new Uint8Array(readFileSync(path.join(dir, f))), { level: 0 }];
  }
  return zipSync(files);
}

for (const p of paths) {
  if (statSync(p).isDirectory()) {
    if (resource === "medvoice") await run(`${path.basename(p)}.zip`, readZipOf(p));
    else for (const f of readdirSync(p).filter((x) => /\.docx$/i.test(x))) await run(f, new Uint8Array(readFileSync(path.join(p, f))));
  } else {
    await run(path.basename(p), new Uint8Array(readFileSync(p)));
  }
}
process.exit(0);
