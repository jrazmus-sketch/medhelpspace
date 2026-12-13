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
// - A page that already has a draft is not written: the question waits until that page is free (see point 7).
// - New or changed images need the protected storage of preview Etapa 4: in I1 an identical image is kept and a
//   new or changed one blocks the stem block (unticking it imports the other blocks).

// Karina 2026-12-11 (1a2669c2a108ae64), complementary rules:
// - Point 9: the comment is four blocks that can be updated separately (Comentário, Análise das alternativas
//   incorretas, PEGA REVALIDA, Resumo-chave). A block that is published but absent from the document is NEVER removed:
//   the published block is kept and the difference is shown.
// - Point 4: a selected block with a risk of losing information (format not reproduced, unreadable link, merged
//   cells, automatic numbering, new image, …) makes the item "precisa de conferência" and NOT importable; unticking
//   that block (which keeps the published one) or correcting the Word file is the way forward.
// - Point 6: edition, original number (it must exist in the edition), booklet and correspondence with the
//   registered question (the statement must be the same question) are identification errors.
// - Point 7: an import never undoes a registered annulment or an official rectification; every copy of a question is
//   updated together (a copy whose page has a draft holds the whole question back).

import { commentBlockOf, IMPORT_IMAGE_SCHEME, importImagePlaceholder, RISK_CODES, type BuiltQuestion, type CommentBlock, type ImportIssue, type ParsedQuestion } from "@/lib/import/questoes-oficiais";

export type BlockName = "enunciado" | "alternativas" | CommentBlock;
export const COMMENT_BLOCKS: readonly CommentBlock[] = ["comentario", "analise", "pega", "resumo"] as const;
export const BLOCKS: readonly BlockName[] = ["enunciado", "alternativas", ...COMMENT_BLOCKS] as const;
export type BlockSelection = Record<BlockName, boolean>;
export const ALL_BLOCKS: BlockSelection = { enunciado: true, alternativas: true, comentario: true, analise: true, pega: true, resumo: true };

// ── comment blocks ──────────────────────────────────────────────────────────────────────────────────────────────

export type CommentSegment = { block: CommentBlock; html: string };

/**
 * The comment HTML cut at each `<h4>` title, each piece tagged with its block. Text before the first title (older
 * comments) belongs to the Comentário. Joining the pieces with "\n" gives the builder's HTML back exactly.
 */
