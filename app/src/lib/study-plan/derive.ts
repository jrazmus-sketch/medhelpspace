/**
 * Study Plan derivation engine — V2.
 *
 * Pure function: given the user's preferences + signals + cohort/content universe,
 * computes today's recommended plan as a list of actionable items with deep-links.
 *
 * V2 changes:
 *  - available_days bitmask + recurring_off_days replace single paused_until
 *  - study_plan_pauses table provides date-range blocks
 *  - Multi-focus specialties (array) replace single focus_specialty_id
 *  - Excluded specialties never appear in plan
 *  - preferred_content_types filter what kinds of items get scheduled
 *  - content_type_weights drive proportional mix
 *  - temp_intensity overrides intensity for a date range
 *  - weakness_sensitivity tunes weak-specialty weighting
 *  - include_60d toggles MedHelp 60D content
 *  - flashcard_daily_cap caps overwhelming flashcard backlogs
 *  - weekly_hours overrides intensity-tier daily minutes when set
 *  - Paused state early-returns (no wasted item-building work)
 *  - questionsTarget/lessonsTarget now actually drive plan size (fixed dead values)
 *  - error-classification tilt: specialties with knowledge-gap errors surface sooner
 *
 * V3 (Karina 2026-11-17 — a schedule, not a list of suggestions):
 *  - the day is filled by MINUTES, never above the student's time: Revisão first,
 *    then the week's mini simulado (through the whole preparation), then new content
 *    (lib/study-plan/schedule.ts);
 *  - each material of a topic finishes on its own evidence and the topic leaves
 *    only when every selected one is done;
 *  - time estimates come from study_plan_settings (/admin/plano) and from the
 *    student's own pace (lib/study-plan/pace.ts);
 *  - the same schedule, run to the eve of the exam, is the FORECAST: what is
 *    expected before the exam, what is not, and what would widen the coverage;
 *  - nothing is stored: the plan is re-derived from real progress on every load.
 *
 * V4 (Karina 2026-11-18 — the student sets the time PER STUDY DAY):
 *  - `daily_minutes` replaces the weekly hours and the Leve/Padrão/Intenso
 *    levels; the weekly total is only a summary (lib/study-plan/availability.ts);
 *  - `temp_daily_minutes` + `temp_daily_until`: a shorter day for a period.
 *
 * V2.1 (planner audit fixes):
 *  - every "today" is the STUDENT's day in America/São_Paulo, never the server's
 *    UTC day (see lib/br-date.ts). Vercel runs UTC, so the old code rolled over
 *    to tomorrow at 21:00 BRT.
 *  - a topic's quiz is retired from the plan by MASTERY, not by a single answered
 *    question. See isPageMastered below.
 */

import { GAP_ERROR_CATEGORIES, type QuizErrorCategory } from "@/lib/quiz-errors";
import { todayKeyBR, toDateKeyBR, dayOfWeekForKey, addDaysKey, diffDaysKey } from "@/lib/br-date";
import { flashcardGroupSlug } from "@/lib/flashcard-group-slug";
import { buildTopicProgress, topicQuizHref, type TopicQuestionIndex } from "./topic-questions";
import { DEFAULT_PLAN_SETTINGS, type PlanSettings } from "./settings";
import { DEFAULT_DAILY_MINUTES } from "./availability";
import { D60_DAYS } from "@/lib/medhelp60/cronograma";
import { withReviewOutcomes, questionsInReview, type QuestionReviewRow } from "./review-outcomes";
import {
  simuladoCadence, simuladoFacts, SIMULADO_FREQUENCIES,
  type SimuladoCatalog, type SimuladoFrequency, type SimuladoCadence,
} from "./simulado";
import { collectionForSlug } from "@/lib/simulado-collections";
import { lessonHref } from "@/lib/study-plan/plan-context";
import {
  medianGapSeconds, resolvePace, QUESTION_GAP_MIN_S, QUESTION_GAP_MAX_S,
  type PaceMode, type ResolvedPace,
} from "./pace";
import {
  simulateSchedule,
  type DayCalendar, type ScheduleInput, type ScheduleResult, type ScheduledDay, type WorkActivity,
} from "./schedule";

export type Phase = "foundation" | "intensification" | "taper";
export type ContentType =
  | "quiz" | "simulado" | "lesson" | "audio" | "flashcards" | "memorecards" | "revalida_up";
export type WeaknessSensitivity = "strict" | "balanced" | "off";

/**
 * The routine the calculations are using — what the page shows as "Sua rotina"
 * (Karina 2026-11-18: the summary must be the configuration actually in force).
 */
export type PlanRoutine = {
  /** Minutes per study day in force today (the reduced time while a reduction is active). */
  dailyMinutes: number;
  /** The student's regular minutes per study day. */
  baseDailyMinutes: number;
  /** A temporary reduction is active today, and its last day. */
  reducedUntil: string | null;
  /** Study days of the week (bit0 = Sunday … bit6 = Saturday), recurring days off removed. */
  studyDayMask: number;
  studyDays: number;
  weeklyMinutes: number;
};

export type PlanItem = {
  kind: ContentType;
  title: string;
  subtitle: string;
  href: string;
  estimatedMinutes: number;
  iconHint: ContentType;
  reason: string;
  specialtyId?: number;
  pageId?: number;
  /** The topic this item belongs to, and how many of its units (questions, cards) are on today. */
  topicId?: number;
  units?: number;
  /**
   * Mini simulado block (Karina 2026-11-17): its own lines — total estimated time,
   * today's part when it is split between days — and the action's label. When
   * present the list shows these instead of `subtitle · ~N min`.
   */
  lines?: string[];
  cta?: string;
  /** A second way out, shown under the block (a mini simulado left for days: "pick another"). */
  secondary?: { label: string; href: string };
  /**
   * PRESENTATION ONLY (Meu Plano visual proposal, Karina 2026-11-30): whether the material of a topic activity was
   * already begun (some questions answered, some cards seen, part of the audio heard) — never read by the schedule.
   */
  status?: "pending" | "in_progress";
  /** PRESENTATION ONLY: the specialty of a topic activity, so the list can group by topic without repeating it. */
  specialtyName?: string;
  /** PRESENTATION ONLY: some material of the topic was already begun or concluded (the topic heading's status). */
  topicStarted?: boolean;
};

/**
 * PRESENTATION ONLY — a material that reached its OWN completion criterion today (Questões all answered ≥70%,
 * Revalida Up / MedVoice concluded, Flashcards every card of the group seen), shown under "Concluídas hoje".
 * Read from today's evidence; never changes the schedule (separate approval item of the visual proposal).
 */
export type DoneTodayItem = {
  kind: "quiz" | "revalida_up" | "flashcards" | "audio";
  topicId: number;
  title: string;
  specialtyName: string;
  href: string;
};

/** One frequency the student may choose, with what it costs and what it does to the forecast. */
export type SimuladoOption = {
  frequency: SimuladoFrequency;
  sessionsPerWeek: number;
  everyWeeks: number;
  /** Average minutes a week the mini simulados take at this frequency. */
  weeklyMinutes: number;
  /** false → the sessions alone exceed the week's study time: never offered as viable. */
  feasible: boolean;
  /** Topics expected before the exam with this frequency (null: no exam date ahead). */
  expectedTopics: number | null;
};

export type SimuladoPlanInfo = {
  /** "Mini simulados" is selected in Conteúdo. */
  enabled: boolean;
  /** What the student saved / what the schedule is using (auto when the saved choice no longer fits). */
  chosen: SimuladoFrequency;
  inForce: SimuladoFrequency;
  /** One session: questions and minutes at the student's pace (an estimate — sessions are not timed). */
  questions: number;
  sessionMinutes: number;
  weeklyStudyMinutes: number;
  pendingTopics: number | null;
  options: SimuladoOption[];
};

export type PauseReason =
  | { type: "recurring_off"; dayName: string }     // plantão
  | { type: "weekly_off"; dayName: string }         // not in available_days
  | { type: "date_range"; from: string; until: string; label: string | null };

export type DerivedPlan = {
  phase: Phase;
  daysToExam: number | null;
  /** The exam date the calculations use (the turma's date, confirmed or estimated). null: none. */
  examDate: string | null;
  routine: PlanRoutine;
  items: PlanItem[];
  totalEstimatedMinutes: number;
  /**
   * "Onde focar": the areas the plan is putting first — the ones the student
   * marked (`prioritized`), then the lowest accuracy. `attempts` = answers given,
   * `correct` = right ones; an area with no answers has accuracy null.
   */
  weakestSpecialties: { id: number; name: string; accuracy: number | null; attempts: number; correct: number; prioritized: boolean }[];
  paused: boolean;
  pauseReason: PauseReason | null;
  nextAvailableDate: string | null;  // when plan resumes if currently paused
  progressToday: {
    questionsAnswered: number;
    lessonsCompleted: number;
    specialtiesTouched: number;
  };
  coverageWarning: { excludedCount: number; percentOfExam: number } | null;
  /** The day's time (minutes) and how much of it today's answers already used. */
  todayBudgetMinutes: number;
  /**
   * Today is inside the MedHelp 60D period (the 60 days before the exam): the plan programmes ONLY the 60D
   * schedule — no mini simulado, no Revisão, no regular-course activity fills the rest of the day (Karina
   * 2026-11-19). The page says so; the regular resources stay open for the student to use by choice.
   */
  inD60Period: boolean;
  /**
   * The turma's exam has already been held (today is AFTER the exam day) and the student still has
   * access — the extra days Karina may give after the exam, or a Revalida Plus student waiting for
   * the passage to the second edition. The plan programmes NOTHING then: no activity, no forecast,
   * no "time used up" (Karina 2026-11-25 §9). The page explains it; every resource stays open.
   */
  examHeld: boolean;
  /**
   * "Registro do curso regular" (Karina 2026-11-19): what the student has done in the regular course, rebuilt on
   * every load from the real history — never frozen at the 60D opening. Each resource counts by its own rule;
   * nothing done in the MedHelp 60D (Simulados 100Q, Fórmula, MemoreCards, checklist ticks) counts here.
   */
  regularRecord: {
    topicsConcluded: number;
    topicsTotal: number;
    questionsAnswered: number;
    miniSimuladosConcluded: number;
    flashcardsStudied: number;
    revalidaUpConcluded: number;
    medvoiceConcluded: number;
  };
  /** "Registro do MedHelp 60D": the 60D checklist (ticks on the 60D page). null outside the 60D period. */
  d60Record: { done: number; available: number; notDelivered: number; percent: number } | null;
  todayDoneMinutes: number;
  /** Today's time is used up while work remains (≠ "nothing left to study"). */
  dayComplete: boolean;
  /** The time estimates in force for this student (lib/study-plan/pace.ts). */
  pace: ResolvedPace;
  /** What is expected before the exam. null when the exam date is unknown. */
  forecast: PlanForecast | null;
  /** Every study day from today to the exam with the minutes placed on it (checks/reports; not rendered). */
  scheduleDays: ScheduledDay[];
  /** Mini simulados: the frequency in force and what each choice would mean. */
  simulado: SimuladoPlanInfo;
  /** PRESENTATION ONLY: materials concluded today, in plan order ("Concluídas hoje"). */
  doneToday?: DoneTodayItem[];
};

