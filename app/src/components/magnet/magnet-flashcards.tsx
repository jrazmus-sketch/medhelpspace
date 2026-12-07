"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { safe } from "@/lib/sanitize";
import { RatingButtons } from "@/components/content/rating-buttons";
import { todayKeyBR } from "@/lib/br-date";
import type { FlashcardRating } from "@/lib/review/flashcard-anki";
import {
  answerCurrent,
  currentCardId,
  sessionProgressOf,
  sessionTotals,
  startSession,
} from "@/lib/review/flashcard-session";
import { progressText, RECOVERY_LABEL } from "@/lib/review/flashcard-progress";
import type { MagnetFlashcard } from "@/lib/magnet/flashcards";
import { DemoIntervalsNote } from "@/components/magnet/demo-intervals-note";

// Lightweight, anonymous flashcard deck for the public funnel — the same flip + four-button
// self-assessment (De novo / Difícil / Bom / Fácil), interval above each button and keys 1–4 as the
// member FlashcardPlayer (Karina 2026-12-06), but with NO DB writes and NO inline admin editing (same
// way MagnetQuiz strips down the member QuizPlayer). The session rules come from
// lib/review/flashcard-session.ts (pure). Used by /flashcards-gratis (full deck) and
// the magnet results view (a short, compact taste).

// Spread-via-helper workaround for the dangerouslySetInnerHTML security hook
// (see components/admin/editable-text.tsx + magnet-quiz.tsx).
function htmlProps(html: string): React.HTMLAttributes<HTMLDivElement> {
  return { dangerouslySetInnerHTML: { __html: html } };
}

// Truthful spaced-repetition ladder — mirrors the member app's real SM-2 intervals
// (lib/review/sm2.ts; "Bom" every time): a card you keep getting right returns in 1 → 6 → 15 → 38
// days (ease 2.5) and keeps spacing out — it never leaves the system; a single "De novo" sends it back to
// tomorrow and the ladder restarts. We SHOW the system instead of only naming it.
// FREE-FUNNEL-V2-SCOPE.md item 7 (kept honest: the real first interval is 1 day,
// not 6 — the value is the EXPANDING spacing, so that's what we visualize).
const SPACING_LADDER = [1, 6, 15, 38];

/** Karina 2026-12-06 (texto 2), verbatim — the same sentence as fc.sr.body on /flashcards-revalida. */
const SPACED_REVIEW_TEXT =
  "Na preparação completa da MedHelpSpace Revalida, os Flashcards retornam em intervalos personalizados de acordo com seu desempenho. Os conteúdos que você domina são revisados com menor frequência, enquanto aqueles em que você apresenta dificuldade retornam mais cedo. Essa estratégia fortalece a memorização e a retenção do conhecimento ao longo da preparação para a prova.";

function SpacingLadder() {
  return (
    <div className="rounded-xl border border-brand/20 bg-brand-muted/50 p-4 text-left">
      <p className="text-xs font-semibold uppercase tracking-wide text-brand">
        Como a revisão espaçada trabalha por você
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {SPACING_LADDER.map((d, i) => (
          <span key={d} className="flex items-center gap-1.5">
            <span className="rounded-md bg-surface-1 px-2 py-1 text-xs font-semibold tabular-nums text-foreground ring-1 ring-border">
              {d} {d === 1 ? "dia" : "dias"}
            </span>
            {i < SPACING_LADDER.length - 1 && (
              <span aria-hidden className="text-muted-foreground">→</span>
            )}
          </span>
        ))}
        <span aria-hidden className="text-muted-foreground">→</span>
        <span className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground">
          …e vai espaçando cada vez mais
        </span>
      </div>
      {/* Karina's approved text (2026-12-06), word for word: no "garante" — no absolute promise. */}
      <p className="mt-3 text-xs leading-snug text-muted-foreground">
        {SPACED_REVIEW_TEXT}
      </p>
    </div>
  );
}

