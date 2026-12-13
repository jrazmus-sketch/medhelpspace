// Importação I4 — the analysis of a simulados file against the published pages (pure: no database, no server
// imports; the server action loads the context). One item = one question of the Word file; it resolves to ONE page
// (a simulado page) and ONE question of that page.
//
// Identity (Karina 2026-12-13):
//   Pegada INEP        simulado + question number + source line (banca, original number, year)
//   Mini Simulados     specialty + simulado + question number (+ the source line when the page has one)
//   Simulados 100Q     simulado + question number (the MedHelp 60D uses the same pages, complete and independent)
// The composition and the order of a simulado never change here: a number the page does not have is an
// "erro de identificação" (Pegada INEP, Mini Simulados) — the only exception is Simulados 100Q, which are being
// filled: a question that CONTINUES the sequence of the page is appended; anything else needs the Word file fixed.
// Absence is never deletion: a question, a block, a feedback or a figure the file does not mention stays as published.

import {
  ALL_SIM_BLOCKS,
  SIM_BLOCKS,
  SIM_RISK_CODES,
  type BuiltSim,
  type ImportIssue,
  type ParsedSim,
  type SimBlock,
  type SimBlockSelection,
  type SimResource,
} from "./simulados";
import { IMPORT_IMAGE_SCHEME, importImagePlaceholder } from "./questoes-oficiais";

export type SimItemStatus = "novo" | "alterado" | "sem_alteracoes" | "conferencia" | "erro";

export type SimContent = {
  question: string;
  answers: { text: string; correct: boolean; feedback: string }[];
  media_url: string | null;
  explanation_html: string | null;
};

export type SimLiveQuestion = { questionId: number; position: number; content: SimContent };

export type SimPageEntry = {
  id: number;
  slug: string;
  title: string;
  status: string;
  /** Mini Simulados: the specialty's name. */
  specialty: string | null;
  eligible: boolean;
  hasDraft: boolean;
  /** The page is also a MedHelp 60D page (it belongs to a content module). */
  inModule60d: boolean;
  questions: SimLiveQuestion[];
};

export type SimContext = {
  /** Pages by `simPageKey`. */
  pages: Map<string, SimPageEntry>;
  /** Mini Simulados: the specialty names that exist (normalised → display name), to tell "unknown specialty" apart. */
  specialties: Map<string, string>;
  /** sha256 of each published image (address → hash; null = could not be checked). */
  imageHashes: Map<string, string | null>;
  /** question id → answers already recorded (only where the answer key changes). */
  answersRecorded: Map<number, number>;
};

/** What the analysis needs from the question's file: the parsed JSON and what the server built from it. */
export type SimParsedItem = { parsed: ParsedSim; built: BuiltSim | null; buildErrors: ImportIssue[] };

export type SimTarget = {
  pageId: number;
  /** null = a question added to the end of a Simulados 100Q page. */
  questionId: number | null;
  position: number;
  changed: SimBlock[];
  keyChange: boolean;
  answersRecorded: number;
  before: SimContent | null;
  after: SimContent;
  skipped: null | "PAGE_HAS_DRAFT" | "PAGE_NOT_ELIGIBLE";
};

export type SimItemAnalysis = {
  seq: number;
  resource: SimResource;
  simulado: number | null;
  specialty: string | null;
  number: number | null;
  heading: string;
  status: SimItemStatus;
  issues: { severity: "erro" | "conferencia" | "info"; issue: ImportIssue }[];
  page: { id: number; slug: string; title: string; status: string; inModule60d: boolean } | null;
  target: SimTarget | null;
  importableBlocks: SimBlock[];
  blockedBlocks: { block: SimBlock; code: string }[];
};

export type SimChoice = { seq: number; include: boolean; blocks?: Partial<SimBlockSelection> | null };

// ── codes added by the analysis (the parser's own are in SIM_ISSUE_SEVERITY) ──

