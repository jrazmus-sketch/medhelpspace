/**
 * One Flashcards session, as a pure state machine — used by the free decks (the 50 lead-capture
 * Flashcards and the public demo), so they follow the SAME rules as the member player and the Revisão
 * (Karina 2026-12-06, item 3: "a mesma lógica de repetição espaçada"):
 *   - four buttons; the next interval above each one comes from `previewCard` (lib/review/flashcard-anki.ts);
 *   - "De novo" puts the card back at the end of the session (every time it is pressed);
 *   - the FIRST answer of a card is the one that counts in the summary; the repeat is practice and never
 *     moves the 1-day schedule that "De novo" set (`gradeCard` / `answerPlan`);
 *   - only "De novo" is an error;
 *   - the counters keep the number of ORIGINAL cards fixed: a card sent back never grows the total, and the
 *     cards sent back are shown apart as "De novo — revendo · Repetição k de n" (lib/review/flashcard-progress.ts,
 *     Karina 2026-12-06) — presentation only, the rules above are untouched.
 *
 * The free decks have no account and no schedule storage: this state lives in the browser for the session.
 * What is saved for a lead stays what it was — `leads.fc_progress` = { cardId: "correct" | "incorrect" },
 * the first answer of each card (see actions/magnet.ts `saveFlashcardsProgress`, unchanged).
 *
 * Pure and client-safe (no React, no I/O) so it is unit-tested.
 */

import { answerPlan, gradeCard, type CardSchedule, type FlashcardRating } from "@/lib/review/flashcard-anki";
import { sessionProgress, type SessionProgress } from "@/lib/review/flashcard-progress";

export type SessionResult = "correct" | "incorrect";

export interface SessionState {
  /** The deck, in the order the student sees it (never reordered here). */
  cardIds: number[];
  /** Cards sent back by "De novo", in the order they were pressed; shown after the deck. */
  relearn: number[];
  /** For each card in `relearn`, the queue position that was being answered when it was sent back (counters only). */
  relearnAt: number[];
  /** Position in the queue `[...cardIds, ...relearn]`. */
  idx: number;
  /** First answer of each card. */
  results: Record<number, SessionResult>;
  /** Each card's schedule for the interval preview (starts empty: every card of a free deck is new). */
  sched: Record<number, CardSchedule | null>;
  done: boolean;
}

/**
 * Start a session. `saved` = answers already stored for the lead (resume): they stay answered, the session
 * starts at the first unanswered card, and a fully answered deck starts finished.
 */
export function startSession(cardIds: number[], saved: Record<number, SessionResult> = {}): SessionState {
  const ids = new Set(cardIds);
  const results: Record<number, SessionResult> = {};
  for (const [k, v] of Object.entries(saved)) {
    const id = Number(k);
    if (ids.has(id) && (v === "correct" || v === "incorrect")) results[id] = v;
  }
  const firstUnanswered = cardIds.findIndex((id) => !(id in results));
  const allAnswered = firstUnanswered === -1 && cardIds.length > 0;
  return {
    cardIds,
    relearn: [],
    relearnAt: [],
    idx: allAnswered ? 0 : Math.max(0, firstUnanswered),
    results,
    sched: {},
    done: allAnswered,
  };
}

export function sessionQueue(s: SessionState): number[] {
  return s.relearn.length > 0 ? [...s.cardIds, ...s.relearn] : s.cardIds;
}

/** The counters of the card on screen: fixed total of original cards, or the recovery repetition. */
export function sessionProgressOf(s: SessionState): SessionProgress {
  return sessionProgress(s.cardIds.length, s.idx, s.relearnAt);
}

export function currentCardId(s: SessionState): number | null {
  return s.done ? null : (sessionQueue(s)[s.idx] ?? null);
}

/** The pass over the deck is over; what follows (if anything) is the repeat of the "De novo" cards. */
export function isRepeatPass(s: SessionState): boolean {
  return s.idx >= s.cardIds.length;
}

export interface AnswerOutcome {
  next: SessionState;
  /** True when this answer is the FIRST of its card (counts, and is what gets saved). */
  counted: boolean;
  /** True when this answer finished the first pass over the whole deck (the "finished the deck" signal). */
  firstPassEnded: boolean;
}

/** Apply one button press to the current card. A finished session ignores it. */
export function answerCurrent(s: SessionState, rating: FlashcardRating, today: string): AnswerOutcome {
  const id = currentCardId(s);
  if (id == null) return { next: s, counted: false, firstPassEnded: false };

  const repeat = isRepeatPass(s);
  const plan = answerPlan({ isRepeat: repeat, rating });
  const results = plan.countInSummary ? { ...s.results, [id]: plan.result } : s.results;
  const sched = { ...s.sched, [id]: gradeCard(s.sched[id] ?? null, rating, today).next };
  const relearn = plan.requeue ? [...s.relearn, id] : s.relearn;
  const relearnAt = plan.requeue ? [...s.relearnAt, s.idx] : s.relearnAt;
  const finished = s.idx + 1 >= s.cardIds.length + relearn.length;

  return {
    next: { ...s, results, sched, relearn, relearnAt, idx: finished ? s.idx : s.idx + 1, done: finished },
    counted: plan.countInSummary,
    firstPassEnded: !repeat && s.idx === s.cardIds.length - 1,
  };
}

/** "Estudar novamente": a local re-study. Nothing persisted is reset by this (the caller decides that). */
export function restartSession(s: SessionState): SessionState {
  return startSession(s.cardIds);
}

export function sessionTotals(s: SessionState): { answered: number; correct: number } {
  const vals = Object.values(s.results);
  return { answered: vals.length, correct: vals.filter((r) => r === "correct").length };
}
