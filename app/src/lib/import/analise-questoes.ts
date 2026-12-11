// Importação I1 — Questões oficiais do Revalida (Karina 2026-12-11, message 1a263313234b1369). Pure analysis: no
// database, no server imports. The server action loads the context (registrations, copies, pages, topics, image
// hashes) and calls these functions; the admin screen only shows their result.
//
// Her rules applied here:
// - An official question is identified by edition + number (+ booklet), never by its position in the file; every
//   copy of it on a Questões page is a target, in the same record (ids, answers, Revisão, Meu Plano preserved).
// - "Sem alterações": identical content creates no draft, no version and no record.
// - Classification: an existing official question is NEVER reclassified by the import; a difference is shown.
//   A new question is placed automatically only on an unambiguous match with an existing topic; otherwise she
//   chooses. No area, specialty, topic or page is ever created.
// - A page that already has a draft is left out of the import, with a notice.
// - New or changed images need the protected storage of preview Etapa 4: in I1 an identical image is kept and a
//   new or changed one makes the stem block "precisa de conferência" (the other blocks can still be imported).

import type { BuiltQuestion, ImportIssue, ParsedQuestion } from "@/lib/import/questoes-oficiais";

export type BlockName = "enunciado" | "alternativas" | "comentario";
export const BLOCKS: readonly BlockName[] = ["enunciado", "alternativas", "comentario"] as const;
export type BlockSelection = Record<BlockName, boolean>;
export const ALL_BLOCKS: BlockSelection = { enunciado: true, alternativas: true, comentario: true };

export type ImportOption = "ambos" | "somente_novos" | "somente_existentes";

export type QuestionContent = {
  question: string;
  answers: { text: string; correct: boolean; feedback: string }[];
  media_url: string | null;
  explanation_html: string | null;
  annulled: boolean;
};

export type LiveCopy = {
  questionId: number;
  pageId: number;
  content: QuestionContent;
};

export type ExamRow = {
  id: number;
  edition: string;
  number: number;
  booklet: string | null;
  annulled: boolean;
  topicId: number | null;
  secondary: number[];
  copies: LiveCopy[];
};

export type TopicRow = {
  id: number;
  name: string;
  specialty: string | null;
  area: string | null;
  sourcePageId: number | null;
};

export type PageInfo = {
  id: number;
  slug: string;
  title: string;
  status: string;
  /** isDraftEligible and not an archive page. */
  eligible: boolean;
  hasDraft: boolean;
};

export type AnalysisContext = {
  /** key `${edition}#${number}` */
  exams: Map<string, ExamRow>;
  topics: TopicRow[];
  pages: Map<number, PageInfo>;
  /** sha256 of each published image (media_url → hash; null = could not be checked). */
  imageHashes: Map<string, string | null>;
  /** Answers already recorded per question id (only needed where the key changes). */
  answersRecorded: Map<number, number>;
};

export type ItemStatus = "novo" | "alterado" | "sem_alteracoes" | "conferencia" | "erro";

export type TargetAnalysis = {
  pageId: number;
  /** null = a new question added to this page. */
  questionId: number | null;
  /** Blocks that differ from the published copy (empty = identical). */
  changed: BlockName[];
  keyChange: boolean;
  annulChange: boolean;
  answersRecorded: number;
  before: QuestionContent | null;
  after: QuestionContent;
  /** Why this copy is left out of the import (the page keeps its content). */
  skipped: null | "PAGE_HAS_DRAFT" | "PAGE_NOT_ELIGIBLE";
};

export type ClassificationCheck = {
  /** As written in the document. */
  document: { area: string | null; specialty: string | null; topic: string | null; secondary: string[] };
  /** The registration (existing question) or the destination (new question). */
  registered: { topicId: number | null; topic: string | null; specialty: string | null; area: string | null; secondary: string[] } | null;
  /** igual: the document names the registered topic; secundario: one of its secondary topics; diferente: another
   *  topic (registration kept, difference shown); nao_encontrado: no existing topic with that name; ausente: the
   *  document has no classification line. */
  result: "igual" | "secundario" | "diferente" | "nao_encontrado" | "ambiguo" | "ausente";
};

