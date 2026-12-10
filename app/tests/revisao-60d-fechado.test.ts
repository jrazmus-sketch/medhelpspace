/**
 * Karina 2026-12-09 ("URGENTE — Possível falha de permissões na Revisão — Revalida 2027.1"): the Revisão offers a
 * MedHelp 60D item (MemoreCards re-read, Fórmula MedHelp re-read, a Simulado 100Q question chosen for review) only while
 * the MedHelp 60D is open for whoever is viewing — the member's own turma, or the turma an admin previews with
 * "Visualizando como". Nothing is deleted: the rows stay and come back when the 60D opens.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");

test("the gate is the same answer the 60D pages use (get60dAccess: own turma, or the previewed turma)", () => {
  const g = src("lib/review/d60-review-gate.ts");
  assert.match(g, /export const d60ClosedForViewer = cache\(async \(\): Promise<boolean> => !\(await get60dAccess\(\)\)\.unlocked\);/);
  // 60D questions = questions on a page of the 60D module, read in pages (no 1000-row cap) and looked up in chunks.
  assert.match(g, /\.eq\("page\.content_module_id", MEDHELP_60D_MODULE_ID\)/);
  assert.match(g, /if \(!\(await d60ClosedForViewer\(\)\)\) return \[\];/);
  assert.match(g, /const CHUNK = 200;/);
  // Read-only: the gate never writes.
  assert.doesNotMatch(g, /\.(insert|update|upsert|delete)\(/);
});

test("both re-read lists are empty while the 60D is closed for the viewer", () => {
  const q = src("lib/review/queries.ts");
  assert.equal((q.match(/if \(await d60ClosedForViewer\(\)\) return \[\];/g) ?? []).length, 2, "MemoreCards + Fórmula");
});

test("counts, session, badge and Pontos fracos leave the 60D items out while it is closed", () => {
  const q = src("lib/review/queries.ts");
  // MemoreCards out of the Revalida types while closed.
  assert.match(q, /REVALIDA_REVIEW_TYPES\.filter\(\(t\) => t !== "memorecard"\)/);
  // Hub counters: the closed-60D questions are subtracted.
  assert.match(q, /dueTotal: Math\.max\(0, \(dueTotal \?\? 0\) - hiddenDue\)/);
  assert.match(q, /dueQuiz: Math\.max\(0, \(dueQuiz \?\? 0\) - hiddenDue\)/);
  assert.match(q, /wrongTotal: Math\.max\(0, \(wrongTotal \?\? 0\) - hiddenWrong\)/);
  // Session: reads past the hidden rows, filters them, keeps the limit.
  assert.match(q, /q\.limit\(limit \+ hiddenIds\.size\)/);
  assert.match(q, /!\(r\.item_type === "quiz_question" && hiddenIds\.has\(Number\(r\.item_id\)\)\)/);
  // Badge: nothing of the 60D while closed.
  assert.match(q, /if \(paused \|\| closed\) return base;/);
  // Pontos fracos: same exclusions while closed, unchanged when open.
  assert.match(q, /if \(closed\) q = q\.neq\("item_type", "memorecard"\)\.neq\("item_type", "formula"\);/);
});

test("a due-date check matches the database's date comparison", () => {
  const q = src("lib/review/queries.ts");
  assert.match(q, /return !!dueDate && String\(dueDate\)\.slice\(0, 10\) <= today;/);
});

test("the 60D-only student's Revisão (allow-list) is untouched", () => {
  const q = src("lib/review/queries.ts");
  assert.match(q, /return reviewCountsFrom\(await loadAllowedScheduleRows\(userId\), today\);/);
  assert.match(q, /sched = sessionRowsFrom\(await loadAllowedScheduleRows\(userId\), mode === "wrong" \? "wrong" : "due", today, limit\);/);
});
