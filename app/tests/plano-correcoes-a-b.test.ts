/**
 * Meu Plano — the two corrections Karina asked to be prepared (e-mail of 2026-11-30), validated in tests only.
 *
 *   A — the forecast opened on a day WITHOUT study counts everything still owed, mini simulados included.
 *       Rule: the forecast seen on a day off is the forecast the NEXT STUDY DAY shows when nothing is studied
 *       in between (same progress, same Revisão queue).
 *   B — a study day is not closed after 13 activities while time is left: it is filled up to the student's
 *       time, in the same priority order, and never above it.
 *
 * Each correction has its own switch (SCHEDULE_CORRECTIONS); the tests also prove that a switch turned off
 * gives back the earlier behaviour, and that the two are independent.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { withFrozenTime } from "./helpers/freeze-time";
import {
  derivePlan, defaultPrefs,
  type StudyPlanPrefs, type Signals, type TopicRow, type PageRow, type TopicContentRow, type SpecialtyRow,
} from "@/lib/study-plan/derive";
import { DEFAULT_PLAN_SETTINGS } from "@/lib/study-plan/settings";
import {
  simulateSchedule, SCHEDULE_CORRECTIONS, type ScheduleInput, type ScheduleResult, type WorkActivity,
} from "@/lib/study-plan/schedule";
import { addDaysKey, dayOfWeekForKey, diffDaysKey } from "@/lib/br-date";

const S = DEFAULT_PLAN_SETTINGS;

const quiz = (topicId: number, questions: number): WorkActivity =>
  ({ kind: "quiz", topicId, unitsRemaining: questions, minutesPerUnit: 2.5, divisible: true, minChunkUnits: 1 });
const ru = (topicId: number, minutes: number): WorkActivity =>
  ({ kind: "revalida_up", topicId, unitsRemaining: 1, minutesPerUnit: minutes, divisible: false, minChunkUnits: 1 });
const cards = (topicId: number, n: number): WorkActivity =>
  ({ kind: "flashcards", topicId, unitsRemaining: n, minutesPerUnit: 0.5, divisible: true, minChunkUnits: 5 });
const audio = (topicId: number, minutes: number): WorkActivity =>
  ({ kind: "audio", topicId, unitsRemaining: minutes, minutesPerUnit: 1, divisible: false, minChunkUnits: 1 });

type Over = Omit<Partial<ScheduleInput>, "today"> & { today?: Partial<ScheduleInput["today"]>; minutes?: number; mask?: number };
function input(over: Over): ScheduleInput {
  const minutes = over.minutes ?? 60;
  return {
    todayKey: "2026-07-28", // a Tuesday
    examKey: "2026-10-30",
    calendar: { studyDayMask: over.mask ?? 127, pauses: [], minutesForDay: () => minutes },
    settings: S,
    intensificationStartDays: 60,
    queue: [],
    simuladoEnabled: true,
    simuladoMinutes: 40,
    simuladoSessionsPerWeek: 1,
    simuladoEveryWeeks: 1,
    futureReviewShare: 0.2,
    ...over,
    today: {
      reviewDue: 0, reviewItemCap: null, doneMinutes: 0, extraMinutes: 0,
      simuladoSkippedThrough: null, simuladoTouches: [], simuladoResumeMinutes: 0, simuladoResumeCarried: false,
      ...(over.today ?? {}),
    },
  };
}

/** Run with the switches set as asked, and put them back. */
function withCorrections<T>(a: boolean, b: boolean, fn: () => T): T {
  const before = { ...SCHEDULE_CORRECTIONS };
  SCHEDULE_CORRECTIONS.offDayForecast = a;
  SCHEDULE_CORRECTIONS.slidingLookahead = b;
  try { return fn(); } finally { Object.assign(SCHEDULE_CORRECTIONS, before); }
}

