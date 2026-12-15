import { themeSlug, themeTitle } from "@/lib/memorecards-shared";
import { examAnnulled } from "@/lib/quiz/annulled";
import { orderRereadQueue, withReviewParam, type RereadQueueItem } from "@/lib/review/review-mode";
import { createAdminClient } from "@/lib/supabase/admin";
import { todayKeyBR, toDateKeyBR } from "@/lib/br-date";
import { scheduleFromRow, type CardSchedule } from "@/lib/review/flashcard-anki";
import { d60RereadsPaused } from "@/lib/medhelp60/cycle";
import { loadAllowedScheduleRows, reviewScopeFor } from "@/lib/access/review-scope";
import { d60ClosedForViewer, hiddenD60QuestionRows } from "@/lib/review/d60-review-gate";
import {
  dueBadgeFrom,
  rereadRowsFrom,
  reviewCountsFrom,
  reviewStatsFrom,
  sessionRowsFrom,
} from "@/lib/review/medhelp60-review";
import {
  REMEDIATION_LABELS,
  pickRemediation,
  resumoSlugFor,
  revalidaUpSlugFor,
  type Remediation,
  type TopicLinks,
} from "@/lib/review/remediation";

/**
 * Server-side review queries. Per the project's data-fetching invariant these
 * are plain async functions called from server components (never the browser
 * client). They read through the admin client filtered by `user_id` — the same
 * service-role pattern the dashboard uses for per-user data.
 */

// The student's day in Brazil. On the server's UTC day, the /app nav review
// badge and /app/revisao released cards a day early every evening — and
// disagreed with the plan card, which counts due items on the Brazilian day.
function todayKey(): string {
  return todayKeyBR();
}

/**
 * The student's nearest exam date AFTER today (BR day key), or null. A Fórmula MedHelp re-read is offered only
 * while there is one (formulaRereadOffered — Karina 2026-11-19, 20h21).
 */
export async function examAheadFor(userId: string, today: string = todayKey()): Promise<string | null> {
  const admin = createAdminClient();
  // An enrollment without an access level gives no access (MedHelp 60D independente): its exam date never counts.
  const { data } = await admin
    .from("user_cohort_memberships")
    .select("cohort:cohorts(test_date)")
    .eq("user_id", userId)
    .not("access_level", "is", null);
  return (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((data ?? []) as any[])
      .map((m) => (m.cohort?.test_date ? toDateKeyBR(m.cohort.test_date as string) : ""))
      .filter((d) => d && d > today)
      .sort()[0] ?? null
  );
}

// ── Counts ─────────────────────────────────────────────────────────────────────

/**
 * The Revalida Revisão reads ONLY its own item types. ClinAct shares the
 * review_schedule table (item_type='clinact_case') but has its own queue at
 * /clinact/treinar — the two products must never mix queues.
 */
export const REVALIDA_REVIEW_TYPES = ["flashcard", "quiz_question", "memorecard"] as const;

/**
 * The Revalida review types the viewer may be offered now: without MemoreCards while the MedHelp 60D is closed for
 * them (lib/review/d60-review-gate.ts). The 60D questions are taken out separately (hiddenD60QuestionRows).
 */
async function offeredReviewTypes(): Promise<string[]> {
  return (await d60ClosedForViewer())
    ? REVALIDA_REVIEW_TYPES.filter((t) => t !== "memorecard")
    : [...REVALIDA_REVIEW_TYPES];
}

/** A review_schedule.due_date (a `date`) on or before the BR day key `today` — the same test as `.lte("due_date", today)`. */
function dueBy(dueDate: string | null, today: string): boolean {
  return !!dueDate && String(dueDate).slice(0, 10) <= today;
}

export interface ReviewCounts {
  /** Non-suspended items due on/before today (all types). */
  dueTotal: number;
  dueFlashcards: number;
  dueQuiz: number;
  /** "Só as que errei" — non-suspended items whose last grade was incorrect
   *  (repetitions reset to 0), regardless of due date. */
  wrongTotal: number;
}

export async function getReviewCounts(userId: string): Promise<ReviewCounts> {
  const admin = createAdminClient();
  const today = todayKey();

  // A 60D-only student: only the rows their scope allows (Fórmula "Quero revisar", MemoreCards, wrong Simulado 100Q).
  if ((await reviewScopeFor(userId)) === "medhelp60") {
    return reviewCountsFrom(await loadAllowedScheduleRows(userId), today);
  }

  // While the MedHelp 60D is closed for the viewer, its items are not counted (MemoreCards, 60D questions).
  const [types, hidden] = await Promise.all([offeredReviewTypes(), hiddenD60QuestionRows(userId)]);
  const live = hidden.filter((r) => !r.suspended);
  const hiddenDue = live.filter((r) => dueBy(r.due_date, today)).length;
  const hiddenWrong = live.filter((r) => r.repetitions === 0).length;

  const due = () =>
    admin
      .from("review_schedule")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
      .in("item_type", types)
      .eq("suspended", false)
      .lte("due_date", today);

  const [{ count: dueTotal }, { count: dueFlashcards }, { count: dueQuiz }, { count: wrongTotal }] =
    await Promise.all([
      due(),
      due().eq("item_type", "flashcard"),
      due().eq("item_type", "quiz_question"),
      admin
        .from("review_schedule")
        .select("*", { count: "exact", head: true })
        .eq("user_id", userId)
        .in("item_type", types)
        .eq("suspended", false)
        .eq("repetitions", 0),
    ]);

  return {
    dueTotal: Math.max(0, (dueTotal ?? 0) - hiddenDue),
    dueFlashcards: dueFlashcards ?? 0,
    dueQuiz: Math.max(0, (dueQuiz ?? 0) - hiddenDue),
    wrongTotal: Math.max(0, (wrongTotal ?? 0) - hiddenWrong),
  };
}