export type ItemAnalysis = {
  seq: number;
  edition: string | null;
  number: number | null;
  booklet: string | null;
  status: ItemStatus;
  /** Why the item has its status (errors, conferência reasons) and informational notes. */
  issues: { severity: "erro" | "conferencia" | "info"; issue: ImportIssue }[];
  classification: ClassificationCheck;
  targets: TargetAnalysis[];
  /** New questions only: the topic chosen (automatic or by her) and the candidates when ambiguous. */
  newTopicId: number | null;
  /** New questions only: the secondary topics the document names, each an exact existing topic. */
  newSecondaryIds: number[];
  candidates: number[];
  /** The blocks this item may import (a blocked block, e.g. a new image, is left out). */
  importableBlocks: BlockName[];
};

// ── names ───────────────────────────────────────────────────────────────────────────────────────────────────────

export function normName(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** "Clínica Médica · Pneumologia · Asma" as the platform names it (the line to copy into the Word template). */
export function classificationLine(t: Pick<TopicRow, "name" | "specialty" | "area">): string {
  return [t.area, t.specialty, t.name].filter((x): x is string => !!x && !!x.trim()).join(" · ");
}

/**
 * The existing topic(s) the document's classification names. Exact name match only (accents and case ignored);
 * the specialty, when written, must be the topic's specialty or its area. Never a "close" name.
 */
export function resolveTopic(
  doc: { area: string | null; specialty: string | null; topic: string | null },
  topics: TopicRow[],
): TopicRow[] {
  const name = normName(doc.topic);
  if (!name) return [];
  const byName = topics.filter((t) => normName(t.name) === name);
  const given = [doc.specialty, doc.area].map(normName).filter(Boolean);
  if (given.length === 0) return byName;
  return byName.filter((t) => given.includes(normName(t.specialty)) || given.includes(normName(t.area)));
}

// ── content comparison ──────────────────────────────────────────────────────────────────────────────────────────

const HEADER_RE = /^<h3><strong>Questão 0*(\d+) · Revalida (20\d{2}(?:\.[12])?)( · Anulada)?<\/strong><\/h3>/;

function splitHeader(html: string): { header: string; body: string } {
  const m = html.match(HEADER_RE);
  if (!m) return { header: "", body: html };
  return { header: m[0], body: html.slice(m[0].length) };
}

/**
 * The stem as published after the import: the document's stem body; the header line is the platform's own line
 * ("Questão N · Revalida E[ · Anulada]"), kept as it is written today when it already says the same thing (e.g. the
 * older "Questão 02" form), so a header style alone never counts as a change.
 */
export function mergedStem(liveQuestion: string | null, builtQuestion: string, annulled: boolean, edition: string, number: number): string {
  const built = splitHeader(builtQuestion);
  const header = officialHeaderLine(edition, number, annulled);
  if (liveQuestion) {
    const live = splitHeader(liveQuestion);
    const m = live.header.match(HEADER_RE);
    if (m && Number(m[1]) === number && m[2] === edition && !!m[3] === annulled) return live.header + built.body;
  }
  return header + built.body;
}

function officialHeaderLine(edition: string, number: number, annulled: boolean): string {
  return `<h3><strong>Questão ${number} · Revalida ${edition}${annulled ? " · Anulada" : ""}</strong></h3>`;
}

function keyOf(answers: { correct: boolean }[]): string {
  return answers.map((a, i) => (a.correct ? String.fromCharCode(65 + i) : "")).join("");
}

function sameAnswers(a: QuestionContent["answers"], b: QuestionContent["answers"]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => x.text === b[i].text && !!x.correct === !!b[i].correct && (x.feedback ?? "") === (b[i].feedback ?? ""));
}

