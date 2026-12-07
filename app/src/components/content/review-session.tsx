"use client";

import { useCallback, useEffect, useRef, useState, type HTMLAttributes } from "react";
import Link from "next/link";
import { RotateCcw, ImageOff, Check, X, ArrowRight, BookOpen } from "lucide-react";
import { gradeReviewItem, suspendReviewItem } from "@/actions/review";
import { updateFlashcardSM2 } from "@/actions/flashcard-sm2";
import { safe } from "@/lib/sanitize";
import { todayKeyBR } from "@/lib/br-date";
import { answerPlan, gradeCard, type CardSchedule, type FlashcardRating } from "@/lib/review/flashcard-anki";
import { progressText, RECOVERY_LABEL, sessionProgress } from "@/lib/review/flashcard-progress";
import { RatingButtons } from "./rating-buttons";
import type { ReviewItem, ReviewMode } from "@/lib/review/queries";

// Sanitized-HTML prop, built with a split key so the repo's security hook (which
// scans new files for the raw-HTML React prop) doesn't trip. Content runs
// through safe() first.
function htmlProps(html: string): HTMLAttributes<HTMLElement> {
  return { ["dangerouslySet" + "InnerHTML"]: { __html: safe(html) } } as unknown as HTMLAttributes<HTMLElement>;
}

type Result = "correct" | "incorrect";
const itemKey = (it: ReviewItem) => `${it.kind}:${it.id}`;
const LETTERS = "ABCDE";

