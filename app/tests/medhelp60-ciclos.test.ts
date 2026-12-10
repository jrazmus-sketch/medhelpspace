/**
 * Revalida Plus, etapa 3 (Karina 2026-11-25 §7): the MedHelp 60D once per edition.
 *   1. the cycle is the turma the student is on; a student who never passed is in a first cycle;
 *   2. after the passage the checklist is read and written under the NEW turma — it starts blank,
 *      and the first cycle's ticks are never touched;
 *   3. the Simulados 100Q count only the answers of the current cycle; the first cycle's results
 *      are kept and shown as history;
 *   4. the 60D re-reads (Fórmula, MemoreCards) wait while the 60D is closed between the two cycles;
 *   5. nothing is deleted by the patch.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  pickCycle, inCurrentCycle, summarizeAttempts, checklistCounts, recordedChecklist,
  type CycleMembership, type AttemptRow,
} from "@/lib/medhelp60/cycle-shared";

const NOW = "2027-10-01T12:00:00Z";
const m = (o: Partial<CycleMembership> & { cohortId: number }): CycleMembership => ({
  cohortName: `T${o.cohortId}`, startsAt: "2026-08-01T00:00:00Z", endsAt: "2028-05-01T00:00:00Z",
  rolledOverAt: null, rolledOverFromCohortId: null, ...o,
});

test("the cycle is the turma the student is on; no passage = first cycle", () => {
  const c = pickCycle([m({ cohortId: 4 })], NOW);
  assert.deepEqual(c, { cohortId: 4, cohortName: "T4", startedAt: null, previous: null });
  // staff without a turma
  assert.deepEqual(pickCycle([], NOW), { cohortId: 0, cohortName: "", startedAt: null, previous: null });
});

test("after the passage: a NEW cycle that began at the passage, with the first one behind it", () => {
  const c = pickCycle([m({ cohortId: 7, rolledOverAt: "2027-09-20T03:00:00Z", rolledOverFromCohortId: 4 })], NOW);
  assert.equal(c.cohortId, 7);
  assert.equal(c.startedAt, "2027-09-20T03:00:00Z");
  assert.deepEqual(c.previous, { cohortId: 4, cohortName: "", endedAt: "2027-09-20T03:00:00Z" });
  assert.equal(inCurrentCycle(c, "2027-09-19T23:00:00Z"), false, "an answer of the first cycle");
  assert.equal(inCurrentCycle(c, "2027-09-20T03:00:00Z"), true);
  assert.equal(inCurrentCycle({ startedAt: null }, "2020-01-01T00:00:00Z"), true, "first cycle: everything counts");
});

test("with two memberships the open one decides (same choice as every other 60D screen)", () => {
  const closed = m({ cohortId: 1, endsAt: "2026-09-01T00:00:00Z" });
  assert.equal(pickCycle([closed, m({ cohortId: 4 })], NOW).cohortId, 4);
  assert.equal(pickCycle([closed], NOW).cohortId, 1, "only a closed one: it is still the student's turma");
});

test("Simulados 100Q: the second cycle starts blank and the first cycle's result is kept", () => {
  const passage = "2027-09-20T03:00:00Z";
  const a = (q: number, ok: boolean, at: string, page = 900): AttemptRow => ({ page_id: page, question_id: q, is_correct: ok, created_at: at });
  const attempts = [
    a(1, false, "2027-08-01T10:00:00Z"), a(1, true, "2027-08-02T10:00:00Z"), // retried in the first cycle: latest counts
    a(2, true, "2027-08-01T10:05:00Z"), a(3, false, "2027-08-01T10:10:00Z"),
    a(1, false, "2027-12-01T10:00:00Z"),                                       // second cycle
    a(9, true, "2027-08-01T10:00:00Z", 901),
  ];
  const first = summarizeAttempts(attempts, null, passage);
  assert.deepEqual(first.get(900), { answered: 3, correct: 2 });
  assert.deepEqual(first.get(901), { answered: 1, correct: 1 });
  const second = summarizeAttempts(attempts, passage, null);
  assert.deepEqual(second.get(900), { answered: 1, correct: 0 });
  assert.equal(second.get(901), undefined, "not answered again: blank");
  // the first cycle's numbers do not move when the student answers again later
  assert.deepEqual(summarizeAttempts([...attempts, a(3, true, "2028-01-01T00:00:00Z")], null, passage).get(900), { answered: 3, correct: 2 });
});

test("checklist history counts each kind once", () => {
  assert.deepEqual(
    checklistCounts(["formula:10", "formula:11", "memore:20", "sim:1", "sim-correcao:1", "sim:3"]),
    { formula: 2, memore: 1, simulados: 2, correcoes: 1, total: 6 },
  );
});

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");

test("the checklist is read and written under the current cycle, decided on the server", () => {
  const loader = src("lib/medhelp60/cronograma-server.ts");
  assert.match(loader, /from\("medhelp60_checks"\)\.select\("item_key"\)\.eq\("user_id", userId\)\.eq\("cycle_cohort_id", cycle\.cohortId\)/);
  const action = src("actions/medhelp60.ts");
  assert.match(action, /const cycleCohortId = \(await getD60Cycle\(user\.id\)\)\.cohortId/);
  assert.match(action, /onConflict: "user_id,cycle_cohort_id,item_key"/);
  assert.match(action, /\.delete\(\)\s*\.eq\("user_id", user\.id\)\s*\.eq\("cycle_cohort_id", cycleCohortId\)\s*\.eq\("item_key", itemKey\)/);
  // no other code writes the table
  assert.doesNotMatch(src("lib/medhelp60/cycle.ts"), /medhelp60_checks"\)\.(insert|upsert|update|delete)/);
});

test("the 100Q cards count the current cycle; the 60D page shows the previous cycle's record", () => {
  assert.match(src("components/content/simulados-100q-grid.tsx"), /loadQuizStats\(rows\.map\(\(r\) => r\.id\), \{ since: cycle\?\.startedAt \?\? null \}\)/);
  assert.match(src("components/content/blurb-nav-hub-renderer.tsx"), /\.gte\("created_at", opts\.since \?\? "1970-01-01T00:00:00Z"\)/);
  const page = src("app/app/medhelp-60d/page.tsx");
  assert.match(page, /previousCycle && <Medhelp60PreviousCycle history=\{previousCycle\} \/>/);
  const block = src("components/content/medhelp-60d-previous-cycle.tsx");
  assert.match(block, /O ciclo atual\s+começa em branco e não altera estes números\./);
});

test("the 60D re-reads wait between the two cycles — for a student who passed, and nobody else", () => {
  const cycle = src("lib/medhelp60/cycle.ts");
  assert.match(cycle, /if \(!cycle\.previous \|\| cycle\.cohortId === 0\) return false;/);
  const q = src("lib/review/queries.ts");
  assert.equal((q.match(/d60RereadsPaused\(userId, admin\)/g) ?? []).length, 4, "badge count (full student), badge count (60D-only student), MemoreCards list, Fórmula list");
  assert.match(q, /if \(paused \|\| closed\) return base;/); // closed: the 60D closed for the viewer (Karina 2026-12-09)
});

test("the patch files existing ticks under their turma and deletes nothing", () => {
  const sql = readFileSync(path.join(process.cwd(), "..", "schema-patch-medhelp60-ciclos.sql"), "utf8");
  assert.match(sql, /ADD COLUMN IF NOT EXISTS cycle_cohort_id smallint NOT NULL DEFAULT 0/);
  assert.match(sql, /k\.checked_at < m\.rolled_over_at THEN m\.rolled_over_from_cohort_id\s+ELSE m\.cohort_id END/);
  assert.match(sql, /ADD PRIMARY KEY \(user_id, cycle_cohort_id, item_key\)/);
  assert.doesNotMatch(sql, /DELETE FROM|DROP TABLE|DROP COLUMN/);
});

// ── "X de Y itens" of a finished cycle (Karina 2026-11-28, 17h14) ─────────────────────────────────
import { buildCronograma, d60TickableKeys, DEFAULT_D60_SETTINGS } from "@/lib/medhelp60/cronograma";

test("the record of a finished cycle shows ticked AND total, exactly as consolidated", () => {
  const r = recordedChecklist({
    formula_ticked: 40, formula_total: 180, memore_ticked: 12, memore_total: 150,
    simulados_ticked: 3, simulados_total: 7, correcoes_ticked: 2, correcoes_total: 7,
  });
  assert.deepEqual(r.checklist, { formula: 40, memore: 12, simulados: 3, correcoes: 2, total: 57 });
  assert.deepEqual(r.checklistTotals, { formula: 180, memore: 150, simulados: 7, correcoes: 7, total: 344 });
});

test("the items of the edition are the ones a student can tick: a material not delivered is not counted", () => {
  const c = buildCronograma({
    examKey: "2027-09-12",
    units: [
      { topicId: 1, name: "A", specialtyName: "X", frequency: 5, tier: "A", formula: { pageId: 10, href: "/a" }, memore: { pageId: 20, href: "/m", cards: 4 } },
      { topicId: 2, name: "B", specialtyName: "X", frequency: 3, tier: "B", formula: { pageId: 11, href: "/b" }, memore: null },
    ],
    simulados: [
      { n: 1, title: "Simulado 1", href: "/s1", questions: 0 },
      { n: 2, title: "Simulado 2", href: "/s2", questions: 0 },
      { n: 3, title: "Simulado 3", href: "/s3", questions: 100 },
    ],
    settings: DEFAULT_D60_SETTINGS,
  });
  assert.deepEqual(d60TickableKeys(c), ["formula:10", "formula:11", "memore:20", "sim-correcao:3", "sim:3"]);
});

test("the totals are consolidated by the database at the passage and only read afterwards", () => {
  const patch = readFileSync(path.join(process.cwd(), "..", "schema-patch-medhelp60-totais-ciclo.sql"), "utf8");
  assert.match(patch, /AFTER UPDATE OF rolled_over_at ON public\.user_cohort_memberships/);
  assert.match(patch, /ON CONFLICT \(user_id, cycle_cohort_id\) DO NOTHING/, "a consolidated row is never rewritten");
  assert.match(patch, /EXCEPTION WHEN OTHERS/, "the record can never stop a passage");
  // the app only WRITES the list of today's items; it never writes the consolidated totals
  const all = ["lib/medhelp60/cycle.ts", "lib/medhelp60/cronograma-server.ts", "actions/medhelp60.ts", "app/api/cron/promotion-rollovers/route.ts"].map(src).join(" ");
  assert.doesNotMatch(all, /from\("medhelp60_cycle_totals"\)\s*\.(insert|upsert|update|delete)/);
  assert.match(src("lib/medhelp60/cycle.ts"), /from\("medhelp60_cycle_totals"\)/);
  assert.match(src("app/api/cron/promotion-rollovers/route.ts"), /refreshD60EditionItems\(admin\)[\s\S]*apply_promotion_rollovers/, "today's items are written down before the passages run");
  const card = src("components/content/medhelp-60d-previous-cycle.tsx");
  assert.match(card, /de \$\{t\.total\}/);
});
