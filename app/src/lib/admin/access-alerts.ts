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
