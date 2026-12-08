/**
 * Karina 2026-12-06, items 1B and 2: the re-read counted by the normal study path (Estudar, MedHelp 60D, Meu Plano)
 * keeps working, and the new "Concluir revisão" never duplicates a record or moves the spaced-repetition schedule
 * in any way the existing rules do not.
 *
 * These tests run the app's REAL server actions (actions/review.ts, actions/review-mode.ts) against an in-memory
 * stand-in for Supabase (helpers/fake-supabase.ts) that keeps Postgres' semantics where they matter: a guarded
 * UPDATE that no longer matches changes nothing, an upsert on the UNIQUE (user_id, item_type, item_id) never makes a
 * second row, and two requests started together really interleave.
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { FakeDb, type Row } from "./helpers/fake-supabase";
import { addDaysKey, todayKeyBR, toDateKeyBR } from "@/lib/br-date";
import { orderRereadQueue } from "@/lib/review/review-mode";
import { nextSm2 } from "@/lib/review/sm2";

const U = "00000000-0000-0000-0000-00000000000a";
const OTHER = "00000000-0000-0000-0000-00000000000b";
const today = todayKeyBR();

const db = new FakeDb();
let signedIn: string | null = U;
const revalidated: string[] = [];
// The access seam of the MedHelp 60D independente (Etapa 2) is server-only (cookies, the viewer's enrollments). By
// default a full student passes straight through, which is what these tests are about; the last test flips it.
let accessScope: "full" | "medhelp60" = "full";
let itemAllowed = true;

const file = (...p: string[]) => pathToFileURL(path.join(process.cwd(), ...p)).href;

function examAhead(userId: string): string | null {
  const dates = db
    .find("user_cohort_memberships", { user_id: userId })
    .map((m) => (m.cohort as { test_date?: string } | undefined)?.test_date ?? "")
    .filter((d) => d && d > today)
    .sort();
  return dates[0] ?? null;
}

function queueOf(userId: string, type: "memorecard" | "formula") {
  return orderRereadQueue(
    db
      .find("review_schedule", { user_id: userId, item_type: type, suspended: false })
      .filter((r) => toDateKeyBR(r.due_date as string) <= today)
      .map((r) => ({
        pageId: r.item_id as number,
        title: `Tema ${r.item_id}`,
        href: `/app/x/${r.item_id}?revisao=1`,
        due: toDateKeyBR(r.due_date as string),
      })),
  );
}

mock.module(file("src", "lib", "supabase", "server.ts"), {
  namedExports: { createClient: async () => db.client(signedIn) },
});
mock.module(file("src", "lib", "supabase", "admin.ts"), {
  namedExports: { createAdminClient: () => db.client(null) },
});
mock.module(file("node_modules", "next", "cache.js"), {
  namedExports: { revalidatePath: (p: string, t?: string) => void revalidated.push(`${p}|${t}`) },
});
mock.module(file("src", "lib", "access", "viewer-access.ts"), {
  namedExports: { getAccessScope: async () => accessScope },
});
mock.module(file("src", "lib", "access", "review-scope.ts"), {
  namedExports: { reviewItemAllowedForViewer: async () => accessScope !== "medhelp60" || itemAllowed },
});
mock.module(file("src", "lib", "review", "queries.ts"), {
  namedExports: {
    examAheadFor: async (userId: string) => examAhead(userId),
    getMemorecardRereadDue: async (userId: string) => queueOf(userId, "memorecard"),
    getFormulaRereadDue: async (userId: string) =>
      examAhead(userId) ? queueOf(userId, "formula") : [],
  },
});

const study = await import("@/actions/review");
const review = await import("@/actions/review-mode");

// ── helpers ───────────────────────────────────────────────────────────────────────────────────────────────────────

function reset() {
  db.tables = {};
  db.log = [];
  db.failWrites = false;
  signedIn = U;
  revalidated.length = 0;
  accessScope = "full";
  itemAllowed = true;
}

function withExam(daysAhead: number | null, userId = U) {
  if (daysAhead != null)
    db.seed("user_cohort_memberships", [
      { user_id: userId, access_level: "completo", cohort: { test_date: addDaysKey(today, daysAhead) } },
    ]);
}

function scheduleRow(type: string, id: number, over: Row = {}): Row {
  return {
    user_id: U,
    item_type: type,
    item_id: id,
    repetitions: 1,
    interval_days: 3,
    due_date: today,
    last_reviewed_at: "2026-11-01T12:00:00Z",
    ease_factor: 2.5,
    lapses: 0,
    suspended: false,
    specialty_id: 7,
    ...over,
  };
}

const rowOf = (type: string, id: number, userId = U): Row | undefined =>
  db.find("review_schedule", { user_id: userId, item_type: type, item_id: id })[0];

const count = (type: string, id: number, userId = U) =>
  db.find("review_schedule", { user_id: userId, item_type: type, item_id: id }).length;

/** The schedule columns that carry the spaced-repetition state (everything except the timestamp of the touch). */
const SCHEDULE_COLUMNS = ["repetitions", "interval_days", "due_date", "ease_factor", "lapses", "suspended", "specialty_id"];
const scheduleOf = (r: Row | undefined) =>
  Object.fromEntries(SCHEDULE_COLUMNS.map((c) => [c, r?.[c]]));