export type ForecastTopic = { id: number; name: string; specialtyName: string; tier: string | null };

export type ForecastHint =
  | { kind: "minutes"; extraMinutesPerDay: number; expectedTopics: number; coversAll: boolean }
  | { kind: "day"; dayName: string; expectedTopics: number; coversAll: boolean };

export type PlanForecast = {
  /** Topics with something still to do in the selected materials (Y) / expected before the exam (X). */
  pendingTopics: number;
  expectedTopics: number;
  /** In priority order — the ones the schedule does not reach before the exam. */
  notExpected: ForecastTopic[];
  /** Topics whose selected materials are all done. */
  completedTopics: number;
  /**
   * Topics the schedule reaches before the exam WITHOUT finishing — so "0 expected"
   * (no topic concluded in full) is never read as "nothing will be studied".
   */
  partialTopics: number;
  /**
   * Topics with nothing left to schedule but not concluded: every question
   * answered, accuracy still below 70%, the wrong ones coming back in the Revisão.
   */
  inReviewTopics: number;
  studyDaysLeft: number;
  /**
   * The regular course is scheduled up to the day before the MedHelp 60D begins (60 days before the exam): the
   * study days counted are the ones up to there, and the panel says so.
   */
  endsAtD60: boolean;
  /** The day the MedHelp 60D opens (exam − 60): the regular course is scheduled up to the day before. */
  d60StartKey: string | null;
  minutesPerStudyDay: number;
  /** Minutes still to study / of new content that fit before the exam / actually placed on days. */
  pendingMinutes: number;
  capacityMinutes: number;
  scheduledMinutes: number;
  /** Day the last expected topic ends, when everything fits. */
  finishDay: string | null;
  /** What would widen the coverage. */
  hints: ForecastHint[];
  scope: {
    /** The materials counted, in plan order. */
    countedTypes: ContentType[];
    /** Topics whose MedVoice was left out (it is scheduled only before the last-60-days phase). */
    audioLeftOutTopics: number;
    excludedSpecialties: number;
  };
};

// ── Inputs ────────────────────────────────────────────────────────────────────

export type StudyPlanPrefs = {
  available_days: number;          // bitmask: bit0=Sun .. bit6=Sat
  recurring_off_days: number;       // bitmask
  daily_minutes: number;            // time per study day (the weekly total is derived)
  temp_daily_minutes: number | null; // "Reduzir o tempo de estudo por um período"
  temp_daily_until: string | null;   // last day of the reduction (inclusive)
  weakness_sensitivity: WeaknessSensitivity;
  include_60d: boolean;
  flashcard_daily_cap: number | null;
  preferred_content_types: ContentType[];
  content_type_weights: Record<ContentType, number>;  // pct, sums roughly to 100
  intensification_start_days: number;
  focus_specialty_ids: number[];     // from study_plan_focus_specialties
  excluded_specialty_ids: number[];   // from study_plan_excluded_specialties
  email_weekly_summary: boolean;      // Monday recap email (default on)
  email_daily_plan: boolean;          // opt-in daily plan email (default off)
  pace_mode: PaceMode;                // "Ritmo de estudo" (default auto)
  simulado_frequency: SimuladoFrequency; // mini simulados per week: auto (default) | 1 | 2
};

export type SpecialtyRow = { id: number; name: string; slug: string };

export type PageRow = {
  id: number;
  slug: string;
  title: string;
  type: string;
  specialty_id: number | null;
  track_id: number | null;
  content_module_id: number | null;
  view: string | null;
};

export type TopicRow = {
  id: number;
  name: string;
  slug: string;
  specialty_id: number | null;
  source_page_id: number | null;
  incidence_count: number;
  priority_tier: string | null;   // 'A' | 'B' | 'C' | 'D' | null
  is_pinned: boolean;
};

export type TopicContentRow = {
  topic_id: number;
  resource_type: string;          // quiz | simulado | flashcards | medvoice | revalida_up
  page_id: number | null;
  question_filter: unknown | null;
  /** R4b: the Flashcards group this link opens, by stable id. Absent before schema-patch-r4b. */
  flashcard_group_id?: number | null;
};

export type CohortInfo = {
  test_date: string | null;
  /** INEP confirmed the date. Only a CONFIRMED date that has passed means "the exam was held". */
  date_confirmed?: boolean | null;
};

export type Signals = {
  quizAttempts: { specialty_id: number | null; is_correct: boolean | null; created_at: string; page_id: number; question_id?: number | null; error_category?: string | null; study_topic_id?: number | null }[];
  lessonCompletions: { lesson_id: number; page_id: number; completed_at: string }[];
  reviewDueToday: number;
  lessonsByPageId: Map<number, number>;
  pauses: { pause_from: string; pause_until: string; reason: string | null }[];
  /**
   * page_id → how many quiz questions that page actually holds (from the
   * `quiz_page_question_counts` view). Drives the mastery check below. An empty
   * map is safe: each topic falls back to its own `incidence_count`, which
   * equals the question count for 199 of 211 topics.
   */
  questionCountsByPageId?: Map<number, number>;
  /**
   * R1: which ORIGINAL questions belong to each topic (topic_question_links). When a
   * topic has originals here, its quiz item opens ONLY them (`?tema=` on its main
   * section) and its progress/mastery is computed over them. Absent/null (view not
   * applied, funnel preview) → the section-based behaviour below, unchanged.
   */
  topicIndex?: TopicQuestionIndex | null;
  /**
   * Sizes of each material (views study_plan_*). Absent (funnel preview, patch
   * not applied) → a material has no "done" signal of its own and follows the
   * questions instead, so it can never stall the plan.
   */
  catalog?: {
    /** flashcard_groups.id → cards in the group */
    flashcardGroupSizes: Map<number, number>;
    /** Revalida Up page → its one lesson and its number of insights */
    revalidaUpPages: Map<number, { lessonId: number; insights: number }>;
    /**
     * MedVoice lesson → measured audio length (null = not measured). `hasAudio: false` = the lesson has no
     * recording, or its file is marked unavailable: the plan never schedules it (absent = available).
     */
    medvoiceLessons: Map<number, { durationSeconds: number | null; hasAudio?: boolean }>;
  } | null;
  /**
   * MedHelp 60D (Karina 2026-11-17): the weeks of the 60D schedule that are still ahead or running, with the
   * minutes of their UNTICKED activities. Present only when the student's exam is within the 60 days. The plan
   * shows that time on each study day of the week as ONE block (the 60D items stay on the 60D page) — and, during
   * the whole 60D period, adds NOTHING of its own to the rest of the day (Karina 2026-11-19).
   */
  sixtyD?: {
    weeks: { n: number; startKey: string; endKey: string; pendingMinutes: number; pendingItems: number; hasSimulado: boolean }[];
    /**
     * The whole schedule's checklist (all eight weeks): activities ticked on the 60D page, activities available to
     * tick, and materials not delivered yet (shown on the schedule, not tickable, out of the percentage).
     */
    record?: { done: number; available: number; notDelivered: number };
  } | null;
  /** The student's Flashcards facts (function study_plan_flashcard_facts). */
  flashcards?: {
    /** group → distinct cards answered at least once */
    seenByGroup: Map<number, number>;
    paceSeconds: number | null;
    paceSamples: number;
    attemptsToday: number;
  } | null;
  /** MedVoice lesson → seconds already heard (lesson_progress). */
  audioPositions?: Map<number, number>;
  /**
   * PRESENTATION ONLY: Flashcards group → cards answered for the FIRST time today. Absent → no Flashcards group is
   * listed under "Concluídas hoje" (the schedule never reads it).
   */
  flashcardsFirstSeenToday?: Map<number, number> | null;
  /**
   * The simulado pages with their questions, and where the student's current run
   * of each begins (lib/study-plan/simulado.ts). Absent → the plan cannot tell a
   * mini simulado in progress and never asks to continue one.
   */
  simulados?: SimuladoCatalog | null;
  /**
   * The student's questions in the Revisão (review_schedule). Absent → the plan
   * knows nothing about the Revisão and asks again itself for questions answered
   * below 70% (the behaviour before 2026-11-17).
   */
  questionReview?: QuestionReviewRow[] | null;
  /** Review items graded today (a Revisão session writes no attempt row). */
  reviewedToday?: number;
};

// ── Constants ────────────────────────────────────────────────────────────────


/** Sizes assumed when the catalog is unavailable (funnel preview). */
const FALLBACK_REVALIDA_UP_INSIGHTS = 4;
const FALLBACK_FLASHCARDS = 16;
/** "With N more minutes a day…" — the steps tried for the coverage hint. */
const EXTRA_MINUTES_LADDER = [15, 30, 45, 60, 90, 120];
/** The materials the forecast counts, in plan order (Resumos are never scheduled). */
const FORECAST_TYPES: ContentType[] = ["quiz", "revalida_up", "flashcards", "audio"];

const DAY_NAMES_PT = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

/**
 * Share of a page's questions a student must currently be getting right before
 * the topic stops being scheduled. Mirrors the Roteiro's "dominado" threshold
 * (lib/study-plan/roadmap.ts) so the two surfaces never disagree.
 */
const MASTERY_ACCURACY = 0.7;

/**
 * `answered` = distinct questions answered (coverage: an answer to an annulled question counts — Karina 2026-12-11,
 * it never blocks finishing a planned activity); `correct` = latest answer right; `unscored` = latest answer was an
 * answer to an annulled question (neither right nor wrong, out of the accuracy's denominator).
 */
type PageProgress = { answered: number; correct: number; unscored?: number };

/** The answered questions that count in the accuracy. */
export function validAnswered(p: { answered: number; unscored?: number } | undefined): number {
  return Math.max(0, (p?.answered ?? 0) - (p?.unscored ?? 0));
}

/**
 * Per-page progress from the raw attempt log, counted by DISTINCT question using
 * each question's LATEST attempt.
 *
 * Counting raw attempts would let a student "finish" a 30-question page by
 * answering the same question 30 times, and would permanently hold accuracy down
 * after a retry session (the wrong first attempt keeps counting). Latest-attempt
 * semantics match what the student believes: "I get these right now."
 */
export function buildPageProgress(
  attempts: Signals["quizAttempts"],
): Map<number, PageProgress> {
  // page_id → question_id → { correct, at }
  const latest = new Map<number, Map<number, { correct: boolean | null; at: string }>>();
  for (const a of attempts) {
    // An attempt with no question_id proves nothing about coverage — it could be
    // the same question answered ten times. quiz_attempts.question_id is NOT
    // NULL, so this only guards synthesized signals (e.g. the funnel preview).
    if (a.question_id == null) continue;
    const qid = a.question_id;
    let byQuestion = latest.get(a.page_id);
    if (!byQuestion) {
      byQuestion = new Map();
      latest.set(a.page_id, byQuestion);
    }
    const prev = byQuestion.get(qid);
    if (!prev || a.created_at > prev.at) {
      byQuestion.set(qid, { correct: a.is_correct, at: a.created_at });
    } else if (a.created_at === prev.at && prev.correct !== false && a.is_correct === false) {
      // Exact tie on the same question: resolve toward the WRONG answer, so the
      // verdict does not depend on row order. Ambiguous data must never be the
      // thing that promotes a topic to "mastered" and drops it from the plan.
      byQuestion.set(qid, { correct: false, at: a.created_at });
    }
  }
  const out = new Map<number, PageProgress>();
  for (const [pageId, byQuestion] of latest) {
    let correct = 0;
    let unscored = 0;
    for (const v of byQuestion.values()) {
      if (v.correct === true) correct++;
      else if (v.correct === null) unscored++;
    }
    // `unscored` only when there is one (annulled answers), so the usual shape is unchanged.
    out.set(pageId, unscored > 0 ? { answered: byQuestion.size, correct, unscored } : { answered: byQuestion.size, correct });
  }
  return out;
}