/**
 * Single lightweight count for the nav badge: items due on/before today. Fórmula re-reads count only while the
 * student has an exam ahead — the same rule as the Revisão list (formulaRereadOffered).
 */
export async function getDueReviewCount(userId: string): Promise<number> {
  const admin = createAdminClient();
  const today = todayKey();
  // A 60D-only student: the same arithmetic over the allowed rows only (never "everything except…", which would count
  // a flashcard or an ordinary question left over from an earlier life as a full student).
  if ((await reviewScopeFor(userId)) === "medhelp60") {
    const [rows, examAhead, paused] = await Promise.all([
      loadAllowedScheduleRows(userId),
      examAheadFor(userId, today),
      d60RereadsPaused(userId, admin),
    ]);
    return dueBadgeFrom(rows, today, examAhead, paused);
  }
  const due = () =>
    admin
      .from("review_schedule")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("suspended", false)
      .lte("due_date", today);
  const [{ count }, { count: formula }, { count: memore }, examAhead, paused, closed, hidden] = await Promise.all([
    due().neq("item_type", "formula").neq("item_type", "memorecard"),
    due().eq("item_type", "formula"),
    due().eq("item_type", "memorecard"),
    examAheadFor(userId, today),
    // Revalida Plus between its two MedHelp 60D cycles: the 60D re-reads wait (lib/medhelp60/cycle.ts).
    d60RereadsPaused(userId, admin),
    // The MedHelp 60D closed for the viewer: none of its items count (lib/review/d60-review-gate.ts).
    d60ClosedForViewer(),
    hiddenD60QuestionRows(userId),
  ]);
  const hiddenDue = hidden.filter((r) => !r.suspended && dueBy(r.due_date, today)).length;
  const base = Math.max(0, (count ?? 0) - hiddenDue);
  if (paused || closed) return base;
  return base + (memore ?? 0) + (examAhead ? (formula ?? 0) : 0);
}

// ── Items ──────────────────────────────────────────────────────────────────────

export type ReviewItem =
  | {
      kind: "flashcard";
      id: number;
      specialtyId: number | null;
      text: string;
      answer: string;
      image_url: string | null;
      tip: string | null;
      /** The card's stored schedule — the four buttons show the next interval from it. Null = none. */
      schedule: CardSchedule | null;
    }
  | {
      kind: "quiz";
      id: number;
      specialtyId: number | null;
      question: string;
      answers: { text: string; correct: boolean; feedback: string }[];
      explanation_html: string | null;
      media_url: string | null;
      /** Official question annulled by Inep (exam_questions.annulled, shared by its copies); null = not official. */
      annulled?: boolean | null;
      /**
       * Where to study the topic after a miss: its Resumo, else its Revalida Up
       * page. Null when it has neither — the link is then hidden (never a link to
       * more questions).
       */
      remediation: Remediation | null;
      /**
       * "Gabarito atualizado" (Karina 2026-12-10, Etapa 3): the key letters of the student's earlier answer, when
       * the key was corrected after it. Set by the session page (lib/quiz/key-update-notices.ts).
       */
      keyUpdatedFrom?: string;
      /** "annulled": the question was annulled by Inep after the answer (Karina 2026-12-11). */
      keyUpdatedKind?: "key" | "annulled";
    };

export type ReviewMode = "due" | "wrong" | "weak";

/**
 * The reviewable items for a session, joined to their content and interleaved by
 * kind (quiz ↔ flashcard) so a session mixes retrieval formats. `mode`:
 *  - "due"   → items due on/before today (the daily queue)
 *  - "wrong" → items last answered incorrectly, any due date ("só as que errei")
 *  - "weak"  → items from the user's weakest specialties, any due date
 */
