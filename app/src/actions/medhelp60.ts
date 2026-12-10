"use server";

import { isPreviewRequest } from "@/lib/content-drafts/preview-request";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { get60dAccess } from "@/lib/medhelp-60d";
import { getD60Cycle } from "@/lib/medhelp60/cycle";

// NOTE: a "use server" module may only export async functions.

const KEY = /^(formula|memore|sim|sim-correcao):[0-9]+$/;

/**
 * MedHelp 60D manual checklist: tick or untick one item of the schedule. The student's own row only (RLS), and only
 * while the module is open for them. Returns a value (Server Action errors are redacted in production).
 */
export async function setD60Check(itemKey: string, checked: boolean): Promise<{ ok: boolean }> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return { ok: false };
  if (typeof itemKey !== "string" || !KEY.test(itemKey)) return { ok: false };
  const { unlocked } = await get60dAccess();
  if (!unlocked) return { ok: false };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false };
  // The tick belongs to the student's CURRENT cycle (the turma they are on) — decided here, on the
  // server, never by the browser. Another cycle's ticks are never written or removed.
  const cycleCohortId = (await getD60Cycle(user.id)).cohortId;
  const { error } = checked
    ? await supabase
        .from("medhelp60_checks")
        .upsert(
          { user_id: user.id, cycle_cohort_id: cycleCohortId, item_key: itemKey },
          { onConflict: "user_id,cycle_cohort_id,item_key", ignoreDuplicates: true },
        )
    : await supabase
        .from("medhelp60_checks")
        .delete()
        .eq("user_id", user.id)
        .eq("cycle_cohort_id", cycleCohortId)
        .eq("item_key", itemKey);
  if (error) return { ok: false };
  revalidatePath("/app/medhelp-60d");
  revalidatePath("/app/plano");
  return { ok: true };
}
