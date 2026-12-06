// "Modo revisão" (Karina 2026-12-04, follow-up 05/12) — the pure rules, client-safe and testable without Next.
//
// A MemoreCards theme or a Fórmula MedHelp page opened FROM the Revisão page is a review session, not a study
// session. The Revisão links carry `?revisao=1`; with it:
//   · the theme/page shows a discreet "Modo revisão" marker and "Voltar à revisão";
//   · the last card of the theme (or the end of the Fórmula page) offers "Concluir revisão" instead of "Próximo
//     tema" / "Próximo tópico" — the student is never sent to new content of the specialty;
//   · ONLY the click on "Concluir revisão" records the review (reaching the last card / the footer does not):
//     an interrupted review stays pending;
//   · after it: "Próxima revisão" (the next item of the student's REVIEW list, across specialties) or "Voltar à
//     revisão"; when nothing is left, a confirmation that the reviews are done.
// Without the parameter (Estudar menu, 60D, Meu Plano) everything stays exactly as before.

/** The query parameter that carries the review context. */
export const REVIEW_PARAM = "revisao";

/** The Revisão page. */
export const REVIEW_HREF = "/app/revisao";

/** Her wording for the review controls. */
export const REVIEW_LABELS = {
  mode: "Modo revisão",
  back: "Voltar à revisão",
  conclude: "Concluir revisão",
  next: "Próxima revisão",
  concluded: "Revisão concluída",
  notPending: "Este conteúdo não tem revisão pendente hoje.",
  allDone: {
    memorecard: "Você concluiu todas as revisões de MemoreCards pendentes.",
    formula: "Você concluiu todas as releituras do Fórmula MedHelp pendentes.",
  },
} as const;

export type RereadKind = "memorecard" | "formula";

/** Adds the review context to a link (keeps any query it already has). */
export function withReviewParam(href: string): string {
  const [path, hash] = href.split("#");
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}${REVIEW_PARAM}=1${hash != null ? `#${hash}` : ""}`;
}

/** Whether a search-param value turns the review mode on (only the exact `1`). */
export function isReviewParam(value: string | string[] | undefined | null): boolean {
  const v = Array.isArray(value) ? value[0] : value;
  return v === "1";
}

/** One pending re-read on the Revisão page. `due` = BR day key of its due date. */
export type RereadQueueItem = {
  pageId: number;
  title: string;
  href: string;
  due: string;
};

/** A link to another review item. */
export type ReviewLink = { title: string; href: string };

/**
 * The order of the Revisão list — and therefore of "Próxima revisão": the oldest due date first, then the title
 * as a Brazilian reader sorts it, then the id (a stable tie-break). Across specialties.
 */
export function orderRereadQueue<
  T extends { pageId: number; title: string; due: string },
>(items: T[]): T[] {
  return [...items].sort(
    (a, b) =>
      (a.due < b.due ? -1 : a.due > b.due ? 1 : 0) ||
      a.title.localeCompare(b.title, "pt-BR", { sensitivity: "base" }) ||
      a.pageId - b.pageId,
  );
}

/**
 * The next review after `pageId` in the (ordered) queue: the item that follows it; past the end, the first item
 * still pending that is not this one (the ones the student skipped). When `pageId` is not in the queue, the first
 * item. Null when nothing else is pending.
 */
export function nextReview<T extends { pageId: number }>(
  queue: T[],
  pageId: number,
): T | null {
  const i = queue.findIndex((q) => q.pageId === pageId);
  if (i < 0) return queue[0] ?? null;
  return queue[i + 1] ?? queue.find((q) => q.pageId !== pageId) ?? null;
}

/** How many reviews are left once `pageId` is done. */
export function remainingAfter(queue: { pageId: number }[], pageId: number): number {
  return queue.filter((q) => q.pageId !== pageId).length;
}

/** What the review page shows on load (also what the conclude action answers). */
export type ReviewSessionInfo = {
  pageId: number;
  pending: boolean;
  next: ReviewLink | null;
  remaining: number;
};

/** Builds the session info from the student's current queue. */
export function reviewSessionFrom(
  queue: RereadQueueItem[],
  pageId: number,
): ReviewSessionInfo {
  const next = nextReview(queue, pageId);
  return {
    pageId,
    pending: queue.some((q) => q.pageId === pageId),
    next: next ? { title: next.title, href: next.href } : null,
    remaining: remainingAfter(queue, pageId),
  };
}

/**
 * The forward control of the MemoreCards viewer.
 *   · review mode, last card of the theme → "concluir-revisao" (never "Próximo tema");
 *   · study mode, last card of a theme that is not the last → "proximo-tema" (unchanged);
 *   · otherwise → "proximo".
 */
export type MemorecardForward = "proximo" | "proximo-tema" | "concluir-revisao";

export function memorecardForward(args: {
  reviewMode: boolean;
  isLastCardOfTheme: boolean;
  isLastTheme: boolean;
}): MemorecardForward {
  if (args.reviewMode && args.isLastCardOfTheme) return "concluir-revisao";
  if (args.isLastCardOfTheme && !args.isLastTheme) return "proximo-tema";
  return "proximo";
}

/**
 * Whether REACHING the end (the last card of a theme, the footer of a Fórmula page) records the re-read by itself.
 * Only outside the review mode (normal study keeps its rule); inside it only the explicit click does.
 */
export function reachingEndCompletes(reviewMode: boolean): boolean {
  return !reviewMode;
}

// ── The "Concluir revisão" button: one request, never two ────────────────────────────────────────────────────────

export type ConcludeResult =
  | { ok: true; recorded: boolean; next: ReviewLink | null; remaining: number }
  | { ok: false; reason: "auth" | "invalid" | "not_pending" | "error" };

export type ReviewUiState =
  | { status: "pending" }
  | { status: "saving" }
  | { status: "done"; recorded: boolean; next: ReviewLink | null; remaining: number }
  | { status: "error" };

/** Initial state from what the page read. */
export function initialReviewState(info: ReviewSessionInfo): ReviewUiState {
  return info.pending
    ? { status: "pending" }
    : { status: "done", recorded: false, next: info.next, remaining: info.remaining };
}

/** A click sends the request only from "pending" (or after an error) — never while one is out, never twice. */
export function canConclude(state: ReviewUiState): boolean {
  return state.status === "pending" || state.status === "error";
}

/** The state after the server answered. */
export function stateAfterConclude(
  result: ConcludeResult | null,
  fallback: ReviewSessionInfo,
): ReviewUiState {
  if (!result) return { status: "error" };
  if (result.ok)
    return {
      status: "done",
      recorded: result.recorded,
      next: result.next,
      remaining: result.remaining,
    };
  // Removed meanwhile ("Já domino isto" in another tab, or already concluded): nothing to record.
  if (result.reason === "not_pending")
    return {
      status: "done",
      recorded: false,
      next: fallback.next,
      remaining: fallback.remaining,
    };
  return { status: "error" };
}
