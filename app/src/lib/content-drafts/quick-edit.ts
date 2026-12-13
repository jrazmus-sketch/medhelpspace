// Edição rápida writes into the page's draft (Karina's plan, 2026-12-10, Etapa 5: "A Edição rápida passa a gravar no
// rascunho da página, com os três botões na barra de administrador. Validação: aluno continua vendo o publicado;
// rascunho compartilhado com o Editor completo."). Pure helpers: no server imports, so the Server Action, the student
// renderers and the tests all use the SAME rules.
//
// A quick edit changes ONE field of ONE item of the draft payload (the payload format is the Editor completo's own,
// lib/content-drafts/shared.ts). Nothing is overwritten silently: the editor sends the value it started from
// (`expectedBefore`); when the draft holds something else for that field (the Editor completo or another tab changed
// it meanwhile) nothing is written and a conflict is returned.

import { letterMismatches, normalizePayload, type DraftAnswer, type DraftPayload } from "./shared";

/**
 * The (table.field) pairs of Edição rápida that belong to a draft-eligible page's draft. Everything else the quick
 * edit can reach (navigation names, specialties, menus, study types, section labels, site texts, Flashcards, legal
 * pages, and the same fields of pages that take no draft) keeps its direct save: the plan says so explicitly.
 */
export const DRAFT_FIELDS: ReadonlySet<string> = new Set([
  "pages.title",
  "lessons.title",
  "lessons.body_html",
  "quiz_questions.question",
  "quiz_questions.explanation_html",
]);

export function isDraftField(table: string, field: string): boolean {
  return DRAFT_FIELDS.has(`${table}.${field}`);
}

/** One confirmed quick edit, addressed by the id of the published row it belongs to. */
export type QuickEdit =
  | { kind: "page-title"; value: string; expectedBefore: string }
  | { kind: "lesson"; lessonId: number; field: "title" | "body_html"; value: string; expectedBefore: string }
  | { kind: "question"; questionId: number; field: "question" | "explanation_html"; value: string; expectedBefore: string }
  | { kind: "answer"; questionId: number; answerIdx: number; field: "text" | "feedback"; value: string; expectedBefore: string }
  /**
   * A Flashcards card's front or back, while its deck has a draft (Etapa 4 × 5, 2026-12-12): the card is edited in the
   * deck draft by id, so the quick edit never writes past the Editor completo's unpublished changes.
   */
  | { kind: "card"; cardId: number; field: "text" | "answer"; value: string; expectedBefore: string };

export type QuickEditError =
  /** The draft holds another value for this field (the Editor completo or another tab changed it meanwhile). */
  | "FIELD_CHANGED"
  /** The item is not in the draft (a lesson or question the draft removed, or never had). */
  | "NOT_FOUND"
  /** The edit would write a letter into an alternative that is not the letter shown (same rule as the publication). */
  | "LETTER_MISMATCH"
  /** Not something the quick edit may change in this draft (the body title of a single-body page follows the page's). */
  | "NOT_EDITABLE";

export type ApplyQuickEdit =
  | { ok: true; payload: DraftPayload; before: string; after: string }
  | { ok: false; error: QuickEditError; position?: number; letters?: string[] };

const nz = (s: string | null | undefined): string => s ?? "";

/**
 * The draft a quick edit starts from when the page has none: the page as published, in the SAME normalised form the
 * Editor completo stores. A single-body page (plain-content: Resumos, Fórmula, Revalida Up…) keeps its body's title
 * equal to the page's — the editor's rule (edit-client.tsx editorPayload), applied here so opening the draft in the
 * editor never looks like a change.
 */
export function startPayload(snapshot: DraftPayload, pageType: string): DraftPayload {
  return applyBodyTitleRule(normalizePayload(snapshot), pageType);
}