/**
 * A quiz page leaves the daily plan only once the student has answered every
 * question on it AND is currently at or above the mastery threshold.
 *
 * The previous rule retired a page after ONE answered question, so a topic could
 * disappear from the plan forever after a single tap — the plan drained itself
 * and then claimed "você já cobriu o material" while the Roteiro still showed the
 * topic as em andamento.
 */
export function isPageMastered(
  progress: PageProgress | undefined,
  totalQuestions: number,
): boolean {
  if (!progress || progress.answered === 0) return false;
  // An unknown/absurd total means "we cannot prove this page is finished" — so
  // never retire it. NaN must be caught explicitly: every comparison against it
  // is false, so a bare `totalQuestions <= 0` check would let it through.
  if (!Number.isFinite(totalQuestions) || totalQuestions <= 0) return false;
  if (progress.answered < totalQuestions) return false;
  // Accuracy over the valid answers; a page answered only through annulled questions is finished, not blocked.
  const valid = validAnswered(progress);
  if (valid === 0) return true;
  return progress.correct / valid >= MASTERY_ACCURACY;
}

// ── Defaults helper ──────────────────────────────────────────────────────────

export function defaultPrefs(): StudyPlanPrefs {
  return {
    available_days: 127,         // all 7 days
    recurring_off_days: 0,
    daily_minutes: DEFAULT_DAILY_MINUTES,
    temp_daily_minutes: null,
    temp_daily_until: null,
    weakness_sensitivity: "balanced",
    include_60d: true,
    flashcard_daily_cap: null,
    preferred_content_types: ["quiz", "simulado", "revalida_up", "flashcards", "audio", "memorecards"],
    // Read but not used to size anything (see schema-patch-planner-content-types-default.sql).
    content_type_weights: { quiz: 30, simulado: 20, lesson: 10, audio: 15, flashcards: 20, memorecards: 5, revalida_up: 0 },
    intensification_start_days: 60,
    focus_specialty_ids: [],
    excluded_specialty_ids: [],
    email_weekly_summary: true,
    email_daily_plan: false,
    pace_mode: "auto",
    simulado_frequency: "auto",
  };
}

// ── Main derivation ──────────────────────────────────────────────────────────

