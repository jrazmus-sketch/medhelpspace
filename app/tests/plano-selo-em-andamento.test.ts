/**
 * Meu Plano — the "Em andamento" status follows P49 (Karina 2026-12-02, item 1).
 * Only the topic the student actually BEGAN shows "Em andamento". A shared question answered inside
 * another topic still counts in that topic's "N de M questões respondidas", but never changes its status.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { withFrozenTime, MORNING_BRT } from "./helpers/freeze-time";
import {
  derivePlan, defaultPrefs, type TopicRow, type PageRow, type TopicContentRow, type SpecialtyRow, type Signals,
} from "@/lib/study-plan/derive";
import { buildTopicQuestionIndex, type TopicQuestionLink } from "@/lib/study-plan/topic-questions";
import { groupDay } from "@/lib/study-plan/group-day";

const SPECIALTIES: SpecialtyRow[] = [{ id: 5, name: "Saúde Coletiva", slug: "saude-coletiva" }];
const PAGES: PageRow[] = [
  { id: 501, slug: "atencao-basica", title: "Atenção Básica", type: "h5p-quiz", specialty_id: 5, track_id: null, content_module_id: null, view: "quiz" },
  { id: 502, slug: "vigilancia", title: "Vigilância", type: "h5p-quiz", specialty_id: 5, track_id: null, content_module_id: null, view: "quiz" },
];
const AB: TopicRow = { id: 1, name: "Atenção Básica", slug: "atencao-basica", specialty_id: 5, source_page_id: 501, incidence_count: 9, priority_tier: "A", is_pinned: false };
const VIG: TopicRow = { id: 2, name: "Vigilância em Saúde", slug: "vigilancia", specialty_id: 5, source_page_id: 502, incidence_count: 8, priority_tier: "A", is_pinned: false };
const CONTENT: TopicContentRow[] = [
  { topic_id: 1, resource_type: "quiz", page_id: 501, question_filter: null },
  { topic_id: 2, resource_type: "quiz", page_id: 502, question_filter: null },
];
const L = (topic: number, origin: number, q: number, page: number, primary: boolean): TopicQuestionLink =>
  ({ topic_id: topic, exam_question_id: origin, question_id: q, page_id: page, is_primary: primary });
// Original 10 is primary in Vigilância and secondary in Atenção Básica, with a copy in each section.
const INDEX = buildTopicQuestionIndex([
  L(1, 1, 11, 501, true), L(1, 2, 12, 501, true),
  L(2, 3, 13, 502, true), L(2, 4, 14, 502, true),
  L(2, 10, 20, 502, true), L(1, 10, 21, 501, false),
]);
const answer = (q: number, page: number, studyTopic: number | null) =>
  ({ specialty_id: 5, is_correct: true, created_at: "2026-12-01T10:00:00Z", page_id: page, question_id: q, study_topic_id: studyTopic });

function run(signals: Partial<Signals>) {
  return withFrozenTime(MORNING_BRT, () => derivePlan({
    prefs: { ...defaultPrefs(), daily_minutes: 240 },
    cohort: { test_date: "2027-06-15" },
    specialties: SPECIALTIES, pages: PAGES, topics: [AB, VIG], topicContent: CONTENT,
    signals: {
      quizAttempts: [], lessonCompletions: [], reviewDueToday: 0, lessonsByPageId: new Map(), pauses: [],
      questionCountsByPageId: new Map([[501, 3], [502, 3]]), topicIndex: INDEX, ...signals,
    },
  }));
}
const quizItem = (plan: ReturnType<typeof run>, title: string) => plan.items.find((i) => i.kind === "quiz" && i.title === title);

test("a shared question answered inside Atenção Básica: Atenção Básica is 'Em andamento', Vigilância is not", () => {
  const plan = run({ quizAttempts: [answer(21, 501, 1)] });
  const ab = quizItem(plan, "Atenção Básica");
  const vig = quizItem(plan, "Vigilância em Saúde");
  assert.ok(ab && vig);
  assert.equal(ab!.status, "in_progress");
  assert.equal(vig!.status, "pending", "the shared answer must not turn the other topic 'Em andamento'");
  assert.equal(vig!.topicStarted, false);
  assert.match(vig!.subtitle, /1 de 3 questões respondidas/, "…but it still counts in the other topic's progress");
});

test("the topic heading follows the same rule", () => {
  const plan = run({ quizAttempts: [answer(21, 501, 1)] });
  const blocks = groupDay(plan.items);
  const byTitle = new Map(blocks.flatMap((b) => (b.type === "topic" ? [[b.title, b.status] as const] : [])));
  assert.equal(byTitle.get("Atenção Básica"), "in_progress");
  assert.equal(byTitle.get("Vigilância em Saúde"), "pending");
});

test("a question of ONE topic answered there begins it, as before", () => {
  const plan = run({ quizAttempts: [answer(13, 502, null)] });
  assert.equal(quizItem(plan, "Vigilância em Saúde")!.status, "in_progress");
  assert.equal(quizItem(plan, "Atenção Básica")!.status, "pending");
});

test("nothing answered: both pending", () => {
  const plan = run({});
  assert.equal(quizItem(plan, "Vigilância em Saúde")!.status, "pending");
  assert.equal(quizItem(plan, "Atenção Básica")!.status, "pending");
});
