/**
 * Flashcards — four-button self-assessment, Anki style (Karina 2026-12-03, test environment).
 *
 * PURE and client-safe: the Flashcards player and the Revisão use it to show the next interval
 * ABOVE each button, and the server action (`actions/flashcard-sm2.ts`) uses the SAME function to
 * write `review_schedule` — so the preview is always the interval actually recorded.
 *
 *   De novo (again) — errei / não lembrei → ERRO. Lapse: repetitions 0, 1 day, ease −0.20, lapses +1.
 *   Difícil (hard)  — acertei com muita dificuldade → ACERTO. ease −0.15; interval prev × 1.2 (≥ prev + 1, ≤ Bom).
 *   Bom (good)      — acertei com algum esforço → ACERTO. Exactly the old "Acertei": 1 → 6 → prev × ease.
 *   Fácil (easy)    — acertei imediatamente → ACERTO. ease +0.15; interval prev × ease × 1.3 (> Bom); first step 4 days.
 *   Ease floor 1.3 (no ceiling, as in Anki). Ease stored with 2 decimals (column numeric(4,2)).
 *
 * The schedule ADVANCES ONLY WHEN THE CARD IS DUE (due_date ≤ today, or no row yet). A card answered
 * again before its date — the in-session repetition after "De novo", "Refazer as erradas",
 * "Recomeçar", the same card studied by theme after the Revisão, or a theme studied again the next
 * day — never climbs the ladder:
 *   - Difícil / Bom / Fácil keep the date, interval and ease as they are. One exception: a card that
 *     LAPSED and is waiting for tomorrow (repetitions 0) is marked recovered (repetitions 1, same date),
 *     like Anki's relearning step and like the old "Errei → Acertei" — it leaves "Só as que errei".
 *   - De novo on a card that had been passed lapses it (the student says they forgot); on a card that
 *     already lapsed it changes nothing (no second ease penalty, no second lapse).
 */

import { addDaysKey, diffDaysKey } from "@/lib/br-date";

export type FlashcardRating = "again" | "hard" | "good" | "easy";

export const FLASHCARD_RATINGS: readonly FlashcardRating[] = ["again", "hard", "good", "easy"] as const;

/**
 * Labels, keyboard keys and Karina's pedagogical meaning — her words, verbatim (print2 03/12; confirmed
 * 06/12): "De novo: errei ou não consegui lembrar da resposta." / "Difícil: acertei, mas tive muita
 * dificuldade para lembrar." / "Bom: acertei com algum esforço." / "Fácil: acertei imediatamente, sem
 * dificuldade." The meaning is the text AFTER the colon, lower case as she wrote it — always render the
 * pair with `ratingDefinition`, never the meaning alone.
 */
export const RATING_META: Record<FlashcardRating, { label: string; key: "1" | "2" | "3" | "4"; meaning: string }> = {
  again: { label: "De novo", key: "1", meaning: "errei ou não consegui lembrar da resposta." },
  hard: { label: "Difícil", key: "2", meaning: "acertei, mas tive muita dificuldade para lembrar." },
  good: { label: "Bom", key: "3", meaning: "acertei com algum esforço." },
  easy: { label: "Fácil", key: "4", meaning: "acertei imediatamente, sem dificuldade." },
};

/** "De novo: errei ou não consegui lembrar da resposta." — the approved sentence, as written. */
export function ratingDefinition(rating: FlashcardRating): string {
  const m = RATING_META[rating];
  return `${m.label}: ${m.meaning}`;
}

/** Only "De novo" is an error (Karina 03/12): stats, accuracy, "Só as que errei", Refazer as erradas. */
export function ratingResult(rating: FlashcardRating): "correct" | "incorrect" {
  return rating === "again" ? "incorrect" : "correct";
}

