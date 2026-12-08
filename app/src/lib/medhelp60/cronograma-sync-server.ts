import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAccessScope } from "@/lib/access/viewer-access";
import { reviewItemAllowedForViewer } from "@/lib/access/review-scope";
import { getD60Cycle } from "./cycle";
import { syncCompletionTick, type D60SyncKind, type D60SyncPage, type D60SyncResult } from "./cronograma-sync";

// MedHelp 60D independente, Etapa 5: the server wiring of the schedule sync (the decision itself is
// cronograma-sync.ts, pure). Called from exactly two places, both STUDY-side completion paths of a 60D-only student:
//   · actions/lesson-completions.ts  recordLessonCompletion  — "Concluir leitura" of a Fórmula MedHelp page;
//   · actions/review.ts              enrollMemorecardReread  — the last card of a MemoreCards theme, in study mode.
// Neither "Concluir revisão" (actions/review-mode.ts) nor the due re-read of a Fórmula page (completeFormulaReread)
// calls it, so a spaced review can never tick an initial activity.
//
// (No `import "server-only"` here on purpose: every module this one imports is server-only already, and the tests run
// this file against stand-ins for them. It is loaded lazily, only for a 60D-only student — see the two callers.)

/**
 * Ticks the student's cronograma activity for the content just completed. The tick is written with the student's OWN
 * session (RLS: own rows only — exactly like the manual tick, setD60Check) in their CURRENT cycle, decided here.
 * Answers a value and never throws.
 */
export async function syncD60CompletionTick(kind: D60SyncKind, pageId: number): Promise<D60SyncResult> {
  try {
    const supabase = await createClient();
    const result = await syncCompletionTick(
      {
        scope: getAccessScope,
        userId: async () => (await supabase.auth.getUser()).data.user?.id ?? null,
        page: async (id) => {
          const { data } = await createAdminClient()
            .from("pages")
            .select("id, view, type, slug, status")
            .eq("id", id)
            .maybeSingle();
          return data ? ({ ...data, id: Number(data.id) } as D60SyncPage) : null;
        },
        allowed: (k, id) => reviewItemAllowedForViewer(k === "formula" ? "formula" : "memorecard", id),
        cycleCohortId: async (userId) => (await getD60Cycle(userId)).cohortId,
        tick: async (userId, cycleCohortId, itemKey) => {
          const { error } = await supabase
            .from("medhelp60_checks")
            .upsert(
              { user_id: userId, cycle_cohort_id: cycleCohortId, item_key: itemKey },
              { onConflict: "user_id,cycle_cohort_id,item_key", ignoreDuplicates: true },
            );
          return !error;
        },
      },
      kind,
      pageId,
    );
    if (result.ticked) revalidatePath("/app/medhelp-60d");
    return result;
  } catch {
    return { ticked: false, reason: "error", key: null };
  }
}