/** The editor's rule for single-body pages: the body's lessons row carries the page's title. */
export function applyBodyTitleRule(payload: DraftPayload, pageType: string): DraftPayload {
  if (pageType !== "plain-content" || payload.lessons.length === 0) return payload;
  const title = payload.page.title.trim() || payload.lessons[0].title;
  if (payload.lessons[0].title === title) return payload;
  return { ...payload, lessons: payload.lessons.map((l, i) => (i === 0 ? { ...l, title } : l)) };
}

/**
 * Applies one quick edit to a draft payload. `expectedBefore` must equal what the draft holds for the field now
 * (null and "" are the same: an empty comment is stored as null). Official Revalida questions follow the editor's own
 * locks: a quick edit never adds, removes or moves an alternative nor touches the key or the annulment mark, and the
 * letter written in an alternative's text must stay the letter shown (the rule the publication enforces).
 */
export function applyQuickEdit(payload: DraftPayload, edit: QuickEdit, pageType: string): ApplyQuickEdit {
  const stale = (current: string) => nz(current) !== nz(edit.expectedBefore);

  if (edit.kind === "page-title") {
    const before = payload.page.title;
    if (stale(before)) return { ok: false, error: "FIELD_CHANGED" };
    const next = { ...payload, page: { ...payload.page, title: edit.value } };
    return { ok: true, payload: applyBodyTitleRule(next, pageType), before, after: edit.value };
  }

  if (edit.kind === "lesson") {
    const idx = payload.lessons.findIndex((l) => l.id === edit.lessonId);
    if (idx < 0) return { ok: false, error: "NOT_FOUND" };
    // A single-body page's lesson title is the page's title (above): it is edited as the page title.
    if (pageType === "plain-content" && idx === 0 && edit.field === "title") return { ok: false, error: "NOT_EDITABLE" };
    const before = nz(payload.lessons[idx][edit.field]);
    if (stale(before)) return { ok: false, error: "FIELD_CHANGED" };
    const lessons = payload.lessons.map((l, i) => (i === idx ? { ...l, [edit.field]: edit.value } : l));
    return { ok: true, payload: { ...payload, lessons }, before, after: edit.value };
  }

  if (edit.kind === "card") {
    const cards = payload.cards;
    const cIdx = cards ? cards.findIndex((c) => c.id === edit.cardId) : -1;
    if (!cards || cIdx < 0) return { ok: false, error: "NOT_FOUND" };
    const before = nz(cards[cIdx][edit.field]);
    if (stale(before)) return { ok: false, error: "FIELD_CHANGED" };
    const next = cards.map((c, i) => (i === cIdx ? { ...c, [edit.field]: edit.value } : c));
    return { ok: true, payload: { ...payload, cards: next }, before, after: edit.value };
  }

  const questions = payload.questions;
  const qIdx = questions ? questions.findIndex((q) => q.id === edit.questionId) : -1;
  if (!questions || qIdx < 0) return { ok: false, error: "NOT_FOUND" };
  const q = questions[qIdx];

  if (edit.kind === "question") {
    const before = nz(q[edit.field]);
    if (stale(before)) return { ok: false, error: "FIELD_CHANGED" };
    // An empty comment is stored as null, like the editor's own normalisation.
    const value = edit.field === "explanation_html" && edit.value === "" ? null : edit.value;
    const next = questions.map((x, i) => (i === qIdx ? { ...x, [edit.field]: value } : x));
    return { ok: true, payload: { ...payload, questions: next }, before, after: nz(value) };
  }

  // an alternative's text or its individual comment
  const answer = q.answers[edit.answerIdx];
  if (!answer) return { ok: false, error: "NOT_FOUND" };
  const before = nz(answer[edit.field]);
  if (stale(before)) return { ok: false, error: "FIELD_CHANGED" };
  const answers: DraftAnswer[] = q.answers.map((a, i) => (i === edit.answerIdx ? { ...a, [edit.field]: edit.value } : a));
  if (edit.field === "text") {
    // A letter that was already wrong stays the publication's problem (it is refused there); an edit never ADDS one.
    const had = new Set(letterMismatches(q.answers));
    const introduced = letterMismatches(answers).filter((l) => !had.has(l));
    if (introduced.length > 0) return { ok: false, error: "LETTER_MISMATCH", position: qIdx + 1, letters: introduced };
  }
  const next = questions.map((x, i) => (i === qIdx ? { ...x, answers } : x));
  return { ok: true, payload: { ...payload, questions: next }, before, after: edit.value };
}