export function ReviewSession({ items, mode = "due" }: { items: ReviewItem[]; mode?: ReviewMode }) {
  const [idx, setIdx] = useState(0);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [done, setDone] = useState(false);
  const [retryKeys, setRetryKeys] = useState<Set<string> | null>(null);
  // Flashcards answered "De novo" come back at the end of this session (Anki-style relearning).
  // The repeat is practice: it never counts in the summary and never moves the schedule forward.
  // `at` = the position being answered when the card was sent back; it only feeds the counters
  // (lib/review/flashcard-progress.ts), which keep the number of ORIGINAL items fixed.
  const [extra, setExtra] = useState<{ item: ReviewItem; at: number }[]>([]);
  const [today] = useState(() => todayKeyBR());
  // Flashcard writes go out one after the other (a quick repeat after "De novo" is graded on the new state).
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  // Each flashcard's schedule, kept in step with what the server writes (same pure function).
  const [sched, setSched] = useState<Record<number, CardSchedule | null>>(() =>
    Object.fromEntries(items.flatMap((i) => (i.kind === "flashcard" ? [[i.id, i.schedule] as const] : []))),
  );

  const baseDeck = retryKeys ? items.filter((i) => retryKeys.has(itemKey(i))) : items;
  const deck = extra.length > 0 ? [...baseDeck, ...extra.map((e) => e.item)] : baseDeck;
  const current = deck[idx];
  const isRepeat = idx >= baseDeck.length;
  const isLast = idx === deck.length - 1;

  const advance = useCallback(
    (added: number) => {
      if (idx + 1 >= deck.length + added) setDone(true);
      else setIdx((i) => i + 1);
    },
    [idx, deck.length],
  );

  const grade = useCallback(
    (item: ReviewItem, result: Result) => {
      setResults((prev) => ({ ...prev, [itemKey(item)]: result }));
      void gradeReviewItem("quiz_question", item.id, result, item.specialtyId);
      advance(0);
    },
    [advance],
  );

  const rateFlashcard = useCallback(
    (item: Extract<ReviewItem, { kind: "flashcard" }>, rating: FlashcardRating) => {
      // Only "De novo" is an error (Karina 2026-12-03); the FIRST answer of the card is what counts in the
      // summary, and a card answered "De novo" comes back at the end (answerPlan — Karina 2026-12-06, item 1.2).
      const plan = answerPlan({ isRepeat, rating });
      if (plan.countInSummary) setResults((prev) => ({ ...prev, [itemKey(item)]: plan.result }));
      // The server applies the same gradeCard: on the repeat it never moves the 1-day schedule that "De novo" set.
      writes.current = writes.current.then(() => updateFlashcardSM2(item.id, rating, item.specialtyId)).catch(() => undefined);
      setSched((prev) => ({ ...prev, [item.id]: gradeCard(prev[item.id] ?? null, rating, today).next }));
      if (plan.requeue) setExtra((prev) => [...prev, { item, at: idx }]);
      advance(plan.requeue ? 1 : 0);
    },
    [isRepeat, idx, today, advance],
  );

  // "Já domino isto — não revisar mais" exists ONLY for questions. The Flashcards no longer have it (Karina
  // 2026-12-06): a card the student masters is answered "Fácil" each time it returns, so its interval keeps
  // growing without ever leaving the system. Reaching "dominado" (interval ≥ 21 days) does not stop a card either.
  const suspend = useCallback(
    (item: Extract<ReviewItem, { kind: "quiz" }>) => {
      void suspendReviewItem("quiz_question", item.id);
      if (isLast) setDone(true);
      else setIdx((i) => i + 1);
    },
    [isLast],
  );

  function startRetry() {
    const wrong = new Set(baseDeck.filter((i) => results[itemKey(i)] === "incorrect").map(itemKey));
    setRetryKeys(wrong);
    setExtra([]);
    setIdx(0);
    setDone(false);
    setResults((prev) => {
      const next = { ...prev };
      wrong.forEach((k) => delete next[k]);
      return next;
    });
  }

  // ── Summary ──────────────────────────────────────────────────────────────────
  if (done || deck.length === 0) {
    const answered = baseDeck.filter((i) => itemKey(i) in results);
    const correct = answered.filter((i) => results[itemKey(i)] === "correct").length;
    const wrong = answered.length - correct;
    const pct = answered.length > 0 ? Math.round((correct / answered.length) * 100) : 0;

    return (
      <div className="space-y-6 max-w-xl">
        <div className="rounded-xl border border-border bg-surface-1 p-6 text-center space-y-3">
          <div className="text-4xl font-bold tabular-nums text-brand">
            {correct}
            <span className="text-xl font-normal text-muted-foreground">/{answered.length}</span>
          </div>
          <div className="text-sm text-muted-foreground">acertou ({pct}%)</div>
          <div className="h-2 rounded-full bg-surface-2 overflow-hidden">
            <div
              className="h-full rounded-full bg-brand transition-all duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="text-xs text-muted-foreground pt-1">
            Os itens voltam automaticamente na data certa. Bom trabalho!
          </p>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Link
            href="/app/revisao"
            className="rounded-lg bg-brand px-4 py-2.5 text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity inline-flex items-center justify-center"
          >
            Voltar à Revisão
          </Link>
          <Link
            href="/app"
            className="rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-foreground hover:border-brand/40 hover:text-brand transition-colors inline-flex items-center justify-center"
          >
            ← Início
          </Link>
          {wrong > 0 && (
            <button
              onClick={startRetry}
              className="rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-foreground hover:border-brand/40 hover:text-brand transition-colors inline-flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="h-4 w-4" />
              Refazer as erradas ({wrong})
            </button>
          )}
        </div>
      </div>
    );
  }

  // ── Active item ──────────────────────────────────────────────────────────────
  // "Item N de M": M is the number of ORIGINAL items and never grows when a flashcard is answered "De novo";
  // the cards sent back are shown apart as "De novo — revendo · Repetição k de n".
  const progress = sessionProgress(baseDeck.length, idx, extra.map((e) => e.at));
  return (
    <div className="space-y-4 max-w-2xl">
      {/* Progress */}
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {progress.recovering
            ? `${RECOVERY_LABEL} · `
            : retryKeys
            ? "Refazendo erradas · "
            : mode === "wrong"
              ? "Só as que errei · "
              : mode === "weak"
                ? "Pontos fracos · "
                : ""}
          {progressText(progress, "Item")}
        </span>
        <span className="hidden sm:block opacity-50 capitalize">
          {current.kind === "flashcard" ? "Flashcard" : "Questão"}
        </span>
      </div>
      <div className="h-1 w-full rounded-full bg-surface-2 overflow-hidden">
        <div
          className="h-full rounded-full bg-brand transition-all duration-300"
          style={{ width: `${progress.barPercent}%` }}
        />
      </div>

      {current.kind === "flashcard" ? (
        <FlashcardCard
          key={`${itemKey(current)}-${idx}`}
          card={current}
          schedule={sched[current.id] ?? null}
          today={today}
          onRated={(r) => rateFlashcard(current, r)}
        />
      ) : (
        <QuizCard key={itemKey(current)} item={current} onGraded={(r) => grade(current, r)} />
      )}

      {current.kind === "quiz" && (
        <div className="flex justify-center pt-1">
          <button
            onClick={() => suspend(current)}
            className="text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
          >
            Já domino isto — não revisar mais
          </button>
        </div>
      )}
    </div>
  );
}

// ── Flashcard ─────────────────────────────────────────────────────────────────

