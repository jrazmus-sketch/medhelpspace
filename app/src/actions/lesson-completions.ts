"use server";

import { isPreviewRequest } from "@/lib/content-drafts/preview-request";
import { createClient } from "@/lib/supabase/server";
import { getAccessScope } from "@/lib/access/viewer-access";
import { medhelp60MayOpenLesson } from "@/lib/access/page-access";

export async function recordLessonCompletion(
  lessonId: number,
  pageId: number,
): Promise<void> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  // A 60D-only student (MedHelp 60D independente, Etapa 2): only a lesson whose own page they may open, and the page
  // sent must be that very page. Full students go straight on, unchanged.
  const limitedScope = (await getAccessScope()) === "medhelp60";
  if (limitedScope && !(await medhelp60MayOpenLesson(lessonId, pageId))) return;

  const { error } = await supabase
    .from("lesson_completions")
    .upsert(
      { user_id: user.id, lesson_id: lessonId, page_id: pageId },
      { onConflict: "user_id,lesson_id", ignoreDuplicates: true },
    );

  // MedHelp 60D independente, Etapa 5 (Karina 2026-12-08): for a 60D-ONLY student, concluding a Fórmula MedHelp page
  // also ticks its activity in the cronograma (idempotent; the page is checked and the cycle chosen on the server).
  // Everyone else — regular and Revalida Plus students, staff — never enters this branch, so their completion is
  // exactly what it was. The tick is a courtesy on top of a completion that is already recorded: it never throws.
  if (limitedScope && !error) {
    try {
      const { syncD60CompletionTick } = await import("@/lib/medhelp60/cronograma-sync-server");
      await syncD60CompletionTick("formula", pageId);
    } catch {
      // The completion stands; the student can tick the activity by hand.
    }
  }
}
