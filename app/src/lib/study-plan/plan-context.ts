/**
 * Meu Plano → material → back to Meu Plano (Karina 2026-12-09, "URGENTE — Correções na navegação do Meu Plano").
 *
 * An activity opened FROM Meu Plano carries `?plano=<N>`, where N is what the plan scheduled for today
 * (questions or cards; 1 for a MedVoice lesson or a Revalida Up). The material page then shows how much of the
 * scheduled part is done and, once it is, the "Concluir e voltar ao Meu Plano" button. Any other way in (the Estudar
 * menu, a hub, a search result) has no `plano` parameter, so the page is exactly as before.
 *
 * Nothing here decides what counts as done for the plan: each material keeps its own completion rule (an answered
 * question, a card's first answer, 95% of an audio, the last Revalida Up slide). This only carries the context.
 */

export const PLAN_PARAM = "plano";
export const PLAN_HREF = "/app/plano";

export const PLAN_LABELS = {
  /** Karina's wording, verbatim. */
  conclude: "Concluir e voltar ao Meu Plano",
  back: "Voltar ao Meu Plano",
  mode: "Atividade do Meu Plano",
  continueQuestions: "Continuar respondendo além da programação",
  continueCards: "Continuar estudando além da programação",
} as const;

/** Largest scheduled amount accepted from the address (a day never schedules more than this of one material). */
const MAX_UNITS = 999;

/** `?plano=` value → the scheduled amount, or null when absent / not a positive whole number. */
export function parsePlanParam(value: string | string[] | undefined | null): number | null {
  const v = Array.isArray(value) ? value[0] : value;
  if (v == null || !/^\d{1,4}$/.test(v)) return null;
  const n = Number(v);
  return n >= 1 && n <= MAX_UNITS ? n : null;
}

/** Adds `plano=<units>` to an activity link, before any `#fragment`, keeping its own query. */
export function withPlanContext(href: string, units: number): string {
  const n = Math.min(MAX_UNITS, Math.max(1, Math.round(Number.isFinite(units) ? units : 1)));
  const hashAt = href.indexOf("#");
  const path = hashAt >= 0 ? href.slice(0, hashAt) : href;
  const hash = hashAt >= 0 ? href.slice(hashAt) : "";
  return `${path}${path.includes("?") ? "&" : "?"}${PLAN_PARAM}=${n}${hash}`;
}

/** What the plan link carries for one activity: questions / cards scheduled today; 1 for a whole lesson. */
export function planUnitsOf(item: { kind: string; units?: number }): number {
  if (item.kind === "quiz" || item.kind === "flashcards") return Math.max(1, Math.round(item.units ?? 1));
  return 1;
}

/** The scheduled part is done: as many answered in this visit as were scheduled (or everything there was). */
export function planTargetReached(doneInVisit: number, target: number, available: number): boolean {
  const goal = Math.max(1, Math.min(target, available));
  return available > 0 && doneInVisit >= goal;
}

/**
 * A MedVoice lesson's address. The lesson page selects its lesson with `?s=` — a `#section-<id>` fragment was
 * ignored and the page opened its FIRST lesson (Karina 2026-12-09, item 4: Ética Médica scheduled, Atenção ao
 * Idoso opened).
 */
export function lessonHref(pageLink: string, lessonId: number): string {
  return `${pageLink}?s=${lessonId}`;
}

/**
 * Plan visit of a question set: the questions this student has NOT answered yet come first, then the ones whose
 * last answer was wrong, then the rest — each block in its stored order. The plan's "N programadas para hoje" are
 * the unanswered ones (or, everything answered below 70%, the wrong ones), so the scheduled part is what the
 * student meets first. Nothing is hidden: every question of the set stays in the list.
 */
export function orderForPlanVisit<T extends { id: number }>(
  questions: T[],
  latestCorrect: ReadonlyMap<number, boolean | null>, // null = annulled answer: answered, not wrong
): T[] {
  const rank = (q: T) => (!latestCorrect.has(q.id) ? 0 : latestCorrect.get(q.id) === false ? 1 : 2);
  return questions
    .map((q, i) => ({ q, i, r: rank(q) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.q);
}