/** The published copy with the selected blocks taken from the document. */
export function mergeCopy(
  live: QuestionContent,
  built: BuiltQuestion,
  doc: { annulled: boolean; edition: string; number: number },
  blocks: BlockSelection,
  keepImage: boolean,
): QuestionContent {
  const annulled = blocks.alternativas ? doc.annulled : live.annulled;
  const liveBody = splitHeader(live.question);
  const question = blocks.enunciado
    ? mergedStem(live.question, built.question, annulled, doc.edition, doc.number)
    : // stem untouched, only the header follows the annulment mark when that block is imported
      (liveBody.header ? mergedStem(live.question, liveBody.header + liveBody.body, annulled, doc.edition, doc.number) : live.question);
  return {
    question,
    answers: blocks.alternativas ? built.answers.map((a) => ({ ...a })) : live.answers,
    media_url: blocks.enunciado && !keepImage ? null : live.media_url,
    explanation_html: blocks.comentario ? (built.explanation_html || null) : live.explanation_html,
    annulled,
  };
}

/**
 * Same text, same rendering: older published HTML writes a quote as `&quot;` and some comments have no line break
 * between blocks; the builder writes `"` and a line break. Those differences alone are not changes (nothing is
 * written).
 */
export function equivalentHtml(a: string | null | undefined, b: string | null | undefined): boolean {
  const n = (s: string | null | undefined) =>
    (s ?? "").replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'").replace(/>\s*\n\s*</g, "><").trim();
  return n(a) === n(b);
}

function sameAnswersEquivalent(a: QuestionContent["answers"], b: QuestionContent["answers"]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => equivalentHtml(x.text, b[i].text) && !!x.correct === !!b[i].correct && equivalentHtml(x.feedback, b[i].feedback));
}

/** The merged copy, keeping the published value of every block that is only an equivalent spelling. */
export function keepEquivalent(before: QuestionContent, after: QuestionContent): QuestionContent {
  return {
    question: equivalentHtml(before.question, after.question) ? before.question : after.question,
    answers: sameAnswersEquivalent(before.answers, after.answers) ? before.answers : after.answers,
    media_url: after.media_url,
    explanation_html: equivalentHtml(before.explanation_html, after.explanation_html) ? before.explanation_html : after.explanation_html,
    annulled: after.annulled,
  };
}

export function changedBlocks(before: QuestionContent, after: QuestionContent): BlockName[] {
  const out: BlockName[] = [];
  if (before.question !== after.question || (before.media_url ?? null) !== (after.media_url ?? null)) out.push("enunciado");
  if (!sameAnswers(before.answers, after.answers) || before.annulled !== after.annulled) out.push("alternativas");
  if ((before.explanation_html ?? "") !== (after.explanation_html ?? "")) out.push("comentario");
  return out;
}

/** Errors that prevent identifying the question (her status "erro de identificação"). Any other error (content to
 *  correct in Word) is shown under "precisa de conferência"; neither can be imported. */
export const IDENTIFICATION_ERRORS: readonly string[] = ["NO_IDENTIFICATION", "EDITION_MISSING", "EDITION_INVALID", "NUMBER_MISSING", "NUMBER_OUT_OF_RANGE", "DUPLICATE_IN_FILE"];

function errorStatus(issues: ItemAnalysis["issues"]): ItemStatus {
  return issues.some((i) => i.severity === "erro" && IDENTIFICATION_ERRORS.includes(i.issue.code)) ? "erro" : "conferencia";
}

// ── one item ────────────────────────────────────────────────────────────────────────────────────────────────────

export type ParsedItem = { parsed: ParsedQuestion; built: BuiltQuestion | null; buildErrors: ImportIssue[] };