const MWF = (1 << 1) | (1 << 3) | (1 << 5);
const MON_SAT = 0b1111110;
const MON_FRI = 0b0111110;
const TUE_THU_SAT = (1 << 2) | (1 << 4) | (1 << 6);
const WEEKEND = (1 << 0) | (1 << 6);
const SUNDAY_ONLY = 1;
const MASKS: [string, number][] = [
  ["seg-qua-sex", MWF], ["seg a sáb", MON_SAT], ["seg a sex", MON_FRI], ["ter-qui-sáb", TUE_THU_SAT],
  ["sáb e dom", WEEKEND], ["só domingo", SUNDAY_ONLY],
];
const isStudy = (k: string, mask: number) => (mask & (1 << dayOfWeekForKey(k))) !== 0;
const mondayOf = (k: string) => { const d = dayOfWeekForKey(k); return addDaysKey(k, d === 0 ? -6 : 1 - d); };
const nextStudyDay = (k: string, mask: number) => { let d = addDaysKey(k, 1); while (!isStudy(d, mask)) d = addDaysKey(d, 1); return d; };

/** A long, mixed queue: enough work that the exam date is what limits the forecast. */
const longQueue = (): WorkActivity[] => {
  const q: WorkActivity[] = [];
  for (let t = 1; t <= 120; t++) {
    q.push(quiz(t, 3 + (t * 7) % 23));
    if (t % 2 === 0) q.push(ru(t, 4 + (t % 5) * 3));
    if (t % 3 !== 0) q.push(cards(t, 10 + (t * 5) % 30));
    if (t % 4 === 0) q.push(audio(t, 6 + (t % 7) * 2));
  }
  return q;
};

/** Everything the forecast is made of. */
const forecastOf = (r: ScheduleResult) => ({
  finish: [...r.topicFinishDay].sort((a, b) => a[0] - b[0]),
  touched: [...r.topicsTouched].sort((a, b) => a - b),
  scheduled: Math.round(r.scheduledMinutes * 100) / 100,
  capacity: Math.round(r.capacityMinutes * 100) / 100,
  studyDaysLeft: r.studyDaysLeft,
  days: r.days.map((d) => [d.key, +d.review.toFixed(2), +d.simulado.toFixed(2), +d.content.toFixed(2)]),
});

/** The student's state as the plan would read it on `next`, a later day, when nothing was studied in between. */
function stateOn(today: ScheduleInput["today"], from: string, next: string): ScheduleInput["today"] {
  const idle = today.simuladoResumeIdleDays;
  const newWeek = mondayOf(from) !== mondayOf(next);
  return {
    ...today, doneMinutes: 0, extraMinutes: 0,
    simuladoResumeStale: Boolean(today.simuladoResumeStale) || (idle != null && idle + diffDaysKey(from, next) > 7),
    simuladoResumeIdleDays: idle == null ? undefined : idle + diffDaysKey(from, next),
    ...(newWeek ? { simuladoSkippedThrough: null, simuladoTouches: [], simuladoResumeCarried: true } : {}),
  };
}

// The states a student can be in when the plan is opened (the week of 2026-07-27, a Monday).
const STATES: [string, Partial<ScheduleInput["today"]>][] = [
  ["nada feito na semana", {}],
  ["fila de Revisão alta", { reviewDue: 90 }],
  ["estudou segunda e pulou o simulado", { simuladoSkippedThrough: "2026-07-27" }],
  ["mini simulado feito na segunda", { simuladoTouches: [{ dayKey: "2026-07-27", carried: false }] }],
  ["mini simulado em andamento (começou nesta semana)", {
    simuladoTouches: [{ dayKey: "2026-07-27", carried: false }], simuladoResumeMinutes: 24, simuladoResumeIdleDays: 1,
  }],
  ["mini simulado em andamento vindo da semana anterior", {
    simuladoResumeMinutes: 16, simuladoResumeCarried: true, simuladoResumeIdleDays: 4,
  }],
  ["mini simulado parado há 6 dias (passa de 7 no próximo dia de estudo)", {
    simuladoResumeMinutes: 16, simuladoResumeCarried: true, simuladoResumeIdleDays: 6,
  }],
  ["mini simulado parado há mais de 7 dias", {
    simuladoResumeMinutes: 16, simuladoResumeCarried: true, simuladoResumeStale: true, simuladoResumeIdleDays: 10,
  }],
  ["já estudou hoje, num dia de folga, e pediu para adiantar", { doneMinutes: 25, extraMinutes: 30 }],
];

