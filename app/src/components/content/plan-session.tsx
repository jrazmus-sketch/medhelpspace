"use client";

/**
 * The Meu Plano strip and the "Concluir e voltar ao Meu Plano" action (Karina 2026-12-09).
 *
 * Shown ONLY on an activity opened from Meu Plano (`?plano=`, lib/study-plan/plan-context.ts). Going back first
 * waits for the material's own pending writes (an answer, a card's rating, a lesson's completion) so Meu Plano
 * opens with the progress already recorded; then it navigates to /app/plano, which is read fresh on every visit.
 */
import { useEffect, useState } from "react";
import { usePreviewMode } from "@/providers/preview-mode-provider";
import { useRouter } from "next/navigation";
import { ArrowLeft, CalendarCheck, Check } from "lucide-react";
import { PLAN_HREF, PLAN_LABELS } from "@/lib/study-plan/plan-context";
import { recordLessonCompletion } from "@/actions/lesson-completions";

type BeforeLeave = () => Promise<unknown> | unknown;

function useBackToPlan(beforeLeave?: BeforeLeave) {
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  const go = async () => {
    if (leaving) return;
    setLeaving(true);
    try {
      await beforeLeave?.();
    } catch {
      /* the write is retried by the material itself; never keep the student here */
    }
    router.push(PLAN_HREF);
  };
  return { go, leaving };
}

/** Top strip: what the plan asked for, how much is done, and a way back that keeps the partial progress. */
export function PlanSessionBar({
  progress,
  beforeLeave,
  className = "",
}: {
  /** e.g. "3 de 16 questões programadas respondidas"; null = no counter (a lesson). */
  progress?: string | null;
  beforeLeave?: BeforeLeave;
  className?: string;
}) {
  const { go, leaving } = useBackToPlan(beforeLeave);
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl border border-brand/30 bg-brand/5 px-4 py-2 ${className}`}
      data-testid="plan-session-bar"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        <span className="inline-flex items-center gap-1.5 font-semibold text-brand">
          <CalendarCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
          {PLAN_LABELS.mode}
        </span>
        {progress && <span className="text-muted-foreground tabular-nums">{progress}</span>}
      </div>
      <button
        type="button"
        onClick={go}
        disabled={leaving}
        className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-muted-foreground transition-colors hover:text-brand disabled:opacity-60"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        {PLAN_LABELS.back}
      </button>
    </div>
  );
}

/** The scheduled part is done: the highlighted way back, and (optionally) a separate way to keep studying. */
export function PlanDoneBox({
  message,
  beforeLeave,
  continueLabel,
  onContinue,
  className = "",
}: {
  message: string;
  beforeLeave?: BeforeLeave;
  continueLabel?: string;
  onContinue?: () => void;
  className?: string;
}) {
  const { go, leaving } = useBackToPlan(beforeLeave);
  return (
    <div
      className={`space-y-3 rounded-xl border border-brand/40 bg-brand/5 p-4 ${className}`}
      data-testid="plan-done-box"
      role="status"
    >
      <p className="flex items-start gap-2 text-sm font-medium text-foreground">
        <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
        <span>{message}</span>
      </p>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <button
          type="button"
          onClick={go}
          disabled={leaving}
          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          {PLAN_LABELS.conclude}
        </button>
        {continueLabel && onContinue && (
          <button
            type="button"
            onClick={onContinue}
            className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-foreground transition-colors hover:border-brand/40 hover:text-brand"
          >
            {continueLabel}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * MedVoice lesson opened from Meu Plano. The lesson keeps its ONE completion rule — 95% of the audio played
 * (audio-player-engine.ts → `mhs:lesson-complete` → lesson_completions, written once; replays keep the first
 * record). Opening the page records nothing. This panel only listens for that event for THIS lesson and then
 * shows the conclusion and the way back; going back first makes sure the completion write has gone through
 * (the same idempotent write: an existing record is kept as it is).
 */
export function PlanLessonPanel({
  lessonId,
  pageId,
  lessonTitle,
  initialDone,
}: {
  lessonId: number;
  pageId: number;
  lessonTitle: string;
  initialDone: boolean;
}) {
  const [done, setDone] = useState(initialDone);
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ lessonId: number }>).detail;
      if (detail?.lessonId === lessonId) setDone(true);
    };
    window.addEventListener("mhs:lesson-complete", handler);
    return () => window.removeEventListener("mhs:lesson-complete", handler);
  }, [lessonId]);
  const preview = usePreviewMode();
  // Content preview: nothing is recorded.
  const confirmRecorded = () => (preview ? undefined : done ? recordLessonCompletion(lessonId, pageId) : undefined);
  return (
    <div className="mb-4 space-y-3">
      <PlanSessionBar progress={`MedVoice: ${lessonTitle}`} beforeLeave={confirmRecorded} />
      {done && (
        <PlanDoneBox
          message={
            initialDone
              ? "Aula já concluída e registrada no Meu Plano. Você pode ouvi-la novamente quantas vezes quiser."
              : "Aula concluída e registrada no Meu Plano. Você pode ouvi-la novamente quantas vezes quiser."
          }
          beforeLeave={confirmRecorded}
        />
      )}
    </div>
  );
}