export const SIM_ANALYSIS_ISSUES = {
  PAGE_NOT_FOUND: "erro",
  SPECIALTY_NOT_FOUND: "erro",
  NUMBER_NOT_IN_SIMULADO: "erro",
  NUMBER_NOT_CONTIGUOUS: "erro",
  NUMBER_TOO_HIGH: "erro",
  SOURCE_DIFFERS: "erro",
  SOURCE_NOTE_MISSING: "conferencia",
  IMAGE_MISSING_IN_DOCUMENT: "conferencia",
  PAGE_HAS_DRAFT: "conferencia",
  PAGE_NOT_ELIGIBLE: "conferencia",
  FEEDBACK_LETTER_MISSING: "conferencia",
  NEW_QUESTION: "info",
  IN_60D: "info",
  BLOCK_ABSENT_KEPT: "info",
  FEEDBACK_KEPT: "info",
  KEY_CHANGE: "info",
  IMAGE_PROTECTED: "info",
  IMAGE_REPLACED: "info",
} as const;
export type SimAnalysisCode = keyof typeof SIM_ANALYSIS_ISSUES;

/** Errors that make the item an "erro de identificação" (it cannot be matched); any other error is "precisa de conferência". */
export const SIM_IDENTIFICATION_ERRORS: readonly string[] = [
  "NUMBER_MISSING",
  "NUMBER_OUT_OF_RANGE",
  "SIMULADO_MISSING",
  "SPECIALTY_MISSING",
  "HEADING_EXTRA",
  "HEADING_RESOURCE_DIFFERS",
  "SOURCE_MISSING",
  "SOURCE_MALFORMED",
  "SOURCE_DUPLICATE",
  "KEY_LINE_MISMATCH",
  "DUPLICATE_IN_FILE",
  "PAGE_NOT_FOUND",
  "SPECIALTY_NOT_FOUND",
  "NUMBER_NOT_IN_SIMULADO",
  "NUMBER_NOT_CONTIGUOUS",
  "NUMBER_TOO_HIGH",
  "SOURCE_DIFFERS",
];

// ── names and keys ──