export function derivePlan(args: {
  prefs: StudyPlanPrefs;
  cohort: CohortInfo | null;
  specialties: SpecialtyRow[];
  pages: PageRow[];
  topics: TopicRow[];
  topicContent: TopicContentRow[];
  signals: Signals;
  /** Time estimates (study_plan_settings). Omitted → the code defaults. */
  settings?: PlanSettings;
  /** The student's "Ritmo de estudo". Omitted → auto. */
  paceMode?: PaceMode;
  /** "Adiantar": extra minutes the student asked for today. */
  extraMinutesToday?: number;
  /** Mini simulado frequency. Omitted → the student's saved choice (prefs). */
  simuladoFrequency?: SimuladoFrequency;
}): DerivedPlan {
  const { prefs, cohort, specialties, pages, topics, topicContent, signals } = args;

  // ── Date setup ────────────────────────────────────────────────────────────
  // Everything below is anchored to the STUDENT's calendar day in Brazil. The
  // server runs UTC, so deriving "today" from the server clock moved the plan a
  // day forward every night at 21:00 BRT.
  const todayKey = todayKeyBR();
  const dayOfWeek = dayOfWeekForKey(todayKey); // 0=Sun..6=Sat
  const dayBit = 1 << dayOfWeek;

  // ── Phase detection ──────────────────────────────────────────────────────
  let daysToExam: number | null = null;
  let phase: Phase = "foundation";
  if (cohort?.test_date) {
    // test_date is a DATE column ("2027-01-15"); tolerate a full timestamp too.
    const examKey = cohort.test_date.slice(0, 10);
    daysToExam = Math.max(0, diffDaysKey(todayKey, examKey));
    if (daysToExam <= 14) phase = "taper";
    else if (daysToExam <= prefs.intensification_start_days) phase = "intensification";
    else phase = "foundation";
  }

  // ── Per-specialty accuracy ───────────────────────────────────────────────
  const accuracyBySpec = new Map<number, { total: number; correct: number }>();
  for (const a of signals.quizAttempts) {
    if (a.specialty_id == null) continue;
    if (a.is_correct === null) continue; // annulled answer: no hit, no miss (Karina 2026-12-11)
    if (prefs.excluded_specialty_ids.includes(a.specialty_id)) continue;
    const b = accuracyBySpec.get(a.specialty_id) ?? { total: 0, correct: 0 };
    b.total++;
    if (a.is_correct) b.correct++;
    accuracyBySpec.set(a.specialty_id, b);
  }

  // ── Build weakest-specialties list (always present, used by UI) ──────────
  const excludedSet = new Set(prefs.excluded_specialty_ids);
  type SpecRank = { id: number; name: string; accuracy: number | null; attempts: number; correct: number; weight: number };
  const weaknessFloor =
    prefs.weakness_sensitivity === "strict" ? 0.25 :
    prefs.weakness_sensitivity === "off" ? 1.0 :
    0.5;
  const allRanked: SpecRank[] = specialties
    .filter((s) => !excludedSet.has(s.id))
    .map((s) => {
      const b = accuracyBySpec.get(s.id);
      const accuracy = b && b.total > 0 ? b.correct / b.total : null;
      const weight = prefs.weakness_sensitivity === "off"
        ? 1.0
        : accuracy == null ? 1.0 : Math.max(weaknessFloor, 1.0 - accuracy);
      return { id: s.id, name: s.name, accuracy, attempts: b?.total ?? 0, correct: b?.correct ?? 0, weight };
    });

  // ── Coverage warning (Algorithm Engineer's required guard) ───────────────
  let coverageWarning: { excludedCount: number; percentOfExam: number } | null = null;
  if (prefs.excluded_specialty_ids.length > 0) {
    const percentExcluded = Math.round(
      (prefs.excluded_specialty_ids.length / Math.max(1, specialties.length)) * 100,
    );
    if (percentExcluded >= 25) {
      coverageWarning = {
        excludedCount: prefs.excluded_specialty_ids.length,
        percentOfExam: percentExcluded,
      };
    }
  }

  // ── Progress today (always computed for dashboard card) ──────────────────
  // created_at/completed_at are UTC timestamps — compare on the Brazilian
  // calendar day they fall on, not on their UTC date prefix.
  const todayAttempts = signals.quizAttempts.filter((a) => toDateKeyBR(a.created_at) === todayKey);
  const todayCompletions = signals.lessonCompletions.filter((c) => toDateKeyBR(c.completed_at) === todayKey);
  const progressToday = {
    questionsAnswered: todayAttempts.length,
    lessonsCompleted: todayCompletions.length,
    specialtiesTouched: new Set(
      todayAttempts.map((a) => a.specialty_id).filter((s): s is number => s != null),
    ).size,
  };

  // ── Pause detection: date-range > recurring > weekly availability ────────
  let paused = false;
  let pauseReason: PauseReason | null = null;
  let nextAvailableDate: string | null = null;

  const activeRangePause = signals.pauses.find(
    (p) => p.pause_from <= todayKey && p.pause_until >= todayKey,
  );
  if (activeRangePause) {
    paused = true;
    pauseReason = {
      type: "date_range",
      from: activeRangePause.pause_from,
      until: activeRangePause.pause_until,
      label: activeRangePause.reason,
    };
    nextAvailableDate = nextDateAfter(activeRangePause.pause_until);
  } else if ((prefs.recurring_off_days & dayBit) !== 0) {
    paused = true;
    pauseReason = { type: "recurring_off", dayName: DAY_NAMES_PT[dayOfWeek] };
    nextAvailableDate = nextDayMatchingMask(todayKey, prefs.available_days & ~prefs.recurring_off_days, signals.pauses);
  } else if ((prefs.available_days & dayBit) === 0) {
    paused = true;
    pauseReason = { type: "weekly_off", dayName: DAY_NAMES_PT[dayOfWeek] };
    nextAvailableDate = nextDayMatchingMask(todayKey, prefs.available_days & ~prefs.recurring_off_days, signals.pauses);
  }

  // ── The student's calendar and daily time ────────────────────────────────
  // (No early return when today is paused: the forecast below is still wanted.)
  const settings = args.settings ?? DEFAULT_PLAN_SETTINGS;
  const studyDayMask = prefs.available_days & ~prefs.recurring_off_days;
  const daysAvailable = countBits(studyDayMask);
  // The student's time on each study day; a temporary reduction replaces it up
  // to its last day (inclusive, on the Brazilian calendar).
  const reducedOn = (dayKey: string): boolean =>
    prefs.temp_daily_minutes != null && prefs.temp_daily_until != null && prefs.temp_daily_until >= dayKey;
  const minutesForDay = (dayKey: string): number =>
    reducedOn(dayKey) ? (prefs.temp_daily_minutes as number) : prefs.daily_minutes;
  const dailyMinutes = minutesForDay(todayKey);

  // ── MedHelp 60D: inside the 60 days, the day is the 60D schedule's ───────
  // The week's unticked 60D minutes are spread over the week's study days still ahead (today included). The
  // plan's own queue gets NO time on any day of the 60D period — every week, whether the week's Simulado 100Q is
  // available or still pending, and the days after week 8 too (Karina 2026-11-19): no mini simulado, no Revisão,
  // no regular-course activity is added to fill what is left of the day. That time is the student's; the regular
  // resources stay open by choice. When a week's load is bigger than the week's time the 60D takes the whole
  // day — the 60D page and the block below SAY so; nothing is removed from the schedule.
  const d60ExamKey = cohort?.test_date ? cohort.test_date.slice(0, 10) : null;
  const d60StartKey = d60ExamKey ? addDaysKey(d60ExamKey, -D60_DAYS) : null;
  const inD60 = (k: string): boolean => d60StartKey != null && d60ExamKey != null && k >= d60StartKey && k < d60ExamKey;
  const d60Weeks = signals.sixtyD?.weeks ?? [];
  const isOpenStudyDay = (k: string) =>
    (studyDayMask & (1 << dayOfWeekForKey(k))) !== 0 && !signals.pauses.some((p) => p.pause_from <= k && p.pause_until >= k);
  const d60WeekOf = (k: string) => d60Weeks.find((w) => k >= w.startKey && k <= w.endKey) ?? null;
  const d60Share = (w: (typeof d60Weeks)[number]): { perDay: number; days: number; time: number } => {
    const from = w.startKey > todayKey ? w.startKey : todayKey;
    let days = 0, time = 0;
    for (let k = from; k <= w.endKey; k = addDaysKey(k, 1)) if (isOpenStudyDay(k)) { days++; time += minutesForDay(k); }
    return { perDay: days > 0 ? w.pendingMinutes / days : 0, days, time };
  };
  const d60Reserve = (k: string): number => {
    const w = k >= todayKey ? d60WeekOf(k) : null;
    if (!w || w.pendingMinutes <= 0 || !isOpenStudyDay(k)) return 0;
    return Math.min(minutesForDay(k), d60Share(w).perDay);
  };
  /** What the plan's own queue may use on a day: the student's time — and nothing inside the 60D period. */
  const planMinutesForDay = (k: string): number => (inD60(k) ? 0 : Math.max(0, minutesForDay(k)));
  const routine: PlanRoutine = {
    dailyMinutes,
    baseDailyMinutes: prefs.daily_minutes,
    reducedUntil: reducedOn(todayKey) ? prefs.temp_daily_until : null,
    studyDayMask,
    studyDays: daysAvailable,
    weeklyMinutes: dailyMinutes * daysAvailable,
  };

  // ── The student's pace (lib/study-plan/pace.ts) ──────────────────────────
  const pace = resolvePace({
    mode: args.paceMode ?? prefs.pace_mode ?? "auto",
    settings,
    question: medianGapSeconds(
      signals.quizAttempts.map((a) => a.created_at),
      QUESTION_GAP_MIN_S,
      QUESTION_GAP_MAX_S,
    ),
    flashcard: {
      medianSeconds: signals.flashcards?.paceSeconds ?? null,
      samples: signals.flashcards?.paceSamples ?? 0,
    },
  });

  // ── Rank specialties for today's plan ────────────────────────────────────
  // Multi-focus: pinned to front (in order), each at weight 1.5
  // Rest: sorted by weakness weight (descending)
  const ranked: SpecRank[] = [];
  const focusOrder = prefs.focus_specialty_ids;
  if (focusOrder.length > 0) {
    for (const id of focusOrder) {
      const found = allRanked.find((r) => r.id === id);
      if (found) {
        ranked.push({ ...found, weight: 1.5 });
      }
    }
    // Then non-focus, sorted by weakness
    const focusSet = new Set(focusOrder);
    const remaining = allRanked.filter((r) => !focusSet.has(r.id));
    remaining.sort((a, b) => b.weight - a.weight);
    ranked.push(...remaining);
  } else {
    ranked.push(...allRanked.sort((a, b) => b.weight - a.weight));
  }

  // ── Content type prefs + per-page quiz progress ──────────────────────────
  const allowedTypes = new Set(prefs.preferred_content_types);
  // Mastery sees what the Revisão knows: a question answered right later, in a
  // review session, counts as right (review-outcomes.ts). Everything else below
  // (today's counts, pace, specialty accuracy) keeps the real attempts.
  const masteryAttempts = withReviewOutcomes(signals.quizAttempts, signals.questionReview);
  const inReview = questionsInReview(signals.questionReview);
  const pageProgress = buildPageProgress(masteryAttempts);
  const questionCounts = signals.questionCountsByPageId ?? new Map<number, number>();
  // Pages already emitted in THIS run — three topics can share one quiz page
  // (e.g. the 7 urology sub-topics on page 90242), and the plan must not list
  // the same link three times.
  const emittedQuizPages = new Set<number>();
  const topicIndex = signals.topicIndex ?? null;
  const topicProgress = topicIndex ? buildTopicProgress(masteryAttempts, topicIndex) : new Map();
  // Latest verdict per question record, and the records of each original — to
  // find WHICH questions of a topic are currently wrong.
  const latestVerdict = new Map<number, { correct: boolean | null; at: string; pageId: number }>();
  for (const a of masteryAttempts) {
    if (a.question_id == null) continue;
    const prev = latestVerdict.get(a.question_id);
    if (!prev || a.created_at > prev.at || (a.created_at === prev.at && prev.correct !== false && a.is_correct === false)) {
      latestVerdict.set(a.question_id, { correct: a.is_correct, at: a.created_at, pageId: a.page_id });
    }
  }
  const recordsOfOrigin = new Map<number, number[]>();
  for (const [questionId, origin] of topicIndex?.originOfQuestion ?? []) {
    const list = recordsOfOrigin.get(origin);
    if (list) list.push(questionId);
    else recordsOfOrigin.set(origin, [questionId]);
  }
  /** The question records of a topic (or of a section) whose latest answer is wrong. */
  const wrongQuestions = (origins: Set<number> | undefined, sectionPageId: number | null): number[] => {
    const out: number[] = [];
    if (origins) {
      for (const origin of origins) {
        // One original may have two records: the most recently answered one speaks for it.
        let best: { id: number; at: string; correct: boolean | null } | null = null;
        for (const id of recordsOfOrigin.get(origin) ?? []) {
          const v = latestVerdict.get(id);
          if (v && (!best || v.at > best.at)) best = { id, at: v.at, correct: v.correct };
        }
        // Only a wrong answer is an error to recover; an annulled answer never is (Karina 2026-12-11).
        if (best && best.correct === false) out.push(best.id);
      }
    } else if (sectionPageId != null) {
      for (const [id, v] of latestVerdict) if (v.pageId === sectionPageId && v.correct === false) out.push(id);
    }
    return out;
  };

  // ── Topic → content pointers (from topic_content) ────────────────────────
  const contentByTopic = new Map<number, TopicContentRow[]>();
  for (const tc of topicContent) {
    const arr = contentByTopic.get(tc.topic_id);
    if (arr) arr.push(tc);
    else contentByTopic.set(tc.topic_id, [tc]);
  }
  const pageById = new Map(pages.map((p) => [p.id, p]));

  // ── Topic ranking: incidence primary, weakness tilts ─────────────────────
  // Score = incidence + (specialty weakness × TILT) + focus + pin. TILT is
  // capped small so incidence stays dominant — weakness only reorders topics
  // of comparable frequency, never leapfrogs a much-higher-yield one.
  const TILT_STRENGTH = 3;
  const ERROR_TILT = 2;
  const FOCUS_BONUS = 2;
  const PIN_BONUS = 1;
  const weaknessBySpecId = new Map(
    allRanked.map((r) => [r.id, r.weight] as [number, number]),
  );
  const focusSetTopics = new Set(prefs.focus_specialty_ids);

  // Error-classification tilt (Phase 4): specialties where the student's TAGGED
  // wrong answers are knowledge gaps (conteudo/conduta/memorizacao) get a small,
  // bounded boost so their topics surface sooner — because those errors mean
  // "study this topic more". Test-taking errors (interpretacao/distracao) are
  // excluded: they don't implicate the topic, so they only inform the report's
  // insight text, never the ranking. Normalized by the worst specialty, so the
  // signal is relative and self-scaling; empty (no tags) → zero tilt for everyone.
  const gapErrorBySpec = new Map<number, number>();
  for (const a of signals.quizAttempts) {
    if (a.specialty_id == null || a.is_correct !== false) continue;
    if (excludedSet.has(a.specialty_id)) continue;
    if (a.error_category && GAP_ERROR_CATEGORIES.has(a.error_category as QuizErrorCategory)) {
      gapErrorBySpec.set(a.specialty_id, (gapErrorBySpec.get(a.specialty_id) ?? 0) + 1);
    }
  }
  const maxGapErrors = gapErrorBySpec.size > 0 ? Math.max(...gapErrorBySpec.values()) : 0;
  const gapWeightForSpec = (specId: number): number =>
    maxGapErrors > 0 ? (gapErrorBySpec.get(specId) ?? 0) / maxGapErrors : 0;

  const specialtyById = new Map(specialties.map((s) => [s.id, s]));
  const specialtySlugById = new Map(specialties.map((s) => [s.id, s.slug]));
  // A content page lives under ITS OWN specialty — a topic that moved specialty
  // (Artrite Infecciosa → Outros) must not open its Reumatologia flashcard deck
  // under Outros breadcrumbs.
  const pageHref = (p: PageRow, fallbackSpecSlug: string): string => {
    const own = p.specialty_id != null ? specialtySlugById.get(p.specialty_id) : undefined;
    return `/app/${own ?? fallbackSpecSlug}/${p.slug}`;
  };

  const rankedTopics = topics
    .filter(
      (t) =>
        t.specialty_id != null &&
        !excludedSet.has(t.specialty_id),
    )
    .map((t) => {
      const specId = t.specialty_id as number;
      const weakness = weaknessBySpecId.get(specId) ?? 1.0;
      const gapWeight = gapWeightForSpec(specId);
      const score =
        t.incidence_count +
        weakness * TILT_STRENGTH +
        gapWeight * ERROR_TILT +
        (focusSetTopics.has(specId) ? FOCUS_BONUS : 0) +
        (t.is_pinned ? PIN_BONUS : 0);
      return { topic: t, weakness, gapWeight, score };
    })
    .sort((a, b) => b.score - a.score);

  // ── The work still to do, in priority order ──────────────────────────────
  // Every topic contributes ONE activity per material the student selected and
  // has not finished. Each material finishes on its own evidence (Karina
  // 2026-11-17) — nothing is ever marked done on the student's behalf:
  //   Questões     every question answered, currently ≥70% right
  //   Revalida Up  the page concluded (its lesson is in lesson_completions)
  //   Flashcards   every card of the topic's group answered at least once
  //   MedVoice     the lesson concluded
  // A topic leaves the plan only when all of them are done. Generic narrative
  // "lesson" items are intentionally absent — Resumos stay out of the schedule.
  const contentPageFor = (t: TopicRow, kind: "quiz" | "medvoice" | "revalida_up"): PageRow | null => {
    const tc = (contentByTopic.get(t.id) ?? []).find((c) => c.resource_type === kind);
    const pid = tc?.page_id ?? (kind === "quiz" ? t.source_page_id : null);
    return pid != null ? pageById.get(pid) ?? null : null;
  };

  const catalog = signals.catalog ?? null;
  const completedLessons = new Set(signals.lessonCompletions.map((c) => c.lesson_id));
  const seenByGroup = signals.flashcards?.seenByGroup ?? new Map<number, number>();

  type QueueMeta = {
    topic: TopicRow;
    specName: string;
    weakness: number;
    gapWeight: number;
    href: string;
    pageId: number;
    /** Size of the whole material (questions / cards / insights), for the subtitle. */
    unitsTotal: number;
    progress?: PageProgress;
    /** Questões: everything answered but below the bar → only the wrong ones are redone. */
    redo?: boolean;
    /** MedVoice of a topic with several lessons: the lesson's title, shown on the card. */
    audioTitle?: string | null;
    /** PRESENTATION ONLY: the material itself was already begun (status pill "Em andamento"). */
    begun?: boolean;
    /** PRESENTATION ONLY: the topic was already begun (any material touched or concluded). */
    topicStarted?: boolean;
  };
  // Collected per topic first: a topic the student has STARTED stays ahead of the
  // ones not started yet, so what was begun is finished before something new
  // opens (the ranking shifts a little every day with the student's accuracy).
  type TopicWork = { topic: TopicRow; started: boolean; acts: WorkActivity[]; metas: QueueMeta[] };
  const work: TopicWork[] = [];
  const seenFlashcardDecks = new Set<string>();
  // One Revalida Up page once, even when two topics share it (Patologias da Coluna Vertebral + Trauma
  // Raquimedular → the Neurologia page; the Outros areas): Karina 2026-11-15, no duplicated tasks.
  const seenRevalidaUpPages = new Set<number>();
  /** Topics that have at least one material of the selected types / still have work. */
  let topicsInScope = 0;
  const pendingTopics: TopicRow[] = [];
  /** Nothing left to schedule, not concluded: below 70% with the wrong questions in the Revisão. */
  let inReviewTopics = 0;

  // ── PRESENTATION ONLY: materials concluded today ("Concluídas hoje") ─────
  // Read from today's evidence with each material's own criterion; nothing below reads it back.
  const doneToday: DoneTodayItem[] = [];
  const todayCompletedLessons = new Set(
    signals.lessonCompletions.filter((c) => toDateKeyBR(c.completed_at) === todayKey).map((c) => c.lesson_id),
  );
  let startOfDay: { page: Map<number, PageProgress>; topic: Map<number, PageProgress> } | null = null;
  /** Questões mastered at the start of today (same rule, answers given before today only). */
  const masteredAtStartOfDay = (topicId: number | null, pageId: number | null, total: number): boolean => {
    if (!startOfDay) {
      const before = masteryAttempts.filter((a) => toDateKeyBR(a.created_at) < todayKey);
      startOfDay = {
        page: buildPageProgress(before),
        topic: topicIndex ? buildTopicProgress(before, topicIndex) : new Map(),
      };
    }
    const p = topicId != null ? startOfDay.topic.get(topicId) : pageId != null ? startOfDay.page.get(pageId) : undefined;
    return isPageMastered(p, total);
  };

  for (const { topic, weakness, gapWeight } of rankedTopics) {
    const specInfo = specialtyById.get(topic.specialty_id as number);
    if (!specInfo) continue;
    const topicRows = contentByTopic.get(topic.id) ?? [];
    const queue: WorkActivity[] = [];
    const meta: QueueMeta[] = [];
    let hasMaterial = false;
    // Any material of the topic already touched (or finished).
    let started = false;
    // Its questions are all answered, below 70%, and the Revisão is bringing the wrong ones back.
    let questionsInRevisao = false;
    const base = { topic, specName: specInfo.name, weakness, gapWeight };

    // QUESTÕES — R1: the topic's own originals, when the index knows them;
    // otherwise its section (shared by several topics → listed once).
    const topicOrigins = topicIndex?.originsOfTopic.get(topic.id);
    const topicLink =
      topicIndex && topicOrigins && topicOrigins.size > 0
        ? topicQuizHref(topicIndex, topic, pageById, specialtySlugById, specInfo.slug)
        : null;
    const quizPage = topicLink ? null : contentPageFor(topic, "quiz");
    const quizProgress = topicLink ? topicProgress.get(topic.id) : quizPage ? pageProgress.get(quizPage.id) : undefined;
    // The page's real question count, falling back to the topic's incidence
    // (equal for 199 of 211 topics) when the view is unavailable or returns
    // something unusable. A total of 0 means the page has nothing to answer:
    // scheduling it would pin an item that can never be completed.
    const viewCount = quizPage ? questionCounts.get(quizPage.id) : undefined;
    const quizTotal = topicLink && topicOrigins
      ? topicOrigins.size
      : typeof viewCount === "number" && Number.isFinite(viewCount) && viewCount > 0
        ? viewCount
        : topic.incidence_count;
    const hasQuiz = Boolean(topicLink || (quizPage && quizTotal > 0));
    const quizMastered = hasQuiz && isPageMastered(quizProgress, quizTotal);

    if (allowedTypes.has("quiz") && hasQuiz && !(quizPage && emittedQuizPages.has(quizPage.id))) {
      hasMaterial = true;
      if (quizPage) emittedQuizPages.add(quizPage.id);
      // "Started" puts a topic ahead of the ones not begun, so that what the student began is
      // finished first. A question filed under two topics is answered once and counts for both —
      // but it only says the student BEGAN the topic it was answered in (topicBegunBy). Counting it
      // for the other topic too sent low-incidence topics ahead of high-incidence ones the plan had
      // forecast, one shared question at a time (Karina 2026-11-29: "Previstos até a prova" 23 vs
      // 32 concluded). The topic the student actually opened is recognised even when the first
      // question answered there is a shared one.
      const begunByQuestions = topicLink
        ? (quizProgress as { begun?: boolean } | undefined)?.begun === true
        : (quizProgress?.answered ?? 0) > 0;
      if (begunByQuestions) started = true;
      if (
        quizMastered &&
        !masteredAtStartOfDay(topicLink ? topic.id : null, topicLink ? null : quizPage!.id, quizTotal)
      ) {
        doneToday.push({
          kind: "quiz", topicId: topic.id, title: topic.name, specialtyName: specInfo.name,
          href: topicLink ? topicLink.href : pageHref(quizPage!, specInfo.slug),
        });
      }
      if (!quizMastered) {
        const answered = Math.min(quizProgress?.answered ?? 0, quizTotal);
        const answeredAll = answered >= quizTotal;
        // Every question answered, still below 70% (Karina 2026-11-17): the wrong
        // ones are ALREADY scheduled in the Revisão, which has its own time in the
        // day — asking for them here too would be the same work twice. The plan
        // only asks again for a wrong question the Revisão is NOT bringing back
        // (suspended there, or never enrolled), so there is always a next activity
        // with real minutes, never a zero-length item, and the topic never blocks
        // the ones after it.
        let units = quizTotal - answered;
        if (answeredAll) {
          const wrong = wrongQuestions(topicLink ? topicOrigins : undefined, quizPage?.id ?? null);
          const notInReview = inReview ? wrong.filter((id) => !inReview.has(id)) : wrong;
          // Without per-question evidence (legacy attempts) fall back to the tally.
          units = wrong.length > 0
            ? notInReview.length
            : Math.max(1, Math.min(quizTotal, validAnswered(quizProgress) - (quizProgress?.correct ?? 0)));
          if (units === 0) questionsInRevisao = true;
        }
        if (units > 0) {
          queue.push({
            kind: "quiz",
            topicId: topic.id,
            unitsRemaining: units,
            minutesPerUnit: pace.minutesPerQuestion,
            divisible: true,
            minChunkUnits: 1,
          });
          meta.push({
            ...base,
            href: topicLink ? topicLink.href : pageHref(quizPage!, specInfo.slug),
            pageId: topicLink ? topicLink.pageId : quizPage!.id,
            unitsTotal: quizTotal,
            progress: quizProgress,
            redo: answeredAll,
            // P49 (Karina 2026-12-02): the pill follows the topic the student BEGAN — a shared
            // question answered inside another topic still counts in "N de M respondidas" but
            // never turns this topic "Em andamento".
            begun: begunByQuestions,
          });
        }
      }
    }

    // REVALIDA UP — the topic's exam patterns, between Questões and Flashcards
    // (Karina's order). The link uses the PAGE's specialty, because a Revalida Up
    // page can sit under another specialty than its topic.
    if (allowedTypes.has("revalida_up")) {
      const ruPage = contentPageFor(topic, "revalida_up");
      if (ruPage && ruPage.view === "revalida-up" && !seenRevalidaUpPages.has(ruPage.id)) {
        seenRevalidaUpPages.add(ruPage.id);
        hasMaterial = true;
        const info = catalog?.revalidaUpPages.get(ruPage.id);
        // Without the catalog (funnel preview) there is no "concluded" signal: the
        // material then follows the questions, so it can never stall the plan.
        const done = info ? completedLessons.has(info.lessonId) : quizMastered;
        if (done && info) started = true;
        if (done && info && todayCompletedLessons.has(info.lessonId)) {
          const ruSpecDone =
            (ruPage.specialty_id != null ? specialtyById.get(ruPage.specialty_id) : null) ?? specInfo;
          doneToday.push({
            kind: "revalida_up", topicId: topic.id, title: topic.name, specialtyName: specInfo.name,
            href: `/app/${ruSpecDone.slug}/${ruPage.slug}`,
          });
        }
        if (!done) {
          const insights = info?.insights ?? FALLBACK_REVALIDA_UP_INSIGHTS;
          const ruSpec =
            (ruPage.specialty_id != null ? specialtyById.get(ruPage.specialty_id) : null) ?? specInfo;
          queue.push({
            kind: "revalida_up",
            topicId: topic.id,
            unitsRemaining: 1,
            minutesPerUnit: insights * pace.minutesPerRevalidaUpInsight,
            divisible: false,
            minChunkUnits: 1,
          });
          meta.push({ ...base, href: `/app/${ruSpec.slug}/${ruPage.slug}`, pageId: ruPage.id, unitsTotal: insights });
        }
      }
    }

    // FLASHCARDS — the topic's own group (deduped per deck + group).
    if (allowedTypes.has("flashcards")) {
      const fc = topicRows.find((c) => c.resource_type === "flashcards");
      // R1: the topic's own group (?grupo=) when the link names one, so the deck
      // opens on this topic instead of the whole specialty grid.
      const groupLabel =
        fc?.question_filter && typeof fc.question_filter === "object"
          ? ((fc.question_filter as { group_label?: unknown }).group_label as string | undefined)
          : undefined;
      // A link that names no group falls back to the TOPIC's name as the group (Karina 2026-11-13: a topic
      // without a valid group never opens the whole deck; the deck says no Flashcards are linked instead).
      const effectiveGroup = groupLabel ?? (topicIndex ? topic.name : undefined);
      // R4b: a link that carries the group's stable id opens it by id — a renamed or moved group keeps its
      // link (the database keeps the link's deck page_id = the group's deck).
      const groupId = fc?.flashcard_group_id ?? null;
      const withGroup = Boolean(topicIndex && (groupId != null || effectiveGroup));
      const groupParam = groupId != null ? String(groupId) : effectiveGroup ? flashcardGroupSlug(effectiveGroup) : "";
      const fcKey = fc?.page_id != null ? `${fc.page_id}|${withGroup ? groupParam : ""}` : null;
      const deck = fc?.page_id != null ? pageById.get(fc.page_id) : undefined;
      if (deck && fcKey && !seenFlashcardDecks.has(fcKey)) {
        seenFlashcardDecks.add(fcKey);
        hasMaterial = true;
        const size = groupId != null ? catalog?.flashcardGroupSizes.get(Number(groupId)) : undefined;
        const known = typeof size === "number" && size > 0;
        const seen = known ? Math.min(size, seenByGroup.get(Number(groupId)) ?? 0) : 0;
        const cardsLeft = known ? size - seen : FALLBACK_FLASHCARDS;
        const done = known ? cardsLeft <= 0 : quizMastered;
        if (seen > 0) started = true;
        if (done && known && (signals.flashcardsFirstSeenToday?.get(Number(groupId)) ?? 0) > 0) {
          const doneHref = pageHref(deck, specInfo.slug);
          doneToday.push({
            kind: "flashcards", topicId: topic.id, title: topic.name, specialtyName: specInfo.name,
            href: withGroup ? `${doneHref}?grupo=${encodeURIComponent(groupParam)}` : doneHref,
          });
        }
        if (!done) {
          const deckHref = pageHref(deck, specInfo.slug);
          queue.push({
            kind: "flashcards",
            topicId: topic.id,
            unitsRemaining: cardsLeft,
            minutesPerUnit: pace.secondsPerFlashcard / 60,
            divisible: true,
            minChunkUnits: 5,
          });
          meta.push({
            ...base,
            href: withGroup ? `${deckHref}?grupo=${encodeURIComponent(groupParam)}` : deckHref,
            pageId: deck.id,
            unitsTotal: known ? size : FALLBACK_FLASHCARDS,
            begun: seen > 0,
          });
        }
      }
    }

    // MEDVOICE — its real length; scheduled only in the foundation phase (the
    // schedule leaves it out on days closer to the exam).
    // Once today is past that phase it will never be scheduled again, so it is
    // not counted as pending either — with two exceptions (Karina 2026-11-18):
    //   • an audio already HEARD stays a concluded material in every phase. Before,
    //     a topic whose only material is its MedVoice left the count on the day the
    //     phase ended, heard or not (the forecast said 220 topics, the eve said 217);
    //   • a topic whose ONLY material is its MedVoice stays in the plan with that
    //     audio pending: the schedule cannot place it any more, so the forecast
    //     shows the topic as "não previsto até a prova" instead of dropping it.
    // A lesson whose recording is not available is never scheduled.
    // A topic may have MORE THAN ONE MedVoice lesson (Karina 2026-11-19, 01h08: "Diverticulite Complicada" and
    // "Hérnia Estrangulada" are additional lessons of Diverticulite and Hérnias): each is its own audio activity,
    // in link order (fetchTopicContent reads by id, so the main lesson's link comes first), and the topic is
    // concluded only when every one of them is heard.
    const mvLinks = allowedTypes.has("audio") ? topicRows.filter((c) => c.resource_type === "medvoice") : [];
    // No questions, Revalida Up or Flashcards of this topic are in the plan.
    const soleMaterial = !hasMaterial;
    for (const mv of mvLinks) {
    const audioPage = mv.page_id != null ? pageById.get(mv.page_id) ?? null : null;
    const mvLessonId = lessonIdOfLink(mv.question_filter);
    const mvInfo = mvLessonId != null ? catalog?.medvoiceLessons.get(mvLessonId) : undefined;
    if (audioPage && mvInfo?.hasAudio !== false) {
      const lessonId = mvLessonId;
      const info = mvInfo;
      const done = info ? completedLessons.has(lessonId as number) : quizMastered;
      const heard = lessonId != null ? (signals.audioPositions?.get(lessonId) ?? 0) / 60 : 0;
      if (done && info && lessonId != null && todayCompletedLessons.has(lessonId)) {
        const pageLinkDone = pageHref(audioPage, specInfo.slug);
        doneToday.push({
          kind: "audio", topicId: topic.id, title: topic.name, specialtyName: specInfo.name,
          href: lessonHref(pageLinkDone, lessonId),
        });
      }
      if (phase !== "foundation" && done && info) {
        hasMaterial = true;
        started = true;
      } else if (phase === "foundation" || (soleMaterial && !done)) {
        hasMaterial = true;
        if ((done && info) || heard > 0) started = true;
        if (!done) {
          const total = info?.durationSeconds ? info.durationSeconds / 60 : settings.medvoiceFallbackMinutes;
          queue.push({
            kind: "audio",
            topicId: topic.id,
            // What is left to hear (the player saves the position), never less than a minute.
            unitsRemaining: Math.max(1, total - Math.min(heard, total)),
            minutesPerUnit: 1,
            divisible: false,
            minChunkUnits: 1,
            soleMaterial,
          });
          const pageLink = pageHref(audioPage, specInfo.slug);
          meta.push({
            ...base,
            // `?s=` selects the lesson; a `#section-` fragment was ignored (the page opened its first lesson).
            href: info && lessonId != null ? lessonHref(pageLink, lessonId) : pageLink,
            pageId: audioPage.id,
            unitsTotal: Math.round(total),
            // Only when the topic has more than one lesson: the card names which one.
            audioTitle: mvLinks.length > 1 ? lessonTitleOfLink(mv.question_filter) : null,
            begun: heard > 0,
          });
        }
      }
    }
    }

    if (hasMaterial) {
      topicsInScope++;
      if (queue.length > 0) work.push({ topic, started, acts: queue, metas: meta });
      else if (questionsInRevisao) inReviewTopics++;
    }
  }
  const ordered = [...work.filter((w) => w.started), ...work.filter((w) => !w.started)];
  const queue: WorkActivity[] = ordered.flatMap((w) => w.acts);
  const meta: QueueMeta[] = ordered.flatMap((w) => w.metas);
  for (const w of ordered) for (const m of w.metas) m.topicStarted = w.started; // presentation only
  for (const w of ordered) pendingTopics.push(w.topic);

  // ── Minutes already studied today (estimated from today's answers) ───────
  const revalidaUpLessonInsights = new Map<number, number>();
  for (const r of catalog?.revalidaUpPages.values() ?? []) revalidaUpLessonInsights.set(r.lessonId, r.insights);
  let doneMinutes =
    todayAttempts.length * pace.minutesPerQuestion +
    ((signals.flashcards?.attemptsToday ?? 0) * pace.secondsPerFlashcard) / 60;
  for (const c of todayCompletions) {
    const insights = revalidaUpLessonInsights.get(c.lesson_id);
    const mv = catalog?.medvoiceLessons.get(c.lesson_id);
    if (insights != null) doneMinutes += insights * pace.minutesPerRevalidaUpInsight;
    else if (mv) doneMinutes += mv.durationSeconds ? mv.durationSeconds / 60 : settings.medvoiceFallbackMinutes;
  }
  // Time spent in the Revisão today. A review session writes no attempt row, so it
  // is read from the schedule (items graded today) minus the items answered today
  // in the players, which grade the schedule too and are already counted above.
  const answeredTodayItems =
    new Set(todayAttempts.map((a) => a.question_id).filter((q) => q != null)).size +
    (signals.flashcards?.attemptsToday ?? 0);
  const reviewOnlyToday = Math.max(0, (signals.reviewedToday ?? 0) - answeredTodayItems);
  doneMinutes += (reviewOnlyToday * settings.reviewSecondsPerItem) / 60;

  // The study week runs Mon → Sun.
  const weekStartKey = addDaysKey(todayKey, dayOfWeek === 0 ? -6 : 1 - dayOfWeek);
  // Which mini simulado the student is in the middle of, and whether a simulado
  // was already taken up today (from the answers themselves).
  const simFacts = simuladoFacts(signals.quizAttempts, signals.simulados, todayKey, weekStartKey);

  // The latest earlier day of this week on which the student studied WITHOUT
  // answering any simulado: a session offered up to that day and not begun was
  // skipped, and is not chased day after day. (A missed day, or a day spent
  // finishing the mini simulado in progress, keeps its session owed.)
  let simuladoSkippedThrough: string | null = null;
  const noteStudyDay = (iso: string) => {
    const k = toDateKeyBR(iso);
    if (k < weekStartKey || k >= todayKey || simFacts.answerDays.has(k)) return;
    if (simuladoSkippedThrough == null || k > simuladoSkippedThrough) simuladoSkippedThrough = k;
  };
  for (const a of signals.quizAttempts) noteStudyDay(a.created_at);
  for (const c of signals.lessonCompletions) noteStudyDay(c.completed_at);

  // A regular mini simulado: its questions at the student's own time per question.
  // Frequency: automatic (at most a share of the week's study time — with little
  // time, one every 2, 3… weeks) or the student's own choice of 1 / 2 a week. A
  // choice whose sessions alone exceed the whole week is never used: the plan
  // falls back to the automatic frequency and the screen asks for an adjustment.
  const simuladoMinutes = settings.simuladoQuestions * pace.minutesPerQuestion;
  const weeklyStudyMinutes = dailyMinutes * daysAvailable;
  const chosenFrequency: SimuladoFrequency = args.simuladoFrequency ?? prefs.simulado_frequency ?? "auto";
  const cadenceOf = (f: SimuladoFrequency) => simuladoCadence(f, settings, simuladoMinutes, weeklyStudyMinutes);
  const chosenCadence = cadenceOf(chosenFrequency);
  const cadence: SimuladoCadence = chosenCadence.feasible ? chosenCadence : cadenceOf("auto");
  const simuladoEveryWeeks = cadence.everyWeeks;

  // ── Schedule: today + every study day until the exam ─────────────────────
  // Only an exam still AHEAD is planned towards. A turma whose exam date has
  // passed (or is today) keeps its daily list, but a forecast "until the exam"
  // would count down to a day that is gone.
  const examDateKey = cohort?.test_date ? cohort.test_date.slice(0, 10) : null;
  const examKey = examDateKey && examDateKey > todayKey ? examDateKey : null;
  // The forecast holds back, on every future day, the share of the day the
  // Revisão takes TODAY (never less than the settings' minimum, never more than
  // the daily review limit) — the same rule the day itself follows, so forecast
  // and execution are computed alike.
  const todayReviewShare = dailyMinutes > 0
    ? (signals.reviewDueToday * settings.reviewSecondsPerItem) / 60 / dailyMinutes
    : 0;
  const futureReviewShare = Math.min(
    Math.max(settings.reviewReserveShare, settings.reviewMaxShare),
    Math.max(settings.reviewReserveShare, todayReviewShare),
  );
  const calendar: DayCalendar = { studyDayMask, pauses: signals.pauses, minutesForDay: planMinutesForDay };
  const scheduleInput: ScheduleInput = {
    todayKey,
    examKey,
    calendar,
    settings,
    intensificationStartDays: prefs.intensification_start_days,
    queue,
    today: {
      reviewDue: signals.reviewDueToday,
      reviewItemCap: prefs.flashcard_daily_cap,
      doneMinutes,
      extraMinutes: Math.max(0, args.extraMinutesToday ?? 0),
      simuladoSkippedThrough,
      simuladoTouches: simFacts.touches,
      // Inside the 60D period a mini simulado in progress is not put on the day either (it stays open for the student).
      simuladoResumeMinutes: inD60(todayKey) ? 0 : (simFacts.inProgress?.remaining ?? 0) * pace.minutesPerQuestion,
      simuladoResumeCarried: simFacts.inProgress?.carried ?? false,
      simuladoResumeStale: simFacts.inProgress?.stale ?? false,
      // CORRECTION A (schedule.ts): read only when today is not a study day.
      simuladoResumeIdleDays: simFacts.inProgress?.idleDays,
    },
    simuladoEnabled: allowedTypes.has("simulado"),
    // No mini simulado on any day of the 60D period — whatever the state of that week's Simulado 100Q.
    noNewSimuladoOn: inD60,
    simuladoMinutes,
    simuladoSessionsPerWeek: cadence.sessionsPerWeek,
    simuladoEveryWeeks,
    futureReviewShare,
  };
  const sched = simulateSchedule(scheduleInput);
  const today = sched.today;

  // ── Today's list ─────────────────────────────────────────────────────────
  // Each item carries its exact minutes while the list is built; they are turned
  // into whole minutes at the end so the list still adds up to the day's total.
  const minutesOf = (m: number) => m;
  const items: PlanItem[] = [];

  // Revisão first: it is what the day's time is spent on first (and in the
  // final stretch it outranks everything). Not gated by the content types —
  // review keeps already-studied content fresh.
  if (today.reviewItems > 0) {
    const due = signals.reviewDueToday;
    const cap = prefs.flashcard_daily_cap;
    items.push({
      kind: "flashcards",
      title: `${today.reviewItems} ${today.reviewItems === 1 ? "item" : "itens"} para revisar`,
      subtitle: today.reviewItems >= due
        ? "Repetição espaçada · SM-2"
        : cap != null && cap <= today.reviewItems
          ? `${due} devidos · limite diário: ${cap}`
          : `${due} devidos · ${today.reviewItems} cabem no tempo de hoje`,
      href: "/app/revisao",
      estimatedMinutes: minutesOf(today.reviewMinutes),
      iconHint: "flashcards",
      reason: phase === "taper"
        ? "Reta final — revisão é prioridade"
        : "Itens devidos hoje pelo algoritmo SM-2",
    });
  }

  for (const chunk of today.chunks) {
    const act = queue[chunk.index];
    const m = meta[chunk.index];
    const topic = m.topic;
    const common = {
      title: topic.name,
      href: m.href,
      estimatedMinutes: minutesOf(chunk.minutes),
      specialtyId: topic.specialty_id as number,
      pageId: m.pageId,
      topicId: topic.id,
      units: chunk.units,
      // PRESENTATION ONLY (grouping + status pill) — not read by the schedule.
      specialtyName: m.specName,
      status: (act.kind === "quiz" ? m.begun === true || m.redo === true : m.begun === true)
        ? ("in_progress" as const)
        : ("pending" as const),
      topicStarted: m.topicStarted === true,
    };
    if (act.kind === "quiz") {
      const units = Math.round(chunk.units);
      const total = m.unitsTotal;
      const answered = Math.min(m.progress?.answered ?? 0, total);
      const inProgress = answered > 0;
      const validDone = validAnswered(m.progress);
      const accuracyPct = inProgress && validDone > 0 ? Math.round(((m.progress?.correct ?? 0) / validDone) * 100) : 0;
      const tierLabel = topic.priority_tier ? `prioridade ${topic.priority_tier}` : "tema";
      // The card says what each number is (Karina 2026-11-18): how many were
      // answered, and how many are on today's programme.
      const todayNote = ` · ${units} ${units === 1 ? "programada" : "programadas"} para hoje`;
      items.push({
        ...common,
        kind: "quiz",
        iconHint: "quiz",
        subtitle: m.redo
          ? `${m.specName} · ${accuracyPct}% de acerto · revise os erros${todayNote}`
          : inProgress
            ? `${m.specName} · ${answered} de ${total} ${total === 1 ? "questão respondida" : "questões respondidas"}${todayNote}`
            : chunk.completes
              ? `${m.specName} · ${tierLabel} · ${units} ${units === 1 ? "questão programada" : "questões programadas"} para hoje`
              : `${m.specName} · ${units} de ${total} questões programadas para hoje`,
        reason: m.redo
          ? `Você respondeu tudo, mas ainda está em ${accuracyPct}% — refaça para fixar`
          : inProgress
            ? "Retome de onde parou neste tema"
            : m.gapWeight >= 0.5
              ? "Você tem errado por conteúdo aqui — reforce este tema"
              : m.weakness > 0.5
                ? "Ponto fraco + alta incidência no Revalida"
                : topic.priority_tier === "A"
                  ? "Tema de altíssima incidência no Revalida"
                  : "Próximo tema por incidência no exame",
      });
    } else if (act.kind === "revalida_up") {
      items.push({
        ...common,
        kind: "revalida_up",
        iconHint: "revalida_up",
        subtitle: `${m.specName} · Revalida Up${chunk.completes ? "" : " · comece hoje"}`,
        reason: "Veja como o tema cai na prova",
      });
    } else if (act.kind === "flashcards") {
      const units = Math.round(chunk.units);
      items.push({
        ...common,
        kind: "flashcards",
        iconHint: "flashcards",
        subtitle: `${m.specName} · flashcards · ${units} ${units === 1 ? "cartão programado" : "cartões programados"} para hoje`,
        reason: "Memorize os pontos-chave do tema",
      });
    } else {
      items.push({
        ...common,
        kind: "audio",
        iconHint: "audio",
        subtitle: `${m.specName} · áudio${m.audioTitle ? `: ${m.audioTitle}` : ""}${chunk.completes ? "" : " · comece hoje"}`,
        reason: "Reforço em áudio para o tema de hoje",
      });
    }
  }

  // Mini simulado — the regular 25-question ones under Questões › Simulados
  // (never a MedHelp 60D Simulado 100Q), inside the day's time. Answers already
  // enroll into SM-2 via /api/quiz-attempt. The plan reserves the time; the
  // student picks the simulado (Karina 2026-11-17). Two blocks are possible:
  //   - "Continuar mini simulado": the one in progress, straight to its page
  //     (the player reopens on the first unanswered question);
  //   - "Mini simulado — 25 questões": a new session, opening the library.
  // Each shows the TOTAL estimated time and, when the day is shorter, today's part.
  const simReason = phase === "taper" ? "Reta final — simule as condições da prova" : "Ganhe volume e ritmo de prova";
  const simBlocks: { item: PlanItem; head: string[]; totalMinutes: number; continues: boolean }[] = [];
  const resumeToday = today.simuladoResumeMinutes;
  const newToday = today.simuladoMinutes - resumeToday;
  const inProgress = simFacts.inProgress;
  if (inProgress && resumeToday >= pace.minutesPerQuestion - 0.01) {
    const collection = collectionForSlug(inProgress.slug);
    const label = collection ? `${collection.title} · ${inProgress.title}` : inProgress.title;
    const totalMinutes = inProgress.remaining * pace.minutesPerQuestion;
    const item: PlanItem = {
      kind: "simulado",
      title: "Continuar mini simulado",
      subtitle: label,
      href: `/app/${inProgress.specialtySlug}/${inProgress.slug}`,
      estimatedMinutes: minutesOf(resumeToday),
      iconHint: "simulado",
      reason: "Retome de onde parou",
      pageId: inProgress.pageId,
      cta: "Continuar de onde parou",
      // Left for more than 7 days (Karina 2026-11-17, 23h06): still the pending one,
      // with the choice to pick another. The plan reserves ONE session either way.
      ...(inProgress.stale
        ? { secondary: { label: "Escolher outro mini simulado", href: "/app/estudo-por-questoes?tab=simulados" } }
        : {}),
    };
    items.push(item);
    simBlocks.push({
      item, totalMinutes, continues: resumeToday + 0.01 < totalMinutes,
      head: [
        `${label} · ${inProgress.remaining === 1 ? "falta 1" : `faltam ${inProgress.remaining}`} de ${inProgress.total} questões`,
        ...(inProgress.stale
          ? [`Sem respostas há ${inProgress.idleDays} dias. Continue de onde parou ou escolha outro mini simulado.`]
          : []),
      ],
    });
  }
  if (newToday >= pace.minutesPerQuestion - 0.01) {
    const item: PlanItem = {
      kind: "simulado",
      title: `Mini simulado — ${settings.simuladoQuestions} questões`,
      subtitle: "Escolha um mini simulado",
      href: "/app/estudo-por-questoes?tab=simulados",
      estimatedMinutes: minutesOf(newToday),
      iconHint: "simulado",
      reason: simReason,
      cta: "Escolher simulado",
    };
    items.push(item);
    simBlocks.push({ item, totalMinutes: simuladoMinutes, continues: newToday + 0.01 < simuladoMinutes, head: [] });
  }

  // The MedHelp 60D materials (Fórmula MedHelp, MemoreCards, Simulados 100Q) are
  // deliberately NOT scheduled here: they will have their own schedule on the 60D
  // page (Karina 2026-11-17), so two programmings never compete for the same day.

  // MedHelp 60D block — first in the day, ONE item that opens the 60D page (the activities are listed there).
  const d60Today = paused ? 0 : d60Reserve(todayKey);
  const d60Week = d60WeekOf(todayKey);
  if (d60Week && d60Today >= 0.5) {
    const share = d60Share(d60Week);
    const over = d60Week.pendingMinutes > share.time + 0.5;
    items.unshift({
      kind: "memorecards",
      iconHint: "memorecards",
      title: `MedHelp 60D — semana ${d60Week.n}`,
      subtitle: "Cronograma do MedHelp 60D",
      href: "/app/medhelp-60d",
      estimatedMinutes: minutesOf(d60Today),
      reason: "Cronograma do MedHelp 60D",
      lines: [
        `${d60Week.pendingItems} ${d60Week.pendingItems === 1 ? "atividade por concluir" : "atividades por concluir"} nesta semana · cerca de ${minutesLabel(d60Week.pendingMinutes)}`,
        `Hoje: cerca de ${Math.max(1, Math.round(d60Today))} min`,
        ...(over
          ? [`A carga desta semana é maior que o seu tempo de estudo até ${shortDay(d60Week.endKey)}. Nenhuma atividade foi retirada.`]
          : []),
      ],
      cta: "Abrir o cronograma",
    });
  }

  wholeMinutes(items);
  // Same for the 60D block: its "Hoje" line shows the rounded minutes the day's total is built from.
  for (const it of items) {
    if (it.href === "/app/medhelp-60d" && it.lines) it.lines[1] = `Hoje: cerca de ${it.estimatedMinutes} min`;
  }
  // The mini simulado lines are written AFTER the rounding, so "Hoje: cerca de N
  // min" is the same number the day's total was built from.
  for (const b of simBlocks) {
    const todayQuestions = Math.max(1, Math.round((b.item.estimatedMinutes) / pace.minutesPerQuestion));
    b.item.lines = [
      ...b.head,
      `Tempo estimado: ${minutesLabel(b.totalMinutes)}`,
      ...(b.continues
        ? [`Hoje: cerca de ${b.item.estimatedMinutes} min (${todayQuestions} ${todayQuestions === 1 ? "questão" : "questões"}). Continue no próximo dia de estudo.`]
        : []),
    ];
    b.item.subtitle = b.item.lines.join(" · ");
  }

  // ── Forecast: what is expected before the exam ───────────────────────────
  // (Inside the 60D period the plan schedules nothing of the regular course: the numbers are still computed —
  // conclusions never leave the count — but the page does not show the forecast panel then.)
  let forecast: PlanForecast | null = null;
  if (examKey) {
    const expectedCount = (r: ScheduleResult) =>
      pendingTopics.reduce((n, t) => n + (r.topicFinishDay.has(t.id) ? 1 : 0), 0);
    const expected = expectedCount(sched);
    const hints: ForecastHint[] = [];
    if (expected < pendingTopics.length) {
      // What would widen the coverage: the SAME schedule, re-run with more time.
      const variant = (cal: DayCalendar) =>
        simulateSchedule({ ...scheduleInput, calendar: cal, today: { ...scheduleInput.today, extraMinutes: 0 } });
      const steps: Extract<ForecastHint, { kind: "minutes" }>[] = [];
      for (const extra of EXTRA_MINUTES_LADDER) {
        // More time a day widens the coverage only on the days the plan schedules (never inside the 60D period).
        const n = expectedCount(variant({ ...calendar, minutesForDay: (d) => (inD60(d) ? 0 : planMinutesForDay(d) + extra) }));
        if (n <= expected) continue;
        const coversAll = n >= pendingTopics.length;
        steps.push({ kind: "minutes", extraMinutesPerDay: extra, expectedTopics: n, coversAll });
        if (coversAll) break;
      }
      // The smallest step that covers everything; failing that, a realistic one (+30 min).
      const minutesHint =
        steps.find((h) => h.coversAll) ?? steps.find((h) => h.extraMinutesPerDay === 30) ?? steps[steps.length - 1];
      if (minutesHint) hints.push(minutesHint);
      // One more study day a week (Saturday first, then Sunday, then the first free weekday).
      const freeDay = [6, 0, 1, 2, 3, 4, 5].find(
        (d) => (studyDayMask & (1 << d)) === 0 && (prefs.recurring_off_days & (1 << d)) === 0,
      );
      if (freeDay != null) {
        const n = expectedCount(variant({ ...calendar, studyDayMask: studyDayMask | (1 << freeDay) }));
        if (n > expected) {
          hints.push({ kind: "day", dayName: DAY_NAMES_PT[freeDay], expectedTopics: n, coversAll: n >= pendingTopics.length });
        }
      }
    }
    forecast = {
      pendingTopics: pendingTopics.length,
      expectedTopics: expected,
      notExpected: pendingTopics
        .filter((t) => !sched.topicFinishDay.has(t.id))
        .map((t) => ({
          id: t.id,
          name: t.name,
          specialtyName: specialtyById.get(t.specialty_id as number)?.name ?? "",
          tier: t.priority_tier,
        })),
      completedTopics: topicsInScope - pendingTopics.length - inReviewTopics,
      partialTopics: pendingTopics.reduce(
        (n, t) => n + (sched.topicsTouched.has(t.id) && !sched.topicFinishDay.has(t.id) ? 1 : 0), 0),
      inReviewTopics,
      studyDaysLeft: sched.studyDaysLeft,
      endsAtD60: d60StartKey != null && d60StartKey > todayKey,
      d60StartKey,
      minutesPerStudyDay: dailyMinutes,
      pendingMinutes: Math.round(sched.pendingMinutes),
      capacityMinutes: Math.round(sched.capacityMinutes),
      scheduledMinutes: Math.round(sched.scheduledMinutes),
      finishDay: sched.finishDay,
      hints,
      scope: {
        countedTypes: FORECAST_TYPES.filter((t) => allowedTypes.has(t)),
        audioLeftOutTopics: sched.audioLeftOut.size,
        excludedSpecialties: prefs.excluded_specialty_ids.length,
      },
    };
  }

  // ── Mini simulados: what each frequency would mean (shown BEFORE the student confirms) ──
  const simuladoEnabled = allowedTypes.has("simulado");
  const expectedWith = (c: SimuladoCadence): number | null => {
    if (!examKey) return null;
    if (c.sessionsPerWeek === cadence.sessionsPerWeek && c.everyWeeks === cadence.everyWeeks) {
      return forecast?.expectedTopics ?? null;
    }
    const r = simulateSchedule({
      ...scheduleInput, simuladoSessionsPerWeek: c.sessionsPerWeek, simuladoEveryWeeks: c.everyWeeks,
    });
    return pendingTopics.reduce((n, t) => n + (r.topicFinishDay.has(t.id) ? 1 : 0), 0);
  };
  const simulado: SimuladoPlanInfo = {
    enabled: simuladoEnabled,
    chosen: chosenFrequency,
    inForce: cadence.frequency,
    questions: settings.simuladoQuestions,
    sessionMinutes: simuladoMinutes,
    weeklyStudyMinutes,
    pendingTopics: forecast?.pendingTopics ?? null,
    options: SIMULADO_FREQUENCIES.map((f) => {
      const c = cadenceOf(f);
      return {
        frequency: f,
        sessionsPerWeek: c.sessionsPerWeek,
        everyWeeks: c.everyWeeks,
        weeklyMinutes: c.weeklyMinutes,
        feasible: c.feasible,
        expectedTopics: simuladoEnabled && c.feasible ? expectedWith(c) : null,
      };
    }),
  };

  // ── Registros (Karina 2026-11-19) ────────────────────────────────────────
  // The regular course's record counts what the student did, by each resource's own rule, from the whole history
  // (so it keeps growing when the student studies by choice during the 60D). Questions and mini simulados come from
  // quiz_attempts, minus every page of the MedHelp 60D (its Simulados 100Q never count here).
  const d60QuizPages = new Set<number>();
  for (const p of pages) if (p.content_module_id != null) d60QuizPages.add(p.id);
  for (const sp of signals.simulados?.pages.values() ?? []) if (!sp.isMini) d60QuizPages.add(sp.pageId);
  const answeredQuestions = new Set<number>();
  const answeredByPage = new Map<number, Set<number>>();
  for (const a of signals.quizAttempts) {
    if (a.question_id == null || d60QuizPages.has(a.page_id)) continue;
    answeredQuestions.add(Number(a.question_id));
    const set = answeredByPage.get(a.page_id) ?? new Set<number>();
    set.add(Number(a.question_id));
    answeredByPage.set(a.page_id, set);
  }
  let miniSimuladosConcluded = 0;
  for (const sp of signals.simulados?.pages.values() ?? []) {
    if (!sp.isMini || sp.questionIds.length === 0) continue;
    const got = answeredByPage.get(sp.pageId);
    if (got && sp.questionIds.every((q) => got.has(q))) miniSimuladosConcluded++;
  }
  let flashcardsStudied = 0;
  for (const n of seenByGroup.values()) flashcardsStudied += n;
  let revalidaUpConcluded = 0;
  for (const r of catalog?.revalidaUpPages.values() ?? []) if (completedLessons.has(r.lessonId)) revalidaUpConcluded++;
  let medvoiceConcluded = 0;
  for (const id of catalog?.medvoiceLessons.keys() ?? []) if (completedLessons.has(id)) medvoiceConcluded++;
  const regularRecord = {
    topicsConcluded: topicsInScope - pendingTopics.length - inReviewTopics,
    topicsTotal: topicsInScope,
    questionsAnswered: answeredQuestions.size,
    miniSimuladosConcluded,
    flashcardsStudied,
    revalidaUpConcluded,
    medvoiceConcluded,
  };
  const rec = signals.sixtyD?.record;
  const d60Record = inD60(todayKey) && rec
    ? { ...rec, percent: rec.available > 0 ? Math.round((rec.done / rec.available) * 100) : 0 }
    : null;

  // After the exam day the plan stops programming (see DerivedPlan.examHeld).
  // An ESTIMATED date that has passed is only an outdated guess: the plan keeps working as before.
  const examHeld = cohort?.date_confirmed === true && examDateKey != null && todayKey > examDateKey;

  const weakestSpecialties = (paused
    ? allRanked.slice().sort((a, b) => (a.accuracy ?? 0) - (b.accuracy ?? 0))
    : ranked
  ).slice(0, 5).map((r) => ({
    id: r.id, name: r.name, accuracy: r.accuracy, attempts: r.attempts, correct: r.correct,
    prioritized: prefs.focus_specialty_ids.includes(r.id),
  }));

  return {
    phase,
    daysToExam,
    examDate: examDateKey,
    routine,
    items: paused || examHeld ? [] : items,
    totalEstimatedMinutes: paused || examHeld ? 0 : items.reduce((sum, it) => sum + it.estimatedMinutes, 0),
    weakestSpecialties,
    paused,
    pauseReason,
    nextAvailableDate,
    progressToday,
    coverageWarning,
    todayBudgetMinutes: paused || examHeld ? 0 : Math.round(today.budgetMinutes + d60Today),
    inD60Period: inD60(todayKey),
    examHeld,
    regularRecord,
    d60Record,
    todayDoneMinutes: Math.round(doneMinutes),
    // The day's time is used up while work remains — as opposed to "nothing left to study".
    // (Inside the 60D period an empty day is not "time used up": the plan programmes only the 60D schedule.)
    dayComplete: !paused && !examHeld && !inD60(todayKey) && today.isStudyDay && items.length === 0 && (queue.length > 0 || signals.reviewDueToday > 0),
    pace,
    forecast: examHeld ? null : forecast,
    scheduleDays: sched.days,
    simulado,
    // PRESENTATION ONLY — not shown in the 60D period or after the exam (the regular list is not on screen then).
    doneToday: inD60(todayKey) || examHeld ? [] : doneToday,
  };
}

