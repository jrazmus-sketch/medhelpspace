/**
 * MedHelp 60D independente — ETAPA 5 (Karina 2026-12-08): spaced review and the sync of the schedule with the completions.
 *
 *   · for a 60D-ONLY student, the initial completion of a Fórmula MedHelp page ("Concluir leitura") or of a MemoreCards
 *     theme (its last card, in study mode) ticks the matching activity of the cronograma, in the CURRENT cycle, once;
 *   · a spaced review never ticks; unticking by hand never touches the completion history or the review schedule;
 *   · regular and Revalida Plus students: nothing at all changes;
 *   · Section 5 of her message (the review of a 60D-only student) is pinned: Quero revisar, MemoreCards ladder, Simulados
 *     100Q selection, AudioCards outside the review, counters from allowed rows only.
 *
 * The actions under test are the REAL server actions, run against an in-memory stand-in for Supabase
 * (helpers/fake-supabase.ts). Only the server-only seams (session scope, cycle, allow-list) are stood in for.
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { FakeDb, type Row } from "./helpers/fake-supabase";
import { addDaysKey, todayKeyBR, toDateKeyBR } from "@/lib/br-date";
import {
  d60SyncKey,
  syncCompletionTick,
  FORMULA_HUB_SLUG,
  type D60SyncPage,
  type D60SyncPorts,
} from "@/lib/medhelp60/cronograma-sync";
import { buildCronograma, DEFAULT_D60_SETTINGS, D60_WEEKS, type D60Unit } from "@/lib/medhelp60/cronograma";
import { isMedhelp60ReviewItemAllowed } from "@/lib/access/content-scope";
import { reviewCountsFrom, reviewStatsFrom, rereadRowsFrom, type ScheduleRow } from "@/lib/review/medhelp60-review";
import { memorecardRereadDue, MEMORECARD_REREAD_INTERVALS } from "@/lib/review/memorecard-reread";
import { orderRereadQueue } from "@/lib/review/review-mode";

const src = (...p: string[]) => readFileSync(path.join(process.cwd(), "src", ...p), "utf8").replace(/\r\n/g, "\n");
const code = (...p: string[]) =>
  src(...p)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const root = (...p: string[]) => readFileSync(path.join(process.cwd(), "..", ...p), "utf8").replace(/\r\n/g, "\n");
/** The body of one exported async function of a source file. */
function fnBody(source: string, name: string): string {
  const start = source.indexOf(`export async function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = source.indexOf("\nexport async function ", start + 10);
  return source.slice(start, next < 0 ? undefined : next);
}

const today = todayKeyBR();
const file = (...p: string[]) => pathToFileURL(path.join(process.cwd(), ...p)).href;

// ── stand-ins for the server-only seams ───────────────────────────────────────────────────────────────────────────

const S60 = "00000000-0000-0000-0000-0000000000a1"; // a 60D-only student
const REG = "00000000-0000-0000-0000-0000000000b1"; // a regular student
const PLUS = "00000000-0000-0000-0000-0000000000c1"; // a Revalida Plus student (a full student too)
const STAFF = "00000000-0000-0000-0000-0000000000d1"; // staff previewing "como aluno do MedHelp 60D"

const db = new FakeDb();
let signedIn: string | null = S60;
let accessScope: "full" | "medhelp60" | "none" = "medhelp60";
const cycleOf = new Map<string, number>();
let cycleThrows = false;
let adminCalls = 0;
let cycleCalls = 0;
const revalidated: string[] = [];
/** The Revisão allow-list, as the database holds it, for the pages seeded below. */
const allowed = new Set<string>();
/** The pages of a 60D-only student's scope (published module 1 / AudioCards pages). */
const scopePages = new Set<number>();
/** False = the student's MedHelp 60D is not open (before the opening, after the end): nothing opens. */
let sixtyOpen = true;
/** lesson id → its page id (the lesson's OWN page, never trusted from the browser). */
const lessonOwner = new Map<number, number>();
const allowListCalls: string[] = [];

mock.module(file("src", "lib", "supabase", "server.ts"), {
  namedExports: { createClient: async () => db.client(signedIn) },
});
mock.module(file("src", "lib", "supabase", "admin.ts"), {
  namedExports: { createAdminClient: () => (adminCalls++, db.client(null)) },
});
mock.module(file("node_modules", "next", "cache.js"), {
  namedExports: { revalidatePath: (p: string) => void revalidated.push(p) },
});
mock.module(file("src", "lib", "access", "viewer-access.ts"), {
  namedExports: { getAccessScope: async () => accessScope },
});
mock.module(file("src", "lib", "access", "review-scope.ts"), {
  namedExports: {
    reviewItemAllowedForViewer: async (type: string, id: number) => {
      allowListCalls.push(`${type}:${id}`);
      return accessScope !== "medhelp60" || (sixtyOpen && allowed.has(`${type}:${id}`));
    },
  },
});
mock.module(file("src", "lib", "access", "page-access.ts"), {
  namedExports: {
    medhelp60MayOpenLesson: async (lessonId: number, pageId?: number) => {
      const own = lessonOwner.get(lessonId);
      return own != null && (pageId == null || own === pageId) && sixtyOpen && scopePages.has(own);
    },
  },
});
mock.module(file("src", "lib", "medhelp60", "cycle.ts"), {
  namedExports: {
    getD60Cycle: async (userId: string) => {
      cycleCalls++;
      if (cycleThrows) throw new Error("cycle lookup failed");
      return { cohortId: cycleOf.get(userId) ?? 5, cohortName: "", startedAt: null, previous: null };
    },
  },
});
mock.module(file("src", "lib", "medhelp-60d.ts"), {
  namedExports: { get60dAccess: async () => ({ unlocked: true, daysUntilUnlock: 0, nextCycle: null }) },
});

function examAhead(userId: string): string | null {
  const dates = db
    .find("user_cohort_memberships", { user_id: userId })
    .filter((m) => m.access_level != null)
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
      .map((r) => ({ pageId: r.item_id as number, title: `Tema ${r.item_id}`, href: `/x/${r.item_id}?revisao=1`, due: toDateKeyBR(r.due_date as string) })),
  );
}
mock.module(file("src", "lib", "review", "queries.ts"), {
  namedExports: {
    examAheadFor: async (userId: string) => examAhead(userId),
    getMemorecardRereadDue: async (userId: string) => queueOf(userId, "memorecard"),
    getFormulaRereadDue: async (userId: string) => (examAhead(userId) ? queueOf(userId, "formula") : []),
  },
});

const lessons = await import("@/actions/lesson-completions");
const study = await import("@/actions/review");
const review = await import("@/actions/review-mode");
const checklist = await import("@/actions/medhelp60");

// ── the content of the scenarios ──────────────────────────────────────────────────────────────────────────────────

const F1 = 100; // Fórmula MedHelp page, one body
const F2 = 101;
const F_DRAFT = 102;
const HUB = 2792; // the Fórmula index (text-lesson, several sections)
const RESUMO = 200;
const AUDIO = 300;
const RU1 = 500; // a Revalida Up theme with MemoreCards
const RU2 = 501;
const RU_NO_CARDS = 502;

function reset(scope: "full" | "medhelp60" | "none" = "medhelp60", user: string = S60) {
  db.tables = {};
  db.log = [];
  db.failWrites = false;
  signedIn = user;
  accessScope = scope;
  cycleOf.clear();
  cycleThrows = false;
  adminCalls = 0;
  cycleCalls = 0;
  revalidated.length = 0;
  allowListCalls.length = 0;
  allowed.clear();
  scopePages.clear();
  sixtyOpen = true;
  lessonOwner.clear();
  db.seed("pages", [
    { id: F1, view: "formula", type: "plain-content", slug: "ic-formula", status: "publish" },
    { id: F2, view: "formula", type: "plain-content", slug: "dm-formula", status: "publish" },
    { id: F_DRAFT, view: "formula", type: "plain-content", slug: "rascunho-formula", status: "draft" },
    { id: HUB, view: "formula", type: "text-lesson", slug: FORMULA_HUB_SLUG, status: "publish" },
    { id: RESUMO, view: "resumos", type: "plain-content", slug: "ic-resumos", status: "publish" },
    { id: AUDIO, view: "audiocards", type: "text-lesson", slug: "ic-audiocards", status: "publish" },
    { id: RU1, view: "revalida-up", type: "plain-content", slug: "ic-revalida-up", status: "publish" },
    { id: RU2, view: "revalida-up", type: "plain-content", slug: "dm-revalida-up", status: "publish" },
    { id: RU_NO_CARDS, view: "revalida-up", type: "plain-content", slug: "x-revalida-up", status: "publish" },
  ]);
  // What the database answers for a 60D-only student: the pages of the scope (published, module 1 / AudioCards), and the
  // Revisão allow-list (module 1 Fórmula pages, Revalida Up themes with cards).
  for (const id of [F1, F2, HUB, AUDIO]) scopePages.add(id);
  for (const id of [F1, F2, HUB]) allowed.add(`formula:${id}`);
  for (const id of [RU1, RU2]) allowed.add(`memorecard:${id}`);
  // The lessons: one per page (id = page id × 10), plus the hub's sections.
  for (const id of [F1, F2, F_DRAFT, HUB, RESUMO, AUDIO]) lessonOwner.set(id * 10, id);
}
const lessonOf = (pageId: number) => pageId * 10;
const checksOf = (userId: string) => db.find("medhelp60_checks", { user_id: userId });
const completionsOf = (userId: string) => db.find("lesson_completions", { user_id: userId });
const scheduleRowOf = (userId: string, type: string, id: number) =>
  db.find("review_schedule", { user_id: userId, item_type: type, item_id: id })[0];
const snapshot = (rows: Row[]) => JSON.parse(JSON.stringify(rows)) as Row[];
const tablesWritten = () => [...new Set(db.log.map((w) => w.table))].sort();
const sched = (userId: string, type: string, id: number, over: Row = {}): Row => ({
  user_id: userId, item_type: type, item_id: id, repetitions: 1, interval_days: 3, due_date: today,
  last_reviewed_at: "2026-11-01T12:00:00Z", ease_factor: 2.5, lapses: 0, suspended: false, specialty_id: 7, ...over,
});

// ── 1. The key: the sync ticks exactly the item the cronograma lists ─────────────────────────────────────────────────

test("key: the page a completion ticks is keyed exactly like the cronograma's own items (formula:<page>, memore:<Revalida Up page>)", () => {
  const units: D60Unit[] = [
    { topicId: 1, name: "IC", specialtyName: "Cardio", frequency: 9, tier: "A", formula: { pageId: F1, href: "/x" }, memore: { pageId: RU1, href: "/y", cards: 5 } },
    { topicId: 2, name: "DM", specialtyName: "Endo", frequency: 5, tier: "B", formula: { pageId: F2, href: "/x" }, memore: { pageId: RU2, href: "/y", cards: 3 } },
  ];
  const c = buildCronograma({ examKey: addDaysKey(today, 40), units, simulados: [], settings: DEFAULT_D60_SETTINGS });
  const keys = new Set(c.weeks.flatMap((w) => w.items).map((i) => i.key));
  const page = (id: number, view: string, slug = "x"): D60SyncPage => ({ id, view, type: "plain-content", slug, status: "publish" });
  assert.ok(keys.has(d60SyncKey("formula", page(F1, "formula"))!));
  assert.ok(keys.has(d60SyncKey("formula", page(F2, "formula"))!));
  assert.ok(keys.has(d60SyncKey("memore", page(RU1, "revalida-up"))!));
  assert.ok(keys.has(d60SyncKey("memore", page(RU2, "revalida-up"))!));
  assert.equal(d60SyncKey("formula", page(F1, "formula")), `formula:${F1}`);
  assert.equal(d60SyncKey("memore", page(RU1, "revalida-up")), `memore:${RU1}`);
});

test("key: only a published Fórmula page read as ONE body, or a Revalida Up theme; the index hub, drafts, Resumos, AudioCards, other views are no item", () => {
  const p = (over: Partial<D60SyncPage>): D60SyncPage => ({ id: 7, view: "formula", type: "plain-content", slug: "a-formula", status: "publish", ...over });
  assert.equal(d60SyncKey("formula", p({})), "formula:7");
  assert.equal(d60SyncKey("formula", p({ slug: FORMULA_HUB_SLUG })), null, "the index hub is not a schedule item");
  assert.equal(d60SyncKey("formula", p({ type: "text-lesson" })), null, "a page read section by section has no single initial completion");
  assert.equal(d60SyncKey("formula", p({ type: "blurb-nav-hub" })), null);
  assert.equal(d60SyncKey("formula", p({ status: "draft" })), null);
  assert.equal(d60SyncKey("formula", p({ view: "resumos" })), null);
  assert.equal(d60SyncKey("formula", p({ view: "audiocards" })), null);
  assert.equal(d60SyncKey("formula", p({ view: "revalida-up" })), null, "a Revalida Up page is not a Fórmula item");
  assert.equal(d60SyncKey("formula", null), null);
  assert.equal(d60SyncKey("memore", p({ view: "revalida-up" })), "memore:7");
  assert.equal(d60SyncKey("memore", p({ view: "revalida-up", status: "draft" })), null);
  assert.equal(d60SyncKey("memore", p({ view: "formula" })), null, "a Fórmula page is not a MemoreCards theme");
  assert.equal(d60SyncKey("memore", undefined), null);
  // Simulados 100Q have their own keys (sim:<n>) and are NOT synced by this stage
  assert.equal(d60SyncKey("formula", p({ view: "simulados" })), null);
  assert.equal(d60SyncKey("memore", p({ view: "simulados" })), null);
});

// ── 2. The decision, on stand-in ports ──────────────────────────────────────────────────────────────────────────────

function ports(over: Partial<D60SyncPorts> = {}, calls: string[] = []): D60SyncPorts {
  return {
    scope: async () => (calls.push("scope"), "medhelp60"),
    userId: async () => (calls.push("userId"), S60),
    page: async (id) => (calls.push("page"), { id, view: "formula", type: "plain-content", slug: "a-formula", status: "publish" }),
    allowed: async () => (calls.push("allowed"), true),
    cycleCohortId: async () => (calls.push("cycle"), 5),
    tick: async () => (calls.push("tick"), true),
    ...over,
  };
}

test("decision: a 60D-only student's completion ticks once, in the cycle the server chose, with the key the server built", async () => {
  const ticks: unknown[][] = [];
  const r = await syncCompletionTick(ports({ tick: async (...a) => (ticks.push(a), true) }), "formula", 42);
  assert.deepEqual(r, { ticked: true, reason: "ok", key: "formula:42" });
  assert.deepEqual(ticks, [[S60, 5, "formula:42"]]);
});

test("decision: regular, Revalida Plus and no-enrollment viewers stop at the scope — nothing else is even read", async () => {
  for (const scope of ["full", "none"] as const) {
    const calls: string[] = [];
    const r = await syncCompletionTick(ports({ scope: async () => (calls.push("scope"), scope) }, calls), "formula", 42);
    assert.deepEqual(r, { ticked: false, reason: "not-60d-only", key: null });
    assert.deepEqual(calls, ["scope"], `a '${scope}' viewer asks the scope and nothing else`);
  }
});

test("decision: every refusal writes nothing, and a port that fails never throws", async () => {
  const calls: string[] = [];
  const run = (over: Partial<D60SyncPorts>, kind: "formula" | "memore" = "formula", id = 42) =>
    syncCompletionTick(ports(over, calls), kind, id);
  assert.equal((await run({}, "formula", 0)).reason, "invalid");
  assert.equal((await run({}, "formula", 1.5)).reason, "invalid");
  assert.equal((await run({ userId: async () => null })).reason, "no-user");
  assert.equal((await run({ page: async () => null })).reason, "not-item");
  assert.equal((await run({ page: async (id) => ({ id, view: "resumos", type: "plain-content", slug: "a", status: "publish" }) })).reason, "not-item");
  assert.equal((await run({ allowed: async () => false })).reason, "not-allowed");
  assert.equal((await run({ tick: async () => (calls.push("tick"), false) })).reason, "error");
  assert.equal((await run({ cycleCohortId: async () => { throw new Error("boom"); } })).reason, "error");
  assert.equal((await run({ scope: async () => { throw new Error("boom"); } })).reason, "error");
  assert.equal(calls.filter((c) => c === "tick").length, 1, "only the case where the tick itself answered false reached the write");
});

// ── 3. Fórmula MedHelp: "Concluir leitura" ticks, once ───────────────────────────────────────────────────────────────

test("Fórmula, 60D-only: the first completion records the completion AND ticks the activity in the student's current cycle", async () => {
  reset();
  cycleOf.set(S60, 7);
  await lessons.recordLessonCompletion(lessonOf(F1), F1);
  assert.equal(completionsOf(S60).length, 1);
  assert.deepEqual(completionsOf(S60)[0], { user_id: S60, lesson_id: lessonOf(F1), page_id: F1 });
  assert.deepEqual(snapshot(checksOf(S60)), [{ user_id: S60, cycle_cohort_id: 7, item_key: `formula:${F1}` }]);
  assert.deepEqual(revalidated, ["/app/medhelp-60d"], "the schedule page is refreshed");
});

test("Fórmula, 60D-only: concluding the same page again adds no completion and no tick (idempotent, also when two tabs race)", async () => {
  reset();
  await lessons.recordLessonCompletion(lessonOf(F1), F1);
  const before = snapshot([...completionsOf(S60), ...checksOf(S60)]);
  await lessons.recordLessonCompletion(lessonOf(F1), F1);
  await Promise.all([lessons.recordLessonCompletion(lessonOf(F1), F1), lessons.recordLessonCompletion(lessonOf(F1), F1)]);
  assert.equal(completionsOf(S60).length, 1);
  assert.equal(checksOf(S60).length, 1);
  assert.deepEqual(snapshot([...completionsOf(S60), ...checksOf(S60)]), before, "rows untouched");
  // every later write was a no-op for the database (ON CONFLICT DO NOTHING)
  assert.ok(db.writesTo("medhelp60_checks").slice(1).every((w) => w.affected === 0));
  assert.ok(db.writesTo("lesson_completions").slice(1).every((w) => w.affected === 0));
});

test("Fórmula, 60D-only: the tick is the student's own insert, ignoring duplicates, on the same key the manual tick uses", () => {
  const sync = code("lib", "medhelp60", "cronograma-sync-server.ts");
  const manual = code("actions", "medhelp60.ts");
  assert.match(sync, /from\("medhelp60_checks"\)\s*\.upsert\(\s*\{ user_id: userId, cycle_cohort_id: cycleCohortId, item_key: itemKey \},\s*\{ onConflict: "user_id,cycle_cohort_id,item_key", ignoreDuplicates: true \}/);
  assert.match(manual, /onConflict: "user_id,cycle_cohort_id,item_key", ignoreDuplicates: true/);
  assert.match(sync, /const supabase = await createClient\(\)/, "the student's session, so RLS (own rows) applies");
  assert.doesNotMatch(sync, /\.delete\(|\.update\(/, "the sync only ever adds a tick");
});

test("Fórmula, 60D-only: the cycle is the one the SERVER reads (never the browser's); another cycle's ticks are never touched", async () => {
  reset();
  cycleOf.set(S60, 9);
  db.seed("medhelp60_checks", [{ user_id: S60, cycle_cohort_id: 3, item_key: `formula:${F1}` }, { user_id: S60, cycle_cohort_id: 3, item_key: `formula:${F2}` }]);
  const old = snapshot(db.find("medhelp60_checks", { cycle_cohort_id: 3 }));
  await lessons.recordLessonCompletion(lessonOf(F1), F1);
  assert.deepEqual(snapshot(db.find("medhelp60_checks", { cycle_cohort_id: 3 })), old, "the earlier cycle is exactly as it was");
  assert.deepEqual(snapshot(db.find("medhelp60_checks", { cycle_cohort_id: 9 })), [{ user_id: S60, cycle_cohort_id: 9, item_key: `formula:${F1}` }]);
  // the action takes no cycle argument at all
  assert.equal(lessons.recordLessonCompletion.length, 2);
  assert.equal(study.enrollMemorecardReread.length, 1, "(pageId; specialtyId defaults)");
});

test("Fórmula, 60D-only: staff previewing as a 60D-only student tick under cycle 0 (no turma), like the manual tick does", async () => {
  reset("medhelp60", STAFF);
  cycleOf.set(STAFF, 0);
  await lessons.recordLessonCompletion(lessonOf(F1), F1);
  assert.deepEqual(snapshot(checksOf(STAFF)), [{ user_id: STAFF, cycle_cohort_id: 0, item_key: `formula:${F1}` }]);
});

test("Fórmula, 60D-only: pages that are not schedule items complete as before but tick nothing (hub, Resumo, AudioCards, draft)", async () => {
  reset();
  scopePages.add(F_DRAFT); // even if the scope and the allow-list said yes, a draft is no item
  allowed.add(`formula:${F_DRAFT}`);
  await lessons.recordLessonCompletion(lessonOf(HUB), HUB);
  await lessons.recordLessonCompletion(lessonOf(AUDIO), AUDIO);
  await lessons.recordLessonCompletion(lessonOf(F_DRAFT), F_DRAFT);
  assert.equal(checksOf(S60).length, 0);
  assert.equal(db.writesTo("medhelp60_checks").length, 0);
  assert.equal(completionsOf(S60).filter((c) => c.page_id === HUB || c.page_id === AUDIO).length, 2, "the completions themselves are recorded as ever");
  // a Resumo is outside the 60D scope: the Etapa 2 refusal stands and nothing is recorded or ticked
  await lessons.recordLessonCompletion(lessonOf(RESUMO), RESUMO);
  assert.equal(completionsOf(S60).filter((c) => c.page_id === RESUMO).length, 0);
  assert.equal(checksOf(S60).length, 0);
});

test("Fórmula, 60D-only: a page sent with the wrong lesson, or a page the student may not open, records and ticks nothing", async () => {
  reset();
  await lessons.recordLessonCompletion(lessonOf(F1), F2); // the lesson belongs to F1, the browser says F2
  assert.equal(completionsOf(S60).length, 0);
  assert.equal(checksOf(S60).length, 0);
  sixtyOpen = false; // the 60D is not open for this student (before the opening / after the end)
  await lessons.recordLessonCompletion(lessonOf(F1), F1);
  assert.equal(completionsOf(S60).length, 0);
  assert.equal(checksOf(S60).length, 0);
});

test("Fórmula, 60D-only: when the completion itself fails nothing is ticked; when only the tick fails the completion stands and nothing throws", async () => {
  reset();
  db.failWrites = true;
  await assert.doesNotReject(lessons.recordLessonCompletion(lessonOf(F1), F1));
  assert.equal(db.writesTo("medhelp60_checks").length, 0, "no completion, no tick");
  reset();
  cycleThrows = true; // the cycle lookup fails: the tick is skipped
  await assert.doesNotReject(lessons.recordLessonCompletion(lessonOf(F1), F1));
  assert.equal(completionsOf(S60).length, 1, "the completion is recorded");
  assert.equal(checksOf(S60).length, 0, "the student can tick it by hand");
});

// ── 4. A spaced review never ticks ──────────────────────────────────────────────────────────────────────────────────

test("review: 'Concluir revisão' (Fórmula and MemoreCards) and the due re-read of a Fórmula page never tick — they move only the review row", async () => {
  reset();
  db.seed("user_cohort_memberships", [{ user_id: S60, access_level: "medhelp_60d", cohort_id: 5, cohort: { test_date: addDaysKey(today, 40) } }]);
  db.seed("review_schedule", [sched(S60, "formula", F1), sched(S60, "memorecard", RU1, { repetitions: 2, interval_days: 7 })]);
  const beforeChecks = snapshot(checksOf(S60));
  assert.deepEqual(await review.concludeFormulaReview(F1), { ok: true, recorded: true, next: null, remaining: 0 });
  const m = await review.concludeMemorecardReview(RU1);
  assert.equal(m.ok && m.recorded, true);
  assert.equal(scheduleRowOf(S60, "formula", F1)!.repetitions, 2);
  assert.equal(scheduleRowOf(S60, "memorecard", RU1)!.repetitions, 3);
  // the Fórmula page reached while its re-read is due (the footer observer) is a review too
  db.find("review_schedule", { item_type: "formula", item_id: F1 })[0].due_date = today;
  await study.completeFormulaReread(F1);
  assert.equal(scheduleRowOf(S60, "formula", F1)!.repetitions, 3);
  assert.deepEqual(snapshot(checksOf(S60)), beforeChecks, "no tick appeared");
  assert.equal(db.writesTo("medhelp60_checks").length, 0, "not even a write attempt on the checklist");
  assert.equal(cycleCalls, 0, "the cycle was never asked");
  assert.equal(completionsOf(S60).length, 0, "and no completion record was created by a review");
});

test("review: a review does not re-tick an activity the student unticked", async () => {
  reset();
  db.seed("user_cohort_memberships", [{ user_id: S60, access_level: "medhelp_60d", cohort_id: 5, cohort: { test_date: addDaysKey(today, 40) } }]);
  await lessons.recordLessonCompletion(lessonOf(F1), F1);
  await study.enrollMemorecardReread(RU1, 7);
  assert.equal(checksOf(S60).length, 2);
  await checklist.setD60Check(`formula:${F1}`, false);
  await checklist.setD60Check(`memore:${RU1}`, false);
  assert.equal(checksOf(S60).length, 0);
  db.seed("review_schedule", [sched(S60, "formula", F1)]);
  db.find("review_schedule", { item_type: "memorecard", item_id: RU1 })[0].due_date = today;
  await review.concludeFormulaReview(F1);
  await review.concludeMemorecardReview(RU1);
  assert.equal(checksOf(S60).length, 0, "reviews done: the activities stay unticked");
});

test("review: a MemoreCards pass in study mode on the day its re-read is due IS the review — it climbs the ladder and does not re-tick an unticked activity", async () => {
  reset();
  db.seed("user_cohort_memberships", [{ user_id: S60, access_level: "medhelp_60d", cohort_id: 5, cohort: { test_date: addDaysKey(today, 90) } }]);
  await study.enrollMemorecardReread(RU1, 7);
  assert.equal(checksOf(S60).length, 1, "the first pass ticks");
  await checklist.setD60Check(`memore:${RU1}`, false);
  db.find("review_schedule", { item_type: "memorecard", item_id: RU1 })[0].due_date = today;
  await study.enrollMemorecardReread(RU1, 7);
  assert.equal(checksOf(S60).length, 0, "a due re-read is a review: no tick");
  assert.equal(scheduleRowOf(S60, "memorecard", RU1)!.repetitions, 2, "the review climbed the ladder");
  await study.enrollMemorecardReread(RU1, 7); // an early pass afterwards (not due): a new completion
  assert.equal(checksOf(S60).length, 1, "a pass that is not a due re-read ticks it again");
  assert.equal(scheduleRowOf(S60, "memorecard", RU1)!.repetitions, 2, "and leaves the schedule as it was");
});

test("review: the review actions and the footers never reach the sync (source pin)", () => {
  const rm = code("actions", "review-mode.ts");
  assert.doesNotMatch(rm, /cronograma-sync|syncD60|medhelp60_checks/);
  const rv = code("actions", "review.ts");
  for (const fn of ["gradeReviewItem", "suspendReviewItem", "setSimuladoQuestionReviewChoice", "setFormulaReviewChoice", "completeFormulaReread"])
    assert.doesNotMatch(fnBody(rv, fn), /cronograma-sync|syncD60|medhelp60_checks/, fn);
  // the ONLY two callers of the sync in the whole app: the Fórmula completion and the MemoreCards theme completion
  const callers: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(path.join(process.cwd(), "src", dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(e.name) && /syncD60CompletionTick|cronograma-sync-server/.test(code(rel))) callers.push(rel.replace(/\\/g, "/"));
    }
  };
  walk(".");
  assert.deepEqual(
    callers.sort(),
    ["actions/lesson-completions.ts", "actions/review.ts", "lib/medhelp60/cronograma-sync-server.ts"],
  );
  const viewer = code("components", "content", "memorecards-viewer.tsx");
  assert.match(viewer, /if \(!reachingEndCompletes\(reviewMode\)\) return;/, "review mode never calls the study enrolment");
  assert.match(code("components", "content", "formula-review-footer.tsx"), /ConcludeReviewButton/);
  assert.doesNotMatch(code("components", "content", "formula-review-footer.tsx"), /recordLessonCompletion/);
});

// ── 5. Unticking by hand and ticking again ──────────────────────────────────────────────────────────────────────────

test("untick: removes only the tick — the completion record and the review schedule are exactly as they were", async () => {
  reset();
  db.seed("user_cohort_memberships", [{ user_id: S60, access_level: "medhelp_60d", cohort_id: 5, cohort: { test_date: addDaysKey(today, 40) } }]);
  await lessons.recordLessonCompletion(lessonOf(F1), F1);
  await study.setFormulaReviewChoice(F1, true); // "Quero revisar"
  await study.enrollMemorecardReread(RU1, 7);
  const completion = snapshot(completionsOf(S60));
  const reviews = snapshot(db.find("review_schedule", { user_id: S60 }));
  assert.equal(reviews.length, 2);
  assert.equal(checksOf(S60).length, 2);
  const logBefore = db.log.length;

  assert.deepEqual(await checklist.setD60Check(`formula:${F1}`, false), { ok: true });
  assert.deepEqual(await checklist.setD60Check(`memore:${RU1}`, false), { ok: true });

  assert.equal(checksOf(S60).length, 0);
  assert.deepEqual(snapshot(completionsOf(S60)), completion, "completion history kept");
  assert.deepEqual(snapshot(db.find("review_schedule", { user_id: S60 })), reviews, "review schedule untouched");
  assert.deepEqual([...new Set(db.log.slice(logBefore).map((w) => `${w.op}:${w.table}`))], ["delete:medhelp60_checks"], "the only thing written was the delete of the ticks");
});

test("re-tick: a new completion ticks it again (no second completion, the review schedule untouched); a manual tick works too, once", async () => {
  reset();
  await lessons.recordLessonCompletion(lessonOf(F1), F1);
  await study.setFormulaReviewChoice(F1, true);
  const reviews = snapshot(db.find("review_schedule", { user_id: S60 }));
  await checklist.setD60Check(`formula:${F1}`, false);
  assert.equal(checksOf(S60).length, 0);

  await lessons.recordLessonCompletion(lessonOf(F1), F1); // the completion call arrives again
  assert.equal(completionsOf(S60).length, 1, "still one completion");
  assert.deepEqual(snapshot(checksOf(S60)), [{ user_id: S60, cycle_cohort_id: 5, item_key: `formula:${F1}` }], "ticked again");
  assert.deepEqual(snapshot(db.find("review_schedule", { user_id: S60 })), reviews, "spaced review never restarted");

  await checklist.setD60Check(`formula:${F1}`, false);
  await checklist.setD60Check(`formula:${F1}`, true);
  await checklist.setD60Check(`formula:${F1}`, true);
  assert.equal(checksOf(S60).length, 1, "manual ticking twice leaves one row");
});

// ── 6. MemoreCards ─────────────────────────────────────────────────────────────────────────────────────────────────

test("MemoreCards, 60D-only: finishing a theme enrols it in the review (3 days) AND ticks its activity, once", async () => {
  reset();
  cycleOf.set(S60, 7);
  db.seed("user_cohort_memberships", [{ user_id: S60, access_level: "medhelp_60d", cohort_id: 7, cohort: { test_date: addDaysKey(today, 40) } }]);
  await study.enrollMemorecardReread(RU1, 7);
  const row = scheduleRowOf(S60, "memorecard", RU1)!;
  assert.equal(row.repetitions, 1);
  assert.equal(row.interval_days, 3);
  assert.equal(row.due_date, addDaysKey(today, 3));
  assert.deepEqual(snapshot(checksOf(S60)), [{ user_id: S60, cycle_cohort_id: 7, item_key: `memore:${RU1}` }]);
  assert.deepEqual(revalidated, ["/app/medhelp-60d"]);
});

test("MemoreCards, 60D-only: studying the theme again changes neither the schedule (not due) nor the tick count; an unticked theme is ticked again", async () => {
  reset();
  db.seed("user_cohort_memberships", [{ user_id: S60, access_level: "medhelp_60d", cohort_id: 5, cohort: { test_date: addDaysKey(today, 40) } }]);
  await study.enrollMemorecardReread(RU1, 7);
  const first = snapshot(db.find("review_schedule", { user_id: S60 }));
  await study.enrollMemorecardReread(RU1, 7); // a second pass the same day
  await Promise.all([study.enrollMemorecardReread(RU1, 7), study.enrollMemorecardReread(RU1, 7)]);
  assert.deepEqual(snapshot(db.find("review_schedule", { user_id: S60 })), first, "an early re-read leaves the schedule as it was");
  assert.equal(db.find("review_schedule", { user_id: S60 }).length, 1);
  assert.equal(checksOf(S60).length, 1, "no duplicate tick");

  await checklist.setD60Check(`memore:${RU1}`, false);
  assert.equal(checksOf(S60).length, 0);
  await study.enrollMemorecardReread(RU1, 7);
  assert.equal(checksOf(S60).length, 1, "a new completion of the theme ticks it again");
  assert.deepEqual(snapshot(db.find("review_schedule", { user_id: S60 })), first, "…and the spaced review is not restarted");
});

test("MemoreCards, 60D-only: a theme without cards or outside the allow-list ticks nothing and enrols nothing", async () => {
  reset();
  await study.enrollMemorecardReread(RU_NO_CARDS, 7); // not in the allow-list (no cards)
  await study.enrollMemorecardReread(F1, 7); // a Fórmula page id is no deck
  assert.equal(db.log.length, 0, "nothing at all was written");
  allowed.add(`memorecard:${F1}`); // even if the allow-list wrongly said yes, a Fórmula page is not a MemoreCards theme
  await study.enrollMemorecardReread(F1, 7);
  assert.equal(checksOf(S60).length, 0);
});

test("MemoreCards, 60D-only: the ladder is 3 → 7 → 14 → 30 days, capped at the eve of the exam, in study and in review", async () => {
  assert.deepEqual([...MEMORECARD_REREAD_INTERVALS], [3, 7, 14, 30]);
  reset();
  db.seed("user_cohort_memberships", [{ user_id: S60, access_level: "medhelp_60d", cohort_id: 5, cohort: { test_date: addDaysKey(today, 90) } }]);
  await study.enrollMemorecardReread(RU1, 7);
  const seen = [scheduleRowOf(S60, "memorecard", RU1)!.interval_days];
  for (let i = 0; i < 3; i++) {
    db.find("review_schedule", { item_type: "memorecard", item_id: RU1 })[0].due_date = today;
    await review.concludeMemorecardReview(RU1);
    seen.push(scheduleRowOf(S60, "memorecard", RU1)!.interval_days);
  }
  assert.deepEqual(seen, [3, 7, 14, 30]);
  assert.equal(scheduleRowOf(S60, "memorecard", RU1)!.repetitions, 4);
  assert.equal(db.find("review_schedule", { user_id: S60 }).length, 1, "one row, one history");

  // an exam in 3 days: the 3-day step would land ON the exam day, so it moves to the eve (2 days ahead)
  reset();
  db.seed("user_cohort_memberships", [{ user_id: S60, access_level: "medhelp_60d", cohort_id: 5, cohort: { test_date: addDaysKey(today, 3) } }]);
  await study.enrollMemorecardReread(RU1, 7);
  assert.equal(scheduleRowOf(S60, "memorecard", RU1)!.due_date, addDaysKey(today, 2));
  assert.deepEqual(memorecardRereadDue(0, today, addDaysKey(today, 3)), { interval: 2, due: addDaysKey(today, 2) });
  // and the exam is read from the 60D-only enrollment's own turma (the NULL-level rows are ignored)
  reset();
  db.seed("user_cohort_memberships", [
    { user_id: S60, access_level: null, cohort_id: 1, cohort: { test_date: addDaysKey(today, 3) } },
    { user_id: S60, access_level: "medhelp_60d", cohort_id: 5, cohort: { test_date: addDaysKey(today, 90) } },
  ]);
  await study.enrollMemorecardReread(RU1, 7);
  assert.equal(scheduleRowOf(S60, "memorecard", RU1)!.due_date, addDaysKey(today, 3));
});

// ── 7. Regular and Revalida Plus students: not one thing changes ─────────────────────────────────────────────────────

for (const [label, user] of [["regular", REG], ["Revalida Plus", PLUS]] as const) {
  test(`${label} student (full scope): a Fórmula completion and a MemoreCards theme write exactly what they always wrote — no tick, no extra read`, async () => {
    reset("full", user);
    db.seed("user_cohort_memberships", [{ user_id: user, access_level: "completo", cohort_id: 2, cohort: { test_date: addDaysKey(today, 40) } }]);
    await lessons.recordLessonCompletion(lessonOf(F1), F1);
    assert.deepEqual(tablesWritten(), ["lesson_completions"], "one write, to the completion table only");
    assert.deepEqual(db.log.map((w) => [w.op, w.table, w.payload]), [["upsert", "lesson_completions", { user_id: user, lesson_id: lessonOf(F1), page_id: F1 }]]);
    await lessons.recordLessonCompletion(lessonOf(F1), F1);
    await study.enrollMemorecardReread(RU1, 7);
    assert.deepEqual(tablesWritten(), ["lesson_completions", "review_schedule"]);
    assert.equal(db.writesTo("medhelp60_checks").length, 0);
    assert.equal(checksOf(user).length, 0);
    assert.equal(cycleCalls, 0, "the 60D cycle is never read for them");
    assert.equal(adminCalls, 0, "not even the service-role client is created for the completion path");
    assert.deepEqual(allowListCalls, ["memorecard:" + RU1], "the Revisão guard asked its usual one question");
    assert.equal(scheduleRowOf(user, "memorecard", RU1)!.repetitions, 1);
    assert.equal(scheduleRowOf(user, "memorecard", RU1)!.interval_days, 3);
    // and their own manual checklist (a full student's 60D page) works exactly as before
    assert.deepEqual(await checklist.setD60Check(`formula:${F1}`, true), { ok: true });
    assert.equal(checksOf(user).length, 1);
  });
}

test("a viewer with no valid enrollment (scope none) and a signed-out visitor tick nothing", async () => {
  reset("none", REG);
  await lessons.recordLessonCompletion(lessonOf(F1), F1);
  await study.enrollMemorecardReread(RU1, 7);
  assert.equal(db.writesTo("medhelp60_checks").length, 0);
  reset("medhelp60", REG);
  signedIn = null;
  await lessons.recordLessonCompletion(lessonOf(F1), F1);
  await study.enrollMemorecardReread(RU1, 7);
  assert.equal(db.log.length, 0);
});

test("the regular path loads no 60D code: the sync is imported lazily, only behind the 60D-only branch", () => {
  const l = code("actions", "lesson-completions.ts");
  const r = code("actions", "review.ts");
  assert.doesNotMatch(l, /^import .*cronograma-sync/m);
  assert.doesNotMatch(r, /^import .*cronograma-sync/m);
  assert.match(l, /if \(limitedScope && !error\) \{\s*try \{\s*const \{ syncD60CompletionTick \} = await import\("@\/lib\/medhelp60\/cronograma-sync-server"\);/);
  assert.match(r, /if \(!dueReread && \(await getAccessScope\(\)\) === "medhelp60"\) \{\s*try \{\s*const \{ syncD60CompletionTick \} = await import\("@\/lib\/medhelp60\/cronograma-sync-server"\);/);
  // the pure decision imports no server module at all
  assert.doesNotMatch(code("lib", "medhelp60", "cronograma-sync.ts"), /from "(?!@\/lib\/access\/content-scope")/);
  // the manual checklist action and the schedule itself are untouched by this stage
  assert.doesNotMatch(src("actions", "medhelp60.ts"), /getAccessScope|cronograma-sync/);
});

// ── 8. The cronograma is exactly what it was ────────────────────────────────────────────────────────────────────────

test("cronograma: still eight weeks, no ninth week, no block for the remaining days, no 'Reta final' section", () => {
  const units: D60Unit[] = Array.from({ length: 20 }, (_, i) => ({
    topicId: i + 1, name: `Tema ${i}`, specialtyName: "X", frequency: 100 - i, tier: "A",
    formula: { pageId: 1000 + i, href: "/f" }, memore: { pageId: 2000 + i, href: "/m", cards: 4 },
  }));
  const c = buildCronograma({ examKey: addDaysKey(today, 60), units, simulados: [{ n: 1, title: "S1", href: "/s", questions: 100 }], settings: DEFAULT_D60_SETTINGS });
  assert.equal(D60_WEEKS, 8);
  assert.equal(c.weeks.length, 8);
  assert.equal(c.weeks[7].hasSimulado, false, "week 8 programmes no new simulado");
  assert.equal(c.lastDays.days, 4, "the four remaining days stay exactly that: days, no block");
  assert.ok(!("items" in c.lastDays), "the days after week 8 carry no item and no block");
  const everything = code("lib", "medhelp60", "cronograma.ts") + code("components", "content", "medhelp-60d-cronograma.tsx");
  assert.doesNotMatch(everything, /Reta final: revisão e pendências/i);
  // this stage does not touch the schedule's own files
  assert.doesNotMatch(src("lib", "medhelp60", "cronograma.ts"), /cronograma-sync|syncD60|Etapa 5/);
});

// ── 9. Section 5: the review of a 60D-only student ───────────────────────────────────────────────────────────────────

test("Fórmula 'Quero revisar' (60D-only): optional, can be unmarked, the current ladder and the history are kept", async () => {
  reset();
  db.seed("user_cohort_memberships", [{ user_id: S60, access_level: "medhelp_60d", cohort_id: 5, cohort: { test_date: addDaysKey(today, 40) } }]);
  // a page that is merely concluded is NOT in the review: only the box enrols it
  await lessons.recordLessonCompletion(lessonOf(F1), F1);
  assert.equal(scheduleRowOf(S60, "formula", F1), undefined, "'Concluir leitura' never enrols the page");
  assert.deepEqual(await study.setFormulaReviewChoice(F1, true), { ok: true, chosen: true });
  let row = scheduleRowOf(S60, "formula", F1)!;
  assert.equal(row.repetitions, 1);
  assert.equal(row.interval_days, 3);
  assert.equal(row.due_date, addDaysKey(today, 3));
  const enrolled = snapshot([row]);
  assert.deepEqual(await study.setFormulaReviewChoice(F1, true), { ok: true, chosen: true });
  assert.deepEqual(snapshot([scheduleRowOf(S60, "formula", F1)!]), enrolled, "ticking an enrolled page changes nothing");
  assert.deepEqual(await study.setFormulaReviewChoice(F1, false), { ok: true, chosen: false });
  row = scheduleRowOf(S60, "formula", F1)!;
  assert.equal(row.suspended, true, "unticked = suspended, the row (history) is kept");
  assert.equal(row.repetitions, 1);
  assert.equal(db.find("review_schedule", { user_id: S60 }).length, 1);
  // the ladder of a Fórmula re-read: 3 → 7 → 14 → 30, never moved to the eve
  await study.setFormulaReviewChoice(F1, true);
  const steps: number[] = [];
  for (let i = 0; i < 4; i++) {
    db.find("review_schedule", { item_type: "formula", item_id: F1 })[0].due_date = today;
    await review.concludeFormulaReview(F1);
    steps.push(Number(scheduleRowOf(S60, "formula", F1)!.interval_days));
  }
  assert.deepEqual(steps, [7, 14, 30, 30]);
  // outside the allow-list (a Resumo id, a page of the full preparation): refused, nothing written
  const before = db.log.length;
  assert.deepEqual(await study.setFormulaReviewChoice(RESUMO, true), { ok: false, reason: "invalid" });
  assert.equal(db.log.length, before);
});

test("Simulados 100Q (60D-only): only a WRONG question of a Simulado 100Q the student ticks enters; never the regular question bank", async () => {
  reset();
  db.seed("quiz_questions", [
    { id: 1, page: { view: "simulados", content_module_id: 1 } }, // a Simulado 100Q question
    { id: 2, page: { view: "simulados", content_module_id: 1 } },
    { id: 3, page: { view: "quiz", content_module_id: null } }, // the regular question bank
    { id: 4, page: { view: "simulados", content_module_id: null } }, // an ordinary simulado
  ]);
  db.seed("quiz_attempts", [
    { user_id: S60, question_id: 1, is_correct: false, created_at: "2026-12-07T10:00:00Z" },
    { user_id: S60, question_id: 2, is_correct: true, created_at: "2026-12-07T10:00:00Z" },
    { user_id: S60, question_id: 3, is_correct: false, created_at: "2026-12-07T10:00:00Z" },
    { user_id: S60, question_id: 4, is_correct: false, created_at: "2026-12-07T10:00:00Z" },
  ]);
  for (const id of [1, 2]) allowed.add(`quiz_question:${id}`); // the database allow-list: only questions of a Simulado 100Q
  assert.deepEqual(await study.setSimuladoQuestionReviewChoice(1, true), { ok: true, chosen: true });
  assert.equal(scheduleRowOf(S60, "quiz_question", 1)!.due_date, addDaysKey(today, 1), "back the next day");
  assert.deepEqual(await study.setSimuladoQuestionReviewChoice(2, true), { ok: false, reason: "not_wrong" }, "a right answer cannot be selected");
  assert.deepEqual(await study.setSimuladoQuestionReviewChoice(3, true), { ok: false, reason: "invalid" }, "the regular bank stays closed");
  assert.deepEqual(await study.setSimuladoQuestionReviewChoice(4, true), { ok: false, reason: "invalid" }, "an ordinary simulado stays closed");
  assert.equal(db.find("review_schedule", { user_id: S60 }).length, 1);
  // untick = suspended, and an answer alone never enrols a question
  assert.deepEqual(await study.setSimuladoQuestionReviewChoice(1, false), { ok: true, chosen: false });
  assert.equal(scheduleRowOf(S60, "quiz_question", 1)!.suspended, true);
  assert.equal(await study.gradeReviewItem("quiz_question", 2, "incorrect", 3), false, "an answer never enrols a question by itself (60D-only)");
  assert.equal(scheduleRowOf(S60, "quiz_question", 2), undefined);
});

test("AudioCards never enter the review and are never a schedule item", () => {
  const audio = { slug: "ic-audiocards", status: "publish", view: "audiocards", content_module_id: null as number | null };
  const audioInModule = { ...audio, content_module_id: 1 };
  for (const type of ["formula", "memorecard", "quiz_question", "flashcard", "audiocard", "lesson"])
    for (const page of [audio, audioInModule])
      assert.equal(isMedhelp60ReviewItemAllowed({ itemType: type, page, hasCards: true }), false, `${type} / ${page.content_module_id}`);
  // nothing that serves AudioCards writes the review, and no schedule key exists for them
  assert.doesNotMatch(code("lib", "audiocards", "discovery.ts"), /from\("review_schedule"\)|review_schedule["']\)/);
  assert.equal(d60SyncKey("formula", { id: 1, view: "audiocards", type: "plain-content", slug: "x", status: "publish" }), null);
  assert.equal(d60SyncKey("memore", { id: 1, view: "audiocards", type: "plain-content", slug: "x", status: "publish" }), null);
  assert.doesNotMatch(code("lib", "medhelp60", "cronograma.ts"), /audiocard/i, "AudioCards are not in the cronograma");
});

test("counters, badge, sessions and stats of a 60D-only student are computed from the allowed rows only (never 'everything except')", () => {
  const row = (o: Partial<ScheduleRow>): ScheduleRow => ({
    item_type: "quiz_question", item_id: 1, specialty_id: null, ease_factor: 2.5, interval_days: 1, repetitions: 0,
    lapses: 0, due_date: today, last_reviewed_at: null, suspended: false, ...o,
  });
  // the rows handed to the pure counters are what medhelp60_review_schedule_rows returns: no flashcards, no ordinary questions
  const allowedRows = [row({ item_id: 1 }), row({ item_type: "memorecard", item_id: 2, repetitions: 1, interval_days: 3 }), row({ item_type: "formula", item_id: 3, repetitions: 2, interval_days: 7, due_date: addDaysKey(today, 5) })];
  assert.deepEqual(reviewCountsFrom(allowedRows, today), { dueTotal: 2, dueFlashcards: 0, dueQuiz: 1, wrongTotal: 1 });
  assert.deepEqual(reviewStatsFrom(allowedRows, today).scheduled, 3);
  assert.deepEqual(rereadRowsFrom(allowedRows, "memorecard", today), [{ item_id: 2, due_date: today }]);
  assert.deepEqual(rereadRowsFrom(allowedRows, "formula", today), [], "a Fórmula re-read not yet due is not listed");
  // every reader of review_schedule in the queries branches on the viewer's scope BEFORE reading the table
  const q = src("lib", "review", "queries.ts");
  const fns = [...q.matchAll(/^export async function (\w+)\(/gm)].map((m) => m[1]);
  const readers = fns.filter((f) => /from\("review_schedule"\)/.test(fnBody(q, f)));
  assert.ok(readers.length >= 8, `${readers.length} readers found`);
  for (const f of readers) assert.match(fnBody(q, f), /reviewScopeFor\(userId\)/, `${f} narrows a 60D-only viewer`);
  // the 60D-only branch of every counter reads the allow-list function, never the table directly
  assert.equal((q.match(/loadAllowedScheduleRows\(/g) ?? []).length >= 7, true);
});

test("the recent review flows are not touched by this stage (modes, finish, back, next, counters, sequence, history)", () => {
  // The files of those flows contain no trace of the sync, and the study/review mode rules are the published ones.
  for (const f of [
    ["components", "content", "review-mode.tsx"],
    ["components", "content", "formula-review-footer.tsx"],
    ["components", "content", "memorecards-viewer.tsx"],
    ["lib", "review", "review-mode.ts"],
    ["lib", "review", "queries.ts"],
    ["lib", "review", "memorecard-reread.ts"],
    ["actions", "review-mode.ts"],
  ])
    assert.doesNotMatch(code(...f), /cronograma-sync|syncD60|medhelp60_checks|cycle_cohort_id/, f.join("/"));
  // the study viewer still enrols a theme at its last card only outside the review mode
  assert.match(code("components", "content", "memorecards-viewer.tsx"), /enrollMemorecardReread\(theme\.pageId, specialty\.id\)/);
  // no second algorithm and no second history: the sync writes ONE table, and it is the checklist
  const sync = code("lib", "medhelp60", "cronograma-sync-server.ts");
  assert.deepEqual([...sync.matchAll(/from\("(\w+)"\)/g)].map((m) => m[1]).sort(), ["medhelp60_checks", "pages"]);
});

test("this stage needs no schema change: the table, its key, its grants and its policies are the ones the manual tick already uses", () => {
  const cronogramaPatch = root("schema-patch-medhelp60-cronograma.sql");
  assert.match(cronogramaPatch, /GRANT SELECT, INSERT, DELETE ON medhelp60_checks TO authenticated/);
  assert.match(cronogramaPatch, /medhelp60_checks_insert_own[\s\S]*WITH CHECK \(user_id = auth\.uid\(\)\)/);
  assert.match(root("schema-patch-medhelp60-ciclos.sql"), /ADD PRIMARY KEY \(user_id, cycle_cohort_id, item_key\)/);
  const files = readdirSync(path.join(process.cwd(), "..")).filter((f) => /^schema-patch-60d-etapa5/.test(f));
  assert.deepEqual(files, [], "no Etapa 5 patch exists (nothing to apply anywhere)");
});