/**
 * What one answer of a Flashcards session does besides moving the schedule (the schedule itself is
 * `gradeCard`). Used by the player by theme, the Revisão and the free deck, so the rule is written once
 * (Karina 2026-12-06, item 1.2):
 *   - "De novo" puts the card back at the END of the session (Anki-style relearning), every time it is pressed;
 *   - the FIRST answer of a card in the session is the one that counts — statistics, "Refazer as erradas",
 *     the attempt row (flashcard_attempts), Meu Plano's "cards seen". A second pass is practice: it records
 *     no attempt, adds nothing to the summary, and (see `gradeCard`) never changes the 1-day schedule the
 *     "De novo" set — it only marks a lapsed card as recovered, same date, same ease.
 */
export function answerPlan(args: { isRepeat: boolean; rating: FlashcardRating }): {
  result: "correct" | "incorrect";
  recordAttempt: boolean;
  countInSummary: boolean;
  requeue: boolean;
} {
  return {
    result: ratingResult(args.rating),
    recordAttempt: !args.isRepeat,
    countInSummary: !args.isRepeat,
    requeue: args.rating === "again",
  };
}

/** Old two-button values (and any unknown value) mapped onto the four buttons. */
export function toRating(value: unknown): FlashcardRating | null {
  if (value === "again" || value === "hard" || value === "good" || value === "easy") return value;
  if (value === "incorrect") return "again";
  if (value === "correct") return "good";
  return null;
}

export const EASE_START = 2.5;
export const EASE_FLOOR = 1.3;
export const EASE_AGAIN = -0.2;
export const EASE_HARD = -0.15;
export const EASE_EASY = 0.15;
export const HARD_FACTOR = 1.2;
export const EASY_BONUS = 1.3;
/** First interval of "Fácil" on a card never studied (Anki's graduating easy interval). */
export const EASY_FIRST_INTERVAL = 4;

export interface CardSm2 {
  ease_factor: number;
  interval_days: number;
  repetitions: number;
  lapses: number;
}

/** A card's stored schedule (a `review_schedule` row), or null when never graded. */
export interface CardSchedule extends CardSm2 {
  /** YYYY-MM-DD (Brazilian day). */
  due_date: string | null;
}

export const NEW_CARD: CardSm2 = { ease_factor: EASE_START, interval_days: 1, repetitions: 0, lapses: 0 };

/** Round without float noise (6 × 2.5 × 1.3 must be 19.5 → 20, never 19.4999…). */
function roundDays(x: number): number {
  return Math.round(Math.round(x * 1000) / 1000);
}
function roundEase(x: number): number {
  return Math.round(x * 100) / 100;
}

/** One SM-2 step for a card that IS due. `good` / `again` reproduce the old Acertei / Errei exactly. */
export function nextCardSm2(prev: CardSm2, rating: FlashcardRating): CardSm2 {
  const ease = prev.ease_factor;
  if (rating === "again") {
    return {
      ease_factor: roundEase(Math.max(EASE_FLOOR, ease + EASE_AGAIN)),
      interval_days: 1,
      repetitions: 0,
      lapses: prev.lapses + 1,
    };
  }
  const repetitions = prev.repetitions + 1;
  const good = repetitions === 1 ? 1 : repetitions === 2 ? 6 : roundDays(prev.interval_days * ease);
  if (rating === "good") {
    return { ease_factor: ease, interval_days: good, repetitions, lapses: prev.lapses };
  }
  if (rating === "hard") {
    const hard =
      repetitions === 1 ? 1 : Math.max(prev.interval_days + 1, roundDays(prev.interval_days * HARD_FACTOR));
    return {
      ease_factor: roundEase(Math.max(EASE_FLOOR, ease + EASE_HARD)),
      interval_days: Math.max(1, Math.min(hard, good)),
      repetitions,
      lapses: prev.lapses,
    };
  }
  // easy
  const easy =
    repetitions === 1
      ? EASY_FIRST_INTERVAL
      : repetitions === 2
        ? roundDays(6 * EASY_BONUS)
        : roundDays(prev.interval_days * ease * EASY_BONUS);
  return {
    ease_factor: roundEase(ease + EASE_EASY),
    interval_days: Math.max(easy, good + 1),
    repetitions,
    lapses: prev.lapses,
  };
}

