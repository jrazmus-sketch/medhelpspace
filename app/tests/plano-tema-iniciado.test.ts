import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildTopicProgress, buildTopicQuestionIndex, recordNeedsStudyTopic, topicBegunBy, topicQuizHref, type TopicQuestionLink } from "@/lib/study-plan/topic-questions";

// Karina 2026-11-29. "Previstos até a prova": a question shared by two topics made BOTH count as
// started, and started topics go first, so low-incidence topics jumped ahead of the forecast.
// Her rule: the shared answer keeps counting for both topics' progress; the topic the student
// actually opened is the one begun; the other is not begun just for sharing the question.

// A shared original has one record (copy) per section it is filed in.
const L = (topic: number, origin: number, record: number, section: number, primary: boolean): TopicQuestionLink =>
  ({ topic_id: topic, exam_question_id: origin, question_id: record, page_id: section, is_primary: primary });
// The view lists every (topic of the original) × (record of the original).
const shared = (origin: number, primaryTopic: number, secondaryTopic: number, copies: [record: number, section: number][]): TopicQuestionLink[] =>
  copies.flatMap(([r, s]) => [L(primaryTopic, origin, r, s, true), L(secondaryTopic, origin, r, s, false)]);

const AB = 1, COLORRETAL = 2, SO_COMPARTILHADAS = 3, TRAUMA_OCULAR = 4, QUEIMADURA = 5;
const index = buildTopicQuestionIndex([
  // Atenção Básica (section 501): two originals of its own…
  L(AB, 100, 1000, 501, true), L(AB, 101, 1010, 501, true),
  // …Câncer de Colorretal (section 502): one of its own…
  L(COLORRETAL, 200, 2000, 502, true),
  // …and original 22, primary in Colorretal, secondary in Atenção Básica, with a copy in each section.
  ...shared(22, COLORRETAL, AB, [[3169, 501], [2560, 502]]),
  // A topic made ONLY of shared questions, with its own copies in its own section (503).
  ...shared(300, AB, SO_COMPARTILHADAS, [[3001, 501], [3002, 503]]),
  ...shared(301, COLORRETAL, SO_COMPARTILHADAS, [[3011, 502], [3012, 503]]),
  // One record serving two topics of the same section (Oftalmologia, 504).
  L(TRAUMA_OCULAR, 400, 4000, 504, true), L(QUEIMADURA, 400, 4000, 504, false),
  L(TRAUMA_OCULAR, 401, 4010, 504, true),
]);
const answer = (record: number, ok = true, at = "2026-12-01T10:00:00Z") => ({ question_id: record, is_correct: ok, created_at: at });

test("her scenario: the student opens Atenção Básica and the first question answered is a shared one", () => {
  const p = buildTopicProgress([answer(3169)], index); // Atenção Básica's own copy of original 22
  assert.deepEqual(p.get(AB), { answered: 1, correct: 1, begun: true }, "Atenção Básica is the topic the student began");
  assert.deepEqual(p.get(COLORRETAL), { answered: 1, correct: 1, begun: false }, "the answer counts for the other topic, which is NOT begun");
});

test("the same question answered in the other topic begins the other topic, and only it", () => {
  const p = buildTopicProgress([answer(2560)], index); // Câncer de Colorretal's copy
  assert.deepEqual(p.get(COLORRETAL), { answered: 1, correct: 1, begun: true });
  assert.deepEqual(p.get(AB), { answered: 1, correct: 1, begun: false });
});

test("a question that belongs to one topic begins that topic", () => {
  assert.equal(topicBegunBy(index, 1000), AB);
  assert.equal(topicBegunBy(index, 2000), COLORRETAL);
  assert.equal(topicBegunBy(index, 999999), null, "a record that is no official question begins nothing");
});

test("a topic that has ONLY shared questions is begun when the student answers its own copy", () => {
  const inIt = buildTopicProgress([answer(3002)], index);
  assert.deepEqual(inIt.get(SO_COMPARTILHADAS), { answered: 1, correct: 1, begun: true });
  assert.equal(inIt.get(AB)?.begun, false, "Atenção Básica shares the question but was not opened");
  const elsewhere = buildTopicProgress([answer(3001), answer(3011)], index); // the copies of the two other topics
  assert.deepEqual(elsewhere.get(SO_COMPARTILHADAS), { answered: 2, correct: 2, begun: false }, "fully answered through other topics: progress yes, begun no");
  assert.equal(elsewhere.get(AB)?.begun, true);
  assert.equal(elsewhere.get(COLORRETAL)?.begun, true);
});

