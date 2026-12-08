import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAuthUser } from "@/lib/viewer";
import { getViewerAccess } from "@/lib/access/viewer-access";
import { get60dAccess, MEDHELP_60D_MODULE_ID } from "@/lib/medhelp-60d";
import { defaultPrefs } from "@/lib/study-plan/derive";
import { todayKeyBR } from "@/lib/br-date";
import { loadD60, type D60Loaded } from "./cronograma-server";
import type { AvailabilityPrefs } from "@/app/app/plano/availability-editor";

// MedHelp 60D independente, Etapa 4: everything the 60D-only student's home and 60D page need, read once per request.
// Runs only for a viewer whose scope is 'medhelp60' (the pages decide that before calling). It reads their own turma
// (the cohort of their open 'medhelp_60d' enrollment), the opening date, their availability and — only when the
// intensivo is open — the schedule that already exists (loadD60). Nothing here writes.

export type IntensivoContext = {
  /** First name for the greeting. */
  firstName: string;
  /** The edition = the turma the student is enrolled in. Null for a staff preview without a turma. */
  cohortName: string | null;
  /** Exam day (Brasília day key) and whether the exam board confirmed it. */
  examKey: string | null;
  examConfirmed: boolean;
  /** The opening: the day the MedHelp 60D opens (exam − 60 days). */
  unlockKey: string | null;
  /** True when the intensivo is open for this viewer (single source of truth: get60dAccess). */
  opened: boolean;
  /** Last day of access of the enrollment. */
  accessEndsOn: string | null;
  /** The day the enrollment was made. */
  joinedOn: string | null;
  todayKey: string;
  /** Staff previewing "como aluno do MedHelp 60D": no enrollment of their own. */
  staffPreview: boolean;
  /** Availability for the editor (the same storage as Meu Plano: study_plans). */
  availability: AvailabilityPrefs;
  /** The schedule with the student's ticks and availability. Null while the intensivo is closed or no exam date is known. */
  d60: D60Loaded | null;
};

type CohortRow = { id: number; name: string; test_date: string | null; date_confirmed: boolean };

const key10 = (v: unknown): string | null => (v == null ? null : String(v).slice(0, 10));

export async function loadIntensivoContext(): Promise<IntensivoContext> {
  const admin = createAdminClient();
  const todayKey = todayKeyBR();
  const [user, access, { enrollments }] = await Promise.all([getAuthUser(), get60dAccess(), getViewerAccess()]);

  // The enrollment shown: the same pick get60dAccess makes (an open one whose 60D is open, then any open one, then the last).
  const pick =
    enrollments.find((e) => e.isOpen && e.medhelp60Open) ??
    enrollments.find((e) => e.isOpen) ??
    enrollments[enrollments.length - 1] ??
    null;
  const staffPreview = !pick || pick.cohortId === 0;

  let firstName = "";
  let joinedOn: string | null = null;
  if (user) {
    const { data: profile } = await admin.from("profiles").select("display_name").eq("id", user.id).maybeSingle();
    firstName = String((profile?.display_name as string | null) ?? "").trim().split(/\s+/)[0] ?? "";
    if (!staffPreview && pick) {
      const { data: m } = await admin.from("user_cohort_memberships").select("joined_at")
        .eq("user_id", user.id).eq("cohort_id", pick.cohortId).maybeSingle();
      joinedOn = key10(m?.joined_at);
    }
  }

  // The turma: the student's own; for a staff preview, the next one ahead (the schedule's own preview rule).
  let cohort: CohortRow | null = null;
  if (!staffPreview && pick) {
    const { data } = await admin.from("cohorts").select("id, name, test_date, date_confirmed").eq("id", pick.cohortId).maybeSingle();
    cohort = (data as CohortRow | null) ?? null;
  } else {
    const { data } = await admin.from("cohorts").select("id, name, test_date, date_confirmed")
      .eq("active", true).gt("test_date", todayKey).order("test_date").limit(1).maybeSingle();
    cohort = (data as CohortRow | null) ?? null;
  }

  // The opening day: the database's answer for the enrollment, else the turma's module access row.
  let unlockKey = !staffPreview ? pick?.medhelp60UnlockDate ?? null : null;
  if (!unlockKey && cohort) {
    const { data } = await admin.from("cohort_module_access").select("unlock_date")
      .eq("cohort_id", cohort.id).eq("content_module_id", MEDHELP_60D_MODULE_ID).maybeSingle();
    unlockKey = key10(data?.unlock_date);
  }

  // Availability: the very rows Meu Plano reads and writes (study_plans). Defaults as Meu Plano has them.
  // A staff preview counts the schedule back from the same turma it names above (the next one ahead), never from the
  // staff member's own enrollment — so the edition, the exam date and the weeks shown belong to one turma.
  const d60 = access.unlocked && user ? await loadD60(user.id, admin, { staffPreviewAs60d: staffPreview }).catch(() => null) : null;
  const defaults = defaultPrefs();
  let available_days = defaults.available_days;
  let recurring_off_days = defaults.recurring_off_days;
  if (user) {
    const { data: plan } = await admin.from("study_plans").select("available_days, recurring_off_days")
      .eq("user_id", user.id).maybeSingle();
    if (plan) {
      available_days = plan.available_days ?? available_days;
      recurring_off_days = plan.recurring_off_days ?? recurring_off_days;
    }
  }

  return {
    firstName,
    cohortName: cohort?.name ?? null,
    // Once the schedule is loaded, ITS exam date is the one shown (they are the same turma for a student; for a staff preview
    // the schedule decides which turma it previews, and the page must agree with it).
    examKey: d60 ? d60.cronograma.examKey : key10(cohort?.test_date),
    examConfirmed: d60 ? d60.examConfirmed : !!cohort?.date_confirmed,
    unlockKey,
    opened: access.unlocked,
    accessEndsOn: staffPreview ? null : pick?.accessEndsOn ?? null,
    joinedOn,
    todayKey,
    staffPreview,
    availability: {
      daily_minutes: d60?.dailyMinutes ?? defaults.daily_minutes,
      available_days,
      recurring_off_days,
      temp_daily_minutes: null,
      temp_daily_until: null,
    },
    d60,
  };
}