export function normName(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The key of a simulado page in the context. */
export function simPageKey(resource: SimResource, simulado: number, specialty: string | null): string {
  if (resource === "pegada_inep") return `P|${simulado}`;
  if (resource === "simulados_100q") return `Q|${simulado}`;
  return `M|${normName(specialty)}|${simulado}`;
}

const HEADER_RE = /^<h3><strong>Quest(?:ã|&atilde;)o\s+0*(\d+)\b/;

/** The number a published question carries in its header; null when it has none (older 100Q mirror). */
export function liveNumber(q: SimLiveQuestion, index: number): number {
  const m = HEADER_RE.exec(q.content.question);
  return m ? Number(m[1]) : index + 1;
}

const SOURCE_LIVE_RE = /<p class="quiz-source">([\s\S]*?)<\/p>/;

/** The published source line of a question, as {bank, original, year, note}; null when it has none. */
export function liveSource(question: string): { bank: string; original: number; year: number; note: string | null } | null {
  const m = SOURCE_LIVE_RE.exec(question);
  if (!m) return null;
  const html = m[1];
  const [first, ...rest] = html.split(/<br\s*\/?>/i);
  const sm = /^\s*(.+?)\s*\|\s*Quest(?:ã|&atilde;)o original\s+(\d+)\s*\|\s*(\d{4})\s*$/.exec(unesc(first));
  if (!sm) return null;
  return { bank: sm[1], original: Number(sm[2]), year: Number(sm[3]), note: rest.length ? rest.map(unesc).join("\n").trim() || null : null };
}

function unesc(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;|&#0*34;|&#x0*22;/gi, '"').replace(/&#0*39;|&#x0*27;|&apos;/gi, "'").replace(/&amp;/g, "&");
}

// ── comment blocks ──

export type SimCommentSegment = { block: "comentario" | "resumo"; html: string };

/** The comment HTML cut at each `<h4>`: the Conceito-chave is the resumo, every other title belongs to the Comentário. */
export function splitSimComment(html: string | null | undefined): SimCommentSegment[] {
  const src = (html ?? "").trim();
  if (!src) return [];
  const out: SimCommentSegment[] = [];
  let prev: "comentario" | "resumo" | null = null;
  for (const chunk of src.split(/(?=<h4>)/)) {
    const piece = chunk.replace(/\s+$/, "");
    if (!piece) continue;
    const m = /^<h4>([\s\S]*?)<\/h4>/.exec(piece);
    let block: "comentario" | "resumo" = prev ?? "comentario";
    if (m) {
      const k = normName(m[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&"));
      if (k === "conceito chave" || k === "resumo chave") block = "resumo";
      else if (k === "comentario") block = "comentario";
    }
    prev = block;
    out.push({ block, html: piece });
  }
  return out;
}

const blockOfSegs = (segs: SimCommentSegment[], b: "comentario" | "resumo") => segs.filter((s) => s.block === b).map((s) => s.html).join("\n");

/** The same text written another way (&quot;, line breaks between blocks) is not a change. */
export function equivalentHtml(a: string | null | undefined, b: string | null | undefined): boolean {
  const n = (s: string | null | undefined) => (s ?? "").replace(/&quot;|&#0*34;|&#x0*22;/gi, '"').replace(/&#0*39;|&#x0*27;|&apos;/gi, "'").replace(/>\s*\n\s*</g, "><").trim();
  return n(a) === n(b);
}

/** The published comment with the selected blocks taken from the document (a block the document lacks is kept). */
export function mergeSimComment(
  live: string | null,
  doc: { comentario: string | null; resumo: string | null },
  sel: Pick<SimBlockSelection, "comentario" | "resumo">,
): { html: string | null; kept: ("comentario" | "resumo")[] } {
  const liveSegs = splitSimComment(live);
  const kept: ("comentario" | "resumo")[] = [];
  const order: ("comentario" | "resumo")[] = ["comentario", "resumo"];
  if (!sel.comentario && !sel.resumo) return { html: live, kept };
  if (liveSegs.length === 0) {
    const pieces = order.filter((b) => sel[b] && doc[b]).map((b) => doc[b] as string);
    return { html: pieces.length ? pieces.join("\n") : live, kept };
  }
  let out = liveSegs.slice();
  for (const b of order) {
    if (!sel[b]) continue;
    const d = doc[b];
    const has = out.some((s) => s.block === b);
    if (!d) {
      if (has) kept.push(b);
      continue;
    }
    if (has && equivalentHtml(blockOfSegs(out, b), d)) continue;
    const at = out.findIndex((s) => s.block === b);
    const fresh: SimCommentSegment = { block: b, html: d };
    if (at >= 0) out = [...out.slice(0, at), fresh, ...out.slice(at).filter((s) => s.block !== b)];
    else if (b === "comentario") out = [fresh, ...out];
    else out = [...out, fresh];
  }
  const html = out.map((s) => s.html).join("\n");
  if (equivalentHtml(html, live)) return { html: live, kept };
  return { html: html || null, kept };
}

// ── figures ──

const IMG_SRC_RE = /<img\b[^>]*?\bsrc="([^"]+)"/gi;
const IMPORT_IMAGE_RE = new RegExp(`${IMPORT_IMAGE_SCHEME}([0-9a-zA-Z]+)`, "g");

export const imgSrcs = (html: string | null | undefined): string[] => [...(html ?? "").matchAll(IMG_SRC_RE)].map((m) => m[1]);

export function publishedFigureUrls(c: Pick<SimContent, "media_url" | "question" | "explanation_html">): string[] {
  return [...(c.media_url ? [c.media_url] : []), ...imgSrcs(c.question), ...imgSrcs(c.explanation_html)].filter((u) => !u.startsWith(IMPORT_IMAGE_SCHEME));
}

function publishedFigures(c: SimContent, hashes: Map<string, string | null>): Map<string, string> {
  const out = new Map<string, string>();
  for (const u of publishedFigureUrls(c)) {
    const h = hashes.get(u);
    if (h && !out.has(h)) out.set(h, u);
  }
  return out;
}

const resolveImages = (html: string, known: Map<string, string>): string => html.replace(IMPORT_IMAGE_RE, (m, sha: string) => known.get(sha) ?? m);

export function importImagesIn(c: Pick<SimContent, "media_url" | "question" | "explanation_html">): string[] {
  const out = new Set<string>();
  for (const text of [c.media_url ?? "", c.question ?? "", c.explanation_html ?? ""]) for (const m of text.matchAll(IMPORT_IMAGE_RE)) out.add(m[1]);
  return [...out];
}

// ── the merged copy ──

const keyOf = (answers: { correct: boolean }[]): string => answers.map((a, i) => (a.correct ? String.fromCharCode(65 + i) : "")).join("");

/** The stem as the document gives it, on top of the published header kind (the header never changes). */
function sameAnswerText(a: SimContent["answers"], b: SimContent["answers"]): boolean {
  return a.length === b.length && a.every((x, i) => equivalentHtml(x.text, b[i].text) && !!x.correct === !!b[i].correct);
}
const sameFeedback = (a: SimContent["answers"], b: SimContent["answers"]): boolean => a.length === b.length && a.every((x, i) => (x.feedback ?? "").trim() === (b[i].feedback ?? "").trim());

/** The published copy with the selected blocks taken from the document. */
export function mergeSimCopy(live: SimContent | null, built: BuiltSim, resource: SimResource, sel: SimBlockSelection, media: string | null, known: Map<string, string>): { content: SimContent; kept: ("comentario" | "resumo")[]; feedbackKept: string[] } {
  const docQuestion = resolveImages(built.question, known);
  const feedbacks = built.feedbacks ?? {};
  const keptFeedback: string[] = [];
  const answersFrom = (base: SimContent["answers"], docAnswers: BuiltSim["answers"]): SimContent["answers"] => {
    const useDoc = sel.alternativas || !live;
    const shaped = useDoc ? docAnswers.map((a, i) => ({ text: a.text, correct: a.correct, feedback: base[i]?.feedback ?? "" })) : base.map((a) => ({ ...a }));
    if (sel.analise && built.feedbacks) {
      for (const [letter, text] of Object.entries(feedbacks)) {
        const i = letter.charCodeAt(0) - 65;
        if (i >= 0 && i < shaped.length) shaped[i] = { ...shaped[i], feedback: text };
      }
      // alternatives the document's section does not mention keep their published feedback
      shaped.forEach((a, i) => {
        if (a.feedback && !(String.fromCharCode(65 + i) in feedbacks)) keptFeedback.push(String.fromCharCode(65 + i));
      });
    }
    return shaped;
  };
  if (!live) {
    const doc = mergeSimComment(null, { comentario: built.comentarioHtml, resumo: built.resumoHtml }, { comentario: true, resumo: true });
    return {
      content: {
        question: docQuestion,
        answers: answersFrom([], built.answers).map((a, i) => ({ ...a, feedback: a.feedback || (feedbacks[String.fromCharCode(65 + i)] ?? "") })),
        media_url: media,
        explanation_html: doc.html,
      },
      kept: [],
      feedbackKept: [],
    };
  }
  const merged = mergeSimComment(live.explanation_html, { comentario: built.comentarioHtml ? resolveImages(built.comentarioHtml, known) : null, resumo: built.resumoHtml }, sel);
  const answers = answersFrom(live.answers, built.answers);
  const after: SimContent = {
    question: sel.enunciado ? docQuestion : live.question,
    answers,
    media_url: sel.enunciado ? media : live.media_url,
    explanation_html: merged.html,
  };
  // the same text written another way keeps the published spelling
  if (equivalentHtml(live.question, after.question)) after.question = live.question;
  if (sameAnswerText(live.answers, after.answers)) after.answers = after.answers.map((a, i) => ({ ...a, text: live.answers[i].text }));
  return { content: after, kept: merged.kept, feedbackKept: keptFeedback };
}

/** The blocks that differ between the published copy and the merged one. */
export function changedSimBlocks(before: SimContent | null, after: SimContent): SimBlock[] {
  if (!before) {
    const segs = splitSimComment(after.explanation_html);
    return SIM_BLOCKS.filter(
      (b) => b === "enunciado" || b === "alternativas" || (b === "analise" && after.answers.some((a) => a.feedback)) || ((b === "comentario" || b === "resumo") && segs.some((s) => s.block === b)),
    );
  }
  const out: SimBlock[] = [];
  if (!equivalentHtml(before.question, after.question) || (before.media_url ?? null) !== (after.media_url ?? null)) out.push("enunciado");
  if (!sameAnswerText(before.answers, after.answers)) out.push("alternativas");
  if (!sameFeedback(before.answers, after.answers)) out.push("analise");
  if (!equivalentHtml(before.explanation_html, after.explanation_html)) {
    const b = splitSimComment(before.explanation_html);
    const a = splitSimComment(after.explanation_html);
    const changed = (["comentario", "resumo"] as const).filter((k) => !equivalentHtml(blockOfSegs(b, k), blockOfSegs(a, k)));
    out.push(...(changed.length ? changed : (["comentario"] as const)));
  }
  return out;
}

// ── analysis ──

export function cleanSimBlocks(b: Partial<SimBlockSelection> | null | undefined): SimBlockSelection {
  if (!b || typeof b !== "object") return { ...ALL_SIM_BLOCKS };
  return { enunciado: b.enunciado !== false, alternativas: b.alternativas !== false, analise: b.analise !== false, comentario: b.comentario !== false, resumo: b.resumo !== false };
}

function errorStatus(issues: SimItemAnalysis["issues"]): SimItemStatus {
  return issues.some((i) => i.severity === "erro" && SIM_IDENTIFICATION_ERRORS.includes(i.issue.code)) ? "erro" : "conferencia";
}

function riskBlocks(q: ParsedSim): { block: SimBlock; code: string }[] {
  const out: { block: SimBlock; code: string }[] = [];
  for (const w of q.warnings) {
    if (!SIM_RISK_CODES.includes(w.code)) continue;
    const b = w.params?.block;
    if (typeof b === "string" && (SIM_BLOCKS as readonly string[]).includes(b)) out.push({ block: b as SimBlock, code: w.code });
    else for (const all of SIM_BLOCKS) out.push({ block: all, code: w.code });
  }
  return out;
}

function addBlocked(list: { block: SimBlock; code: string }[], block: SimBlock, code: string): void {
  if (!list.some((x) => x.block === block && x.code === code)) list.push({ block, code });
}

/** The file's numbers per page: a Simulados 100Q question may only continue the page's sequence. */
export function fileNumbersByPage(items: SimParsedItem[]): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const it of items) {
    const q = it.parsed;
    if (q.simulado === null || q.number === null) continue;
    const k = simPageKey(q.resource, q.simulado, q.specialty);
    const set = out.get(k) ?? new Set<number>();
    set.add(q.number);
    out.set(k, set);
  }
  return out;
}