// ── second round (Karina 2026-11-29): each new answer records the topic being studied ──

const studying = (record: number, topic: number, ok = true, at = "2026-12-01T10:00:00Z") => ({ ...answer(record, ok, at), study_topic_id: topic });

test("one record serving several topics: the answer begins the topic the student was studying — main or secondary", () => {
  const main = buildTopicProgress([studying(4000, TRAUMA_OCULAR)], index);
  assert.deepEqual(main.get(TRAUMA_OCULAR), { answered: 1, correct: 1, begun: true });
  assert.deepEqual(main.get(QUEIMADURA), { answered: 1, correct: 1, begun: false });
  const secondary = buildTopicProgress([studying(4000, QUEIMADURA)], index);
  assert.deepEqual(secondary.get(QUEIMADURA), { answered: 1, correct: 1, begun: true }, "the student chose the secondary topic: that is the one begun");
  assert.deepEqual(secondary.get(TRAUMA_OCULAR), { answered: 1, correct: 1, begun: false }, "the primary topic is not begun just for being primary");
});

test("an older answer to such a record, with no topic recorded, begins NO topic — and still counts for all of them", () => {
  assert.equal(topicBegunBy(index, 4000), null);
  assert.equal(recordNeedsStudyTopic(index, 4000), true);
  const p = buildTopicProgress([answer(4000)], index);
  assert.deepEqual(p.get(TRAUMA_OCULAR), { answered: 1, correct: 1, begun: false });
  assert.deepEqual(p.get(QUEIMADURA), { answered: 1, correct: 1, begun: false });
  // the topic is begun by its other answers, as always
  assert.equal(buildTopicProgress([answer(4000), answer(4010)], index).get(TRAUMA_OCULAR)?.begun, true);
  // and nothing is rewritten: the next answer given in the topic begins it
  const later = buildTopicProgress([answer(4000), studying(4000, QUEIMADURA, true, "2026-12-05T10:00:00Z")], index);
  assert.equal(later.get(QUEIMADURA)?.begun, true);
  assert.equal(later.get(TRAUMA_OCULAR)?.begun, false);
});

test("the recorded topic wins over where the copy is filed", () => {
  // Colorretal's link shows its own copy (2560); had the student been shown Atenção Básica's copy while
  // studying Colorretal, the topic studied is still Colorretal.
  const p = buildTopicProgress([studying(3169, COLORRETAL)], index);
  assert.equal(p.get(COLORRETAL)?.begun, true);
  assert.equal(p.get(AB)?.begun, false);
});

test("a recorded topic the question does not belong to is ignored", () => {
  assert.equal(topicBegunBy(index, 1000, COLORRETAL), AB, "a question of Atenção Básica only");
  assert.equal(topicBegunBy(index, 4000, AB), null, "not one of its topics: as if nothing had been recorded");
  assert.equal(topicBegunBy(index, 999999, AB), null, "no official question (a mini simulado, a Simulado 100Q): begins nothing");
  assert.equal(buildTopicProgress([studying(999999, AB)], index).size, 0);
});

test("one answer never begins two topics, whatever the question and whatever was recorded", () => {
  for (const record of [1000, 1010, 2000, 3169, 2560, 3001, 3002, 3011, 3012, 4000, 4010]) {
    for (const topic of [undefined, AB, COLORRETAL, SO_COMPARTILHADAS, TRAUMA_OCULAR, QUEIMADURA]) {
      const p = buildTopicProgress([topic == null ? answer(record) : studying(record, topic)], index);
      assert.ok([...p.values()].filter((v) => v.begun).length <= 1, `record ${record}, topic ${topic}`);
    }
  }
});

test("a topic made only of shared questions: begun when studied, never by answers given in other topics", () => {
  const p = buildTopicProgress([studying(3001, SO_COMPARTILHADAS)], index); // shown another topic's copy while studying it
  assert.equal(p.get(SO_COMPARTILHADAS)?.begun, true);
  assert.equal(p.get(AB)?.begun, false);
});