// ── MemoreCards: the study path keeps counting ────────────────────────────────────────────────────────────────────

test("study path: the first full read creates exactly ONE row (3 days), a replay changes nothing", async () => {
  reset();
  withExam(120);
  await study.enrollMemorecardReread(100, 7);
  const r = rowOf("memorecard", 100)!;
  assert.equal(count("memorecard", 100), 1);
  assert.equal(r.repetitions, 1);
  assert.equal(r.interval_days, 3);
  assert.equal(r.due_date, addDaysKey(today, 3));
  assert.equal(r.specialty_id, 7);
  const writes = db.writesTo("review_schedule").length;
  await study.enrollMemorecardReread(100, 7); // back and forth over the last card, a second tab…
  await study.enrollMemorecardReread(100, 7);
  assert.equal(count("memorecard", 100), 1, "never a second row");
  assert.equal(db.writesTo("review_schedule").length, writes, "a replay writes nothing");
  assert.equal(rowOf("memorecard", 100)!.repetitions, 1);
});

test("study path: a DUE theme climbs exactly one step of 3/7/14/30; an early read leaves the schedule as it was", async () => {
  reset();
  withExam(200);
  const ladder = [
    [0, 3],
    [1, 7],
    [2, 14],
    [3, 30],
    [4, 30],
  ];
  for (const [reps, step] of ladder) {
    db.tables = {};
    db.seed("review_schedule", [scheduleRow("memorecard", 100, { repetitions: reps })]);
    db.seed("user_cohort_memberships", [{ user_id: U, access_level: "completo", cohort: { test_date: addDaysKey(today, 200) } }]);
    await study.enrollMemorecardReread(100, 7);
    const r = rowOf("memorecard", 100)!;
    assert.equal(r.repetitions, reps + 1, `reps ${reps}`);
    assert.equal(r.interval_days, step, `reps ${reps}`);
    assert.equal(r.due_date, addDaysKey(today, step), `reps ${reps}`);
    assert.equal(r.ease_factor, 2.5, "SM-2 columns are not part of this ladder");
    assert.equal(r.lapses, 0);
    assert.equal(r.suspended, false);
  }
  // early: not due yet → nothing is written at all
  db.tables = {};
  db.log = [];
  db.seed("review_schedule", [scheduleRow("memorecard", 100, { due_date: addDaysKey(today, 2) })]);
  await study.enrollMemorecardReread(100, 7);
  assert.equal(db.writesTo("review_schedule").length, 0);
});

test("the review button and the study read make the SAME schedule step (exam far, near and tomorrow)", async () => {
  for (const exam of [200, 9, 3, 1]) {
    for (const reps of [0, 1, 2, 3, 6]) {
      reset();
      withExam(exam);
      db.seed("review_schedule", [
        scheduleRow("memorecard", 100, { repetitions: reps }),
        scheduleRow("memorecard", 101, { repetitions: reps }),
      ]);
      await study.enrollMemorecardReread(100, 7); // Estudar / 60D / Meu Plano: reaching the last card
      const out = await review.concludeMemorecardReview(101); // Revisão: "Concluir revisão"
      assert.deepEqual(out.ok && out.recorded, true);
      assert.deepEqual(
        scheduleOf(rowOf("memorecard", 100)),
        scheduleOf(rowOf("memorecard", 101)),
        `exam in ${exam}d, ${reps} reps`,
      );
    }
  }
});