export async function getReviewItems(
  userId: string,
  mode: ReviewMode = "due",
  limit = 60,
): Promise<ReviewItem[]> {
  const admin = createAdminClient();
  const today = todayKey();

  // A 60D-only student: only the allowed rows, "Pontos fracos" does not exist (it needs the whole question bank), and
  // no support link to a Resumo or a Revalida Up page (outside their scope).
  const only60d = (await reviewScopeFor(userId)) === "medhelp60";
  if (only60d && mode === "weak") return [];

  let weakIds: number[] = [];
  if (mode === "weak") {
    weakIds = (await weakSpecialtyIds(admin, userId)).ids;
    if (weakIds.length === 0) return [];
  }

  let sched: {
    item_type: string;
    item_id: number;
    specialty_id: number | null;
    ease_factor?: unknown;
    interval_days?: unknown;
    repetitions?: unknown;
    lapses?: unknown;
    due_date?: unknown;
  }[];
  if (only60d) {
    sched = sessionRowsFrom(await loadAllowedScheduleRows(userId), mode === "wrong" ? "wrong" : "due", today, limit);
  } else {
    // While the MedHelp 60D is closed for the viewer: no MemoreCards and no 60D question (lib/review/d60-review-gate.ts).
    const [types, hidden] = await Promise.all([offeredReviewTypes(), hiddenD60QuestionRows(userId)]);
    const hiddenIds = new Set(hidden.map((r) => r.item_id));
    let q = admin
      .from("review_schedule")
      .select("item_type, item_id, specialty_id, ease_factor, interval_days, repetitions, lapses, due_date")
      .eq("user_id", userId)
      .in("item_type", types)
      .eq("suspended", false);

    if (mode === "due") {
      q = q.lte("due_date", today).order("due_date", { ascending: true });
    } else if (mode === "wrong") {
      q = q.eq("repetitions", 0).order("last_reviewed_at", { ascending: true, nullsFirst: true });
    } else {
      q = q.in("specialty_id", weakIds).order("due_date", { ascending: true });
    }

    // Read past the hidden rows so the session still gets `limit` items.
    const { data: rows } = await q.limit(limit + hiddenIds.size);
    sched = (rows ?? [])
      .filter((r) => !(r.item_type === "quiz_question" && hiddenIds.has(Number(r.item_id))))
      .slice(0, limit);
  }
  if (sched.length === 0) return [];

  const flashIds = sched.filter((r) => r.item_type === "flashcard").map((r) => r.item_id as number);
  const quizIds = sched.filter((r) => r.item_type === "quiz_question").map((r) => r.item_id as number);

  const [flashRes, quizRes] = await Promise.all([
    flashIds.length
      ? admin.from("flashcard_items").select("id, text, answer, image_url, tip").in("id", flashIds)
      : Promise.resolve({ data: [] as unknown[] }),
    quizIds.length
      ? admin
          .from("quiz_questions")
          .select("id, question, answers, explanation_html, media_url, page_id, exam:exam_questions(annulled)")
          .in("id", quizIds)
      : Promise.resolve({ data: [] as unknown[] }),
  ]);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const flashById = new Map((flashRes.data ?? []).map((f: any) => [f.id as number, f]));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const quizById = new Map((quizRes.data ?? []).map((qq: any) => [qq.id as number, qq]));

  const remediationByQuestion = only60d
    ? new Map<number, Remediation>()
    : await remediationForQuestions(
        admin,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (quizRes.data ?? []).map((qq: any) => ({ id: qq.id as number, page_id: qq.page_id as number })),
      );

  const items: ReviewItem[] = [];
  for (const r of sched) {
    if (r.item_type === "flashcard") {
      const f = flashById.get(r.item_id as number);
      if (f) {
        items.push({
          kind: "flashcard",
          id: r.item_id as number,
          specialtyId: (r.specialty_id as number | null) ?? null,
          text: f.text ?? "",
          answer: f.answer ?? "",
          image_url: f.image_url ?? null,
          tip: f.tip ?? null,
          schedule: scheduleFromRow(r),
        });
      }
    } else if (r.item_type === "quiz_question") {
      const qq = quizById.get(r.item_id as number);
      if (qq) {
        items.push({
          kind: "quiz",
          id: r.item_id as number,
          specialtyId: (r.specialty_id as number | null) ?? null,
          question: qq.question ?? "",
          answers: Array.isArray(qq.answers) ? qq.answers : [],
          explanation_html: qq.explanation_html ?? null,
          media_url: qq.media_url ?? null,
          annulled: examAnnulled(qq),
          remediation: remediationByQuestion.get(qq.id as number) ?? null,
        });
      }
    }
  }

  return interleaveByKind(items);
}

/**
 * All reviewable items for a single page (quiz questions + flashcards), regardless
 * of due date or enrollment — powers the per-page "Revisar de novo" on-demand
 * session. Grading still updates each item's SM-2 schedule.
 *
 * SECURITY: reads via the service-role client (RLS bypassed) and does NOT itself
 * authorize access to `pageId`. Callers MUST gate first — verify the page is
 * published and the viewer has membership + any module access (e.g. MedHelp 60D),
 * exactly as the [specialty]/[slug] content route does. The /app/revisao/sessao
 * route performs this check before calling.
 */