export interface CardOutcome {
  /** The state to store. */
  next: CardSchedule;
  /** Days from today to `next.due_date` — the number shown above the button. */
  days: number;
  /** False when nothing changes: the server writes nothing. */
  changed: boolean;
}

/** Whether a card is due today (never graded, no date, or date on/before today). */
export function isCardDue(prev: CardSchedule | null, today: string): boolean {
  return !prev || !prev.due_date || prev.due_date <= today;
}

/** What a button does to a card today. Used for the preview AND for the write. */
export function gradeCard(prev: CardSchedule | null, rating: FlashcardRating, today: string): CardOutcome {
  const base: CardSm2 = prev
    ? {
        ease_factor: Number.isFinite(prev.ease_factor) ? prev.ease_factor : EASE_START,
        interval_days: prev.interval_days ?? 1,
        repetitions: prev.repetitions ?? 0,
        lapses: prev.lapses ?? 0,
      }
    : NEW_CARD;

  if (!isCardDue(prev, today)) {
    const due = prev!.due_date!;
    const keep: CardOutcome = { next: { ...base, due_date: due }, days: diffDaysKey(today, due), changed: false };
    if (rating === "again") {
      if (base.repetitions === 0) return keep; // already lapsed — no second penalty
      // fall through to a real lapse below
    } else {
      if (base.repetitions === 0) {
        // Lapsed and waiting for tomorrow: recovered in the session (same date, same ease).
        return { next: { ...base, repetitions: 1, due_date: due }, days: diffDaysKey(today, due), changed: true };
      }
      return keep;
    }
  }

  const next = nextCardSm2(base, rating);
  return {
    next: { ...next, due_date: addDaysKey(today, next.interval_days) },
    days: next.interval_days,
    changed: true,
  };
}

/** The four previews at once. */
export function previewCard(prev: CardSchedule | null, today: string): Record<FlashcardRating, number> {
  return {
    again: gradeCard(prev, "again", today).days,
    hard: gradeCard(prev, "hard", today).days,
    good: gradeCard(prev, "good", today).days,
    easy: gradeCard(prev, "easy", today).days,
  };
}

/** "1 dia", "15 dias", "1,3 mês", "4 meses", "1,2 ano" — short enough for four buttons at 375 px. */
export function formatInterval(days: number): string {
  if (days <= 1) return "1 dia";
  if (days < 31) return `${days} dias`;
  const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
  if (days < 365) {
    const m = days / 30;
    return `${fmt(m)} ${m < 2 ? "mês" : "meses"}`;
  }
  const y = days / 365;
  return `${fmt(y)} ${y < 2 ? "ano" : "anos"}`;
}

/** Same threshold as the Relatório's "Dominados" (lib/review/queries.ts: interval_days ≥ 21). */
export const MASTERED_INTERVAL_DAYS = 21;

export function isMastered(s: Pick<CardSchedule, "interval_days" | "repetitions"> | null | undefined): boolean {
  return !!s && s.repetitions > 0 && s.interval_days >= MASTERED_INTERVAL_DAYS;
}

/** Normalise a `review_schedule` row read from the database (ease arrives as a string). */
export function scheduleFromRow(row: {
  ease_factor?: unknown;
  interval_days?: unknown;
  repetitions?: unknown;
  lapses?: unknown;
  due_date?: unknown;
} | null | undefined): CardSchedule | null {
  if (!row) return null;
  const ease = row.ease_factor == null ? EASE_START : Number(row.ease_factor);
  const due = typeof row.due_date === "string" && row.due_date ? row.due_date.slice(0, 10) : null;
  return {
    ease_factor: Number.isFinite(ease) ? ease : EASE_START,
    interval_days: row.interval_days == null ? 1 : Number(row.interval_days),
    repetitions: row.repetitions == null ? 0 : Number(row.repetitions),
    lapses: row.lapses == null ? 0 : Number(row.lapses),
    due_date: due,
  };
}
