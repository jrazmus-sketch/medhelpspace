"use server";

import { isPreviewRequest } from "@/lib/content-drafts/preview-request";
import { createClient } from "@/lib/supabase/server";
import { getAccessScope } from "@/lib/access/viewer-access";
import { medhelp60MayOpenLesson } from "@/lib/access/page-access";

/**
 * Persist audio playback position for a lesson.
 * Called by AudioPlayer ~once every 10 seconds while playing.
 * Idempotent upsert on (user_id, lesson_id).
 */
export async function saveLessonPosition(
  lessonId: number,
  positionSeconds: number,
): Promise<void> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return;
  if (positionSeconds < 1) return; // don't persist near-zero positions
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  // A 60D-only student (MedHelp 60D independente, Etapa 2): only a lesson whose own page they may open.
  if ((await getAccessScope()) === "medhelp60" && !(await medhelp60MayOpenLesson(lessonId))) return;

  await supabase
    .from("lesson_progress")
    .upsert(
      {
        user_id: user.id,
        lesson_id: lessonId,
        position_seconds: Math.floor(positionSeconds),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,lesson_id" },
    );
}
