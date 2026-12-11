/**
 * Fidelity test of the official-questions importer (Etapa I1).
 *
 * Reads the three Word documents that originated the content published on the question pages, parses and builds every
 * question with src/lib/import (the same modules the admin uses), and compares the result with EVERY production copy of
 * the same edition + number (parsed/importacao-2026-12-10/fidelidade/prod-oficiais.json, a read-only dump).
 *
 * Read-only: it never writes to a document, never connects to a database. The only network use is the optional fetch
 * of the production image URLs, to compare their hash with the image inside the document ("not checked" if it fails).
 *
 * Run from app/:
 *   node --import ./tests/helpers/alias-hook.mjs scripts/importacao/fidelidade-questoes-oficiais.ts
 * Writes parsed/importacao-2026-12-10/fidelidade/relatorio-fidelidade.json and .md. Exit code 1 when a difference is
 * not explained (it means the builder is wrong).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import dns from "node:dns";
import { readDocx } from "@/lib/import/docx-reader";
import { buildOfficialQuestion, parseOfficialQuestions, type BuiltQuestion, type ParsedFile, type ParsedQuestion } from "@/lib/import/questoes-oficiais";
import { liveStemText, parsedStemText, STEM_MATCH_MIN, stemSimilarity, stemWords } from "@/lib/import/analise-questoes";

dns.setDefaultResultOrder("ipv4first"); // Bunny is unreachable over IPv6 from this machine

const ROOT = "C:/Users/jrazm/claudebuilds/medhelpspace/parsed/";
const DOCS = [
  { key: "a", label: "publicacao-183.docx", path: ROOT + "questoes-186-2026-11-28/in/publicacao-183.docx" },
  { key: "b", label: "2020-32-57-63.docx", path: ROOT + "questoes-186-2026-11-28/in/2020-32-57-63.docx" },
  { key: "c", label: "MedHelpSpace_DPOC_GOLD2027_Q59_2020_Q26_2025_1.docx", path: ROOT + "dpoc-q59-q26-2026-12-10/in/MedHelpSpace_DPOC_GOLD2027_Q59_2020_Q26_2025_1.docx" },
] as const;
const PROD_JSON = ROOT + "importacao-2026-12-10/fidelidade/prod-oficiais.json";
const OUT_JSON = ROOT + "importacao-2026-12-10/fidelidade/relatorio-fidelidade.json";
const OUT_MD = ROOT + "importacao-2026-12-10/fidelidade/relatorio-fidelidade.md";

type ProdExam = { id: string; edition: string; number: number; booklet: string | null; annulled: boolean; topic_id: string | null };
type ProdCopy = { id: string; exam_question_id: string; page_slug: string; page_status: string; question: string; answers: { text: string; correct: boolean; feedback: string }[]; media_url: string | null; explanation_html: string };
type Prod = { exams: ProdExam[]; copies: ProdCopy[] };

// ── the one-off editorial decisions the old script (build_import.py) applied by hand, replayed here ONLY to prove that
//    they are the whole difference. They are not part of the builder. ──
type Edit = { kind: string; why: string; apply: (b: BuiltQuestion) => BuiltQuestion };
const replaceIn = (b: BuiltQuestion, from: string, to: string): BuiltQuestion => {
  if (!b.explanation_html.includes(from)) throw new Error(`expected edit not applicable: ${from.slice(0, 40)}`);
  return { ...b, explanation_html: b.explanation_html.replace(from, to) };
};
const EDITS: Record<string, Edit> = {
  "2026.1|29": {
    kind: "EN",
    why: "approved English-term standardisation (28/11): INR → RNI (INR)",
    apply: (b) => replaceIn(replaceIn(b, "INR 2,1 e plaquetas", "RNI (INR) 2,1 e plaquetas"), "INR de 2,1 e 62 mil", "RNI de 2,1 e 62 mil"),
  },
  "2022.2|97": {
    kind: "EN",
    why: "approved English-term standardisation (28/11): American Society of Anesthesiologists",
    apply: (b) => replaceIn(b, "A diretriz da American Society of Anesthesiologists explicita", "A diretriz da Sociedade Americana de Anestesiologistas (American Society of Anesthesiologists) explicita"),
  },
  "2020|32": { kind: "PREL", why: "Karina 28/11: sentence about the preliminary answer removed", apply: (b) => replaceIn(b, " Essa foi a resposta preliminar.", "") },
  "2020|57": { kind: "PREL", why: "Karina 28/11: sentence about the preliminary answer removed", apply: (b) => replaceIn(b, " É esse o fundamento da letra indicada no preliminar.", "") },
  "2020|63": {
    kind: "PREL",
    why: "Karina 28/11: sentence about the preliminary answer rewritten as in production",
    apply: (b) => replaceIn(b, "Tratar os fatores de risco e encaminhar para avaliação eletiva era a proposta do preliminar. No SUS,", "Tratar os fatores de risco e encaminhar para avaliação eletiva: no SUS,"),
  },
  "2024.2|3": {
    kind: "ANNULLED_FLAG",
    why: "Karina 28/11: annulled question, letter C (her comment sustains C; the document says A)",
    apply: (b) => ({ ...b, answers: b.answers.map((a, i) => ({ ...a, correct: i === 2 })) }),
  },
};
// The 183-document versions of these two were replaced by the DPOC GOLD 2027 document (published 10/12): the copy in
// production must equal what document (c) builds. (Checked: the 183 document does not contain these two questions, so
// this rule is never needed; it stays so the check is explicit.)
const SUPERSEDED_BY_C = new Set(["2020|59", "2025.1|26"]);
// The DPOC apply script of 10/12 (apply-dpoc-q59-q26-2026-12-10.js, build_delivery.py) read the comment with python-docx
// `p.text`, which drops bold. Karina's document has bold runs in the comment; the importer keeps them (as the 186 import
// did). The difference is "explained" only if removing every <strong> from the built comment makes it identical.
const stripStrong = (b: BuiltQuestion): BuiltQuestion => ({ ...b, explanation_html: b.explanation_html.replace(/<\/?strong>/g, "") });

// ── helpers ──
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const keyOf = (q: { edition: string | null; number: number | null }) => `${q.edition}|${q.number}`;
const splitHeader = (html: string): [string, string] => {
  const i = html.indexOf("\n");
  return i === -1 ? [html, ""] : [html.slice(0, i), html.slice(i + 1)];
};
const padNorm = (h: string) => h.replace(/Questão 0+(\d)/, "Questão $1");
function firstDiff(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const ctx = (s: string) => JSON.stringify(s.slice(Math.max(0, i - 40), i + 80));
  return `at ${i}: built ${ctx(a)} | prod ${ctx(b)}`;
}

type Diff = { field: "header" | "body" | "answers" | "explanation"; detail: string };
function diffs(built: BuiltQuestion, prod: ProdCopy, padHeader = false): Diff[] {
  const out: Diff[] = [];
  const [bh, bb] = splitHeader(built.question);
  const [ph, pb] = splitHeader(prod.question);
  if ((padHeader ? padNorm(ph) : ph) !== bh) out.push({ field: "header", detail: firstDiff(bh, ph) });
  if (bb !== pb) out.push({ field: "body", detail: firstDiff(bb, pb) });
  if (JSON.stringify(built.answers) !== JSON.stringify(prod.answers)) out.push({ field: "answers", detail: firstDiff(JSON.stringify(built.answers), JSON.stringify(prod.answers)) });
  if (built.explanation_html !== prod.explanation_html) out.push({ field: "explanation", detail: firstDiff(built.explanation_html, prod.explanation_html) });
  return out;
}

async function fetchHash(url: string): Promise<{ sha256: string | null; note: string }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return { sha256: null, note: `not checked: HTTP ${res.status}` };
    return { sha256: sha(new Uint8Array(await res.arrayBuffer())), note: "fetched" };
  } catch (e) {
    return { sha256: null, note: `not checked: ${(e as Error).message}${(e as { cause?: { code?: string } }).cause?.code ? " (" + (e as { cause?: { code?: string } }).cause?.code + ")" : ""}` };
  }
}

// ── main ──
async function main() {
  const prod = JSON.parse(readFileSync(PROD_JSON, "utf8")) as Prod;
  const examById = new Map(prod.exams.map((e) => [e.id, e]));
  const examByKey = new Map(prod.exams.map((e) => [`${e.edition}|${e.number}`, e]));
  const copiesByKey = new Map<string, ProdCopy[]>();
  for (const c of prod.copies) {
    const e = examById.get(c.exam_question_id);
    if (!e) continue;
    const k = `${e.edition}|${e.number}`;
    (copiesByKey.get(k) ?? copiesByKey.set(k, []).get(k)!).push(c);
  }

  type Item = { doc: string; q: ParsedQuestion; built: BuiltQuestion | null; buildErrors: unknown };
  const items: Item[] = [];
  const parsedByDoc: Record<string, ParsedFile> = {};
  const docReports: Record<string, unknown>[] = [];
  const imageInDoc = new Map<string, { sha256: string; name: string; size: number }>();

  for (const d of DOCS) {
    const bytes = new Uint8Array(readFileSync(d.path));
    const doc = await readDocx(bytes);
    const pf = parseOfficialQuestions(doc);
    parsedByDoc[d.key] = pf;
    const issueCounts: Record<string, number> = {};
    const questionsWith: Record<string, string[]> = {};
    for (const q of pf.questions) {
      for (const i of [...q.errors, ...q.warnings, ...q.notices]) {
        issueCounts[i.code] = (issueCounts[i.code] ?? 0) + 1;
        (questionsWith[i.code] ??= []).push(`${q.edition} Q${q.number}`);
      }
      const r = buildOfficialQuestion(q);
      items.push({ doc: d.key, q, built: r.ok ? r.built : null, buildErrors: r.ok ? null : r.errors });
      for (const s of q.stem) if (s.k === "image") imageInDoc.set(`${d.key}|${keyOf(q)}`, { sha256: s.sha256, name: s.name, size: s.size });
    }
    docReports.push({
      key: d.key,
      file: d.label,
      blocks: doc.blocks.length,
      trackedChanges: doc.trackedChanges,
      comments: doc.comments,
      questions: pf.questions.length,
      fileErrors: pf.fileErrors,
      fileWarnings: pf.fileWarnings,
      templateVersion: pf.templateVersion,
      ignoredBlocks: pf.ignoredBlocks.length,
      ignoredFirst: pf.ignoredBlocks.slice(0, 40),
      questionsWithErrors: pf.questions.filter((q) => q.errors.length).length,
      issueCounts,
      questionsWith,
    });
  }

  const builtC = new Map(items.filter((i) => i.doc === "c" && i.built).map((i) => [keyOf(i.q), i.built as BuiltQuestion]));

  type Row = {
    doc: string;
    key: string;
    heading: string;
    prodPage: string;
    prodStatus: string;
    result: "identical" | "explained" | "UNEXPLAINED" | "no-prod-copy" | "not-built";
    diffFields: string[];
    explained: string[];
    notes: string[];
    unexplained: Diff[];
    image?: { docSha256: string; prodUrl: string | null; prodSha256: string | null; equal: boolean | null; note: string };
  };
  const rows: Row[] = [];
  const examChecks: { key: string; field: string; doc: unknown; prod: unknown }[] = [];

  for (const it of items) {
    const key = keyOf(it.q);
    const base = { doc: it.doc, key: `${it.q.edition} Q${it.q.number}`, heading: it.q.heading };
    if (!it.built) {
      rows.push({ ...base, prodPage: "-", prodStatus: "-", result: "not-built", diffFields: [], explained: [], notes: [JSON.stringify(it.buildErrors)], unexplained: [] });
      continue;
    }
    const copies = copiesByKey.get(key) ?? [];
    const exam = examByKey.get(key);
    if (exam) {
      if (exam.annulled !== it.q.annulled) examChecks.push({ key, field: "annulled", doc: it.q.annulled, prod: exam.annulled });
      if (it.q.booklet && exam.booklet !== it.q.booklet) examChecks.push({ key, field: "booklet", doc: it.q.booklet, prod: exam.booklet });
    }
    if (copies.length === 0) {
      rows.push({ ...base, prodPage: "-", prodStatus: "-", result: "no-prod-copy", diffFields: [], explained: [], notes: ["no copy of this question in production"], unexplained: [] });
      continue;
    }
    for (const copy of copies) {
      const row: Row = { ...base, prodPage: copy.page_slug, prodStatus: copy.page_status, result: "identical", diffFields: [], explained: [], notes: [], unexplained: [] };
      // 1. raw comparison
      let reference = it.built;
      let raw = diffs(reference, copy);
      // the 183 versions of two DPOC questions were replaced by document (c)
      if (it.doc === "a" && SUPERSEDED_BY_C.has(key)) {
        const c = builtC.get(key);
        if (c && raw.length) {
          const vsC = diffs(c, copy);
          row.notes.push(`183-document version differs (${raw.map((d) => d.field).join(", ")}); production equals the DPOC GOLD 2027 document: ${vsC.length === 0 ? "yes" : "NO"}`);
          if (vsC.length === 0) {
            row.result = "explained";
            row.explained.push("SUPERSEDED_BY_DPOC_GOLD_2027");
            row.diffFields = raw.map((d) => d.field);
            rows.push(row);
            continue;
          }
        }
      }
      if (raw.length === 0) {
        rows.push(row);
        continue;
      }
      row.diffFields = raw.map((d) => d.field);
      // 2. the editorial decisions applied by hand
      const edit = EDITS[key];
      if (edit && it.doc !== "c") {
        try {
          reference = edit.apply(it.built);
          raw = diffs(reference, copy);
          if (raw.length === 0 || raw.every((d) => d.field === "header")) row.explained.push(`${edit.kind}: ${edit.why}`);
        } catch (e) {
          row.notes.push(String((e as Error).message));
        }
      }
      // 2b. the DPOC document: bold the one-off apply script did not write
      if (raw.length && it.doc === "c") {
        const plain = diffs(stripStrong(reference), copy);
        if (plain.length === 0) {
          const bold = [...it.built.explanation_html.matchAll(/<strong>(.*?)<\/strong>/g)].map((m) => m[1]);
          row.explained.push(`DPOC_APPLY_DROPPED_BOLD: the document has ${bold.length} bold run(s) in the comment (${bold.map((x) => JSON.stringify(x)).join(", ")}); the 10/12 apply script (python-docx p.text) published them as plain text`);
          raw = plain;
        }
      }
      // 2c. italic, underline, superscript and subscript of the document: the 28/11 import wrote them as plain text;
      //     the importer reproduces them since Karina's 11/12 rule (point 4). Explained only if removing exactly those
      //     tags from the built question makes it identical.
      if (raw.length) {
        const FMT = /<\/?(?:em|u|sup|sub)>/g;
        const plain = { ...reference, question: reference.question.replace(FMT, ""), explanation_html: reference.explanation_html.replace(FMT, ""), answers: reference.answers.map((a) => ({ ...a, text: a.text.replace(FMT, "") })) };
        const left = diffs(plain, copy, true);
        if (left.length < diffs(reference, copy, true).length) {
          const runs = [...`${reference.question}\n${reference.explanation_html}`.matchAll(/<(em|u|sup|sub)>(.*?)<\/\1>/g)].map((m) => `${m[1]}:${JSON.stringify(m[2])}`);
          row.explained.push(`FORMAT_NOW_REPRODUCED: the document has ${runs.join(", ")}; the 28/11 import published it as plain text, the importer now keeps it (Karina 11/12, point 4)`);
          reference = plain;
          raw = diffs(reference, copy);
        }
      }
      // 3. header "Questão 02" vs "Questão 2"
      if (raw.length) {
        const padded = diffs(reference, copy, true);
        if (padded.length < raw.length && raw.some((d) => d.field === "header")) row.explained.push("HEADER_ZERO_PADDING: production has \"Questão 0N\", the document builds \"Questão N\"");
        raw = padded;
      }
      if (raw.length === 0) row.result = "explained";
      else {
        row.result = "UNEXPLAINED";
        row.unexplained = raw;
      }
      rows.push(row);
    }
  }

  // ── images ──
  const imageRows: Record<string, unknown>[] = [];
  for (const [k, img] of imageInDoc) {
    const [docKey, qkey] = k.split("|").length === 3 ? [k.split("|")[0], k.split("|").slice(1).join("|")] : [k, k];
    const copies = (copiesByKey.get(qkey) ?? []).filter((c) => c.media_url);
    if (copies.length === 0) {
      imageRows.push({ doc: docKey, key: qkey, docSha256: img.sha256, name: img.name, size: img.size, prod: "no production copy with a media_url" });
      continue;
    }
    const fetched = new Map<string, { sha256: string | null; note: string }>();
    for (const c of copies) {
      const url = c.media_url as string;
      if (!fetched.has(url)) fetched.set(url, await fetchHash(url));
      const f = fetched.get(url) as { sha256: string | null; note: string };
      const equal = f.sha256 === null ? null : f.sha256 === img.sha256;
      imageRows.push({ doc: docKey, key: qkey, page: c.page_slug, docSha256: img.sha256, name: img.name, size: img.size, prodUrl: url, prodSha256: f.sha256, equal, note: equal === null ? f.note : equal ? "identical" : "DIFFERENT" });
      const r = rows.find((x) => x.doc === docKey && x.key === qkey.replace("|", " Q") && x.prodPage === c.page_slug);
      if (r) r.image = { docSha256: img.sha256, prodUrl: url, prodSha256: f.sha256, equal, note: equal === null ? f.note : equal ? "identical" : "DIFFERENT" };
    }
  }
  const imageDifferent = imageRows.filter((r) => r.equal === false);
  // a question with an image in production but none in the document (or the opposite) is also a difference
  const imageMismatch: string[] = [];
  for (const it of items) {
    if (!it.built) continue;
    for (const copy of copiesByKey.get(keyOf(it.q)) ?? []) {
      if (!!it.built.image !== !!copy.media_url) imageMismatch.push(`${it.q.edition} Q${it.q.number} (${copy.page_slug}): document image ${it.built.image ? "yes" : "no"}, production media_url ${copy.media_url ? "yes" : "no"}`);
    }
  }

  // ── statement correspondence (Karina 11/12, point 6): every real question against its registered copy, and against the
  //    closest OTHER registered question (same edition, and any edition), to show the threshold separates them ──
  const stemOf = new Map<string, string[]>();
  for (const [k, cs] of copiesByKey) if (cs[0]) stemOf.set(k, stemWords(liveStemText(cs[0].question)));
  const stemRows: { key: string; words: number; own: number | null; otherSame: { key: string; score: number } | null; otherAny: { key: string; score: number } | null }[] = [];
  for (const it of items) {
    const k = keyOf(it.q);
    const w = stemWords(parsedStemText(it.q));
    const own = stemOf.has(k) ? stemSimilarity(w, stemOf.get(k)!) : null;
    let otherSame: { key: string; score: number } | null = null;
    let otherAny: { key: string; score: number } | null = null;
    for (const [k2, w2] of stemOf) {
      if (k2 === k || w2.length < 8) continue;
      const sc = stemSimilarity(w, w2);
      if (!otherAny || sc > otherAny.score) otherAny = { key: k2, score: sc };
      if (k2.split("|")[0] === it.q.edition && (!otherSame || sc > otherSame.score)) otherSame = { key: k2, score: sc };
    }
    stemRows.push({ key: `${it.q.edition} Q${it.q.number}`, words: w.length, own, otherSame, otherAny });
  }
  const compared = stemRows.filter((r) => r.own != null && r.words >= 8);
  const stemMatch = {
    threshold: STEM_MATCH_MIN,
    compared: compared.length,
    shortStatements: stemRows.filter((r) => r.words < 8).map((r) => r.key),
    minOwn: compared.length ? Math.min(...compared.map((r) => r.own as number)) : null,
    maxOtherSameEdition: Math.max(...compared.map((r) => r.otherSame?.score ?? 0)),
    maxOtherAnyEdition: Math.max(...compared.map((r) => r.otherAny?.score ?? 0)),
    ownBelowThreshold: compared.filter((r) => (r.own as number) < STEM_MATCH_MIN).map((r) => `${r.key} ${r.own?.toFixed(3)}`),
    otherAboveThreshold: compared.filter((r) => (r.otherAny?.score ?? 0) >= STEM_MATCH_MIN).map((r) => `${r.key} ~ ${r.otherAny?.key} ${r.otherAny?.score.toFixed(3)}`),
  };

  // ── summary ──
  const count = (docKey: string | null, result: Row["result"]) => rows.filter((r) => (docKey === null || r.doc === docKey) && r.result === result).length;
  const summary = {
    generatedAt: new Date().toISOString(),
    parsed: Object.fromEntries(DOCS.map((d) => [d.label, parsedByDoc[d.key].questions.length])),
    comparisons: rows.length,
    byDocument: Object.fromEntries(
      DOCS.map((d) => [d.label, { identical: count(d.key, "identical"), explained: count(d.key, "explained"), unexplained: count(d.key, "UNEXPLAINED"), noProdCopy: count(d.key, "no-prod-copy"), notBuilt: count(d.key, "not-built") }]),
    ),
    totals: { identical: count(null, "identical"), explained: count(null, "explained"), unexplained: count(null, "UNEXPLAINED"), noProdCopy: count(null, "no-prod-copy"), notBuilt: count(null, "not-built") },
    imagesCompared: imageRows.filter((r) => r.equal !== null && r.equal !== undefined).length,
    imagesIdentical: imageRows.filter((r) => r.equal === true).length,
    imagesDifferent: imageDifferent.length,
    imagesNotChecked: imageRows.filter((r) => r.equal === null || r.equal === undefined).length,
    imageMismatch,
    examChecks,
    stemMatch,
  };

  writeFileSync(OUT_JSON, JSON.stringify({ summary, docs: docReports, rows, images: imageRows }, null, 1), "utf8");

  // ── markdown ──
  const md: string[] = [];
  md.push("# Fidelity report — official questions importer (Etapa I1)", "", `Generated ${summary.generatedAt}. Read-only: the three documents and prod-oficiais.json were not modified.`, "");
  md.push("## Questions parsed per document", "", "| Document | Questions | Built OK | Item errors | File errors | Ignored blocks |", "|---|---|---|---|---|---|");
  for (const r of docReports as { file: string; questions: number; questionsWithErrors: number; fileErrors: unknown[]; ignoredBlocks: number; key: string }[]) {
    const built = items.filter((i) => i.doc === r.key && i.built).length;
    md.push(`| ${r.file} | ${r.questions} | ${built} | ${r.questionsWithErrors} | ${r.fileErrors.length} | ${r.ignoredBlocks} |`);
  }
  md.push("", "## Comparison with production (every copy of the same edition + number)", "", "| Document | Identical | Explained | UNEXPLAINED | No prod copy | Not built |", "|---|---|---|---|---|---|");
  for (const [label, v] of Object.entries(summary.byDocument)) md.push(`| ${label} | ${v.identical} | ${v.explained} | ${v.unexplained} | ${v.noProdCopy} | ${v.notBuilt} |`);
  const t = summary.totals;
  md.push(`| **Total** | **${t.identical}** | **${t.explained}** | **${t.unexplained}** | **${t.noProdCopy}** | **${t.notBuilt}** |`, "");
  md.push(
    "## Statement correspondence (identification check)",
    "",
    `Threshold ${stemMatch.threshold}. Compared ${stemMatch.compared} statements (${stemMatch.shortStatements.length} too short to compare: ${stemMatch.shortStatements.join(", ") || "none"}).`,
    `Lowest score of a question against its own registered copy: ${stemMatch.minOwn?.toFixed(3)}. Highest score against another registered question: same edition ${stemMatch.maxOtherSameEdition.toFixed(3)}, any edition ${stemMatch.maxOtherAnyEdition.toFixed(3)}.`,
    `Own copy below the threshold: ${stemMatch.ownBelowThreshold.join("; ") || "none"}. Another question at or above it: ${stemMatch.otherAboveThreshold.join("; ") || "none"}.`,
    "",
  );
  md.push("## Images (the 5 figures of the 183 document)", "", `Compared ${summary.imagesCompared}: identical ${summary.imagesIdentical}, different ${summary.imagesDifferent}, not checked ${summary.imagesNotChecked}.`, "");
  if (imageRows.length) {
    md.push("| Question | Page | Document sha256 | Production sha256 | Result |", "|---|---|---|---|---|");
    for (const r of imageRows) md.push(`| ${String(r.key).replace("|", " Q")} | ${r.page ?? "-"} | ${String(r.docSha256).slice(0, 16)}… | ${r.prodSha256 ? String(r.prodSha256).slice(0, 16) + "…" : "-"} | ${r.note ?? r.prod} |`);
    md.push("");
  }
  if (imageMismatch.length) md.push("Image present on one side only:", "", ...imageMismatch.map((x) => `- ${x}`), "");
  const explained = rows.filter((r) => r.result === "explained");
  md.push(`## Explained differences (${explained.length})`, "");
  if (explained.length) {
    md.push("| Document | Question | Page | Fields | Explanation |", "|---|---|---|---|---|");
    for (const r of explained) md.push(`| ${r.doc} | ${r.key} | ${r.prodPage} | ${r.diffFields.join(", ")} | ${[...r.explained, ...r.notes].join("; ").replace(/\|/g, "/")} |`);
    md.push("");
  }
  const un = rows.filter((r) => r.result === "UNEXPLAINED");
  md.push(`## UNEXPLAINED differences (${un.length})`, "");
  if (!un.length) md.push("None.", "");
  for (const r of un) {
    md.push(`- ${r.doc} ${r.key} (${r.prodPage}, ${r.prodStatus}): ${r.unexplained.map((d) => `**${d.field}** ${d.detail}`).join("; ")}`);
  }
  const other = rows.filter((r) => r.result === "no-prod-copy" || r.result === "not-built");
  if (other.length) {
    md.push("", `## Not compared (${other.length})`, "");
    for (const r of other) md.push(`- ${r.doc} ${r.key}: ${r.result} ${r.notes.join("; ")}`);
  }
  if (examChecks.length) {
    md.push("", "## exam_questions records that differ from the document", "");
    for (const c of examChecks) md.push(`- ${c.key}: ${c.field}: document ${JSON.stringify(c.doc)}, production ${JSON.stringify(c.prod)}`);
  }
  md.push("", "## Issues the importer raised on the real documents (not differences: what the user would be shown)", "");
  for (const r of docReports as { file: string; issueCounts: Record<string, number>; questionsWith: Record<string, string[]>; fileWarnings: unknown[]; fileErrors: unknown[] }[]) {
    md.push(`### ${r.file}`, "");
    const codes = Object.keys(r.issueCounts);
    if (!codes.length && !r.fileWarnings.length && !r.fileErrors.length) md.push("No issue.", "");
    for (const c of codes) md.push(`- ${c}: ${r.issueCounts[c]}${r.issueCounts[c] <= 6 ? " (" + r.questionsWith[c].join(", ") + ")" : ""}`);
    if (r.fileWarnings.length) md.push(`- file warnings: ${JSON.stringify(r.fileWarnings)}`);
    if (r.fileErrors.length) md.push(`- FILE ERRORS: ${JSON.stringify(r.fileErrors)}`);
    md.push("");
  }
  writeFileSync(OUT_MD, md.join("\n"), "utf8");

  console.log(JSON.stringify(summary, null, 1));
  if (un.length || imageDifferent.length || imageMismatch.length || summary.totals.notBuilt || stemMatch.ownBelowThreshold.length || stemMatch.otherAboveThreshold.length) {
    console.error(`\nFAIL: ${un.length} unexplained, ${imageDifferent.length} image(s) different, ${imageMismatch.length} image presence mismatch, ${summary.totals.notBuilt} not built`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 2;
});
