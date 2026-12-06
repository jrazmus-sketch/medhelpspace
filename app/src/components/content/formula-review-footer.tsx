"use client";

import Link from "next/link";
import {
  ConcludeReviewButton,
  ReviewDonePanel,
  useConcludeReview,
} from "./review-mode";
import {
  REVIEW_HREF,
  REVIEW_LABELS,
  type ReviewSessionInfo,
} from "@/lib/review/review-mode";

// Footer of a Fórmula MedHelp page in REVIEW MODE (opened from the Revisão page, Karina 2026-12-06): the SAME
// page, with the review controls instead of the study ones —
//     [ Concluir revisão ]      the only control that records the re-read
//     [ ← Voltar à revisão ]
// and, once concluded, the confirmation with "Próxima revisão" / "Voltar à revisão".
//
// There is NO "Concluir leitura", NO "Quero revisar" and NO "Próximo tópico" here: the page is already in the
// student's spaced review, so none of them applies. Hiding them changes nothing stored — the choice (the
// `review_schedule` row), the schedule and the lesson completion stay exactly as they were; the page rendered
// without `?revisao=1` (Estudar, MedHelp 60D, Meu Plano) shows the study footer, `PageCompleteFooter`, untouched.
//
// Nothing here runs by itself: reaching the end of the page does not record the re-read (the study footer's
// IntersectionObserver is not mounted in this mode). Rules: lib/review/review-mode.ts; write: actions/review-mode.ts.

const BACK =
  "inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-border px-4 py-3 text-sm " +
  "font-medium text-foreground transition-colors hover:border-brand/40 hover:text-brand sm:w-auto";

export function FormulaReviewFooter({
  pageId,
  session,
}: {
  pageId: number;
  session: ReviewSessionInfo;
}) {
  const { state, conclude } = useConcludeReview("formula", session);

  if (state.status === "done") {
    return (
      <div className="border-border mt-10 border-t pt-6">
        <ReviewDonePanel kind="formula" state={state} />
      </div>
    );
  }

  return (
    <div
      data-review-footer={pageId}
      className="border-border mt-10 flex w-full flex-col items-stretch gap-3 border-t pt-6 sm:flex-row sm:flex-wrap sm:items-start sm:justify-end"
    >
      <ConcludeReviewButton state={state} onConclude={() => void conclude()} />
      <Link href={REVIEW_HREF} className={BACK}>
        ← {REVIEW_LABELS.back}
      </Link>
    </div>
  );
}
