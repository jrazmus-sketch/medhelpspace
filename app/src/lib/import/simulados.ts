// Importação I4 — Pegada INEP, Mini Simulados e Simulados 100Q (MedHelp 60D incluído), from a Word file (Karina
// 2026-12-13, items 5 and 6). Same pipeline as the official questions (I1): the file is read in the browser, this
// parser turns it into plain JSON, the server validates that JSON again and BUILDS every HTML itself
// (`buildSimQuestion`), compares it with the published copy and writes page drafts. Nothing here publishes.
//
// Template "MHS-SQ" (version 1): the same Word styles as the official-questions template (MHS-QO), plus the formats
// Karina's real documents already use (her DPOC Pegada INEP and Mini Simulados files, 2026-12-10), which the parser
// reads as they are:
//
//   Questão 11 — Simulado 16                       (Pegada INEP)   |  Pneumologia | Simulado 3 · Questão 5 (Mini)
//   SES-GO | Questão original 36 | 2024            (Pegada INEP only: banca | número original | ano; a note may
//                                                   follow after a line break)
//   Mini Simulados por Área | Gabarito preservado: A      (read as information, checked against the answer line)
//   <stem paragraphs / tables / figures>
//   (A) … (B) … (C) … (D) … [(E) …]
//   ALTERNATIVA CORRETA: (B) …     (or "Alternativa correta: (B) …" or "Gabarito: (B)")
//   Comentário                       → the explanation (paragraphs, bullet lists, tables)
//   Por que as outras estão erradas? → one line per alternative: "(A) text" → that alternative's feedback
//   Conceito-chave                   → the key concept ("CONCEITO-CHAVE  text" on one line is read too)
//   Referências / internal sections  → ignored and listed
//
// Rules that hold for the three resources (Karina's list): text word for word; formatting kept when the platform can
// show it, otherwise the item needs conferência naming the passage; nothing unrecognised is dropped silently; the
// identity of a question is its simulado + its number (+ its source line for Pegada INEP and Mini Simulados by área);
// the composition and the order of a simulado never change.

import type { DocxBlock, DocxDocument, DocxParagraph, DocxRun, DocxTable } from "./docx-reader";
import { SOFT_UNSUPPORTED_KINDS } from "./docx-reader";
import {
  ALLOWED_IMAGE_TYPES,
  IMPORT_IMAGE_SCHEME,
  LIST_MARK,
  MAX_STEM_IMAGES,
  OPTION_LETTERS,
  OPTION_PARSE,
  OPTION_TEXT,
  commentPara,
  esc,
  formatsOf,
  hasFlags,
  importImagePlaceholder,
  internalSectionKind,
  mergeSegs,
  norm,
  paraHtml,
  richLines,
  segsHtml,
  snip,
  tableText,
  trimRuns,
  type Fmt,
  type ImportIssue,
  type Seg,
  type StemBlock,
} from "./questoes-oficiais";

export type { ImportIssue, Seg, StemBlock } from "./questoes-oficiais";

export const SIM_TEMPLATE_ID = "MHS-SQ";
export const SIM_TEMPLATE_VERSION = 1;
export const SIM_SUPPORTED_TEMPLATE_VERSIONS: readonly number[] = [1];

export type SimResource = "pegada_inep" | "mini_simulados" | "simulados_100q";
export const SIM_RESOURCES: readonly SimResource[] = ["pegada_inep", "mini_simulados", "simulados_100q"];
export const isSimResource = (v: unknown): v is SimResource => typeof v === "string" && (SIM_RESOURCES as readonly string[]).includes(v);

/** How the resource is named in the template line and in the headings of the Word file. */
export const SIM_RESOURCE_LABEL: Record<SimResource, string> = {
  pegada_inep: "Pegada INEP",
  mini_simulados: "Mini Simulados",
  simulados_100q: "Simulados 100Q",
};

/** The blocks of a simulado question the import updates separately. */
export const SIM_BLOCKS = ["enunciado", "alternativas", "analise", "comentario", "resumo"] as const;
export type SimBlock = (typeof SIM_BLOCKS)[number];
export type SimBlockSelection = Record<SimBlock, boolean>;
export const ALL_SIM_BLOCKS: SimBlockSelection = { enunciado: true, alternativas: true, analise: true, comentario: true, resumo: true };

// ───────────────────────────── parsed shapes ─────────────────────────────

/** "BANCA | Questão original N | YYYY" and the note after a line break (Pegada INEP's source line). */
export type SimSource = { bank: string; original: number; year: number; note: string | null };

type RunT = CommentRun;
export type CommentRun = { t: string; b?: boolean; i?: boolean; u?: boolean; sup?: boolean; sub?: boolean; br?: boolean };

export type SimCommentBlock =
  | { k: "p"; runs: RunT[] }
  | { k: "li"; runs: RunT[] }
  | { k: "table"; rows: string[][]; rich?: Seg[][][] };

export type ParsedSim = {
  seq: number;
  blockIndex: number;
  heading: string;
  resource: SimResource;
  simulado: number | null;
  /** Mini Simulados by área: the specialty named in the heading. */
  specialty: string | null;
  number: number | null;
  source: SimSource | null;
  stem: StemBlock[];
  options: { letter: string; text: string; rich?: Seg[] }[];
  answerLine: string | null;
  letter: string | null;
  /** "Gabarito preservado: A" of the document's own line, when it has one. */
  declaredKey: string | null;
  /** null = the document has no such section (the published one is kept). */
  comentario: SimCommentBlock[] | null;
  analise: { letter: string; text: string }[] | null;
  resumo: RunT[][] | null;
  ignored: { what: string; text: string }[];
  errors: ImportIssue[];
  warnings: ImportIssue[];
  notices: ImportIssue[];
};

export type SimParsedFile = {
  templateVersion: number | null;
  /** The resource the template line names, when it names one. */
  templateResource: SimResource | null;
  questions: ParsedSim[];
  fileErrors: ImportIssue[];
  fileWarnings: ImportIssue[];
  ignoredBlocks: { index: number; text: string; reason: string }[];
};

export type BuiltSim = {
  /** Header + source line + stem. */
  question: string;
  /** Every alternative in `<div><strong>(L) …</strong></div>`; feedback is "" here (see `feedbacks`). */
  answers: { text: string; correct: boolean; feedback: string }[];
  /** The feedback the document gives, by letter (plain text, verbatim). null = the document has no such section. */
  feedbacks: Record<string, string> | null;
  /** The comment blocks the document has, as the platform writes them. null = absent. */
  comentarioHtml: string | null;
  resumoHtml: string | null;
  /** The figure of the stem when it is exactly one and the resource shows it above the statement (Mini Simulados and
   *  Simulados 100Q: `media_url`); null for Pegada INEP (figures inline) or several / no figures. */
  image: { sha256: string; name: string; contentType: string } | null;
  stemImages: { sha256: string; name: string; contentType: string }[];
};

// ───────────────────────────── issue catalogue ─────────────────────────────