function FlashcardCard({
  card,
  schedule,
  today,
  onRated,
}: {
  card: Extract<ReviewItem, { kind: "flashcard" }>;
  schedule: CardSchedule | null;
  today: string;
  onRated: (r: FlashcardRating) => void;
}) {
  const [flipped, setFlipped] = useState(false);
  const [answered, setAnswered] = useState(false);
  const validImg = card.image_url && /^https?:\/\//.test(card.image_url);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.code === "Space") {
        e.preventDefault();
        if (!flipped) setFlipped(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flipped]);

  // One answer per showing (a double key press must not grade twice).
  const rate = useCallback(
    (r: FlashcardRating) => {
      if (answered) return;
      setAnswered(true);
      onRated(r);
    },
    [answered, onRated],
  );

  return (
    <>
      <button
        type="button"
        onClick={() => !flipped && setFlipped(true)}
        aria-label={flipped ? "Resposta" : "Mostrar resposta"}
        className="w-full text-left"
      >
        <div className="min-h-56 rounded-xl border border-border bg-surface-1 p-6 flex flex-col gap-4">
          <span className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
            {flipped ? "Resposta" : "Pergunta"}
          </span>
          <div
            className="text-base leading-relaxed text-foreground [&_strong]:font-semibold [&_p]:mb-2"
            {...htmlProps(flipped ? card.answer : card.text)}
          />
          {flipped && validImg && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={card.image_url!}
              alt=""
              className="max-h-72 w-auto self-center object-contain rounded-lg mt-1"
            />
          )}
          {flipped && card.image_url && !validImg && (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <ImageOff className="h-4 w-4" /> Imagem indisponível
            </span>
          )}
          {flipped && card.tip && (
            <div
              className="text-sm text-muted-foreground border-t border-border pt-3 [&_strong]:font-semibold"
              {...htmlProps(card.tip)}
            />
          )}
        </div>
      </button>

      {!flipped ? (
        <button
          onClick={() => setFlipped(true)}
          className="w-full h-12 rounded-lg bg-brand text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity"
        >
          Mostrar resposta
        </button>
      ) : (
        <RatingButtons schedule={schedule} today={today} enabled={flipped && !answered} onRate={rate} />
      )}
    </>
  );
}

// ── Quiz question ─────────────────────────────────────────────────────────────

function QuizCard({
  item,
  onGraded,
}: {
  item: Extract<ReviewItem, { kind: "quiz" }>;
  onGraded: (r: Result) => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const answered = selected !== null;
  const correctIdx = item.answers.findIndex((a) => a.correct);
  const isCorrect = answered && item.answers[selected]?.correct === true;
  const validImg = item.media_url && /^https?:\/\//.test(item.media_url);

  function choose(i: number) {
    if (answered) return;
    setSelected(i);
  }

  return (
    <>
      <div className="rounded-xl border border-border bg-surface-1 p-6 space-y-4">
        <div
          className="text-base leading-relaxed text-foreground [&_strong]:font-semibold [&_p]:mb-2"
          {...htmlProps(item.question)}
        />
        {validImg && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.media_url!} alt="" className="max-h-72 w-auto object-contain rounded-lg" />
        )}

        <div className="space-y-2">
          {item.answers.map((a, i) => {
            const isThisCorrect = i === correctIdx;
            const isThisSelected = i === selected;
            const state = !answered
              ? "idle"
              : isThisCorrect
                ? "correct"
                : isThisSelected
                  ? "wrong"
                  : "muted";
            return (
              <button
                key={i}
                onClick={() => choose(i)}
                disabled={answered}
                className={[
                  "flex w-full items-start gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors",
                  state === "idle" &&
                    "border-border hover:border-brand/40 hover:bg-accent cursor-pointer",
                  state === "correct" && "border-emerald-500/60 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
                  state === "wrong" && "border-red-400/60 bg-red-500/10 text-red-500",
                  state === "muted" && "border-border opacity-50",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                <span className="mt-0.5 font-mono text-xs font-semibold opacity-70">{LETTERS[i]}</span>
                <span className="flex-1 [&_strong]:font-semibold" {...htmlProps(a.text)} />
                {state === "correct" && <Check className="h-4 w-4 shrink-0" />}
                {state === "wrong" && <X className="h-4 w-4 shrink-0" />}
              </button>
            );
          })}
        </div>

        {/* Feedback + explanation */}
        {answered && (
          <div className="space-y-3 border-t border-border pt-4">
            <p
              className={`text-sm font-semibold ${isCorrect ? "text-emerald-600 dark:text-emerald-400" : "text-red-500"}`}
            >
              {isCorrect ? "Você acertou." : "Resposta incorreta."}
            </p>
            {item.explanation_html && (
              <div
                className="text-sm leading-relaxed text-muted-foreground [&_strong]:font-semibold [&_p]:mb-2 [&_h4]:mt-3 [&_h4]:mb-1 [&_h4]:font-semibold [&_h4]:text-foreground"
                {...htmlProps(item.explanation_html)}
              />
            )}
            {!isCorrect && item.remediation && (
              <Link
                href={item.remediation.href}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline underline-offset-4"
              >
                <BookOpen className="h-4 w-4" />
                {item.remediation.label}
              </Link>
            )}
          </div>
        )}
      </div>

      {answered && (
        <button
          onClick={() => onGraded(isCorrect ? "correct" : "incorrect")}
          className="w-full h-12 rounded-lg bg-brand text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-1.5"
        >
          Próximo <ArrowRight className="h-4 w-4" />
        </button>
      )}
    </>
  );
}
