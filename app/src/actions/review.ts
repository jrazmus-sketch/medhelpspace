"use server";

import { isPreviewRequest } from "@/lib/content-drafts/preview-request";
import { createClient } from "@/lib/supabase/server";
import { nextSm2, dueDateAfter, SM2_DEFAULTS, type ReviewResult } from "@/lib/review/sm2";
import { todayKeyBR, toDateKeyBR, addDaysKey } from "@/lib/br-date";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSimulado100Page } from "@/lib/review/revisao-escolha";
import { memorecardRereadDue, formulaRereadNext, formulaRereadOffered } from "@/lib/review/memorecard-reread";
import { getAccessScope } from "@/lib/access/viewer-access";
import { reviewItemAllowedForViewer } from "@/lib/access/review-scope";

export type ReviewItemType = "flashcard" | "quiz_question" | "memorecard" | "formula";

/**
 * Unified SM-2 update for ANY reviewable item. Writes `review_schedule` so the
 * item resurfaces at the right interval, and denormalizes `specialty_id` for
 * weak-area filtering. Writes through the user-session client so the
 * `review_schedule_own_all` RLS policy enforces ownership.
 *
 * `specialtyId` is optional: for flashcards we resolve it from the card's page
 * when the caller doesn't already know it; quiz/memorecard callers (which have
 * it on hand) should pass it to skip the lookup.
 *
 * Answers `true` when the schedule row was written, `false` when it was not (no
 * session, or the write failed). Nothing else about the write changed: callers that
 * ignore the answer behave exactly as before; the Revisão session reads it to know
 * that an answer is safely recorded before it opens a Resumo (Karina 2026-12-06).
 */
export async function gradeReviewItem(
  itemType: ReviewItemType,
  itemId: number,
  result: ReviewResult,
  specialtyId: number | null = null,
): Promise<boolean> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return false;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return false;

  // A 60D-only student (MedHelp 60D independente, Etapa 2) may grade only an item the Revisão allow-list names, and
  // only one already in their queue: a Simulado 100Q answer never enrols a question by itself (Karina 2026-11-19), and
  // an old flashcard / ordinary-question row is never touched. Full students go straight on, unchanged.
  if ((await getAccessScope()) === "medhelp60") {
    if (!(await reviewItemAllowedForViewer(itemType, itemId))) return false;
    const { data: queued } = await supabase
      .from("review_schedule")
      .select("suspended")
      .eq("user_id", user.id)
      .eq("item_type", itemType)
      .eq("item_id", itemId)
      .maybeSingle();
    if (!queued || queued.suspended) return false;
  }

  // A question annulled by Inep never creates or moves a Revisão schedule (Karina 2026-12-11): there is no error to
  // recover and no official answer to learn. Nothing is written; the caller is told the answer is safe (there is
  // nothing to save), so a Revisão session goes on normally. Its existing schedule stays on hold, untouched.
  if (itemType === "quiz_question") {
    const { data: q } = await createAdminClient()
      .from("quiz_questions")
      .select("exam:exam_questions(annulled)")
      .eq("id", itemId)
      .maybeSingle();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const exam = (q as any)?.exam;
    if ((Array.isArray(exam) ? exam[0] : exam)?.annulled === true) return true;
  }

  // Resolve specialty for flashcards when not supplied (page → specialty_id).
  let resolvedSpecialty = specialtyId;
  if (resolvedSpecialty == null && itemType === "flashcard") {
    const { data: fi } = await supabase
      .from("flashcard_items")
      .select("page:pages(specialty_id)")
      .eq("id", itemId)
      .maybeSingle();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolvedSpecialty = (fi as any)?.page?.specialty_id ?? null;
  }

  // Load current scheduling state (may not exist yet → SM2 defaults).
  const { data: current } = await supabase
    .from("review_schedule")
    .select("ease_factor, interval_days, repetitions, lapses")
    .eq("user_id", user.id)
    .eq("item_type", itemType)
    .eq("item_id", itemId)
    .maybeSingle();

  const prev = current
    ? {
        ease_factor: current.ease_factor != null ? Number(current.ease_factor) : SM2_DEFAULTS.ease_factor,
        interval_days: current.interval_days ?? SM2_DEFAULTS.interval_days,
        repetitions: current.repetitions ?? SM2_DEFAULTS.repetitions,
        lapses: current.lapses ?? SM2_DEFAULTS.lapses,
      }
    : SM2_DEFAULTS;

  const next = nextSm2(prev, result);

  const { error } = await supabase.from("review_schedule").upsert(
    {
      user_id: user.id,
      item_type: itemType,
      item_id: itemId,
      // Only set specialty_id when known so we never clobber an existing value with null.
      ...(resolvedSpecialty != null ? { specialty_id: resolvedSpecialty } : {}),
      ease_factor: next.ease_factor,
      interval_days: next.interval_days,
      repetitions: next.repetitions,
      lapses: next.lapses,
      due_date: dueDateAfter(next.interval_days),
      last_reviewed_at: new Date().toISOString(),
    },
    { onConflict: "user_id,item_type,item_id" },
  );
  return !error;
}