// ── CORRECTION A ─────────────────────────────────────────────────────────────

test("A: before — on a day off the week's mini simulado still owed was not in the forecast; now it is", () => {
  // Monday, Wednesday and Friday. The plan is opened on Tuesday; Monday (the session's day) was missed.
  const tue = input({ mask: MWF, queue: longQueue() });
  const before = withCorrections(false, false, () => simulateSchedule(tue));
  const after = withCorrections(true, false, () => simulateSchedule(tue));
  assert.equal(before.days[0].key, "2026-07-29");
  assert.equal(before.days[0].simulado, 0, "before: Wednesday showed no mini simulado when seen from Tuesday");
  assert.equal(after.days[0].simulado, 40, "now: the session owed is on Wednesday, as Wednesday itself shows");
  // Wednesday's own plan, same state:
  const wed = withCorrections(true, false, () => simulateSchedule({ ...tue, todayKey: "2026-07-29" }));
  assert.equal(wed.today.simuladoMinutes, 40);
  assert.ok(after.scheduledMinutes < before.scheduledMinutes, "the session takes time new content had been given");
});

test("A: before — a mini simulado in progress vanished from the forecast on a day off; now it is counted", () => {
  const sat = input({
    todayKey: "2026-08-01", mask: MON_FRI, queue: longQueue(),
    today: { simuladoTouches: [{ dayKey: "2026-07-31", carried: false }], simuladoResumeMinutes: 24, simuladoResumeIdleDays: 1 },
  });
  const before = withCorrections(false, false, () => simulateSchedule(sat));
  const after = withCorrections(true, false, () => simulateSchedule(sat));
  const monday = (r: ScheduleResult) => r.days.find((d) => d.key === "2026-08-03")!;
  // Before: Monday held a whole NEW session (40) and the 24 minutes still to answer were nowhere.
  assert.equal(monday(before).simulado, 40);
  // Now: Monday finishes the one in progress, which stands in for the new week's first session.
  assert.equal(monday(after).simulado, 24);
  const asMonday = withCorrections(true, false, () =>
    simulateSchedule({ ...sat, todayKey: "2026-08-03", today: stateOn(sat.today, "2026-08-01", "2026-08-03") }));
  assert.equal(asMonday.today.simuladoMinutes, 24);
  assert.equal(asMonday.today.simuladoResumeMinutes, 24);
});

test("A: the forecast on a day off is the forecast of the next study day — every weekday combination and state", () => {
  let compared = 0;
  withCorrections(true, true, () => {
    for (const [maskName, mask] of MASKS) {
      for (const minutes of [30, 60, 180, 300]) {
        for (const [stateName, state] of STATES) {
          for (let d = "2026-07-28"; d <= "2026-08-09"; d = addDaysKey(d, 1)) {
            if (isStudy(d, mask)) continue;
            // The state is described for the week of 27/07; later days keep only what is still true of them.
            const st = d > "2026-08-02" ? { reviewDue: state.reviewDue ?? 0 } : state;
            const off = input({ todayKey: d, mask, minutes, queue: longQueue(), today: st });
            const next = nextStudyDay(d, mask);
            const onNext: ScheduleInput = { ...off, todayKey: next, today: stateOn(off.today, d, next) };
            const a = simulateSchedule(off);
            const b = simulateSchedule(onNext);
            assert.deepEqual(forecastOf(a), forecastOf(b), `${maskName} · ${minutes} min · ${stateName} · ${d} × ${next}`);
            // The day off itself lists nothing and has no time.
            assert.equal(a.today.isStudyDay, false);
            assert.equal(a.today.plannedMinutes, 0);
            assert.equal(a.today.chunks.length, 0);
            assert.equal(a.today.budgetMinutes, 0);
            compared++;
          }
        }
      }
    }
  });
  assert.ok(compared > 800, `${compared} days off compared`);
});

