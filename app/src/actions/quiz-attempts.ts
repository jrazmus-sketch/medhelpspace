"use server";

import { isPreviewRequest } from "@/lib/content-drafts/preview-request";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isQuizErrorCategory } from "@/lib/quiz-errors";

// NOTE: "use server" modules may only export async functions. Error-category
// constants/types live in "@/lib/quiz-errors" (a plain module), imported here
// and by the client/report code.

/**
 * Tag a wrong quiz attempt with WHY the student missed it (error classification).
 * Ownership-guarded: only the attempt's owner may tag it. `category = null`
 * clears a tag. Writes go through the service-role client (quiz_attempts has no
 * UPDATE RLS policy) behind an explicit user_id match — same pattern as the
 * attempt insert in /api/quiz-attempt.
 */
export async function setQuizErrorTag(
  attemptId: number,
  category: string | null,
): Promise<{ ok: boolean }> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return { ok: false };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false };

  if (category !== null && !isQuizErrorCategory(category)) return { ok: false };
  if (!Number.isInteger(attemptId) || attemptId <= 0) return { ok: false };

  const admin = createAdminClient();
  const { error } = await admin
    .from("quiz_attempts")
    .update({ error_category: category })
    .eq("id", attemptId)
    .eq("user_id", user.id) // ownership guard — can't tag someone else's attempt
    .eq("is_correct", false); // only a wrong answer — never a right one or an answer to an annulled question (Karina 2026-12-11)

  return { ok: !error };
}