/**
 * Schedule (or reschedule) a MemoreCards deck for re-reading. Called when a
 * student finishes a deck. `itemId` is the deck's PAGE id — memorecards are
 * reviewed deck-at-a-time, not slide-by-slide.
 */
export async function enrollMemorecardReread(
  pageId: number,
  specialtyId: number | null = null,
): Promise<void> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return;

  // A 60D-only student: only a MemoreCards deck (an allowed item), and only while the 60D is open.
  if (!(await reviewItemAllowedForViewer("memorecard", pageId))) return;

  const { data: current } = await supabase
    .from("review_schedule")
    .select("repetitions, due_date")
    .eq("user_id", user.id)
    .eq("item_type", "memorecard")
    .eq("item_id", pageId)
    .maybeSingle();

  // MedHelp 60D independente, Etapa 5 (Karina 2026-12-08): for a 60D-ONLY student, finishing a MemoreCards theme in
  // study mode (this is the only caller: the viewer, at the last card, never in review mode) also ticks its activity
  // in the cronograma: the first pass, and a later pass that is NOT a due re-read (so a theme finished again after a
  // manual untick is ticked again). A pass on or after the day its re-read is due IS the spaced review, and "uma
  // revisão não conta como conclusão": it climbs the ladder below and ticks nothing. The review schedule is not
  // touched by the tick, and "Concluir revisão" (actions/review-mode.ts) never comes here. Regular and Revalida Plus
  // students never enter this branch. (getAccessScope is cached per request: the allow-list check above asked it.)
  const dueReread = !!current?.due_date && toDateKeyBR(current.due_date as string) <= todayKeyBR();
  if (!dueReread && (await getAccessScope()) === "medhelp60") {
    try {
      const { syncD60CompletionTick } = await import("@/lib/medhelp60/cronograma-sync-server");
      await syncD60CompletionTick("memore", pageId);
    } catch {
      // The theme is finished; the student can tick the activity by hand.
    }
  }

  // Only a re-read that was DUE climbs the ladder. MemoreCards run as one continuous
  // sequence, so a student passes a theme's last card again by stepping back or
  // restarting the specialty; counting each pass pushed a theme read once today
  // out to 120 days. An early re-read leaves the schedule as it was.
  if (current?.due_date && toDateKeyBR(current.due_date as string) > todayKeyBR()) return;

  // The cadence (3 → 7 → 14 → 30 days) fits MedHelp 60D's window and never lands
  // after the student's exam — see lib/review/memorecard-reread.ts.
  const { data: memberships } = await supabase
    .from("user_cohort_memberships")
    .select("cohort:cohorts(test_date)")
    .eq("user_id", user.id)
    .not("access_level", "is", null); // an enrollment without an access level is no enrollment (Etapa 2)
  const today = todayKeyBR();
  const examDate =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((memberships ?? []) as any[])
      .map((m) => (m.cohort?.test_date ? toDateKeyBR(m.cohort.test_date as string) : ""))
      .filter((d) => d && d > today)
      .sort()[0] ?? null;

  const reps = current?.repetitions ?? 0;
  const { interval, due } = memorecardRereadDue(reps, today, examDate);

  await supabase.from("review_schedule").upsert(
    {
      user_id: user.id,
      item_type: "memorecard",
      item_id: pageId,
      ...(specialtyId != null ? { specialty_id: specialtyId } : {}),
      repetitions: reps + 1,
      interval_days: interval,
      due_date: due,
      last_reviewed_at: new Date().toISOString(),
    },
    { onConflict: "user_id,item_type,item_id" },
  );
}