export function MagnetFlashcards({
  cards,
  compact = false,
  ctaHref,
  ctaLabel,
  doneTitle,
  doneNote,
  spacingViz = false,
}: {
  cards: MagnetFlashcard[];
  /** Tighter spacing + smaller summary for the inline results taste. */
  compact?: boolean;
  /** Forward CTA shown on the deck-done summary. */
  ctaHref?: string;
  ctaLabel?: string;
  doneTitle?: string;
  doneNote?: string;
  /** Show the truthful SM-2 spacing ladder on the done summary (reward payoff). */
  spacingViz?: boolean;
}) {
  // Session state — pure (lib/review/flashcard-session.ts): "De novo" brings the card back at the end,
  // the first answer is the one that counts, only "De novo" is an error.
  const [session, setSession] = useState(() => startSession(cards.map((c) => c.id)));
  const [flipped, setFlipped] = useState(false);
  const [today] = useState(() => todayKeyBR());

  const { idx, done } = session;
  const cardId = currentCardId(session);
  const card = cardId == null ? undefined : cards.find((c) => c.id === cardId);
  const { answered: answeredCount, correct: correctCount } = sessionTotals(session);

  const answer = useCallback(
    (rating: FlashcardRating) => {
      if (!card) return;
      setSession((s) => answerCurrent(s, rating, today).next);
      setFlipped(false);
    },
    [card, today],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (done) return;
      if (e.code === "Space") {
        e.preventDefault();
        if (!flipped) setFlipped(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flipped, done]);

  if (cards.length === 0) return null;

  // ── Deck-done summary ─────────────────────────────────────────────────────────
  if (done) {
    const pct = answeredCount > 0 ? Math.round((correctCount / answeredCount) * 100) : 0;
    return (
      <div className={compact ? "space-y-3" : "mx-auto max-w-xl space-y-5"}>
        <div className="rounded-2xl border border-border bg-surface-1 p-6 text-center">
          {doneTitle && (
            <p className="text-sm font-semibold text-foreground">{doneTitle}</p>
          )}
          <div className={`${doneTitle ? "mt-2 " : ""}text-4xl font-bold tabular-nums text-brand`}>
            {correctCount}
            <span className="text-xl font-normal text-muted-foreground">/{answeredCount}</span>
          </div>
          <div className="mt-1 text-sm text-muted-foreground">
            que você lembrou ({pct}%)
          </div>
          {spacingViz ? (
            <div className="mx-auto mt-4 max-w-sm">
              <SpacingLadder />
            </div>
          ) : (
            <p className="mx-auto mt-3 max-w-sm text-xs leading-snug text-muted-foreground">
              É assim que a revisão espaçada funciona: o sistema traz de volta exatamente o
              que você errou, no intervalo certo para fixar.
            </p>
          )}
          {doneNote && (
            <p className="mx-auto mt-3 max-w-sm text-xs font-medium text-foreground">{doneNote}</p>
          )}
          {ctaHref && ctaLabel && (
            <Link
              href={ctaHref}
              className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-brand px-5 text-sm font-semibold text-brand-fg transition-opacity hover:opacity-90"
            >
              {ctaLabel}
            </Link>
          )}
        </div>
      </div>
    );
  }

  if (!card) return null;

  // Counters: the total of ORIGINAL cards stays fixed (a "De novo" card never grows it); the cards sent back
  // are shown apart as "De novo — revendo · Repetição k de n" (lib/review/flashcard-progress.ts).
  const progress = sessionProgressOf(session);

  return (
    <div className={compact ? "space-y-4" : "mx-auto max-w-xl space-y-5"}>
      {/* Progress */}
      <div className="space-y-1.5">
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>
            {progress.recovering && <span className="mr-1 font-medium text-brand">{RECOVERY_LABEL} ·</span>}
            {progressText(progress, "Card")}
            {card.specialtyName && (
              <span className="ml-1.5 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {card.specialtyName}
              </span>
            )}
          </span>
          <span>
            {correctCount}/{answeredCount} lembrados
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
          <div
            className="h-full rounded-full bg-brand transition-all duration-300"
            style={{ width: `${progress.barPercent}%` }}
          />
        </div>
      </div>

      {/* Flip card — CSS 3D transform (matches the member FlashcardPlayer) */}
      <div style={{ perspective: "1200px" }}>
        <div
          key={`${card.id}-${idx}`}
          className="relative w-full rounded-xl"
          style={{
            minHeight: compact ? "11rem" : "13rem",
            transformStyle: "preserve-3d",
            transition: "transform 0.45s cubic-bezier(0.4, 0, 0.2, 1)",
            transform: flipped ? "rotateY(180deg)" : "rotateY(0deg)",
          }}
          onClick={() => {
            if (!flipped) setFlipped(true);
          }}
        >
          {/* Front */}
          <div
            className="absolute inset-0 flex cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border border-border bg-surface-1 p-6 pt-9 text-center transition-colors hover:border-brand/40 hover:bg-surface-2"
            style={{ backfaceVisibility: "hidden" }}
          >
            {/* Subject label — always on the card so a card never reads out of context. */}
            {card.specialtyName && (
              <span className="absolute left-1/2 top-3 -translate-x-1/2 whitespace-nowrap rounded-full bg-brand-muted/60 px-2.5 py-0.5 text-[11px] font-semibold text-brand">
                {card.specialtyName}
              </span>
            )}
            {card.image_url && (
              <div className="w-full overflow-hidden rounded border border-border">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={card.image_url}
                  alt=""
                  className="max-h-40 w-full bg-white object-contain dark:bg-neutral-100"
                />
              </div>
            )}
            <div
              className="prose-content text-foreground [&_p]:mb-2 [&_strong]:font-semibold"
              {...htmlProps(safe(card.text))}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Clique para ver · <kbd className="font-sans">Espaço</kbd>
            </p>
          </div>

          {/* Back */}
          <div
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-y-auto rounded-xl border border-brand/30 bg-surface-1 p-6 pt-9 text-center"
            style={{ backfaceVisibility: "hidden", transform: "rotateY(180deg)" }}
          >
            {card.specialtyName && (
              <span className="absolute left-1/2 top-3 -translate-x-1/2 whitespace-nowrap rounded-full bg-brand-muted/60 px-2.5 py-0.5 text-[11px] font-semibold text-brand">
                {card.specialtyName}
              </span>
            )}
            <div
              className="prose-content text-foreground [&_p]:mb-2 [&_strong]:font-semibold"
              {...htmlProps(safe(card.answer))}
            />
            {card.tip && (
              <p className="mt-1 w-full border-t border-border pt-2 text-center text-xs italic text-muted-foreground">
                {card.tip}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Self-assessment — the same four buttons as the platform, interval above each one */}
      {flipped && (
        <RatingButtons
          key={`${card.id}-${idx}`}
          schedule={session.sched[card.id] ?? null}
          today={today}
          enabled={flipped && !done}
          onRate={answer}
          guide
        />
      )}
      {flipped && <DemoIntervalsNote className="mt-3" />}
    </div>
  );
}
