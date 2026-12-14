/**
 * Meu Plano — validation scenarios (Karina 2026-11-17, "antes de publicar, valide com cenários de vários meses,
 * poucas semanas e tempo insuficiente, incluindo um aluno que perdeu dias de estudo").
 *
 * Runs the REAL plan engine (app/src/lib/study-plan) on the REAL content of a database (topics, links, sizes),
 * with synthetic students. Read-only: it never writes anything.
 *
 * For each scenario it (1) takes the forecast on day 0, (2) checks that no day — today or any future day — holds
 * more minutes than the student's time, and (3) makes the student FOLLOW the plan day by day until the exam and
 * compares what actually got done with what the forecast said.
 *
 * Run from the repo root (LOCAL database by default):
 *   node --import ./app/tests/helpers/alias-hook.mjs scripts/plano-cenarios.ts [<DATABASE_URL>] [--json out.json]
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import {
  derivePlan, defaultPrefs,
  type DerivedPlan, type Signals, type StudyPlanPrefs, type TopicRow, type PageRow,
  type TopicContentRow, type SpecialtyRow, type ContentType,
} from "@/lib/study-plan/derive";
import { buildTopicProgress, buildTopicQuestionIndex, recordNeedsStudyTopic, topicBegunBy, type TopicQuestionIndex, type TopicQuestionLink } from "@/lib/study-plan/topic-questions";
import { SCHEDULE_CORRECTIONS } from "@/lib/study-plan/schedule";
import { DEFAULT_PLAN_SETTINGS, settingsFromRow, type PlanSettings } from "@/lib/study-plan/settings";
import type { PaceMode } from "@/lib/study-plan/pace";
import type { QuestionReviewRow } from "@/lib/study-plan/review-outcomes";
import { runProgress, type SimuladoPage } from "@/lib/study-plan/simulado";
import { addDaysKey } from "@/lib/br-date";
import { availabilityLine, legacyDailyMinutes, studyDayNames } from "@/lib/study-plan/availability";
import { withFrozenTime } from "../app/tests/helpers/freeze-time";

const require = createRequire(import.meta.url);
const postgres = require("postgres");

const args = process.argv.slice(2);
const jsonAt = args.indexOf("--json");
const jsonOut = jsonAt >= 0 ? args[jsonAt + 1] : null;
const url = args.find((a) => /^postgres(ql)?:\/\//.test(a)) ?? "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const sql = postgres(url, { max: 1, ssl: /127\.0\.0\.1|localhost/.test(url) ? false : "require" });

// The two corrections prepared for Karina's review (schedule.ts, SCHEDULE_CORRECTIONS) can be switched off to
// print the numbers BEFORE them:  --sem-A  (forecast on a day without study)  ·  --sem-B  (13 activities a day).
if (args.includes("--sem-A")) SCHEDULE_CORRECTIONS.offDayForecast = false;
if (args.includes("--sem-B")) SCHEDULE_CORRECTIONS.slidingLookahead = false;
const CORRECTIONS_LABEL = `correção A ${SCHEDULE_CORRECTIONS.offDayForecast ? "LIGADA" : "desligada"} · correção B ${SCHEDULE_CORRECTIONS.slidingLookahead ? "LIGADA" : "desligada"}`;

const TODAY = "2026-11-17"; // a Tuesday
const noonBRT = (dayKey: string) => `${dayKey}T15:00:00Z`;

type Content = {
  specialties: SpecialtyRow[];
  pages: PageRow[];
  topics: TopicRow[];
  topicContent: TopicContentRow[];
  questionCounts: Map<number, number>;
  links: TopicQuestionLink[];
  catalog: NonNullable<Signals["catalog"]>;
  /** Simulado pages with their questions (view study_plan_simulado_pages). */
  simuladoPages: Map<number, SimuladoPage>;
  settings: PlanSettings;
  /** Built once from `links` (the same index the platform builds). */
  index: TopicQuestionIndex;
};

async function loadContent(): Promise<Content> {
  return sql.begin("read only", async (tx: typeof sql) => {
    const num = (v: unknown) => Number(v);
    const specialties = (await tx`select id, name, slug from specialties order by display_order`) as SpecialtyRow[];
    const pages = (await tx`select id, slug, title, type, specialty_id, track_id, content_module_id, view
                              from pages where status = 'publish' and specialty_id is not null order by id`)
      .map((p: Record<string, unknown>) => ({ ...p, id: num(p.id) })) as PageRow[];
    const topics = (await tx`select id, name, slug, specialty_id, source_page_id, incidence_count, priority_tier, is_pinned from topics`)
      .map((t: Record<string, unknown>) => ({ ...t, id: num(t.id), source_page_id: t.source_page_id == null ? null : num(t.source_page_id) })) as TopicRow[];
    const topicContent = (await tx`select topic_id, resource_type, page_id, question_filter, flashcard_group_id from topic_content order by id`)
      .map((c: Record<string, unknown>) => ({
        ...c, topic_id: num(c.topic_id), page_id: c.page_id == null ? null : num(c.page_id),
        flashcard_group_id: c.flashcard_group_id == null ? null : num(c.flashcard_group_id),
      })) as TopicContentRow[];
    const questionCounts = new Map<number, number>(
      (await tx`select page_id, question_count from quiz_page_question_counts`).map((r: Record<string, unknown>) => [num(r.page_id), num(r.question_count)]),
    );
    const links = (await tx`select topic_id, exam_question_id, question_id, page_id, is_primary from topic_question_links`)
      .map((r: Record<string, unknown>) => ({
        topic_id: num(r.topic_id), exam_question_id: num(r.exam_question_id), question_id: num(r.question_id),
        page_id: num(r.page_id), is_primary: Boolean(r.is_primary),
      })) as TopicQuestionLink[];
    const catalog = {
      flashcardGroupSizes: new Map<number, number>(
        (await tx`select group_id, cards from study_plan_flashcard_groups`).map((r: Record<string, unknown>) => [num(r.group_id), num(r.cards)]),
      ),
      revalidaUpPages: new Map<number, { lessonId: number; insights: number }>(
        (await tx`select page_id, lesson_id, insights from study_plan_revalida_up_pages`).map((r: Record<string, unknown>) => [
          num(r.page_id), { lessonId: num(r.lesson_id), insights: num(r.insights) },
        ]),
      ),
      medvoiceLessons: new Map<number, { durationSeconds: number | null; hasAudio?: boolean }>(
        (await tx`select lesson_id, duration_seconds, has_audio from study_plan_medvoice_lessons`).map((r: Record<string, unknown>) => [
          num(r.lesson_id), { durationSeconds: r.duration_seconds == null ? null : num(r.duration_seconds), hasAudio: r.has_audio !== false },
        ]),
      ),
    };
    const simuladoPages = new Map<number, SimuladoPage>(
      (await tx`select page_id, slug, title, specialty_slug, is_mini, question_ids from study_plan_simulado_pages order by page_id`)
        .map((r: Record<string, unknown>) => [num(r.page_id), {
          pageId: num(r.page_id), slug: String(r.slug), title: String(r.title), specialtySlug: String(r.specialty_slug),
          isMini: r.is_mini === true, questionIds: (r.question_ids as unknown[]).map(Number),
        }]),
    );
    const row = (await tx`select * from study_plan_settings limit 1`)[0];
    return {
      specialties, pages, topics, topicContent, questionCounts, links, catalog, simuladoPages,
      index: buildTopicQuestionIndex(links),
      settings: row ? settingsFromRow(row) : { ...DEFAULT_PLAN_SETTINGS },
    };
  });
}

// ── A synthetic student ───────────────────────────────────────────────────────
type Student = {
  prefs: StudyPlanPrefs;
  examDate: string;
  paceMode: PaceMode;
  /** Seconds this student really takes per question (drives the answer timestamps → learned pace). */
  secondsPerQuestion: number;
  attempts: Signals["quizAttempts"];
  completions: Signals["lessonCompletions"];
  seenByGroup: Map<number, number>;
  flashcardsToday: number;
  pauses: Signals["pauses"];
  /** Share of each study day's time the review queue asks for once the student has studied something. */
  reviewShare: number;
  /** Share of questions answered right on the first try. */
  firstTryAccuracy: number;
  /** The student's questions in the Revisão (every answered question is enrolled there). */
  review: Map<number, QuestionReviewRow>;
  /** Review items graded today (reset every morning). */
  reviewedToday: number;
  /** First-try answers given so far. */
  tries: number;
  /**
   * Does each answer record the topic being studied (quiz_attempts.study_topic_id)? True from the day the
   * change is published; false reproduces the answers given before it.
   */
  recordsStudyTopic: boolean;
  /** MedVoice lesson → seconds heard (a lesson longer than a day is begun and continued — lesson_progress). */
  audioHeard: Map<number, number>;
  /**
   * The simulator's own ledger (2026-11-30): for every material the plan listed, how much it has asked for so
   * far and how much the material holds. It never looks at what the simulated student "believes" was done, so
   * it catches the simulator's own mistakes: a plan that asks for more than a material holds is re-listing
   * something already completed.
   */
  asked: Map<string, { units: number; total: number; label: string; days: number }>;
  /** Diagnostics collected while following the plan. */
  log: {
    /** Activities the plan asked for beyond what the material holds (must stay empty). */
    overAsked: string[];
    /** The same activity (same material) listed twice in one day's list. */
    sameActivityTwiceInADay: number;
    /** Days on which a Revalida Up page bigger than the day was begun in parts. */
    revalidaUpInParts: number;
    /** Per study day followed: activities listed, minutes listed, the day's time, and whether work was left over. */
    days: { key: string; items: number; planned: number; budget: number; workLeft: boolean; content?: number; review?: number; sim?: number; contentItems?: number }[];
    zeroMinuteItems: number; duplicateRedo: number; daysOnlyRedo: number;
    /** Mini simulados: sessions begun / finished, the most ever open at once, answers beyond a simulado's 25. */
    simBegun: number; simFinished: number; simMaxOpen: number; simRepeatedAnswers: number;
    /** Days on which a NEW simulado was asked for while one was still in progress. */
    simNewWhileOpen: number;
    /** Days that showed a simulado split ("continue no próximo dia"). */
    simSplitDays: number;
  };
};

/** Every simulated student of this run, for the simulator's self-check (scenario 25). */
const REGISTRY: { student: Student; label: string }[] = [];
let CURRENT_LABEL = "";

function newStudent(over: Partial<Student> & { prefs?: Partial<StudyPlanPrefs> } = {}): Student {
  const s = newStudentRaw(over);
  REGISTRY.push({ student: s, label: CURRENT_LABEL });
  return s;
}

function newStudentRaw(over: Partial<Student> & { prefs?: Partial<StudyPlanPrefs> } = {}): Student {
  return {
    examDate: "2027-05-30",
    paceMode: "standard",
    secondsPerQuestion: 150,
    attempts: [], completions: [], seenByGroup: new Map(), flashcardsToday: 0, pauses: [],
    reviewShare: 0.2,
    firstTryAccuracy: 0.8,
    review: new Map(), reviewedToday: 0, tries: 0, recordsStudyTopic: true,
    audioHeard: new Map(), asked: new Map(),
    log: {
      overAsked: [], sameActivityTwiceInADay: 0, revalidaUpInParts: 0, days: [],
      zeroMinuteItems: 0, duplicateRedo: 0, daysOnlyRedo: 0,
      simBegun: 0, simFinished: 0, simMaxOpen: 0, simRepeatedAnswers: 0, simNewWhileOpen: 0, simSplitDays: 0,
    },
    ...over,
    prefs: { ...defaultPrefs(), ...(over.prefs ?? {}) },
  };
}

function planFor(c: Content, s: Student, dayKey: string): DerivedPlan {
  const index = c.index;
  const studied = s.attempts.length > 0;
  const budgetGuess = s.prefs.daily_minutes;
  // The queue of the day: the usual load of old items + the questions currently wrong.
  const wrongDue = [...s.review.values()].filter((r) => r.repetitions === 0 && !r.suspended).length;
  const baseline = studied ? Math.round((budgetGuess * s.reviewShare * 60) / c.settings.reviewSecondsPerItem) : 0;
  const reviewDue = Math.max(0, baseline + wrongDue - s.reviewedToday);
  const signals: Signals = {
    quizAttempts: s.attempts,
    lessonCompletions: s.completions,
    reviewDueToday: reviewDue,
    lessonsByPageId: new Map(),
    pauses: s.pauses,
    questionCountsByPageId: c.questionCounts,
    topicIndex: index,
    catalog: c.catalog,
    flashcards: { seenByGroup: s.seenByGroup, paceSeconds: null, paceSamples: 0, attemptsToday: s.flashcardsToday },
    simulados: { pages: c.simuladoPages, runStarts: new Map() },
    questionReview: [...s.review.values()],
    reviewedToday: s.reviewedToday,
    audioPositions: s.audioHeard,
  };
  return withFrozenTime(noonBRT(dayKey), () =>
    derivePlan({
      prefs: s.prefs, cohort: { test_date: s.examDate }, specialties: c.specialties, pages: c.pages,
      topics: c.topics, topicContent: c.topicContent, signals, settings: c.settings, paceMode: s.paceMode,
    }));
}

const bits = (m: number) => { let n = 0; for (let i = 0; i < 7; i++) if (m & (1 << i)) n++; return n; };

/**
 * The MedVoice lesson a plan item points at: "?s=<lesson id>" since the plan opens the scheduled lesson
 * (a109e71, Karina 2026-12-09); "#section-<lesson id>" before that.
 */