// ── What an administrator in Edição rápida mode SEES: the draft's values over the published rows ──────────────────

/**
 * The editable fields of the draft laid over the published rows, matched by id. The set of lessons / questions and
 * their order stay the published ones (the view is the student's own page, not the preview); only the VALUES the quick
 * edit can change come from the draft, so a quick edit "sticks" on screen. Rows the draft does not have are left as
 * published (editing one answers with a conflict).
 */
export function overlayLessons<T extends { id: number; title: string; body_html: string | null }>(
  rows: T[],
  draft: DraftPayload | null | undefined,
): T[] {
  if (!draft) return rows;
  const byId = new Map(draft.lessons.filter((l) => l.id != null).map((l) => [l.id as number, l]));
  return rows.map((r) => {
    const d = byId.get(r.id);
    return d ? { ...r, title: d.title, body_html: d.body_html } : r;
  });
}

export function overlayQuestions<
  T extends { id: number; question: string; answers: DraftAnswer[]; media_url: string | null; explanation_html: string | null },
>(rows: T[], draft: DraftPayload | null | undefined): T[] {
  if (!draft?.questions) return rows;
  const byId = new Map(draft.questions.filter((q) => q.id != null).map((q) => [q.id as number, q]));
  return rows.map((r) => {
    const d = byId.get(r.id);
    return d
      ? { ...r, question: d.question, answers: d.answers, media_url: d.media_url, explanation_html: d.explanation_html }
      : r;
  });
}

/** A deck's cards with the draft's front / back over the published ones, matched by id (same rule as the lessons). */
export function overlayCards<T extends { id: number; text: string; answer: string }>(
  rows: T[],
  draft: DraftPayload | null | undefined,
): T[] {
  if (!draft?.cards) return rows;
  const byId = new Map(draft.cards.filter((c) => c.id != null).map((c) => [c.id as number, c]));
  return rows.map((r) => {
    const d = byId.get(r.id);
    return d ? { ...r, text: d.text, answer: d.answer } : r;
  });
}

export function overlayPageTitle(title: string, draft: DraftPayload | null | undefined): string {
  return draft ? draft.page.title : title;
}

// ── The administrator bar's view of the page's draft ───────────────────────────────────────────────────────────────

/** What the administrator bar needs to show "Alterações não publicadas" and open the same publish dialog as the editor. */
export type PageDraftBarState = {
  pageId: number;
  revision: number;
  /** The draft publishes or unpublishes the page as a whole (the existing status control). */
  statusChange: "publish" | "draft" | null;
  /** Lessons the draft removes (they go to retirados-*). */
  removedTitles: string[];
  /** Questões / Simulados page: answer-key changes are confirmed in the dialog. */
  questionPage: boolean;
  /** Questions the draft removes (answered ones go to the arquivo with their answers). */
  removedQuestions: number;
};

/** The same figures edit-client.tsx derives for its own publish dialog, from the published snapshot and the draft. */
export function draftBarFigures(live: DraftPayload, draft: DraftPayload): Pick<PageDraftBarState, "statusChange" | "removedTitles" | "removedQuestions"> {
  const kept = new Set(draft.lessons.filter((l) => l.id != null).map((l) => l.id as number));
  const keptQuestions = new Set((draft.questions ?? []).filter((q) => q.id != null).map((q) => q.id as number));
  return {
    statusChange: draft.page.status !== live.page.status ? draft.page.status : null,
    removedTitles: live.lessons.filter((l) => l.id != null && !kept.has(l.id as number)).map((l) => l.title),
    removedQuestions: draft.questions ? (live.questions ?? []).filter((q) => q.id != null && !keptQuestions.has(q.id as number)).length : 0,
  };
}
