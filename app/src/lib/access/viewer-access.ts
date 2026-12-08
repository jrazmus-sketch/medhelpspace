import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

// MedHelp 60D independente, Etapa 1 (Karina 2026-12-08): ONE answer to "what may this viewer see?", per request.
// The rule itself lives in the database (schema-patch-60d-etapa1-acesso.sql), the same rule the RLS helpers use:
//   'completo'     preparação completa (turmas regulares e Revalida Plus) — unchanged
//   'medhelp_60d'  MedHelp 60D independente — only the MedHelp 60D of the edition
//   no level       no access (fail-safe): such rows are never returned here
// 60D-only: a MedHelp 60D that was already open stays open if the exam is postponed (medhelp60Open counts the
// release). 'completo': by the unlock date alone, exactly as before (Karina 2026-12-08, decision 4).

import { summarizeAccess, type AccessLevel, type EnrollmentAccess, type ViewerAccess } from "@/lib/access/levels";

export type { AccessLevel, EnrollmentAccess, ViewerAccess };

const dateKey = (v: unknown): string | null => (v == null ? null : String(v).slice(0, 10));

/** The signed-in viewer's enrollments (own rows, auth.uid()). Signed out or unreadable → no access. */
export const getViewerAccess = cache(async (): Promise<ViewerAccess> => {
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