/** "2027-04-06" → "06/04". */
function shortDay(key: string): string {
  return `${key.slice(8, 10)}/${key.slice(5, 7)}`;
}

/** Minutes → "62 min" / "1 h 05 min" (an exact half rounds down: 62.5 → 62). */
function minutesLabel(minutes: number): string {
  const m = Math.max(1, Math.round(minutes - 1e-6));
  if (m < 90) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m - h * 60;
  return r === 0 ? `${h} h` : `${h} h ${String(r).padStart(2, "0")} min`;
}

/**
 * Exact minutes → whole minutes, in place, keeping the SUM equal to the rounded
 * total (largest remainder). Rounding each item on its own drifts: twelve items
 * of 2.5 min would show 36 min on a 30-minute day. No item shows less than 1.
 */
function wholeMinutes(items: PlanItem[]): void {
  const exact = items.map((it) => it.estimatedMinutes);
  const target = Math.round(exact.reduce((s, m) => s + m, 0));
  const floors = exact.map((m) => Math.floor(m));
  let missing = target - floors.reduce((s, m) => s + m, 0);
  const byRemainder = exact
    .map((m, i) => ({ i, r: m - Math.floor(m) }))
    .sort((a, b) => b.r - a.r);
  for (const { i } of byRemainder) {
    if (missing <= 0) break;
    floors[i]++;
    missing--;
  }
  items.forEach((it, i) => { it.estimatedMinutes = Math.max(1, floors[i]); });
}

