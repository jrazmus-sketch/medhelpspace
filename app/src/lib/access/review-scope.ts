import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAuthUser } from "@/lib/viewer";
import { getAccessScope, type AccessScope } from "@/lib/access/viewer-access";
import { get60dAccess } from "@/lib/medhelp-60d";
import type { ScheduleRow } from "@/lib/review/medhelp60-review";

// The Revisão of a 60D-only student (MedHelp 60D independente, Etapa 2). The allow-list lives in the database
// (medhelp60_review_item_allowed / medhelp60_review_schedule_rows, schema-patch-60d-etapa2-permissoes.sql) and is
// consulted from here — one rule, one place. Server Actions and the queries call these helpers; for a full student
// every helper answers "unchanged" without touching the database.

/**
 * The scope the Revisão applies to `userId`. The scope belongs to the SIGNED-IN viewer; asking about anybody else's id
 * (a staff report, say) is never narrowed by the viewer's own scope.
 */
export async function reviewScopeFor(userId: string): Promise<AccessScope> {
  const scope = await getAccessScope();
  if (scope !== "medhelp60") return scope;
  const user = await getAuthUser();
  return user?.id === userId ? "medhelp60" : "full";
}

/** The student's review_schedule rows that pass the allow-list (any due date, suspended ones included). */
export async function loadAllowedScheduleRows(userId: string): Promise<ScheduleRow[]> {
  const admin = createAdminClient();
  const out: ScheduleRow[] = [];
  const PAGE = 1000; // PostgREST silently caps a response at 1000 rows
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .rpc("medhelp60_review_schedule_rows", { p_user_id: userId })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as ScheduleRow[];
    out.push(...rows.map((r) => ({ ...r, item_id: Number(r.item_id) })));
    if (rows.length < PAGE) return out;
  }
}

/**
 * May the viewer use this review item (grade it, enrol it, suspend it)? A full or signed-out viewer: always (unchanged
 * behaviour). A 60D-only viewer: only an item the allow-list names, and only while their MedHelp 60D is open. A failed
 * check answers NO (fail closed).
 */
export async function reviewItemAllowedForViewer(itemType: string, itemId: number): Promise<boolean> {
  if ((await getAccessScope()) !== "medhelp60") return true;
  if (!Number.isInteger(itemId) || itemId <= 0) return false;
  if (!(await get60dAccess()).unlocked) return false;
  const { data, error } = await createAdminClient().rpc("medhelp60_review_item_allowed", {
    p_item_type: itemType,
    p_item_id: itemId,
  });
  return !error && data === true;
}