test("A: without the correction that equality fails (the test above is able to see the defect)", () => {
  let differ = 0;
  withCorrections(false, true, () => {
    for (const [, mask] of MASKS) {
      for (let d = "2026-07-28"; d <= "2026-08-02"; d = addDaysKey(d, 1)) {
        if (isStudy(d, mask)) continue;
        const off = input({ todayKey: d, mask, queue: longQueue() });
        const next = nextStudyDay(d, mask);
        const a = simulateSchedule(off);
        const b = simulateSchedule({ ...off, todayKey: next, today: stateOn(off.today, d, next) });
        if (JSON.stringify(forecastOf(a)) !== JSON.stringify(forecastOf(b))) differ++;
      }
    }
  });
  assert.ok(differ > 0);
});

test("A: on a study day nothing changes — the same result with and without the correction", () => {
  for (const [maskName, mask] of MASKS) {
    for (const [stateName, state] of STATES) {
      for (let d = "2026-07-27"; d <= "2026-08-02"; d = addDaysKey(d, 1)) {
        if (!isStudy(d, mask)) continue;
        const inp = input({ todayKey: d, mask, queue: longQueue(), today: state });
        const off = withCorrections(false, true, () => simulateSchedule(inp));
        const on = withCorrections(true, true, () => simulateSchedule(inp));
        assert.deepEqual(forecastOf(on), forecastOf(off), `${maskName} · ${stateName} · ${d}`);
        assert.deepEqual(on.today, off.today);
      }
    }
  }
});

test("A: a session the student skipped on a day they studied is still not chased, seen from a day off", () => {
  // Studied on Monday without the simulado → dropped for the week (the rule of 2026-11-17), also from Tuesday.
  const tue = input({ mask: MWF, queue: longQueue(), today: { simuladoSkippedThrough: "2026-07-27" } });
  const r = simulateSchedule(tue);
  assert.equal(r.days.filter((d) => d.key <= "2026-08-02").reduce((s, d) => s + d.simulado, 0), 0);
});

test("A: a session already done this week is not counted again from a day off", () => {
  const tue = input({ mask: MWF, queue: longQueue(), today: { simuladoTouches: [{ dayKey: "2026-07-27", carried: false }] } });
  const r = simulateSchedule(tue);
  assert.equal(r.days.filter((d) => d.key <= "2026-08-02").reduce((s, d) => s + d.simulado, 0), 0);
});

test("A: no day ever above the student's time, and no study day left before the exam is not an error", () => {
  for (const [, mask] of MASKS) {
    for (const [, state] of STATES) {
      const r = simulateSchedule(input({ todayKey: "2026-08-01", mask, minutes: 45, queue: longQueue(), today: state }));
      for (const d of r.days) assert.ok(d.review + d.simulado + d.content <= d.available + 1e-6, d.key);
    }
  }
  // Paused until after the exam: nothing is scheduled, nothing breaks.
  const paused = simulateSchedule(input({
    queue: longQueue(),
    calendar: { studyDayMask: 127, pauses: [{ pause_from: "2026-07-28", pause_until: "2026-12-31" }], minutesForDay: () => 60 },
  }));
  assert.equal(paused.days.length, 0);
  assert.equal(paused.topicFinishDay.size, 0);
  // No exam date: only today is planned, and a day off plans nothing.
  const noExam = simulateSchedule(input({ mask: MWF, examKey: null, queue: longQueue() }));
  assert.equal(noExam.days.length, 0);
});

// ── CORRECTION B ─────────────────────────────────────────────────────────────

/** 60 short topics: 4 questions (10 min) each. */
const shortTopics = (n = 60) => Array.from({ length: n }, (_, i) => quiz(i + 1, 4));

test("B: before — a 5-hour day stopped at 13 activities with hours left; now it is filled", () => {
  const inp = input({ minutes: 300, queue: shortTopics(), simuladoEnabled: false });
  const before = withCorrections(true, false, () => simulateSchedule(inp));
  const after = withCorrections(true, true, () => simulateSchedule(inp));
  assert.equal(before.today.chunks.length, 13);
  assert.equal(before.today.plannedMinutes, 130, "before: 130 of 300 minutes");
  assert.equal(after.today.chunks.length, 30);
  assert.equal(after.today.plannedMinutes, 300, "now: the whole 300 minutes");
  assert.ok(after.topicFinishDay.size >= before.topicFinishDay.size);
});