/** topic_content.question_filter of a MedVoice link → the lesson it points at. */
function lessonIdOfLink(filter: unknown): number | null {
  if (!filter || typeof filter !== "object") return null;
  const n = Number((filter as { lesson_id?: unknown }).lesson_id);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** topic_content.question_filter of a MedVoice link → the title of the lesson it points at (as stored on the link). */
function lessonTitleOfLink(filter: unknown): string | null {
  if (!filter || typeof filter !== "object") return null;
  const t = (filter as { lesson_title?: unknown }).lesson_title;
  return typeof t === "string" && t.trim() ? t.trim() : null;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function countBits(mask: number): number {
  let n = 0;
  for (let i = 0; i < 7; i++) if (mask & (1 << i)) n++;
  return n;
}

function nextDateAfter(dateKey: string): string {
  return addDaysKey(dateKey, 1);
}

function nextDayMatchingMask(
  fromKey: string,
  mask: number,
  pauses: { pause_from: string; pause_until: string }[],
): string | null {
  if (mask === 0) return null; // no days are available — no resume date
  for (let i = 1; i <= 30; i++) {
    const key = addDaysKey(fromKey, i);
    if ((mask & (1 << dayOfWeekForKey(key))) === 0) continue;
    const inPause = pauses.some((p) => p.pause_from <= key && p.pause_until >= key);
    if (inPause) continue;
    return key;
  }
  return null; // didn't find one in next 30 days
}