export function splitComment(html: string | null | undefined): CommentSegment[] {
  const src = (html ?? "").trim();
  if (!src) return [];
  const out: CommentSegment[] = [];
  let prev: CommentBlock | null = null;
  for (const chunk of src.split(/(?=<h4>)/)) {
    const piece = chunk.replace(/\s+$/, "");
    if (!piece) continue;
    const m = /^<h4>([\s\S]*?)<\/h4>/.exec(piece);
    const block: CommentBlock = m ? commentBlockOf(m[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim(), prev) : prev ?? "comentario";
    prev = block;
    out.push({ block, html: piece });
  }
  return out;
}

/** The HTML of one block (all its pieces, in order), or "" when the comment does not have it. */
export function blockHtml(segs: CommentSegment[], block: CommentBlock): string {
  return segs.filter((s) => s.block === block).map((s) => s.html).join("\n");
}

/**
 * The published comment with the selected blocks taken from the document. A selected block the document does not
 * have is kept as published (`kept`); a block only the document has is added in the platform's order. Unselected
 * blocks are never touched, and their order is kept.
 */
export function mergeComment(live: string | null, built: string, blocks: BlockSelection): { html: string | null; kept: CommentBlock[] } {
  const liveSegs = splitComment(live);
  const docSegs = splitComment(built);
  const kept: CommentBlock[] = [];
  const has = (segs: CommentSegment[], b: CommentBlock) => segs.some((s) => s.block === b);
  if (COMMENT_BLOCKS.every((b) => !blocks[b])) return { html: live, kept };
  // nothing published yet: the document's comment as it is (its own order)
  if (liveSegs.length === 0) {
    const sel = docSegs.filter((s) => blocks[s.block]);
    return { html: sel.length ? sel.map((s) => s.html).join("\n") : live, kept };
  }
  let out = liveSegs.slice();
  for (const b of COMMENT_BLOCKS) {
    if (!blocks[b]) continue;
    if (!has(docSegs, b)) {
      if (has(liveSegs, b)) kept.push(b);
      continue;
    }
    // the same text written another way (&quot;, line breaks) is not a change: the published block stays
    if (has(liveSegs, b) && equivalentHtml(blockHtml(liveSegs, b), blockHtml(docSegs, b))) continue;
    const fresh = docSegs.filter((s) => s.block === b);
    const at = out.findIndex((s) => s.block === b);
    if (at >= 0) {
      out = [...out.slice(0, at), ...fresh, ...out.slice(at).filter((s) => s.block !== b)];
    } else {
      // after the last piece of a block that comes before it in the platform's order
      const order = COMMENT_BLOCKS.indexOf(b);
      let ins = 0;
      out.forEach((s, i) => {
        if (COMMENT_BLOCKS.indexOf(s.block) < order) ins = i + 1;
      });
      out = [...out.slice(0, ins), ...fresh, ...out.slice(ins)];
    }
  }
  const html = out.map((s) => s.html).join("\n");
  // unchanged pieces keep the published spelling of the whole comment
  if (equivalentHtml(html, live)) return { html: live, kept };
  return { html: html || null, kept };
}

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
  /** Question ids with an official Inep rectification recorded (quiz_answer_key_changes kind retificacao_inep). */
  officialKeyChanged?: Set<number>;
  /** Words of the statement of every registered question of the document's editions (edition → number → words),
   *  to name the registered question a non-corresponding statement matches. */
  editionStems?: Map<string, Map<number, string[]>>;
  /** Today in Brazil (YYYY-MM-DD), for "an edition that has not happened yet". */
  today?: string;
  /** Every registered edition (highest number, booklet). Defaults to the editions of `exams`. */
  /** count = registered questions (undefined = unknown, treated as complete). */
  editions?: Map<string, RegisteredEdition>;
};

export type RegisteredEdition = { max: number; booklet: string | null; count?: number };

/** Registered editions: highest number, booklet and how many questions. */
export function registeredEditions(exams: Map<string, ExamRow>): Map<string, RegisteredEdition> {
  const out = new Map<string, RegisteredEdition>();
  for (const e of exams.values()) {
    const r = out.get(e.edition);
    if (!r) out.set(e.edition, { max: e.number, booklet: e.booklet, count: 1 });
    else {
      r.max = Math.max(r.max, e.number);
      r.count = (r.count ?? 0) + 1;
    }
  }
  return out;
}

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
  /** The blocks this item may import: selected and not blocked. */
  importableBlocks: BlockName[];
  /** Blocks that cannot be imported until the Word file is corrected (risk of losing information, an image that
   *  waits for Etapa 4, an annulment or an official rectification the document would undo). While one of them is
   *  selected the item is not written: she unticks it explicitly to import the other blocks. */
  blockedBlocks: { block: BlockName; code: string }[];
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
// ── figures ──

const IMG_SRC_RE = /<img\b[^>]*?\bsrc="([^"]+)"/gi;
const IMPORT_IMAGE_RE = new RegExp(`${IMPORT_IMAGE_SCHEME}([0-9a-zA-Z]+)`, "g");

/** The addresses of the <img> inside a piece of HTML, in order. */
export function imgSrcs(html: string | null | undefined): string[] {
  return [...(html ?? "").matchAll(IMG_SRC_RE)].map((m) => m[1]);
}

/** Every published figure of a question (stem media_url, figures in the statement and in the comment). */
export function publishedFigureUrls(c: Pick<QuestionContent, "media_url" | "question" | "explanation_html">): string[] {
  return [...(c.media_url ? [c.media_url] : []), ...imgSrcs(c.question), ...imgSrcs(c.explanation_html)].filter((u) => !u.startsWith(IMPORT_IMAGE_SCHEME));
}

/** sha256 → published address, for the figures of this copy whose content could be read. */
export function publishedFigures(c: QuestionContent, hashes: Map<string, string | null>): Map<string, string> {
  const out = new Map<string, string>();
  for (const u of publishedFigureUrls(c)) {
    const h = hashes.get(u);
    if (h && !out.has(h)) out.set(h, u);
  }
  return out;
}

