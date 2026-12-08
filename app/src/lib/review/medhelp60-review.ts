// Revisão of a 60D-only student (MedHelp 60D independente, Etapa 2). Pure: the counters and lists of the Revisão are
// computed from the student's ALLOWED review_schedule rows only (medhelp60_review_schedule_rows — the database's
// allow-list by origin: Fórmula items marked "Quero revisar", MemoreCards, wrong Simulado 100Q questions the student
// selected). A row left over from an earlier life as a full student (flashcards, ordinary questions) is never in the
// input, so it can never be counted or listed.
//
// The arithmetic is the one lib/review/queries.ts applies to every student; only the rows differ.

export type ScheduleRow = {
  item_type: string;
  item_id: number;
  specialty_id: number | null;
  ease_factor: number | string | null;
  interval_days: number;
  repetitions: number;
  lapses: number;
  /** Date key, 'YYYY-MM-DD'. */
  due_date: string;
  last_reviewed_at: string | null;
  suspended: boolean;
};

const dateKey = (v: string) => String(v).slice(0, 10);
const live = (rows: ScheduleRow[]) => rows.filter((r) => !r.suspended);
const dueOn = (rows: ScheduleRow[], today: string) => rows.filter((r) => dateKey(r.due_date) <= today);

export function reviewCountsFrom(rows: ScheduleRow[], today: string) {
  const l = live(rows);
  const due = dueOn(l, today);
  return {
    dueTotal: due.length,
    dueFlashcards: due.filter((r) => r.item_type === "flashcard").length,
    dueQuiz: due.filter((r) => r.item_type === "quiz_question").length,
    wrongTotal: l.filter((r) => r.repetitions === 0).length,
  };
}

/**
 * The nav badge: questions, plus MemoreCards re-reads, plus Fórmula re-reads only while the student has an exam ahead;
 * nothing but the questions while the 60D re-reads are paused (the same rule as getDueReviewCount).
 */
export function dueBadgeFrom(rows: ScheduleRow[], today: string, examAhead: string | null, paused: boolean): number {
  const due = dueOn(live(rows), today);
  const questions = due.filter((r) => r.item_type !== "formula" && r.item_type !== "memorecard").length;
  const memore = due.filter((r) => r.item_type === "memorecard").length;
  const formula = due.filter((r) => r.item_type === "formula").length;
  if (paused) return questions;
  return questions + memore + (examAhead ? formula : 0);
}

export function reviewStatsFrom(rows: ScheduleRow[], today: string) {
  const l = live(rows);
  return {
    scheduled: l.length,
    dueToday: dueOn(l, today).length,
    overdue: l.filter((r) => dateKey(r.due_date) < today).length,
    wrong: l.filter((r) => r.repetitions === 0).length,
    mastered: l.filter((r) => r.interval_days >= 21).length,
  };
}

/**
 * The rows of a question session. "due" → due on/before today, oldest first; "wrong" → last answer wrong (repetitions
 * 0), any date, least recently reviewed first. Only the question type belongs to the session (the re-reads have their
 * own lists); "Pontos fracos" does not exist for a 60D-only student (it needs the full question bank).
 */
export function sessionRowsFrom(rows: ScheduleRow[], mode: "due" | "wrong", today: string, limit = 60): ScheduleRow[] {
  const q = live(rows).filter((r) => r.item_type === "quiz_question" || r.item_type === "flashcard");
  if (mode === "due") {
    return dueOn(q, today)
      .sort((a, b) => dateKey(a.due_date).localeCompare(dateKey(b.due_date)))
      .slice(0, limit);
  }
  return q
    .filter((r) => r.repetitions === 0)
    .sort((a, b) => (a.last_reviewed_at ?? "").localeCompare(b.last_reviewed_at ?? ""))
    .slice(0, limit);
}

/** The due re-reads of one type (formula / memorecard), oldest first — the input of the Revisão's reread lists. */
export function rereadRowsFrom(rows: ScheduleRow[], itemType: "formula" | "memorecard", today: string, limit = 1000) {
  return dueOn(live(rows).filter((r) => r.item_type === itemType), today)
    .sort((a, b) => dateKey(a.due_date).localeCompare(dateKey(b.due_date)))
    .slice(0, limit)
    .map((r) => ({ item_id: r.item_id, due_date: r.due_date }));
}
