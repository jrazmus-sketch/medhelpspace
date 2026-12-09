// "Matrículas sem nível de acesso" (MedHelp 60D independente, Etapa 2): enrollments that hold no access level give NO
// access (schema-patch-60d-etapa1-acesso.sql), so an admin must hear about them. Read through the service-role-only
// function memberships_without_access_level(). Used by the admin bell route.

import { createAdminClient } from "@/lib/supabase/admin";

/** How many enrollments hold no access level. Any error (e.g. the Etapa 1 patch not applied yet) answers 0. */
export async function getMembershipsWithoutLevelCount(): Promise<number> {
  try {
    const { data, error } = await createAdminClient().rpc("memberships_without_access_level");
    if (error || !Array.isArray(data)) return 0;
    return data.length;
  } catch {
    return 0;
  }
}

/**
 * "MedHelp 60D independente: prova sem data oficial" (Karina 2026-12-09, decision 1): MedHelp 60D independente enrollments
 * of editions whose exam date is not official — their access is kept open with no end day (or they wait for an opening that
 * has no official date), so the team must hear about it and set the new official date. Read through the service-role-only
 * function medhelp60_without_official_exam_date(). Any error (e.g. the patch not applied yet) answers 0.
 */
export async function getMedhelp60NoOfficialDateCount(): Promise<number> {
  try {
    const { data, error } = await createAdminClient().rpc("medhelp60_without_official_exam_date");
    if (error || !Array.isArray(data)) return 0;
    return (data as { released?: number; waiting?: number }[]).reduce(
      (n, r) => n + Number(r.released ?? 0) + Number(r.waiting ?? 0),
      0,
    );
  } catch {
    return 0;
  }
}

/**
 * "MedHelp 60D independente: venda suspensa (prova sem data oficial)" (Karina 2026-12-09, section 4): MedHelp 60D products
 * whose sale was suspended automatically when their edition's exam date stopped being official, and not authorized again.
 * Read through the service-role-only function medhelp60_sales_suspended_no_official_date(). Any error answers 0.
 */
export async function getMedhelp60SalesSuspendedCount(): Promise<number> {
  try {
    const { data, error } = await createAdminClient().rpc("medhelp60_sales_suspended_no_official_date");
    if (error || !Array.isArray(data)) return 0;
    return data.length;
  } catch {
    return 0;
  }
}