test("B: never above the student's time — 1 to 5 hours a day, mixed materials, with Revisão and mini simulados", () => {
  for (const minutes of [60, 120, 180, 240, 300]) {
    for (const mask of [MWF, MON_SAT, MON_FRI]) {
      for (const reviewDue of [0, 80, 400]) {
        const r = simulateSchedule(input({ minutes, mask, queue: longQueue(), today: { reviewDue } }));
        for (const d of r.days) {
          assert.ok(d.review + d.simulado + d.content <= d.available + 1e-6, `${d.key}: over the day's time`);
          assert.ok(d.available <= minutes + 1e-6);
        }
        assert.ok(r.today.plannedMinutes <= minutes + 1e-6);
      }
    }
  }
});

test("B: the priority order is kept — a day takes activities in queue order and skips only what does not fit", () => {
  for (const minutes of [60, 180, 300]) {
    const queue = longQueue();
    const r = simulateSchedule(input({ minutes, queue, simuladoEnabled: false }));
    const chunks = r.today.chunks;
    assert.ok(chunks.length > 0);
    // Queue order inside the day.
    for (let i = 1; i < chunks.length; i++) assert.ok(chunks[i].index > chunks[i - 1].index);
    // Replay the day: every activity passed over before the last one placed did not fit in what was left then.
    let left = minutes;
    let c = 0;
    for (let j = 0; j <= chunks[chunks.length - 1].index; j++) {
      if (chunks[c].index === j) { left -= chunks[c].minutes; c++; continue; }
      const need = queue[j].unitsRemaining * queue[j].minutesPerUnit;
      assert.ok(need > left + 1e-6, `activity ${j} (${need} min) was skipped with ${left} min left`);
      assert.equal(queue[j].divisible && left >= queue[j].minChunkUnits * queue[j].minutesPerUnit, false,
        `activity ${j} could have been begun`);
    }
  }
});

test("B: a full day ends with less than one small activity of idle time", () => {
  for (const minutes of [120, 180, 240, 300]) {
    const r = simulateSchedule(input({ minutes, queue: longQueue(), simuladoEnabled: false }));
    // Questions are placed one by one (2.5 min) and cards by five (2.5 min): what is left is less than that.
    assert.ok(minutes - r.today.plannedMinutes < 2.5, `${minutes}-min day: ${minutes - r.today.plannedMinutes} min idle`);
  }
});

test("B: the day still does not jump far past an activity it had to leave open (the look-ahead stays)", () => {
  // 20 min of questions, then a 50-min Revalida Up page that no longer fits today, then 30 tiny card groups.
  const queue = [quiz(1, 8), ru(2, 50), ...Array.from({ length: 30 }, (_, i) => cards(3 + i, 5))];
  const r = simulateSchedule(input({ minutes: 60, queue, simuladoEnabled: false }));
  const last = r.today.chunks[r.today.chunks.length - 1].index;
  assert.equal(r.today.chunks[0].index, 0);
  assert.ok(!r.today.chunks.some((c) => c.index === 1), "the page waits for a day it fits in");
  assert.equal(last, 13, "at most 12 activities past the one left open");
  assert.equal(r.today.plannedMinutes, 20 + 12 * 2.5);
});

test("B: a day that never reached 13 activities is exactly as before", () => {
  // 1 hour a day, topics of 40 questions: two activities a day at most.
  const queue = Array.from({ length: 40 }, (_, i) => quiz(i + 1, 40));
  for (const mask of [MWF, MON_SAT]) {
    const inp = input({ minutes: 60, mask, queue, today: { reviewDue: 30 } });
    const before = withCorrections(true, false, () => simulateSchedule(inp));
    const after = withCorrections(true, true, () => simulateSchedule(inp));
    assert.deepEqual(forecastOf(after), forecastOf(before));
    assert.deepEqual(after.today, before.today);
  }
});

