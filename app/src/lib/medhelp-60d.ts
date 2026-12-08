import "server-only";
import { cookies } from "next/headers";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { USE_MOCK_DATA } from "@/lib/mock-data";
import { VIEWAS_COOKIE, parseViewAs } from "@/lib/viewas";
import type { Cohort } from "@/types/supabase";
import { formatDateKeyBR } from "@/lib/cohort-promotions-shared";
import { getAuthUser, isViewerStaff } from "@/lib/viewer";
import { diffDaysKey, todayKeyBR } from "@/lib/br-date";

export const MEDHELP_60D_MODULE_ID = 1;

export type Medhelp60Access = {
  /** True when the module is open for the current viewing context. */
  unlocked: boolean;
  /** Days remaining until unlock (0 when unlocked, null when access is unknown). */
  daysUntilUnlock: number | null;
  /**
   * Set only for a launch-condition student who was moved onto their next turma
   * (user_cohort_memberships.rolled_over_from_cohort_id) while that turma's 60D is
   * still closed — the gap between the two cycles. Drives the "o restante do
   * conteúdo continua disponível; o próximo MedHelp 60D será liberado em …" notice
   * (Karina, 2026-09-21). `unlockDateLabel` follows the same leak rule as the
   * countdown: withheld until the exam date is confirmed.
   */
  nextCycle: { cohortName: string; unlockDateLabel: string | null } | null;
};

/**
 * Single source of truth for "is MedHelp 60D open for whoever is viewing right
 * now?". Used by the dashboard card, the top-nav item, and the 60D page so the
 * three always agree. View-as aware (mirrors the dashboard):
 *   - view-as "unlocked"   → open (admin previewing the unlocked experience)
 *   - view-as "cohort:X"   → that cohort's real unlock date (realistic preview)
 *   - default ("admin"):
 *       · admin roles       → open (staff have full content access)
 *       · everyone else     → their own active cohort's unlock date
 */
export const get60dAccess = cache(async (): Promise<Medhelp60Access> => {
  if (USE_MOCK_DATA) return { unlocked: true, daysUntilUnlock: 0, nextCycle: null };

  // The view-as cookie is an admin preview tool: it is set only by an admin action, but a member can write any
  // cookie by hand, so it is honoured ONLY for staff. A member's cookie is ignored (their own turma decides).
  const viewas = (await isViewerStaff())
    ? parseViewAs((await cookies()).get(VIEWAS_COOKIE)?.value)
    : ({ type: "admin" } as const);
  if (viewas.type === "unlocked") return { unlocked: true, daysUntilUnlock: 0, nextCycle: null };

  const admin = createAdminClient();
  let cohort: Cohort | null = null;
  let rolledOver = false;

  if (viewas.type === "cohort") {
    const { data } = await admin.from("cohorts").select("*").eq("slug", viewas.slug).single();
    cohort = (data as Cohort) ?? null;
  } else {
    // Same per-request answers as the membership gate (lib/viewer.ts) — no second
    // trip to Supabase Auth or the profile.
    const user = await getAuthUser();
    if (!user) return { unlocked: false, daysUntilUnlock: null, nextCycle: null };

    // Staff see the module open without needing a membership (matches the
    // requireActiveMembership admin bypass). They preview the real member
    // experience with the "Ver como" view-as toggle.
    if (await isViewerStaff()) {
      return { unlocked: true, daysUntilUnlock: 0, nextCycle: null };
    }

    const { data: memberships } = await admin
      .from("user_cohort_memberships")
      .select("rolled_over_from_cohort_id, cohort:cohorts(*)")
      .eq("user_id", user.id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = ((memberships ?? []) as any[]).filter((m) => m.cohort) as {
      rolled_over_from_cohort_id: number | null;
      cohort: Cohort;
    }[];
    const today = new Date().toISOString();
    const row =
      rows.find((m) => m.cohort.membership_starts_at <= today && m.cohort.membership_ends_at >= today) ??
      rows[rows.length - 1] ??
      null;
    cohort = row?.cohort ?? null;
    rolledOver = row?.rolled_over_from_cohort_id != null;
  }

  if (!cohort) return { unlocked: false, daysUntilUnlock: null, nextCycle: null };

  const { data: access } = await admin
    .from("cohort_module_access")
    .select("unlock_date")
    .eq("cohort_id", cohort.id)
    .eq("content_module_id", MEDHELP_60D_MODULE_ID)
    .maybeSingle();
  if (!access) return { unlocked: false, daysUntilUnlock: null, nextCycle: null };

  // The release is a DAY in Brasília (Karina 2026-11-19: correct on the eve, on the day and after). The day comes from
  // the database's br_today() — the same day the content pages' gate (user_has_module_access) uses, so the two never
  // disagree. Comparing the release date with the UTC clock opened the module at 21:00 Brasília time on the eve.
  const { data: dbToday } = await admin.rpc("br_today");
  const today = typeof dbToday === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dbToday) ? dbToday : todayKeyBR();
  const unlockKey = String(access.unlock_date).slice(0, 10);
  const days = Math.max(0, diffDaysKey(today, unlockKey));
  const unlocked = unlockKey <= today;
  // "Already open" is safe to state even on an unconfirmed date — it reveals nothing.
  // The pre-open countdown is what leaks the guessed exam date (unlock = exam - 60),
  // so it's withheld until the exam board actually confirms cohort.test_date.
  const daysUntilUnlock = unlocked || cohort.date_confirmed ? days : null;
  const nextCycle =
    rolledOver && !unlocked
      ? {
          cohortName: cohort.name,
          unlockDateLabel: cohort.date_confirmed
            ? formatDateKeyBR(String(access.unlock_date).slice(0, 10))
            : null,
        }
      : null;
  return { unlocked, daysUntilUnlock, nextCycle };
});
