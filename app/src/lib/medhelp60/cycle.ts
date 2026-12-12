import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { todayKeyBR } from "@/lib/br-date";
import {
  checklistCounts, pickCycle, recordedChecklist, recordedSimulados,
  type CycleMembership, type D60Cycle, type D60CycleHistory, type RecordedChecklist, type RecordedSimulado,
} from "./cycle-shared";

// The MedHelp 60D cycle of a student = the turma their membership is on (Revalida Plus, etapa 3 —
// schema-patch-medhelp60-ciclos.sql). Rules and types: cycle-shared.ts (pure).

type Admin = ReturnType<typeof createAdminClient>;

/** The student's current 60D cycle. `cohortId` 0 = no turma (staff previewing). */
export async function getD60Cycle(userId: string, admin: Admin = createAdminClient()): Promise<D60Cycle> {
  const { data } = await admin
    .from("user_cohort_memberships")
    .select("cohort_id, rolled_over_at, rolled_over_from_cohort_id, cohort:cohorts(name, membership_starts_at, membership_ends_at)")
    .eq("user_id", userId)
    .not("access_level", "is", null); // an enrollment without an access level is no enrollment (Etapa 2)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows: CycleMembership[] = ((data ?? []) as any[]).map((m) => {
    const c = Array.isArray(m.cohort) ? m.cohort[0] : m.cohort;
    return {
      cohortId: Number(m.cohort_id),
      cohortName: (c?.name as string | undefined) ?? "",
      startsAt: (c?.membership_starts_at as string | undefined) ?? null,
      endsAt: (c?.membership_ends_at as string | undefined) ?? null,
      rolledOverAt: (m.rolled_over_at as string | null) ?? null,
      rolledOverFromCohortId: m.rolled_over_from_cohort_id == null ? null : Number(m.rolled_over_from_cohort_id),
    };
  });
  const cycle = pickCycle(rows, new Date().toISOString());
  if (cycle.previous) {
    const { data: prev } = await admin.from("cohorts").select("name").eq("id", cycle.previous.cohortId).maybeSingle();
    cycle.previous.cohortName = (prev?.name as string | undefined) ?? "";
  }
  return cycle;
}

/**
 * True while a student who already PASSED to their next edition has the MedHelp 60D of that
 * edition still closed — the gap between the two cycles. The 60D re-reads (Fórmula MedHelp,
 * MemoreCards) are not offered then: they open a module the student cannot enter. They come back
 * by themselves when the second cycle opens. For every other student this is always false.
 */
export async function d60RereadsPaused(userId: string, admin: Admin = createAdminClient()): Promise<boolean> {
  const cycle = await getD60Cycle(userId, admin);
  if (!cycle.previous || cycle.cohortId === 0) return false;
  const { data } = await admin
    .from("cohort_module_access")
    .select("unlock_date")
    .eq("cohort_id", cycle.cohortId)
    .eq("content_module_id", 1)
    .maybeSingle();
  if (!data?.unlock_date) return true;
  return String(data.unlock_date).slice(0, 10) > todayKeyBR();
}

/**
 * The record of the student's PREVIOUS MedHelp 60D cycle (a Revalida Plus student after the
 * passage), or null. Read-only: the first cycle's ticks and answers are exactly as they were left.
 */
export async function loadPreviousD60Cycle(
  userId: string,
  admin: Admin = createAdminClient(),
): Promise<D60CycleHistory | null> {
  const cycle = await getD60Cycle(userId, admin);
  if (!cycle.previous) return null;

  // The Simulados 100Q of that cycle come from the record written at each answer
  // (medhelp60_simulado_results) — never recalculated from today's questions, so a simulado
  // edited or wholly replaced afterwards leaves this exactly as the student left it.
  const [{ data: ticks }, { data: results }, { data: closed }] = await Promise.all([
    admin.from("medhelp60_checks").select("item_key").eq("user_id", userId).eq("cycle_cohort_id", cycle.previous.cohortId),
    admin
      .from("medhelp60_simulado_results")
      .select("simulado_number, title, total_questions, answered, correct, annulled, first_answer_at, frozen_at")
      .eq("user_id", userId)
      .eq("cycle_cohort_id", cycle.previous.cohortId),
    // The checklist as consolidated at the passage ("X de Y itens"): the edition's totals of THAT moment.
    admin
      .from("medhelp60_cycle_totals")
      .select("formula_ticked, formula_total, memore_ticked, memore_total, simulados_ticked, simulados_total, correcoes_ticked, correcoes_total")
      .eq("user_id", userId)
      .eq("cycle_cohort_id", cycle.previous.cohortId)
      .maybeSingle(),
  ]);
  const simulados = recordedSimulados((results ?? []) as RecordedSimulado[]);

  return {
    cohortName: cycle.previous.cohortName,
    // A cycle closed before the record existed has no totals: the ticks alone are shown.
    ...(closed
      ? recordedChecklist(closed as RecordedChecklist)
      : { checklist: checklistCounts((ticks ?? []).map((t) => String(t.item_key))), checklistTotals: null }),
    simulados,
  };
}