/**
 * Remove an item from the review queue ("já domino isto"). NOT for Flashcards: Karina removed that option from
 * them on 2026-12-06 (the Fácil button replaces it — the card keeps coming back, with growing intervals), so a
 * flashcard is never suspended from here, not even by an old page still open in a browser. Questions keep it.
 */
export async function suspendReviewItem(itemType: ReviewItemType, itemId: number): Promise<void> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return;
  if (itemType === "flashcard") return;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return;
  // A 60D-only student may remove only an item the Revisão allow-list names.
  if (!(await reviewItemAllowedForViewer(itemType, itemId))) return;
  await supabase
    .from("review_schedule")
    .update({ suspended: true })
    .eq("user_id", user.id)
    .eq("item_type", itemType)
    .eq("item_id", itemId);
}

// ── Revisão by the student's choice (Karina 2026-11-19, 13h27 EST) ──────────────────────────────────────────
// Server Actions answer with values, never throw (production redacts thrown messages).

export type ReviewChoiceResult = { ok: true; chosen: boolean } | { ok: false; reason: "auth" | "invalid" | "not_wrong" | "error" };

/** The student's nearest exam date (BR day key), or null. */
async function nearestExamDate(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  today: string,
): Promise<string | null> {
  const { data: memberships } = await supabase
    .from("user_cohort_memberships")
    .select("cohort:cohorts(test_date)")
    .eq("user_id", userId)
    .not("access_level", "is", null); // an enrollment without an access level is no enrollment (Etapa 2)
  return (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((memberships ?? []) as any[])
      .map((m) => (m.cohort?.test_date ? toDateKeyBR(m.cohort.test_date as string) : ""))
      .filter((d) => d && d > today)
      .sort()[0] ?? null
  );
}

/**
 * "Quero revisar" on a WRONG Simulado 100Q question. Ticking puts it in the Revisão as a wrong answer (back the
 * next day, in "Só as que errei"); ticking an item already in the queue changes nothing (no duplicate, no reset).
 * Unticking suspends it — the same state as "Já domino isto", so the two stay in sync. Only a question of a
 * Simulado 100Q whose latest answer was wrong can be ticked.
 */
export async function setSimuladoQuestionReviewChoice(questionId: number, chosen: boolean): Promise<ReviewChoiceResult> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return { ok: false, reason: "invalid" };
  try {
    if (!Number.isInteger(questionId) || questionId <= 0) return { ok: false, reason: "invalid" };
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, reason: "auth" };

    const admin = createAdminClient();
    const { data: q } = await admin
      .from("quiz_questions")
      .select("id, page:pages(view, content_module_id), exam:exam_questions(annulled)")
      .eq("id", questionId)
      .maybeSingle();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (!q || !isSimulado100Page((q as any).page)) return { ok: false, reason: "invalid" };
    // A question annulled by Inep is never put (back) in the Revisão: its schedule stays on hold (Karina 2026-12-11).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const exam = (q as any).exam;
    if (chosen && (Array.isArray(exam) ? exam[0] : exam)?.annulled === true) return { ok: false, reason: "not_wrong" };
    // A 60D-only student: the question's own page must be a Simulado 100Q they may open (allow-list, in the database).
    if (!(await reviewItemAllowedForViewer("quiz_question", questionId))) return { ok: false, reason: "invalid" };

    const { data: current } = await supabase
      .from("review_schedule")
      .select("suspended, lapses")
      .eq("user_id", user.id)
      .eq("item_type", "quiz_question")
      .eq("item_id", questionId)
      .maybeSingle();

    if (!chosen) {
      if (current && !current.suspended) {
        await supabase
          .from("review_schedule")
          .update({ suspended: true })
          .eq("user_id", user.id)
          .eq("item_type", "quiz_question")
          .eq("item_id", questionId);
      }
      return { ok: true, chosen: false };
    }

    if (current && !current.suspended) return { ok: true, chosen: true };

    // Only a question the student got wrong (their latest answer) may enter.
    const { data: last } = await admin
      .from("quiz_attempts")
      .select("is_correct")
      .eq("user_id", user.id)
      .eq("question_id", questionId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!last || last.is_correct !== false) return { ok: false, reason: "not_wrong" };

    const { error } = await supabase.from("review_schedule").upsert(
      {
        user_id: user.id,
        item_type: "quiz_question",
        item_id: questionId,
        suspended: false,
        ease_factor: SM2_DEFAULTS.ease_factor,
        interval_days: 1,
        repetitions: 0,
        lapses: Math.max(1, (current?.lapses as number | undefined) ?? 0),
        due_date: addDaysKey(todayKeyBR(), 1),
        last_reviewed_at: new Date().toISOString(),
      },
      { onConflict: "user_id,item_type,item_id" },
    );
    if (error) return { ok: false, reason: "error" };
    return { ok: true, chosen: true };
  } catch {
    return { ok: false, reason: "error" };
  }
}