/** The file's figures that are already published keep their published address; the others stay placeholders. */
export function resolveImportImages(html: string | null, known: Map<string, string>): string | null {
  if (html == null) return html;
  return html.replace(IMPORT_IMAGE_RE, (m, sha: string) => known.get(sha) ?? m);
}

/** The new figures (placeholders) a content still carries. */
export function importImagesIn(c: Pick<QuestionContent, "media_url" | "question" | "explanation_html">): string[] {
  const out = new Set<string>();
  for (const text of [c.media_url ?? "", c.question ?? "", c.explanation_html ?? ""]) for (const m of text.matchAll(IMPORT_IMAGE_RE)) out.add(m[1]);
  return [...out];
}

export function mergeCopy(
  live: QuestionContent,
  built: BuiltQuestion,
  doc: { annulled: boolean; edition: string; number: number },
  blocks: BlockSelection,
  /** The stem figure when the stem block is imported: the published address of an identical figure, the file's
   *  placeholder for a new one, or null (none, or several figures inside the statement). */
  media: string | null,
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
    media_url: blocks.enunciado ? media : live.media_url,
    explanation_html: mergeComment(live.explanation_html, built.explanation_html, blocks).html,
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
  if ((before.explanation_html ?? "") !== (after.explanation_html ?? "")) {
    const b = splitComment(before.explanation_html);
    const a = splitComment(after.explanation_html);
    const changed = COMMENT_BLOCKS.filter((k) => blockHtml(b, k) !== blockHtml(a, k));
    // a difference that is only the order or spacing of the pieces still counts (as the Comentário)
    out.push(...(changed.length ? changed : (["comentario"] as const)));
  }
  return out;
}

// ── identification (point 6) ────────────────────────────────────────────────────────────────────────────────────

