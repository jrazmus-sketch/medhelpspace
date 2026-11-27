import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { todayKeyBR } from "@/lib/br-date";
import {
  checklistCounts, pickCycle, summarizeAttempts,
  type AttemptRow, type CycleMembership, type D60Cycle, type D60CycleHistory,
} from "./cycle-shared";

// The MedHelp 60D cycle of a student = the turma their membership is on (Revalida Plus, etapa 3 —
// schema-patch-medhelp60-ciclos.sql). Rules and types: cycle-shared.ts (pure).

type Admin = ReturnType<typeof createAdminClient>;

/** The student's current 60D cycle. `cohortId` 0 = no turma (staff previewing). */
export async function getD60Cycle(userId: string, admin: Admin = createAdminClient()): Promise<D60Cycle> {
  const { data } = await admin
    .from("user_cohort_memberships")
    .select("cohort_id, rolled_over_at, rolled_over_from_cohort_id, cohort:cohorts(name, membership_starts_at, membership_ends_at)")
    .eq("user_id", userId);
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

  const [{ data: ticks }, { data: pages }] = await Promise.all([
    admin.from("medhelp60_checks").select("item_key").eq("user_id", userId).eq("cycle_cohort_id", cycle.previous.cohortId),
    admin
      .from("pages")
      .select("id, slug, title")
      .eq("content_module_id", 1)
      .eq("view", "simulados")
      .eq("type", "h5p-quiz")
      .like("slug", "simulado-100q-%"),
  ]);
  const sims = ((pages ?? []) as { id: number; slug: string; title: string }[])
    .map((p) => ({ id: Number(p.id), title: String(p.title), n: Number(String(p.slug).replace("simulado-100q-", "")) }))
    .filter((p) => Number.isInteger(p.n))
    .sort((a, b) => a.n - b.n);

  const simulados: D60CycleHistory["simulados"] = [];
  if (sims.length > 0) {
    const ids = sims.map((s) => s.id);
    const [{ data: counts }, attempts] = await Promise.all([
      admin.from("quiz_page_question_counts").select("page_id, question_count").in("page_id", ids),
      // Paginated: one student can pass the 1000-row cap on 100-question simulados.
      (async () => {
        const out: AttemptRow[] = [];
        for (let from = 0; ; from += 1000) {
          const { data, error } = await admin
            .from("quiz_attempts")
            .select("page_id, question_id, is_correct, created_at")
            .eq("user_id", userId)
            .in("page_id", ids)
            .lt("created_at", cycle.previous!.endedAt)
            .order("id")
            .range(from, from + 999);
          if (error) throw error;
          out.push(...((data ?? []) as AttemptRow[]));
          if ((data ?? []).length < 1000) return out;
        }
      })(),
    ]);
    const totals = new Map((counts ?? []).map((c) => [Number(c.page_id), Number(c.question_count)]));
    const done = summarizeAttempts(attempts, null, cycle.previous.endedAt);
    for (const s of sims) {
      const d = done.get(s.id);
      if (d) simulados.push({ title: s.title, answered: d.answered, correct: d.correct, total: totals.get(s.id) ?? d.answered });
    }
  }

  return {
    cohortName: cycle.previous.cohortName,
    checklist: checklistCounts((ticks ?? []).map((t) => String(t.item_key))),
    simulados,
  };
}
