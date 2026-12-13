// Content preview — Etapa 6: version history and restore (Karina's approved plan, test environment only).
// Pure types and helpers shared by the history page, the preview frame and the restore action. No server imports.
//
// "Version N" is the page as it was PUBLISHED BY publication N (content_versions.after_snapshot): that is what the
// history lists, what the preview of version N renders and what "Restaurar esta versão" brings back. The one state
// that is not the "after" of a version is the page as it was before the FIRST recorded publication (the original
// text): it is "version 0" (the before_snapshot of the lowest version), and a restore of it records restored_from = 0.

import { snapshotChanges, type ContentSnapshot, type DraftPageMeta, type DraftPayload } from "./shared";

/** The page before the first recorded publication ("Original"). */
export const ORIGINAL_VERSION = 0;

/** The query parameter of the preview route and of the admin preview frame: ?versao=N (0 = original). */
export const VERSION_PARAM = "versao";

/** `?versao=` as a version number, or null when it is absent or not a whole number ≥ 0. */
export function parseVersionParam(raw: string | string[] | null | undefined): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value == null || !/^\d{1,6}$/.test(value)) return null;
  return Number(value);
}

export function versionPreviewQuery(version: number): string {
  return `${VERSION_PARAM}=${version}`;
}

/** What a history row shows as its kind (content_versions.source + restored_from). */
export type VersionKind =
  | { kind: "original" }
  | { kind: "editor" }
  | { kind: "restore"; from: number }
  | { kind: "gabarito_copia" };

export function versionKindOf(source: string, restoredFrom: number | null): VersionKind {
  if (source === "restore") return { kind: "restore", from: restoredFrom ?? 0 };
  if (source === "gabarito_copia") return { kind: "gabarito_copia" };
  return { kind: "editor" };
}

/** One entry of the history (dates are already in Brasília time: formatted on the server). */
export type HistoryEntry = {
  /** 0 = the original (before the first recorded publication); otherwise the version number. */
  version: number;
  kind: VersionKind;
  /** "dd/mm/aaaa hh:mm" in Brasília time. For the original: when the first recorded publication replaced it. */
  when: string;
  author: string;
  /** The newest version when it is exactly what is published now. */
  current: boolean;
};

// ── restore ────────────────────────────────────────────────────────────────────────────────────────────────────

export type RestoreError =
  | "NOT_ALLOWED"
  | "NOT_ELIGIBLE"
  | "DRAFT_EXISTS"
  | "NO_VERSION"
  | "SAME_AS_PUBLISHED"
  | "VERSION_NOT_RESTORABLE"
  | "NOTHING_RESTORABLE"
  | "FAILED";

/** The admin text (pageEdit.history.*) for each refusal: used by the confirmation and by the preview frame. */
export const RESTORE_ERROR_TEXT: Record<RestoreError, string> = {
  NOT_ALLOWED: "errorNotAllowed",
  NOT_ELIGIBLE: "errorNotEligible",
  DRAFT_EXISTS: "errorDraftExists",
  NO_VERSION: "errorNoVersion",
  SAME_AS_PUBLISHED: "errorSame",
  VERSION_NOT_RESTORABLE: "errorNotRestorable",
  NOTHING_RESTORABLE: "errorNothingRestorable",
  FAILED: "errorFailed",
};

const KNOWN_ERRORS: RestoreError[] = ["NOT_ELIGIBLE", "DRAFT_EXISTS", "NO_VERSION", "SAME_AS_PUBLISHED", "VERSION_NOT_RESTORABLE", "NOTHING_RESTORABLE"];

/** The database's refusal code as a RestoreError (anything unknown is a plain failure). */
export function restoreErrorFrom(code: string | undefined): RestoreError {
  return KNOWN_ERRORS.find((k) => k === code) ?? "FAILED";
}

export type RestoredQuestion = { position: number; id: number | null; question: string; where: "archived" | "moved" | "removed" };

/** What the database adjusted (or would adjust) when it turned a version into a draft. */
export type RestoreReport = {
  /** Lessons of the version that had moved to the retirados page: back with the same id. */
  lessonsReturning: { id: number; title: string }[];
  /** Lessons of the version whose row no longer exists: restored as a new lesson with the old text. */
  lessonsRecreated: { title: string }[];
  /** Questions of the version that are no longer on this page: never brought back. */
  questionsSkipped: RestoredQuestion[];
  /** The version's address (slug) is already used by another page: it must be changed before publishing. */
  slugTaken: boolean;
};

export type RestoreResult =
  | { ok: true; revision: number; report: RestoreReport }
  | { ok: false; error: RestoreError; report?: Pick<RestoreReport, "questionsSkipped"> };