export async function getPageReviewItems(
  pageId: number,
  limit = 60,
  /** The viewer — to read each flashcard's schedule for the interval preview. Optional. */
  userId: string | null = null,
): Promise<ReviewItem[]> {
  const admin = createAdminClient();

  const { data: page } = await admin
    .from("pages")
    .select("id, slug, specialty_id")
    .eq("id", pageId)
    .single();
  if (!page) return [];

  const specialtyId = (page.specialty_id as number | null) ?? null;

  // A 60D-only student: no flashcards, and of the page's questions only the ones the allow-list names AND the student
  // has chosen for review (a Simulado 100Q answer never enters the Revisão by itself); no support links.
  const only60d = userId != null && (await reviewScopeFor(userId)) === "medhelp60";
  const chosenQuestions = only60d && userId
    ? new Set(
        (await loadAllowedScheduleRows(userId))
          .filter((r) => r.item_type === "quiz_question" && !r.suspended)
          .map((r) => Number(r.item_id)),
      )
    : null;

  const [quizRes, flashRes] = await Promise.all([
    admin
      .from("quiz_questions")
      .select("id, question, answers, explanation_html, media_url, exam:exam_questions(annulled)")
      .eq("page_id", pageId)
      .order("position")
      .limit(limit),
    only60d
      ? Promise.resolve({ data: [] as unknown[] })
      : admin
          .from("flashcard_items")
          .select("id, text, answer, image_url, tip")
          .eq("page_id", pageId)
          .order("group_position")
          .order("position")
          .limit(limit),
  ]);
  // A 60D-only student sees only the questions in their own queue (the wrong 100Q questions they chose).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const quizRows = ((quizRes.data ?? []) as any[]).filter((qq) => !chosenQuestions || chosenQuestions.has(Number(qq.id)));

  const remediationByQuestion = only60d
    ? new Map<number, Remediation>()
    : await remediationForQuestions(
        admin,
        quizRows.map((qq) => ({ id: qq.id as number, page_id: pageId })),
      );

  const items: ReviewItem[] = [];
  for (const qq of quizRows) {
    items.push({
      kind: "quiz",
      id: qq.id as number,
      specialtyId,
      question: qq.question ?? "",
      answers: Array.isArray(qq.answers) ? qq.answers : [],
      explanation_html: qq.explanation_html ?? null,
      media_url: qq.media_url ?? null,
      annulled: examAnnulled(qq),
      remediation: remediationByQuestion.get(qq.id as number) ?? null,
    });
  }
  // Each flashcard's schedule (preview above the four buttons) — only the viewer's own rows.
  const scheduleById = new Map<number, CardSchedule>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const flashRows = (flashRes.data ?? []) as any[];
  if (userId && flashRows.length > 0) {
    const { data: sRows } = await admin
      .from("review_schedule")
      .select("item_id, ease_factor, interval_days, repetitions, lapses, due_date")
      .eq("user_id", userId)
      .eq("item_type", "flashcard")
      .in("item_id", flashRows.map((f) => f.id as number));
    for (const row of sRows ?? []) {
      const sc = scheduleFromRow(row);
      if (sc) scheduleById.set(row.item_id as number, sc);
    }
  }
  for (const f of flashRows) {
    items.push({
      kind: "flashcard",
      id: f.id as number,
      specialtyId,
      text: f.text ?? "",
      answer: f.answer ?? "",
      image_url: f.image_url ?? null,
      tip: f.tip ?? null,
      schedule: scheduleById.get(f.id as number) ?? null,
    });
  }

  return interleaveByKind(items);
}

/** Round-robin merge so quiz and flashcard items alternate where possible. */
function interleaveByKind(items: ReviewItem[]): ReviewItem[] {
  const quiz = items.filter((i) => i.kind === "quiz");
  const flash = items.filter((i) => i.kind === "flashcard");
  const out: ReviewItem[] = [];
  let qi = 0;
  let fi = 0;
  while (qi < quiz.length || fi < flash.length) {
    if (qi < quiz.length) out.push(quiz[qi++]);
    if (fi < flash.length) out.push(flash[fi++]);
  }
  return out;
}

// ── Weak areas ──────────────────────────────────────────────────────────────────

/**
 * The user's weakest specialties by quiz accuracy (lowest first), restricted to
 * specialties with enough attempts to be meaningful. Drives the "Pontos fracos"
 * review mode and its hub label.
 */
async function weakSpecialtyIds(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: any,
  userId: string,
  topN = 3,
): Promise<{ ids: number[]; names: string[] }> {
  const { data: attempts } = await admin
    .from("quiz_attempts")
    .select("specialty_id, is_correct")
    .eq("user_id", userId)
    .not("specialty_id", "is", null);

  const acc = new Map<number, { t: number; c: number }>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const a of (attempts ?? []) as any[]) {
    if (a.is_correct === null) continue; // annulled answer: no hit, no miss (Karina 2026-12-11)
    const b = acc.get(a.specialty_id) ?? { t: 0, c: 0 };
    b.t++;
    if (a.is_correct) b.c++;
    acc.set(a.specialty_id, b);
  }

  const ranked = [...acc.entries()]
    .filter(([, v]) => v.t >= 3) // need a few attempts before calling a specialty "weak"
    .map(([id, v]) => ({ id, pct: v.c / v.t }))
    .sort((a, b) => a.pct - b.pct)
    .slice(0, topN);

  const ids = ranked.map((r) => r.id);
  if (ids.length === 0) return { ids: [], names: [] };

  const { data: specs } = await admin.from("specialties").select("id, name").in("id", ids);
  const nameById = new Map(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (specs ?? []).map((s: any) => [s.id as number, s.name as string]),
  );
  return { ids, names: ids.map((id) => nameById.get(id)).filter(Boolean) as string[] };
}

export interface WeakAreaForReview {
  count: number;
  names: string[];
  specialtyIds: number[];
}