export function analyzeItem(
  item: ParsedItem,
  ctx: AnalysisContext,
  opts: { duplicateKeys: Set<string>; blocks?: BlockSelection; topicOverride?: number | null },
): ItemAnalysis {
  const q = item.parsed;
  const blocks = opts.blocks ?? ALL_BLOCKS;
  const issues: ItemAnalysis["issues"] = [];
  const docCls = {
    area: q.classification.area,
    specialty: q.classification.specialty,
    topic: q.classification.topic,
    secondary: q.classification.secondary ?? [],
  };
  const base: ItemAnalysis = {
    seq: q.seq,
    edition: q.edition,
    number: q.number,
    booklet: q.booklet,
    status: "erro",
    issues,
    classification: { document: docCls, registered: null, result: docCls.topic ? "nao_encontrado" : "ausente" },
    targets: [],
    newTopicId: null,
    newSecondaryIds: [],
    candidates: [],
    importableBlocks: [],
  };

  for (const e of q.errors) issues.push({ severity: "erro", issue: e });
  for (const e of item.buildErrors) issues.push({ severity: "erro", issue: e });
  for (const w of q.warnings) issues.push({ severity: "conferencia", issue: w });
  for (const n of q.notices) issues.push({ severity: "info", issue: n });
  for (const ig of q.ignored ?? []) issues.push({ severity: "info", issue: { code: "IGNORED_LINE", params: { what: ig.what, text: ig.text.slice(0, 160) } } });
  if (q.edition == null || q.number == null) {
    if (!issues.some((i) => i.severity === "erro")) issues.push({ severity: "erro", issue: { code: "NO_IDENTIFICATION" } });
    return base;
  }
  const key = `${q.edition}#${q.number}`;
  if (opts.duplicateKeys.has(key)) issues.push({ severity: "erro", issue: { code: "DUPLICATE_IN_FILE", params: { edition: q.edition, number: q.number } } });
  const exam = ctx.exams.get(key) ?? null;
  const topicById = new Map(ctx.topics.map((t) => [t.id, t]));
  const matches = resolveTopic(docCls, ctx.topics);
  // An item in error still shows under its registered topic (distribution), with no write.
  if (issues.some((i) => i.severity === "erro") || !item.built) {
    if (exam) applyRegistered(base, exam, docCls, matches, topicById);
    base.status = errorStatus(issues);
    return base;
  }
  const built = item.built;

  // No published question text says "preliminar" (permanent rule): a selected block that does is refused.
  const PRELIM = /preliminar/i;
  const prelimIn: string[] = [];
  if (blocks.enunciado && PRELIM.test(built.question)) prelimIn.push("stem");
  if (blocks.alternativas && built.answers.some((a) => PRELIM.test(a.text) || PRELIM.test(a.feedback ?? ""))) prelimIn.push("options");
  if (blocks.comentario && PRELIM.test(built.explanation_html ?? "")) prelimIn.push("comment");
  if (prelimIn.length) {
    for (const where of prelimIn) issues.push({ severity: "erro", issue: { code: "TEXT_PRELIMINAR", params: { where } } });
    if (exam) applyRegistered(base, exam, docCls, matches, topicById);
    base.status = errorStatus(issues);
    return base;
  }


  // ── image (stem block) ──
  let imageBlocked = false;
  let keepImageFor = (_mediaUrl: string | null): boolean => true;
  if (built.image) {
    const hash = built.image.sha256;
    keepImageFor = (mediaUrl) => !!mediaUrl && ctx.imageHashes.get(mediaUrl) === hash;
  }

  if (!exam) {
    // ── NEW official question ──
    let topicId: number | null = null;
    if (opts.topicOverride != null && topicById.get(opts.topicOverride)?.sourcePageId) topicId = opts.topicOverride;
    else if (matches.length === 1 && matches[0].sourcePageId) topicId = matches[0].id;
    base.candidates = matches.filter((t) => t.sourcePageId).map((t) => t.id);
    base.classification.result = !docCls.topic ? "ausente" : matches.length === 0 ? "nao_encontrado" : matches.length > 1 ? "ambiguo" : "igual";
    const secondary: number[] = [];
    for (const name of docCls.secondary) {
      const s = resolveTopic({ area: null, specialty: null, topic: name }, ctx.topics);
      if (s.length === 1) secondary.push(s[0].id);
      else issues.push({ severity: "conferencia", issue: { code: "SECONDARY_TOPIC_NOT_FOUND", params: { topic: name } } });
    }
    if (built.image) {
      imageBlocked = true;
      issues.push({ severity: "conferencia", issue: { code: "IMAGE_NEEDS_ETAPA4" } });
    }
    if (!blocks.enunciado || !blocks.alternativas) {
      issues.push({ severity: "conferencia", issue: { code: "NEW_NEEDS_ALL_BLOCKS" } });
    }
    if (topicId == null) {
      issues.push({ severity: "conferencia", issue: { code: base.classification.result === "ausente" ? "NEW_WITHOUT_CLASSIFICATION" : base.classification.result === "ambiguo" ? "TOPIC_AMBIGUOUS" : "TOPIC_NOT_FOUND", params: { topic: docCls.topic ?? "" } } });
      base.status = "conferencia";
      return base;
    }
    const t = topicById.get(topicId)!;
    base.newTopicId = topicId;
    base.newSecondaryIds = secondary.filter((id) => id !== topicId);
    base.classification.registered = {
      topicId,
      topic: t.name,
      specialty: t.specialty,
      area: t.area,
      secondary: secondary.map((id) => topicById.get(id)?.name ?? String(id)),
    };
    const page = ctx.pages.get(t.sourcePageId!);
    const after: QuestionContent = {
      question: built.question,
      answers: built.answers.map((a) => ({ ...a })),
      media_url: null,
      explanation_html: built.explanation_html || null,
      annulled: q.annulled,
    };
    base.targets.push({
      pageId: t.sourcePageId!,
      questionId: null,
      changed: ["enunciado", "alternativas", "comentario"],
      keyChange: false,
      annulChange: false,
      answersRecorded: 0,
      before: null,
      after,
      skipped: !page || !page.eligible ? "PAGE_NOT_ELIGIBLE" : page.hasDraft ? "PAGE_HAS_DRAFT" : null,
    });
    base.importableBlocks = imageBlocked || !blocks.enunciado || !blocks.alternativas ? [] : ["enunciado", "alternativas", "comentario"];
    const writable = base.targets.some((t2) => !t2.skipped);
    if (!writable) issues.push({ severity: "conferencia", issue: { code: base.targets[0].skipped === "PAGE_HAS_DRAFT" ? "PAGE_HAS_DRAFT" : "PAGE_NOT_ELIGIBLE" } });
    base.status = issues.some((i) => i.severity === "conferencia") ? "conferencia" : "novo";
    return base;
  }

  // ── EXISTING official question ──
  applyRegistered(base, exam, docCls, matches, topicById);
  if (q.booklet && exam.booklet && normName(q.booklet) !== normName(exam.booklet)) {
    issues.push({ severity: "conferencia", issue: { code: "BOOKLET_DIFFERS", params: { document: q.booklet, registered: exam.booklet } } });
  }
  // Secondary topics are compared, never changed by the import (an absent line is not a difference).
  if (docCls.secondary.length) {
    const reg2 = new Set(exam.secondary.map((id) => normName(topicById.get(id)?.name)));
    const doc2 = new Set(docCls.secondary.map(normName));
    if (reg2.size !== doc2.size || [...doc2].some((x) => !reg2.has(x))) {
      issues.push({ severity: "info", issue: { code: "SECONDARY_DIFFERS", params: { document: docCls.secondary.join("; "), registered: exam.secondary.map((id) => topicById.get(id)?.name ?? "").join("; ") } } });
    }
  }

  const usable = blocks;
  let anyImageIssue = false;
  for (const copy of exam.copies) {
    const page = ctx.pages.get(copy.pageId);
    const live = copy.content;
    // image of this copy
    let keepImage = true;
    if (usable.enunciado) {
      if (built.image) {
        if (!live.media_url || ctx.imageHashes.get(live.media_url) == null || !keepImageFor(live.media_url)) {
          anyImageIssue = true;
          keepImage = true; // never written in I1: the stem block is blocked below
        }
      } else if (live.media_url) {
        anyImageIssue = true; // the document lacks the published image: kept, and shown for conferência
      }
    }
    const after = keepEquivalent(live, mergeCopy(live, built, { annulled: q.annulled, edition: q.edition, number: q.number }, usable, keepImage));
    const changed = changedBlocks(live, after);
    const keyChange = blocks.alternativas && keyOf(live.answers) !== keyOf(after.answers);
    base.targets.push({
      pageId: copy.pageId,
      questionId: copy.questionId,
      changed,
      keyChange,
      annulChange: live.annulled !== after.annulled,
      answersRecorded: ctx.answersRecorded.get(copy.questionId) ?? 0,
      before: live,
      after,
      skipped: !page || !page.eligible ? "PAGE_NOT_ELIGIBLE" : page.hasDraft && changed.length > 0 ? "PAGE_HAS_DRAFT" : null,
    });
  }
  if (anyImageIssue) {
    imageBlocked = true;
    const missing = !built.image;
    issues.push({ severity: "conferencia", issue: { code: missing ? "IMAGE_MISSING_IN_DOCUMENT" : "IMAGE_NEEDS_ETAPA4" } });
  }
  base.importableBlocks = BLOCKS.filter((b) => blocks[b] && !(b === "enunciado" && imageBlocked));
  // Recompute with the importable blocks only (a blocked stem is never written).
  if (imageBlocked) {
    const sel: BlockSelection = { enunciado: false, alternativas: blocks.alternativas, comentario: blocks.comentario };
    base.targets = base.targets.map((t) => {
      const copy = exam.copies.find((c) => c.questionId === t.questionId)!;
      const after = keepEquivalent(copy.content, mergeCopy(copy.content, built, { annulled: q.annulled, edition: q.edition!, number: q.number! }, sel, true));
      const changed = changedBlocks(copy.content, after);
      const page = ctx.pages.get(copy.pageId);
      return {
        ...t,
        after,
        changed,
        keyChange: sel.alternativas && keyOf(copy.content.answers) !== keyOf(after.answers),
        annulChange: copy.content.annulled !== after.annulled,
        skipped: !page || !page.eligible ? "PAGE_NOT_ELIGIBLE" : page.hasDraft && changed.length > 0 ? "PAGE_HAS_DRAFT" : null,
      };
    });
  }
  const changedTargets = base.targets.filter((t) => t.changed.length > 0);
  if (changedTargets.some((t) => t.skipped === "PAGE_HAS_DRAFT")) issues.push({ severity: "info", issue: { code: "PAGE_HAS_DRAFT" } });
  if (base.targets.some((t) => t.skipped === "PAGE_NOT_ELIGIBLE")) issues.push({ severity: "info", issue: { code: "COPY_ON_ARCHIVE_PAGE" } });
  if (changedTargets.some((t) => t.keyChange)) issues.push({ severity: "info", issue: { code: "KEY_CHANGE" } });
  if (changedTargets.some((t) => t.annulChange)) issues.push({ severity: "info", issue: { code: "ANNULMENT_CHANGE" } });

  if (issues.some((i) => i.severity === "conferencia")) base.status = "conferencia";
  else if (changedTargets.length === 0) base.status = "sem_alteracoes";
  else base.status = "alterado";
  return base;
}

