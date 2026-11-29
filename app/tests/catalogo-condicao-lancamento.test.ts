import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  canReactivate, launchProblems, launchState,
  type LaunchCondition, type LaunchInput, type LaunchTurma,
} from "@/lib/catalog/launch-conditions";

// Revalida Plus, etapa 4, part 4: the launch condition (cohort_promotions) managed from the admin.
// What a buyer was SOLD is never rewritten: a condition with a purchase keeps its two turmas and
// can only be ended.

const turmas: LaunchTurma[] = [
  { id: 2, name: "Revalida 2027.1", active: true, archived_at: null, test_date: "2027-04-11" },
  { id: 4, name: "Revalida 2027.2", active: true, archived_at: null, test_date: "2027-09-12" },
  { id: 5, name: "Antiga", active: false, archived_at: null, test_date: "2026-09-13" },
  { id: 6, name: "Arquivada", active: true, archived_at: "2026-12-01T00:00:00Z", test_date: "2028-04-01" },
];
const input = (over: Partial<LaunchInput> = {}): LaunchInput => ({
  cohort_id: 2, rollover_to_cohort_id: 4, starts_at: "2027-01-05T03:00:00.000Z", ends_at: "2027-01-21T03:00:00.000Z",
  blocks_coupons: true, notes: "", ...over,
});
const cond = (over: Partial<LaunchCondition> = {}): LaunchCondition => ({
  id: 1, cohort_id: 2, rollover_to_cohort_id: 4, starts_at: "2026-09-22T03:00:00.000Z", ends_at: "2026-10-12T03:00:00.000Z",
  blocks_coupons: true, active: true, notes: null, ...over,
});

test("a valid condition has no problem", () => {
  assert.deepEqual(launchProblems(input(), turmas, [cond()], null, false), []);
});

test("the window, the turmas and the direction of the move are checked", () => {
  const p = (over: Partial<LaunchInput>) => launchProblems(input(over), turmas, [], null, false);
  assert.deepEqual(p({ ends_at: "2027-01-05T03:00:00.000Z" }), ["WINDOW"]);
  assert.deepEqual(p({ starts_at: null }), ["WINDOW"]);
  assert.ok(p({ rollover_to_cohort_id: 2 }).includes("SAME_TURMA"));
  assert.deepEqual(p({ cohort_id: 5 }), ["TURMA_NOT_LIVE"]);
  assert.deepEqual(p({ rollover_to_cohort_id: 6 }), ["DESTINATION_NOT_LIVE"]);
  assert.deepEqual(p({ cohort_id: 4, rollover_to_cohort_id: 2 }), ["DESTINATION_NOT_LATER"], "a buyer is only ever moved forward");
});

test("one condition at a time per turma; an ended one does not count", () => {
  const running = cond({ id: 7, starts_at: "2027-01-10T03:00:00.000Z", ends_at: "2027-01-15T03:00:00.000Z" });
  assert.deepEqual(launchProblems(input(), turmas, [running], null, false), ["OVERLAP"]);
  assert.deepEqual(launchProblems(input(), turmas, [{ ...running, active: false }], null, false), []);
  assert.deepEqual(launchProblems(input(), turmas, [{ ...running, cohort_id: 4, rollover_to_cohort_id: 2 }], null, false), [], "another turma's condition is no overlap");
  // editing a condition does not collide with itself; ends are exclusive
  assert.deepEqual(launchProblems(input(), turmas, [running], running, false), []);
  assert.deepEqual(launchProblems(input({ starts_at: "2027-01-15T03:00:00.000Z" }), turmas, [running], null, false), []);
});

test("once somebody bought, the two turmas are fixed — the period can still change", () => {
  const sold = cond();
  assert.deepEqual(launchProblems(input({ rollover_to_cohort_id: 6 }), turmas, [sold], sold, true).sort(), ["DESTINATION_NOT_LIVE", "TURMAS_LOCKED"]);
  assert.deepEqual(launchProblems(input(), turmas, [sold], sold, true), []);
  assert.deepEqual(launchProblems(input({ cohort_id: 4, rollover_to_cohort_id: 2 }), turmas, [sold], sold, false), ["DESTINATION_NOT_LATER"], "not sold: the turmas may change (the other rules still apply)");
});

test("the state shown follows the switch and the clock", () => {
  const c = cond({ starts_at: "2027-01-05T03:00:00.000Z", ends_at: "2027-01-21T03:00:00.000Z" });
  assert.equal(launchState(c, Date.parse("2027-01-01T00:00:00Z")), "scheduled");
  assert.equal(launchState(c, Date.parse("2027-01-10T00:00:00Z")), "running");
  assert.equal(launchState(c, Date.parse("2027-01-21T03:00:00Z")), "over");
  assert.equal(launchState({ ...c, active: false }, Date.parse("2027-01-10T00:00:00Z")), "ended");
  assert.equal(canReactivate({ ...c, active: false }, [cond({ id: 9, starts_at: "2027-01-08T03:00:00.000Z", ends_at: "2027-01-09T03:00:00.000Z" })]), false);
  assert.equal(canReactivate({ ...c, active: false }, [cond({ id: 9 })]), true);
});

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");

test("the actions: billing roles, returned outcomes, audited, and a sold condition is never deleted", () => {
  const a = src("actions/launch-conditions-admin.ts");
  assert.match(a, /const ROLES = \["super_admin", "billing_admin"\];/);
  assert.equal((a.match(/const me = await billing\(\);\s+if \(!me\) return \{ ok: false, error: "UNAUTHORIZED" \};/g) ?? []).length, 3);
  assert.match(a, /if \(await isSold\(me\.admin, id\)\) return \{ ok: false, error: "IN_USE" \};/);
  assert.match(a, /if \(o\.error \|\| m\.error\) return true;/, "an unreadable count is treated as sold");
  for (const action of ["launch_condition_create", "launch_condition_update", "launch_condition_end", "launch_condition_reactivate", "launch_condition_delete"]) assert.ok(a.includes(action), action);
  // "use server": only async functions are exported
  const exports = [...a.matchAll(/^export\s+(.*)$/gm)].map((m) => m[1]);
  assert.ok(exports.length === 3 && exports.every((e) => e.startsWith("async function ")), exports.join(" | "));
  const b = src("actions/benefits-admin.ts");
  assert.ok([...b.matchAll(/^export\s+(.*)$/gm)].every((m) => m[1].startsWith("async function ")));
});

test("every text of the screen exists in both admin languages", () => {
  const keys = (o: unknown, prefix = ""): string[] =>
    o && typeof o === "object" ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => keys(v, `${prefix}${k}.`)) : [prefix.slice(0, -1)];
  const pt = JSON.parse(src("locales/admin/pt-BR.json")).catalog;
  const en = JSON.parse(src("locales/admin/en.json")).catalog;
  assert.deepEqual(keys(pt.launch).sort(), keys(en.launch).sort());
  const all = new Set(keys({ catalog: pt }));
  const used = [...src("app/admin/produtos/condicoes/condicoes-client.tsx").matchAll(/t\("(catalog\.[\w.]+)"/g)].map((m) => m[1]);
  for (const k of used) assert.ok(all.has(k) || all.has(`${k}_one`), `missing admin text ${k}`);
  for (const group of ["state", "problems", "errors"]) assert.ok(Object.keys(pt.launch[group]).length > 0);
});
