import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { recordedSimulados, VERSAO_ANTERIOR, type RecordedSimulado } from "@/lib/medhelp60/cycle-shared";

// Karina 2026-11-27: she updates the MedHelp 60D between the two cycles of a Revalida Plus student
// (edits, adds, removes or wholly replaces Simulados 100Q) and the first cycle's history must not
// move. Database side: scripts/medhelp60-atualizacao-cenarios.js (18 scenarios).

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const row = (over: Partial<RecordedSimulado>): RecordedSimulado => ({
  simulado_number: 3,
  title: "Simulado 3",
  total_questions: 100,
  answered: 100,
  correct: 78,
  first_answer_at: "2027-08-01T12:00:00.000Z",
  frozen_at: null,
  ...over,
});

test("the previous cycle shows the numbers that were recorded, in the simulado's order", () => {
  const out = recordedSimulados([
    row({ simulado_number: 5, title: "Simulado 5", answered: 40, correct: 30 }),
    row({}),
  ]);
  assert.deepEqual(out, [
    { title: "Simulado 3", answered: 100, correct: 78, total: 100 },
    { title: "Simulado 5", answered: 40, correct: 30, total: 100 },
  ]);
});

test("a simulado replaced afterwards keeps its old result, named as the previous version, before the new one", () => {
  const out = recordedSimulados([
    row({ total_questions: 120, answered: 10, correct: 9, first_answer_at: "2027-09-01T12:00:00.000Z" }),
    row({ frozen_at: "2027-08-20T00:00:00.000Z" }),
  ]);
  assert.equal(out[0].title, `Simulado 3 (${VERSAO_ANTERIOR})`);
  assert.deepEqual([out[0].answered, out[0].correct, out[0].total], [100, 78, 100]);
  assert.deepEqual(out[1], { title: "Simulado 3", answered: 10, correct: 9, total: 120 });
});

test("the previous-cycle record is read from what was recorded, never recalculated from today's questions", () => {
  const src = read("src/lib/medhelp60/cycle.ts");
  assert.match(src, /medhelp60_simulado_results/);
  assert.doesNotMatch(src, /quiz_page_question_counts/);
  assert.doesNotMatch(src, /from\("quiz_attempts"\)/);
});

test("every Simulado 100Q answer writes the student's result down for the current cycle", () => {
  const src = read("src/app/api/quiz-attempt/route.ts");
  assert.match(src, /medhelp60_record_simulado_result/);
  assert.match(src, /p_since: cycle\.startedAt/);
});

test("no application code deletes a question or an answer directly", () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name)) {
        const src = readFileSync(full, "utf8");
        if (/from\("quiz_(questions|attempts)"\)\s*\.delete\(/.test(src)) offenders.push(full);
      }
    }
  };
  walk(join(root, "src"));
  assert.deepEqual(offenders, []);
  assert.match(read("src/actions/admin.ts"), /archive_or_delete_quiz_questions/);
});

test("the database refuses to lose answers: archive function, two guards and the per-cycle record", () => {
  const sql = readFileSync(join(root, "..", "schema-patch-questoes-arquivo-historico-60d.sql"), "utf8");
  assert.match(sql, /CREATE TRIGGER quiz_questions_refuse_answered_delete/);
  assert.match(sql, /CREATE TRIGGER pages_refuse_answered_delete/);
  assert.match(sql, /UPDATE quiz_attempts SET page_id = v_arch/);
  assert.match(sql, /SET suspended = true/);
  assert.match(sql, /WHERE frozen_at IS NULL/);
  assert.doesNotMatch(sql, /DELETE FROM quiz_attempts/i);
});