/** The registration of an existing official question, and how the document's classification compares with it. */
function applyRegistered(
  base: ItemAnalysis,
  exam: ExamRow,
  docCls: ClassificationCheck["document"],
  matches: TopicRow[],
  topicById: Map<number, TopicRow>,
): TopicRow | null {
  const reg = exam.topicId != null ? topicById.get(exam.topicId) ?? null : null;
  base.classification.registered = {
    topicId: exam.topicId,
    topic: reg?.name ?? null,
    specialty: reg?.specialty ?? null,
    area: reg?.area ?? null,
    secondary: exam.secondary.map((id) => topicById.get(id)?.name ?? String(id)),
  };
  if (!docCls.topic) base.classification.result = "ausente";
  else if (matches.some((m) => m.id === exam.topicId)) base.classification.result = "igual";
  else if (matches.some((m) => exam.secondary.includes(m.id))) base.classification.result = "secundario";
  else if (matches.length === 0) base.classification.result = "nao_encontrado";
  else base.classification.result = "diferente";
  // Shown on every item of an existing question, including those that need checking (the registration is kept).
  if (base.classification.result === "diferente" || base.classification.result === "nao_encontrado") {
    base.issues.push({ severity: "info", issue: { code: "CLASSIFICATION_DIFFERS", params: { document: docCls.topic ?? "", registered: reg?.name ?? "" } } });
  }
  return reg;
}