test("B: MedVoice, one-sitting items and the Revisão keep their rules on a long day", () => {
  const r = simulateSchedule(input({ minutes: 300, queue: longQueue(), today: { reviewDue: 500 } }));
  // Revisão first, at most half the day.
  assert.equal(r.today.reviewMinutes, 150);
  assert.ok(r.today.plannedMinutes <= 300 + 1e-6);
  // A one-sitting item is never cut on a day that could hold it whole.
  const queue = longQueue();
  for (const c of r.today.chunks) if (!queue[c.index].divisible) assert.equal(c.completes, true);
  // Past the foundation phase the audio is left out, long day or not.
  const late = simulateSchedule(input({ minutes: 300, examKey: "2026-09-01", queue: [audio(1, 10), quiz(1, 4)], simuladoEnabled: false }));
  assert.ok(late.audioLeftOut.has(1));
  assert.ok(late.topicFinishDay.has(1));
});

test("B: an activity placed in full is counted as finished even when the day is a hundredth of a minute short", () => {
  // 10.02 min of audio leave 49.98 min; the topic's 20 questions need 50. All 20 are placed (49.98 min).
  const queue = [audio(1, 10.02), quiz(2, 20)];
  const inp = input({ minutes: 60, queue, simuladoEnabled: false });
  const before = withCorrections(true, false, () => simulateSchedule(inp));
  const after = withCorrections(true, true, () => simulateSchedule(inp));
  assert.equal(before.today.chunks[1].units, 20);
  assert.equal(before.topicFinishDay.has(2), false, "before: every question placed, yet the topic was 'não previsto'");
  assert.equal(after.today.chunks[1].units, 20);
  assert.equal(after.today.chunks[1].completes, true);
  assert.equal(after.topicFinishDay.get(2), "2026-07-28");
  assert.ok(after.today.plannedMinutes <= 60);
});

test("A and B are independent: each switch changes only its own behaviour", () => {
  const offDay = input({ mask: MWF, queue: longQueue() }); // Tuesday, a day off, 1 h days
  const longDay = input({ minutes: 300, queue: shortTopics(), simuladoEnabled: false }); // a study day
  const run = (a: boolean, b: boolean, i: ScheduleInput) => withCorrections(a, b, () => simulateSchedule(i));
  // B does not touch what A corrects (Wednesday's mini simulado seen from Tuesday)…
  assert.equal(run(true, false, offDay).days[0].simulado, run(true, true, offDay).days[0].simulado);
  assert.equal(run(false, false, offDay).days[0].simulado, run(false, true, offDay).days[0].simulado);
  // …and A does not touch what B corrects (how full a study day is).
  assert.equal(run(false, true, longDay).today.plannedMinutes, run(true, true, longDay).today.plannedMinutes);
  assert.equal(run(false, false, longDay).today.plannedMinutes, run(true, false, longDay).today.plannedMinutes);
});

// ── derivePlan: what the student sees ────────────────────────────────────────

const SPECIALTIES: SpecialtyRow[] = [{ id: 1, name: "Cardiologia", slug: "cardiologia" }];
const N = 40;
const PAGES: PageRow[] = [];
const TOPICS: TopicRow[] = [];
const CONTENT: TopicContentRow[] = [];
for (let i = 1; i <= N; i++) {
  PAGES.push({ id: 100 + i, slug: `q${i}`, title: `Q${i}`, type: "h5p-quiz", specialty_id: 1, track_id: null, content_module_id: null, view: "quiz" });
  TOPICS.push({ id: i, name: `Tema${i}`, slug: `t${i}`, specialty_id: 1, source_page_id: 100 + i, incidence_count: 200 - i, priority_tier: "A", is_pinned: false });
  CONTENT.push({ topic_id: i, resource_type: "quiz", page_id: 100 + i, question_filter: null });
}
const SIM_PAGE = { pageId: 9001, slug: "mini-1", title: "Mini 1", specialtySlug: "cardiologia", isMini: true, questionIds: Array.from({ length: 25 }, (_, i) => 50000 + i) };