test("study read then review click (stale tab) and review click then study read: the second one is a no-op", async () => {
  for (const firstIsStudy of [true, false]) {
    reset();
    withExam(120);
    db.seed("review_schedule", [scheduleRow("memorecard", 100)]);
    if (firstIsStudy) await study.enrollMemorecardReread(100, 7);
    else await review.concludeMemorecardReview(100);
    const after = scheduleOf(rowOf("memorecard", 100));
    assert.equal(after.repetitions, 2);
    const writes = db.writesTo("review_schedule").length;
    if (firstIsStudy) {
      const out = await review.concludeMemorecardReview(100);
      assert.ok(out.ok && out.recorded === false, "the review click finds it already moved");
    } else {
      await study.enrollMemorecardReread(100, 7);
    }
    assert.deepEqual(scheduleOf(rowOf("memorecard", 100)), after);
    assert.equal(db.writesTo("review_schedule").length, writes, "no extra write");
    assert.equal(count("memorecard", 100), 1);
  }
});

test("two requests at once never climb twice: double click, two tabs, study + review together", async () => {
  // double "Concluir revisão"
  reset();
  withExam(120);
  db.seed("review_schedule", [scheduleRow("memorecard", 100)]);
  const [a, b] = await Promise.all([
    review.concludeMemorecardReview(100),
    review.concludeMemorecardReview(100),
  ]);
  const recorded = [a, b].filter((x) => x.ok && x.recorded).length;
  assert.equal(recorded, 1, "exactly one of the two records");
  assert.equal(rowOf("memorecard", 100)!.repetitions, 2);
  assert.equal(count("memorecard", 100), 1);

  // study read + review click started together
  reset();
  withExam(120);
  db.seed("review_schedule", [scheduleRow("memorecard", 100)]);
  await Promise.all([study.enrollMemorecardReread(100, 7), review.concludeMemorecardReview(100)]);
  const r = rowOf("memorecard", 100)!;
  assert.equal(r.repetitions, 2, "one step, whichever got there first");
  assert.equal(r.interval_days, 7);
  assert.equal(r.due_date, addDaysKey(today, 7));
  assert.equal(count("memorecard", 100), 1);
});

test('"Concluir revisão" writes ONLY repetitions, interval_days, due_date and last_reviewed_at — never the choice or SM-2 state', async () => {
  reset();
  withExam(120);
  db.seed("review_schedule", [
    scheduleRow("memorecard", 100, { lapses: 2, ease_factor: 1.9 }),
    scheduleRow("formula", 500, { lapses: 0 }),
  ]);
  db.seed("pages", [{ id: 500, view: "formula", specialty_id: 3 }]);
  const beforeM = scheduleOf(rowOf("memorecard", 100));
  const beforeF = scheduleOf(rowOf("formula", 500));
  await review.concludeMemorecardReview(100);
  await review.concludeFormulaReview(500);
  const updates = db.writesTo("review_schedule");
  assert.equal(updates.length, 2);
  for (const w of updates) {
    assert.equal(w.op, "update", "never an insert or an upsert");
    assert.deepEqual(Object.keys(w.payload).sort(), [
      "due_date",
      "interval_days",
      "last_reviewed_at",
      "repetitions",
    ]);
  }
  const afterM = scheduleOf(rowOf("memorecard", 100));
  const afterF = scheduleOf(rowOf("formula", 500));
  for (const c of ["ease_factor", "lapses", "suspended", "specialty_id"]) {
    assert.equal(afterM[c], beforeM[c], `memorecard ${c}`);
    assert.equal(afterF[c], beforeF[c], `formula ${c}`);
  }
  assert.equal(count("memorecard", 100), 1);
  assert.equal(count("formula", 500), 1);
});

