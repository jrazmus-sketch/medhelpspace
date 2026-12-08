import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { USE_MOCK_DATA } from "@/lib/mock-data";
import { VIEWAS_COOKIE, parseViewAs } from "@/lib/viewas";
import { isViewerStaff } from "@/lib/viewer";

// MedHelp 60D independente, Etapa 1 (Karina 2026-12-08): ONE answer to "what may this viewer see?", per request.
// The rule itself lives in the database (schema-patch-60d-etapa1-acesso.sql), the same rule the RLS helpers use:
//   'completo'     preparação completa (turmas regulares e Revalida Plus) — unchanged
//   'medhelp_60d'  MedHelp 60D independente — only the MedHelp 60D of the edition
//   no level       no access (fail-safe): such rows are never returned here
// 60D-only: a MedHelp 60D that was already open stays open if the exam is postponed (medhelp60Open counts the
// release). 'completo': by the unlock date alone, exactly as before (Karina 2026-12-08, decision 4).

import { summarizeAccess, type AccessLevel, type EnrollmentAccess, type ViewerAccess } from "@/lib/access/levels";
import type { AccessScope } from "@/lib/access/content-scope";

export type { AccessLevel, EnrollmentAccess, ViewerAccess, AccessScope };

const dateKey = (v: unknown): string | null => (v == null ? null : String(v).slice(0, 10));

/**
 * Staff previewing the platform "como aluno do MedHelp 60D" (view-as cookie `medhelp60`, Etapa 2). The cookie is an
 * admin preview tool, but a member can write any cookie by hand, so it is honoured ONLY for staff (b0ae56e): a member's
 * cookie is ignored and their own enrollments decide.
 */
export const isStaffViewingAsMedhelp60 = cache(async (): Promise<boolean> => {
  const view = (await isViewerStaff()) ? parseViewAs((await cookies()).get(VIEWAS_COOKIE)?.value) : null;
  return view?.type === "medhelp60";
});

/** The enrollment a staff member "has" while previewing as a 60D-only student: open, the 60D open. */
const PREVIEW_ENROLLMENT: EnrollmentAccess = {
  cohortId: 0,
  level: "medhelp_60d",
  isOpen: true,
  accessEndsOn: null,
  medhelp60UnlockDate: null,
  medhelp60Open: true,
  rolledOverFromCohortId: null,
};

/** The signed-in viewer's enrollments (own rows, auth.uid()). Signed out or unreadable → no access. */
export const getViewerAccess = cache(async (): Promise<ViewerAccess> => {
  if (await isStaffViewingAsMedhelp60()) return summarizeAccess([PREVIEW_ENROLLMENT]);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("viewer_access");
  if (error || !Array.isArray(data)) return summarizeAccess([]);
  const rows: EnrollmentAccess[] = (data as Record<string, unknown>[])
    .filter((r) => r.access_level === "completo" || r.access_level === "medhelp_60d")
    .map((r) => ({
      cohortId: Number(r.cohort_id),
      level: r.access_level as AccessLevel,
      isOpen: r.is_open === true,
      accessEndsOn: dateKey(r.access_ends_on),
      medhelp60UnlockDate: dateKey(r.medhelp60_unlock_date),
      medhelp60Open: r.medhelp60_open === true,
      rolledOverFromCohortId: r.rolled_over_from_cohort_id == null ? null : Number(r.rolled_over_from_cohort_id),
    }));
  return summarizeAccess(rows);
});

/**
 * THE GENERAL SWITCH of the MedHelp 60D independente (site_settings.medhelp60_independente_ativo).
 * Off (the default, or an unreadable setting): the platform behaves exactly as before the project.
 */
export const isMedhelp60IndependenteAtivo = cache(async (): Promise<boolean> => {
  try {
    const { data, error } = await createAdminClient()
      .from("site_settings").select("value").eq("key", "medhelp60_independente_ativo").maybeSingle();
    if (error) return false;
    return data?.value === "true";
  } catch {
    return false;
  }
});

/**
 * True when the viewer is limited to the MedHelp 60D scope (a 60D-only student, or staff previewing as one). For the
 * server actions that are outside that scope and must refuse on their own: they ask this instead of naming the scope.
 */
export async function isLimitedScopeViewer(): Promise<boolean> {
  return (await getAccessScope()) === "medhelp60";
}

/**
 * What the viewer may open, decided on the server:
 *   'full'      the whole platform — an open 'completo' enrollment, or staff (exactly as before Etapa 2)
 *   'medhelp60' ONLY the MedHelp 60D scope — an open 'medhelp_60d' enrollment and no open 'completo' one (the broadest
 *               right wins: a student who also holds a valid full enrollment keeps the full access), or staff
 *               previewing as a 60D-only student
 *   'none'      no valid enrollment — the existing flow (store, ClinAct, …) decides, unchanged
 * The rights come ONLY from the enrollment rows: the commercial switch (medhelp60_independente_ativo) is never read here.
 */
export const getAccessScope = cache(async (): Promise<AccessScope> => {
  if (USE_MOCK_DATA) return "full";
  if (await isStaffViewingAsMedhelp60()) return "medhelp60";
  if (await isViewerStaff()) return "full";
  const access = await getViewerAccess();
  if (access.full) return "full";
  return access.medhelp60Only ? "medhelp60" : "none";
});