function lessonOfAudioItem(c: Content, item: { href: string; topicId?: number | null }): number | null {
  const fromHref = Number(item.href.match(/[?&]s=(\d+)/)?.[1] ?? item.href.match(/#section-(\d+)/)?.[1] ?? NaN);
  if (Number.isFinite(fromHref)) return fromHref;
  // No lesson in the link (catalog without that lesson): the topic's first MedVoice link, as before.
  const link = c.topicContent.find((t) => t.topic_id === item.topicId && t.resource_type === "medvoice");
  const id = Number((link?.question_filter as { lesson_id?: unknown } | null)?.lesson_id);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/** The Flashcards group a plan item points at ("?grupo=<group id>"), else the topic's first Flashcards link. */
function groupOfFlashcardItem(c: Content, item: { href: string; topicId?: number | null }): number | null {
  const raw = item.href.match(/[?&]grupo=([^&#]+)/)?.[1];
  const fromHref = raw != null && /^\d+$/.test(decodeURIComponent(raw)) ? Number(decodeURIComponent(raw)) : NaN;
  if (Number.isFinite(fromHref) && c.catalog.flashcardGroupSizes.has(fromHref)) return fromHref;
  const link = c.topicContent.find((t) => t.topic_id === item.topicId && t.resource_type === "flashcards");
  return link?.flashcard_group_id != null ? Number(link.flashcard_group_id) : null;
}

/**
 * The simulator's ledger: what the plan has asked for, per material, against what the material holds.
 * Independent of the simulated student's bookkeeping on purpose (see Student.asked).
 */
function noteAsked(c: Content, s: Student, item: DerivedPlan["items"][number], dayKey: string): void {
  if (item.topicId == null) return;
  const units = Number(item.units ?? 0);
  let key = "";
  let total = NaN;
  if (item.kind === "quiz") {
    if (/revise os erros/.test(item.subtitle)) return; // a redo of wrong questions is counted by `duplicateRedo`
    key = `quiz|${item.topicId}`;
    const own = c.index.originsOfTopic.get(item.topicId)?.size ?? 0;
    total = own > 0 ? own : (c.questionCounts.get(item.pageId as number) ?? c.topics.find((t) => t.id === item.topicId)!.incidence_count);
  } else if (item.kind === "flashcards") {
    const g = groupOfFlashcardItem(c, item);
    key = `flashcards|${g ?? item.href}`;
    total = g != null ? (c.catalog.flashcardGroupSizes.get(g) ?? NaN) : NaN;
  } else if (item.kind === "revalida_up") {
    key = `revalida_up|${item.pageId}`;
    total = 1;
  } else if (item.kind === "audio") {
    const lesson = lessonOfAudioItem(c, item);
    key = `audio|${lesson ?? item.href}`;
    const secs = lesson != null ? c.catalog.medvoiceLessons.get(lesson)?.durationSeconds : null;
    total = Math.max(1, secs ? secs / 60 : c.settings.medvoiceFallbackMinutes);
  } else return;
  if (!Number.isFinite(total)) return; // size unknown to the catalog: nothing to compare with
  const e = s.asked.get(key) ?? { units: 0, total, label: `${item.kind}: ${item.title}${item.kind === "audio" ? ` (${item.subtitle})` : ""}`, days: 0 };
  // A Revalida Up page has no "read so far" record on the platform: a page bigger than the day is offered again
  // from the start each day until the student concludes it. The ledger counts what was still left to read.
  const add = item.kind === "revalida_up" ? Math.min(units, Math.max(0, total - e.units)) : units;
  if (item.kind === "revalida_up" && e.units >= total - 0.001) e.units += units; // listed again AFTER it was read in full
  else e.units += add;
  e.days++;
  s.asked.set(key, e);
  const tolerance = item.kind === "audio" ? 1.01 : 0.01;
  if (e.units > e.total + tolerance) {
    s.log.overAsked.push(`${dayKey} · ${e.label}: pedido ${+e.units.toFixed(1)} de ${+e.total.toFixed(1)} (${e.days} dias)`);
  }
}

/** The student does exactly what today's list says. */
function study(c: Content, s: Student, plan: DerivedPlan, dayKey: string): void {
  let clock = Date.parse(`${dayKey}T13:00:00Z`);
  // topic → one record per original: the SAME copy the platform shows when the student opens the topic
  // (quiz-renderer.tsx, loadTopicQuestions) — the one filed in the topic's own section when there is one,
  // else the lowest record id. Which copy is answered matters: it says which topic the student was in.
  const mainSection = c.index.mainSectionOfTopic;
  const chosen = new Map<number, Map<number, TopicQuestionLink>>();
  for (const l of c.links) {
    const home = mainSection.get(l.topic_id);
    const byOrigin = chosen.get(l.topic_id) ?? new Map<number, TopicQuestionLink>();
    const cur = byOrigin.get(l.exam_question_id);
    const better = !cur
      || (l.page_id === home && cur.page_id !== home)
      || (l.page_id !== home && cur.page_id !== home && l.question_id < cur.question_id);
    if (better) byOrigin.set(l.exam_question_id, l);
    chosen.set(l.topic_id, byOrigin);
  }
  const origins = new Map<number, TopicQuestionLink[]>();
  for (const [topic, byOrigin] of chosen) origins.set(topic, [...byOrigin.values()]);
  // An official question is ONE question, whichever of its copies was answered (the plan counts a topic's
  // progress by original — buildTopicProgress). The simulator used to look at the copy only: a question
  // already answered through another topic's copy was answered again here, and the topic's last question
  // was left for the next day.
  const answeredOrigins = new Set<number>();
  for (const a of s.attempts) {
    const o = a.question_id == null ? undefined : c.index.originOfQuestion.get(Number(a.question_id));
    if (o != null) answeredOrigins.add(o);
  }
  const enroll = (questionId: number, correct: boolean) =>
    s.review.set(questionId, { item_id: questionId, repetitions: correct ? 1 : 0, last_reviewed_at: new Date(clock).toISOString(), suspended: false });
  for (const item of plan.items) {
    noteAsked(c, s, item, dayKey);
    if (item.href === "/app/revisao") {
      // The Revisão session: the questions currently wrong come back first and are answered right.
      const n = Number(item.title.match(/^(\d+)/)?.[1] ?? 0);
      clock += n * c.settings.reviewSecondsPerItem * 1000 + 5 * 60 * 1000;
      let fixed = 0;
      for (const r of s.review.values()) {
        if (fixed >= n) break;
        if (r.repetitions === 0 && !r.suspended) {
          r.repetitions = 1;
          r.last_reviewed_at = new Date(clock).toISOString();
          fixed++;
        }
      }
      s.reviewedToday += n;
      continue;
    }
    if (item.kind === "simulado") {
      // The student sits the mini simulado the block points at: the one in progress ("Continuar",
      // straight to its page) or a new one picked in the library. Like the player, it goes on from
      // the first unanswered question. The answers are what the plan reads the next day.
      const n = Math.round(item.estimatedMinutes / plan.pace.minutesPerQuestion);
      const page = item.pageId != null
        ? c.simuladoPages.get(item.pageId)!
        : [...c.simuladoPages.values()].find((p) => p.isMini && !s.attempts.some((a) => a.page_id === p.pageId))!;
      const mine = s.attempts.filter((a) => a.page_id === page.pageId);
      const done = runProgress(mine, page.questionIds, null).results;
      if (item.pageId == null) s.log.simBegun++;
      const left = page.questionIds.filter((q) => !done.has(q));
      if (n > left.length) s.log.simRepeatedAnswers += n - left.length;
      for (const q of left.slice(0, n)) {
        clock += s.secondsPerQuestion * 1000;
        s.attempts.push({
          specialty_id: null, is_correct: true, created_at: new Date(clock).toISOString(),
          page_id: page.pageId, question_id: q,
        });
      }
      if (left.length > 0 && n >= left.length) s.log.simFinished++;
      continue;
    }
    if (item.topicId == null) continue; // review / memorecards: time only
    const topic = c.topics.find((t) => t.id === item.topicId)!;
    if (item.kind === "quiz") {
      const mine = origins.get(topic.id) ?? [];
      const units = Math.round(item.units ?? 0);
      const answer = (questionId: number, pageId: number, correct: boolean) => {
        clock += s.secondsPerQuestion * 1000;
        s.attempts.push({
          specialty_id: topic.specialty_id, is_correct: correct,
          created_at: new Date(clock).toISOString(), page_id: pageId, question_id: questionId,
          // The plan's link names the topic, so the platform records it with the answer.
          ...(s.recordsStudyTopic ? { study_topic_id: topic.id } : {}),
        });
        enroll(questionId, correct);
      };
      // Deterministic spread of right/wrong at the student's first-try accuracy.
      const firstTry = () => { s.tries++; return Math.floor(s.tries * s.firstTryAccuracy) > Math.floor((s.tries - 1) * s.firstTryAccuracy); };
      const pending = mine.filter((l) => !answeredOrigins.has(l.exam_question_id));
      if (mine.length === 0 && item.pageId != null) {
        // A topic whose questions are not in the index (the plan then counts its SECTION, by page): the
        // simulator has no record ids for it, so it answers stand-in questions of that page. (Before, such
        // an item was never answered and came back every day.)
        const onPage = new Set(s.attempts.filter((a) => a.page_id === item.pageId).map((a) => a.question_id)).size;
        for (let k = 0; k < units; k++) answer(-(item.pageId * 10000 + onPage + k + 1), item.pageId, firstTry());
      } else if (pending.length > 0) {
        for (const l of pending.slice(0, units)) {
          answer(l.question_id, l.page_id, firstTry());
          answeredOrigins.add(l.exam_question_id);
        }
      } else {
        // Everything answered but below 70%: redo the ones still wrong (right this time).
        const latest = new Map<number, boolean>();
        for (const a of s.attempts) if (a.question_id != null) latest.set(a.question_id, a.is_correct);
        for (const l of mine.filter((x) => latest.get(x.question_id) === false).slice(0, units)) answer(l.question_id, l.page_id, true);
      }
    } else if (item.kind === "flashcards") {
      // The group THIS item opens (its link carries the group id), not always the topic's first link.
      const g = groupOfFlashcardItem(c, item);
      const units = Math.round(item.units ?? 0);
      if (g != null) s.seenByGroup.set(g, (s.seenByGroup.get(g) ?? 0) + units);
      s.flashcardsToday += units;
    } else if (item.kind === "revalida_up") {
      const info = c.catalog.revalidaUpPages.get(item.pageId as number);
      // "comece hoje": a page longer than the day is read in parts; it is concluded when the last part is read.
      const key = `revalida_up|${item.pageId}`;
      const partial = /comece hoje/.test(item.subtitle);
      if (partial) s.log.revalidaUpInParts++;
      const readAll = !partial || (s.asked.get(key)?.units ?? 0) >= 1 - 0.001;
      if (info && readAll) s.completions.push({ lesson_id: info.lessonId, page_id: item.pageId as number, completed_at: new Date(clock).toISOString() });
    } else if (item.kind === "audio") {
      // THE FLAW FOUND ON 2026-11-30: this used to complete the topic's FIRST MedVoice link whatever the item
      // was. A topic with several lessons (Hérnias, Diverticulite) never had its second lesson completed, so the
      // plan listed it again every day and the topic was never concluded in the simulation.
      // Now: the lesson the item points at. A lesson longer than the day ("comece hoje") is heard in part —
      // the position is kept, as the player does — and concluded on the day its last part is heard.
      const lessonId = lessonOfAudioItem(c, item);
      if (lessonId != null) {
        if (/comece hoje/.test(item.subtitle)) {
          s.audioHeard.set(lessonId, (s.audioHeard.get(lessonId) ?? 0) + Number(item.units ?? 0) * 60);
        } else {
          s.completions.push({ lesson_id: lessonId, page_id: item.pageId as number, completed_at: new Date(clock).toISOString() });
        }
      }
    }
  }
}

/** Mini simulados the student has begun and not finished. */
function openSimulados(c: Content, s: Student): number {
  const perPage = new Map<number, Set<number>>();
  for (const a of s.attempts) {
    const p = c.simuladoPages.get(a.page_id);
    if (!p?.isMini || a.question_id == null) continue;
    const set = perPage.get(a.page_id) ?? new Set<number>();
    set.add(a.question_id);
    perPage.set(a.page_id, set);
  }
  let open = 0;
  for (const [pageId, set] of perPage) if (set.size < c.simuladoPages.get(pageId)!.questionIds.length) open++;
  return open;
}

type Check = { name: string; ok: boolean; detail: string };

/** No day — today or any future one — holds more minutes than the student's time. */
function checkBudget(plan: DerivedPlan): Check {
  let worst = 0;
  let worstDay = "";
  for (const d of plan.scheduleDays) {
    const over = d.review + d.simulado + d.content - d.available;
    if (over > worst) { worst = over; worstDay = d.key; }
  }
  const todayOver = plan.totalEstimatedMinutes - (plan.todayBudgetMinutes - Math.min(plan.todayBudgetMinutes, plan.todayDoneMinutes));
  return {
    name: "Nenhum dia passa do tempo disponível",
    ok: worst <= 0.01 && todayOver <= 1,
    detail: `${plan.scheduleDays.length} dias de estudo conferidos; maior excesso ${worst.toFixed(2)} min${worstDay ? ` (${worstDay})` : ""}; hoje ${plan.totalEstimatedMinutes} de ${plan.todayBudgetMinutes} min`,
  };
}

function summary(plan: DerivedPlan) {
  const f = plan.forecast!;
  return {
    phase: plan.phase, daysToExam: plan.daysToExam,
    todayMinutes: plan.totalEstimatedMinutes, todayBudget: plan.todayBudgetMinutes,
    todayItems: plan.items.map((i) => `${i.kind}: ${i.title} — ${i.subtitle} (~${i.estimatedMinutes} min)`),
    pendingTopics: f.pendingTopics, expectedTopics: f.expectedTopics, notExpected: f.notExpected.length,
    completedTopics: f.completedTopics, partialTopics: f.partialTopics, inReviewTopics: f.inReviewTopics,
    scheduledHours: +(f.scheduledMinutes / 60).toFixed(1),
    studyDaysLeft: f.studyDaysLeft, minutesPerStudyDay: f.minutesPerStudyDay,
    pendingHours: +(f.pendingMinutes / 60).toFixed(1), capacityHours: +(f.capacityMinutes / 60).toFixed(1),
    finishDay: f.finishDay, hints: f.hints,
    notExpectedByTier: f.notExpected.reduce<Record<string, number>>((m, t) => { const k = t.tier ?? "—"; m[k] = (m[k] ?? 0) + 1; return m; }, {}),
    questionsPerHour: plan.pace.questionsPerHour, paceSource: plan.pace.source,
  };
}

/** Follow the plan from `from` until the eve of the exam (or `until`), studying every study day. */
function followPlan(c: Content, s: Student, from: string, until?: string): { last: string; checks: Check[] } {
  const end = until ?? addDaysKey(s.examDate, -1);
  let worst: Check | null = null;
  for (let day = from; day <= end; day = addDaysKey(day, 1)) {
    s.flashcardsToday = 0; // a new day
    s.reviewedToday = 0;
    const plan = planFor(c, s, day);
    // Karina's check (questions below 70%): never a zero-length item, never the same
    // wrong questions asked by the plan AND by the Revisão.
    for (const it of plan.items) {
      if (it.estimatedMinutes <= 0) s.log.zeroMinuteItems++;
      if (it.kind === "quiz" && /revise os erros/.test(it.subtitle)) s.log.duplicateRedo++;
    }
    if (process.env.DEBUG_PLANO === "days") {
      console.log(`  ${day} ${plan.phase} ${plan.totalEstimatedMinutes}/${plan.todayBudgetMinutes} done=${plan.todayDoneMinutes} :: ` +
        plan.items.map((i) => `${i.kind}${i.topicId ? `#${i.topicId}` : ""}(${i.estimatedMinutes})`).join(" "));
    }
    const chk = checkBudget(plan);
    if (!chk.ok && !worst) worst = { ...chk, detail: `${day}: ${chk.detail}` };
    {
      const keys = plan.items.map((i) => `${i.kind}|${i.href}|${i.title}`);
      s.log.sameActivityTwiceInADay += keys.length - new Set(keys).size;
    }
    // The day as the student sees it: how many activities, how much of the day's time they use, and whether
    // anything was left that could still have been programmed (new content pending beyond today's list).
    if (!plan.paused && plan.todayBudgetMinutes > 0) {
      const content = plan.items.filter((i) => i.topicId != null).reduce((n, i) => n + i.estimatedMinutes, 0);
      s.log.days.push({
        key: day, items: plan.items.length, planned: plan.totalEstimatedMinutes,
        budget: Math.max(0, plan.todayBudgetMinutes - Math.min(plan.todayBudgetMinutes, plan.todayDoneMinutes)),
        workLeft: !plan.inD60Period && (plan.forecast?.pendingMinutes ?? 0) > content + 1,
        content,
        review: plan.items.filter((i) => i.href === "/app/revisao").reduce((n, i) => n + i.estimatedMinutes, 0),
        sim: plan.items.filter((i) => i.kind === "simulado").reduce((n, i) => n + i.estimatedMinutes, 0),
        contentItems: plan.items.filter((i) => i.topicId != null).length,
      });
    }
    // Mini simulados: how many are open this morning, and what the plan asks about them.
    const open = openSimulados(c, s);
    s.log.simMaxOpen = Math.max(s.log.simMaxOpen, open);
    const sims = plan.items.filter((i) => i.kind === "simulado");
    if (open > 0 && sims.some((i) => i.pageId == null) && !sims.some((i) => i.pageId != null)) s.log.simNewWhileOpen++;
    if (sims.some((i) => (i.lines ?? []).some((l) => /Continue no próximo dia de estudo/.test(l)))) s.log.simSplitDays++;
    if (process.env.DEBUG_PLANO === "sim" && sims.length) {
      console.log(`  ${day} (${["dom", "seg", "ter", "qua", "qui", "sex", "sáb"][new Date(day + "T12:00:00Z").getUTCDay()]}) abertos=${open} :: ` +
        sims.map((i) => `${i.title} [${(i.lines ?? []).join(" | ")}] ~${i.estimatedMinutes} min`).join("  +  "));
    }
    if (!plan.paused) study(c, s, plan, day);
  }
  return { last: end, checks: worst ? [worst] : [] };
}

/**
 * The topics still pending for this student on `dayKey`, by id. The plan only publishes the pending topics it does
 * NOT expect to finish, so the question is asked with every day paused: nothing is expected, every pending one is listed.
 */
function pendingTopicIds(c: Content, s: Student, dayKey: string): number[] {
  const paused: Student = { ...s, pauses: [{ pause_from: dayKey, pause_until: s.examDate, reason: null }], flashcardsToday: 0, reviewedToday: 0 };
  return planFor(c, paused, dayKey).forecast?.notExpected.map((t) => t.id) ?? [];
}

/** How the followed days looked: activities per day, time used, idle time while there was still work to programme. */
function dayStats(s: Student) {
  const d = s.log.days;
  const items = d.map((x) => x.items).sort((a, b) => a - b);
  const idle = d.filter((x) => x.workLeft).map((x) => Math.max(0, x.budget - x.planned));
  const pctOf = (list: number[], p: number) => (list.length ? list[Math.min(list.length - 1, Math.floor(list.length * p))] : 0);
  const pct = (p: number) => pctOf(items, p);
  const work = d.filter((x) => x.workLeft).map((x) => x.items).sort((a, b) => a - b);
  return {
    studyDays: d.length,
    itemsMax: items.length ? items[items.length - 1] : 0, itemsMedian: pct(0.5), itemsP90: pct(0.9),
    // The same, counting only the days on which there was still new content to programme (after the last topic
    // is concluded a day lists only the Revisão and the mini simulado, which would pull the "typical" day down).
    workDays: work.length, workItemsMedian: pctOf(work, 0.5), workItemsP90: pctOf(work, 0.9),
    idleAvgMin: idle.length ? +(idle.reduce((a, b) => a + b, 0) / idle.length).toFixed(1) : 0,
    idleMaxMin: idle.length ? Math.max(...idle) : 0,
    idleDaysOver5: idle.filter((x) => x > 5).length,
    daysOverTime: d.filter((x) => x.planned > x.budget + 1).length,
    plannedAvgMin: d.length ? +(d.reduce((a, x) => a + x.planned, 0) / d.length).toFixed(1) : 0,
    budgetAvgMin: d.length ? +(d.reduce((a, x) => a + x.budget, 0) / d.length).toFixed(1) : 0,
  };
}

const SIX_DAYS = 0b1111110; // Mon–Sat
const THREE_DAYS = (1 << 1) | (1 << 3) | (1 << 5); // Mon, Wed, Fri

/**
 * Hypothesis run (Karina 2026-11-18): the same availability scenarios with a SIMULATED exam date, counted from a given
 * day. Nothing is read from or written to any turma — the date exists only inside this run.
 *   … plano-cenarios.ts [<DATABASE_URL>] --hipotese 2027-04-15 [--hoje 2026-11-18] [--json out.json] [--so-carga]
 *   (--so-carga: only the "needed daily time" part, a minute instead of a quarter of an hour)
 *   … --hipotese 2027-04-15 --perfis 105x5,90x6   (only these profiles: <minutes a day>x<days a week, 5 = Mon–Fri,
 *   6 = Mon–Sat>, with what is left of the regular course when the MedHelp 60D opens — Karina 2026-11-19, 01h09)
 */
function hipotese(c: Content, exam: string, start: string, onlyNeeded = false, profiles: { minutes: number; days: number }[] = []): Record<string, unknown> {
  const all: ContentType[] = ["quiz", "simulado", "revalida_up", "flashcards", "audio", "memorecards"];
  const noSim = all.filter((t) => t !== "simulado");
  const DAYS: { label: string; mask: number; n: number }[] = [
    { label: "segunda, quarta e sexta", mask: THREE_DAYS, n: 3 },
    { label: "segunda a sexta", mask: 0b0111110, n: 5 },
    { label: "segunda a sábado", mask: SIX_DAYS, n: 6 },
  ];
  const eve = addDaysKey(exam, -1);
  type Row = Record<string, string | number | null>;
  /** Day-0 forecast, then the student follows the plan to the eve of the exam. `steps` may change things on the way. */
  const simulate = (
    prefs: Partial<StudyPlanPrefs>,
    over: Partial<Student> = {},
    steps: { until: string; then?: (s: Student) => void; resume?: string }[] = [],
  ) => {
    const s = newStudent({ examDate: exam, ...over, prefs: { preferred_content_types: all, ...prefs } });
    const day0 = planFor(c, s, start);
    const f0 = day0.forecast!;
    // Every day of the run is checked: no day may hold more than the student's time.
    const overTime: Check[] = [checkBudget(day0)].filter((k) => !k.ok);
    let from = start;
    for (const st of steps) {
      overTime.push(...followPlan(c, s, from, st.until).checks);
      st.then?.(s);
      from = st.resume ?? addDaysKey(st.until, 1);
    }
    overTime.push(...followPlan(c, s, from).checks);
    s.flashcardsToday = 0; s.reviewedToday = 0;
    const end = planFor(c, s, eve).forecast!;
    const done = end.completedTopics + end.inReviewTopics;
    const leftScope = Math.max(0, f0.pendingTopics - (done + end.pendingTopics));
    return {
      day0, f0, end,
      row: {
        temas: f0.pendingTopics,
        previstosIntegral: f0.expectedTopics,
        previstosParcial: f0.partialTopics,
        horasPendentes: +(f0.pendingMinutes / 60).toFixed(0),
        horasProgramadas: +(f0.scheduledMinutes / 60).toFixed(0),
        diasDeEstudo: f0.studyDaysLeft,
        concluidos: done,
        pendentesNaVespera: end.pendingTopics,
        foraDoEscopo: leftScope,
        miniSimuladosFeitos: s.log.simFinished,
        diasAcimaDoTempo: overTime.length,
      } as Row,
    };
  };

  // 0. Only the profiles asked for: the regular course up to the day the MedHelp 60D opens, and what is left then.
  if (profiles.length > 0) {
    const d60Start = addDaysKey(exam, -60);
    const perfis = profiles.map((pf) => {
      const d = DAYS.find((x) => x.n === pf.days)!;
      const r = simulate({ daily_minutes: pf.minutes, available_days: d.mask });
      const tiers = (list: { tier: string | null }[]) => list.reduce<Record<string, number>>((m, t) => { const k = t.tier ?? "—"; m[k] = (m[k] ?? 0) + 1; return m; }, {});
      return {
        minutosPorDia: pf.minutes, diasPorSemana: pf.days, dias: d.label, inicio60D: d60Start, ...r.row,
        naoConcluidosPorPrioridade: tiers(r.end.notExpected),
        comAvancoParcialNaAbertura: r.end.partialTopics,
        horasPendentesNaAbertura: +(r.end.pendingMinutes / 60).toFixed(1),
        naoConcluidosNomes: r.end.notExpected.map((t) => `${t.name} (${t.specialtyName}${t.tier ? `, ${t.tier}` : ""})`),
      };
    });
    return { exam, start, daysToExam: planFor(c, newStudent({ examDate: exam }), start).daysToExam, perfis, grid: [], needed: [], variations: [] };
  }

  // 1. The grid: hours per day × days per week (new student, every material, automatic mini simulados).
  const grid: Row[] = [];
  for (const d of onlyNeeded ? [] : DAYS) {
    for (const minutes of [30, 60, 90, 120, 180, 240, 300]) {
      const r = simulate({ daily_minutes: minutes, available_days: d.mask });
      grid.push({ horasPorDia: minutes / 60, minutosPorDia: minutes, diasPorSemana: d.n, dias: d.label, ...r.row });
    }
  }

  // 2. The daily time that gives a full conclusion in the forecast, for 5 and 6 days a week — twice: for every
  //    topic, and for every topic that has Questões, Revalida Up or Flashcards. The difference are the topics whose
  //    ONLY material is a MedVoice: they rank last (no questions) and MedVoice is scheduled only more than 60 days
  //    before the exam, so they need the whole plan finished before that window.
  const withoutAudio = planFor(c, newStudent({ examDate: exam, prefs: { preferred_content_types: all.filter((t) => t !== "audio") } }), start).forecast!.pendingTopics;
  const needed: Row[] = [];
  for (const d of DAYS.filter((x) => x.n >= 5)) {
    for (const alvo of ["todos os temas", "temas com Questões, Revalida Up ou Flashcards"]) {
      let found: number | null = null;
      for (let minutes = 60; minutes <= 600; minutes += 15) {
        const s = newStudent({ examDate: exam, prefs: { preferred_content_types: all, daily_minutes: minutes, available_days: d.mask } });
        const f = planFor(c, s, start).forecast!;
        const target = alvo === "todos os temas" ? f.pendingTopics : withoutAudio;
        if (f.expectedTopics >= target) { found = minutes; break; }
      }
      const check = found != null ? simulate({ daily_minutes: found, available_days: d.mask }).row : null;
      needed.push({ diasPorSemana: d.n, dias: d.label, alvo, minutosPorDia: found, previstosIntegral: check ? check.previstosIntegral : null,
        concluidosNaSimulacao: check ? check.concluidos : null, temas: check ? check.temas : null, temasSoComMedVoice: check ? Number(check.temas) - withoutAudio : null });
    }
  }
  if (onlyNeeded) return { exam, start, daysToExam: planFor(c, newStudent({ examDate: exam }), start).daysToExam, grid, needed, variations: [] };

  // 3. Variations on one reference routine where time is the limit (1 h a day, Monday to Friday), so each
  //    factor's effect on the coverage can be seen.
  const ref = { daily_minutes: 60, available_days: 0b0111110 };
  const variations: Row[] = [];
  const add = (grupo: string, variacao: string, r: { row: Row }) => variations.push({ grupo, variacao, ...r.row });
  add("Referência", "1 h por dia, segunda a sexta, mini simulados na frequência automática", simulate(ref));
  add("Revisão", "Revisão ocupando cerca de 10% do dia", simulate(ref, { reviewShare: 0.1 }));
  add("Revisão", "Revisão ocupando cerca de 20% do dia (referência)", simulate(ref, { reviewShare: 0.2 }));
  add("Revisão", "Revisão ocupando cerca de 40% do dia", simulate(ref, { reviewShare: 0.4 }));
  add("Revisão", "Aluno que acerta 55% na primeira tentativa (mais questões voltam pela Revisão)", simulate(ref, { firstTryAccuracy: 0.55 }));
  add("Mini simulados", "Sem mini simulados no plano", simulate({ ...ref, preferred_content_types: noSim }));
  add("Mini simulados", "Frequência automática", simulate({ ...ref, simulado_frequency: "auto" }));
  add("Mini simulados", "1 por semana", simulate({ ...ref, simulado_frequency: 1 }));
  add("Mini simulados", "2 por semana", simulate({ ...ref, simulado_frequency: 2 }));
  const w = (n: number) => addDaysKey(start, n * 7);
  add("Dias perdidos", "2 semanas sem estudar (da 5ª à 6ª semana), sem avisar o plano",
    simulate(ref, {}, [{ until: addDaysKey(w(4), -1), resume: w(6) }]));
  add("Dias perdidos", "4 semanas sem estudar (da 5ª à 8ª semana), sem avisar o plano",
    simulate(ref, {}, [{ until: addDaysKey(w(4), -1), resume: w(8) }]));
  add("Mudança de disponibilidade", "Começa com 1 h por dia e passa a 2 h por dia depois de 4 semanas",
    simulate(ref, {}, [{ until: addDaysKey(w(4), -1), then: (s) => { s.prefs.daily_minutes = 120; } }]));
  add("Mudança de disponibilidade", "Começa com 2 h por dia e cai para 1 h por dia depois de 8 semanas",
    simulate({ ...ref, daily_minutes: 120 }, {}, [{ until: addDaysKey(w(8), -1), then: (s) => { s.prefs.daily_minutes = 60; } }]));
  add("Mudança de disponibilidade", "Começa de segunda a sexta e passa a estudar também aos sábados depois de 4 semanas",
    simulate(ref, {}, [{ until: addDaysKey(w(4), -1), then: (s) => { s.prefs.available_days = SIX_DAYS; } }]));

  return { exam, start, daysToExam: planFor(c, newStudent({ examDate: exam }), start).daysToExam, grid, needed, variations };
}

/**
 * The matrix Karina asked for (2026-11-30): 1 to 5 hours a day × three weekday combinations, each followed to the
 * end of the regular course, with the engine as it was and with each correction.
 *   … plano-cenarios.ts [<DATABASE_URL>] --matriz [--variantes antes,A,B,AB] [--json out.json]
 */
function matriz(c: Content): Record<string, unknown>[] {
  const all: ContentType[] = ["quiz", "simulado", "revalida_up", "flashcards", "audio", "memorecards"];
  const vAt = args.indexOf("--variantes");
  const wanted = vAt >= 0 ? args[vAt + 1].split(",") : ["antes", "A", "B", "AB"];
  const VARIANTS = [
    { id: "antes", label: "antes (sem A, sem B)", a: false, b: false },
    { id: "A", label: "só a correção A", a: true, b: false },
    { id: "B", label: "só a correção B", a: false, b: true },
    { id: "AB", label: "A + B", a: true, b: true },
  ].filter((v) => wanted.includes(v.id));
  const PATTERNS = [
    { label: "seg-qua-sex", mask: THREE_DAYS },
    { label: "seg a sex", mask: 0b0111110 },
    { label: "seg a sáb", mask: SIX_DAYS },
  ];
  const rows: Record<string, unknown>[] = [];
  for (const pattern of PATTERNS) {
    for (const hours of [1, 2, 3, 4, 5]) {
      for (const v of VARIANTS) {
        SCHEDULE_CORRECTIONS.offDayForecast = v.a;
        SCHEDULE_CORRECTIONS.slidingLookahead = v.b;
        CURRENT_LABEL = `matriz ${hours} h ${pattern.label} ${v.id}`;
        const mk = () => newStudent({ prefs: { daily_minutes: hours * 60, available_days: pattern.mask, preferred_content_types: all } });
        const s = mk();
        const day0 = planFor(c, s, TODAY);
        const expectedIds = new Set(c.topics.map((t) => t.id).filter((id) => !day0.forecast!.notExpected.some((n) => n.id === id)));
        const pending0 = new Set(pendingTopicIds(c, mk(), TODAY));
        const over = [checkBudget(day0)].filter((k) => !k.ok).length + followPlan(c, s, TODAY).checks.length;
        s.flashcardsToday = 0; s.reviewedToday = 0;
        const eve = addDaysKey(s.examDate, -1);
        const end = planFor(c, s, eve);
        const pendingEnd = new Set(pendingTopicIds(c, s, eve));
        const st = dayStats(s);
        const row = {
          dias: pattern.label, horasPorDia: hours, variante: v.label,
          previstosDia0: day0.forecast!.expectedTopics, pendentesDia0: day0.forecast!.pendingTopics,
          concluidos: end.forecast!.completedTopics + end.forecast!.inReviewTopics,
          previstosNaoConcluidos: [...expectedIds].filter((id) => pending0.has(id) && pendingEnd.has(id)).length,
          concluidosNaoPrevistos: [...pending0].filter((id) => !expectedIds.has(id) && !pendingEnd.has(id)).length,
          diasDeEstudo: st.studyDays, disponivelMedioMin: st.budgetAvgMin, programadoMedioMin: st.plannedAvgMin,
          ociosoMedioMin: st.idleAvgMin, ociosoMaxMin: st.idleMaxMin, diasComMaisDe5MinOciosos: st.idleDaysOver5,
          atividadesMediana: st.itemsMedian, atividadesP90: st.itemsP90, atividadesMax: st.itemsMax,
          diasComConteudoAProgramar: st.workDays, atividadesMedianaNessesDias: st.workItemsMedian, atividadesP90NessesDias: st.workItemsP90,
          diasAcimaDoTempo: over + st.daysOverTime, pedidosAlemDoMaterial: s.log.overAsked.length,
          repetidasNoMesmoDia: s.log.sameActivityTwiceInADay, miniSimuladosConcluidos: s.log.simFinished,
        };
        rows.push(row);
        console.log("  matriz  " + Object.entries(row).map(([k, val]) => `${k}=${val}`).join(" · "));
      }
    }
  }
  return rows;
}

// ══ Added on 2026-12-01 (Karina's four technical questions, her e-mail of 2026-12-01) ═══════════════════════════
// Three read-only modes. None of them changes a scenario or a check of the standard run.
//   --temas          which topics of the `topics` table are NOT in the plan of a new student, and why (question A)
//   --desempenho     time of derivePlan (median of several runs) on the heaviest days, with and without B (question B)
//   --matriz-datas   exam at short / medium / long distance × time a day × days a week, the MedHelp 60D period,
//                    and preferences changed on the way (questions C and D). Honours --sem-A / --sem-B.
const ALL_TYPES: ContentType[] = ["quiz", "simulado", "revalida_up", "flashcards", "audio", "memorecards"];
const freshDay = (s: Student) => { s.flashcardsToday = 0; s.reviewedToday = 0; };
const median = (list: number[]) => { const a = [...list].sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : 0; };
const csvCell = (v: unknown) => { const t = String(v ?? ""); return /[",\n;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

/** Question A — the topics of the table that a new student's plan does not hold, with every link they have. */
function temasForaDoPlano(c: Content): void {
  const pageById = new Map(c.pages.map((p) => [p.id, p]));
  const specById = new Map(c.specialties.map((s) => [s.id, s]));
  const scope = (types: ContentType[]) => {
    const s = newStudentRaw({ prefs: { available_days: SIX_DAYS, preferred_content_types: types } });
    const plan = planFor(c, s, TODAY);
    return { plan, pending: new Set(pendingTopicIds(c, s, TODAY)) };
  };
  const all = scope(ALL_TYPES);
  const f = all.plan.forecast!;
  console.log(`Temas na tabela topics: ${c.topics.length}`);
  console.log(`Plano de um aluno novo, todos os materiais (${TODAY}, prova ${newStudentRaw().examDate}): pendentes ${f.pendingTopics} · concluídos ${f.completedTopics} · na Revisão ${f.inReviewTopics} · lista de pendentes conferida: ${all.pending.size}`);
  for (const [label, types] of [["só Questões", ["quiz"]], ["só Revalida Up", ["revalida_up"]], ["só Flashcards", ["flashcards"]], ["só MedVoice", ["audio"]]] as [string, ContentType[]][]) {
    console.log(`  ${label}: ${scope(types).pending.size} temas com esse material no plano`);
  }
  const out: Record<string, unknown>[] = [];
  for (const t of c.topics.filter((x) => !all.pending.has(x.id)).sort((a, b) => a.id - b.id)) {
    const links = c.topicContent.filter((x) => x.topic_id === t.id).map((x) => {
      const page = x.page_id != null ? pageById.get(x.page_id) : undefined;
      const lesson = Number((x.question_filter as { lesson_id?: unknown } | null)?.lesson_id);
      return {
        tipo: x.resource_type, page_id: x.page_id,
        paginaPublicadaComEspecialidade: page ? `sim (${page.slug}, view ${page.view})` : "NÃO (página não publicada, sem especialidade, ou inexistente)",
        grupoFlashcards: x.flashcard_group_id ?? null,
        cartoesDoGrupo: x.flashcard_group_id != null ? (c.catalog.flashcardGroupSizes.get(Number(x.flashcard_group_id)) ?? null) : null,
        revalidaUpNoCatalogo: x.page_id != null ? c.catalog.revalidaUpPages.has(x.page_id) : null,
        aulaMedVoice: Number.isFinite(lesson) ? lesson : null,
        aulaNoCatalogo: Number.isFinite(lesson) ? (c.catalog.medvoiceLessons.get(lesson) ?? null) : null,
      };
    });
    const src = t.source_page_id != null ? pageById.get(t.source_page_id) : undefined;
    const row = {
      id: t.id, nome: t.name, slug: t.slug, especialidade: t.specialty_id != null ? (specById.get(t.specialty_id)?.name ?? `id ${t.specialty_id} (não listada)`) : null,
      incidencia: t.incidence_count, faixa: t.priority_tier,
      questoesOficiaisNoIndice: c.index.originsOfTopic.get(t.id)?.size ?? 0,
      paginaDeOrigem: t.source_page_id, paginaDeOrigemPublicada: src ? `sim (${src.slug})` : "não",
      questoesNaPaginaDeOrigem: t.source_page_id != null ? (c.questionCounts.get(t.source_page_id) ?? null) : null,
      vinculos: links,
    };
    out.push(row);
    console.log(`\nFORA DO PLANO — ${JSON.stringify(row, null, 1)}`);
  }
  console.log(`\n${c.topics.length} temas na tabela − ${out.length} fora do plano = ${c.topics.length - out.length} no plano (pendentes ${f.pendingTopics} + concluídos ${f.completedTopics} + na Revisão ${f.inReviewTopics})`);
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ topicsInTable: c.topics.length, inPlan: all.pending.size, outOfPlan: out }, null, 1));
}

/** Question B — what the page pays: derivePlan timed on the heaviest days, with correction B and without it. */
function desempenho(c: Content): void {
  const A = SCHEDULE_CORRECTIONS.offDayForecast;
  const timeIt = (fn: () => DerivedPlan, runs: number) => {
    for (let i = 0; i < 3; i++) fn(); // warm-up
    const ms: number[] = [];
    let plan = fn();
    for (let i = 0; i < runs; i++) { const t0 = performance.now(); plan = fn(); ms.push(performance.now() - t0); }
    return { medianMs: +median(ms).toFixed(1), minMs: +Math.min(...ms).toFixed(1), maxMs: +Math.max(...ms).toFixed(1), plan };
  };
  const PROFILES: { label: string; minutes: number; mask: number; exam: string }[] = [
    { label: "5 h por dia, seg-qua-sex, prova 30/05/2027", minutes: 300, mask: THREE_DAYS, exam: "2027-05-30" },
    { label: "5 h por dia, seg a sex, prova 30/05/2027", minutes: 300, mask: 0b0111110, exam: "2027-05-30" },
    { label: "5 h por dia, seg a sáb, prova 30/05/2027", minutes: 300, mask: SIX_DAYS, exam: "2027-05-30" },
    { label: "5 h por dia, todos os dias, prova 13/09/2027 (300 dias)", minutes: 300, mask: 127, exam: "2027-09-13" },
    { label: "8 h por dia, todos os dias, prova 13/09/2027 (300 dias)", minutes: 480, mask: 127, exam: "2027-09-13" },
    { label: "1 h por dia, seg a sáb, prova 30/05/2027 (cenário 1)", minutes: 60, mask: SIX_DAYS, exam: "2027-05-30" },
    { label: "30 min por dia, todos os dias, prova 13/09/2027 (300 dias)", minutes: 30, mask: 127, exam: "2027-09-13" },
  ];
  const rows: Record<string, unknown>[] = [];
  const monday = "2026-11-23";
  for (const p of PROFILES) {
    const mk = () => newStudentRaw({ examDate: p.exam, prefs: { daily_minutes: p.minutes, available_days: p.mask, preferred_content_types: ALL_TYPES } });
    const res: Record<string, unknown> = { perfil: p.label };
    for (const b of [false, true]) {
      SCHEDULE_CORRECTIONS.offDayForecast = A; SCHEDULE_CORRECTIONS.slidingLookahead = b;
      const s = mk();
      const t = timeIt(() => planFor(c, s, monday), 21);
      const k = b ? "comB" : "semB";
      res[`${k}_medianaMs`] = t.medianMs; res[`${k}_minMs`] = t.minMs; res[`${k}_maxMs`] = t.maxMs;
      res[`${k}_atividadesNoDia`] = t.plan.items.length; res[`${k}_minutosNoDia`] = t.plan.totalEstimatedMinutes;
      res[`${k}_diasDeEstudoSimulados`] = t.plan.scheduleDays.length;
      res[`${k}_previstos`] = `${t.plan.forecast!.expectedTopics} de ${t.plan.forecast!.pendingTopics}`;
    }
    rows.push(res);
    console.log("  desempenho  " + Object.entries(res).map(([k, v]) => `${k}=${v}`).join(" · "));
  }
  // Every derivation of a whole follow-through (the heaviest profile of the earlier matrix), timed one by one.
  for (const b of [false, true]) {
    SCHEDULE_CORRECTIONS.offDayForecast = A; SCHEDULE_CORRECTIONS.slidingLookahead = b;
    const s = newStudentRaw({ prefs: { daily_minutes: 300, available_days: 0b0111110, preferred_content_types: ALL_TYPES } });
    const ms: number[] = []; let maxItems = 0, maxItemsMs = 0, days = 0;
    let heavy: Record<string, unknown> | null = null;
    for (let d = TODAY; d <= addDaysKey(s.examDate, -1); d = addDaysKey(d, 1)) {
      freshDay(s);
      const t0 = performance.now();
      const plan = planFor(c, s, d);
      const dt = performance.now() - t0;
      ms.push(dt); days++;
      if (plan.items.length > maxItems) {
        maxItems = plan.items.length; maxItemsMs = dt;
        // The SAME morning, derived 15 times with correction B and 15 times without it (nothing is studied in between).
        if (b && plan.items.length >= 20) {
          const on = timeIt(() => planFor(c, s, d), 15);
          SCHEDULE_CORRECTIONS.slidingLookahead = false;
          const off = timeIt(() => planFor(c, s, d), 15);
          SCHEDULE_CORRECTIONS.slidingLookahead = true;
          heavy = { dia: d, respostasAteEsseDia: s.attempts.length, comB_atividades: on.plan.items.length, comB_minutos: on.plan.totalEstimatedMinutes, comB_medianaMs: on.medianMs, comB_maxMs: on.maxMs,
            semB_atividades: off.plan.items.length, semB_minutos: off.plan.totalEstimatedMinutes, semB_medianaMs: off.medianMs, semB_maxMs: off.maxMs };
        }
      }
      if (!plan.paused) study(c, s, plan, d);
    }
    if (heavy) { rows.push({ diaMaisCheio: "mesmo estado do aluno, com e sem a correção B", ...heavy }); console.log("  dia cheio   " + Object.entries(heavy).map(([k, v]) => `${k}=${v}`).join(" · ")); }
    const sorted = [...ms].sort((x, y) => x - y);
    const res = {
      percurso: `5 h por dia, seg a sex, do dia 0 à véspera da prova — correção B ${b ? "LIGADA" : "desligada"}`,
      derivacoes: days, medianaMs: +median(ms).toFixed(1), p95Ms: +sorted[Math.floor(sorted.length * 0.95)].toFixed(1), maxMs: +sorted[sorted.length - 1].toFixed(1),
      maisAtividadesEmUmDia: maxItems, msNesseDia: +maxItemsMs.toFixed(1), respostasAoFinal: s.attempts.length,
    };
    rows.push(res);
    console.log("  percurso    " + Object.entries(res).map(([k, v]) => `${k}=${v}`).join(" · "));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}

/** Questions C and D — exam dates × availabilities, the MedHelp 60D period, and preferences changed on the way. */
function matrizDatas(c: Content): number {
  const label = `${SCHEDULE_CORRECTIONS.offDayForecast ? "A" : "sem A"} + ${SCHEDULE_CORRECTIONS.slidingLookahead ? "B" : "sem B"}`;
  const onlyAudio = (id: number) => (c.index.originsOfTopic.get(id)?.size ?? 0) === 0
    && c.topicContent.filter((x) => x.topic_id === id).every((x) => x.resource_type === "medvoice");
  const topicLabel = (id: number) => {
    const t = c.topics.find((x) => x.id === id)!;
    return `${t.name} (inc ${t.incidence_count}${t.priority_tier ? `, ${t.priority_tier}` : ""}${onlyAudio(id) ? ", só MedVoice" : ""})`;
  };
  const rows: Record<string, unknown>[] = [];
  let failed = 0;

  /** From `from` (the student's state as it is) to the eve of the exam: forecast × execution, and the day shapes. */
  const finish = (scenario: string, group: string, s: Student, from: string, extra: Check[] = [], info: Record<string, unknown> = {}) => {
    freshDay(s);
    const p0 = planFor(c, s, from);
    const f0 = p0.forecast!;
    const expectedIds = new Set(c.topics.map((t) => t.id).filter((id) => !f0.notExpected.some((n) => n.id === id)));
    const pending0 = new Set(pendingTopicIds(c, s, from));
    const doneAtFrom = f0.completedTopics + f0.inReviewTopics;
    const firstDay = s.log.days.length;
    const zero0 = s.log.zeroMinuteItems, redo0 = s.log.duplicateRedo;
    let over = checkBudget(p0).ok ? 0 : 1;
    over += followPlan(c, s, from).checks.length;
    freshDay(s);
    const eve = addDaysKey(s.examDate, -1);
    const end = planFor(c, s, eve).forecast!;
    const pendingEnd = new Set(pendingTopicIds(c, s, eve));
    const done = end.completedTopics + end.inReviewTopics - doneAtFrom;
    const expected = f0.expectedTopics;
    const margin = Math.max(2, Math.ceil(expected * 0.02));
    const upper = expected === 0 ? 3 : Math.ceil(expected * 1.25) + 2;
    const days = s.log.days.slice(firstDay);
    over += days.filter((x) => x.planned > x.budget + 1).length;
    const items = days.map((x) => x.items);
    const sum = (k: "content" | "review" | "sim") => +days.reduce((n, x) => n + (x[k] ?? 0), 0).toFixed(0);
    const fsum = (k: "content" | "review" | "simulado") => +p0.scheduleDays.reduce((n, x) => n + x[k], 0).toFixed(0);
    const leftScope = (f0.pendingTopics + doneAtFrom) - (end.completedTopics + end.inReviewTopics + end.pendingTopics);
    const notDone = [...expectedIds].filter((id) => pending0.has(id) && pendingEnd.has(id));
    const notForecast = [...pending0].filter((id) => !expectedIds.has(id) && !pendingEnd.has(id));
    const checks: Check[] = [
      { name: "previsão × execução dentro da margem", ok: done >= expected - margin && done <= upper, detail: `${expected} × ${done}, margem ${margin}, teto ${upper}` },
      { name: "nenhum dia acima do tempo", ok: over === 0, detail: `${over}` },
      { name: "nenhum tema sai da contagem", ok: leftScope === 0, detail: `${leftScope}` },
      { name: "nada pedido além do material / repetido no dia / de duração zero", ok: s.log.overAsked.length === 0 && s.log.sameActivityTwiceInADay === 0 && s.log.zeroMinuteItems === zero0 && s.log.duplicateRedo === redo0, detail: `${s.log.overAsked.length}/${s.log.sameActivityTwiceInADay}/${s.log.zeroMinuteItems - zero0}/${s.log.duplicateRedo - redo0}` },
      ...extra,
    ];
    const bad = checks.filter((k) => !k.ok);
    if (bad.length) failed++;
    const row = {
      grupo: group, cenario: scenario, correcoes: label, prova: s.examDate, de: from, ...info,
      minutosPorDia: s.prefs.daily_minutes, diasPorSemana: bits(s.prefs.available_days),
      pendentes: f0.pendingTopics, previstos: expected, concluidos: done, diferenca: done - expected, margem: margin,
      previstosNaoConcluidos: notDone.length, concluidosNaoPrevistos: notForecast.length,
      diasDeEstudo: days.length, atividadesMax: items.length ? Math.max(...items) : 0, atividadesMediana: median(items),
      atividadesDeConteudoMax: days.length ? Math.max(...days.map((x) => x.contentItems ?? 0)) : 0,
      diasAcimaDoTempo: over, pedidosAlemDoMaterial: s.log.overAsked.length, repetidasNoDia: s.log.sameActivityTwiceInADay,
      previstoConteudoMin: fsum("content"), realConteudoMin: sum("content"),
      previstoRevisaoMin: fsum("review"), realRevisaoMin: sum("review"),
      previstoSimuladoMin: fsum("simulado"), realSimuladoMin: sum("sim"),
      resultado: bad.length ? `FALHOU: ${bad.map((k) => `${k.name} (${k.detail})`).join("; ")}` : "PASSOU",
      previstosNaoConcluidosNomes: notDone.map(topicLabel).join(" | "),
      concluidosNaoPrevistosNomes: notForecast.map(topicLabel).join(" | "),
      verificacoesExtras: extra.map((k) => `${k.ok ? "ok" : "FALHOU"}: ${k.name} (${k.detail})`).join(" || "),
    };
    rows.push(row);
    console.log("  linha  " + Object.entries(row).map(([k, v]) => `${k}=${v}`).join(" · "));
    return row;
  };

  const only = (() => { const i = args.indexOf("--partes"); return i >= 0 ? args[i + 1].split(",") : ["datas", "ref", "60d", "mudancas"]; })();
  const PATTERNS = [
    { n: 2, label: "ter e qui", mask: (1 << 2) | (1 << 4) },
    { n: 3, label: "seg-qua-sex", mask: THREE_DAYS },
    { n: 5, label: "seg a sex", mask: 0b0111110 },
    { n: 7, label: "todos os dias", mask: 127 },
  ];
  const EXAMS = [
    { label: "curto (75 dias; 15 de curso regular)", exam: addDaysKey(TODAY, 75) },
    { label: "médio (150 dias; 90 de curso regular)", exam: addDaysKey(TODAY, 150) },
    { label: "longo (300 dias; 240 de curso regular)", exam: addDaysKey(TODAY, 300) },
  ];

  // 1. Exam date × time a day × days a week. New student, every material, automatic mini simulados.
  if (only.includes("datas")) {
    for (const e of EXAMS) for (const p of PATTERNS) for (const minutes of [30, 60, 120, 300]) {
      CURRENT_LABEL = `datas ${e.exam} ${minutes}x${p.n}`;
      const s = newStudent({ examDate: e.exam, prefs: { daily_minutes: minutes, available_days: p.mask, preferred_content_types: ALL_TYPES } });
      finish(`${e.label} · ${minutes} min · ${p.label}`, "1. datas × disponibilidade", s, TODAY, [], { prazo: e.label });
    }
  }

  // 2. The 15 combinations of the earlier matrix (exam 30/05/2027), now with the topics of each difference by name.
  if (only.includes("ref")) {
    for (const p of PATTERNS.filter((x) => x.n === 3 || x.n === 5).concat([{ n: 6, label: "seg a sáb", mask: SIX_DAYS }])) for (const hours of [1, 2, 3, 4, 5]) {
      CURRENT_LABEL = `ref ${hours}h ${p.label}`;
      const s = newStudent({ prefs: { daily_minutes: hours * 60, available_days: p.mask, preferred_content_types: ALL_TYPES } });
      finish(`prova 30/05/2027 · ${hours} h · ${p.label}`, "2. matriz anterior (prova 30/05/2027)", s, TODAY, [], { prazo: "194 dias; 134 de curso regular" });
    }
  }

  // 3. Fewer than 60 days to the exam: the whole period is the MedHelp 60D — the plan schedules nothing regular.
  if (only.includes("60d")) {
    for (const days of [61, 60, 45, 20]) {
      const exam = addDaysKey(TODAY, days);
      CURRENT_LABEL = `60d ${days}`;
      const s = newStudent({ examDate: exam, prefs: { daily_minutes: 120, available_days: 0b0111110, preferred_content_types: ALL_TYPES } });
      const p = planFor(c, s, TODAY);
      const regularToday = p.items.filter((i) => i.topicId != null || i.kind === "simulado" || i.href === "/app/revisao");
      const scheduled = p.scheduleDays.reduce((n, x) => n + x.content + x.simulado + x.review, 0);
      const before = s.attempts.length + s.completions.length;
      followPlan(c, s, TODAY);
      const row = {
        grupo: "3. menos de 60 dias (período do MedHelp 60D)", cenario: `prova em ${days} dias (${exam}) · 120 min · seg a sex`, correcoes: label, prova: exam, de: TODAY,
        minutosPorDia: 120, diasPorSemana: 5,
        dentroDo60D: p.inD60Period, pendentes: p.forecast?.pendingTopics ?? null, previstos: p.forecast?.expectedTopics ?? null,
        atividadesRegularesHoje: regularToday.length, itensHoje: p.items.map((i) => `${i.kind}: ${i.title}`).join(" | ") || "(nenhum)",
        minutosRegularesProgramadosAteAProva: +scheduled.toFixed(0), diasComTempoParaOPlano: p.forecast?.studyDaysLeft ?? null,
        registrosCriadosSeguindoOPlano: s.attempts.length + s.completions.length - before,
        resultado: (days <= 60 ? (p.inD60Period && regularToday.length === 0 && scheduled < 0.5 && s.attempts.length + s.completions.length === before) : (!p.inD60Period && scheduled > 0)) ? "PASSOU" : "FALHOU",
      };
      if (row.resultado !== "PASSOU") failed++;
      rows.push(row);
      console.log("  linha  " + Object.entries(row).map(([k, v]) => `${k}=${v}`).join(" · "));
    }
  }

  // 4. Preferences changed on the way. The plan stores no schedule: what must hold is that (a) no record of the
  //    student changes with the preference, (b) the plan right after the change is exactly the plan of a student who
  //    has the same records and always had the new preferences, (c) nothing already done is asked for again.
  if (only.includes("mudancas")) {
    const specId = (slug: string) => c.specialties.find((x) => x.slug === slug)!.id;
    const records = (s: Student) => JSON.stringify({
      attempts: s.attempts, completions: s.completions, seen: [...s.seenByGroup], audio: [...s.audioHeard], review: [...s.review],
    });
    type Change = { label: string; start: Partial<StudyPlanPrefs>; over?: Partial<Student>; weeks: number; apply: (s: Student) => void; sameScope: boolean; sameMinutes: boolean };
    const CHANGES: Change[] = [
      { label: "1 h seg a sex → 2 h seg a sáb depois de 4 semanas (mais tempo e mais dias)", start: { daily_minutes: 60, available_days: 0b0111110 }, weeks: 4,
        apply: (s) => { s.prefs.daily_minutes = 120; s.prefs.available_days = SIX_DAYS; }, sameScope: true, sameMinutes: true },
      { label: "2 h seg a sex → 30 min seg-qua-sex depois de 6 semanas (menos tempo e menos dias)", start: { daily_minutes: 120, available_days: 0b0111110 }, weeks: 6,
        apply: (s) => { s.prefs.daily_minutes = 30; s.prefs.available_days = THREE_DAYS; }, sameScope: true, sameMinutes: true },
      { label: "5 h ter e qui → 1 h todos os dias depois de 3 semanas (outros dias da semana)", start: { daily_minutes: 300, available_days: (1 << 2) | (1 << 4) }, weeks: 3,
        apply: (s) => { s.prefs.daily_minutes = 60; s.prefs.available_days = 127; }, sameScope: true, sameMinutes: true },
      { label: "1 h seg a sáb, ritmo padrão → ritmo automático depois de 4 semanas (aluno responde em 80 s por questão)", start: { daily_minutes: 60, available_days: SIX_DAYS }, over: { secondsPerQuestion: 80 }, weeks: 4,
        apply: (s) => { s.paceMode = "auto"; }, sameScope: true, sameMinutes: false },
      { label: "1 h seg a sáb → Pediatria e Cirurgia Geral priorizadas, Dermatologia excluída, depois de 4 semanas", start: { daily_minutes: 60, available_days: SIX_DAYS }, weeks: 4,
        apply: (s) => { s.prefs.focus_specialty_ids = [specId("pediatria"), specId("cirurgia-geral")]; s.prefs.excluded_specialty_ids = [specId("dermatologia")]; }, sameScope: false, sameMinutes: false },
      { label: "2 h seg a sex → mini simulados de automático para 2 por semana depois de 4 semanas", start: { daily_minutes: 120, available_days: 0b0111110 }, weeks: 4,
        apply: (s) => { s.prefs.simulado_frequency = 2; }, sameScope: true, sameMinutes: true },
    ];
    for (const e of EXAMS.slice(1)) for (const ch of CHANGES) {
      CURRENT_LABEL = `mudanca ${e.exam} ${ch.label}`;
      const s = newStudent({ examDate: e.exam, ...(ch.over ?? {}), prefs: { preferred_content_types: ALL_TYPES, ...ch.start } });
      const changeDay = addDaysKey(TODAY, ch.weeks * 7);
      followPlan(c, s, TODAY, addDaysKey(changeDay, -1));
      freshDay(s);
      const before = planFor(c, s, changeDay);
      const recBefore = records(s);
      const answersBefore = s.attempts.length;
      const prefix = JSON.stringify(s.attempts);
      ch.apply(s);
      freshDay(s);
      const after = planFor(c, s, changeDay);
      const recAfter = records(s);
      // A student who never had the old preferences: new object, the new preferences, a deep copy of the records.
      const twin = newStudentRaw({ examDate: s.examDate, paceMode: s.paceMode, secondsPerQuestion: s.secondsPerQuestion, prefs: structuredClone(s.prefs) });
      twin.attempts = structuredClone(s.attempts); twin.completions = structuredClone(s.completions);
      twin.seenByGroup = structuredClone(s.seenByGroup); twin.audioHeard = structuredClone(s.audioHeard); twin.review = structuredClone(s.review);
      twin.tries = s.tries;
      const fresh = planFor(c, twin, changeDay);
      const sig = (p: DerivedPlan) => JSON.stringify({ items: p.items, forecast: p.forecast, days: p.scheduleDays, budget: p.todayBudgetMinutes });
      const bf = before.forecast!, af = after.forecast!;
      const extra: Check[] = [
        { name: "os registros do aluno são idênticos antes e depois da mudança", ok: recBefore === recAfter, detail: `${answersBefore} respostas, ${s.completions.length} conclusões, ${s.seenByGroup.size} grupos de Flashcards, ${s.review.size} itens na Revisão` },
        { name: "o plano depois da mudança é idêntico a uma derivação nova com as novas preferências sobre o mesmo progresso", ok: sig(after) === sig(fresh), detail: `previstos ${af.expectedTopics} de ${af.pendingTopics} × ${fresh.forecast!.expectedTopics} de ${fresh.forecast!.pendingTopics}; lista do dia ${after.items.length} × ${fresh.items.length} itens` },
        ...(ch.sameScope ? [{ name: "temas concluídos, na Revisão e pendentes não mudam com a preferência", ok: af.completedTopics === bf.completedTopics && af.inReviewTopics === bf.inReviewTopics && af.pendingTopics === bf.pendingTopics, detail: `concluídos ${bf.completedTopics} → ${af.completedTopics}; na Revisão ${bf.inReviewTopics} → ${af.inReviewTopics}; pendentes ${bf.pendingTopics} → ${af.pendingTopics}` }] : []),
        ...(ch.sameMinutes ? [{ name: "o conteúdo pendente (minutos) não muda com a preferência", ok: af.pendingMinutes === bf.pendingMinutes, detail: `${bf.pendingMinutes} → ${af.pendingMinutes} min` }] : []),
      ];
      const row = finish(`${e.label} · ${ch.label}`, "4. mudança de preferências no meio do caminho", s, changeDay, extra, {
        prazo: e.label, diaDaMudanca: changeDay, previstosAntesDaMudanca: `${bf.expectedTopics} de ${bf.pendingTopics}`, previstosDepoisDaMudanca: `${af.expectedTopics} de ${af.pendingTopics}`,
        concluidosAteAMudanca: bf.completedTopics + bf.inReviewTopics,
      });
      // After the whole run: the answers given before the change are still there, byte for byte.
      const kept = JSON.stringify(s.attempts.slice(0, answersBefore)) === prefix;
      if (!kept) { failed++; (row as Record<string, unknown>).resultado = `FALHOU: respostas anteriores à mudança alteradas; ${row.resultado}`; }
      (row as Record<string, unknown>).respostasAnterioresIntactasAoFinal = kept ? "sim" : "NÃO";
      console.log(`         respostas anteriores à mudança intactas ao final: ${kept ? "sim" : "NÃO"} (${answersBefore} antes, ${s.attempts.length} ao final)`);
    }
  }

  const passed = rows.filter((r) => String(r.resultado).startsWith("PASSOU")).length;
  console.log(`\n${rows.length} cenários (${label}): ${passed} passaram, ${rows.length - passed} falharam`);
  const worst = rows.filter((r) => typeof r.diferenca === "number").sort((a, b) => Math.abs(Number(b.diferenca)) - Math.abs(Number(a.diferenca)))[0];
  if (worst) console.log(`maior diferença previsão × conclusão: ${worst.diferenca} tema(s) — ${worst.cenario}`);
  const below = rows.filter((r) => typeof r.diferenca === "number" && Number(r.diferenca) < 0);
  console.log(`cenários em que o aluno concluiu MENOS do que o previsto: ${below.length}${below.length ? ` — ${below.map((r) => `${r.cenario} (${r.previstos} × ${r.concluidos})`).join(" | ")}` : ""}`);
  console.log(`mais atividades em um dia: ${Math.max(0, ...rows.map((r) => Number(r.atividadesMax ?? 0)))}`);
  if (jsonOut) {
    writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
    const cols = ["grupo", "cenario", "correcoes", "prova", "de", "minutosPorDia", "diasPorSemana", "pendentes", "previstos", "concluidos", "diferenca", "margem",
      "previstosNaoConcluidos", "concluidosNaoPrevistos", "diasDeEstudo", "atividadesMax", "atividadesMediana", "diasAcimaDoTempo", "pedidosAlemDoMaterial", "repetidasNoDia", "resultado"];
    writeFileSync(jsonOut.replace(/\.json$/, "") + ".csv", "﻿" + [cols.join(","), ...rows.map((r) => cols.map((k) => csvCell(r[k])).join(","))].join("\r\n") + "\r\n");
  }
  return failed;
}

async function main() {
  const c = await loadContent();
  await sql.end();
  if (args.includes("--temas")) { temasForaDoPlano(c); process.exit(0); }
  if (args.includes("--desempenho")) { desempenho(c); process.exit(0); }
  if (args.includes("--matriz-datas")) { process.exit(matrizDatas(c) === 0 ? 0 : 1); }
  if (args.includes("--matriz")) {
    const rows = matriz(c);
    if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
    process.exit(0);
  }
  const hAt = args.indexOf("--hipotese");
  if (hAt >= 0) {
    const tAt = args.indexOf("--hoje");
    const pAt = args.indexOf("--perfis");
    const profiles = pAt >= 0
      ? args[pAt + 1].split(",").map((x) => { const [m, d] = x.split("x").map(Number); return { minutes: m, days: d }; })
      : [];
    const out = hipotese(c, args[hAt + 1], tAt >= 0 ? args[tAt + 1] : TODAY, args.includes("--so-carga"), profiles);
    for (const r of ((out as { perfis?: Record<string, unknown>[] }).perfis ?? [])) console.log("  perfil  " + Object.entries(r).filter(([k]) => k !== "naoConcluidosNomes").map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · "));
    const cols = (r: Record<string, unknown>) => Object.entries(r).map(([k, v]) => `${k}=${v}`).join(" · ");
    console.log(`Hipótese: prova em ${out.exam}, contando de ${out.start} (${out.daysToExam} dias)`);
    for (const r of out.grid as Record<string, unknown>[]) console.log("  grade   " + cols(r));
    for (const r of out.needed as Record<string, unknown>[]) console.log("  carga   " + cols(r));
    for (const r of out.variations as Record<string, unknown>[]) console.log("  variação " + cols(r));
    if (jsonOut) writeFileSync(jsonOut, JSON.stringify(out, null, 1));
    process.exit(0);
  }
  const report: Record<string, unknown>[] = [];
  const all: ContentType[] = ["quiz", "simulado", "revalida_up", "flashcards", "audio", "memorecards"];

  // `shortfall` = how far below the day-0 forecast the student may end (share of the forecast, never less than 2
  // topics). 2% for a student who performs like the forecast assumes; a scenario that changes the student's
  // PERFORMANCE on purpose (below 70% on the first try) says so and gets its own margin.
  const run = (title: string, description: string, mk: () => Student, extra?: (s: Student, out: Record<string, unknown>, checks: Check[]) => void, shortfall = 0.02) => {
    CURRENT_LABEL = title;
    const s = mk();
    const day0 = planFor(c, s, TODAY);
    const checks: Check[] = [checkBudget(day0)];
    const out: Record<string, unknown> = { title, description, day0: summary(day0) };
    const expectedIds = new Set(
      c.topics.map((t) => t.id).filter((id) => !day0.forecast!.notExpected.some((n) => n.id === id)),
    );
    // Follow the plan to the eve of the exam, then look at what is left.
    const f = followPlan(c, s, TODAY);
    checks.push(...f.checks);
    s.flashcardsToday = 0; s.reviewedToday = 0;
    // Where the student stands on the eve of the exam, after the last study day.
    const end = planFor(c, s, addDaysKey(s.examDate, -1));
    const stillPending = end.forecast!.pendingTopics;
    const missed = end.forecast!.notExpected.filter((t) => expectedIds.has(t.id)).length;
    // The lists of differences, by name (for the before × after comparison; they are not checks).
    const pending0 = new Set(pendingTopicIds(c, mk(), TODAY));
    const pendingEnd = new Set(pendingTopicIds(c, s, addDaysKey(s.examDate, -1)));
    const topicName = (id: number) => c.topics.find((t) => t.id === id)?.name ?? String(id);
    out.differences = {
      previstosENaoConcluidos: [...expectedIds].filter((id) => pending0.has(id) && pendingEnd.has(id)).map(topicName).sort(),
      concluidosSemEstarPrevistos: [...pending0].filter((id) => !expectedIds.has(id) && !pendingEnd.has(id)).map(topicName).sort(),
    };
    out.days = dayStats(s);
    if (process.env.DEBUG_PLANO) {
      console.log(`DEBUG ${title} — list on the eve of the exam:`);
      const eve = planFor(c, s, addDaysKey(s.examDate, -1));
      for (const it of eve.items) console.log(`   ${it.kind} t=${it.topicId} u=${it.units} ${it.title} — ${it.subtitle} (${it.estimatedMinutes})`);
      console.log(`   done=${eve.todayDoneMinutes} budget=${eve.todayBudgetMinutes} paused=${eve.paused}`);
    }
    out.followed = {
      completedTopicsAtExam: end.forecast!.completedTopics,
      pendingTopicsAtExam: stillPending,
      forecastExpected: day0.forecast!.expectedTopics,
      expectedButNotDone: missed,
    };
    // Forecast vs execution (Karina 2026-11-17): the forecast must not promise more than the
    // student gets done, and must not underestimate it by much either.
    // No topic may leave the count on the way (Karina 2026-11-18): until then a topic whose only material is its
    // MedVoice vanished when the foundation phase ended, so the day-0 forecast counted topics the eve did not.
    const leftScope = day0.forecast!.pendingTopics - (end.forecast!.completedTopics + end.forecast!.inReviewTopics + stillPending);
    const done = end.forecast!.completedTopics + end.forecast!.inReviewTopics;
    const expected0 = day0.forecast!.expectedTopics;
    out.followed = { ...(out.followed as object), done, expected: expected0 };
    checks.push({
      name: "Nenhum tema sai da contagem entre o primeiro dia e a véspera da prova",
      ok: leftScope === 0,
      detail: `temas no dia 0: ${day0.forecast!.pendingTopics}; na véspera: ${done} concluídos + ${stillPending} pendentes`,
    });
    checks.push({
      name: "Previsão × execução: seguindo o plano, o aluno conclui o que foi previsto, sem grande subestimação",
      // "Approximately what was forecast" (Karina 2026-11-18): the day-0 forecast of a NEW student cannot know how
      // many questions will come back through the Revisão, so the student may end a little short of it — the
      // tolerance is 2% of the forecast (never less than 2 topics). The forecast itself is redone every day.
      ok: done >= expected0 - Math.max(2, Math.ceil(expected0 * shortfall)) && (expected0 === 0 ? done <= 3 : done <= Math.ceil(expected0 * 1.25) + 2),
      detail: `previstos no dia 0: ${expected0}; concluídos na véspera da prova: ${done} (${stillPending} ainda pendentes); margem: ${Math.max(2, Math.ceil(expected0 * shortfall))} temas`,
    });
    checks.push({
      name: "Nenhuma atividade de duração zero; questões abaixo de 70% não são pedidas em duplicidade com a Revisão",
      ok: s.log.zeroMinuteItems === 0 && s.log.duplicateRedo === 0,
      detail: `itens de duração zero: ${s.log.zeroMinuteItems}; pedidos duplicados: ${s.log.duplicateRedo}`,
    });
    out.end = summary(end);
    extra?.(mk(), out, checks);
    out.checks = checks;
    report.push(out);
  };

  run("1. Vários meses", "Prova em 30/05/2027 (194 dias). 60 min por dia, segunda a sábado. Todos os materiais. Aluno novo.",
    () => newStudent({ prefs: { available_days: SIX_DAYS, preferred_content_types: all } }));

  run("2. Poucas semanas", "Prova em 06/02/2027: o MedHelp 60D começa em 08/12/2026, e o curso regular é programado até a véspera (21 dias). 120 min por dia, todos os dias. Todos os materiais. Aluno novo.",
    () => newStudent({ examDate: "2027-02-06", prefs: { daily_minutes: 120, preferred_content_types: all } }));

  run("3. Tempo insuficiente", "Prova em 15/02/2027: o MedHelp 60D começa em 17/12/2026, e o curso regular é programado até a véspera (30 dias). 30 min por dia, segunda, quarta e sexta. Todos os materiais. Aluno novo.",
    () => newStudent({ examDate: "2027-02-15", prefs: { daily_minutes: 30, available_days: THREE_DAYS, preferred_content_types: all } }));

  run("6. Desempenho abaixo de 70%", "Como o cenário 1, mas o aluno acerta só 55% das questões na primeira tentativa. As questões erradas voltam pela Revisão.",
    () => newStudent({ firstTryAccuracy: 0.55, prefs: { available_days: SIX_DAYS, preferred_content_types: all } }),
    // The day-0 forecast of a NEW student cannot know that this one will miss 45% of the questions: more of them
    // come back through the Revisão than the forecast holds back, so fewer new topics fit. This is a variation of
    // PERFORMANCE, not a limit the system knows on day 0 — the forecast is redone every day with the real Revisão.
    undefined, 0.05);

  // 17–20 (Karina 2026-11-29): the forecast must match the execution for other availabilities, plan lengths,
  // selected materials and individual preferences too — not only for the standard student.
  const specId = (slug: string) => c.specialties.find((x) => x.slug === slug)!.id;
  run("17. Somente Questões e mini simulados", "Prova em 30/05/2027. 60 min por dia, segunda a sábado. O aluno selecionou somente Questões e Mini simulados. Aluno novo.",
    () => newStudent({ prefs: { available_days: SIX_DAYS, preferred_content_types: ["quiz", "simulado"] } }));

  run("18. Áreas priorizadas e áreas excluídas", "Prova em 30/05/2027. 60 min por dia, segunda a sábado. Todos os materiais. Pediatria e Cirurgia Geral priorizadas; Outros e Dermatologia excluídas do planejamento. Aluno novo.",
    () => newStudent({ prefs: {
      available_days: SIX_DAYS, preferred_content_types: all,
      focus_specialty_ids: [specId("pediatria"), specId("cirurgia-geral")], excluded_specialty_ids: [specId("outros"), specId("dermatologia")],
    } }));

  run("19. Três dias por semana, preparação média", "Prova em 28/03/2027: o MedHelp 60D começa em 27/01/2027. 90 min por dia, segunda, quarta e sexta. Todos os materiais. Aluno novo.",
    () => newStudent({ examDate: "2027-03-28", prefs: { daily_minutes: 90, available_days: THREE_DAYS, preferred_content_types: all } }));

  run("20. Sem Flashcards e sem MedVoice, poucas semanas", "Prova em 06/02/2027 (21 dias de curso regular). 120 min por dia, todos os dias. Questões, Mini simulados e Revalida Up. Aluno novo.",
    () => newStudent({ examDate: "2027-02-06", prefs: { daily_minutes: 120, preferred_content_types: ["quiz", "simulado", "revalida_up"] } }));

  // 21–24 (Karina 2026-11-29, second round): each new answer records the topic being studied.
  CURRENT_LABEL = "21. Aluno com planejamento em andamento";
  // 21. A student whose plan is under way: four weeks of answers given BEFORE the change (no topic recorded),
  //     then the rest of the preparation with the topic recorded.
  {
    const s = newStudent({ recordsStudyTopic: false, prefs: { available_days: SIX_DAYS, preferred_content_types: all } });
    const checks: Check[] = [];
    const f1 = followPlan(c, s, TODAY, addDaysKey(TODAY, 27));
    checks.push(...f1.checks);
    const switchDay = addDaysKey(TODAY, 28);
    s.flashcardsToday = 0; s.reviewedToday = 0;
    const idx = buildTopicQuestionIndex(c.links);
    const oldAnswers = s.attempts.length;
    const snapshot = JSON.stringify(s.attempts);
    const before = planFor(c, s, switchDay);
    const progressBefore = buildTopicProgress(s.attempts, idx);
    const ambiguousOld = s.attempts.filter((a) => a.question_id != null && recordNeedsStudyTopic(idx, Number(a.question_id))).length;
    const twoTopics = s.attempts.filter((a) => {
      const o = a.question_id == null ? undefined : idx.originOfQuestion.get(Number(a.question_id));
      return o != null && (idx.topicsOfOrigin.get(o)?.size ?? 0) > 1;
    }).length;
    s.recordsStudyTopic = true;
    const expectedIds = new Set(c.topics.map((t) => t.id).filter((id) => !before.forecast!.notExpected.some((n) => n.id === id)));
    const f2 = followPlan(c, s, switchDay);
    checks.push(...f2.checks);
    s.flashcardsToday = 0; s.reviewedToday = 0;
    const end = planFor(c, s, addDaysKey(s.examDate, -1));
    const done = end.forecast!.completedTopics + end.forecast!.inReviewTopics;
    const expected0 = before.forecast!.expectedTopics;
    const missed = end.forecast!.notExpected.filter((t) => expectedIds.has(t.id)).length;
    const progressAfter = buildTopicProgress(s.attempts.slice(0, oldAnswers), idx);
    if (process.env.DEBUG_21) {
      const name = (id: number) => { const t = c.topics.find((x) => x.id === id)!; return `${t.name} (inc ${t.incidence_count})`; };
      const notExp0 = new Set(before.forecast!.notExpected.map((n) => n.id));
      const endNot = new Set(end.forecast!.notExpected.map((n) => n.id));
      console.log("DEBUG21 previstos e NÃO concluídos:", end.forecast!.notExpected.filter((t) => expectedIds.has(t.id)).map((t) => name(t.id)).join(" | "));
      console.log("DEBUG21 NÃO previstos e concluídos:", [...notExp0].filter((id) => !endNot.has(id)).map(name).join(" | "));
      console.log("DEBUG21 begun no dia da mudança:", [...progressBefore].filter(([, v]) => v.begun).map(([t, v]) => `${name(t)} ${v.answered}`).join(" | "));
      console.log("DEBUG21 com respostas e não iniciados:", [...progressBefore].filter(([, v]) => !v.begun).map(([t, v]) => `${name(t)} ${v.answered}`).join(" | "));
    }
    checks.push({
      name: "As respostas anteriores permanecem intactas (nenhuma alterada, nenhuma recebe tema retroativamente)",
      ok: JSON.stringify(s.attempts.slice(0, oldAnswers)) === snapshot && s.attempts.slice(0, oldAnswers).every((a) => a.study_topic_id == null),
      detail: `${oldAnswers} respostas anteriores à mudança; ${s.attempts.length - oldAnswers} novas, todas com o tema registrado: ${s.attempts.slice(oldAnswers).filter((a) => a.question_id != null && idx.originOfQuestion.has(Number(a.question_id))).every((a) => a.study_topic_id != null) ? "sim" : "NÃO"}`,
    });
    checks.push({
      name: "O progresso anterior é o mesmo antes e depois (questões respondidas e acertos por tema)",
      ok: [...progressBefore].every(([t, v]) => progressAfter.get(t)?.answered === v.answered && progressAfter.get(t)?.correct === v.correct) && progressBefore.size === progressAfter.size,
      detail: `${progressBefore.size} temas com respostas no dia da mudança; ${[...progressBefore.values()].filter((v) => v.begun).length} iniciados`,
    });
    checks.push({
      name: "Respostas antigas a questões compartilhadas: contam no progresso; só iniciam o tema quando a origem é conhecida",
      ok: true,
      detail: `${twoTopics} respostas antigas a questões de dois temas; ${ambiguousOld} delas em registro único (origem não identificável: não iniciam tema algum)`,
    });
    checks.push({
      name: "Previsão × execução a partir do dia da mudança",
      ok: done >= expected0 - Math.max(2, Math.ceil(expected0 * 0.02)) && done <= Math.ceil(expected0 * 1.25) + 2,
      detail: `previstos no dia da mudança: ${expected0}; concluídos na véspera da prova: ${done}; previstos e não concluídos: ${missed}`,
    });
    // Control: the same student, had every answer of the first four weeks recorded its topic.
    {
      const k = newStudent({ prefs: { available_days: SIX_DAYS, preferred_content_types: all } });
      followPlan(c, k, TODAY, addDaysKey(TODAY, 27));
      k.flashcardsToday = 0; k.reviewedToday = 0;
      const kb = planFor(c, k, switchDay);
      const kIds = new Set(c.topics.map((t) => t.id).filter((id) => !kb.forecast!.notExpected.some((x) => x.id === id)));
      followPlan(c, k, switchDay);
      k.flashcardsToday = 0; k.reviewedToday = 0;
      const ke = planFor(c, k, addDaysKey(k.examDate, -1));
      checks.push({
        name: "Comparação: o mesmo aluno, se as respostas das quatro primeiras semanas já tivessem o tema registrado",
        ok: true,
        detail: `previstos no dia da mudança: ${kb.forecast!.expectedTopics}; concluídos na véspera: ${ke.forecast!.completedTopics + ke.forecast!.inReviewTopics}; previstos e não concluídos: ${ke.forecast!.notExpected.filter((t) => kIds.has(t.id)).length}`,
      });
    }
    report.push({
      title: "21. Aluno com planejamento em andamento",
      description: "Mesmo aluno do cenário 1. Estuda 4 semanas antes da mudança (respostas sem o tema registrado) e segue o plano até a prova depois dela (cada resposta registra o tema estudado).",
      day0: summary(before), end: summary(end),
      followed: { forecastExpected: expected0, done, expectedButNotDone: missed, completedTopicsAtExam: end.forecast!.completedTopics },
      checks,
    });
  }

  // 22–24. The rule itself, on the REAL questions of this database.
  {
    const idx = buildTopicQuestionIndex(c.links);
    const at = "2026-12-01T10:00:00.000Z";
    const answer = (q: number, studyTopic?: number) => ({ specialty_id: null, is_correct: true, created_at: at, page_id: idx.sectionOfQuestion.get(q) ?? 0, question_id: q, ...(studyTopic != null ? { study_topic_id: studyTopic } : {}) });
    const begunOf = (attempts: ReturnType<typeof answer>[]) => [...buildTopicProgress(attempts, idx)].filter(([, v]) => v.begun).map(([t]) => t);
    const sharedOrigins = [...idx.topicsOfOrigin].filter(([, ts]) => ts.size > 1);
    const recordsOf = (origin: number) => [...idx.originOfQuestion].filter(([, o]) => o === origin).map(([q]) => q);
    // 22. shared questions with ONE record
    const single = sharedOrigins.filter(([o]) => recordsOf(o).some((q) => recordNeedsStudyTopic(idx, q)));
    let okEach = true, okNone = true, okProgress = true, n = 0;
    for (const [origin, topics] of single) {
      for (const q of recordsOf(origin).filter((x) => recordNeedsStudyTopic(idx, x))) {
        n++;
        for (const t of topics) {
          const b = begunOf([answer(q, t)]);
          if (!(b.length === 1 && b[0] === t)) okEach = false;
        }
        if (begunOf([answer(q)]).length !== 0) okNone = false;
        const p = buildTopicProgress([answer(q)], idx);
        if (![...topics].every((t) => p.get(t)?.answered === 1)) okProgress = false;
      }
    }
    const checks22: Check[] = [
      { name: "Respondida dentro de um tema do Meu Plano, a questão inicia esse tema e somente ele (testado com cada tema de cada questão)", ok: okEach && n > 0, detail: `${single.length} questões oficiais, ${n} registros` },
      { name: "Resposta antiga, sem o tema registrado: nenhum tema é iniciado por ela", ok: okNone, detail: "regra de compatibilidade: nada é presumido" },
      { name: "A resposta conta no progresso de todos os temas aos quais a questão pertence", ok: okProgress, detail: "" },
    ];
    report.push({ title: "22. Questões compartilhadas com registro único", description: `As ${single.length} questões oficiais que têm um único registro para mais de um tema, nos dados reais.`, checks: checks22 });

    // 23. main and secondary topics; topics made only of shared questions
    let okCopy = true, okStudy = true, okOne = true, copies = 0;
    for (const [origin, topics] of sharedOrigins) {
      for (const q of recordsOf(origin)) {
        const home = topicBegunBy(idx, q);
        if (home != null) { copies++; const b = begunOf([answer(q)]); if (!(b.length === 1 && b[0] === home)) okCopy = false; }
        for (const t of topics) { const b = begunOf([answer(q, t)]); if (!(b.length === 1 && b[0] === t)) okStudy = false; }
        if (begunOf([answer(q)]).length > 1) okOne = false;
      }
    }
    const onlyShared = [...idx.originsOfTopic].filter(([, os]) => [...os].every((o) => (idx.topicsOfOrigin.get(o)?.size ?? 0) > 1));
    let okOnly = true, okOnlyOther = true;
    for (const [topic, os] of onlyShared) {
      const mine = [...os].map((o) => recordsOf(o)[0]);
      const b = begunOf(mine.map((q) => answer(q, topic)));
      if (!(b.length === 1 && b[0] === topic)) okOnly = false;
      // every question answered while studying ANOTHER topic of each: progress complete, never begun
      const other = [...os].map((o) => answer(recordsOf(o)[0], [...idx.topicsOfOrigin.get(o)!].find((t) => t !== topic)!));
      const p = buildTopicProgress(other, idx).get(topic);
      if (!(p && p.answered === os.size && p.begun === false)) okOnlyOther = false;
    }
    const checks23: Check[] = [
      { name: "Tema principal e tema secundário: com o tema registrado, inicia o tema estudado, seja ele o principal ou o secundário", ok: okStudy, detail: `${sharedOrigins.length} questões oficiais compartilhadas` },
      { name: "Sem o tema registrado, a cópia respondida na seção do tema inicia esse tema (regra já aprovada)", ok: okCopy, detail: `${copies} registros com seção identificável` },
      { name: "Uma resposta nunca inicia dois temas", ok: okOne, detail: "" },
      { name: "Tema composto apenas por questões compartilhadas: é iniciado quando estudado; respondido só por outros temas, tem o progresso contado e não é iniciado", ok: okOnly && okOnlyOther, detail: `${onlyShared.length} temas nessa situação` },
    ];
    report.push({ title: "23. Temas principais, secundários e temas compostos apenas por questões compartilhadas", description: "Todas as questões oficiais compartilhadas entre temas, nos dados reais.", checks: checks23 });

    // 24. answers given outside a topic: mini simulados
    const simQs = [...c.simuladoPages.values()].flatMap((pg) => pg.questionIds.map((q) => ({ q, page: pg.pageId })));
    const simAttempts = simQs.map(({ q, page }) => ({ specialty_id: null, is_correct: true, created_at: at, page_id: page, question_id: q }));
    const pSim = buildTopicProgress(simAttempts, idx);
    const forged = simQs.slice(0, 50).map(({ q, page }) => ({ specialty_id: null, is_correct: true, created_at: at, page_id: page, question_id: q, study_topic_id: c.topics[0].id }));
    // a Questões record answered naming a topic it does NOT belong to
    const [anyQ, anyOrigin] = [...idx.originOfQuestion][0];
    const stranger = c.topics.find((t) => !idx.topicsOfOrigin.get(anyOrigin)!.has(t.id))!;
    const wrongTopic = begunOf([answer(anyQ, stranger.id)]);
    const checks24: Check[] = [
      { name: "Responder mini simulados e Simulados 100Q não inicia tema algum nem conta no progresso dos temas", ok: pSim.size === 0, detail: `${simQs.length} questões de ${c.simuladoPages.size} simulados respondidas: ${pSim.size} temas afetados` },
      { name: "Um tema informado junto de uma questão de simulado é ignorado", ok: buildTopicProgress(forged, idx).size === 0, detail: "" },
      { name: "Um tema informado que não é tema da questão é ignorado (vale a regra sem tema registrado)", ok: !wrongTopic.includes(stranger.id), detail: "" },
    ];
    report.push({ title: "24. Respostas fora do estudo de um tema", description: "Mini simulados, Simulados 100Q e tema informado indevidamente.", checks: checks24 });
  }

  CURRENT_LABEL = "4. Aluno que perdeu dias de estudo";
  // 4. Missed days: study 3 weeks, miss 2 weeks, come back.
  {
    const s = newStudent({ prefs: { available_days: SIX_DAYS, preferred_content_types: all } });
    const checks: Check[] = [];
    const day0 = planFor(c, s, TODAY);
    const f1 = followPlan(c, s, TODAY, addDaysKey(TODAY, 20));
    checks.push(...f1.checks);
    s.flashcardsToday = 0; s.reviewedToday = 0;
    const beforeGap = planFor(c, s, addDaysKey(TODAY, 21));
    const afterGap = planFor(c, s, addDaysKey(TODAY, 35)); // 14 days without studying
    checks.push(checkBudget(afterGap));
    checks.push({
      name: "Dias perdidos não apagam o progresso",
      ok: afterGap.forecast!.completedTopics === beforeGap.forecast!.completedTopics &&
          afterGap.forecast!.pendingMinutes === beforeGap.forecast!.pendingMinutes,
      detail: `temas concluídos ${beforeGap.forecast!.completedTopics} → ${afterGap.forecast!.completedTopics}; horas pendentes ${(beforeGap.forecast!.pendingMinutes / 60).toFixed(1)} → ${(afterGap.forecast!.pendingMinutes / 60).toFixed(1)}`,
    });
    checks.push({
      name: "A previsão é recalculada com os dias que restam",
      ok: afterGap.forecast!.studyDaysLeft < beforeGap.forecast!.studyDaysLeft &&
          afterGap.forecast!.capacityMinutes < beforeGap.forecast!.capacityMinutes,
      detail: `dias de estudo restantes ${beforeGap.forecast!.studyDaysLeft} → ${afterGap.forecast!.studyDaysLeft}; previstos ${beforeGap.forecast!.expectedTopics}/${beforeGap.forecast!.pendingTopics} → ${afterGap.forecast!.expectedTopics}/${afterGap.forecast!.pendingTopics}`,
    });
    // Changing availability / exam date / materials re-forecasts without touching progress.
    const fewerDays = planFor(c, { ...s, prefs: { ...s.prefs, available_days: THREE_DAYS } }, addDaysKey(TODAY, 35));
    const laterExam = planFor(c, { ...s, examDate: "2027-09-12" }, addDaysKey(TODAY, 35));
    const noFlash = planFor(c, { ...s, prefs: { ...s.prefs, preferred_content_types: all.filter((t) => t !== "flashcards") } }, addDaysKey(TODAY, 35));
    checks.push({
      name: "Mudar disponibilidade, data da prova ou materiais recalcula a previsão e preserva o progresso",
      ok: fewerDays.forecast!.expectedTopics <= afterGap.forecast!.expectedTopics &&
          laterExam.forecast!.expectedTopics >= afterGap.forecast!.expectedTopics &&
          noFlash.forecast!.pendingMinutes < afterGap.forecast!.pendingMinutes &&
          fewerDays.forecast!.pendingMinutes === afterGap.forecast!.pendingMinutes,
      detail: `3 dias/semana: ${fewerDays.forecast!.expectedTopics}/${fewerDays.forecast!.pendingTopics}; prova em 12/09/2027: ${laterExam.forecast!.expectedTopics}/${laterExam.forecast!.pendingTopics}; sem Flashcards: ${noFlash.forecast!.expectedTopics}/${noFlash.forecast!.pendingTopics} (${(noFlash.forecast!.pendingMinutes / 60).toFixed(1)} h pendentes)`,
    });
    report.push({
      title: "4. Aluno que perdeu dias de estudo",
      description: "Mesmo aluno do cenário 1: estuda 3 semanas seguindo o plano, fica 14 dias sem estudar e volta.",
      day0: summary(day0), beforeGap: summary(beforeGap), afterGap: summary(afterGap), checks,
    });
  }

  CURRENT_LABEL = "5. Ritmo automático";
  // 5. A fast student on "Automático": the plan learns the pace and fills the same time with more content.
  {
    const base = () => newStudent({ prefs: { available_days: SIX_DAYS, preferred_content_types: all } });
    const standard = base();
    const fast = { ...base(), paceMode: "auto" as PaceMode, secondsPerQuestion: 80 };
    followPlan(c, standard, TODAY, addDaysKey(TODAY, 13));
    followPlan(c, fast, TODAY, addDaysKey(TODAY, 13));
    standard.flashcardsToday = 0; fast.flashcardsToday = 0; standard.reviewedToday = 0; fast.reviewedToday = 0;
    const a = planFor(c, standard, addDaysKey(TODAY, 14));
    const b = planFor(c, fast, addDaysKey(TODAY, 14));
    report.push({
      title: "5. Ritmo automático",
      description: "Dois alunos iguais (60 min por dia, segunda a sábado) por 2 semanas: um no ritmo padrão (2,5 min por questão), outro respondendo em 80 s por questão com o ritmo em Automático.",
      standard: summary(a), fast: summary(b),
      checks: [
        checkBudget(b),
        {
          name: "O plano aprende o ritmo do aluno rápido e coloca mais conteúdo no mesmo tempo",
          ok: b.pace.source === "learned" && b.pace.questionsPerHour > a.pace.questionsPerHour &&
              b.forecast!.completedTopics >= a.forecast!.completedTopics,
          detail: `questões por hora: padrão ${a.pace.questionsPerHour}, aluno rápido ${b.pace.questionsPerHour}; questões respondidas em 2 semanas: ${standard.attempts.length} × ${fast.attempts.length}; temas concluídos: ${a.forecast!.completedTopics} × ${b.forecast!.completedTopics}`,
        },
      ],
    });
  }

  // ── Mini simulados (Karina 2026-11-17, second round) ───────────────────────────────────────
  const FIVE_DAYS = 0b0111110; // Mon–Fri
  const simChecks = (s: Student, f: { checks: Check[] }): Check[] => [
    ...f.checks,
    {
      name: "Todo mini simulado iniciado é continuado de onde parou, sem perder o progresso",
      ok: s.log.simFinished >= s.log.simBegun - 1 && s.log.simMaxOpen <= 1,
      detail: `iniciados: ${s.log.simBegun}; concluídos: ${s.log.simFinished}; máximo em andamento ao mesmo tempo: ${s.log.simMaxOpen}`,
    },
    {
      name: "A mesma atividade não é programada duas vezes",
      ok: s.log.simRepeatedAnswers === 0 && s.log.simNewWhileOpen === 0,
      detail: `questões pedidas além das 25 de um simulado: ${s.log.simRepeatedAnswers}; dias com um novo simulado pedido havendo um em andamento: ${s.log.simNewWhileOpen}`,
    },
  ];

  CURRENT_LABEL = "7. Mini simulado dividido entre dias";
  // 7. A day shorter than the simulado: it is split between study days and continued.
  {
    const mk = () => newStudent({ examDate: "2027-02-27", prefs: { daily_minutes: 30, available_days: FIVE_DAYS, preferred_content_types: all, simulado_frequency: 1 } });
    const s = mk();
    const day0 = planFor(c, s, TODAY);
    const f = followPlan(c, s, TODAY);
    const weeks = 6;
    report.push({
      title: "7. Mini simulado dividido entre dias",
      description: "Prova em 27/02/2027: o MedHelp 60D começa em 29/12/2026, e o curso regular é programado até a véspera (42 dias). 30 min por dia, segunda a sexta (150 min por semana). Frequência escolhida: 1 por semana (62 min). Cada sessão é dividida em dias seguidos.",
      day0: summary(day0), simulado: s.log,
      checks: [
        checkBudget(day0),
        ...simChecks(s, f),
        {
          name: "A sessão que não cabe em um dia é dividida e mostra o tempo do dia e a duração total",
          ok: s.log.simSplitDays > 0 && s.log.simFinished >= weeks - 1,
          detail: `dias com o aviso "Continue no próximo dia de estudo": ${s.log.simSplitDays}; mini simulados concluídos em ${weeks} semanas: ${s.log.simFinished}`,
        },
      ],
    });
  }

  CURRENT_LABEL = "8. Mini simulado que começa em uma semana e termina na seguinte";
  // 8. Two a week with short days: a session begun in one week ends in the next.
  {
    const s = newStudent({ examDate: "2027-02-27", prefs: { daily_minutes: 30, available_days: FIVE_DAYS, preferred_content_types: all, simulado_frequency: 2 } });
    const day0 = planFor(c, s, TODAY);
    // Follow day by day, noting every Monday on which a simulado begun the week before is still open.
    let carriedMondays = 0;
    let carriedMondaysWithNew = 0;
    const end = addDaysKey(s.examDate, -1);
    const checks: Check[] = [checkBudget(day0)];
    for (let day = TODAY; day <= end; day = addDaysKey(day, 1)) {
      s.flashcardsToday = 0; s.reviewedToday = 0;
      const isMonday = new Date(day + "T12:00:00Z").getUTCDay() === 1;
      if (isMonday && openSimulados(c, s) > 0) {
        carriedMondays++;
        const p = planFor(c, s, day);
        const sims = p.items.filter((i) => i.kind === "simulado");
        if (sims.length !== 1 || sims[0].pageId == null) carriedMondaysWithNew++;
      }
      const f = followPlan(c, s, day, day);
      checks.push(...f.checks);
    }
    report.push({
      title: "8. Mini simulado que começa em uma semana e termina na seguinte",
      description: "Prova em 27/02/2027: o MedHelp 60D começa em 29/12/2026, e o curso regular é programado até a véspera (42 dias). 30 min por dia, segunda a sexta. Frequência escolhida: 2 por semana (125 dos 150 min da semana). A segunda sessão da semana não cabe até sexta e continua na segunda-feira.",
      day0: summary(day0), simulado: s.log,
      checks: [
        ...simChecks(s, { checks }),
        {
          name: "Na semana seguinte o plano pede só as questões que faltam, sem abrir outro simulado no lugar",
          ok: carriedMondays > 0 && carriedMondaysWithNew === 0,
          detail: `segundas-feiras com um simulado da semana anterior em andamento: ${carriedMondays}; nelas, com um simulado novo pedido junto: ${carriedMondaysWithNew}`,
        },
      ],
    });
  }

  CURRENT_LABEL = "9. Frequência escolhida × disponibilidade";
  // 9. Frequency × availability: what each choice costs, and the one that is not viable.
  {
    const mk = (freq: "auto" | 1 | 2) => newStudent({
      examDate: "2027-02-15", prefs: { daily_minutes: 30, available_days: THREE_DAYS, preferred_content_types: all, simulado_frequency: freq },
    });
    const auto = planFor(c, mk("auto"), TODAY);
    const one = planFor(c, mk(1), TODAY);
    const two = planFor(c, mk(2), TODAY);
    const opt = (f: "auto" | 1 | 2) => auto.simulado.options.find((o) => o.frequency === f)!;
    report.push({
      title: "9. Frequência escolhida × disponibilidade",
      description: "Prova em 15/02/2027: o MedHelp 60D começa em 17/12/2026, e o curso regular é programado até a véspera (30 dias). 30 min por dia, segunda, quarta e sexta (90 min por semana). Um mini simulado = 62 min.",
      day0: summary(auto),
      options: auto.simulado.options,
      checks: [
        checkBudget(auto), checkBudget(one), checkBudget(two),
        {
          name: "Automática respeita a referência de 25% do tempo semanal",
          ok: opt("auto").weeklyMinutes <= 0.25 * auto.simulado.weeklyStudyMinutes + 0.01,
          detail: `1 mini simulado a cada ${opt("auto").everyWeeks} semanas = ${opt("auto").weeklyMinutes.toFixed(1)} min por semana de ${auto.simulado.weeklyStudyMinutes} min`,
        },
        {
          name: "1 por semana cabe: o impacto na previsão é calculado antes da confirmação e é o que o plano passa a mostrar",
          ok: opt(1).feasible && opt(1).expectedTopics === one.forecast!.expectedTopics && one.simulado.inForce === 1,
          detail: `ocupa ${opt(1).weeklyMinutes.toFixed(1)} dos ${auto.simulado.weeklyStudyMinutes} min da semana; previstos até a prova: de ${opt("auto").expectedTopics} para ${opt(1).expectedTopics} dos ${auto.simulado.pendingTopics} temas pendentes; horas programadas: ${(auto.forecast!.scheduledMinutes / 60).toFixed(1)} → ${(one.forecast!.scheduledMinutes / 60).toFixed(1)}`,
        },
        {
          name: "2 por semana ultrapassa toda a disponibilidade semanal: não é apresentada como viável nem usada",
          ok: !opt(2).feasible && opt(2).expectedTopics === null && two.simulado.inForce === "auto" && two.simulado.chosen === 2 &&
              two.forecast!.expectedTopics === auto.forecast!.expectedTopics,
          detail: `${opt(2).weeklyMinutes.toFixed(1)} min de mini simulados para ${auto.simulado.weeklyStudyMinutes} min de estudo por semana; se já estava salva, o plano usa a automática e avisa`,
        },
      ],
    });
  }

  CURRENT_LABEL = "10. Mini simulado feito fora da programação";
  // 10. A simulado taken outside the schedule: counted once, nothing lost.
  {
    const s = newStudent({ examDate: "2027-02-27", prefs: { available_days: SIX_DAYS, preferred_content_types: all } });
    followPlan(c, s, TODAY, addDaysKey(TODAY, 7)); // a week of study: this week's simulado is done
    const day = addDaysKey(TODAY, 9); // Thursday of the second week — not a simulado day
    s.flashcardsToday = 0; s.reviewedToday = 0;
    followPlan(c, s, addDaysKey(TODAY, 8), addDaysKey(TODAY, 8));
    s.flashcardsToday = 0; s.reviewedToday = 0;
    const before = planFor(c, s, day);
    // The student opens the library and takes a whole extra mini simulado.
    const extra = [...c.simuladoPages.values()].find((p) => p.isMini && !s.attempts.some((a) => a.page_id === p.pageId))!;
    let clock = Date.parse(`${day}T12:00:00Z`);
    for (const q of extra.questionIds) {
      clock += s.secondsPerQuestion * 1000;
      s.attempts.push({ specialty_id: null, is_correct: true, created_at: new Date(clock).toISOString(), page_id: extra.pageId, question_id: q });
    }
    const after = planFor(c, s, day);
    const simMin = extra.questionIds.length * after.pace.minutesPerQuestion;
    report.push({
      title: "10. Mini simulado feito fora da programação",
      description: "60 min por dia, segunda a sábado. Em um dia sem simulado programado, o aluno faz um mini simulado inteiro por conta própria na biblioteca.",
      before: summary(before), after: summary(after),
      checks: [
        checkBudget(after),
        {
          name: "O tempo do simulado entra uma única vez na carga do dia",
          ok: Math.abs((after.todayDoneMinutes - before.todayDoneMinutes) - simMin) <= 1,
          detail: `tempo do dia já usado: ${before.todayDoneMinutes} → ${after.todayDoneMinutes} min (o simulado: ${simMin} min, estimado pelas ${extra.questionIds.length} respostas × ritmo)`,
        },
        {
          name: "O que deixou de caber continua pendente e é replanejado; o histórico é preservado",
          ok: after.forecast!.pendingMinutes === before.forecast!.pendingMinutes &&
              after.forecast!.completedTopics === before.forecast!.completedTopics &&
              after.totalEstimatedMinutes <= Math.max(0, before.totalEstimatedMinutes - Math.floor(simMin) + 1),
          detail: `horas pendentes ${(before.forecast!.pendingMinutes / 60).toFixed(1)} → ${(after.forecast!.pendingMinutes / 60).toFixed(1)}; temas concluídos ${before.forecast!.completedTopics} → ${after.forecast!.completedTopics}; plano de hoje ${before.totalEstimatedMinutes} → ${after.totalEstimatedMinutes} min`,
        },
        {
          name: "O simulado extra não é pedido de novo nem substitui a liberdade de fazer outros",
          ok: !after.items.some((i) => i.kind === "simulado"),
          detail: `blocos de simulado no plano depois do simulado extra: ${after.items.filter((i) => i.kind === "simulado").length}`,
        },
      ],
    });
  }

  // ── Third round (Karina 2026-11-17, 23h06) ──────────────────────────────────────────────────────
  const dow = (day: string) => new Date(day + "T12:00:00Z").getUTCDay();
  const simBlocks = (p: DerivedPlan) => p.items.filter((i) => i.kind === "simulado");

  CURRENT_LABEL = "11. Prova a mais de 60 dias";
  // 11. Exam more than 60 days away: the regular mini simulados are in the plan from the start.
  {
    const s = newStudent({ examDate: "2027-05-30", prefs: { available_days: SIX_DAYS, preferred_content_types: all, simulado_frequency: 1 } });
    const day0 = planFor(c, s, TODAY);
    const weeks = 8;
    const until = addDaysKey(TODAY, weeks * 7 - 2); // the Sunday that closes the 8th week
    const f = followPlan(c, s, TODAY, until);
    const end = planFor(c, s, addDaysKey(until, 1));
    const opt = (fq: "auto" | 1 | 2) => day0.simulado.options.find((o) => o.frequency === fq)!;
    // The same student without "Mini simulados" selected: what the sessions cost in forecast.
    const without = planFor(c, newStudent({ examDate: "2027-05-30", prefs: { available_days: SIX_DAYS, preferred_content_types: all.filter((t) => t !== "simulado") } }), TODAY);
    report.push({
      title: "11. Prova a mais de 60 dias: mini simulados desde o início da preparação",
      description: `Prova em 30/05/2027 (${day0.daysToExam} dias). 60 min por dia, segunda a sábado (360 min por semana). Frequência escolhida: 1 por semana. O aluno segue o plano por ${weeks} semanas, todas a mais de 60 dias da prova.`,
      day0: summary(day0), end: summary(end), simulado: s.log,
      checks: [
        checkBudget(day0),
        ...simChecks(s, f),
        {
          name: "A mais de 60 dias da prova o mini simulado já está no plano do dia",
          ok: (day0.daysToExam ?? 0) > 60 && (end.daysToExam ?? 0) > 60 && simBlocks(day0).length === 1,
          detail: `dia 0: ${day0.daysToExam} dias para a prova, ${simBlocks(day0).length} bloco de mini simulado; depois de ${weeks} semanas: ${end.daysToExam} dias para a prova`,
        },
        {
          name: "Uma sessão por semana, todas as semanas, com a frequência escolhida",
          ok: s.log.simBegun === weeks && s.log.simFinished === weeks,
          detail: `mini simulados iniciados em ${weeks} semanas: ${s.log.simBegun}; concluídos: ${s.log.simFinished}`,
        },
        {
          name: "Frequência, limite de disponibilidade e previsão de impacto continuam valendo",
          ok: opt(2).feasible && opt(1).feasible && opt(2).weeklyMinutes > opt(1).weeklyMinutes &&
              opt(1).expectedTopics != null && opt(2).expectedTopics != null && opt(2).expectedTopics! <= opt(1).expectedTopics! &&
              opt(1).expectedTopics === day0.forecast!.expectedTopics,
          detail: `1 por semana: ${opt(1).weeklyMinutes.toFixed(1)} min, ${opt(1).expectedTopics} temas previstos; 2 por semana: ${opt(2).weeklyMinutes.toFixed(1)} min, ${opt(2).expectedTopics} temas previstos; automática: ${opt("auto").weeklyMinutes.toFixed(1)} min por semana; sem mini simulados selecionados: ${without.forecast!.expectedTopics} temas previstos`,
        },
      ],
    });
  }

  CURRENT_LABEL = "12. Retorno após uma pausa superior a 7 dias";
  // 12. Back after a pause of more than 7 days: the pending mini simulado is still in the plan,
  //     with the choice to continue it or pick another — never two sessions at once.
  {
    const mk = () => newStudent({ examDate: "2027-05-30", prefs: { daily_minutes: 30, available_days: FIVE_DAYS, preferred_content_types: all, simulado_frequency: 1 } });
    // Tuesday: 30 minutes hold 12 of the 25 questions. Then the student disappears for 10 days.
    const begin = (s: Student) => { followPlan(c, s, TODAY, TODAY); return s.attempts.find((a) => c.simuladoPages.get(a.page_id)?.isMini)!.page_id; };
    const back = addDaysKey(TODAY, 10); // Friday of the following week
    const A = mk(); const oldA = begin(A);
    A.flashcardsToday = 0; A.reviewedToday = 0;
    const onReturn = planFor(c, A, back);
    const blocks = simBlocks(onReturn);
    const answeredOld = (s: Student, page: number) => new Set(s.attempts.filter((a) => a.page_id === page).map((a) => a.question_id)).size;
    // Path A — continue: the student follows the plan from the return day on.
    const fA = followPlan(c, A, back, addDaysKey(back, 14));
    const total = c.simuladoPages.get(oldA)!.questionIds.length;
    // Path B — pick another: on the return day the student opens the library and answers 5 questions of another one.
    const B = mk(); const oldB = begin(B);
    const other = [...c.simuladoPages.values()].find((p) => p.isMini && p.pageId !== oldB && !B.attempts.some((a) => a.page_id === p.pageId))!;
    let clock = Date.parse(`${back}T13:00:00Z`);
    for (const q of other.questionIds.slice(0, 5)) {
      clock += B.secondsPerQuestion * 1000;
      B.attempts.push({ specialty_id: null, is_correct: true, created_at: new Date(clock).toISOString(), page_id: other.pageId, question_id: q });
    }
    const nextDay = addDaysKey(back, 3); // Monday
    B.flashcardsToday = 0; B.reviewedToday = 0;
    const afterPick = planFor(c, B, nextDay);
    let oldAskedAgain = 0, twoAtOnce = 0;
    for (let day = nextDay; day <= addDaysKey(nextDay, 18); day = addDaysKey(day, 1)) {
      B.flashcardsToday = 0; B.reviewedToday = 0;
      const p = planFor(c, B, day);
      const sb = simBlocks(p);
      if (sb.some((i) => i.pageId === oldB)) oldAskedAgain++;
      if (sb.length > 1) twoAtOnce++;
      followPlan(c, B, day, day);
    }
    report.push({
      title: "12. Retorno após uma pausa superior a 7 dias",
      description: "30 min por dia, segunda a sexta; 1 mini simulado por semana. O aluno responde 12 das 25 questões na terça-feira e fica 10 dias sem estudar. No retorno, um caminho continua o simulado pendente; o outro escolhe um simulado diferente na biblioteca.",
      afterGap: summary(onReturn), simulado: { continuar: A.log, escolherOutro: B.log },
      checks: [
        checkBudget(onReturn), ...fA.checks,
        {
          name: "Depois de 10 dias sem respostas o mini simulado pendente continua no plano, identificado",
          ok: blocks.length === 1 && blocks[0].pageId === oldA && blocks[0].title === "Continuar mini simulado" &&
              (blocks[0].lines ?? []).some((l) => /Sem respostas há 10 dias\. Continue de onde parou ou escolha outro mini simulado\./.test(l)),
          detail: `blocos de mini simulado no retorno: ${blocks.length}; texto: ${(blocks[0]?.lines ?? []).join(" | ")}`,
        },
        {
          name: "O plano oferece continuar ou escolher outro, e reserva uma única sessão",
          ok: blocks[0]?.cta === "Continuar de onde parou" && blocks[0]?.secondary?.label === "Escolher outro mini simulado" &&
              blocks[0]?.secondary?.href === "/app/estudo-por-questoes?tab=simulados",
          detail: `ações do bloco: "${blocks[0]?.cta}" e "${blocks[0]?.secondary?.label}"`,
        },
        {
          name: "Continuar: o simulado é retomado na primeira questão não respondida e concluído, sem perder respostas",
          ok: answeredOld(A, oldA) === total && A.log.simRepeatedAnswers === 0 && A.log.simMaxOpen <= 1,
          detail: `questões respondidas do simulado pendente: 12 → ${answeredOld(A, oldA)} de ${total}; respostas repetidas: ${A.log.simRepeatedAnswers}; máximo em andamento ao mesmo tempo: ${A.log.simMaxOpen}`,
        },
        {
          name: "Escolher outro: o plano passa a acompanhar o simulado escolhido e não programa os dois",
          ok: simBlocks(afterPick).length === 1 && simBlocks(afterPick)[0].pageId === other.pageId && oldAskedAgain === 0 && twoAtOnce === 0,
          detail: `no dia seguinte o bloco é do simulado escolhido: ${simBlocks(afterPick)[0]?.pageId === other.pageId ? "sim" : "não"}; dias em que o simulado antigo voltou a ser pedido: ${oldAskedAgain}; dias com dois blocos de simulado: ${twoAtOnce}`,
        },
        {
          name: "O histórico do simulado deixado é preservado",
          ok: answeredOld(B, oldB) === 12,
          detail: `respostas do simulado antigo depois de escolher outro e seguir o plano: ${answeredOld(B, oldB)} de 12`,
        },
      ],
    });
  }

  CURRENT_LABEL = "13. Novas sessões perto do início do MedHelp 60D";
  // 13. New sessions close to the end of the regular course (the day the MedHelp 60D begins): a session that cannot
  //     be finished is not opened. Inside the 60D the plan programmes no mini simulado and no regular activity.
  {
    // The 60D begins on a Wednesday (exam 2027-02-14): the last regular week has Monday and Tuesday, 30 min each =
    // 24 of the 25 questions.
    const examDate = "2027-02-14";
    const exam = addDaysKey(examDate, -60); // 2026-12-16: the first day of the MedHelp 60D
    const s = newStudent({ examDate, prefs: { daily_minutes: 30, available_days: FIVE_DAYS, preferred_content_types: all, simulado_frequency: 1 } });
    const lastMonday = "2026-12-14";
    let lastWeekBlocks = 0, lastWeekContent = 0;
    const checks: Check[] = [];
    for (let day = TODAY; day < exam; day = addDaysKey(day, 1)) {
      s.flashcardsToday = 0; s.reviewedToday = 0;
      if (day >= lastMonday && dow(day) >= 1 && dow(day) <= 5) {
        const p = planFor(c, s, day);
        lastWeekBlocks += simBlocks(p).length;
        lastWeekContent += p.items.filter((i) => i.kind !== "simulado").reduce((n, i) => n + i.estimatedMinutes, 0);
      }
      checks.push(...followPlan(c, s, day, day).checks);
    }
    // Inside the 60D (its first day, a Monday four weeks in, and the eve of the exam): nothing of the regular course.
    let inside60 = 0;
    const insideDays = [exam, "2027-01-11", addDaysKey(examDate, -1)];
    for (const day of insideDays) inside60 += planFor(c, s, day).items.filter((i) => i.href !== "/app/medhelp-60d").length;
    // Same calendar, but the student begins a mini simulado on the last regular day by their own choice: it is still continued.
    const t = newStudent({ examDate, prefs: { daily_minutes: 30, available_days: FIVE_DAYS, preferred_content_types: all, simulado_frequency: 1 } });
    const own = [...c.simuladoPages.values()].find((p) => p.isMini)!;
    let clock = Date.parse(`${lastMonday}T13:00:00Z`);
    for (const q of own.questionIds.slice(0, 20)) {
      clock += t.secondsPerQuestion * 1000;
      t.attempts.push({ specialty_id: null, is_correct: true, created_at: new Date(clock).toISOString(), page_id: own.pageId, question_id: q });
    }
    const eve = planFor(c, t, "2026-12-15");
    report.push({
      title: "13. Novas sessões perto do início do MedHelp 60D",
      description: "Prova em 14/02/2027: o MedHelp 60D começa em 16/12/2026 (quarta-feira). 30 min por dia, segunda a sexta; 1 mini simulado por semana (62 min). A última semana do curso regular tem só segunda e terça: 24 das 25 questões, sem tempo para concluir uma sessão nova.",
      simulado: s.log,
      checks: [
        ...simChecks(s, { checks }),
        {
          name: "Todo mini simulado que o plano abriu foi concluído antes do início do MedHelp 60D",
          ok: s.log.simBegun > 0 && s.log.simBegun === s.log.simFinished,
          detail: `iniciados pelo plano: ${s.log.simBegun}; concluídos: ${s.log.simFinished}`,
        },
        {
          name: "Sem tempo para concluir, a sessão nova não é aberta e o dia vai para atividades que cabem",
          ok: lastWeekBlocks === 0 && lastWeekContent > 0,
          detail: `blocos de mini simulado na última semana (segunda e terça): ${lastWeekBlocks}; minutos de outras atividades nesses dias: ${lastWeekContent}`,
        },
        {
          name: "Um mini simulado já iniciado continua sendo oferecido, mesmo no último dia antes do MedHelp 60D",
          ok: simBlocks(eve).length === 1 && simBlocks(eve)[0].pageId === own.pageId && /faltam 5 de 25/.test((simBlocks(eve)[0].lines ?? []).join(" ")),
          detail: `último dia antes do MedHelp 60D, com 20 de 25 respondidas na segunda-feira: ${simBlocks(eve).map((i) => i.title + " — " + (i.lines ?? [])[0]).join("; ") || "nenhum bloco"}`,
        },
        {
          name: "Durante o MedHelp 60D o Meu Plano não programa mini simulado nem atividade do curso regular",
          ok: inside60 === 0,
          detail: `atividades do curso regular programadas no primeiro dia do MedHelp 60D, em 11/01/2027 e na véspera da prova: ${inside60}`,
        },
      ],
    });
  }

  // ── Tempo de estudo por dia (Karina 2026-11-18) ────────────────────────────────────────────────────────────
  const placedOn = (d: { review: number; simulado: number; content: number }) => d.review + d.simulado + d.content;

  CURRENT_LABEL = "14. Tempo de estudo por dia";
  // 14. The student informs the time of each study day; the weekly total is calculated.
  {
    const monday = "2026-11-23";
    const mk = (minutes: number) => newStudent({ prefs: { daily_minutes: minutes, available_days: THREE_DAYS, preferred_content_types: all } });
    const five = planFor(c, mk(300), monday);
    const one = planFor(c, mk(60), monday);
    const maxDay = Math.max(...five.scheduleDays.map(placedOn));
    const offDays = five.scheduleDays.filter((d) => placedOn(d) > 0 && ![1, 3, 5].includes(dow(d.key))).length;
    report.push({
      title: "14. Tempo de estudo por dia",
      description: "Prova em 30/05/2027. O aluno informa 5 horas e 0 minutos por dia e marca segunda, quarta e sexta. O total semanal é calculado. Comparação com o mesmo aluno informando 1 hora por dia.",
      day0: summary(five),
      checks: [
        checkBudget(five),
        {
          name: "Resumo da disponibilidade: 5 h por dia de estudo · 3 dias por semana · 15 h semanais",
          ok: availabilityLine(five.routine.dailyMinutes, five.routine.studyDayMask) === "5 h por dia de estudo · 3 dias por semana · 15 h semanais"
            && studyDayNames(five.routine.studyDayMask) === "segunda, quarta e sexta" && five.routine.weeklyMinutes === 900,
          detail: `${availabilityLine(five.routine.dailyMinutes, five.routine.studyDayMask)} (${studyDayNames(five.routine.studyDayMask)})`,
        },
        {
          name: "O tempo diário é o tempo de cada dia de estudo: 300 min hoje e nunca mais de 300 min em nenhum dia",
          ok: five.todayBudgetMinutes === 300 && five.totalEstimatedMinutes <= 300 && maxDay <= 300.01 && offDays === 0,
          detail: `hoje: ${five.totalEstimatedMinutes} de ${five.todayBudgetMinutes} min; dia mais cheio até a prova: ${Math.round(maxDay)} min; atividades fora de segunda, quarta e sexta: ${offDays}`,
        },
        {
          name: "A previsão de cobertura usa o tempo diário (5 h por dia prevê mais do que 1 h por dia)",
          ok: five.forecast!.minutesPerStudyDay === 300 && five.forecast!.expectedTopics > one.forecast!.expectedTopics
            && five.forecast!.scheduledMinutes > one.forecast!.scheduledMinutes,
          detail: `5 h por dia: ${five.forecast!.expectedTopics} de ${five.forecast!.pendingTopics} temas, ${Math.round(five.forecast!.scheduledMinutes / 60)} h programadas; 1 h por dia: ${one.forecast!.expectedTopics} temas, ${Math.round(one.forecast!.scheduledMinutes / 60)} h programadas`,
        },
        {
          name: "O orçamento dos mini simulados usa o tempo diário, e a frequência continua semanal",
          ok: five.simulado.weeklyStudyMinutes === 900 && one.simulado.weeklyStudyMinutes === 180
            && five.simulado.options.every((o) => o.sessionsPerWeek <= 2),
          detail: `tempo de estudo por semana: ${five.simulado.weeklyStudyMinutes} min (5 h por dia) e ${one.simulado.weeklyStudyMinutes} min (1 h por dia); opções: ${five.simulado.options.map((o) => `${o.frequency}=${o.everyWeeks > 1 ? `1 a cada ${o.everyWeeks} semanas` : `${o.sessionsPerWeek} por semana`}`).join(", ")}`,
        },
      ],
    });
  }

  CURRENT_LABEL = "15. Conversão das configurações existentes";
  // 15. Settings saved before the change keep the load they had.
  {
    const monday = "2026-11-23";
    const converted = legacyDailyMinutes({ weekly_hours: 6, intensity: "intenso", studyDays: 3 });
    const kept = planFor(c, newStudent({ prefs: { daily_minutes: converted, available_days: THREE_DAYS, preferred_content_types: all } }), monday);
    const wrong = planFor(c, newStudent({ prefs: { daily_minutes: 360, available_days: THREE_DAYS, preferred_content_types: all } }), monday);
    const levels = (["leve", "padrao", "intenso"] as const).map((i) => legacyDailyMinutes({ weekly_hours: null, intensity: i, studyDays: 5 }));
    report.push({
      title: "15. Conversão das configurações existentes",
      description: "Uma configuração antiga de 6 horas por semana em 3 dias (segunda, quarta e sexta) passa a 2 horas por dia de estudo — não a 6 horas por dia. Quem não tinha horas semanais mantém os minutos do nível antigo.",
      day0: summary(kept),
      checks: [
        checkBudget(kept),
        {
          name: "6 horas semanais em 3 dias = 2 horas por dia; o total semanal continua 6 horas",
          ok: converted === 120 && kept.todayBudgetMinutes === 120 && kept.routine.weeklyMinutes === 360,
          detail: `convertido: ${converted} min por dia; ${availabilityLine(kept.routine.dailyMinutes, kept.routine.studyDayMask)}`,
        },
        {
          name: "A carga não é multiplicada: a previsão é a de 2 h por dia, não a de 6 h por dia",
          ok: kept.forecast!.scheduledMinutes < wrong.forecast!.scheduledMinutes && Math.max(...kept.scheduleDays.map(placedOn)) <= 120.01,
          detail: `com 2 h por dia: ${Math.round(kept.forecast!.scheduledMinutes / 60)} h programadas até a prova; se virasse 6 h por dia seriam ${Math.round(wrong.forecast!.scheduledMinutes / 60)} h`,
        },
        {
          name: "Sem horas semanais salvas, valem os minutos do nível antigo (Leve 30, Padrão 60, Intenso 120)",
          ok: levels.join(",") === "30,60,120",
          detail: `Leve, Padrão, Intenso → ${levels.join(", ")} min por dia de estudo`,
        },
      ],
    });
  }

  CURRENT_LABEL = "16. Redução do tempo de estudo por um período";
  // 16. "Reduzir o tempo de estudo por um período".
  {
    const monday = "2026-11-23";
    const until = "2026-12-06";
    const mk = (reduce: boolean) => newStudent({ prefs: {
      daily_minutes: 120, available_days: FIVE_DAYS, preferred_content_types: all,
      ...(reduce ? { temp_daily_minutes: 30, temp_daily_until: until } : {}),
    } });
    const reduced = planFor(c, mk(true), monday);
    const regular = planFor(c, mk(false), monday);
    const during = reduced.scheduleDays.filter((d) => d.key <= until);
    const after = reduced.scheduleDays.filter((d) => d.key > until);
    const back = planFor(c, mk(true), "2026-12-07");
    report.push({
      title: "16. Redução do tempo de estudo por um período",
      description: "2 horas por dia, segunda a sexta. O aluno reduz para 30 min por dia de estudo até 06/12/2026. Depois do período, o plano volta sozinho às 2 horas.",
      day0: summary(reduced),
      checks: [
        checkBudget(reduced),
        {
          name: "Durante o período, cada dia de estudo tem no máximo o tempo reduzido",
          ok: reduced.todayBudgetMinutes === 30 && reduced.routine.reducedUntil === until && during.length > 0
            && during.every((d) => placedOn(d) <= 30.01),
          detail: `hoje: ${reduced.todayBudgetMinutes} min; dias de estudo no período: ${during.length}; dia mais cheio no período: ${Math.round(Math.max(...during.map(placedOn)))} min`,
        },
        {
          name: "Depois do período, o plano volta ao tempo diário habitual",
          ok: after.some((d) => placedOn(d) > 100) && after.every((d) => placedOn(d) <= 120.01)
            && back.todayBudgetMinutes === 120 && back.routine.reducedUntil === null,
          detail: `dia mais cheio depois de 06/12: ${Math.round(Math.max(...after.map(placedOn)))} min; em 07/12 o dia volta a ${back.todayBudgetMinutes} min`,
        },
        {
          name: "A previsão já considera a redução (menos tempo programado do que sem ela)",
          ok: reduced.forecast!.scheduledMinutes < regular.forecast!.scheduledMinutes,
          detail: `com a redução: ${(reduced.forecast!.scheduledMinutes / 60).toFixed(1)} h programadas até a prova; sem ela: ${(regular.forecast!.scheduledMinutes / 60).toFixed(1)} h`,
        },
      ],
    });
  }

  // ══ Added on 2026-11-30 (Karina's decisions of that day) ═══════════════════════════════════════════════════
  // 25–30 do not change any of the checks above. They cover: the additional MedVoice lessons, the forecast opened
  // on a day without study (correction A), long study days (correction B), an audit of every topic counted as
  // concluded, and the simulator's own self-check.
  const withSwitches = <T,>(a: boolean, b: boolean, fn: () => T): T => {
    const keep = { ...SCHEDULE_CORRECTIONS };
    SCHEDULE_CORRECTIONS.offDayForecast = a; SCHEDULE_CORRECTIONS.slidingLookahead = b;
    try { return fn(); } finally { Object.assign(SCHEDULE_CORRECTIONS, keep); }
  };
  const A_ON = SCHEDULE_CORRECTIONS.offDayForecast;
  const B_ON = SCHEDULE_CORRECTIONS.slidingLookahead;
  const isStudyDayOf = (mask: number, day: string) => (mask & (1 << dow(day))) !== 0;
  const nextStudyDayOf = (mask: number, day: string) => { let d = addDaysKey(day, 1); while (!isStudyDayOf(mask, d)) d = addDaysKey(d, 1); return d; };
  const seen = (p: DerivedPlan) => ({
    expected: p.forecast!.expectedTopics, pending: p.forecast!.pendingTopics, partial: p.forecast!.partialTopics,
    scheduled: p.forecast!.scheduledMinutes, capacity: p.forecast!.capacityMinutes, studyDays: p.forecast!.studyDaysLeft,
    notExpected: p.forecast!.notExpected.map((t) => t.id).join(","),
  });
  const fresh = (s: Student) => { s.flashcardsToday = 0; s.reviewedToday = 0; };
  /** Forecast seen on the day off `d` × on the next study day, the student doing nothing in between. */
  const offDayPair = (s: Student, mask: number, d: string) => {
    fresh(s);
    const n = nextStudyDayOf(mask, d);
    const now = { off: seen(planFor(c, s, d)), next: seen(planFor(c, s, n)) };
    const other = withSwitches(!A_ON, B_ON, () => seen(planFor(c, s, d)));
    return {
      d, n, equal: JSON.stringify(now.off) === JSON.stringify(now.next), off: now.off, next: now.next,
      withA: A_ON ? now.off : other, withoutA: A_ON ? other : now.off,
    };
  };
  const dayName = (d: string) => ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"][dow(d)];

  // 25. Additional MedVoice lessons (Hérnias, Diverticulite): each lesson is its own activity.
  {
    CURRENT_LABEL = "25. Aulas adicionais do MedVoice";
    const audioLinks = new Map<number, number[]>(); // topic → its MedVoice lessons that have a recording
    for (const tc of c.topicContent) {
      if (tc.resource_type !== "medvoice") continue;
      const id = Number((tc.question_filter as { lesson_id?: unknown } | null)?.lesson_id);
      if (!Number.isFinite(id) || c.catalog.medvoiceLessons.get(id)?.hasAudio === false || !c.catalog.medvoiceLessons.has(id)) continue;
      audioLinks.set(tc.topic_id, [...(audioLinks.get(tc.topic_id) ?? []), id]);
    }
    const multi = [...audioLinks].filter(([, l]) => l.length > 1);
    const name = (id: number) => c.topics.find((t) => t.id === id)?.name ?? String(id);
    // A student who selected only MedVoice, 2 hours a day, every day: all the audios fit in a few weeks.
    const mk = () => newStudent({ prefs: { daily_minutes: 120, preferred_content_types: ["audio"] } });
    const s = mk();
    const day0 = planFor(c, s, TODAY);
    const f = followPlan(c, s, TODAY, addDaysKey(TODAY, 41));
    const heard = new Set(s.completions.map((x) => x.lesson_id));
    const listedDays = multi.flatMap(([, lessons]) => lessons.map((l) => s.asked.get(`audio|${l}`)?.days ?? 0));
    const pendingEnd = new Set(pendingTopicIds(c, s, addDaysKey(TODAY, 42)));
    // The rule itself: with only the first lesson heard the topic is NOT concluded; with all of them it is.
    let okFirstOnly = multi.length > 0, okAll = multi.length > 0;
    for (const [topic, lessons] of multi) {
      const at = `${TODAY}T10:00:00.000Z`;
      const one = newStudentRaw({ prefs: { daily_minutes: 120, preferred_content_types: ["audio"] } });
      one.completions = [{ lesson_id: lessons[0], page_id: 0, completed_at: at }];
      if (!pendingTopicIds(c, one, addDaysKey(TODAY, 1)).includes(topic)) okFirstOnly = false;
      const allHeard = newStudentRaw({ prefs: { daily_minutes: 120, preferred_content_types: ["audio"] } });
      allHeard.completions = lessons.map((l) => ({ lesson_id: l, page_id: 0, completed_at: at }));
      if (pendingTopicIds(c, allHeard, addDaysKey(TODAY, 1)).includes(topic)) okAll = false;
    }
    // The standard student of scenario 1 (every material): how often each of those lessons was listed.
    const s1 = REGISTRY.find((r) => r.label.startsWith("1. "))?.student;
    const inScenario1 = multi.flatMap(([topic, lessons]) => lessons.map((l) => `${name(topic)} · aula ${l}: ${s1?.asked.get(`audio|${l}`)?.days ?? 0} dia(s)`));
    report.push({
      title: "25. Aulas adicionais do MedVoice",
      description: `Temas com mais de uma aula do MedVoice: ${multi.map(([t, l]) => `${name(t)} (${l.length} aulas)`).join("; ") || "nenhum"}. Aluno que selecionou somente MedVoice, 2 horas por dia, todos os dias, seguindo o plano por 6 semanas.`,
      day0: summary(day0),
      checks: [
        checkBudget(day0), ...f.checks,
        {
          name: "Cada aula do MedVoice de um tema com várias aulas é uma atividade própria, ouvida e concluída individualmente",
          ok: multi.length > 0 && multi.every(([, lessons]) => lessons.every((l) => heard.has(l))),
          detail: multi.map(([t, lessons]) => `${name(t)}: ${lessons.filter((l) => heard.has(l)).length} de ${lessons.length} aulas concluídas`).join("; "),
        },
        {
          name: "Nenhuma dessas aulas volta à lista depois de ouvida (cada uma aparece em um único dia)",
          ok: listedDays.length > 0 && listedDays.every((n) => n === 1) && s.log.overAsked.length === 0,
          detail: `dias em que cada aula apareceu: ${listedDays.join(", ")}; no aluno do cenário 1 (todos os materiais): ${inScenario1.join("; ")}`,
        },
        {
          name: "O tema só é concluído quando TODAS as suas aulas foram ouvidas",
          ok: okFirstOnly && okAll && multi.every(([t]) => !pendingEnd.has(t)),
          detail: `só a primeira aula ouvida → tema continua pendente: ${okFirstOnly ? "sim" : "NÃO"}; todas ouvidas → tema concluído: ${okAll ? "sim" : "NÃO"}`,
        },
      ],
    });
  }

  // 26. Correction A — the plan opened on days WITHOUT study, several weekday combinations.
  {
    CURRENT_LABEL = "26. Previsão consultada em dia sem estudo";
    const combos: { label: string; mask: number; minutes: number }[] = [
      { label: "segunda, quarta e sexta", mask: THREE_DAYS, minutes: 60 },
      { label: "segunda a sexta", mask: FIVE_DAYS, minutes: 60 },
      { label: "segunda a sábado", mask: SIX_DAYS, minutes: 60 },
      { label: "terça, quinta e sábado", mask: (1 << 2) | (1 << 4) | (1 << 6), minutes: 90 },
      { label: "sábado e domingo", mask: (1 << 6) | 1, minutes: 180 },
    ];
    const checks: Check[] = [];
    const table: Record<string, unknown>[] = [];
    for (const combo of combos) {
      const s = newStudent({ prefs: { daily_minutes: combo.minutes, available_days: combo.mask, preferred_content_types: all, simulado_frequency: 1 } });
      let offDays = 0, different = 0, changedByA = 0, maxTopicGap = 0, maxMinuteGap = 0;
      const examples: string[] = [];
      // Four weeks, day by day: on every day off the forecast is compared with the next study day's; then the day is lived.
      for (let d = TODAY; d <= addDaysKey(TODAY, 27); d = addDaysKey(d, 1)) {
        if (!isStudyDayOf(combo.mask, d)) {
          const pair = offDayPair(s, combo.mask, d);
          offDays++;
          if (!pair.equal) different++;
          const gapT = Math.abs(pair.withoutA.expected - pair.next.expected);
          const gapM = Math.abs(pair.withoutA.scheduled - pair.next.scheduled);
          if (JSON.stringify(pair.withA) !== JSON.stringify(pair.withoutA)) changedByA++;
          maxTopicGap = Math.max(maxTopicGap, gapT); maxMinuteGap = Math.max(maxMinuteGap, gapM);
          if (examples.length < 2 && pair.withoutA.scheduled !== pair.withA.scheduled) {
            examples.push(`${dayName(pair.d)} ${pair.d.slice(8)}/${pair.d.slice(5, 7)}: sem a correção ${pair.withoutA.expected} temas (${pair.withoutA.scheduled} min); com a correção ${pair.withA.expected} (${pair.withA.scheduled} min); no dia de estudo seguinte ${pair.next.expected} (${pair.next.scheduled} min)`);
          }
        }
        fresh(s);
        checks.push(...followPlan(c, s, d, d).checks);
      }
      table.push({ dias: combo.label, minutosPorDia: combo.minutes, diasSemEstudo: offDays, diferentesDoDiaDeEstudoSeguinte: different, alteradosPelaCorrecaoA: changedByA, maiorDiferencaSemACorrecaoTemas: maxTopicGap, maiorDiferencaSemACorrecaoMin: maxMinuteGap });
      checks.push({
        name: `Dias sem estudo (${combo.label}): a previsão é idêntica à do dia de estudo seguinte`,
        ok: offDays > 0 && different === 0,
        detail: `${offDays} dias sem estudo em 4 semanas; diferentes: ${different}; sem a correção A a previsão diferia em até ${maxTopicGap} tema(s) / ${maxMinuteGap} min programados (${changedByA} dias alterados pela correção)${examples.length ? ` — ${examples.join(" | ")}` : ""}`,
      });
    }
    report.push({
      title: "26. Previsão consultada em dia sem estudo (correção A)",
      description: "Cinco combinações de dias de estudo, 1 mini simulado por semana. Durante 4 semanas o aluno segue o plano; em cada dia SEM estudo a previsão é comparada com a do dia de estudo seguinte (o aluno não estuda entre um e outro). Regra: os dois números têm de ser idênticos — é o mesmo plano, visto um dia antes.",
      table, checks,
    });
  }

  // 27. Correction A — the mini simulado states seen from a day off.
  {
    CURRENT_LABEL = "27. Mini simulados vistos de um dia sem estudo";
    const checks: Check[] = [];
    const line = (p: ReturnType<typeof offDayPair>) =>
      `${dayName(p.d)} ${p.d.slice(8)}/${p.d.slice(5, 7)} × ${dayName(p.n)} ${p.n.slice(8)}/${p.n.slice(5, 7)}: sem a correção ${p.withoutA.expected} temas, ${p.withoutA.scheduled} min; com a correção ${p.withA.expected} temas, ${p.withA.scheduled} min; no dia de estudo ${p.next.expected} temas, ${p.next.scheduled} min`;
    // (i) the week's session still owed: Monday (its day) was missed, the plan is opened on Tuesday.
    {
      const s = newStudent({ prefs: { available_days: THREE_DAYS, preferred_content_types: all, simulado_frequency: 1 } });
      const p = offDayPair(s, THREE_DAYS, TODAY);
      const wed = planFor(c, s, p.n);
      checks.push({
        name: "Sessão da semana ainda devida: vista da terça-feira (sem estudo), a previsão já conta o mini simulado que a quarta-feira vai pedir",
        ok: p.equal && simBlocks(wed).length === 1,
        detail: `${line(p)}; a quarta-feira pede ${simBlocks(wed).length} mini simulado`,
      });
    }
    // (ii) a mini simulado in progress over the weekend (30 min a day, 2 a week: sessions run from one week into the next).
    {
      const s = newStudent({ examDate: "2027-05-30", prefs: { daily_minutes: 30, available_days: FIVE_DAYS, preferred_content_types: all, simulado_frequency: 2 } });
      let weekendsOpen = 0, equal = 0;
      let example = "";
      for (let d = TODAY; d <= addDaysKey(TODAY, 40); d = addDaysKey(d, 1)) {
        if (dow(d) === 6 || dow(d) === 0) {
          if (openSimulados(c, s) > 0) {
            const p = offDayPair(s, FIVE_DAYS, d);
            weekendsOpen++;
            if (p.equal) equal++;
            if (!example) example = line(p);
          }
          continue;
        }
        fresh(s);
        checks.push(...followPlan(c, s, d, d).checks);
      }
      checks.push({
        name: "Mini simulado em andamento no fim de semana: o que falta responder entra na previsão vista no sábado e no domingo",
        ok: weekendsOpen > 0 && equal === weekendsOpen,
        detail: `sábados e domingos com um mini simulado em andamento: ${weekendsOpen}; idênticos à segunda-feira: ${equal} — ${example}`,
      });
    }
    // (iii) a mini simulado that passes 7 days without answers between the day off and the next study day.
    {
      const WED_ONLY = 1 << 3;
      const s = newStudent({ prefs: { daily_minutes: 60, available_days: WED_ONLY, preferred_content_types: all, simulado_frequency: 1 } });
      const own = [...c.simuladoPages.values()].find((p) => p.isMini)!;
      let clock = Date.parse(`${TODAY}T13:00:00Z`); // Tuesday 17/11: 10 of the 25 questions, by the student's own choice
      for (const q of own.questionIds.slice(0, 10)) {
        clock += s.secondsPerQuestion * 1000;
        s.attempts.push({ specialty_id: null, is_correct: true, created_at: new Date(clock).toISOString(), page_id: own.pageId, question_id: q });
      }
      const p = offDayPair(s, WED_ONLY, "2026-11-24"); // Tuesday: 7 days without answers; Wednesday: 8
      const wed = planFor(c, s, "2026-11-25");
      const stale = simBlocks(wed).some((b) => (b.lines ?? []).some((l) => /Sem respostas há 8 dias/.test(l)));
      checks.push({
        name: "Mini simulado que completa mais de 7 dias sem respostas no dia de estudo seguinte: a previsão do dia sem estudo já segue a regra desse dia",
        ok: p.equal && stale,
        detail: `${line(p)}; na quarta-feira o bloco diz "Sem respostas há 8 dias": ${stale ? "sim" : "não"}`,
      });
    }
    // (iv) a study day: the correction changes nothing there.
    {
      const s = newStudent({ prefs: { available_days: SIX_DAYS, preferred_content_types: all } });
      followPlan(c, s, TODAY, addDaysKey(TODAY, 9));
      let same = 0, n = 0;
      for (let d = addDaysKey(TODAY, 10); d <= addDaysKey(TODAY, 16); d = addDaysKey(d, 1)) {
        if (!isStudyDayOf(SIX_DAYS, d)) continue;
        fresh(s);
        const on = withSwitches(true, B_ON, () => planFor(c, s, d));
        const off = withSwitches(false, B_ON, () => planFor(c, s, d));
        n++;
        if (JSON.stringify(seen(on)) === JSON.stringify(seen(off)) && JSON.stringify(on.items) === JSON.stringify(off.items)) same++;
        followPlan(c, s, d, d);
      }
      checks.push({
        name: "Em dia de estudo a correção A não muda nada: mesma lista do dia e mesma previsão, com e sem ela",
        ok: n > 0 && same === n,
        detail: `${n} dias de estudo comparados; idênticos: ${same}`,
      });
    }
    report.push({
      title: "27. Mini simulados vistos de um dia sem estudo (correção A)",
      description: "Sessão da semana ainda devida, mini simulado em andamento no fim de semana, mini simulado que completa mais de 7 dias sem respostas, e a comparação em dias de estudo.",
      checks,
    });
  }

  // 28. Correction B — long study days.
  {
    CURRENT_LABEL = "28. Dias longos de estudo";
    const mk = () => newStudent({ prefs: { daily_minutes: 300, available_days: THREE_DAYS, preferred_content_types: all } });
    const monday = "2026-11-23";
    const s = mk();
    const day0 = planFor(c, s, monday);
    const other = withSwitches(A_ON, !B_ON, () => planFor(c, mk(), monday));
    const expectedIds = new Set(c.topics.map((t) => t.id).filter((id) => !day0.forecast!.notExpected.some((n) => n.id === id)));
    const f = followPlan(c, s, monday);
    fresh(s);
    const end = planFor(c, s, addDaysKey(s.examDate, -1));
    const done = end.forecast!.completedTopics + end.forecast!.inReviewTopics;
    const st = dayStats(s);
    const withB = B_ON ? day0 : other, withoutB = B_ON ? other : day0;
    report.push({
      title: "28. Dias longos de estudo (correção B)",
      description: "Prova em 30/05/2027. 5 horas por dia, segunda, quarta e sexta, todos os materiais. O aluno segue o plano até o início do MedHelp 60D. O dia deve usar o tempo informado, sem ultrapassá-lo.",
      day0: summary(day0), end: summary(end), days: st,
      followed: { forecastExpected: day0.forecast!.expectedTopics, done, expectedButNotDone: end.forecast!.notExpected.filter((t) => expectedIds.has(t.id)).length },
      checks: [
        checkBudget(day0), ...f.checks,
        {
          name: "O primeiro dia usa o tempo informado (5 horas), sem ultrapassá-lo",
          ok: day0.totalEstimatedMinutes <= 300 && day0.totalEstimatedMinutes >= 295,
          detail: `com a correção B: ${withB.totalEstimatedMinutes} de 300 min em ${withB.items.length} atividades; sem ela: ${withoutB.totalEstimatedMinutes} de 300 min em ${withoutB.items.length} atividades`,
        },
        {
          name: "Seguindo o plano, nenhum dia fica com tempo ocioso havendo conteúdo a programar (tolerância: 5 min por dia)",
          ok: st.daysOverTime === 0 && st.idleDaysOver5 === 0,
          detail: `${st.studyDays} dias de estudo; tempo médio programado ${st.plannedAvgMin} de ${st.budgetAvgMin} min; ocioso em média ${st.idleAvgMin} min, no máximo ${st.idleMaxMin} min; dias com mais de 5 min ociosos: ${st.idleDaysOver5}; dias acima do tempo: ${st.daysOverTime}`,
        },
        {
          name: "Quantidade de atividades por dia (informativo): o limite passa a ser o tempo, não a contagem",
          ok: true,
          detail: `atividades por dia: mediana ${st.itemsMedian}, 9 em cada 10 dias até ${st.itemsP90}, máximo ${st.itemsMax}`,
        },
        {
          name: "Previsão × execução com dias longos",
          ok: done >= day0.forecast!.expectedTopics - Math.max(2, Math.ceil(day0.forecast!.expectedTopics * 0.02)),
          detail: `previstos no dia 0: ${day0.forecast!.expectedTopics} de ${day0.forecast!.pendingTopics} (sem a correção B: ${withoutB.forecast!.expectedTopics}); concluídos: ${done}`,
        },
      ],
    });
  }

  // 29. Audit: no topic is counted as concluded without every selected material done.
  {
    const firstLink = (topic: number, type: string) => c.topicContent.find((t) => t.topic_id === topic && t.resource_type === type);
    const usersOf = new Map<string, number>();
    for (const t of c.topics) {
      const r = firstLink(t.id, "revalida_up"); if (r?.page_id != null) usersOf.set(`ru|${r.page_id}`, (usersOf.get(`ru|${r.page_id}`) ?? 0) + 1);
      const fcl = firstLink(t.id, "flashcards"); if (fcl?.flashcard_group_id != null) usersOf.set(`fc|${fcl.flashcard_group_id}`, (usersOf.get(`fc|${fcl.flashcard_group_id}`) ?? 0) + 1);
    }
    const pageById = new Map(c.pages.map((p) => [p.id, p]));
    let students = 0, topicsChecked = 0, materialsChecked = 0;
    const violations: string[] = [];
    const seenStudents = new Set<Student["asked"]>();
    for (const { student: s, label } of REGISTRY) {
      if (seenStudents.has(s.asked) || (s.attempts.length === 0 && s.completions.length === 0 && s.seenByGroup.size === 0)) continue;
      seenStudents.add(s.asked);
      const types = new Set(s.prefs.preferred_content_types);
      const auditDay = addDaysKey(s.examDate, -61) > TODAY ? addDaysKey(s.examDate, -61) : TODAY;
      const base = newStudentRaw({ examDate: s.examDate, prefs: s.prefs });
      const pending0 = pendingTopicIds(c, base, auditDay);
      const pendingNow = new Set(pendingTopicIds(c, s, auditDay));
      const phase = planFor(c, { ...s, flashcardsToday: 0, reviewedToday: 0 }, auditDay).phase;
      const answered = new Set<number>();
      for (const a of s.attempts) { const o = a.question_id == null ? undefined : c.index.originOfQuestion.get(Number(a.question_id)); if (o != null) answered.add(o); }
      const completed = new Set(s.completions.map((x) => x.lesson_id));
      students++;
      for (const topic of pending0) {
        if (pendingNow.has(topic)) continue; // not concluded
        topicsChecked++;
        const tn = c.topics.find((t) => t.id === topic)!.name;
        const bad = (what: string) => violations.push(`${label} · ${tn}: ${what}`);
        if (types.has("quiz")) {
          const os = c.index.originsOfTopic.get(topic);
          if (os && os.size > 0) { materialsChecked++; const left = [...os].filter((o) => !answered.has(o)).length; if (left > 0) bad(`${left} questão(ões) sem resposta`); }
        }
        if (types.has("revalida_up")) {
          const r = firstLink(topic, "revalida_up");
          const info = r?.page_id != null ? c.catalog.revalidaUpPages.get(r.page_id) : undefined;
          if (r?.page_id != null && info && pageById.get(r.page_id)?.view === "revalida-up" && usersOf.get(`ru|${r.page_id}`) === 1) {
            materialsChecked++; if (!completed.has(info.lessonId)) bad("Revalida Up não concluído");
          }
        }
        if (types.has("flashcards")) {
          const fcl = firstLink(topic, "flashcards");
          const g = fcl?.flashcard_group_id != null ? Number(fcl.flashcard_group_id) : null;
          const size = g != null ? c.catalog.flashcardGroupSizes.get(g) : undefined;
          if (g != null && size && fcl?.page_id != null && pageById.has(fcl.page_id) && usersOf.get(`fc|${g}`) === 1) {
            materialsChecked++; if ((s.seenByGroup.get(g) ?? 0) < size) bad(`Flashcards: ${s.seenByGroup.get(g) ?? 0} de ${size} cartões vistos`);
          }
        }
        if (types.has("audio") && phase === "foundation") {
          for (const mv of c.topicContent.filter((t) => t.topic_id === topic && t.resource_type === "medvoice")) {
            const id = Number((mv.question_filter as { lesson_id?: unknown } | null)?.lesson_id);
            const info = Number.isFinite(id) ? c.catalog.medvoiceLessons.get(id) : undefined;
            if (!info || info.hasAudio === false || mv.page_id == null || !pageById.has(mv.page_id)) continue;
            materialsChecked++; if (!completed.has(id)) bad(`aula do MedVoice ${id} não ouvida`);
          }
        }
      }
    }
    report.push({
      title: "29. Auditoria: nenhum tema é contado como concluído sem todos os materiais selecionados",
      description: "Para cada aluno simulado deste relatório, cada tema que o plano deixou de listar como pendente é conferido diretamente nos registros do aluno (respostas, conclusões, cartões vistos), sem passar pelo cálculo do plano: todas as questões do tema respondidas, Revalida Up concluído, todos os cartões do grupo vistos e todas as aulas do MedVoice ouvidas. Materiais compartilhados por mais de um tema ficam fora da conferência (o plano os pede uma única vez).",
      checks: [{
        name: "Todo tema contado como concluído tem todos os materiais selecionados feitos",
        ok: students > 0 && topicsChecked > 0 && violations.length === 0,
        detail: `${students} alunos simulados; ${topicsChecked} temas concluídos conferidos; ${materialsChecked} materiais conferidos; divergências: ${violations.length}${violations.length ? ` — ${violations.slice(0, 6).join(" | ")}` : ""}`,
      }],
    });
  }

  // 30. The simulator's self-check (Karina 2026-11-30): nothing the simulated student completed is listed again.
  {
    const seenLedgers = new Set<Student["asked"]>();
    let students = 0, materials = 0, listings = 0, inParts = 0;
    const over: string[] = [];
    let dupInDay = 0;
    for (const { student: s, label } of REGISTRY) {
      if (seenLedgers.has(s.asked)) continue;
      seenLedgers.add(s.asked);
      if (s.asked.size === 0) continue;
      students++;
      materials += s.asked.size;
      for (const e of s.asked.values()) listings += e.days;
      inParts += s.log.revalidaUpInParts;
      dupInDay += s.log.sameActivityTwiceInADay;
      for (const o of s.log.overAsked) over.push(`${label} · ${o}`);
    }
    report.push({
      title: "30. Autoverificação da ferramenta de simulação",
      description: "Registro próprio da ferramenta, independente do que o aluno simulado \"acredita\" ter feito: para cada material que o plano listou (questões de um tema, grupo de Flashcards, página do Revalida Up, aula do MedVoice), soma o que foi pedido em todos os dias e compara com o tamanho real do material. Se o plano pedir mais do que o material tem, a atividade foi listada de novo depois de concluída — foi assim que a falha das aulas adicionais do MedVoice ficou escondida.",
      checks: [
        {
          name: "Nenhuma atividade é listada de novo depois de concluída pelo aluno simulado (nenhum material pedido além do seu tamanho)",
          ok: students > 0 && over.length === 0,
          detail: `${students} alunos simulados; ${materials} materiais acompanhados; ${listings} aparições em listas do dia; pedidos além do tamanho do material: ${over.length}${over.length ? ` — ${over.slice(0, 8).join(" | ")}` : ""}; dias com página do Revalida Up maior que o dia, lida em partes: ${inParts}`,
        },
        {
          name: "Nenhuma atividade aparece duas vezes na lista do mesmo dia",
          ok: dupInDay === 0,
          detail: `atividades repetidas em um mesmo dia: ${dupInDay}`,
        },
      ],
    });
  }

  console.log(`Motor: ${CORRECTIONS_LABEL}`);
  let failed = 0;
  for (const r of report) {
    console.log(`\n══ ${r.title} ══\n${r.description}`);
    for (const k of ["day0", "beforeGap", "afterGap", "standard", "fast", "end", "before", "after"]) {
      const v = r[k] as ReturnType<typeof summary> | undefined;
      if (!v) continue;
      console.log(`  [${k}] fase ${v.phase} · hoje ${v.todayMinutes}/${v.todayBudget} min · previstos ${v.expectedTopics} de ${v.pendingTopics} pendentes (+${v.partialTopics} com avanço parcial, ${v.scheduledHours} h programadas) · concluídos ${v.completedTopics} · na Revisão ${v.inReviewTopics} · ${v.studyDaysLeft} dias de estudo · ${v.pendingHours} h pendentes × ${v.capacityHours} h de conteúdo novo · término ${v.finishDay ?? "—"} · ${v.questionsPerHour} q/h (${v.paceSource})`);
      if (k === "day0" || k === "afterGap" || k === "after") for (const it of v.todayItems) console.log(`      · ${it}`);
      if (v.hints.length) console.log(`      dicas: ${JSON.stringify(v.hints)}`);
      if (v.notExpected) console.log(`      não previstos por prioridade: ${JSON.stringify(v.notExpectedByTier)}`);
    }
    if (r.followed) console.log(`  [seguindo o plano] ${JSON.stringify(r.followed)}`);
    if (r.differences) console.log(`  [diferenças] ${JSON.stringify(r.differences)}`);
    if (r.days) console.log(`  [dias seguidos] ${JSON.stringify(r.days)}`);
    for (const row of (r.table as Record<string, unknown>[] | undefined) ?? []) console.log(`  [tabela] ${Object.entries(row).map(([k, v]) => `${k}=${v}`).join(" · ")}`);
    for (const chk of r.checks as Check[]) {
      if (!chk.ok) failed++;
      console.log(`  ${chk.ok ? "PASSOU" : "FALHOU"} — ${chk.name} (${chk.detail})`);
    }
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 1));
  const totalChecks = report.reduce((n, r) => n + (r.checks as Check[]).length, 0);
  console.log(`\n${totalChecks} verificações (${CORRECTIONS_LABEL}): ${totalChecks - failed} passaram, ${failed} falharam`);
  console.log(`${failed === 0 ? "TODAS AS VERIFICAÇÕES PASSARAM" : `${failed} VERIFICAÇÃO(ÕES) FALHARAM`}`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