/** Words of a statement, for the correspondence check (accents, case, punctuation and tags ignored). */
export function stemWords(textOrHtml: string): string[] {
  return normName(textOrHtml.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ")).split(" ").filter((w) => w.length > 1);
}

/** The statement of a parsed question as plain text (paragraphs and table cells). */
export function parsedStemText(q: Pick<ParsedQuestion, "stem">): string {
  return q.stem.map((s) => (s.k === "p" ? s.lines.join(" ") : s.k === "table" ? s.rows.flat().join(" ") : "")).join(" ");
}

/** The statement of a published question, without the "Questão N · Revalida E" header. */
export function liveStemText(questionHtml: string): string {
  return splitHeader(questionHtml).body;
}

/** Dice coefficient of the two word multisets (1 = the same words). */
export function stemSimilarity(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const count = new Map<string, number>();
  for (const w of a) count.set(w, (count.get(w) ?? 0) + 1);
  let common = 0;
  for (const w of b) {
    const n = count.get(w) ?? 0;
    if (n > 0) {
      common++;
      count.set(w, n - 1);
    }
  }
  return (2 * common) / (a.length + b.length);
}

/**
 * Below this, the document's statement is not the registered question (a number from another booklet or version of
 * the exam, or a typing error in the number). Measured 11/12 on the 188 real questions against production (fidelity
 * report): each scores 1.000 against its own registered copy; the closest OTHER registered question scores at most
 * 0.482 in the same edition and 0.512 in any edition. 0.75 is the midpoint between the two.
 */
export const STEM_MATCH_MIN = 0.75;

/** "2026.2" → 20262; "2021" → 20210 (for ordering editions). */
export function editionKey(e: string): number {
  const [y, s] = e.split(".");
  return Number(y) * 10 + (s ? Number(s) : 0);
}

/** The booklet whose numbering the registration follows when the registration names none. */
export const REFERENCE_BOOKLET = "Caderno 1";

/** Errors that prevent identifying the question (her status "Erro de identificação": edition, original number,
 *  booklet / correspondence with the registered question, duplicate — Karina 2026-12-11, point 6). Any other problem is
 *  "Precisa de conferência"; neither can be imported. */
export const IDENTIFICATION_ERRORS: readonly string[] = [
  "NO_IDENTIFICATION",
  "EDITION_MISSING",
  "EDITION_INVALID",
  "EDITION_CONFLICT",
  "EDITION_NOT_OFFICIAL",
  "NUMBER_MISSING",
  "NUMBER_OUT_OF_RANGE",
  "NUMBER_NOT_IN_EDITION",
  "BOOKLET_DIFFERS",
  "STEM_DOES_NOT_MATCH",
  "STEM_MATCHES_OTHER",
  "STEM_ALREADY_REGISTERED",
  "DUPLICATE_IN_FILE",
];

function errorStatus(issues: ItemAnalysis["issues"]): ItemStatus {
  return issues.some((i) => i.severity === "erro" && IDENTIFICATION_ERRORS.includes(i.issue.code)) ? "erro" : "conferencia";
}

/** Statements shorter than this (an image question, a one-line stem) are not compared. */
const STEM_MIN_WORDS = 8;

/** The registered question whose statement is closest to `words` (optionally within one edition). */
function closestStem(words: string[], stems: Map<string, Map<number, string[]>> | undefined, edition: string | null): { edition: string; number: number; score: number } | null {
  if (!stems) return null;
  let best: { edition: string; number: number; score: number } | null = null;
  for (const [ed, byNumber] of stems) {
    if (edition && ed !== edition) continue;
    for (const [n, w] of byNumber) {
      if (w.length < STEM_MIN_WORDS) continue;
      const score = stemSimilarity(words, w);
      if (!best || score > best.score) best = { edition: ed, number: n, score };
    }
  }
  return best;
}

/** Identification against the registry: edition, number, booklet and correspondence of the statement. */
function identify(q: ParsedQuestion, exam: ExamRow | null, ctx: AnalysisContext, issues: ItemAnalysis["issues"], distinctFrom: string | null = null): void {
  const edition = q.edition!;
  const number = q.number!;
  const editions = ctx.editions ?? registeredEditions(ctx.exams);
  const reg = editions.get(edition);
  const err = (code: string, params?: ImportIssue["params"]) => issues.push({ severity: "erro", issue: params ? { code, params } : { code } });
  const docWords = stemWords(parsedStemText(q));
  if (reg) {
    if (!exam) {
      // The newest edition still being registered (a 100-question caderno sent in parts, 2026.2 Q01–43 then Q44–100):
      // a number it does not have yet is a new question of it. Every older edition is complete, so this never applies
      // to them.
      if (isLatestEdition(edition, editions) && reg.count !== undefined && reg.count < OFFICIAL_EDITION_SIZE) {
        issues.push({ severity: "info", issue: { code: "EDITION_IN_PROGRESS", params: { edition, registered: reg.count } } });
        const registered = reg.booklet ?? REFERENCE_BOOKLET;
        if (q.booklet && normName(q.booklet) !== normName(registered)) err("BOOKLET_DIFFERS", { document: q.booklet, registered });
        checkAlreadyRegistered(docWords, ctx, issues, distinctFrom);
        return;
      }
      err("NUMBER_NOT_IN_EDITION", { edition, number, max: reg.max });
    }
    const registered = exam?.booklet ?? reg.booklet ?? REFERENCE_BOOKLET;
    if (q.booklet && normName(q.booklet) !== normName(registered)) err("BOOKLET_DIFFERS", { document: q.booklet, registered });
    if (exam && exam.copies.length && docWords.length >= STEM_MIN_WORDS) {
      const liveWords = stemWords(liveStemText(exam.copies[0].content.question));
      if (liveWords.length >= STEM_MIN_WORDS && stemSimilarity(docWords, liveWords) < STEM_MATCH_MIN) {
        const other = closestStem(docWords, ctx.editionStems, edition);
        if (other && other.number !== number && other.score >= STEM_MATCH_MIN) err("STEM_MATCHES_OTHER", { edition, number, other: other.number });
        else err("STEM_DOES_NOT_MATCH", { edition, number });
      }
    }
    return;
  }
  // An edition the platform does not have yet: only one after the last registered edition, not in the future.
  if (editions.size > 0) {
    let latest = "";
    for (const e of editions.keys()) if (!latest || editionKey(e) > editionKey(latest)) latest = e;
    const thisYear = Number((ctx.today ?? new Date().toISOString()).slice(0, 4));
    if (editionKey(edition) <= editionKey(latest) || Number(edition.slice(0, 4)) > thisYear) err("EDITION_NOT_OFFICIAL", { edition, latest });
  }
  if (q.booklet && normName(q.booklet) !== normName(REFERENCE_BOOKLET)) err("BOOKLET_DIFFERS", { document: q.booklet, registered: REFERENCE_BOOKLET });
  checkAlreadyRegistered(docWords, ctx, issues, distinctFrom);
}

/** Questions in a complete official edition. */
export const OFFICIAL_EDITION_SIZE = 100;

function isLatestEdition(edition: string, editions: Map<string, unknown>): boolean {
  for (const e of editions.keys()) if (editionKey(e) > editionKey(edition)) return false;
  return true;
}

/** The same question already registered under another edition or number: never a second registration. */
function checkAlreadyRegistered(docWords: string[], ctx: AnalysisContext, issues: ItemAnalysis["issues"], distinctFrom: string | null): void {
  if (docWords.length < STEM_MIN_WORDS) return;
  const other = closestStem(docWords, ctx.editionStems, null);
  if (!other || other.score < STEM_MATCH_MIN) return;
  // Inep sometimes reuses a clinical case with a new question (2026.2 Q4 ← 2024.2 Q49): the reviewer confirms that
  // THIS match is another question; the confirmation names the registered one, so it lifts no other match
  if (distinctFrom === `${other.edition}#${other.number}`) issues.push({ severity: "info", issue: { code: "STEM_SIMILAR_CONFIRMED", params: { edition: other.edition, number: other.number } } });
  else issues.push({ severity: "erro", issue: { code: "STEM_ALREADY_REGISTERED", params: { edition: other.edition, number: other.number } } });
}

/** Blocks the parser found at risk (RISK_CODES carry the block they affect; one without a block holds them all). */
function riskBlocks(q: ParsedQuestion): { block: BlockName; code: string }[] {
  const out: { block: BlockName; code: string }[] = [];
  for (const w of q.warnings) {
    if (!RISK_CODES.includes(w.code)) continue;
    const b = w.params?.block;
    if (typeof b === "string" && (BLOCKS as readonly string[]).includes(b)) out.push({ block: b as BlockName, code: w.code });
    else for (const all of BLOCKS) out.push({ block: all, code: w.code });
  }
  return out;
}

function addBlocked(list: { block: BlockName; code: string }[], block: BlockName, code: string): void {
  if (!list.some((x) => x.block === block && x.code === code)) list.push({ block, code });
}

/** The selection minus the blocked blocks (what would be written once she unticks them). */
function effectiveSelection(blocks: BlockSelection, blocked: { block: BlockName }[]): BlockSelection {
  const out = { ...blocks };
  for (const b of blocked) out[b.block] = false;
  return out;
}

// ── one item ────────────────────────────────────────────────────────────────────────────────────────────────────

export type ParsedItem = { parsed: ParsedQuestion; built: BuiltQuestion | null; buildErrors: ImportIssue[] };

export function analyzeItem(
  item: ParsedItem,
  ctx: AnalysisContext,
  opts: { duplicateKeys: Set<string>; blocks?: BlockSelection; topicOverride?: number | null; distinctFrom?: string | null },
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
    blockedBlocks: [],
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
  if (!issues.some((i) => i.severity === "erro" && IDENTIFICATION_ERRORS.includes(i.issue.code))) identify(q, exam, ctx, issues, opts.distinctFrom ?? null);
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
  if (splitComment(built.explanation_html).some((s) => blocks[s.block] && PRELIM.test(s.html))) prelimIn.push("comment");
  if (prelimIn.length) {
    for (const where of prelimIn) issues.push({ severity: "erro", issue: { code: "TEXT_PRELIMINAR", params: { where } } });
    if (exam) applyRegistered(base, exam, docCls, matches, topicById);
    base.status = errorStatus(issues);
    return base;
  }

  const blocked = riskBlocks(q);
  base.blockedBlocks = blocked;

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
      else {
        // a secondary topic is part of the registration: never created without it
        issues.push({ severity: "conferencia", issue: { code: "SECONDARY_TOPIC_NOT_FOUND", params: { topic: name } } });
        for (const b of BLOCKS) addBlocked(blocked, b, "SECONDARY_TOPIC_NOT_FOUND");
      }
    }
    // a new question's figures (stem and comment) go to the protected storage with its draft, and reach the CDN
    // only when the draft is published (Etapa 4 model, 2026.2 test, Karina 2026-12-12)
    const imageCount = built.stemImages.length + built.commentImages.length;
    if (imageCount) issues.push({ severity: "info", issue: { code: "IMAGE_PROTECTED", params: { count: imageCount } } });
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
    const explanation = mergeComment(null, built.explanation_html, blocks).html;
    const after: QuestionContent = {
      question: built.question,
      answers: built.answers.map((a) => ({ ...a })),
      media_url: built.image ? importImagePlaceholder(built.image.sha256) : null,
      explanation_html: explanation,
      annulled: q.annulled,
    };
    base.targets.push({
      pageId: t.sourcePageId!,
      questionId: null,
      changed: ["enunciado", "alternativas", ...COMMENT_BLOCKS.filter((b) => blockHtml(splitComment(explanation), b) !== "")],
      keyChange: false,
      annulChange: false,
      answersRecorded: 0,
      before: null,
      after,
      skipped: !page || !page.eligible ? "PAGE_NOT_ELIGIBLE" : page.hasDraft ? "PAGE_HAS_DRAFT" : null,
    });
    // a new question is created whole: every block of the document, none of them blocked
    const complete = blocks.enunciado && blocks.alternativas && !blocked.some((b) => blocks[b.block]);
    base.importableBlocks = complete ? BLOCKS.filter((b) => blocks[b]) : [];
    const writable = base.targets.some((t2) => !t2.skipped);
    if (!writable) issues.push({ severity: "conferencia", issue: { code: base.targets[0].skipped === "PAGE_HAS_DRAFT" ? "PAGE_HAS_DRAFT" : "PAGE_NOT_ELIGIBLE" } });
    base.status = issues.some((i) => i.severity === "conferencia") ? "conferencia" : "novo";
    return base;
  }

  // ── EXISTING official question ──
  applyRegistered(base, exam, docCls, matches, topicById);
  // Secondary topics are compared, never changed by the import (an absent line is not a difference).
  if (docCls.secondary.length) {
    const reg2 = new Set(exam.secondary.map((id) => normName(topicById.get(id)?.name)));
    const doc2 = new Set(docCls.secondary.map(normName));
    if (reg2.size !== doc2.size || [...doc2].some((x) => !reg2.has(x))) {
      issues.push({ severity: "info", issue: { code: "SECONDARY_DIFFERS", params: { document: docCls.secondary.join("; "), registered: exam.secondary.map((id) => topicById.get(id)?.name ?? "").join("; ") } } });
    }
  }

  // An old document never undoes an annulment or an official rectification (Karina 2026-12-11, point 7).
  if (exam.annulled && !q.annulled) {
    addBlocked(blocked, "alternativas", "ANNULMENT_REVERT");
    issues.push({ severity: "conferencia", issue: { code: "ANNULMENT_REVERT" } });
  }
  const rectified = exam.copies.some((c) => ctx.officialKeyChanged?.has(c.questionId));
  if (rectified && exam.copies.some((c) => keyOf(c.content.answers) !== keyOf(built.answers))) {
    addBlocked(blocked, "alternativas", "KEY_REVERT_OFFICIAL");
    issues.push({ severity: "conferencia", issue: { code: "KEY_REVERT_OFFICIAL" } });
  }

  // Images (Karina 2026-12-13, item 4). A figure identical to a published one (same SHA-256) keeps the published
  // address; a new or different figure goes to the protected storage with the draft and takes the published one's
  // place only when the page is published. The earlier figure is never deleted: it stays on the CDN and in the page's
  // earlier version, which "Restaurar" brings back. A published figure the document lacks is kept: the block that
  // would drop it cannot be imported (absence is not deletion).
  const docStemFigures = built.stemImages.length;
  const docSections = splitComment(built.explanation_html);
  for (const copy of exam.copies) {
    const liveStemFigures = (copy.content.media_url ? 1 : 0) + imgSrcs(copy.content.question).length;
    if (liveStemFigures > 0 && docStemFigures === 0) addBlocked(blocked, "enunciado", "IMAGE_MISSING_IN_DOCUMENT");
    for (const sec of splitComment(copy.content.explanation_html)) {
      if (!/<img\b/i.test(sec.html)) continue;
      const doc = blockHtml(docSections, sec.block);
      if (doc !== "" && !/<img\b/i.test(doc)) addBlocked(blocked, sec.block, "IMAGE_MISSING_IN_DOCUMENT");
    }
  }
  if (blocked.some((b) => b.code === "IMAGE_MISSING_IN_DOCUMENT")) {
    issues.push({ severity: "conferencia", issue: { code: "IMAGE_MISSING_IN_DOCUMENT" } });
  }

  // What would be written: the selected blocks that are not blocked (a blocked one, while selected, stops the item).
  const sel = effectiveSelection(blocks, blocked);
  const kept = new Set<CommentBlock>();
  const newFigures = new Set<string>();
  for (const copy of exam.copies) {
    const page = ctx.pages.get(copy.pageId);
    const live = copy.content;
    const known = publishedFigures(live, ctx.imageHashes);
    const forCopy: BuiltQuestion = {
      ...built,
      question: resolveImportImages(built.question, known) ?? built.question,
      explanation_html: resolveImportImages(built.explanation_html, known) ?? built.explanation_html,
    };
    const media = built.image ? (known.get(built.image.sha256) ?? importImagePlaceholder(built.image.sha256)) : null;
    const after = keepEquivalent(live, mergeCopy(live, forCopy, { annulled: q.annulled, edition: q.edition, number: q.number }, sel, media));
    for (const k of mergeComment(live.explanation_html, forCopy.explanation_html, sel).kept) kept.add(k);
    for (const sha of importImagesIn(after)) newFigures.add(sha);
    const changed = changedBlocks(live, after);
    base.targets.push({
      pageId: copy.pageId,
      questionId: copy.questionId,
      changed,
      keyChange: sel.alternativas && keyOf(live.answers) !== keyOf(after.answers),
      annulChange: live.annulled !== after.annulled,
      answersRecorded: ctx.answersRecorded.get(copy.questionId) ?? 0,
      before: live,
      after,
      skipped: !page || !page.eligible ? "PAGE_NOT_ELIGIBLE" : page.hasDraft && changed.length > 0 ? "PAGE_HAS_DRAFT" : null,
    });
  }
  for (const k of COMMENT_BLOCKS) if (kept.has(k)) issues.push({ severity: "info", issue: { code: "BLOCK_ABSENT_KEPT", params: { block: k } } });
  if (newFigures.size) issues.push({ severity: "info", issue: { code: "IMAGE_REPLACED", params: { count: newFigures.size } } });
  base.importableBlocks = BLOCKS.filter((b) => sel[b]);

  const changedTargets = base.targets.filter((t) => t.changed.length > 0);
  // Every copy of the question changes together (point 7): one page with a draft holds the whole item.
  if (changedTargets.some((t) => t.skipped === "PAGE_HAS_DRAFT")) {
    issues.push({ severity: "conferencia", issue: { code: "PAGE_HAS_DRAFT" } });
    base.importableBlocks = [];
  }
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
export function isWritable(a: ItemAnalysis, option: ImportOption, blocks: BlockSelection = ALL_BLOCKS): boolean {
  if (a.status === "erro" || a.status === "sem_alteracoes") return false;
  if (a.issues.some((i) => i.severity === "erro")) return false;
  if (a.importableBlocks.length === 0) return false;
  // a blocked block still selected: she unticks it first (nothing is left out silently)
  if (a.blockedBlocks.some((b) => blocks[b.block])) return false;
  const isNew = a.targets.some((t) => t.questionId == null);
  if (option === "somente_novos" && !isNew) return false;
  if (option === "somente_existentes" && isNew) return false;
  return a.targets.some((t) => !t.skipped && t.changed.length > 0);
}

/** Selected by default: new and changed items; never "precisa de conferência" (she ticks those herself). */
export function selectedByDefault(a: ItemAnalysis, option: ImportOption): boolean {
  return (a.status === "novo" || a.status === "alterado") && isWritable(a, option, ALL_BLOCKS);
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