export function analyzeSimItem(item: SimParsedItem, ctx: SimContext, opts: { blocks?: SimBlockSelection; fileNumbers?: Map<string, Set<number>> } = {}): SimItemAnalysis {
  const q = item.parsed;
  const blocks = opts.blocks ?? { ...ALL_SIM_BLOCKS };
  const base: SimItemAnalysis = {
    seq: q.seq,
    resource: q.resource,
    simulado: q.simulado,
    specialty: q.specialty,
    number: q.number,
    heading: q.heading,
    status: "conferencia",
    issues: [],
    page: null,
    target: null,
    importableBlocks: [],
    blockedBlocks: [],
  };
  const issues = base.issues;
  for (const e of q.errors) issues.push({ severity: "erro", issue: e });
  for (const e of item.buildErrors) issues.push({ severity: "erro", issue: e });
  for (const w of q.warnings) issues.push({ severity: "conferencia", issue: w });
  for (const n of q.notices) issues.push({ severity: "info", issue: n });

  const built = item.built;
  if (!built || q.simulado === null || q.number === null || issues.some((i) => i.severity === "erro" && SIM_IDENTIFICATION_ERRORS.includes(i.issue.code))) {
    base.status = issues.some((i) => i.severity === "erro") ? errorStatus(issues) : "conferencia";
    return base;
  }

  // ── the page ──
  if (q.resource === "mini_simulados" && !ctx.specialties.has(normName(q.specialty))) {
    issues.push({ severity: "erro", issue: { code: "SPECIALTY_NOT_FOUND", params: { specialty: q.specialty ?? "" } } });
    base.status = "erro";
    return base;
  }
  const page = ctx.pages.get(simPageKey(q.resource, q.simulado, q.specialty));
  if (!page) {
    issues.push({ severity: "erro", issue: { code: "PAGE_NOT_FOUND", params: { simulado: q.simulado } } });
    base.status = "erro";
    return base;
  }
  base.page = { id: page.id, slug: page.slug, title: page.title, status: page.status, inModule60d: page.inModule60d };
  if (q.resource === "simulados_100q" && q.number > 100) {
    issues.push({ severity: "erro", issue: { code: "NUMBER_TOO_HIGH", params: { number: q.number, max: 100 } } });
    base.status = "erro";
    return base;
  }
  if (page.inModule60d) issues.push({ severity: "info", issue: { code: "IN_60D" } });

  // ── the question ──
  const idx = page.questions.findIndex((lq, i) => liveNumber(lq, i) === q.number);
  const live = idx >= 0 ? page.questions[idx] : null;
  let position = idx >= 0 ? page.questions[idx].position : 0;
  if (!live) {
    if (q.resource !== "simulados_100q") {
      issues.push({ severity: "erro", issue: { code: "NUMBER_NOT_IN_SIMULADO", params: { number: q.number, count: page.questions.length } } });
      base.status = "erro";
      return base;
    }
    // Simulados 100Q: only the continuation of the page's sequence is appended
    const count = page.questions.length;
    const fileNumbers = opts.fileNumbers?.get(simPageKey(q.resource, q.simulado, q.specialty)) ?? new Set<number>([q.number]);
    let contiguous = q.number > count;
    for (let k = count + 1; contiguous && k <= q.number; k++) if (!fileNumbers.has(k)) contiguous = false;
    if (!contiguous) {
      issues.push({ severity: "erro", issue: { code: "NUMBER_NOT_CONTIGUOUS", params: { number: q.number, next: count + 1 } } });
      base.status = "erro";
      return base;
    }
    position = q.number;
    issues.push({ severity: "info", issue: { code: "NEW_QUESTION" } });
  }

  // Pegada INEP: the source line is part of the identity (banca, original number, year). Mini Simulados: compared when
  // both have one.
  const liveSrc = live ? liveSource(live.content.question) : null;
  if (live && q.source && liveSrc && (q.resource === "pegada_inep" || q.resource === "mini_simulados")) {
    if (normName(q.source.bank) !== normName(liveSrc.bank) || q.source.original !== liveSrc.original || q.source.year !== liveSrc.year) {
      issues.push({ severity: "erro", issue: { code: "SOURCE_DIFFERS", params: { document: `${q.source.bank} | ${q.source.original} | ${q.source.year}`, published: `${liveSrc.bank} | ${liveSrc.original} | ${liveSrc.year}` } } });
      base.status = "erro";
      return base;
    }
  }

  const blocked = riskBlocks(q);
  // a published note after the source line that the document lacks is kept: the statement waits for the fix
  if (liveSrc?.note && q.source && !q.source.note) {
    addBlocked(blocked, "enunciado", "SOURCE_NOTE_MISSING");
    issues.push({ severity: "conferencia", issue: { code: "SOURCE_NOTE_MISSING", params: { note: liveSrc.note.slice(0, 120) } } });
  }
  // absence is not deletion: a published figure the document lacks keeps the statement from being imported
  if (live) {
    const liveFigures = (live.content.media_url ? 1 : 0) + imgSrcs(live.content.question).length;
    if (liveFigures > 0 && built.stemImages.length === 0) {
      addBlocked(blocked, "enunciado", "IMAGE_MISSING_IN_DOCUMENT");
      issues.push({ severity: "conferencia", issue: { code: "IMAGE_MISSING_IN_DOCUMENT" } });
    }
  }
  // feedback for an alternative the published question does not have (and alternatives are not imported)
  const sel: SimBlockSelection = { ...blocks };
  for (const b of blocked) sel[b.block] = false;
  if (live && !sel.alternativas && built.feedbacks) {
    const beyond = Object.keys(built.feedbacks).filter((l) => l.charCodeAt(0) - 65 >= live.content.answers.length);
    if (beyond.length) {
      addBlocked(blocked, "analise", "FEEDBACK_LETTER_MISSING");
      sel.analise = false;
      issues.push({ severity: "conferencia", issue: { code: "FEEDBACK_LETTER_MISSING", params: { letters: beyond.join(", ") } } });
    }
  }

  const known = live ? publishedFigures(live.content, ctx.imageHashes) : new Map<string, string>();
  const media = built.image ? (known.get(built.image.sha256) ?? importImagePlaceholder(built.image.sha256)) : null;
  const merged = mergeSimCopy(live ? live.content : null, built, q.resource, live ? sel : { ...ALL_SIM_BLOCKS }, media, known);
  const after = merged.content;
  const changed = changedSimBlocks(live ? live.content : null, after);
  const newFigures = importImagesIn(after);
  if (newFigures.length) issues.push({ severity: "info", issue: { code: live ? "IMAGE_REPLACED" : "IMAGE_PROTECTED", params: { count: newFigures.length } } });
  for (const k of merged.kept) issues.push({ severity: "info", issue: { code: "BLOCK_ABSENT_KEPT", params: { block: k } } });
  if (merged.feedbackKept.length) issues.push({ severity: "info", issue: { code: "FEEDBACK_KEPT", params: { letters: merged.feedbackKept.join(", ") } } });

  const keyChange = !!live && sel.alternativas && keyOf(live.content.answers) !== keyOf(after.answers);
  if (keyChange) issues.push({ severity: "info", issue: { code: "KEY_CHANGE" } });
  const skipped: SimTarget["skipped"] = !page.eligible ? "PAGE_NOT_ELIGIBLE" : page.hasDraft && changed.length > 0 ? "PAGE_HAS_DRAFT" : null;
  if (skipped === "PAGE_HAS_DRAFT") issues.push({ severity: "conferencia", issue: { code: "PAGE_HAS_DRAFT" } });
  if (skipped === "PAGE_NOT_ELIGIBLE") issues.push({ severity: "conferencia", issue: { code: "PAGE_NOT_ELIGIBLE" } });
  base.target = {
    pageId: page.id,
    questionId: live ? live.questionId : null,
    position,
    changed,
    keyChange,
    answersRecorded: live ? ctx.answersRecorded.get(live.questionId) ?? 0 : 0,
    before: live ? live.content : null,
    after,
    skipped,
  };
  base.blockedBlocks = blocked;
  base.importableBlocks = skipped === "PAGE_HAS_DRAFT" ? [] : SIM_BLOCKS.filter((b) => sel[b]);
  if (issues.some((i) => i.severity === "conferencia")) base.status = "conferencia";
  else if (!live) base.status = "novo";
  else if (changed.length === 0) base.status = "sem_alteracoes";
  else base.status = "alterado";
  return base;
}

