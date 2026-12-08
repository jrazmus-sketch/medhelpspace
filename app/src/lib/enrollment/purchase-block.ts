// One student, one enrollment (Karina 2026-11-26, answer to the etapa 2 report).
//
// A student who holds an enrollment IN FORCE cannot contract another turma through the
// checkout: the page says so and points to the support, and the charge route and the payment
// finalizer refuse it too, so neither a second concurrent membership nor a second charge can
// come out of it. Upgrades stay administrative (Membros → "Fazer upgrade para …").
//
// "In force" = the turma's access period has not ended, OR a passage to another turma is
// programmed (Revalida Plus second edition, launch condition). A student whose access ended
// and who has no passage programmed buys again normally.
//
// Pure and client-safe: no imports. The three callers read the rows themselves.

export type EnrollmentRow = {
  cohort_id: number;
  rollover_to_cohort_id: number | null;
  /** The membership's turma. Missing = treated as in force (never open a door on a failed read). */
  cohort: { name?: string | null; membership_ends_at: string | null; test_date?: string | null } | null;
  /** MedHelp 60D independente (Etapa 1): its access ends on the exam day or the administrative extension. */
  access_level?: string | null;
  access_extended_until?: string | null;
};

/** The Brasília day of an instant (UTC−3, no daylight saving time). */
const brDayOf = (iso: string) => new Date(new Date(iso).getTime() - 3 * 3600_000).toISOString().slice(0, 10);

/** Is this enrollment still in force at `nowIso`? */
export function enrollmentInForce(row: EnrollmentRow, nowIso: string): boolean {
  if (row.rollover_to_cohort_id != null) return true;
  if (row.access_level === "medhelp_60d") {
    // The same end the access rule uses (medhelp60_membership_is_open): the later of the exam day and the
    // extension, inclusive, in Brasília. Unknown exam date = in force.
    const exam = row.cohort?.test_date ? String(row.cohort.test_date).slice(0, 10) : null;
    if (!exam) return true;
    const ext = row.access_extended_until ? String(row.access_extended_until).slice(0, 10) : null;
    const end = ext && ext > exam ? ext : exam;
    return brDayOf(nowIso) <= end;
  }
  const endsAt = row.cohort?.membership_ends_at;
  if (!endsAt) return true;
  return new Date(endsAt).getTime() >= new Date(nowIso).getTime();
}

/**
 * The enrollment that stops the student from buying `targetCohortId`, or null when the
 * purchase may go on. An enrollment in the target turma itself, or one that will pass to
 * it, is the older "você já tem acesso" case — the callers answer that one first.
 */
export function enrollmentBlockingPurchase<T extends EnrollmentRow>(
  rows: readonly T[] | null | undefined,
  targetCohortId: number,
  nowIso: string,
): T | null {
  for (const row of rows ?? []) {
    if (row.cohort_id === targetCohortId) continue;
    if (row.rollover_to_cohort_id === targetCohortId) continue;
    if (enrollmentInForce(row, nowIso)) return row;
  }
  return null;
}

export const ENROLLED_ELSEWHERE_MESSAGE =
  "Você já tem uma matrícula vigente. Para contratar outra turma, fale com o suporte.";