test("nothing is created or touched when there is nothing to review: no row, suspended, not due yet, another student's row", async () => {
  reset();
  withExam(120);
  db.seed("review_schedule", [
    scheduleRow("memorecard", 101, { suspended: true }),
    scheduleRow("memorecard", 102, { due_date: addDaysKey(today, 4) }),
    scheduleRow("memorecard", 103, { user_id: OTHER }),
  ]);
  const snapshot = JSON.stringify(db.tables);
  const none = await review.concludeMemorecardReview(100); // never enrolled
  assert.deepEqual(none, { ok: false, reason: "not_pending" });
  assert.deepEqual(await review.concludeMemorecardReview(101), { ok: false, reason: "not_pending" });
  const early = await review.concludeMemorecardReview(102);
  assert.ok(early.ok && early.recorded === false);
  assert.deepEqual(await review.concludeMemorecardReview(103), { ok: false, reason: "not_pending" });
  assert.equal(JSON.stringify(db.tables), snapshot, "not one byte of the data changed");
  assert.equal(db.log.length, 0);
  signedIn = null;
  assert.deepEqual(await review.concludeMemorecardReview(100), { ok: false, reason: "auth" });
  assert.deepEqual(await review.concludeMemorecardReview(-5), { ok: false, reason: "invalid" });
});

test("the list, the counters and the nav badge refresh the moment a review is concluded", async () => {
  reset();
  withExam(120);
  db.seed("review_schedule", [scheduleRow("memorecard", 100), scheduleRow("formula", 500)]);
  const m = await review.concludeMemorecardReview(100);
  assert.ok(m.ok && m.recorded);
  assert.ok(revalidated.includes("/app|layout"), "the whole member layout (Revisão list, counters, badge)");
  assert.equal(queueOf(U, "memorecard").length, 0, "it left the list at once");
  revalidated.length = 0;
  const f = await review.concludeFormulaReview(500);
  assert.ok(f.ok && f.recorded);
  assert.ok(revalidated.includes("/app|layout"));
  assert.equal(queueOf(U, "formula").length, 0);
});

// ── Fórmula MedHelp: study read and review click, and the "Quero revisar" choice ──────────────────────────────────

test("Fórmula: the study read and the review click make the same step, and the choice (suspended) is never touched", async () => {
  for (const reps of [1, 2, 3, 5]) {
    reset();
    withExam(120);
    db.seed("review_schedule", [
      scheduleRow("formula", 500, { repetitions: reps }),
      scheduleRow("formula", 501, { repetitions: reps }),
    ]);
    await study.completeFormulaReread(500); // study footer reached
    const out = await review.concludeFormulaReview(501); // "Concluir revisão"
    assert.ok(out.ok && out.recorded);
    assert.deepEqual(scheduleOf(rowOf("formula", 500)), scheduleOf(rowOf("formula", 501)), `reps ${reps}`);
    assert.equal(rowOf("formula", 501)!.suspended, false, "still chosen for review");
  }
});

test('Fórmula: hiding "Quero revisar" in review mode unmarks nothing, and every existing way out still works', async () => {
  reset();
  withExam(120);
  db.seed("review_schedule", [scheduleRow("formula", 500)]);
  db.seed("pages", [{ id: 500, view: "formula", specialty_id: 3 }]);
  await review.concludeFormulaReview(500);
  assert.equal(rowOf("formula", 500)!.suspended, false);
  const rowAfterConclude = scheduleOf(rowOf("formula", 500));
  // ticking an enrolled page (the study footer's box) changes nothing: no duplicate, no reset
  const writes = db.log.length;
  assert.deepEqual(await study.setFormulaReviewChoice(500, true), { ok: true, chosen: true });
  assert.equal(db.log.length, writes);
  assert.deepEqual(scheduleOf(rowOf("formula", 500)), rowAfterConclude);
  // "Já domino isto" in the Revisão list / unticking in study mode: the row is suspended, history kept
  assert.deepEqual(await study.setFormulaReviewChoice(500, false), { ok: true, chosen: false });
  assert.equal(rowOf("formula", 500)!.suspended, true);
  assert.equal(count("formula", 500), 1);
  // and a suspended page has nothing to conclude
  assert.deepEqual(await review.concludeFormulaReview(500), { ok: false, reason: "not_pending" });
});

test("Fórmula: not offered without an exam ahead — concluding records nothing; the ladder is never moved to the eve", async () => {
  reset(); // no exam
  db.seed("review_schedule", [scheduleRow("formula", 500)]);
  const out = await review.concludeFormulaReview(500);
  assert.ok(out.ok && out.recorded === false);
  assert.equal(db.log.length, 0);

  reset();
  withExam(5); // exam in 5 days: a 14-day step is kept as is (never moved to the eve), not offered before the exam
  db.seed("review_schedule", [scheduleRow("formula", 500, { repetitions: 2 })]);
  await review.concludeFormulaReview(500);
  const r = rowOf("formula", 500)!;
  assert.equal(r.interval_days, 14);
  assert.equal(r.due_date, addDaysKey(today, 14));
});