export const SIM_ISSUE_SEVERITY = {
  // file
  TRACKED_CHANGES: "fileError",
  NO_QUESTIONS: "fileError",
  TEMPLATE_MISMATCH: "fileError",
  RESOURCE_MISMATCH: "fileError",
  TEMPLATE_VERSION_DIFFERENT: "fileWarning",
  COMMENTS_IGNORED: "fileWarning",
  TABLE_LAYOUT_REVISIONS: "fileWarning",
  // identification (erro de identificação): simulado, number, specialty, source line, duplicate
  NUMBER_MISSING: "error",
  NUMBER_OUT_OF_RANGE: "error",
  SIMULADO_MISSING: "error",
  SPECIALTY_MISSING: "error",
  HEADING_EXTRA: "error",
  HEADING_RESOURCE_DIFFERS: "error",
  SOURCE_MISSING: "error",
  SOURCE_MALFORMED: "error",
  SOURCE_DUPLICATE: "error",
  KEY_LINE_MISMATCH: "error",
  DUPLICATE_IN_FILE: "error",
  // structure
  STEM_EMPTY: "error",
  STEM_IMAGES_TOO_MANY: "error",
  STEM_AFTER_OPTIONS: "error",
  OPTIONS_TOO_FEW: "error",
  OPTIONS_TOO_MANY: "error",
  OPTION_ORDER: "error",
  OPTION_NO_LETTER: "error",
  OPTION_EMPTY: "error",
  ANSWER_MISSING: "error",
  ANSWER_DUPLICATE: "error",
  ANSWER_LETTER_MISSING: "error",
  ANSWER_LETTER_NOT_IN_OPTIONS: "error",
  OUT_OF_PLACE: "error",
  TEXT_BEFORE_SECTION: "error",
  SECTION_DUPLICATE: "error",
  ANALISE_NO_LETTER: "error",
  ANALISE_LETTER_NOT_IN_OPTIONS: "error",
  ANALISE_DUPLICATE_LETTER: "error",
  TABLE_NOT_ALLOWED: "error",
  TABLE_NESTED: "error",
  IMAGE_NOT_ALLOWED: "error",
  IMAGE_FORMAT_UNSUPPORTED: "error",
  UNSUPPORTED_OBJECT: "error",
  INPUT_INVALID: "error",
  INPUT_TOO_LARGE: "error",
  // needs conferência (the RISK ones name the block they would damage)
  AUTO_LIST: "warning",
  FORMAT_NOT_REPRODUCED: "warning",
  LINK_OR_FIELD_AS_TEXT: "warning",
  TABLE_MERGED_CELLS: "warning",
  TABLE_EMPTY: "warning",
  IMAGE_WITH_TEXT: "warning",
  NO_COMMENT: "warning",
  SECTION_EMPTY: "warning",
  ANSWER_TEXT_DIFFERS: "warning",
  ALTERNATIVE_NO_FEEDBACK: "warning",
  // information
  BOLD_STYLE_NOT_REPRODUCED: "notice",
  KEY_LINE_READ: "notice",
  EQUATION_AS_TEXT: "notice",
  STEM_IMAGES_IN_PLACE: "notice",
  FEEDBACK_ON_CORRECT: "notice",
  ANNULLED_IGNORED: "notice",
} as const;

export type SimIssueCode = keyof typeof SIM_ISSUE_SEVERITY;
export const SIM_ISSUE_CODES: readonly SimIssueCode[] = Object.keys(SIM_ISSUE_SEVERITY) as SimIssueCode[];

/** Warnings that mean information would be lost or changed if the block were imported: that block waits for the fix. */
export const SIM_RISK_CODES: readonly string[] = ["FORMAT_NOT_REPRODUCED", "LINK_OR_FIELD_AS_TEXT", "TABLE_MERGED_CELLS", "AUTO_LIST", "SECTION_EMPTY", "IMAGE_WITH_TEXT"];

/** Values of the token params the UI translates. */
export const SIM_ISSUE_PARAM_TOKENS = {
  format: ["bold", "italic", "underline", "superscript", "subscript"],
  where: ["stem", "options", "comment", "table", "analise", "resumo"],
  block: [...SIM_BLOCKS],
} as const;

function issue(code: SimIssueCode, params?: Record<string, string | number>): ImportIssue {
  return params ? { code, params } : { code };
}

// ───────────────────────────── limits ─────────────────────────────

const MAX_STEM_BLOCKS = 300;
const MAX_LINES = 400;
const MAX_TEXT = 30_000;
const MAX_TABLE_ROWS = 300;
const MAX_TABLE_COLS = 40;
const MAX_OPTIONS = 5;
const MAX_COMMENT_BLOCKS = 600;
const MAX_RESUMO_ITEMS = 60;
const MAX_RUNS = 2_000;
const MAX_TOTAL_CHARS = 400_000;
export const MAX_SIM_QUESTIONS = 150;

// ───────────────────────────── recognition ─────────────────────────────

const HEADING_NUMBER = /^Quest[ãa]o\s*(?:n[ºo°.]*\s*)?(\d{1,3})$/i;
const HEADING_SIMULADO = /^Simulado\s*(?:100\s*Q\s*)?(\d{1,3})$/i;
const HEADING_RESOURCE = /^(?:pegada inep|mini simulados?(?: por area)?|simulados? 100q|simulados? 100 questoes)$/;
const TEMPLATE_LINE = /Modelo\s+(MHS-[A-Z0-9-]+)\s*[·|,\-–—]\s*vers[ãa]o\s+(\d+)/i;
const KEY_LINE = /^\s*(?:Pegada INEP|Mini Simulados?[^|]*|Simulados?\s*100\s*Q[^|]*)\|\s*Gabarito preservado\s*:\s*\(?([A-E])\)?\s*$/i;
const SOURCE_RE = /^\s*([^|\n]+?)\s*\|\s*Quest[ãa]o original\s+(\d{1,3})\s*\|\s*(\d{4})\s*(?:\n([\s\S]+?))?\s*$/i;
const ANSWER_RE = /^\s*(?:✔\s*)?(?:Gabarito|Alternativa\s+correta|Resposta\s+correta|Resposta\s*:)\s*[:\-–—]?\s*([\s\S]*)$/i;
const ANALISE_LINE = /^\(?([A-Za-z])\)\s*([\s\S]*)$/;
const INLINE_RESUMO = /^\s*(?:Conceito|Resumo)[\s-]*chave\b[\s:–—-]*(\S[\s\S]*)$/i;

type ParsedHeading = { simulado: number | null; specialty: string | null; number: number | null; resourceLabel: string | null; extra: string[] };

/** "Pneumologia | Simulado 3 · Questão 5", "Questão 11 — Simulado 16", "Simulado 100Q 2 · Questão 14": null when it is not one. */
export function parseSimHeading(text: string): ParsedHeading | null {
  const t = text.trim();
  if (!t || t.length > 160 || t.includes("\n")) return null;
  const tokens = t.split(/\s*[|·—–]\s*|\s+-\s+/).map((s) => s.trim()).filter(Boolean);
  const out: ParsedHeading = { simulado: null, specialty: null, number: null, resourceLabel: null, extra: [] };
  for (const tok of tokens) {
    const n = HEADING_NUMBER.exec(tok);
    const s = HEADING_SIMULADO.exec(tok);
    if (n && out.number === null) out.number = Number(n[1]);
    else if (s && out.simulado === null) out.simulado = Number(s[1]);
    else if (HEADING_RESOURCE.test(norm(tok))) out.resourceLabel = norm(tok);
    else out.extra.push(tok);
  }
  if (out.number === null) return null;
  return out;
}

const STYLE_HEADING = new Set(["heading 1", "heading1", "title", "titulo", "titulo 1", "question heading", "doc title"]);
const isHeadingStyle = (p: DocxParagraph) => STYLE_HEADING.has(norm(p.style)) || STYLE_HEADING.has(norm(p.styleId ?? ""));

const SECTION_TITLES: Record<string, "comentario" | "analise" | "resumo"> = {
  comentario: "comentario",
  "por que as outras estao erradas": "analise",
  "por que as outras alternativas estao erradas": "analise",
  "analise das alternativas incorretas": "analise",
  "analise das alternativas": "analise",
  "alternativas incorretas": "analise",
  "conceito chave": "resumo",
  "resumo chave": "resumo",
};

type SecKind = "comentario" | "analise" | "resumo";

