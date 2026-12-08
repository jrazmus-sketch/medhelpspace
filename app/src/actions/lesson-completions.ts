"use server";

import { createClient } from "@/lib/supabase/server";
import { getAccessScope } from "@/lib/access/viewer-access";
import { medhelp60MayOpenLesson } from "@/lib/access/page-access";

export async function recordLessonCompletion(
  lessonId: number,
  pageId: number,
): Promise<void> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  // A 60D-only student (MedHelp 60D independente, Etapa 2): only a lesson whose own page they may open, and the page
  // sent must be that very page. Full students go straight on, unchanged.
  if ((await getAccessScope()) === "medhelp60" && !(await medhelp60MayOpenLesson(lessonId, pageId))) return;

  await supabase
    .from("lesson_completions")
    .upsert(
      { user_id: user.id, lesson_id: lessonId, page_id: pageId },
      { onConflict: "user_id,lesson_id", ignoreDuplicates: true },
    );
}
