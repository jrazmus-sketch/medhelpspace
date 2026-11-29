// The "condição especial de lançamento" (cohort_promotions) in the admin — rules only. Pure and
// client-safe. Whoever buys the turma inside the window is moved to the destination turma when
// the first one closes (schema-patch-cohort-promotions.sql). What was SOLD is never rewritten:
// once an order carries a condition, its two turmas are fixed and it can only be ended, not deleted.

export type LaunchCondition = {
  id: number;
  cohort_id: number;
  rollover_to_cohort_id: number;
  starts_at: string;
  /** EXCLUSIVE end. */
  ends_at: string;
  blocks_coupons: boolean;
  active: boolean;
  notes: string | null;
};

export type LaunchTurma = { id: number; name: string; active: boolean; archived_at: string | null; test_date: string | null };

export type LaunchInput = {
  cohort_id: number;
  rollover_to_cohort_id: number;
  starts_at: string | null;
  ends_at: string | null;
  blocks_coupons: boolean;
  notes: string;
};

export type LaunchProblem =
  | "WINDOW" | "SAME_TURMA" | "TURMA_NOT_LIVE" | "DESTINATION_NOT_LIVE" | "DESTINATION_NOT_LATER" | "OVERLAP" | "TURMAS_LOCKED";

export function launchState(c: Pick<LaunchCondition, "starts_at" | "ends_at" | "active">, nowMs: number): "ended" | "scheduled" | "running" | "over" {
  if (!c.active) return "ended";
  if (nowMs < Date.parse(c.starts_at)) return "scheduled";
  return nowMs < Date.parse(c.ends_at) ? "running" : "over";
}

/**
 * What stops a condition from being saved. `existing` = the row being edited (null = a new one);
 * `sold` = an order or a membership already carries it; `others` = every other condition.
 */
export function launchProblems(
  input: LaunchInput,
  turmas: readonly LaunchTurma[],
  others: readonly LaunchCondition[],
  existing: LaunchCondition | null,
  sold: boolean,
): LaunchProblem[] {
  const out = new Set<LaunchProblem>();
  const s = input.starts_at ? Date.parse(input.starts_at) : NaN;
  const e = input.ends_at ? Date.parse(input.ends_at) : NaN;
  if (Number.isNaN(s) || Number.isNaN(e) || e <= s) out.add("WINDOW");
  if (input.cohort_id === input.rollover_to_cohort_id) out.add("SAME_TURMA");
  const first = turmas.find((t) => t.id === input.cohort_id);
  const dest = turmas.find((t) => t.id === input.rollover_to_cohort_id);
  const live = (t: LaunchTurma | undefined) => !!t && t.active && t.archived_at == null;
  if (!live(first)) out.add("TURMA_NOT_LIVE");
  if (!live(dest)) out.add("DESTINATION_NOT_LIVE");
  // The buyer is moved FORWARD: the destination's exam is after the first turma's.
  if (first?.test_date && dest?.test_date && dest.test_date <= first.test_date) out.add("DESTINATION_NOT_LATER");
  if (existing && sold && (existing.cohort_id !== input.cohort_id || existing.rollover_to_cohort_id !== input.rollover_to_cohort_id)) {
    out.add("TURMAS_LOCKED");
  }
  // One condition at a time per turma: the store shows one banner and an order keeps one promise.
  if (!Number.isNaN(s) && !Number.isNaN(e)) {
    for (const o of others) {
      if (!o.active || o.id === existing?.id || o.cohort_id !== input.cohort_id) continue;
      if (s < Date.parse(o.ends_at) && Date.parse(o.starts_at) < e) out.add("OVERLAP");
    }
  }
  return [...out];
}

/** Can a condition that was ended be switched back on? Only if it would not overlap another one. */
export function canReactivate(c: LaunchCondition, others: readonly LaunchCondition[]): boolean {
  const s = Date.parse(c.starts_at);
  const e = Date.parse(c.ends_at);
  return !others.some((o) => o.active && o.id !== c.id && o.cohort_id === c.cohort_id && s < Date.parse(o.ends_at) && Date.parse(o.starts_at) < e);
}

/** What the admin form sends (a "use server" file may export only async functions, so the type lives here). */
export type LaunchForm = {
  cohort_id: number;
  rollover_to_cohort_id: number;
  /** Brasília wall clock, "2027-01-05T00:00". */
  starts_local: string;
  /** Brasília wall clock of the EXCLUSIVE end. */
  ends_local: string;
  blocks_coupons: boolean;
  notes: string;
};