// ── Recording a Revisão answer (the write "Revisar o resumo do tema" now does BEFORE opening the Resumo) ──────────

test("recording an answer: one row, the SM-2 step of the existing rule, reported as saved", async () => {
  reset();
  assert.equal(await study.gradeReviewItem("quiz_question", 900, "incorrect", 3), true);
  const r = rowOf("quiz_question", 900)!;
  const expected = nextSm2({ ease_factor: 2.5, interval_days: 1, repetitions: 0, lapses: 0 }, "incorrect");
  assert.equal(count("quiz_question", 900), 1);
  assert.equal(r.repetitions, expected.repetitions);
  assert.equal(r.interval_days, expected.interval_days);
  assert.equal(r.lapses, expected.lapses);
  assert.equal(r.ease_factor, expected.ease_factor);
  assert.equal(r.due_date, addDaysKey(today, expected.interval_days));
  assert.equal(r.specialty_id, 3);
});

test("recording an answer reports a failed write and a missing session instead of pretending", async () => {
  reset();
  db.failWrites = true;
  assert.equal(await study.gradeReviewItem("quiz_question", 900, "incorrect", 3), false);
  assert.equal(count("quiz_question", 900), 0);
  reset();
  signedIn = null;
  assert.equal(await study.gradeReviewItem("quiz_question", 900, "correct", 3), false);
  assert.equal(db.log.length, 0);
});

test("the schedule of an answer recorded once is the one every other path already produced (no extra step)", async () => {
  // existing row at 2 repetitions answered right → 3 repetitions, interval round(6 × 2.5) — ONE step, however it got there
  reset();
  db.seed("review_schedule", [
    scheduleRow("quiz_question", 900, { repetitions: 2, interval_days: 6, due_date: today }),
  ]);
  await study.gradeReviewItem("quiz_question", 900, "correct", 3);
  const once = scheduleOf(rowOf("quiz_question", 900));
  assert.equal(once.repetitions, 3);
  assert.equal(once.interval_days, 15);
  assert.equal(count("quiz_question", 900), 1);
});

// ── MedHelp 60D independente, Etapa 2: a 60D-only student reaches the same actions through the allow-list ─────────────

test("a 60D-only student: an item outside the allow-list writes nothing; an allowed one in the queue is graded as ever", async () => {
  reset();
  accessScope = "medhelp60";
  itemAllowed = false;
  withExam(120);
  db.seed("review_schedule", [scheduleRow("flashcard", 55), scheduleRow("memorecard", 100), scheduleRow("formula", 300)]);
  const before = db.writesTo("review_schedule").length;
  assert.equal(await study.gradeReviewItem("flashcard", 55, "correct", 7), false, "a flashcard is not in the 60D scope");
  await study.enrollMemorecardReread(100, 7);
  await study.suspendReviewItem("formula", 300);
  assert.deepEqual(await review.concludeMemorecardReview(100), { ok: false, reason: "not_pending" });
  assert.deepEqual(await review.concludeFormulaReview(300), { ok: false, reason: "not_pending" });
  assert.equal(db.writesTo("review_schedule").length, before, "nothing was written");
  assert.equal(rowOf("formula", 300)!.suspended, false, "nothing was suspended");

  // The allow-list names the item: a row already in the queue is graded; a question that is NOT in the queue is not enrolled.
  itemAllowed = true;
  db.seed("review_schedule", [scheduleRow("quiz_question", 900, { repetitions: 2, interval_days: 6 })]);
  assert.equal(await study.gradeReviewItem("quiz_question", 900, "correct", 3), true);
  assert.equal(rowOf("quiz_question", 900)!.repetitions, 3);
  assert.equal(await study.gradeReviewItem("quiz_question", 901, "incorrect", 3), false, "an answer never enrols a question by itself");
  assert.equal(count("quiz_question", 901), 0);

  // A full student is unchanged: the same call enrols the question.
  reset();
  assert.equal(await study.gradeReviewItem("quiz_question", 901, "incorrect", 3), true);
  assert.equal(count("quiz_question", 901), 1);
});
