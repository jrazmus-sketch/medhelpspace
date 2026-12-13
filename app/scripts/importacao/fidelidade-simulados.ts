/**
 * Fidelity test of the Pegada INEP / Mini Simulados / Simulados 100Q importer (Etapa I4).
 *
 * Input: a read-only dump of the COPY database (pages + questions) and one Word document per page with EVERY published
 * question, written by scripts/importacao/gerar-modelos-simulados.py from that same dump (published HTML -> Word).
 * Each document is read, parsed and built with src/lib/import (the modules the admin uses) and analysed against the
 * dump exactly as the Server Action does. The expected result is "sem alterações" for every question; any other
 * result is listed with its reason. Strictly: for "sem alterações" the merged copy must also be IDENTICAL, byte for
 * byte, to the published one (the analysis' own equivalence rule is not allowed to hide a difference).
 *
 * Read-only: no database connection, no network. Run from app/:
 *   node --import ./tests/helpers/alias-hook.mjs scripts/importacao/fidelidade-simulados.ts <dump.json> <dir-with-docx> <images-dir> [report.json]
 * Exit code 1 when a difference is not "sem alterações".
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readDocx } from "@/lib/import/docx-reader";
import { buildSimQuestion, parseSimulados, type SimResource } from "@/lib/import/simulados";
import { analyzeSimItem, fileNumbersByPage, normName, publishedFigureUrls, simPageKey, type SimContext, type SimPageEntry, type SimParsedItem } from "@/lib/import/analise-simulados";

type DumpQuestion = { id: number; position: number; question: string; answers: { text: string; correct: boolean; feedback?: string }[]; media_url: string | null; explanation_html: string | null };
type DumpPage = { id: number; slug: string; title: string; status: string; content_module_id: number | null; specialty: string | null; drafts: number; questions: DumpQuestion[] };

const EXEMPLOS = process.argv.includes("--exemplos");
const [dumpPath, docDir, imgDir, reportPath] = process.argv.slice(2).filter((a) => a !== "--exemplos");
if (!dumpPath || !docDir || !imgDir) throw new Error("usage: fidelidade-simulados.ts <dump.json> <docx-dir> <images-dir> [report.json]");

const dump: DumpPage[] = JSON.parse(readFileSync(dumpPath, "utf8"));
const resourceOf = (p: DumpPage): SimResource => (/^pegada-inep-\d+$/.test(p.slug) ? "pegada_inep" : /^simulado-100q-\d+$/.test(p.slug) ? "simulados_100q" : "mini_simulados");

function imageFile(url: string): string {
  const ext = url.split(".").pop();
  return path.join(imgDir, `${createHash("sha1").update(url).digest("hex").slice(0, 16)}.${ext}`);
}

function contextFor(resource: SimResource): SimContext {
  const pages = new Map<string, SimPageEntry>();
  const specialties = new Map<string, string>();
  const imageHashes = new Map<string, string | null>();
  for (const p of dump) {
    if (resourceOf(p) !== resource) continue;
    const n = Number(/(\d+)$/.exec(p.slug)?.[1]);
    pages.set(simPageKey(resource, n, p.specialty), {
      id: p.id,
      slug: p.slug,
      title: p.title,
      status: p.status,
      specialty: p.specialty,
      eligible: true,
      hasDraft: p.drafts > 0,
      inModule60d: p.content_module_id != null,
      questions: p.questions.map((q) => ({
        questionId: q.id,
        position: q.position,
        content: {
          question: q.question ?? "",
          answers: (q.answers ?? []).map((a) => ({ text: a.text ?? "", correct: !!a.correct, feedback: a.feedback ?? "" })),
          media_url: q.media_url || null,
          explanation_html: q.explanation_html || null,
        },
      })),
    });
    if (p.specialty) specialties.set(normName(p.specialty), p.specialty);
  }
  for (const pe of pages.values()) {
    for (const lq of pe.questions) {
      for (const u of publishedFigureUrls(lq.content)) {
        const f = imageFile(u);
        imageHashes.set(u, existsSync(f) ? createHash("sha256").update(readFileSync(f)).digest("hex") : null);
      }
    }
  }
  return { pages, specialties, imageHashes, answersRecorded: new Map() };
}

type Row = { changed?: string[]; file: string; resource: SimResource; simulado: number | null; specialty: string | null; number: number | null; status: string; reasons: string[]; strictDiff?: string };

(async () => {
  const contexts: Partial<Record<SimResource, SimContext>> = {};
  const rows: Row[] = [];
  const fileProblems: { file: string; code: string }[] = [];
  const ignored: Record<string, number> = {};
  const noticeCounts: Record<string, number> = {};
  const raw = { question: 0, answers: 0, explanation: 0, total: 0 };
  const rawExamples: Record<string, string[]> = { question: [], answers: [], explanation: [] };
  const files = readdirSync(docDir).filter((f) => f.endsWith(".docx")).sort();
  for (const file of files) {
    const slug = file.replace(/\.docx$/, "");
    const page = dump.find((p) => p.slug === slug);
    // the shipped models/examples are named after the resource (--exemplos); the fidelity documents after the page
    const resource: SimResource | null = page ? resourceOf(page) : /pegada-inep/.test(file) ? "pegada_inep" : /mini-simulados/.test(file) ? "mini_simulados" : /simulados-100q/.test(file) ? "simulados_100q" : null;
    if (!resource || (EXEMPLOS && !/^exemplo-/.test(file))) continue;
    const ctx = (contexts[resource] ??= contextFor(resource));
    const doc = await readDocx(new Uint8Array(readFileSync(path.join(docDir, file))));
    const parsed = parseSimulados(doc, resource);
    for (const e of [...parsed.fileErrors, ...parsed.fileWarnings]) fileProblems.push({ file, code: e.code });
    for (const b of parsed.ignoredBlocks) ignored[b.reason] = (ignored[b.reason] ?? 0) + 1;
    const items: SimParsedItem[] = parsed.questions.map((q) => {
      const r = buildSimQuestion(q);
      return r.ok ? { parsed: q, built: r.built, buildErrors: [] } : { parsed: q, built: null, buildErrors: r.errors };
    });
    const fileNumbers = fileNumbersByPage(items);
    for (const it of items) {
      for (const n of it.parsed.notices) noticeCounts[n.code] = (noticeCounts[n.code] ?? 0) + 1;
      const a = analyzeSimItem(it, ctx, { fileNumbers });
      if (it.built && a.target?.before && it.built.stemImages.length === 0 && !it.built.image) {
        const live = a.target.before;
        const b = it.built;
        raw.total += 1;
        const snip = (x: string, y: string) => {
          let i = 0;
          while (i < x.length && x[i] === y[i]) i++;
          return `${a.number}@${file}: ...${JSON.stringify(x.slice(Math.max(0, i - 15), i + 25))} vs ${JSON.stringify(y.slice(Math.max(0, i - 15), i + 25))}`;
        };
        if (b.question !== live.question) { raw.question++; rawExamples.question.push(snip(b.question, live.question)); }
        if (b.answers.some((x, i) => x.text !== live.answers[i]?.text || x.correct !== live.answers[i]?.correct)) { raw.answers++; rawExamples.answers.push(snip(b.answers.map((x) => x.text).join("|"), live.answers.map((x) => x.text).join("|"))); }
        const exp = [b.comentarioHtml, b.resumoHtml].filter(Boolean).join("\n");
        if (exp !== (live.explanation_html ?? "")) { raw.explanation++; rawExamples.explanation.push(snip(exp, live.explanation_html ?? "")); }
      }
      const row: Row = { file, resource, simulado: a.simulado, specialty: a.specialty, number: a.number, status: a.status, reasons: a.issues.filter((i) => i.severity !== "info").map((i) => `${i.severity}:${i.issue.code}`) };
      if (a.status !== "sem_alteracoes") row.changed = a.target?.changed ?? [];
      if (process.env.FID_DEBUG && a.status !== "sem_alteracoes" && !(globalThis as { __d?: number }).__d) {
        (globalThis as { __d?: number }).__d = 1;
        console.log(JSON.stringify({ before: a.target?.before, after: a.target?.after, changed: a.target?.changed }, null, 1));
      }
      if (a.status === "sem_alteracoes" && a.target?.before) {
        const b = a.target.before;
        const x = a.target.after;
        const same = b.question === x.question && JSON.stringify(b.answers) === JSON.stringify(x.answers) && (b.media_url ?? null) === (x.media_url ?? null) && (b.explanation_html ?? null) === (x.explanation_html ?? null);
        if (!same) row.strictDiff = ["question", "answers", "media_url", "explanation_html"].filter((k) => JSON.stringify((b as Record<string, unknown>)[k] ?? null) !== JSON.stringify((x as Record<string, unknown>)[k] ?? null)).join(",");
      }
      rows.push(row);
    }
  }

  console.log(`raw builder output vs published spelling (items without figures): question ${raw.question}, answers ${raw.answers}, comment/summary ${raw.explanation} different of ${raw.total}`);
  for (const [k, v] of Object.entries(rawExamples)) for (const e of v.slice(0, 3)) console.log(`   RAW ${k}: ${e}`);
  const by: Record<string, number> = {};
  for (const r of rows) by[`${r.resource}|${r.status}`] = (by[`${r.resource}|${r.status}`] ?? 0) + 1;
  const bad = rows.filter((r) => r.status !== "sem_alteracoes");
  const strict = rows.filter((r) => r.strictDiff);
  const expected = dump.reduce((n, p) => n + p.questions.length, 0);
  console.log(`documents: ${files.length}; questions read: ${rows.length} of ${expected} published`);
  console.log("by resource and status:", JSON.stringify(by));
  console.log("file-level problems:", fileProblems.length, JSON.stringify(Object.fromEntries(fileProblems.map((p) => [p.code, 0]))));
  console.log("ignored (outside the questions):", JSON.stringify(ignored));
  console.log("notices:", JSON.stringify(noticeCounts));
  console.log(`not "sem alterações": ${bad.length}; strict (byte-for-byte) differences: ${strict.length}`);
  const reasonCount: Record<string, number> = {};
  for (const r of bad) for (const x of r.reasons.length ? r.reasons : [r.status]) reasonCount[x] = (reasonCount[x] ?? 0) + 1;
  console.log("reasons:", JSON.stringify(reasonCount));
  for (const r of bad.slice(0, 12)) console.log("  ", r.file, r.number, r.status, r.reasons.join(","));
  for (const r of strict.slice(0, 12)) console.log("   STRICT", r.file, r.number, r.strictDiff);
  if (reportPath) writeFileSync(reportPath, JSON.stringify({ documents: files.length, questions: rows.length, published: expected, by, fileProblems, ignored, noticeCounts, notSemAlteracoes: bad, strict }, null, 1));
  if (EXEMPLOS) {
    // the Simulados 100Q example is fictitious text for pages that have no questions yet: "novo" is its expected result
    const unexpected = rows.filter((r) => (r.resource === "simulados_100q" ? r.status !== "novo" : r.status !== "sem_alteracoes"));
    console.log("examples:", rows.length, "questions;", unexpected.length ? "UNEXPECTED " + JSON.stringify(unexpected) : "all as expected");
    process.exit(unexpected.length ? 1 : 0);
  }
  process.exit(bad.length || strict.length || rows.length !== expected ? 1 : 0);
})();
