"use client";

import { useEffect } from "react";
import {
  FLASHCARD_RATINGS,
  RATING_META,
  formatInterval,
  previewCard,
  type CardSchedule,
  type FlashcardRating,
} from "@/lib/review/flashcard-anki";

// Full class strings (Tailwind only generates classes it can read literally). Colours come from the
// --rate-* tokens in globals.css (light + dark, AAA text) — never a literal colour here.
const STYLE: Record<FlashcardRating, string> = {
  again:
    "bg-[var(--rate-again-bg)] hover:bg-[var(--rate-again-bg-hover)] text-[var(--rate-again-fg)] border-[var(--rate-again-border)]",
  hard: "bg-[var(--rate-hard-bg)] hover:bg-[var(--rate-hard-bg-hover)] text-[var(--rate-hard-fg)] border-[var(--rate-hard-border)]",
  good: "bg-[var(--rate-good-bg)] hover:bg-[var(--rate-good-bg-hover)] text-[var(--rate-good-fg)] border-[var(--rate-good-border)]",
  easy: "bg-[var(--rate-easy-bg)] hover:bg-[var(--rate-easy-bg-hover)] text-[var(--rate-easy-fg)] border-[var(--rate-easy-border)]",
};

const KEY_TO_RATING: Record<string, FlashcardRating> = {
  Digit1: "again",
  Digit2: "hard",
  Digit3: "good",
  Digit4: "easy",
  Numpad1: "again",
  Numpad2: "hard",
  Numpad3: "good",
  Numpad4: "easy",
};

/**
 * The four self-assessment buttons of the Flashcards (player by theme AND Revisão), Anki style:
 * the next interval above each button, computed by the same `gradeCard` the server uses to write.
 * Keys 1–4 answer while `enabled` (the card is flipped); typing in a field never triggers them.
 */
export function RatingButtons({
  schedule,
  today,
  enabled,
  onRate,
}: {
  /** The card's stored schedule (null = never studied). */
  schedule: CardSchedule | null;
  /** Today's Brazilian day (YYYY-MM-DD). */
  today: string;
  enabled: boolean;
  onRate: (rating: FlashcardRating) => void;
}) {
  const preview = previewCard(schedule, today);

  useEffect(() => {
    if (!enabled) return;
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const rating = KEY_TO_RATING[e.code];
      if (!rating) return;
      e.preventDefault();
      onRate(rating);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, onRate]);

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-4 gap-1.5 sm:gap-3" role="group" aria-label="Como foi lembrar da resposta?">
        {FLASHCARD_RATINGS.map((r) => {
          const meta = RATING_META[r];
          const when = formatInterval(preview[r]);
          return (
            <div key={r} className="flex min-w-0 flex-col items-stretch gap-1">
              <span
                className="text-center text-xs font-semibold tabular-nums text-foreground sm:text-sm"
                aria-hidden
              >
                {when}
              </span>
              <button
                type="button"
                onClick={() => onRate(r)}
                aria-keyshortcuts={meta.key}
                aria-label={`${meta.label} — volta em ${when}. ${meta.meaning}`}
                title={meta.meaning}
                className={[
                  "min-h-11 w-full rounded-lg border px-1 py-2 text-sm font-semibold leading-tight transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                  STYLE[r],
                ].join(" ")}
              >
                {meta.label}
              </button>
            </div>
          );
        })}
      </div>
      <p className="hidden text-center text-xs text-muted-foreground sm:block">
        1 / 2 / 3 / 4 para responder com o teclado
      </p>
    </div>
  );
}
