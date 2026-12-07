"use client";

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { concludeFormulaReview, concludeMemorecardReview } from "@/actions/review-mode";
import {
  REVIEW_HREF,
  REVIEW_LABELS,
  canConclude,
  initialReviewState,
  stateAfterConclude,
  type RereadKind,
  type ReviewSessionInfo,
  type ReviewUiState,
} from "@/lib/review/review-mode";

// "Modo revisão" controls shared by the MemoreCards viewer and the Fórmula MedHelp footer (Karina 2026-12-04).
// Rules in lib/review/review-mode.ts; the write in actions/review-mode.ts.

/**
 * Discreet marker: "Modo revisão" + "Voltar à revisão". `href` = where "Voltar à revisão" goes: the Revisão page
 * (default), or the question session the student left to read a Resumo.
 */
export function ReviewModeBar({
  className = "",
  href = REVIEW_HREF,
}: {
  className?: string;
  href?: string;
}) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 ${className}`}
    >
      <span className="bg-brand-muted text-brand inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold">
        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
        {REVIEW_LABELS.mode}
      </span>
      <Link
        href={href}
        className="text-muted-foreground hover:text-brand inline-flex min-h-11 items-center gap-1 text-sm font-medium transition-colors"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        {REVIEW_LABELS.back}
      </Link>
    </div>
  );
}

/**
 * The state of one review session. `conclude()` sends ONE request: a second click while it is out, or after it
 * answered, does nothing (canConclude).
 */
export function useConcludeReview(kind: RereadKind, info: ReviewSessionInfo) {
  const [state, setState] = useState<ReviewUiState>(() => initialReviewState(info));
  // Closed while a request is out and for good once it answered; reopened only by an error (= canConclude).
  const closed = useRef(!canConclude(initialReviewState(info)));

  const conclude = useCallback(async () => {
    if (closed.current) return;
    closed.current = true;
    setState({ status: "saving" });
    const action =
      kind === "memorecard" ? concludeMemorecardReview : concludeFormulaReview;
    const result = await action(info.pageId).catch(() => null);
    const next = stateAfterConclude(result, info);
    closed.current = !canConclude(next);
    setState(next);
  }, [kind, info]);

  return { state, conclude };
}

const PRIMARY =
  "inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg bg-brand px-4 text-sm font-semibold " +
  "text-brand-fg transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-60 sm:w-auto";
const SECONDARY =
  "inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg border border-border px-4 text-sm " +
  "font-medium text-foreground transition-colors hover:border-brand/40 hover:text-brand sm:w-auto";

/** "Concluir revisão" — the only control that records the review. */
export function ConcludeReviewButton({
  state,
  onConclude,
  className = "",
}: {
  state: ReviewUiState;
  onConclude: () => void;
  className?: string;
}) {
  const saving = state.status === "saving";
  return (
    <div className={`flex flex-col items-stretch gap-1.5 sm:items-end ${className}`}>
      <button type="button" onClick={onConclude} disabled={saving} className={PRIMARY}>
        {saving ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        ) : (
          <Check className="h-4 w-4" aria-hidden="true" />
        )}
        {REVIEW_LABELS.conclude}
      </button>
      {state.status === "error" && (
        <p
          role="alert"
          className="text-center text-xs text-red-600 sm:text-right dark:text-red-400"
        >
          Não foi possível registrar a revisão. Tente de novo.
        </p>
      )}
    </div>
  );
}

/** After "Concluir revisão": "Próxima revisão" / "Voltar à revisão", or the all-done confirmation. */
export function ReviewDonePanel({
  kind,
  state,
  reopen,
}: {
  kind: RereadKind;
  state: Extract<ReviewUiState, { status: "done" }>;
  /** Optional: reopen the same content in normal study mode (shown when there was nothing to record). */
  reopen?: { href: string; label: string } | null;
}) {
  const allDone = state.next == null;
  return (
    <div
      role="status"
      className="bg-surface-1 flex flex-col items-center gap-4 rounded-[var(--radius)] px-5 py-8 text-center ring-1 ring-[var(--surface-2)] sm:px-8"
    >
      <CheckCircle2
        size={40}
        strokeWidth={1.6}
        className="text-brand"
        aria-hidden="true"
      />
      <div className="max-w-prose">
        <h2 className="text-foreground text-lg font-semibold">
          {state.recorded ? REVIEW_LABELS.concluded : REVIEW_LABELS.notPending}
        </h2>
        {allDone ? (
          <p className="text-muted-foreground mt-1 text-sm">
            {REVIEW_LABELS.allDone[kind]}
          </p>
        ) : (
          <p className="text-muted-foreground mt-1 text-sm">
            {state.remaining === 1
              ? "Falta 1 revisão"
              : `Faltam ${state.remaining} revisões`}{" "}
            · próxima:{" "}
            <span className="text-foreground font-medium">{state.next!.title}</span>
          </p>
        )}
      </div>
      <div className="flex w-full max-w-sm flex-col gap-2.5 sm:max-w-none sm:flex-row sm:justify-center">
        {state.next && (
          <Link href={state.next.href} className={PRIMARY}>
            {REVIEW_LABELS.next}
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        )}
        <Link href={REVIEW_HREF} className={state.next ? SECONDARY : PRIMARY}>
          {REVIEW_LABELS.back}
        </Link>
      </div>
      {!state.recorded && reopen && (
        <Link
          href={reopen.href}
          className="text-muted-foreground hover:text-brand inline-flex min-h-11 items-center text-sm underline-offset-4 hover:underline"
        >
          {reopen.label}
        </Link>
      )}
    </div>
  );
}