function stripMarks(text: string): string {
  return text
    .replace(/^\s*(?:🟪|■|▪|◼)\s*/u, "")
    .replace(/^\s*Quest[ãa]o\s+\d+\s*[|·–—-]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The title paragraph of a section ("Comentário", "Por que as outras estão erradas?", "Conceito-chave"), or null. */
export function simSectionTitle(text: string): SecKind | null {
  const cleaned = stripMarks(text).replace(/[:?]$/, "");
  if (!cleaned) return null;
  return SECTION_TITLES[norm(cleaned)] ?? null;
}

/** Text of a run list from a character offset, formats kept (p.text positions: `w:br` is "\n"). */
function sliceRuns(runs: DocxRun[], from: number): DocxRun[] {
  const out: DocxRun[] = [];
  let pos = 0;
  for (const r of runs) {
    const start = pos;
    pos += r.text.length;
    if (pos <= from) continue;
    out.push(start >= from ? r : { ...r, text: r.text.slice(from - start) });
  }
  return out;
}

const plain = (runs: DocxRun[]): string => runs.map((r) => r.text).join("");

/** The runs without the bold that covers the whole paragraph (it is the paragraph's style, not an emphasis). */
function dropWholeBold(runs: DocxRun[], from = 0): { runs: DocxRun[]; dropped: boolean } {
  const f = formatsOf(runs, from);
  if (f.chars === 0 || f.boldChars !== f.chars) return { runs, dropped: false };
  return { runs: runs.map((r) => (r.br || !r.bold ? r : { ...r, bold: false })), dropped: true };
}

// ───────────────────────────── the parser ─────────────────────────────

type Phase = "head" | "stem" | "options" | "comment";

type Cur = {
  q: ParsedSim;
  phase: Phase;
  section: SecKind | null;
  seen: Set<string>;
  optionOrderReported: boolean;
  internal: "referencias" | "interno" | null;
  /** The sections already read (the title of one read twice is a duplicate). */
  sections: Set<SecKind>;
  /** What the answer line says after the letter (checked against the alternative's own text). */
  answerText: string;
};

function once(cur: Cur, list: ImportIssue[], key: string, i: ImportIssue) {
  if (cur.seen.has(key)) return;
  cur.seen.add(key);
  list.push(i);
}

function blockOf(cur: Cur, where: "stem" | "options" | "comment" | "table" | "analise" | "resumo"): SimBlock {
  if (where === "stem" || where === "table") return "enunciado";
  if (where === "options") return "alternativas";
  if (where === "analise") return "analise";
  if (where === "resumo") return "resumo";
  return cur.section === "analise" ? "analise" : cur.section === "resumo" ? "resumo" : "comentario";
}

function reportUnsupported(cur: Cur, p: DocxParagraph, where: "stem" | "options" | "comment" | "table" | "analise" | "resumo") {
  const block = blockOf(cur, where);
  for (const what of p.unsupported) {
    if (what === "equation_text") {
      once(cur, cur.q.notices, `eq|${where}`, issue("EQUATION_AS_TEXT", { where, block, text: snip(p.text, 60) }));
      continue;
    }
    if (SOFT_UNSUPPORTED_KINDS.includes(what)) {
      if (what === "merged_cells") continue;
      once(cur, cur.q.warnings, `soft|${where}|${what}`, issue("LINK_OR_FIELD_AS_TEXT", { what, where, block }));
    } else once(cur, cur.q.errors, `uns|${where}|${what}`, issue("UNSUPPORTED_OBJECT", { what, where }));
  }
}

function reportAutoList(cur: Cur, p: DocxParagraph, where: "stem" | "options" | "comment" | "analise" | "resumo") {
  if (p.numbered && !LIST_MARK.test(p.text)) cur.q.warnings.push(issue("AUTO_LIST", { where, text: snip(p.text, 60), block: blockOf(cur, where) }));
}

/** A passage the platform cannot show as typed (feedback is plain text): named so the Word file can be corrected. */
function formatPassage(runs: DocxRun[], from: number, pick: (r: DocxRun) => boolean): string {
  const parts: string[] = [];
  let pos = 0;
  for (const r of runs) {
    const start = pos;
    pos += r.text.length;
    if (pos <= from || r.br) continue;
    const t = (start >= from ? r.text : r.text.slice(from - start)).trim();
    if (t && pick(r)) parts.push(t);
  }
  return snip(parts.join(" … "), 80);
}

export function parseSimulados(doc: DocxDocument, resource: SimResource): SimParsedFile {
  const file: SimParsedFile = { templateVersion: null, templateResource: null, questions: [], fileErrors: [], fileWarnings: [], ignoredBlocks: [] };
  if (doc.trackedChanges > 0) {
    file.fileErrors.push(issue("TRACKED_CHANGES", { count: doc.trackedChanges }));
    return file;
  }
  if (doc.comments > 0) file.fileWarnings.push(issue("COMMENTS_IGNORED", { count: doc.comments }));
  if ((doc.tableLayoutRevisions ?? 0) > 0) file.fileWarnings.push(issue("TABLE_LAYOUT_REVISIONS", { count: doc.tableLayoutRevisions }));

  let cur: Cur | null = null;
  let seenQuestion = false;
  let templateFound = false;
  const ignore = (b: DocxBlock, reason: string) => {
    const text = b.kind === "table" ? tableText(b) : b.text.trim();
    if (text) file.ignoredBlocks.push({ index: b.index, text, reason });
  };
  const finish = () => {
    if (cur) finalize(cur);
    cur = null;
  };

  for (const b of doc.blocks) {
    if (b.kind === "table") {
      if (!cur) {
        ignore(b, seenQuestion ? "appendix" : "front_matter");
        continue;
      }
      handleTable(cur, b, doc);
      continue;
    }
    const p = b;
    if (p.text.trim() === "" && p.images.length === 0 && p.unsupported.length === 0) continue;
    const text = p.text.trim();

    const heading = p.images.length === 0 ? parseSimHeading(text) : null;
    if (heading) {
      finish();
      seenQuestion = true;
      cur = startQuestion(file, p, text, heading, resource);
      continue;
    }
    // a heading style that is not a question (document title, "Referências" chapter…) ends the question
    if (isHeadingStyle(p) && p.images.length === 0 && !simSectionTitle(text) && !TEMPLATE_LINE.test(p.text)) {
      finish();
      ignore(p, seenQuestion ? "appendix" : "front_matter");
      continue;
    }

    if (!cur) {
      if (!seenQuestion && !templateFound) {
        const m = TEMPLATE_LINE.exec(p.text);
        if (m) {
          templateFound = true;
          if (m[1].toUpperCase() !== SIM_TEMPLATE_ID) file.fileErrors.push(issue("TEMPLATE_MISMATCH", { found: m[1] }));
          else {
            file.templateVersion = Number(m[2]);
            if (!SIM_SUPPORTED_TEMPLATE_VERSIONS.includes(file.templateVersion)) {
              file.fileWarnings.push(issue("TEMPLATE_VERSION_DIFFERENT", { found: file.templateVersion, expected: SIM_TEMPLATE_VERSION }));
            }
            const named = (Object.keys(SIM_RESOURCE_LABEL) as SimResource[]).find((r) => norm(p.text).includes(norm(SIM_RESOURCE_LABEL[r])));
            if (named) {
              file.templateResource = named;
              if (named !== resource) file.fileErrors.push(issue("RESOURCE_MISMATCH", { found: SIM_RESOURCE_LABEL[named], expected: SIM_RESOURCE_LABEL[resource] }));
            }
          }
          continue;
        }
      }
      ignore(p, seenQuestion ? "appendix" : "front_matter");
      continue;
    }
    handleParagraph(cur, p, text);
  }
  finish();

  // duplicates: the same simulado (and specialty) + number twice in the file
  const byKey = new Map<string, ParsedSim[]>();
  for (const q of file.questions) {
    if (q.simulado === null || q.number === null) continue;
    const k = `${norm(q.specialty ?? "")}|${q.simulado}|${q.number}`;
    byKey.set(k, [...(byKey.get(k) ?? []), q]);
  }
  for (const list of byKey.values()) {
    if (list.length > 1) for (const q of list) q.errors.push(issue("DUPLICATE_IN_FILE", { simulado: q.simulado as number, number: q.number as number }));
  }
  if (file.questions.length === 0) file.fileErrors.push(issue("NO_QUESTIONS"));
  return file;
}

function startQuestion(file: SimParsedFile, p: DocxParagraph, text: string, h: ParsedHeading, resource: SimResource): Cur {
  const q: ParsedSim = {
    seq: file.questions.length + 1,
    blockIndex: p.index,
    heading: snip(text, 160),
    resource,
    simulado: h.simulado,
    specialty: null,
    number: h.number,
    source: null,
    stem: [],
    options: [],
    answerLine: null,
    letter: null,
    declaredKey: null,
    comentario: null,
    analise: null,
    resumo: null,
    ignored: [],
    errors: [],
    warnings: [],
    notices: [],
  };
  file.questions.push(q);
  if (h.number !== null && (h.number < 1 || h.number > 150)) q.errors.push(issue("NUMBER_OUT_OF_RANGE", { number: h.number }));
  if (h.simulado === null) q.errors.push(issue("SIMULADO_MISSING"));
  else if (h.simulado < 1 || h.simulado > 99) q.errors.push(issue("SIMULADO_MISSING"));
  if (h.resourceLabel && !headingLabelMatches(h.resourceLabel, resource)) q.errors.push(issue("HEADING_RESOURCE_DIFFERS", { expected: SIM_RESOURCE_LABEL[resource] }));
  if (resource === "mini_simulados") {
    if (h.extra.length === 1) q.specialty = h.extra[0];
    else if (h.extra.length === 0) q.errors.push(issue("SPECIALTY_MISSING"));
    else q.errors.push(issue("HEADING_EXTRA", { text: snip(h.extra.join(" | "), 80) }));
  } else if (h.extra.length) q.errors.push(issue("HEADING_EXTRA", { text: snip(h.extra.join(" | "), 80) }));
  return { q, phase: "head", section: null, seen: new Set(), optionOrderReported: false, internal: null, sections: new Set(), answerText: "" };
}

function headingLabelMatches(label: string, resource: SimResource): boolean {
  if (resource === "pegada_inep") return label === "pegada inep";
  if (resource === "mini_simulados") return label.startsWith("mini simulado");
  return label.startsWith("simulado") && label.includes("100");
}

function handleParagraph(cur: Cur, p: DocxParagraph, text: string) {
  const q = cur.q;
  const flat = text.replace(/\n/g, " ");

  // ── lines before the stem ──
  if (cur.phase === "head" || cur.phase === "stem" || cur.phase === "options") {
    const km = KEY_LINE.exec(flat);
    if (km && cur.phase === "head") {
      q.declaredKey = km[1].toUpperCase();
      q.notices.push(issue("KEY_LINE_READ", { letter: q.declaredKey }));
      return;
    }
    if (/Quest[ãa]o original/i.test(text) && cur.phase === "head" && /\|/.test(text)) {
      const sm = SOURCE_RE.exec(p.text.trim());
      if (!sm) {
        q.errors.push(issue("SOURCE_MALFORMED", { text: snip(flat, 80) }));
        return;
      }
      if (q.source) {
        q.errors.push(issue("SOURCE_DUPLICATE"));
        return;
      }
      q.source = {
        bank: sm[1].trim(),
        original: Number(sm[2]),
        year: Number(sm[3]),
        note: sm[4] ? sm[4].split("\n").map((l) => l.trim()).filter(Boolean).join("\n") || null : null,
      };
      return;
    }
  }

  // ── references / internal sections: ignored, listed, never blocking (only after the answer line) ──
  if (cur.phase === "comment") {
    const resumes = !!simSectionTitle(text) && p.images.length === 0 && !text.includes("\n");
    const ik = internalSectionKind(text);
    if (cur.internal && !resumes) {
      if (ik && !ik.inline) cur.internal = ik.kind;
      q.ignored.push({ what: cur.internal, text: flat });
      return;
    }
    if (ik && p.images.length === 0 && !resumes) {
      cur.internal = ik.kind;
      cur.section = null;
      q.ignored.push({ what: ik.kind, text: flat });
      return;
    }
    if (resumes) cur.internal = null;
  }

  // ── the answer line ──
  const am = cur.phase === "options" ? ANSWER_RE.exec(text) : null;
  if (am && !OPTION_TEXT.test(text)) {
    if (q.answerLine !== null) {
      q.errors.push(issue("ANSWER_DUPLICATE"));
      return;
    }
    q.answerLine = flat;
    const rest = am[1].trim();
    const lm = /^\(?([A-Ea-e])\)?(?=[\s.:)–—-]|$)\s*([\s\S]*)$/.exec(rest);
    q.letter = lm ? lm[1].toUpperCase() : null;
    cur.answerText = lm ? lm[2].trim() : "";
    cur.phase = "comment";
    reportUnsupported(cur, p, "comment");
    return;
  }

  // ── options ──
  const optionByText = cur.phase === "options" || (cur.phase === "stem" && q.stem.some((s) => s.k === "p" || s.k === "table"));
  if (cur.phase !== "comment" && optionByText && OPTION_TEXT.test(text)) {
    cur.phase = "options";
    const m = OPTION_PARSE.exec(text);
    if (!m) {
      q.errors.push(issue("OPTION_NO_LETTER", { text: snip(text, 60) }));
      return;
    }
    const letter = m[1].toUpperCase();
    const body = m[2].trim();
    if (q.options.length >= MAX_OPTIONS) {
      once(cur, q.errors, "options-many", issue("OPTIONS_TOO_MANY", { max: MAX_OPTIONS }));
      return;
    }
    const expected = OPTION_LETTERS[q.options.length];
    if (letter !== expected && !cur.optionOrderReported) {
      cur.optionOrderReported = true;
      q.errors.push(issue("OPTION_ORDER", { expected, found: letter }));
    }
    if (!body) q.errors.push(issue("OPTION_EMPTY", { letter }));
    // options are shown entirely in bold: a bold over the whole text is the same thing; a bold on PART of it cannot be
    // shown, so that passage is named and the Alternativas block waits for the Word file to be corrected
    const labelLen = p.text.length - p.text.replace(/^\s*\(?[A-Za-z]\)\s*/, "").length;
    const lines = richLines(p.runs, body, labelLen);
    let rich: Seg[] | undefined = lines && lines.length === 1 ? lines[0] : undefined;
    if (rich) {
      const f = formatsOf(p.runs, labelLen);
      if (f.boldChars > 0 && f.boldChars < f.chars) {
        const passage = rich.filter((s) => s.b && s.t.trim()).map((s) => s.t.trim()).join(" … ");
        q.warnings.push(issue("FORMAT_NOT_REPRODUCED", { format: "bold", where: "options", block: "alternativas", text: `(${letter}) ${snip(passage, 80)}` }));
      }
      rich = mergeSegs(rich.map((s) => {
        const { b: _b, ...rest } = s;
        return rest;
      }));
      if (!rich.some((s) => hasFlags(s) && s.t.trim() !== "")) rich = undefined;
    }
    q.options.push(rich ? { letter, text: body, rich } : { letter, text: body });
    reportUnsupported(cur, p, "options");
    if (p.images.length) once(cur, q.errors, "img|options", issue("IMAGE_NOT_ALLOWED", { where: "options" }));
    return;
  }

  // ── a section title (also when the answer line is missing) ──
  const secTitle = p.images.length === 0 && !text.includes("\n") ? simSectionTitle(text) : null;
  if (secTitle && (cur.phase === "comment" || (cur.phase === "options" && q.answerLine !== null) || cur.phase === "options")) {
    cur.phase = "comment";
    if (cur.sections.has(secTitle)) q.errors.push(issue("SECTION_DUPLICATE", { title: snip(text, 60) }));
    cur.sections.add(secTitle);
    cur.section = secTitle;
    if (secTitle === "comentario") q.comentario = q.comentario ?? [];
    if (secTitle === "analise") q.analise = q.analise ?? [];
    if (secTitle === "resumo") q.resumo = q.resumo ?? [];
    return;
  }
  // "CONCEITO-CHAVE  text" on one line
  if (cur.phase === "comment" || (cur.phase === "options" && q.answerLine !== null)) {
    const im = INLINE_RESUMO.exec(p.text);
    if (im && p.images.length === 0) {
      cur.phase = "comment";
      if (cur.sections.has("resumo")) q.errors.push(issue("SECTION_DUPLICATE", { title: snip(text, 60) }));
      cur.sections.add("resumo");
      cur.section = "resumo";
      q.resumo = q.resumo ?? [];
      const from = p.text.length - im[1].length;
      addResumoItem(cur, p, sliceRuns(p.runs, from));
      return;
    }
  }

  // ── the comment ──
  if (cur.phase === "comment") {
    reportUnsupported(cur, p, "comment");
    if (p.images.length) {
      once(cur, q.errors, "img|comment", issue("IMAGE_NOT_ALLOWED", { where: "comment" }));
      if (!text) return;
    }
    if (!cur.section) {
      if (text) q.errors.push(issue("TEXT_BEFORE_SECTION", { text: snip(text, 80) }));
      return;
    }
    if (cur.section === "comentario") addCommentParagraph(cur, p);
    else if (cur.section === "analise") addAnaliseLine(cur, p, text);
    else addResumoItem(cur, p, p.runs);
    return;
  }

  if (cur.phase === "options") {
    if (!text && !p.images.length) reportUnsupported(cur, p, "options");
    else q.errors.push(issue("STEM_AFTER_OPTIONS", { text: snip(text || "[image]", 60) }));
    return;
  }

  // ── the stem ──
  cur.phase = "stem";
  reportUnsupported(cur, p, "stem");
  reportAutoList(cur, p, "stem");
  if (p.images.length) {
    for (const img of p.images) {
      if (!ALLOWED_IMAGE_TYPES.includes(img.contentType)) q.errors.push(issue("IMAGE_FORMAT_UNSUPPORTED", { name: img.name, contentType: img.contentType }));
      q.stem.push({ k: "image", name: img.name, sha256: img.sha256, contentType: img.contentType, size: img.size });
    }
    if (text) q.warnings.push(issue("IMAGE_WITH_TEXT", { block: "enunciado" }));
  }
  if (text) {
    const { runs, dropped } = dropWholeBold(p.runs);
    if (dropped) once(cur, q.notices, "bold|stem", issue("BOLD_STYLE_NOT_REPRODUCED", { where: "stem" }));
    const rich = richLines(runs, text);
    q.stem.push(rich ? { k: "p", lines: text.split("\n"), rich } : { k: "p", lines: text.split("\n") });
  }
}

function addCommentParagraph(cur: Cur, p: DocxParagraph) {
  const q = cur.q;
  const list = q.comentario ?? (q.comentario = []);
  const bullet = (p.numbered && p.listFormat === "bullet" && !LIST_MARK.test(p.text)) || /^\s*[•●]\s*\S/.test(p.text);
  if (!bullet) reportAutoList(cur, p, "comment");
  const { runs, dropped } = dropWholeBold(p.runs);
  if (dropped) once(cur, q.notices, "bold|comment", issue("BOLD_STYLE_NOT_REPRODUCED", { where: "comment" }));
  const para = commentPara(runs);
  if (para.runs.length === 0) return;
  if (bullet) {
    // the mark typed in the text ("• ") is the list mark, not text
    const first = para.runs[0];
    if (!first.br) {
      const t = first.t.replace(/^\s*[•●]\s*/, "");
      if (t) para.runs[0] = { ...first, t };
      else para.runs.shift();
    }
    list.push({ k: "li", runs: trimRuns(para.runs) });
  } else list.push({ k: "p", runs: para.runs });
}

function addResumoItem(cur: Cur, p: DocxParagraph, runsIn: DocxRun[]) {
  const q = cur.q;
  const list = q.resumo ?? (q.resumo = []);
  reportAutoList(cur, p, "resumo");
  const { runs, dropped } = dropWholeBold(runsIn);
  if (dropped) once(cur, q.notices, "bold|resumo", issue("BOLD_STYLE_NOT_REPRODUCED", { where: "resumo" }));
  const para = commentPara(runs);
  if (para.runs.length === 0) return;
  const first = para.runs[0];
  if (!first.br) {
    const t = first.t.replace(/^\s*(?:[•●🟣]\s*)/u, "");
    if (t) para.runs[0] = { ...first, t };
    else para.runs.shift();
  }
  const trimmed = trimRuns(para.runs);
  if (trimmed.length) list.push(trimmed);
}

/** Length of the bold text at the very start of a paragraph (spaces between bold runs included). */
function boldPrefix(runs: DocxRun[]): number {
  let pos = 0;
  let end = 0;
  for (const r of runs) {
    if (r.br) break;
    if (r.bold || r.text.trim() === "") {
      pos += r.text.length;
      if (r.bold) end = pos;
    } else break;
  }
  return end;
}

/** One line of "Por que as outras estão erradas?": "(A)  text" → alternative A's feedback, verbatim and plain. */
function addAnaliseLine(cur: Cur, p: DocxParagraph, text: string) {
  const q = cur.q;
  const list = q.analise ?? (q.analise = []);
  reportAutoList(cur, p, "analise");
  const m = ANALISE_LINE.exec(text);
  if (!m || !/^[A-Ea-e]$/.test(m[1])) {
    q.errors.push(issue("ANALISE_NO_LETTER", { text: snip(text, 60) }));
    return;
  }
  const letter = m[1].toUpperCase();
  const body = m[2].replace(/\n/g, " ").trim();
  if (!body) {
    q.warnings.push(issue("SECTION_EMPTY", { title: `(${letter})`, block: "analise" }));
    return;
  }
  if (list.some((x) => x.letter === letter)) {
    q.errors.push(issue("ANALISE_DUPLICATE_LETTER", { letter }));
    return;
  }
  // The feedback is plain text on the platform. The label may be bold (that is how the document marks it); a format
  // inside the text itself cannot be shown, so that passage is named and the Análise block waits for the fix.
  const labelLen = p.text.length - p.text.replace(/^\s*\(?[A-Za-z]\)\s*/, "").length;
  const checks: [Fmt, (r: DocxRun) => boolean][] = [
    ["bold", (r) => !!r.bold],
    ["italic", (r) => !!r.italic],
    ["underline", (r) => !!r.underline],
    ["superscript", (r) => !!r.sup],
    ["subscript", (r) => !!r.sub],
  ];
  // The label may be bold with the word "Errada." (Mini Simulados: "(B) Errada. text"): that is the line's marker, not an
  // emphasis. The bold of the whole text is the line's style, as in the stem.
  const lead = boldPrefix(p.runs);
  const textFrom = lead > labelLen && norm(p.text.slice(labelLen, lead)) === "errada" ? lead : labelLen;
  const f = formatsOf(p.runs, textFrom);
  for (const [name, pick] of checks) {
    if (!f.fmts.has(name)) continue;
    if (name === "bold" && f.boldChars === f.chars) continue;
    q.warnings.push(issue("FORMAT_NOT_REPRODUCED", { format: name, where: "analise", block: "analise", text: `(${letter}) ${formatPassage(p.runs, textFrom, pick)}` }));
  }
  list.push({ letter, text: body });
}

function handleTable(cur: Cur, t: DocxTable, doc: DocxDocument) {
  const q = cur.q;
  if (cur.internal) {
    const s = tableText(t);
    if (s) q.ignored.push({ what: cur.internal, text: s });
    return;
  }
  const inComment = cur.phase === "comment";
  if (inComment && cur.section !== "comentario") {
    once(cur, q.errors, `table|${cur.section ?? "none"}`, cur.section ? issue("TABLE_NOT_ALLOWED", { where: cur.section }) : issue("TEXT_BEFORE_SECTION", { text: "[table]" }));
    return;
  }
  if (cur.phase === "options") {
    q.errors.push(issue("STEM_AFTER_OPTIONS", { text: "[table]" }));
    return;
  }
  if (!inComment) cur.phase = "stem";
  const rows: string[][] = [];
  const richRows: Seg[][][] = [];
  let anyRich = false;
  for (const r of t.rows) {
    const cells: string[] = [];
    const richCells: Seg[][] = [];
    const header = rows.length === 0;
    for (const c of r.cells) {
      if (c.tables.length) once(cur, q.errors, "table-nested", issue("TABLE_NESTED"));
      const parts: string[] = [];
      const richParts: Seg[][] = [];
      for (const p of c.paragraphs) {
        if (p.images.length) once(cur, q.errors, "img|table", issue("IMAGE_NOT_ALLOWED", { where: "table" }));
        reportUnsupported(cur, p, inComment ? "comment" : "table");
        const s = p.text.trim();
        if (!s) continue;
        parts.push(s);
        const lines = richLines(p.runs, s);
        const segs: Seg[] = lines ? lines.flatMap((l, i) => (i > 0 ? [{ t: "\n" }, ...l] : l)) : [{ t: s }];
        richParts.push(header ? segs.map(({ b: _b, ...rest }) => rest) : segs);
      }
      cells.push(parts.join("\n"));
      const cellSegs = mergeSegs(richParts.flatMap((segs, i) => (i > 0 ? [{ t: "\n" }, ...segs] : segs)));
      if (cellSegs.some((s) => hasFlags(s) && s.t.trim() !== "")) anyRich = true;
      richCells.push(cellSegs);
    }
    if (cells.some((c) => c !== "")) {
      rows.push(cells);
      richRows.push(richCells);
    }
  }
  if (doc.unsupported.some((u) => u.index === t.index && u.what === "merged_cells")) {
    once(cur, q.warnings, "merged", issue("TABLE_MERGED_CELLS", { block: inComment ? "comentario" : "enunciado" }));
  }
  if (rows.length === 0) {
    q.warnings.push(issue("TABLE_EMPTY"));
    return;
  }
  if (inComment) (q.comentario ?? (q.comentario = [])).push(anyRich ? { k: "table", rows, rich: richRows } : { k: "table", rows });
  else q.stem.push(anyRich ? { k: "table", rows, rich: richRows } : { k: "table", rows });
}

function finalize(cur: Cur) {
  const q = cur.q;
  if (!q.stem.some((s) => s.k === "p" || s.k === "table")) q.errors.push(issue("STEM_EMPTY"));
  const images = q.stem.filter((s) => s.k === "image").length;
  if (images > MAX_STEM_IMAGES) q.errors.push(issue("STEM_IMAGES_TOO_MANY", { count: images, max: MAX_STEM_IMAGES }));
  else if (images > 1) q.notices.push(issue("STEM_IMAGES_IN_PLACE", { count: images }));
  if (q.options.length < 2) q.errors.push(issue("OPTIONS_TOO_FEW", { count: q.options.length }));
  if (q.answerLine === null) q.errors.push(issue("ANSWER_MISSING"));
  else if (q.letter === null) q.errors.push(issue("ANSWER_LETTER_MISSING"));
  else if (q.options.length > 0 && !q.options.some((o) => o.letter === q.letter)) q.errors.push(issue("ANSWER_LETTER_NOT_IN_OPTIONS", { letter: q.letter }));
  if (q.letter && q.declaredKey && q.letter !== q.declaredKey) q.errors.push(issue("KEY_LINE_MISMATCH", { line: q.declaredKey, answer: q.letter }));
  // the text after the letter in the answer line must be the alternative's own text
  if (q.letter && cur.answerText) {
    const opt = q.options.find((o) => o.letter === q.letter);
    const a = norm(cur.answerText);
    const b = opt ? norm(opt.text) : "";
    if (opt && a && !a.startsWith(b.slice(0, 40)) && !b.startsWith(a.slice(0, 40))) q.warnings.push(issue("ANSWER_TEXT_DIFFERS", { letter: q.letter }));
  }
  if (q.resource === "pegada_inep" && !q.source && !q.errors.some((e) => e.code === "SOURCE_MALFORMED")) q.errors.push(issue("SOURCE_MISSING"));
  if (q.comentario === null && q.analise === null && q.resumo === null) q.warnings.push(issue("NO_COMMENT"));
  if (q.comentario && q.comentario.length === 0) q.warnings.push(issue("SECTION_EMPTY", { title: "Comentário", block: "comentario" }));
  if (q.resumo && q.resumo.length === 0) q.warnings.push(issue("SECTION_EMPTY", { title: "Conceito-chave", block: "resumo" }));
  if (q.analise) {
    if (q.analise.length === 0) q.warnings.push(issue("SECTION_EMPTY", { title: "Por que as outras estão erradas?", block: "analise" }));
    for (const a of q.analise) {
      if (q.options.length > 0 && !q.options.some((o) => o.letter === a.letter)) q.errors.push(issue("ANALISE_LETTER_NOT_IN_OPTIONS", { letter: a.letter }));
      if (a.letter === q.letter) q.notices.push(issue("FEEDBACK_ON_CORRECT", { letter: a.letter }));
    }
    const missing = q.options.filter((o) => o.letter !== q.letter && !q.analise!.some((a) => a.letter === o.letter)).map((o) => o.letter);
    if (missing.length && q.analise.length > 0) q.warnings.push(issue("ALTERNATIVE_NO_FEEDBACK", { letters: missing.join(", ") }));
  }
}

// ───────────────────────────── building the HTML ─────────────────────────────

export function simHeader(number: number): string {
  const n = Number.isFinite(number) ? Math.trunc(number) : 0;
  return `<h3><strong>Questão ${n}</strong></h3>`;
}

export function sourceHtml(s: SimSource): string {
  const note = s.note ? "<br>" + s.note.split("\n").map(esc).join("<br>") : "";
  return `<p class="quiz-source">${esc(s.bank)} | Questão original ${Math.trunc(s.original)} | ${Math.trunc(s.year)}${note}</p>`;
}

function figureHtml(sha: string): string {
  const ph = importImagePlaceholder(sha);
  return `<figure class="quiz-figure"><a href="${ph}" target="_blank" rel="noopener"><img src="${ph}" alt="Figura da questão" loading="lazy"></a></figure>`;
}

function stemParts(stem: StemBlock[], resource: SimResource): string[] {
  const parts: string[] = [];
  const figures = stem.filter((s) => s.k === "image").length;
  // Pegada INEP shows each figure where the statement has it; Mini Simulados and Simulados 100Q show a single figure
  // above the statement (media_url); several figures go in place.
  const inline = resource === "pegada_inep" || figures > 1;
  for (const s of stem) {
    if (s.k === "image") {
      if (!inline) continue;
      parts.push(resource === "pegada_inep" ? figureHtml(s.sha256) : `<p><img src="${importImagePlaceholder(s.sha256)}" alt="" /></p>`);
    } else if (s.k === "p") parts.push("<p>" + (s.rich ? s.rich.map((l) => segsHtml(l)) : s.lines.map(esc)).join("<br />") + "</p>");
    else parts.push(tableHtml(s.rows, s.rich));
  }
  return parts;
}

function tableHtml(rows: string[][], rich?: Seg[][][]): string {
  const body = rows
    .map((cells, i) => "<tr>" + cells.map((c, j) => {
      const cellRich = rich?.[i]?.[j];
      const html = cellRich ? segsHtml(cellRich, "<br>") : c.split("\n").map(esc).join("<br>");
      return i === 0 ? `<th>${html}</th>` : `<td>${html}</td>`;
    }).join("") + "</tr>")
    .join("");
  return `<div class="quiz-table-wrap"><table class="quiz-table">${body}</table></div>`;
}

function commentHtml(blocks: SimCommentBlock[]): string {
  const out: string[] = ["<h4>Comentário</h4>"];
  let items: string[] = [];
  const flush = () => {
    if (items.length) out.push("<ul>" + items.map((x) => `<li>${x}</li>`).join("") + "</ul>");
    items = [];
  };
  for (const b of blocks) {
    if (b.k === "li") {
      const runs = trimRuns(b.runs);
      if (runs.length) items.push(paraHtml(runs));
      continue;
    }
    flush();
    if (b.k === "table") out.push(tableHtml(b.rows, b.rich));
    else {
      const runs = trimRuns(b.runs);
      if (runs.length) out.push(`<p>${paraHtml(runs)}</p>`);
    }
  }
  flush();
  return out.join("\n");
}

function resumoHtml(items: RunT[][]): string {
  return `<h4>Conceito-chave</h4>\n<ul class="resumo">` + items.map((r) => `<li>${paraHtml(trimRuns(r))}</li>`).join("") + "</ul>";
}

// ── defensive validation of what comes from the browser ──

type Bag = { errors: ImportIssue[]; chars: number };
const isRec = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

function str(bag: Bag, v: unknown, field: string, max = MAX_TEXT): string | null {
  if (typeof v !== "string" || v.length > max) {
    bag.errors.push(issue(typeof v === "string" ? "INPUT_TOO_LARGE" : "INPUT_INVALID", { field }));
    return null;
  }
  bag.chars += v.length;
  if (bag.chars > MAX_TOTAL_CHARS) {
    bag.errors.push(issue("INPUT_TOO_LARGE", { field }));
    bag.chars = Number.MIN_SAFE_INTEGER;
    return null;
  }
  return v;
}

function segsIn(bag: Bag, raw: unknown, field: string, expected: string, dropBold = false): Seg[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_RUNS) {
    bag.errors.push(issue("INPUT_INVALID", { field }));
    return null;
  }
  const out: Seg[] = [];
  for (const r of raw) {
    if (!isRec(r) || typeof r.t !== "string" || r.t.length > MAX_TEXT) {
      bag.errors.push(issue("INPUT_INVALID", { field }));
      return null;
    }
    const s: Seg = { t: r.t };
    if (r.b === true && !dropBold) s.b = true;
    if (r.i === true) s.i = true;
    if (r.u === true) s.u = true;
    if (r.sup === true) s.sup = true;
    else if (r.sub === true) s.sub = true;
    out.push(s);
  }
  if (out.map((s) => s.t).join("") !== expected) {
    bag.errors.push(issue("INPUT_INVALID", { field }));
    return null;
  }
  return mergeSegs(out);
}