/** Keys (edition#number) that appear more than once in the file. */
export function duplicateKeys(questions: ParsedQuestion[]): Set<string> {
  const seen = new Map<string, number>();
  for (const q of questions) {
    if (q.edition == null || q.number == null) continue;
    const k = `${q.edition}#${q.number}`;
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k));
}

/** May this item be written to the drafts with this option? (an "erro" item never; "sem alterações" has nothing). */
export function isWritable(a: ItemAnalysis, option: ImportOption): boolean {
  if (a.status === "erro" || a.status === "sem_alteracoes") return false;
  if (a.issues.some((i) => i.severity === "erro")) return false;
  if (a.importableBlocks.length === 0) return false;
  const isNew = a.targets.some((t) => t.questionId == null);
  if (option === "somente_novos" && !isNew) return false;
  if (option === "somente_existentes" && isNew) return false;
  return a.targets.some((t) => !t.skipped && t.changed.length > 0);
}

/** Selected by default: new and changed items; never "precisa de conferência" (she ticks those herself). */
export function selectedByDefault(a: ItemAnalysis, option: ImportOption): boolean {
  return (a.status === "novo" || a.status === "alterado") && isWritable(a, option);
}

export type DistributionRow = {
  area: string | null;
  specialty: string | null;
  topic: string | null;
  topicId: number | null;
  counts: Record<ItemStatus, number>;
  divergences: number;
  pages: number;
};

