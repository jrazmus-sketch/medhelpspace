// Importação I2 + I3 — the shapes the lesson-import Server Actions and the admin screen exchange. Types and constants
// only ("use server" files may export async functions only, so the actions import their types from here).

import type { ImportIssue } from "../questoes-oficiais";
import type { Block } from "./modelo";
import type { LessonResource } from "./recursos";

export type { ImportIssue };
export type ImportMode = "individual" | "lote";

/** fileError: the file is refused; fileWarning: said before anything is written; error: "erro de identificação" (the
 *  item is not written); warning: "precisa de conferência"; notice: information only. */
export type Severity = "fileError" | "fileWarning" | "error" | "warning" | "notice";

export const LESSON_ISSUE_SEVERITY = {
  // ── file
  TRACKED_CHANGES: "fileError",
  NO_LESSONS: "fileError",
  TEMPLATE_RESOURCE_MISMATCH: "fileError",
  ZIP_EMPTY: "fileError",
  ZIP_NO_DOCX: "fileError",
  DOC_UNREADABLE: "fileError",
  TEMPLATE_MISSING: "fileWarning",
  TEMPLATE_VERSION_DIFFERENT: "fileWarning",
  TEMPLATE_VERSION_PREVIOUS: "fileWarning",
  COMMENTS_IGNORED: "fileWarning",
  TABLE_LAYOUT_REVISIONS: "fileWarning",
  AUDIO_UNUSED: "fileWarning",
  AUDIO_TOO_LARGE: "fileWarning",
  // ── identification (her "erro de identificação")
  TITLE_MISSING: "error",
  NOT_IDENTIFIED: "error",
  TOPIC_NOT_FOUND: "error",
  PAGE_NOT_FOUND: "error",
  LESSON_DUPLICATE_IN_FILE: "error",
  SAME_LESSON_TWICE: "error",
  PAGE_NOT_ELIGIBLE: "error",
  // ── precisa de conferência
  AMBIGUOUS: "warning",
  CHOOSE_DESTINATION: "warning",
  CLASSIFICATION_PARTS: "warning",
  FORMAT_NOT_REPRODUCED: "warning",
  HIGHLIGHT_NOT_REPRODUCED: "warning",
  LINK_OR_FIELD_AS_TEXT: "warning",
  TABLE_MERGED_CELLS: "warning",
  UNSUPPORTED_OBJECT: "warning",
  HEADING_LEVEL: "warning",
  EMPTY_BODY: "warning",
  IMAGE_CHANGED: "warning",
  IMAGE_UNREADABLE: "warning",
  IMAGE_TOO_LARGE: "warning",
  IMAGE_TYPE: "warning",
  AUDIO_MISSING_FILE: "warning",
  AUDIO_NOT_MP3: "warning",
  PAGE_HAS_DRAFT: "warning",
  TITLE_AMBIGUOUS: "warning",
  NEW_LESSON_NEEDS_AUDIO: "warning",
  TITLE_NEEDED: "warning",
  LESSON_TITLE_MISMATCH: "warning",
  PUBLISHED_HTML_LOSSY: "warning",
  FICHA_UNKNOWN: "notice",
  // ── information
  IN_60D: "notice",
  TITLE_CHANGED: "notice",
  PAGE_UNPUBLISHED: "notice",
  SECTION_IGNORED: "notice",
  AUDIO_SAME: "notice",
  AUDIO_NEW: "notice",
  AUDIO_REPLACED: "notice",
  AUDIO_NOT_IN_FILE: "notice",
  AUDIO_UNCHECKED: "notice",
  TITLE_FROM_FILE_NAME: "notice",
  NEW_LESSON_APPENDED: "notice",
  NEW_LESSON_ALPHABETICAL: "notice",
  LESSONS_KEPT: "notice",
  LEGACY_LAYOUT: "notice",
  MEDVOICE_LINKS_NOT_CREATED: "notice",
  FIGURE_HINT_ADDED: "notice",
} as const satisfies Record<string, Severity>;
export type LessonIssueCode = keyof typeof LESSON_ISSUE_SEVERITY;

export function severityOf(code: string): Severity {
  return (LESSON_ISSUE_SEVERITY as Record<string, Severity>)[code] ?? "warning";
}

/** Issues that would lose information when written: the item cannot be written until the admin resolves them. */
export const LESSON_RISK_CODES: readonly string[] = ["HIGHLIGHT_NOT_REPRODUCED", "LINK_OR_FIELD_AS_TEXT", "TABLE_MERGED_CELLS", "UNSUPPORTED_OBJECT", "HEADING_LEVEL", "FORMAT_NOT_REPRODUCED"];

// ───────────────────────────── what the browser reads ─────────────────────────────

export type ParsedLesson = {
  /** 1-based order in the file. */
  seq: number;
  title: string;
  /** "Área · Especialidade · Tema" (or "Especialidade · Tema"), as written in the ficha. */
  classification: { line: string; area: string | null; specialty: string | null; topic: string | null } | null;
  /** "Página:" line, or the title of a legacy front-matter line. */
  pageName: string | null;
  slug: string | null;
  /** MedVoice: the audio file this lesson names ("Áudio:" line) or the one paired by name. */
  audioFile: string | null;
  /** The body. A figure's `src` is "docx:<sha256>" until the server resolves it. Never HTML. */
  blocks: Block[];
  issues: ImportIssue[];
  /** MedVoice zip: the .docx this lesson was read from. */
  sourceDoc: string | null;
};

export type FileAudio = { name: string; size: number; sha256: string };
export type FileImage = { sha256: string; contentType: string; name: string; size: number };