function runsIn(bag: Bag, raw: unknown, field: string): RunT[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_RUNS) {
    bag.errors.push(issue("INPUT_INVALID", { field }));
    return null;
  }
  const runs: RunT[] = [];
  for (const rr of raw) {
    if (!isRec(rr)) {
      bag.errors.push(issue("INPUT_INVALID", { field }));
      return null;
    }
    const t = str(bag, rr.t, field);
    if (t === null) return null;
    if (rr.br === true) runs.push({ t, br: true });
    else {
      const run: RunT = { t };
      if (rr.b === true) run.b = true;
      if (rr.i === true) run.i = true;
      if (rr.u === true) run.u = true;
      if (rr.sup === true) run.sup = true;
      else if (rr.sub === true) run.sub = true;
      runs.push(run);
    }
  }
  return runs;
}

function tableIn(bag: Bag, raw: Record<string, unknown>, field: string): { rows: string[][]; rich?: Seg[][][] } | null {
  if (!Array.isArray(raw.rows) || raw.rows.length < 1 || raw.rows.length > MAX_TABLE_ROWS) {
    bag.errors.push(issue("INPUT_INVALID", { field }));
    return null;
  }
  const rows: string[][] = [];
  for (const r of raw.rows) {
    if (!Array.isArray(r) || r.length < 1 || r.length > MAX_TABLE_COLS) {
      bag.errors.push(issue("INPUT_INVALID", { field }));
      return null;
    }
    const cells: string[] = [];
    for (const c of r) {
      const s = str(bag, c, field, 5_000);
      if (s === null) return null;
      cells.push(s);
    }
    rows.push(cells);
  }
  if (raw.rich === undefined) return { rows };
  if (!Array.isArray(raw.rich) || raw.rich.length !== rows.length) {
    bag.errors.push(issue("INPUT_INVALID", { field }));
    return null;
  }
  const rich: Seg[][][] = [];
  for (const [i, rr] of raw.rich.entries()) {
    if (!Array.isArray(rr) || rr.length !== rows[i].length) {
      bag.errors.push(issue("INPUT_INVALID", { field }));
      return null;
    }
    const cellsRich: Seg[][] = [];
    for (const [j, cr] of rr.entries()) {
      const segs = segsIn(bag, cr, field, rows[i][j], i === 0);
      if (!segs) return null;
      cellsRich.push(segs);
    }
    rich.push(cellsRich);
  }
  return { rows, rich };
}

