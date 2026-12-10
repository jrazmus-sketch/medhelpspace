"use server";

import { isPreviewRequest } from "@/lib/content-drafts/preview-request";
import { createClient } from "@/lib/supabase/server";
import { todayKeyBR } from "@/lib/br-date";
import { gradeCard, scheduleFromRow, toRating } from "@/lib/review/flashcard-anki";
import { isLimitedScopeViewer } from "@/lib/access/viewer-access";

/**
 * Flashcard spaced-repetition update — four buttons (De novo / Difícil / Bom / Fácil, Karina 2026-12-03).
 * Writes `review_schedule` (item_type 'flashcard'), the single source of truth shared by the Revisão.
 * The interval comes from `gradeCard` — the same pure function the player uses for the preview above
 * each button, so what the student reads is what is stored. Old callers that still send
 * "correct" / "incorrect" are read as Bom / De novo (the same intervals as before).
 *
 * Writes through the user-session client, so the `review_schedule_own_all` RLS policy enforces
 * ownership. Nothing is written when the answer changes nothing (a card answered again before its date).
 * Never throws (Server Action errors are redacted in production): answers with a value.
 */
export async function updateFlashcardSM2(
  flashcardItemId: number,
  rating: string,
  specialtyId: number | null = null,
): Promise<{ ok: true; changed: boolean } | { ok: false; reason: "auth" | "invalid" | "error" }> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return { ok: false, reason: "invalid" };
  try {
    const r = toRating(rating);
    if (!r || !Number.isInteger(flashcardItemId) || flashcardItemId <= 0) return { ok: false, reason: "invalid" };

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { ok: false, reason: "auth" };
    // Flashcards are outside the limited (single-module) scope: such a student never writes a card's schedule.
    if (await isLimitedScopeViewer()) return { ok: false, reason: "invalid" };

    const { data: current } = await supabase
      .from("review_schedule")
      .select("ease_factor, interval_days, repetitions, lapses, due_date")
      .eq("user_id", user.id)
      .eq("item_type", "flashcard")
      .eq("item_id", flashcardItemId)
      .maybeSingle();

    const outcome = gradeCard(scheduleFromRow(current), r, todayKeyBR());
    if (!outcome.changed) return { ok: true, changed: false };

    // Specialty is denormalised for the weak-area filter; resolve it from the card's page when unknown.
    let resolvedSpecialty = specialtyId;
    if (resolvedSpecialty == null && !current) {
      const { data: fi } = await supabase
        .from("flashcard_items")
        .select("page:pages(specialty_id)")
        .eq("id", flashcardItemId)
        .maybeSingle();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      resolvedSpecialty = (fi as any)?.page?.specialty_id ?? null;
    }

    const { error } = await supabase.from("review_schedule").upsert(
      {
        user_id: user.id,
        item_type: "flashcard",
        item_id: flashcardItemId,
        // Only set specialty_id when known so an existing value is never clobbered with null.
        ...(resolvedSpecialty != null ? { specialty_id: resolvedSpecialty } : {}),
        ease_factor: outcome.next.ease_factor,
        interval_days: outcome.next.interval_days,
        repetitions: outcome.next.repetitions,
        lapses: outcome.next.lapses,
        due_date: outcome.next.due_date,
        last_reviewed_at: new Date().toISOString(),
      },
      { onConflict: "user_id,item_type,item_id" },
    );
    if (error) return { ok: false, reason: "error" };
    return { ok: true, changed: true };
  } catch {
    return { ok: false, reason: "error" };
  }
}