test("Meu Plano's link always names the topic: ?tema= when it filters, ?estudo= when the whole section is the topic's", () => {
  const pages = new Map([[501, { slug: "atencao-basica", specialty_id: 1 }], [504, { slug: "oftalmologia", specialty_id: 2 }]]);
  const specs = new Map([[1, "saude-coletiva"], [2, "outros"]]);
  const lone = buildTopicQuestionIndex([L(AB, 100, 1000, 501, true), L(AB, 101, 1010, 501, true)]);
  assert.equal(topicQuizHref(lone, { id: AB, slug: "atencao-basica" }, pages, specs, "x")?.href, "/app/saude-coletiva/atencao-basica?estudo=atencao-basica");
  assert.equal(topicQuizHref(index, { id: QUEIMADURA, slug: "queimadura-quimica-ocular" }, pages, specs, "x")?.href, "/app/outros/oftalmologia?tema=queimadura-quimica-ocular");
});

test("the answer route records the topic only when the question is one of that topic's, and never loses the answer", () => {
  const route = readFileSync(path.join(process.cwd(), "src", "app/api/quiz-attempt/route.ts"), "utf8");
  assert.match(route, /studyTopicId: z\.number\(\)\.int\(\)\.positive\(\)\.nullish\(\)/);
  assert.match(route, /\.from\("topic_question_links"\)[\s\S]{0,160}\.eq\("topic_id", studyTopicId\)\s*\.eq\("question_id", questionId\)/);
  assert.match(route, /if \(error && studyTopic != null\) \(\{ data: inserted, error \} = await insert\(row\)\);/, "without the column the answer is saved as before");
  assert.doesNotMatch(route, /\.update\(|\.delete\(/, "no earlier answer is ever changed");
  const player = readFileSync(path.join(process.cwd(), "src", "components/content/quiz-player.tsx"), "utf8");
  assert.match(player, /\.\.\.\(studyTopicId != null \? \{ studyTopicId \} : \{\}\)/);
  const renderer = readFileSync(path.join(process.cwd(), "src", "components/content/quiz-renderer.tsx"), "utf8");
  assert.match(renderer, /studyTopicId=\{topicView\?\.topic\.id \?\? studyTopic \?\? null\}/);
  assert.match(renderer, /!tema && estudo \? loadStudyTopic\(pageId, estudo\)/);
});

test("the patch only adds one nullable column: no answer is rewritten", () => {
  const sql = readFileSync(path.join(process.cwd(), "..", "schema-patch-quiz-attempt-study-topic.sql"), "utf8");
  assert.match(sql, /ADD COLUMN IF NOT EXISTS study_topic_id bigint;/);
  assert.doesNotMatch(sql.replace(/--.*$/gm, ""), /UPDATE\s+\w|DELETE\s+FROM|NOT NULL|DEFAULT|TRUNCATE/i);
});

test("the answers are untouched: totals and correct counts are the same as before the rule", () => {
  const p = buildTopicProgress([answer(1000), answer(1010, false), answer(3169), answer(2000)], index);
  assert.deepEqual([p.get(AB)?.answered, p.get(AB)?.correct], [3, 2]);
  assert.deepEqual([p.get(COLORRETAL)?.answered, p.get(COLORRETAL)?.correct], [2, 2]);
  // answering BOTH copies of a shared question is still one original
  const twice = buildTopicProgress([answer(3169), answer(2560, true, "2026-12-02T10:00:00Z")], index);
  assert.equal(twice.get(AB)?.answered, 1);
  assert.equal(twice.get(AB)?.begun && twice.get(COLORRETAL)?.begun, true, "answered in each topic: each was opened");
});

test("the plan puts a topic ahead as 'started' only when it was begun, and keeps mastery on every answered original", () => {
  const derive = readFileSync(path.join(process.cwd(), "src", "lib/study-plan/derive.ts"), "utf8");
  assert.match(derive, /const begunByQuestions = topicLink\s+\? \(quizProgress as \{ begun\?: boolean \} \| undefined\)\?\.begun === true\s+: \(quizProgress\?\.answered \?\? 0\) > 0;\s+if \(begunByQuestions\) started = true;/);
  assert.doesNotMatch(derive, /if \(\(quizProgress\?\.answered \?\? 0\) > 0\) started = true;/);
  assert.match(derive, /const answered = Math\.min\(quizProgress\?\.answered \?\? 0, quizTotal\);/);
});