export function validateSim(input: unknown): { errors: ImportIssue[]; value: ParsedSim | null } {
  const bag: Bag = { errors: [], chars: 0 };
  const bad = (field: string) => bag.errors.push(issue("INPUT_INVALID", { field }));
  if (!isRec(input)) return { errors: [issue("INPUT_INVALID", { field: "question" })], value: null };

  const resource = input.resource;
  if (!isSimResource(resource)) bad("resource");
  const number = input.number;
  if (number === null || number === undefined) bag.errors.push(issue("NUMBER_MISSING"));
  else if (typeof number !== "number" || !Number.isInteger(number) || number < 1 || number > 150) bag.errors.push(issue("NUMBER_OUT_OF_RANGE", { number: typeof number === "number" ? number : 0 }));
  const simulado = input.simulado;
  if (simulado === null || simulado === undefined) bag.errors.push(issue("SIMULADO_MISSING"));
  else if (typeof simulado !== "number" || !Number.isInteger(simulado) || simulado < 1 || simulado > 99) bag.errors.push(issue("SIMULADO_MISSING"));
  const specialty = input.specialty === null || input.specialty === undefined ? null : str(bag, input.specialty, "specialty", 120);
  if (resource === "mini_simulados" && !specialty) bag.errors.push(issue("SPECIALTY_MISSING"));

  // source line
  let source: SimSource | null = null;
  if (input.source !== null && input.source !== undefined) {
    const s = input.source;
    if (!isRec(s)) bad("source");
    else {
      const bank = str(bag, s.bank, "source.bank", 120);
      const original = s.original;
      const year = s.year;
      const note = s.note === null || s.note === undefined ? null : str(bag, s.note, "source.note", 500);
      if (typeof original !== "number" || !Number.isInteger(original) || original < 1 || original > 999) bad("source.original");
      else if (typeof year !== "number" || !Number.isInteger(year) || year < 1990 || year > 2100) bad("source.year");
      else if (bank !== null && bank.trim()) source = { bank: bank.trim(), original, year, note: note && note.trim() ? note : null };
      else bad("source.bank");
    }
  }
  if (resource === "pegada_inep" && !source && !bag.errors.some((e) => e.code === "INPUT_INVALID")) bag.errors.push(issue("SOURCE_MISSING"));

  // stem
  const stem: StemBlock[] = [];
  if (!Array.isArray(input.stem)) bad("stem");
  else if (input.stem.length > MAX_STEM_BLOCKS) bag.errors.push(issue("INPUT_TOO_LARGE", { field: "stem" }));
  else {
    for (const raw of input.stem) {
      if (!isRec(raw)) {
        bad("stem");
        continue;
      }
      if (raw.k === "p") {
        if (!Array.isArray(raw.lines) || raw.lines.length < 1 || raw.lines.length > MAX_LINES) {
          bad("stem.lines");
          continue;
        }
        const lines: string[] = [];
        for (const l of raw.lines) {
          const s = str(bag, l, "stem.lines");
          if (s !== null) lines.push(s);
        }
        if (raw.rich !== undefined) {
          if (!Array.isArray(raw.rich) || raw.rich.length !== lines.length) {
            bad("stem.rich");
            continue;
          }
          const rich: Seg[][] = [];
          for (const [i, l] of raw.rich.entries()) {
            const segs = segsIn(bag, l, "stem.rich", lines[i]);
            if (segs) rich.push(segs);
          }
          if (rich.length === lines.length) stem.push({ k: "p", lines, rich });
          continue;
        }
        stem.push({ k: "p", lines });
      } else if (raw.k === "table") {
        const t = tableIn(bag, raw, "stem.table");
        if (t) stem.push({ k: "table", ...t });
      } else if (raw.k === "image") {
        const name = str(bag, raw.name, "image.name", 255);
        const sha = typeof raw.sha256 === "string" && /^[0-9a-f]{64}$/.test(raw.sha256) ? raw.sha256 : null;
        const ct = typeof raw.contentType === "string" && ALLOWED_IMAGE_TYPES.includes(raw.contentType) ? raw.contentType : null;
        const size = typeof raw.size === "number" && Number.isFinite(raw.size) && raw.size >= 0 ? raw.size : null;
        if (!sha) bad("image.sha256");
        if (typeof raw.contentType === "string" && !ct) bag.errors.push(issue("IMAGE_FORMAT_UNSUPPORTED", { name: name ?? "?", contentType: raw.contentType.slice(0, 40) }));
        else if (!ct) bad("image.contentType");
        if (size === null) bad("image.size");
        if (name !== null && sha && ct && size !== null) stem.push({ k: "image", name, sha256: sha, contentType: ct, size });
      } else bad("stem.k");
    }
  }
  if (stem.filter((s) => s.k === "image").length > MAX_STEM_IMAGES) bag.errors.push(issue("STEM_IMAGES_TOO_MANY", { count: stem.filter((s) => s.k === "image").length, max: MAX_STEM_IMAGES }));
  if (!stem.some((s) => s.k === "p" || s.k === "table")) bag.errors.push(issue("STEM_EMPTY"));

  // options
  const options: { letter: string; text: string; rich?: Seg[] }[] = [];
  if (!Array.isArray(input.options)) bad("options");
  else if (input.options.length < 2) bag.errors.push(issue("OPTIONS_TOO_FEW", { count: input.options.length }));
  else if (input.options.length > MAX_OPTIONS) bag.errors.push(issue("OPTIONS_TOO_MANY", { max: MAX_OPTIONS }));
  else {
    input.options.forEach((raw: unknown, i: number) => {
      if (!isRec(raw)) return bad("options");
      const expected = OPTION_LETTERS[i];
      if (raw.letter !== expected) {
        bag.errors.push(issue("OPTION_ORDER", { expected, found: typeof raw.letter === "string" ? raw.letter.slice(0, 5) : "?" }));
        return;
      }
      const text = str(bag, raw.text, "options.text");
      if (text === null) return;
      if (text.trim() === "") {
        bag.errors.push(issue("OPTION_EMPTY", { letter: expected }));
        return;
      }
      if (raw.rich !== undefined) {
        const rich = segsIn(bag, raw.rich, "options.rich", text, true);
        if (rich) options.push({ letter: expected, text, rich });
        return;
      }
      options.push({ letter: expected, text });
    });
  }

  // answer
  const letter = input.letter;
  if (typeof letter !== "string" || letter === "") bag.errors.push(issue("ANSWER_LETTER_MISSING"));
  else if (letter.length !== 1 || !OPTION_LETTERS.includes(letter) || (options.length > 0 && !options.some((o) => o.letter === letter))) bag.errors.push(issue("ANSWER_LETTER_NOT_IN_OPTIONS", { letter: letter.slice(0, 5) }));

  // comment blocks
  let comentario: SimCommentBlock[] | null = null;
  if (input.comentario !== null && input.comentario !== undefined) {
    if (!Array.isArray(input.comentario) || input.comentario.length > MAX_COMMENT_BLOCKS) bag.errors.push(issue(Array.isArray(input.comentario) ? "INPUT_TOO_LARGE" : "INPUT_INVALID", { field: "comentario" }));
    else {
      comentario = [];
      for (const raw of input.comentario) {
        if (!isRec(raw)) {
          bad("comentario");
          continue;
        }
        if (raw.k === "p" || raw.k === "li") {
          const runs = runsIn(bag, raw.runs, "comentario.runs");
          if (runs) comentario.push({ k: raw.k, runs });
        } else if (raw.k === "table") {
          const t = tableIn(bag, raw, "comentario.table");
          if (t) comentario.push({ k: "table", ...t });
        } else bad("comentario.k");
      }
    }
  }
  let analise: { letter: string; text: string }[] | null = null;
  if (input.analise !== null && input.analise !== undefined) {
    if (!Array.isArray(input.analise) || input.analise.length > MAX_OPTIONS) bag.errors.push(issue(Array.isArray(input.analise) ? "INPUT_TOO_LARGE" : "INPUT_INVALID", { field: "analise" }));
    else {
      analise = [];
      for (const raw of input.analise) {
        if (!isRec(raw) || typeof raw.letter !== "string" || !/^[A-E]$/.test(raw.letter)) {
          bad("analise");
          continue;
        }
        const text = str(bag, raw.text, "analise.text");
        if (text === null) continue;
        if (!text.trim()) {
          bad("analise.text");
          continue;
        }
        if (options.length > 0 && !options.some((o) => o.letter === raw.letter)) bag.errors.push(issue("ANALISE_LETTER_NOT_IN_OPTIONS", { letter: raw.letter }));
        else if (analise.some((a) => a.letter === raw.letter)) bag.errors.push(issue("ANALISE_DUPLICATE_LETTER", { letter: raw.letter }));
        else analise.push({ letter: raw.letter, text: text.trim() });
      }
    }
  }
  let resumo: RunT[][] | null = null;
  if (input.resumo !== null && input.resumo !== undefined) {
    if (!Array.isArray(input.resumo) || input.resumo.length > MAX_RESUMO_ITEMS) bag.errors.push(issue(Array.isArray(input.resumo) ? "INPUT_TOO_LARGE" : "INPUT_INVALID", { field: "resumo" }));
    else {
      resumo = [];
      for (const raw of input.resumo) {
        const runs = runsIn(bag, raw, "resumo");
        if (runs) resumo.push(runs);
      }
    }
  }

  // issues the parser already attached (identification / structure errors)
  if (Array.isArray(input.errors)) {
    for (const e of input.errors) {
      if (isRec(e) && typeof e.code === "string" && (SIM_ISSUE_CODES as readonly string[]).includes(e.code)) {
        const params: Record<string, string | number> = {};
        if (isRec(e.params)) for (const [k, v] of Object.entries(e.params)) if (typeof v === "string" || typeof v === "number") params[k] = typeof v === "string" ? snip(v, 120) : v;
        bag.errors.push(Object.keys(params).length ? { code: e.code, params } : { code: e.code });
      } else bad("errors");
    }
  } else if (input.errors !== undefined) bad("errors");

  if (bag.errors.length) return { errors: dedupe(bag.errors), value: null };
  return {
    errors: [],
    value: {
      seq: 0,
      blockIndex: 0,
      heading: "",
      resource: resource as SimResource,
      simulado: simulado as number,
      specialty,
      number: number as number,
      source,
      stem,
      options,
      answerLine: null,
      letter: letter as string,
      declaredKey: null,
      comentario,
      analise,
      resumo,
      ignored: [],
      errors: [],
      warnings: [],
      notices: [],
    },
  };
}