/** Count of reviewable items in the user's weakest specialties, plus their names. */
export async function getWeakAreaForReview(userId: string): Promise<WeakAreaForReview> {
  // "Pontos fracos" needs the full question bank: it does not exist for a 60D-only student.
  if ((await reviewScopeFor(userId)) === "medhelp60") return { count: 0, names: [], specialtyIds: [] };
  const admin = createAdminClient();
  const { ids, names } = await weakSpecialtyIds(admin, userId);
  if (ids.length === 0) return { count: 0, names: [], specialtyIds: [] };

  // While the MedHelp 60D is closed for the viewer, its items are not counted (MemoreCards, Fórmula, 60D questions).
  // With the 60D open the count is exactly as before.
  const [closed, hidden] = await Promise.all([d60ClosedForViewer(), hiddenD60QuestionRows(userId)]);
  const weak = new Set(ids);
  const hiddenWeak = hidden.filter((r) => !r.suspended && r.specialty_id != null && weak.has(Number(r.specialty_id))).length;
  let q = admin
    .from("review_schedule")
    .select("*", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("suspended", false)
    .in("specialty_id", ids);
  if (closed) q = q.neq("item_type", "memorecard").neq("item_type", "formula");
  const { count } = await q;

  return { count: Math.max(0, (count ?? 0) - hiddenWeak), names, specialtyIds: ids };
}

// ── MemoreCards re-read ──────────────────────────────────────────────────────

/**
 * One pending re-read on the Revisão page. `href` opens it in REVIEW MODE (`?revisao=1`, lib/review/review-mode.ts):
 * "Concluir revisão" instead of "Próximo tema" / "Próximo tópico". `due` = BR day key. The list is in
 * `orderRereadQueue` order — the same order "Próxima revisão" follows.
 */
export type RereadDeck = RereadQueueItem;

/** MemoreCard decks due for a re-read (deck-level, passive — links to the deck). Every pending one, in list order. */
export async function getMemorecardRereadDue(userId: string): Promise<RereadDeck[]> {
  const admin = createAdminClient();
  const today = todayKey();
  // Not offered while the 60D is closed between a Plus student's two cycles (the deck would not open)…
  if (await d60RereadsPaused(userId, admin)) return [];
  // …nor whenever the MedHelp 60D is closed for the viewer: their turma before the opening, or the turma an admin is
  // previewing (Karina 2026-12-09). The rows stay; the list comes back by itself when the 60D opens.
  if (await d60ClosedForViewer()) return [];

  // A 60D-only student: only decks the allow-list names (MemoreCards themes with cards, legacy module-1 decks).
  const rows =
    (await reviewScopeFor(userId)) === "medhelp60"
      ? rereadRowsFrom(await loadAllowedScheduleRows(userId), "memorecard", today)
      : (
          await admin
            .from("review_schedule")
            .select("item_id, due_date")
            .eq("user_id", userId)
            .eq("item_type", "memorecard")
            .eq("suspended", false)
            .lte("due_date", today)
            .order("due_date", { ascending: true })
            // Every pending theme (was 20: the counter stopped at 20 and "Próxima revisão" could not reach the rest).
            .limit(1000)
        ).data;

  const ids = (rows ?? []).map((r) => r.item_id as number);
  const dueOf = new Map((rows ?? []).map((r) => [r.item_id as number, toDateKeyBR(r.due_date as string)]));
  if (ids.length === 0) return [];

  const { data: pages } = await admin
    .from("pages")
    .select("id, slug, title, specialty_id, view")
    .in("id", ids);

  const specIds = [...new Set((pages ?? []).map((p) => p.specialty_id).filter(Boolean))] as number[];
  const { data: specs } = specIds.length
    ? await admin.from("specialties").select("id, slug").in("id", specIds)
    : { data: [] as { id: number; slug: string }[] };
  const specSlug = new Map((specs ?? []).map((s) => [s.id as number, s.slug as string]));

  // A theme whose cards were all removed in a later update has nothing to re-read: not offered
  // (its schedule row stays, and it comes back by itself if cards are delivered again).
  const themeIds = (pages ?? []).filter((p) => p.view === "revalida-up").map((p) => p.id as number);
  const { data: cardRows } = themeIds.length
    ? await admin.from("memorecard_items").select("topic_page_id").in("topic_page_id", themeIds).eq("position", 1)
    : { data: [] as { topic_page_id: number }[] };
  const withCards = new Set((cardRows ?? []).map((c) => Number(c.topic_page_id)));

  return orderRereadQueue(
    (pages ?? [])
      .filter((p) => p.view !== "revalida-up" || withCards.has(Number(p.id)))
      .map((p) => {
        const ss = p.specialty_id ? specSlug.get(p.specialty_id as number) : null;
        const due = dueOf.get(p.id as number) ?? today;
        // MemoreCards v2 enrol a THEME, keyed by its Revalida Up page: re-reading it
        // means reopening the viewer on that theme (in review mode), not the Revalida Up text.
        if (p.view === "revalida-up" && ss) {
          return {
            pageId: p.id as number,
            title: themeTitle(p.title as string),
            href: withReviewParam(`/app/memorecards/${ss}?tema=${themeSlug(p.slug as string)}`),
            due,
          };
        }
        return {
          pageId: p.id as number,
          title: (p.title as string) ?? "Memorecards",
          href: ss ? `/app/${ss}/${p.slug}` : `/app/${p.slug}`,
          due,
        };
      }),
  );
}

// ── Fórmula MedHelp re-read (the student's choice, Karina 2026-11-19) ─────────

/**
 * Fórmula MedHelp pages the student chose to review ("Quero revisar") whose re-read is due. Same shape as the
 * MemoreCards re-read; never part of the question/flashcard session.
 */
export async function getFormulaRereadDue(userId: string): Promise<RereadDeck[]> {
  const admin = createAdminClient();
  const today = todayKey();
  // Offered only while the student has an exam ahead (Karina 2026-11-19, 20h21): a step that fell on or after the
  // exam day was never moved to the eve, and is not offered once that exam is past.
  if (!(await examAheadFor(userId, today))) return [];
  // …nor while the 60D is closed between a Plus student's two cycles (the page would not open)…
  if (await d60RereadsPaused(userId, admin)) return [];
  // …nor whenever the MedHelp 60D is closed for the viewer (Karina 2026-12-09; lib/review/d60-review-gate.ts).
  if (await d60ClosedForViewer()) return [];

  // A 60D-only student: only Fórmula MedHelp pages of module 1 that they chose to review (the allow-list).
  const rows =
    (await reviewScopeFor(userId)) === "medhelp60"
      ? rereadRowsFrom(await loadAllowedScheduleRows(userId), "formula", today)
      : (
          await admin
            .from("review_schedule")
            .select("item_id, due_date")
            .eq("user_id", userId)
            .eq("item_type", "formula")
            .eq("suspended", false)
            .lte("due_date", today)
            .order("due_date", { ascending: true })
            .limit(1000)
        ).data;

  const ids = (rows ?? []).map((r) => r.item_id as number);
  const dueOf = new Map((rows ?? []).map((r) => [r.item_id as number, toDateKeyBR(r.due_date as string)]));
  if (ids.length === 0) return [];

  const { data: pages } = await admin
    .from("pages")
    .select("id, slug, title, specialty_id, status")
    .in("id", ids)
    .eq("status", "publish");

  const specIds = [...new Set((pages ?? []).map((p) => p.specialty_id).filter(Boolean))] as number[];
  const { data: specs } = specIds.length
    ? await admin.from("specialties").select("id, slug").in("id", specIds)
    : { data: [] as { id: number; slug: string }[] };
  const specSlug = new Map((specs ?? []).map((s) => [s.id as number, s.slug as string]));

  return orderRereadQueue(
    (pages ?? []).map((p) => {
      const ss = p.specialty_id ? specSlug.get(p.specialty_id as number) : null;
      return {
        pageId: p.id as number,
        title: (p.title as string) ?? "Fórmula MedHelp",
        // Opened in review mode: "Concluir revisão" at the end, never "Próximo tópico".
        href: withReviewParam(ss ? `/app/${ss}/${p.slug}` : `/app/${p.slug}`),
        due: dueOf.get(p.id as number) ?? today,
      };
    }),
  );
}

// ── Stats (for /relatorio) ───────────────────────────────────────────────────

export interface ReviewStats {
  scheduled: number; // total non-suspended items in the system
  dueToday: number; // due_date <= today
  overdue: number; // due_date < today
  wrong: number; // last grade incorrect (repetitions = 0)
  mastered: number; // well-spaced (interval_days >= 21)
}

export async function getReviewStats(userId: string): Promise<ReviewStats> {
  const admin = createAdminClient();
  const today = todayKey();
  // A 60D-only student: the allowed rows only.
  if ((await reviewScopeFor(userId)) === "medhelp60") {
    return reviewStatsFrom(await loadAllowedScheduleRows(userId), today);
  }
  const base = () =>
    admin
      .from("review_schedule")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("suspended", false);

  const [{ count: scheduled }, { count: dueToday }, { count: overdue }, { count: wrong }, { count: mastered }] =
    await Promise.all([
      base(),
      base().lte("due_date", today),
      base().lt("due_date", today),
      base().eq("repetitions", 0),
      base().gte("interval_days", 21),
    ]);

  return {
    scheduled: scheduled ?? 0,
    dueToday: dueToday ?? 0,
    overdue: overdue ?? 0,
    wrong: wrong ?? 0,
    mastered: mastered ?? 0,
  };
}

// ── Remediation: a missed question → the topic's Resumo (else Revalida Up) ─────

/**
 * R1 (Karina 2026-11-12): the link follows the QUESTION's own Meu Plano topic, not
 * the section it is filed in — an artrite séptica question inside Outros › Ortopedia
 * goes to Artrite Infecciosa's Resumo, an osteomielite one to Osteomielite's.
 * Rules in pickRemediation (lib/review/remediation.ts). Records not identified yet
 * (or the R1 tables missing) keep the section-based link below.
 */
// Exported for scripts/revisao-remediacao-verificacao.ts (before/after check of the links work, 2026-12-14).
export async function remediationForQuestions(
  admin: ReturnType<typeof createAdminClient>,
  questions: { id: number; page_id: number }[],
): Promise<Map<number, Remediation>> {
  const out = new Map<number, Remediation>();
  if (questions.length === 0) return out;
  const pageIds = [...new Set(questions.map((q) => q.page_id).filter(Boolean))];
  const [byPage, { data: origins, error: originErr }] = await Promise.all([
    remediationFor(admin, pageIds),
    admin
      .from("quiz_questions")
      .select("id, exam_question_id")
      .in("id", questions.map((q) => q.id))
      .not("exam_question_id", "is", null),
  ]);

  const originOf = new Map<number, number>();
  if (!originErr) for (const r of origins ?? []) originOf.set(Number(r.id), Number(r.exam_question_id));

  const examIds = [...new Set(originOf.values())];
  const [{ data: exams }, { data: sectionLinks }] = await Promise.all([
    examIds.length
      ? admin.from("exam_questions").select("id, topic_id").in("id", examIds)
      : Promise.resolve({ data: [] as { id: number; topic_id: number | null }[] }),
    pageIds.length
      ? admin.from("topic_question_links").select("page_id, topic_id").eq("is_primary", true).in("page_id", pageIds).limit(5000)
      : Promise.resolve({ data: [] as { page_id: number; topic_id: number }[] }),
  ]);
  const topicOfExam = new Map((exams ?? []).map((e) => [Number(e.id), e.topic_id == null ? null : Number(e.topic_id)]));
  const topicsOfSection = new Map<number, Set<number>>();
  for (const l of sectionLinks ?? []) {
    const s = topicsOfSection.get(Number(l.page_id)) ?? new Set<number>();
    s.add(Number(l.topic_id));
    topicsOfSection.set(Number(l.page_id), s);
  }

  // The topics' own Resumo / Revalida Up (published pages only). Ordered by link id: when a topic has more than one
  // Resumo, the first one linked is the one offered, so linking a complementary Resumo never replaces it
  // (Karina 2026-12-14, 1a276da027c85d94).
  const topicIds = [...new Set([...topicOfExam.values()].filter((t): t is number => t != null))];
  const { data: tc } = topicIds.length
    ? await admin
        .from("topic_content")
        .select("topic_id, resource_type, page_id")
        .in("topic_id", topicIds)
        .in("resource_type", ["resumo", "revalida_up"])
        .order("id")
    : { data: [] as { topic_id: number; resource_type: string; page_id: number }[] };
  // The Resumo chosen for pedagogical relevance (Karina 2026-12-15, 1a27746febf5f7fa): per exam question first, then
  // per topic (one of the topic's own Resumos). Without one, the rules below apply unchanged.
  const [{ data: indQ }, { data: indT }] = await Promise.all([
    examIds.length
      ? admin.from("review_material_indications").select("exam_question_id, page_id").eq("scope", "questao").in("exam_question_id", examIds)
      : Promise.resolve({ data: [] as { exam_question_id: number; page_id: number }[] }),
    topicIds.length
      ? admin.from("review_material_indications").select("topic_id, page_id").eq("scope", "tema").in("topic_id", topicIds)
      : Promise.resolve({ data: [] as { topic_id: number; page_id: number }[] }),
  ]);
  const indicatedForExam = new Map((indQ ?? []).map((r) => [Number(r.exam_question_id), Number(r.page_id)]));
  const indicatedForTopic = new Map((indT ?? []).map((r) => [Number(r.topic_id), Number(r.page_id)]));
  const tcPageIds = [
    ...new Set([...(tc ?? []).map((r) => Number(r.page_id)), ...indicatedForExam.values(), ...indicatedForTopic.values()]),
  ];
  const { data: tcPages } = tcPageIds.length
    ? await admin.from("pages").select("id, slug, specialty_id, view").eq("status", "publish").in("id", tcPageIds)
    : { data: [] as { id: number; slug: string; specialty_id: number | null; view: string | null }[] };
  const specIds = [...new Set((tcPages ?? []).map((p) => p.specialty_id).filter(Boolean))] as number[];
  const { data: specs } = specIds.length
    ? await admin.from("specialties").select("id, slug").in("id", specIds)
    : { data: [] as { id: number; slug: string }[] };
  const specSlug = new Map((specs ?? []).map((s) => [Number(s.id), s.slug as string]));
  const pageOk = new Map((tcPages ?? []).map((p) => [Number(p.id), p]));
  const resumoHrefOf = (pageId: number): string | null => {
    const p = pageOk.get(pageId);
    if (!p || p.view !== "resumos") return null;
    const ss = p.specialty_id ? specSlug.get(Number(p.specialty_id)) : null;
    return ss ? `/app/${ss}/${p.slug}` : `/app/${p.slug}`;
  };
  const links = new Map<number, TopicLinks>();
  // A topic's indication counts only while that Resumo is still linked to the topic.
  for (const r of tc ?? []) {
    if (r.resource_type !== "resumo" || indicatedForTopic.get(Number(r.topic_id)) !== Number(r.page_id)) continue;
    const href = resumoHrefOf(Number(r.page_id));
    if (href) links.set(Number(r.topic_id), { resumoHref: href });
  }
  for (const r of tc ?? []) {
    const p = pageOk.get(Number(r.page_id));
    if (!p) continue;
    const want = r.resource_type === "resumo" ? "resumos" : "revalida-up";
    if (p.view !== want) continue;
    const ss = p.specialty_id ? specSlug.get(Number(p.specialty_id)) : null;
    const href = ss ? `/app/${ss}/${p.slug}` : `/app/${p.slug}`;
    const cur = links.get(Number(r.topic_id)) ?? {};
    if (r.resource_type === "resumo") cur.resumoHref ??= href;
    else cur.revalidaUpHref ??= href;
    links.set(Number(r.topic_id), cur);
  }

  for (const q of questions) {
    const origin = originOf.get(q.id);
    const indicated = origin != null ? indicatedForExam.get(origin) : undefined;
    const indicatedHref = indicated != null ? resumoHrefOf(indicated) : null;
    if (indicatedHref) {
      out.set(q.id, { href: indicatedHref, label: REMEDIATION_LABELS.resumo });
      continue;
    }
    const r = pickRemediation({
      identified: origin != null,
      topicId: origin != null ? topicOfExam.get(origin) ?? null : null,
      topicLinks: links,
      sectionTopics: topicsOfSection.get(q.page_id) ?? new Set(),
      sectionRemediation: byPage.get(q.page_id) ?? null,
    });
    if (r) out.set(q.id, r);
  }
  return out;
}

/**
 * For each Questões page: its topic's Resumo page (Karina's choice), else its
 * Revalida Up page, as an /app href + the matching label. Pages with neither get
 * no entry and the link is hidden.
 */
async function remediationFor(
  admin: ReturnType<typeof createAdminClient>,
  pageIds: number[],
): Promise<Map<number, Remediation>> {
  const out = new Map<number, Remediation>();
  if (pageIds.length === 0) return out;

  const { data: sources } = await admin.from("pages").select("id, slug").in("id", pageIds);
  const wanted = (sources ?? []).map((p) => resumoSlugFor(p.slug as string));
  const [{ data: resumos }, upHrefs] = await Promise.all([
    wanted.length
      ? admin
          .from("pages")
          .select("slug, specialty_id")
          .eq("view", "resumos")
          .eq("status", "publish")
          .neq("type", "blurb-nav-hub")
          .in("slug", wanted)
      : Promise.resolve({ data: [] as { slug: string; specialty_id: number | null }[] }),
    revalidaUpHrefs(admin, pageIds),
  ]);

  const specIds = [...new Set((resumos ?? []).map((r) => r.specialty_id).filter(Boolean))] as number[];
  const { data: specs } = specIds.length
    ? await admin.from("specialties").select("id, slug").in("id", specIds)
    : { data: [] as { id: number; slug: string }[] };
  const specSlug = new Map((specs ?? []).map((sp) => [sp.id as number, sp.slug as string]));
  const resumoBySlug = new Map((resumos ?? []).map((r) => [r.slug as string, r]));

  for (const p of sources ?? []) {
    const r = resumoBySlug.get(resumoSlugFor(p.slug as string));
    if (r) {
      const ss = r.specialty_id ? specSlug.get(r.specialty_id as number) : null;
      out.set(p.id as number, { href: ss ? `/app/${ss}/${r.slug}` : `/app/${r.slug}`, label: REMEDIATION_LABELS.resumo });
      continue;
    }
    const up = upHrefs.get(p.id as number);
    if (up) out.set(p.id as number, { href: up, label: REMEDIATION_LABELS.revalidaUp });
  }
  return out;
}

/**
 * For each Questões page, the Revalida Up page of the same topic, as an /app href.
 * Karina (2026-09-23): the old link went back to the question page itself, i.e. to
 * more questions — the student needs the topic's study material instead.
 *
 * Resolved through the study-plan map (topic_content: topic → its question page AND
 * its Revalida Up page), then by slug (`<topic>-revalida-up`) for pages the map does
 * not cover. A page with no Revalida Up (e.g. a multi-topic mini simulado) gets no
 * entry, and the link is hidden.
 */
async function revalidaUpHrefs(
  admin: ReturnType<typeof createAdminClient>,
  pageIds: number[],
): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (pageIds.length === 0) return out;

  const [{ data: sources }, { data: links }] = await Promise.all([
    admin.from("pages").select("id, slug").in("id", pageIds),
    admin.from("topic_content").select("topic_id, page_id").in("page_id", pageIds),
  ]);
  const topicIds = [...new Set((links ?? []).map((l) => l.topic_id as number))];
  const candidateSlugs = (sources ?? []).map((p) => revalidaUpSlugFor(p.slug as string));

  const [{ data: siblings }, { data: bySlug }] = await Promise.all([
    topicIds.length
      ? admin.from("topic_content").select("topic_id, page_id").in("topic_id", topicIds)
      : Promise.resolve({ data: [] as { topic_id: number; page_id: number }[] }),
    admin
      .from("pages")
      .select("id, slug, specialty_id")
      .eq("view", "revalida-up")
      .eq("status", "publish")
      .in("slug", candidateSlugs),
  ]);
  const siblingIds = [...new Set((siblings ?? []).map((l) => l.page_id as number))];
  const { data: upByTopic } = siblingIds.length
    ? await admin
        .from("pages")
        .select("id, slug, specialty_id")
        .eq("view", "revalida-up")
        .eq("status", "publish")
        .in("id", siblingIds)
    : { data: [] as { id: number; slug: string; specialty_id: number | null }[] };

  const upPages = [...(upByTopic ?? []), ...(bySlug ?? [])];
  const specIds = [...new Set(upPages.map((p) => p.specialty_id).filter(Boolean))] as number[];
  const { data: specs } = specIds.length
    ? await admin.from("specialties").select("id, slug").in("id", specIds)
    : { data: [] as { id: number; slug: string }[] };
  const specSlug = new Map((specs ?? []).map((sp) => [sp.id as number, sp.slug as string]));
  const hrefOf = (p: { slug: string; specialty_id: number | null }) => {
    const ss = p.specialty_id ? specSlug.get(p.specialty_id) : null;
    return ss ? `/app/${ss}/${p.slug}` : `/app/${p.slug}`;
  };

  // topic → its Revalida Up page
  const upIdSet = new Map((upByTopic ?? []).map((p) => [p.id as number, p]));
  const upByTopicId = new Map<number, (typeof upPages)[number]>();
  for (const l of siblings ?? []) {
    const up = upIdSet.get(l.page_id as number);
    if (up && !upByTopicId.has(l.topic_id as number)) upByTopicId.set(l.topic_id as number, up);
  }
  for (const l of links ?? []) {
    const up = upByTopicId.get(l.topic_id as number);
    if (up && !out.has(l.page_id as number)) out.set(l.page_id as number, hrefOf(up));
  }
  // slug fallback for the rest
  const upBySlug = new Map((bySlug ?? []).map((p) => [p.slug as string, p]));
  for (const p of sources ?? []) {
    if (out.has(p.id as number)) continue;
    const up = upBySlug.get(revalidaUpSlugFor(p.slug as string));
    if (up) out.set(p.id as number, hrefOf(up));
  }
  return out;
}