/**
 * "Quero revisar" at the end of a Fórmula MedHelp page. Ticking enrols the page as a re-read (first one in 3 days,
 * then 7, 14, 30 — a step on/after the exam is never moved to the eve, just not offered); ticking an enrolled page
 * changes nothing. Unticking suspends it, keeping
 * the row (history). Independent of "Concluir leitura" and of the 60D checklist.
 */
export async function setFormulaReviewChoice(pageId: number, chosen: boolean): Promise<ReviewChoiceResult> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return { ok: false, reason: "invalid" };
  try {
    if (!Number.isInteger(pageId) || pageId <= 0) return { ok: false, reason: "invalid" };
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, reason: "auth" };

    const admin = createAdminClient();
    const { data: page } = await admin.from("pages").select("id, view, specialty_id").eq("id", pageId).maybeSingle();
    if (!page || page.view !== "formula") return { ok: false, reason: "invalid" };
    // A 60D-only student: only a Fórmula MedHelp page of the 60D module (allow-list, in the database).
    if (!(await reviewItemAllowedForViewer("formula", pageId))) return { ok: false, reason: "invalid" };

    const { data: current } = await supabase
      .from("review_schedule")
      .select("suspended")
      .eq("user_id", user.id)
      .eq("item_type", "formula")
      .eq("item_id", pageId)
      .maybeSingle();

    if (!chosen) {
      if (current && !current.suspended) {
        await supabase
          .from("review_schedule")
          .update({ suspended: true })
          .eq("user_id", user.id)
          .eq("item_type", "formula")
          .eq("item_id", pageId);
      }
      return { ok: true, chosen: false };
    }

    if (current && !current.suspended) return { ok: true, chosen: true };

    const today = todayKeyBR();
    // Plain step, never moved to the eve (Karina 2026-11-19, 20h21): a date past the exam is simply never offered.
    const { interval, due } = formulaRereadNext(0, today);
    const { error } = await supabase.from("review_schedule").upsert(
      {
        user_id: user.id,
        item_type: "formula",
        item_id: pageId,
        ...(page.specialty_id != null ? { specialty_id: page.specialty_id as number } : {}),
        suspended: false,
        repetitions: 1,
        interval_days: interval,
        due_date: due,
        last_reviewed_at: new Date().toISOString(),
      },
      { onConflict: "user_id,item_type,item_id" },
    );
    if (error) return { ok: false, reason: "error" };
    return { ok: true, chosen: true };
  } catch {
    return { ok: false, reason: "error" };
  }
}

/**
 * A due Fórmula re-read was done: the student reached the end of the page while the re-read was due. Climbs the
 * ladder (3 → 7 → 14 → 30). Reading before the date, or a page not in the queue, changes nothing.
 */
export async function completeFormulaReread(pageId: number): Promise<void> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) return;
  try {
    if (!Number.isInteger(pageId) || pageId <= 0) return;
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    if (!(await reviewItemAllowedForViewer("formula", pageId))) return;
    const { data: current } = await supabase
      .from("review_schedule")
      .select("repetitions, due_date, suspended")
      .eq("user_id", user.id)
      .eq("item_type", "formula")
      .eq("item_id", pageId)
      .maybeSingle();
    const today = todayKeyBR();
    if (!current || current.suspended) return;
    if (!formulaRereadOffered(toDateKeyBR(current.due_date as string), today, await nearestExamDate(supabase, user.id, today))) return;
    const reps = (current.repetitions as number) ?? 1;
    const { interval, due } = formulaRereadNext(reps, today);
    await supabase
      .from("review_schedule")
      .update({ repetitions: reps + 1, interval_days: interval, due_date: due, last_reviewed_at: new Date().toISOString() })
      .eq("user_id", user.id)
      .eq("item_type", "formula")
      .eq("item_id", pageId);
  } catch {
    // Best-effort: the re-read stays due and is recorded on the next visit.
  }
}