function dedupe(list: ImportIssue[]): ImportIssue[] {
  const seen = new Set<string>();
  return list.filter((i) => {
    const k = JSON.stringify(i);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Builds the HTML of one parsed question. Runs on the server too, on JSON from the browser, so it re-validates
 * everything it uses; `ok: false` carries the reasons.
 */
export function buildSimQuestion(q: ParsedSim): { ok: true; built: BuiltSim } | { ok: false; errors: ImportIssue[] } {
  const v = validateSim(q);
  if (!v.value) return { ok: false, errors: v.errors };
  const x = v.value;
  const parts = [simHeader(x.number as number), ...(x.source ? [sourceHtml(x.source)] : []), ...stemParts(x.stem, x.resource)];
  const figures = x.stem.filter((s): s is Extract<StemBlock, { k: "image" }> => s.k === "image");
  const single = x.resource !== "pegada_inep" && figures.length === 1 ? figures[0] : undefined;
  const feedbacks = x.analise ? Object.fromEntries(x.analise.map((a) => [a.letter, a.text])) : null;
  return {
    ok: true,
    built: {
      question: parts.join("\n"),
      answers: x.options.map((o) => ({ text: `<div><strong>(${o.letter}) ${o.rich ? segsHtml(o.rich) : esc(o.text)}</strong></div>`, correct: o.letter === x.letter, feedback: "" })),
      feedbacks,
      comentarioHtml: x.comentario && x.comentario.length ? commentHtml(x.comentario) : null,
      resumoHtml: x.resumo && x.resumo.length ? resumoHtml(x.resumo) : null,
      image: single ? { sha256: single.sha256, name: single.name, contentType: single.contentType } : null,
      stemImages: figures.map((f) => ({ sha256: f.sha256, name: f.name, contentType: f.contentType })),
    },
  };
}

export { IMPORT_IMAGE_SCHEME };
