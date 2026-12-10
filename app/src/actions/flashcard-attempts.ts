"use server";

import { isPreviewRequest } from "@/lib/content-drafts/preview-request";
import { createClient } from "@/lib/supabase/server";
import { ratingResult, toRating } from "@/lib/review/flashcard-anki";
import { getAccessScope } from "@/lib/access/viewer-access";

/**
 * One answer of the Flashcards player. `result` stays the two-valued column every reader uses
 * (Meu Plano "cards seen", accuracy on the theme grid, pace, completion): only "De novo" is
 * `incorrect`; Difícil / Bom / Fácil are `correct` (Karina 2026-12-03). The button itself goes to
 * the optional `rating` column (schema-patch-flashcards-anki.sql). Old callers sending
 * "correct" / "incorrect" still work (rating written as Bom / De novo).
 */
export async function recordFlashcardAttempt(
  flashcardItemId: number,
  rating: string,
  sessionId: string,
): Promise<void> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return;
  try {
    const r = toRating(rating);
    if (!r) return;
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    // Flashcards are not part of the MedHelp 60D independente (Etapa 2): a 60D-only student records nothing here.
    if ((await getAccessScope()) === "medhelp60") return;

    const row = { user_id: user.id, flashcard_item_id: flashcardItemId, result: ratingResult(r), session_id: sessionId };
    const { error } = await supabase.from("flashcard_attempts").insert({ ...row, rating: r });
    // Database without the `rating` column (patch not applied yet): still record the answer —
    // Meu Plano's "every card of the group seen" depends on this row.
    if (error) await supabase.from("flashcard_attempts").insert(row);
  } catch {
    // Best-effort, as before: the schedule update is separate.
  }
}
