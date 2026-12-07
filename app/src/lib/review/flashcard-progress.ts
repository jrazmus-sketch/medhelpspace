/**
 * Flashcards — the progress counters of a session (Karina 2026-12-06, after approving the four buttons).
 * PRESENTATION ONLY: nothing here moves the algorithm, the schedule (`review_schedule`), the attempt history
 * (`flashcard_attempts`), the statistics or the summary — those are `answerPlan` / `gradeCard`.
 *
 * Before: a card answered "De novo" goes back to the end of the session and the total grew with it
 * (16 → 17, 50 → 51). Now the total of ORIGINAL cards is fixed for the whole session, and the cards that
 * were sent back are identified apart, in a recovery stage:
 *
 *     "Card 3 de 16"                              — while the original cards are shown
 *     "De novo — revendo · Repetição 1 de 3"      — while the cards sent back by "De novo" are shown again
 *
 * A recovery PASS is the group of cards sent back during the previous pass: the first pass holds the cards
 * answered "De novo" among the originals; if one of them is answered "De novo" again, it goes to the end and
 * forms the next pass ("Repetição 1 de 1"). The denominator of a pass never changes while the pass is on, and
 * the repetition number is never larger than it.
 *
 * Pure and client-safe (no React, no I/O) so it is unit-tested; used by the Flashcards by theme, the Revisão
 * and the free decks (the 50 lead Flashcards and the public demo).
 */

/** The label that tells the student the card on screen was sent back by "De novo" (Karina's wording). */
export const RECOVERY_LABEL = "De novo — revendo";

/** One recovery pass: queue positions `[start, end)` (0-based, `end` excluded). */
export interface RecoveryPass {
  start: number;
  end: number;
}

/**
 * The recovery passes of a session.
 *
 * `originalCount` — the fixed number of original cards (the queue's first positions).
 * `requeuedAt` — for each card sent back, in the order it happened, the queue position that was being
 * answered when it was sent back (so it is non-decreasing). The k-th card sent back sits at queue position
 * `originalCount + k`; pass 1 = the ones sent back while answering an original card, pass 2 = the ones sent
 * back while answering a pass-1 card, and so on.
 */
export function recoveryPasses(originalCount: number, requeuedAt: readonly number[]): RecoveryPass[] {
  const passes: RecoveryPass[] = [];
  let windowStart = 0;
  let windowEnd = originalCount;
  let offset = originalCount;
  for (;;) {
    const n = requeuedAt.filter((at) => at >= windowStart && at < windowEnd).length;
    if (n === 0) break;
    passes.push({ start: offset, end: offset + n });
    windowStart = offset;
    windowEnd = offset + n;
    offset += n;
  }
  return passes;
}

export interface SessionProgress {
  /** True while the cards sent back by "De novo" are being shown again. */
  recovering: boolean;
  /** Number of ORIGINAL cards — fixed for the whole session, never counts a card sent back. */
  total: number;
  /** 1-based position among the original cards (stays at `total` during the recovery). */
  position: number;
  /** Recovery only: which repetition of the current pass this is (1-based, never above `repetitions`). */
  repetition: number;
  /** Recovery only: how many cards the current pass holds. */
  repetitions: number;
  /** Progress bar width, 0–100: the original cards answered so far; full (100) during the recovery. */
  barPercent: number;
}

/** The counters for the card at queue position `idx`. */
export function sessionProgress(originalCount: number, idx: number, requeuedAt: readonly number[]): SessionProgress {
  const total = Math.max(0, originalCount);
  if (idx < total || total === 0) {
    return {
      recovering: false,
      total,
      position: Math.min(Math.max(idx, 0) + 1, Math.max(total, 1)),
      repetition: 0,
      repetitions: 0,
      barPercent: total > 0 ? (Math.max(idx, 0) / total) * 100 : 0,
    };
  }
  const pass = recoveryPasses(total, requeuedAt).find((p) => idx >= p.start && idx < p.end);
  const repetitions = pass ? pass.end - pass.start : 1;
  const repetition = pass ? Math.min(Math.max(idx - pass.start + 1, 1), repetitions) : 1;
  return { recovering: true, total, position: total, repetition, repetitions, barPercent: 100 };
}

/** "Card 3 de 16" while on the original cards; "Repetição 1 de 3" during the recovery. `noun` = "Card" | "Item". */
export function progressText(p: SessionProgress, noun: "Card" | "Item"): string {
  return p.recovering ? `Repetição ${p.repetition} de ${p.repetitions}` : `${noun} ${p.position} de ${p.total}`;
}
