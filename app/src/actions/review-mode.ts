"use server";

import { isPreviewRequest } from "@/lib/content-drafts/preview-request";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { todayKeyBR, toDateKeyBR } from "@/lib/br-date";
import {
  memorecardRereadDue,
  formulaRereadNext,
  formulaRereadOffered,
} from "@/lib/review/memorecard-reread";
import {
  examAheadFor,
  getFormulaRereadDue,
  getMemorecardRereadDue,
} from "@/lib/review/queries";
import { reviewItemAllowedForViewer } from "@/lib/access/review-scope";
import {
  reviewSessionFrom,
  type ConcludeResult,
  type RereadQueueItem,
} from "@/lib/review/review-mode";

// "Concluir revisão" (Karina 2026-12-04, follow-up 05/12): in review mode (opened from the Revisão page) ONLY this
// click records the re-read — reaching the last card or the end of the page does not. The schedule moves by the
// EXISTING rules, untouched: MemoreCards → memorecardRereadDue (3 → 7 → 14 → 30, capped at the eve of the exam);
// Fórmula MedHelp → formulaRereadNext (same ladder, never moved to the eve) and only while formulaRereadOffered.
//
// No duplicates: review_schedule has ONE row per (user, item_type, item_id) and this only UPDATES that row, guarded
// by the values just read (same repetitions, still due, not suspended). A second click, a second tab or a replay
// finds the row already moved to its next date and changes nothing (recorded: false).
//
// Server Actions answer with values, never throw (production redacts thrown messages).

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function currentUserId(supabase: Supabase): Promise<string | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

/** Answer for the client: what comes next in the student's review list (read BEFORE the write, so it is the list
 *  the student was looking at), minus this item. */
function answer(
  queue: RereadQueueItem[],
  pageId: number,
  recorded: boolean,
): ConcludeResult {
  const info = reviewSessionFrom(queue, pageId);
  return { ok: true, recorded, next: info.next, remaining: info.remaining };
}

/** The Revisão list, its counters and the nav badge are read fresh on the next render. */
function refreshReviewViews() {
  revalidatePath("/app", "layout");
}

/** "Concluir revisão" on a MemoreCards theme (its Revalida Up page id). */
export async function concludeMemorecardReview(pageId: number): Promise<ConcludeResult> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return { ok: false, reason: "invalid" };
  try {
    if (!Number.isInteger(pageId) || pageId <= 0) return { ok: false, reason: "invalid" };
    const supabase = await createClient();
    const userId = await currentUserId(supabase);
    if (!userId) return { ok: false, reason: "auth" };
    // A 60D-only student: only a MemoreCards deck (the Revisão allow-list, in the database).
    if (!(await reviewItemAllowedForViewer("memorecard", pageId))) return { ok: false, reason: "not_pending" };

    const { data: current } = await supabase
      .from("review_schedule")
      .select("repetitions, due_date, suspended")
      .eq("user_id", userId)
      .eq("item_type", "memorecard")
      .eq("item_id", pageId)
      .maybeSingle();
    if (!current || current.suspended) return { ok: false, reason: "not_pending" };

    const today = todayKeyBR();
    const queue = await getMemorecardRereadDue(userId);
    // Not due (already concluded today, or not yet due): nothing to record.
    if (toDateKeyBR(current.due_date as string) > today)
      return answer(queue, pageId, false);

    const reps = (current.repetitions as number) ?? 0;
    const { interval, due } = memorecardRereadDue(
      reps,
      today,
      await examAheadFor(userId, today),
    );
    const { data: moved, error } = await supabase
      .from("review_schedule")
      .update({
        repetitions: reps + 1,
        interval_days: interval,
        due_date: due,
        last_reviewed_at: new Date().toISOString(),
      })
      .eq("user_id", userId)
      .eq("item_type", "memorecard")
      .eq("item_id", pageId)
      .eq("suspended", false)
      .eq("repetitions", reps)
      .lte("due_date", today)
      .select("item_id");
    if (error) return { ok: false, reason: "error" };

    refreshReviewViews();
    return answer(queue, pageId, (moved ?? []).length === 1);
  } catch {
    return { ok: false, reason: "error" };
  }
}

/** "Concluir revisão" on a Fórmula MedHelp page the student chose to review. */
export async function concludeFormulaReview(pageId: number): Promise<ConcludeResult> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return { ok: false, reason: "invalid" };
  try {
    if (!Number.isInteger(pageId) || pageId <= 0) return { ok: false, reason: "invalid" };
    const supabase = await createClient();
    const userId = await currentUserId(supabase);
    if (!userId) return { ok: false, reason: "auth" };
    // A 60D-only student: only a Fórmula MedHelp page of the 60D module (the Revisão allow-list, in the database).
    if (!(await reviewItemAllowedForViewer("formula", pageId))) return { ok: false, reason: "not_pending" };

    const { data: current } = await supabase
      .from("review_schedule")
      .select("repetitions, due_date, suspended")
      .eq("user_id", userId)
      .eq("item_type", "formula")
      .eq("item_id", pageId)
      .maybeSingle();
    if (!current || current.suspended) return { ok: false, reason: "not_pending" };

    const today = todayKeyBR();
    const queue = await getFormulaRereadDue(userId);
    if (
      !formulaRereadOffered(
        toDateKeyBR(current.due_date as string),
        today,
        await examAheadFor(userId, today),
      )
    ) {
      return answer(queue, pageId, false);
    }

    const reps = current.repetitions as number; // NOT NULL; same value completeFormulaReread climbs from
    const { interval, due } = formulaRereadNext(reps, today);
    const { data: moved, error } = await supabase
      .from("review_schedule")
      .update({
        repetitions: reps + 1,
        interval_days: interval,
        due_date: due,
        last_reviewed_at: new Date().toISOString(),
      })
      .eq("user_id", userId)
      .eq("item_type", "formula")
      .eq("item_id", pageId)
      .eq("suspended", false)
      .eq("repetitions", reps)
      .lte("due_date", today)
      .select("item_id");
    if (error) return { ok: false, reason: "error" };

    refreshReviewViews();
    return answer(queue, pageId, (moved ?? []).length === 1);
  } catch {
    return { ok: false, reason: "error" };
  }
}