/** The jsonb answer of content_version_restore_to_draft, in the shape the UI uses. */
export function restoreReportFrom(raw: {
  lessons_returning?: { id: number | string; title: string }[];
  lessons_recreated?: { title: string }[];
  questions_skipped?: { position: number | string; id: number | string | null; question: string; where: string }[];
  slug_taken?: boolean;
}): RestoreReport {
  return {
    lessonsReturning: (raw.lessons_returning ?? []).map((l) => ({ id: Number(l.id), title: l.title ?? "" })),
    lessonsRecreated: (raw.lessons_recreated ?? []).map((l) => ({ title: l.title ?? "" })),
    questionsSkipped: (raw.questions_skipped ?? []).map((q) => ({
      position: Number(q.position),
      id: q.id == null ? null : Number(q.id),
      question: q.question ?? "",
      where: q.where === "archived" || q.where === "moved" ? q.where : "removed",
    })),
    slugTaken: !!raw.slug_taken,
  };
}

/** What restoring a version would do right now (the database's dry run): ready to confirm, or why it cannot. */
export type RestorePlan =
  | { ok: true; report: RestoreReport; summary: RestoreSummary }
  | { ok: false; error: RestoreError };

/** What restoring a version would change on the published page, in counts the confirmation can state. */
export type RestoreSummary = {
  pageFields: (keyof DraftPageMeta)[];
  lessonsEdited: number;
  lessonsAdded: number;
  lessonsRemoved: number;
  questionsEdited: number;
  questionsAdded: number;
  questionsRemoved: number;
  /** Questions whose correct alternative would change: confirmed (reason, kind) when the page is published. */
  keyChanges: number;
  annulmentChanges: number;
  reordered: boolean;
};

const WRITTEN_LETTER = /^((<[^>]*>|&nbsp;|\s)*)\(([A-J])\)/;

function correctOf(q: { answers: { text: string; correct: boolean }[] }): { letters: string; texts: string } {
  const picked = q.answers.map((a, i) => ({ a, letter: String.fromCharCode(65 + i) })).filter((x) => x.a.correct);
  return {
    letters: picked.map((x) => x.letter).join(""),
    // the alternative's text without the letter written at its start: moving an alternative rewrites that letter
    texts: picked
      .map((x) => (x.a.text ?? "").replace(WRITTEN_LETTER, "$1").trim())
      .sort()
      .join("\u0001"),
  };
}

/**
 * What a restore would do to the published page (`live`) when it publishes `target` (the draft's payload). The
 * answer-key count is an indication for the confirmation (another alternative is the correct one); the publication
 * dialog's own check (content_draft_key_changes) stays the authority.
 */
export function summarizeRestore(live: ContentSnapshot, target: DraftPayload): RestoreSummary {
  const changes = snapshotChanges(live, target);
  const lessonEdits = new Set<number>();
  const questionEdits = new Set<number>();
  const pageFields: (keyof DraftPageMeta)[] = [];
  let lessonsAdded = 0;
  let lessonsRemoved = 0;
  let questionsAdded = 0;
  let questionsRemoved = 0;
  let reordered = false;
  let annulmentChanges = 0;
  for (const c of changes) {
    if (c.kind === "page") pageFields.push(c.field);
    else if (c.kind === "lesson") lessonEdits.add(c.lessonId);
    else if (c.kind === "lesson-added") lessonsAdded++;
    else if (c.kind === "lesson-removed") lessonsRemoved++;
    else if (c.kind === "question") {
      if (c.field === "annulled") annulmentChanges++;
      else questionEdits.add(c.questionId);
    } else if (c.kind === "question-added") questionsAdded++;
    else if (c.kind === "question-removed") questionsRemoved++;
    else if (c.kind === "order") reordered = true;
  }
  // A lesson restored as a new one (id null) is not seen by snapshotChanges (it has no id to match).
  lessonsAdded += target.lessons.filter((l) => l.id == null).length;

  let keyChanges = 0;
  const liveById = new Map((live.questions ?? []).filter((q) => q.id != null).map((q) => [q.id as number, q]));
  for (const q of target.questions ?? []) {
    const cur = q.id != null ? liveById.get(q.id) : undefined;
    if (!cur) continue;
    const a = correctOf(cur);
    const b = correctOf(q);
    if (a.texts !== b.texts && a.letters !== b.letters) keyChanges++;
  }

  return {
    pageFields,
    lessonsEdited: lessonEdits.size,
    lessonsAdded,
    lessonsRemoved,
    questionsEdited: questionEdits.size,
    questionsAdded,
    questionsRemoved,
    keyChanges,
    annulmentChanges,
    reordered,
  };
}