/** May this item be written to the drafts with this selection? (an "erro" item never; "sem alterações" has nothing). */
export function isSimWritable(a: SimItemAnalysis, blocks: SimBlockSelection = ALL_SIM_BLOCKS): boolean {
  if (a.status === "erro" || a.status === "sem_alteracoes") return false;
  if (a.issues.some((i) => i.severity === "erro")) return false;
  if (!a.target || a.target.skipped) return false;
  if (a.importableBlocks.length === 0) return false;
  if (a.blockedBlocks.some((b) => blocks[b.block])) return false;
  return a.target.changed.length > 0;
}

export const simSelectedByDefault = (a: SimItemAnalysis): boolean => (a.status === "novo" || a.status === "alterado") && isSimWritable(a, ALL_SIM_BLOCKS);

export type SimDistributionRow = { key: string; title: string; counts: Record<SimItemStatus, number>; pageId: number | null; inModule60d: boolean };

/** One row per simulado page of the file, with the count of each status. */
export function simDistribution(items: SimItemAnalysis[]): SimDistributionRow[] {
  const rows = new Map<string, SimDistributionRow>();
  for (const a of items) {
    const key = a.page ? `p${a.page.id}` : `s${a.resource}|${normName(a.specialty)}|${a.simulado ?? "?"}`;
    let r = rows.get(key);
    if (!r) {
      r = {
        key,
        title: a.page?.title ? `${a.specialty ? a.specialty + " · " : ""}${a.page.title}` : `${a.specialty ? a.specialty + " · " : ""}${a.simulado != null ? `Simulado ${a.simulado}` : "?"}`,
        counts: { novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0 },
        pageId: a.page?.id ?? null,
        inModule60d: !!a.page?.inModule60d,
      };
      rows.set(key, r);
    }
    r.counts[a.status] += 1;
  }
  return [...rows.values()];
}
