/**
 * Revalida Plus, etapa 2 (Karina 2026-11-25 §9): Meu Plano after the exam day and around the passage.
 *   1. after a CONFIRMED exam was held the plan programmes nothing — no activity, no forecast, no error;
 *   2. an ESTIMATED date that has passed never switches the plan off (it is only an outdated guess);
 *   3. on the exam day itself, and before it, the plan works as it always did;
 *   4. the student is told what happens — and, for a Plus student, where the preparation continues;
 *   5. after the passage the notice says the preparation now aims at the second edition, for 30 days.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { withFrozenTime, MORNING_BRT } from "./helpers/freeze-time";
import {
  derivePlan, defaultPrefs,
  type TopicRow, type PageRow, type TopicContentRow, type SpecialtyRow,
} from "@/lib/study-plan/derive";
import { examHeldNotice, passageNotice, passageNoticeActive, PASSAGE_NOTICE_DAYS } from "@/lib/revalida-plus/notices";

const SPECIALTIES: SpecialtyRow[] = [{ id: 1, name: "Cardiologia", slug: "cardiologia" }];
const PAGES: PageRow[] = [];
const TOPICS: TopicRow[] = [];
const CONTENT: TopicContentRow[] = [];
for (let i = 1; i <= 12; i++) {
  PAGES.push({ id: 100 + i, slug: `q${i}`, title: `Q${i}`, type: "h5p-quiz", specialty_id: 1, track_id: null, content_module_id: null, view: "quiz" });
  TOPICS.push({ id: i, name: `Tema${i}`, slug: `t${i}`, specialty_id: 1, source_page_id: 100 + i, incidence_count: 100 - i, priority_tier: "A", is_pinned: false });
  CONTENT.push({ topic_id: i, resource_type: "quiz", page_id: 100 + i, question_filter: null });
}

// MORNING_BRT is Tuesday 2026-07-28 (a study day with the default availability).
function plan(testDate: string, dateConfirmed: boolean) {
  return withFrozenTime(MORNING_BRT, () => derivePlan({
    prefs: { ...defaultPrefs(), pace_mode: "standard", preferred_content_types: ["quiz"] },
    cohort: { test_date: testDate, date_confirmed: dateConfirmed },
    specialties: SPECIALTIES, pages: PAGES, topics: TOPICS, topicContent: CONTENT,
    signals: {
      quizAttempts: [], lessonCompletions: [], reviewDueToday: 3, lessonsByPageId: new Map(), pauses: [],
      questionCountsByPageId: new Map(Array.from({ length: 12 }, (_, i) => [101 + i, 20])),
    },
  }));
}

test("after a confirmed exam was held: nothing is programmed, no forecast, no 'time used up', no error", () => {
  for (const examDate of ["2026-07-27", "2026-07-20", "2026-01-10"]) {
    const p = plan(examDate, true);
    assert.equal(p.examHeld, true, examDate);
    assert.deepEqual(p.items, []);
    assert.equal(p.totalEstimatedMinutes, 0);
    assert.equal(p.todayBudgetMinutes, 0);
    assert.equal(p.forecast, null);
    assert.equal(p.dayComplete, false);
    assert.equal(p.inD60Period, false);
    assert.equal(p.daysToExam, 0);
    // the record of what the student did is still there
    assert.equal(p.regularRecord.topicsTotal, 12);
  }
});

test("an estimated date that has passed never switches the plan off", () => {
  const p = plan("2026-07-20", false);
  assert.equal(p.examHeld, false);
  assert.ok(p.items.length > 0, "the plan keeps programming, as it did before");
});

test("on the exam day and before it the plan is unchanged", () => {
  assert.equal(plan("2026-07-28", true).examHeld, false, "exam today");
  const before = plan("2026-12-20", true);
  assert.equal(before.examHeld, false);
  assert.ok(before.items.length > 0);
  assert.ok(before.forecast);
});

test("the student is told why, and a Plus student where the preparation continues", () => {
  const single = examHeldNotice(null);
  assert.match(single, /^A prova desta edição já foi realizada\./);
  assert.match(single, /os materiais continuam disponíveis durante o seu período de acesso\.$/);
  assert.doesNotMatch(single, /continua para/);
  const plus = examHeldNotice("Revalida 2028.1");
  assert.ok(plus.startsWith(single));
  assert.match(plus, /Sua preparação continua para o Revalida 2028\.1/);
  assert.match(plus, /com todo o seu histórico preservado\.$/);
});

test("after the passage: the notice names the new edition, for 30 days, for Plus only", () => {
  assert.match(passageNotice("Revalida 2028.1"), /^Sua preparação agora está direcionada ao Revalida 2028\.1\./);
  assert.match(passageNotice("Revalida 2028.1"), /histórico, progresso e desempenho foram preservados/);
  const at = "2027-09-20T03:00:00Z";
  const t = Date.parse(at);
  const day = 86_400_000;
  assert.equal(passageNoticeActive(true, at, t + day), true);
  assert.equal(passageNoticeActive(true, at, t + (PASSAGE_NOTICE_DAYS - 1) * day), true);
  assert.equal(passageNoticeActive(true, at, t + PASSAGE_NOTICE_DAYS * day), false);
  assert.equal(passageNoticeActive(false, at, t + day), false, "the launch condition has its own notice");
  assert.equal(passageNoticeActive(true, null, t), false);
  assert.equal(passageNoticeActive(true, "garbage", t), false);
});

test("the page shows both notices and the exam-held state; the loader passes the confirmation", () => {
  const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");
  const page = src("app/app/plano/page.tsx");
  assert.match(page, /plan\?\.examHeld && \(/);
  assert.match(page, /examHeldNotice\(nextEditionName\)/);
  assert.match(page, /passedRecently && cohort && \(/);
  assert.match(src("app/app/plano/plano-client.tsx"), /plan\.examHeld \? \(\s*<ExamHeldState \/>/);
  assert.match(src("lib/study-plan/fetch.ts"), /date_confirmed: membership\.cohort\.date_confirmed === true/);
});