/** Distribution by área › especialidade › tema (the registered topic, or the destination of a new question). */
export function distribution(items: ItemAnalysis[]): DistributionRow[] {
  const rows = new Map<string, DistributionRow & { pageSet: Set<number> }>();
  for (const a of items) {
    const r = a.classification.registered;
    const key = r?.topicId != null ? `t${r.topicId}` : "none";
    let row = rows.get(key);
    if (!row) {
      row = {
        area: r?.area ?? null,
        specialty: r?.specialty ?? null,
        topic: r?.topic ?? null,
        topicId: r?.topicId ?? null,
        counts: { novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0 },
        divergences: 0,
        pages: 0,
        pageSet: new Set(),
      };
      rows.set(key, row);
    }
    row.counts[a.status] += 1;
    if (a.classification.result === "diferente" || a.classification.result === "nao_encontrado") row.divergences += 1;
    for (const t of a.targets) if (t.changed.length > 0 && !t.skipped) row.pageSet.add(t.pageId);
  }
  return [...rows.values()]
    .map(({ pageSet, ...r }) => ({ ...r, pages: pageSet.size }))
    .sort((x, y) =>
      `${x.area ?? x.specialty ?? "~"}|${x.specialty ?? "~"}|${x.topic ?? "~"}`.localeCompare(
        `${y.area ?? y.specialty ?? "~"}|${y.specialty ?? "~"}|${y.topic ?? "~"}`,
        "pt-BR",
      ),
    );
}