export type LessonFileInput = {
  resource: LessonResource;
  mode: ImportMode;
  fileName: string;
  fileSha256: string;
  fileSize: number;
  templateVersion: number | null;
  lessons: ParsedLesson[];
  fileIssues: ImportIssue[];
  /** Sections the file marks as references / internal notes: never imported, listed in the review. */
  ignored: { title: string; kind: "references" | "internal"; lesson: number | null }[];
  audios: FileAudio[];
  images: FileImage[];
};

/** The admin's choice for one item of the review. */
export type LessonChoice = {
  seq: number;
  include: boolean;
  /** The page the admin picked when the match was ambiguous (or none was found). */
  pageId: number | null;
  /** The lesson of that page (null = a NEW lesson, MedVoice only). */
  lessonId: number | null;
};

// ───────────────────────────── what the server answers ─────────────────────────────

export type ItemStatus = "novo" | "alterado" | "sem_alteracoes" | "conferencia" | "erro";

export type Candidate = {
  pageId: number;
  pageTitle: string;
  pageSlug: string;
  lessonId: number | null;
  lessonTitle: string | null;
  /** The specialty / area of the page, to tell homonyms apart. */
  where: string | null;
  /** Why it is a candidate (translated by the UI): topic | page | slug | title | audio | lesson | specialty. */
  reason: string;
};

export type FigureReview = { alt: string; state: "same" | "new" | "changed" | "unreadable"; sha256: string | null; publishedSrc: string | null; width?: number; height?: number };
export type AudioReview = {
  state: "none" | "same" | "new" | "replaced" | "missing_file" | "unchecked";
  fileName: string | null;
  size: number | null;
  sha256: string | null;
  publishedUrl: string | null;
};

export type PageRef = { id: number; title: string; slug: string; status: string; eligible: boolean; hasDraft: boolean; in60d: boolean; where: string | null };

export type ItemAnalysis = {
  seq: number;
  title: string;
  status: ItemStatus;
  issues: ImportIssue[];
  page: PageRef | null;
  /** null = a new lesson on the page (MedVoice) or no page. */
  lesson: { id: number; title: string } | null;
  /** How the destination was found: topic | page | slug | title | audio | choice | none. */
  matchedBy: string;
  candidates: Candidate[];
  titleChanged: boolean;
  bodyChanged: boolean;
  audioChanged: boolean;
  /** The lines of the body before (published) and after (the file), for the before/after comparison. */
  before: string[];
  after: string[];
  figures: FigureReview[];
  audio: AudioReview;
  /** True when this item can be written. */
  writable: boolean;
  /** Published lessons of the page that the file does not mention: kept as they are. */
  keptLessons: number;
};

export type TopicOption = { id: number; label: string };

export type AnalyzeResult =
  | { ok: true; items: ItemAnalysis[]; previousImports: PreviousImport[] }
  | { ok: false; error: "FAILED" | "FORBIDDEN" | "INVALID_INPUT" | "MODE_MISMATCH" | "TOO_MANY"; count?: number };

export type PreviousImport = { id: number; createdAt: string; fileName: string; status: string };

export type WritePageResult = {
  pageId: number;
  items: number;
  result: "ok" | "PAGE_HAS_DRAFT" | "BASE_CHANGED" | "NOT_ELIGIBLE" | "PAGE_CHANGED" | "LESSON_DROPPED" | "AUDIO_MISSING" | "IMAGE_MISSING" | "FAILED";
};

export type WriteResult =
  | { ok: true; importId: number; pages: WritePageResult[]; skippedItems: number[] }
  | { ok: false; error: "FAILED" | "FORBIDDEN" | "INVALID_INPUT" | "MODE_MISMATCH" | "NOTHING_SELECTED" | "TOO_MANY" };

/** A picture of the file (bytes base64, checked against the sha256 on the server), sent with the write. */
export type LessonImageInput = { sha256: string; contentType: string; name: string; data: string };
/** The protected audio the browser already uploaded for a lesson (seq), by the existing draft-audio route. */
export type UploadedAudio = { seq: number; ref: string; filename: string };

export type PublishLessonResult = {
  pageId: number;
  result: "ok" | "NO_DRAFT" | "DRAFT_EDITED" | "BASE_CHANGED" | "INVALID" | "SLUG_TAKEN" | "AUDIO_FAILED" | "FAILED";
  version?: number;
};
export type PublishLessonsResult = { ok: true; pages: PublishLessonResult[] } | { ok: false; error: "FAILED" | "FORBIDDEN" | "NOT_FOUND" };
export type CancelLessonsResult = { ok: true; discarded: number[]; kept: number[] } | { ok: false; error: "FAILED" | "FORBIDDEN" | "IMPORT_CLOSED" | "NOT_FOUND" };

/** One lesson of an import as logged when the draft was written (content_import_pages.items). */
export type ImportedLessonLog = {
  seq: number;
  title: string;
  lesson_id: number | null;
  change: "nova" | "atualizada";
  /** texto | titulo | audio */
  blocks: string[];
  audio_file: string | null;
  matched_by: string;
  in_60d: boolean;
};

/** What the detail screen of an import shows for each page: its draft and the lessons the import wrote. */
export type LessonImportPageRow = {
  pageId: number;
  title: string;
  slug: string;
  /** pages.status ("publish" | "draft" | ...) */
  pageStatus: string;
  status: "rascunho" | "publicada" | "cancelada";
  publishedVersion: number | null;
  /** imported: the import's draft, untouched; edited: changed in the editor after the import; gone: discarded. */
  draft: "none" | "imported" | "edited" | "gone";
  items: ImportedLessonLog[];
};