function plan(dayKey: string, over: { prefs?: Partial<StudyPlanPrefs>; attempts?: Signals["quizAttempts"]; questions?: number } = {}) {
  return withFrozenTime(`${dayKey}T15:00:00Z`, () => derivePlan({
    prefs: { ...defaultPrefs(), pace_mode: "standard", daily_minutes: 60, available_days: MWF, simulado_frequency: 1, ...over.prefs },
    cohort: { test_date: "2027-03-30" },
    specialties: SPECIALTIES, pages: PAGES, topics: TOPICS, topicContent: CONTENT,
    signals: {
      quizAttempts: over.attempts ?? [], lessonCompletions: [], reviewDueToday: 0, lessonsByPageId: new Map(), pauses: [],
      questionCountsByPageId: new Map(Array.from({ length: N }, (_, i) => [101 + i, over.questions ?? 30])),
      simulados: { pages: new Map([[SIM_PAGE.pageId, SIM_PAGE]]), runStarts: new Map() },
    },
  }));
}
const seen = (p: ReturnType<typeof plan>) => ({
  expected: p.forecast!.expectedTopics, pending: p.forecast!.pendingTopics,
  scheduled: p.forecast!.scheduledMinutes, notExpected: p.forecast!.notExpected.map((t) => t.id),
});

test("A (what the student sees): 'Previstos até a prova' is the same on the day off and on the next study day", () => {
  // Week of Monday 2026-11-16; the student studies Monday, Wednesday and Friday and has done nothing yet.
  for (const [off, next] of [["2026-11-17", "2026-11-18"], ["2026-11-19", "2026-11-20"], ["2026-11-21", "2026-11-23"], ["2026-11-22", "2026-11-23"]]) {
    assert.deepEqual(seen(plan(off)), seen(plan(next)), `${off} × ${next}`);
    assert.equal(plan(off).items.length, 0, "the day off lists nothing");
    assert.equal(plan(off).paused, true);
  }
  // Before the correction Tuesday showed more topics than Wednesday did.
  const before = withCorrections(false, true, () => [seen(plan("2026-11-17")), seen(plan("2026-11-18"))]);
  assert.ok(before[0].scheduled > before[1].scheduled, "before: Tuesday counted time the mini simulado would take");
});

test("A (what the student sees): a mini simulado in progress is counted on the day off, and across the weekend", () => {
  // 10 of the 25 questions answered on Friday 20/11.
  const attempts = SIM_PAGE.questionIds.slice(0, 10).map((q, i) => ({
    specialty_id: null, is_correct: true, created_at: `2026-11-20T15:${String(10 + i).padStart(2, "0")}:00Z`, page_id: SIM_PAGE.pageId, question_id: q,
  }));
  const sat = plan("2026-11-21", { attempts });
  const mon = plan("2026-11-23", { attempts });
  assert.deepEqual(seen(sat), seen(mon));
  assert.equal(mon.items.filter((i) => i.kind === "simulado").length, 1);
  assert.equal(mon.items.find((i) => i.kind === "simulado")!.title, "Continuar mini simulado");
});

test("B (what the student sees): the day's list uses the time informed and never passes it", () => {
  // 5 hours a day; topics of 4 questions (10 min): the list goes past 13 activities and stops at the day's time.
  for (const minutes of [60, 120, 180, 240, 300]) {
    const prefs = { daily_minutes: minutes, available_days: MON_SAT, preferred_content_types: defaultPrefs().preferred_content_types.filter((t) => t !== "simulado") };
    const p = plan("2026-11-17", { prefs, questions: 4 });
    assert.ok(p.totalEstimatedMinutes <= p.todayBudgetMinutes, `${minutes}: ${p.totalEstimatedMinutes} of ${p.todayBudgetMinutes}`);
    assert.equal(p.totalEstimatedMinutes, Math.min(minutes, N * 10), `${minutes} min a day`);
    assert.equal(p.items.length, Math.min(minutes / 10, N));
    const before = withCorrections(true, false, () => plan("2026-11-17", { prefs, questions: 4 }));
    assert.equal(before.totalEstimatedMinutes, Math.min(minutes, 130), "before: never more than 13 activities");
  }
});
