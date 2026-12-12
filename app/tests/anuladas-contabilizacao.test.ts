// Questões anuladas pelo Inep — counting rule (Karina 2026-12-11, message 1a26770f767ffb01, answer 2 SIM). Test
// environment only. An answer to an annulled question is recorded (the activity counts, "studied") but is neither a
// hit nor a miss: out of every percentage's denominator, never a "wrong question", never a Revisão. Answers recorded
// before the rule keep their verdicts. The database side (trigger, constraints, Revisão holds, 60D results, rollback)
// is covered by scripts/anuladas-contabilizacao-cenarios.js.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { formatPctBR, isScored, ratioOfValid, scoreCounts } from "@/lib/quiz/annulled";
import { buildPageProgress, isPageMastered, validAnswered } from "@/lib/study-plan/derive";
import { runProgress } from "@/lib/study-plan/simulado";

const SRC = path.join(process.cwd(), "src");
const src = (...p: string[]) => readFileSync(path.join(SRC, ...p), "utf8").split("\r\n").join("\n");

test("her example: 10 answered, 1 annulled, 7 right, 2 wrong → 7/9 = 77,8%", () => {
  const rows = [
    ...Array.from({ length: 7 }, () => ({ is_correct: true })),
    ...Array.from({ length: 2 }, () => ({ is_correct: false })),
    { is_correct: null },
  ];
  assert.deepEqual(scoreCounts(rows), { studied: 10, valid: 9, correct: 7, wrong: 2, annulled: 1 });
  assert.equal(formatPctBR(7, 9), "77,8%");
  assert.equal(formatPctBR(7, 10), "70%");
  assert.equal(formatPctBR(9, 9), "100%");
  assert.equal(isScored({ is_correct: null }), false);
  assert.equal(isScored({ is_correct: false }), true);
});

test("a session with only annulled questions has no percentage (never 0% or 100%)", () => {
  const c = scoreCounts([{ is_correct: null }, { is_correct: null }]);
  assert.deepEqual(c, { studied: 2, valid: 0, correct: 0, wrong: 0, annulled: 2 });
  assert.equal(ratioOfValid(c.correct, c.valid), null);
  assert.equal(formatPctBR(c.correct, c.valid), null);
});

test("Meu Plano: an annulled answer is studied content, out of the accuracy, and never blocks the page", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 11, 12, 0, s)).toISOString();
  const attempts = [
    { specialty_id: 1, page_id: 10, question_id: 1, is_correct: true, created_at: at(1) },
    { specialty_id: 1, page_id: 10, question_id: 2, is_correct: true, created_at: at(2) },
    { specialty_id: 1, page_id: 10, question_id: 3, is_correct: null, created_at: at(3) },
    // page 20: answered only through an annulled question
    { specialty_id: 1, page_id: 20, question_id: 4, is_correct: null, created_at: at(4) },
  ];
  const p = buildPageProgress(attempts);
  assert.deepEqual(p.get(10), { answered: 3, correct: 2, unscored: 1 });
  assert.equal(validAnswered(p.get(10)), 2);
  // every question answered, 2 of 2 valid right → mastered (the annulled one does not pull it down to 2/3)
  assert.equal(isPageMastered(p.get(10), 3), true);
  // a page answered only through an annulled question is finished, not blocked
  assert.equal(isPageMastered(p.get(20), 1), true);
  // an earlier wrong answer to a question annulled later keeps its verdict (no recalculation)
  const old = buildPageProgress([{ specialty_id: 1, page_id: 30, question_id: 5, is_correct: false, created_at: at(5) }]);
  assert.deepEqual(old.get(30), { answered: 1, correct: 0 });
  assert.equal(isPageMastered(old.get(30), 1), false);
});

test("Simulados: an annulled answer is answered (progress), with no verdict", () => {
  const r = runProgress(
    [
      { question_id: 1, is_correct: true, created_at: "2026-12-11T12:00:01Z" },
      { question_id: 2, is_correct: null, created_at: "2026-12-11T12:00:02Z" },
    ] as never,
    [1, 2, 3],
    "2026-12-11T12:00:00Z",
  );
  assert.equal(r.results.size, 2); // both count as answered — the simulado goes on normally
  assert.equal(r.results.get(1), true);
  assert.equal(r.results.get(2), null);
});

test("the player's result: valid questions only, the annulled ones said apart", () => {
  const f = src("components", "content", "quiz-player.tsx");
  assert.match(f, /questões anuladas pelo Inep, sem acerto ou erro\./);
  assert.match(f, /"1 questão anulada pelo Inep, sem acerto ou erro\."/);
  assert.match(f, /Sem questões válidas para calcular o desempenho\./);
  assert.match(f, /const total = questions\.length - annulledHere\.length;/);
  // an annulled question is never tagged as an error ("Por que errei?")
  assert.match(f, /isAnnulled\(question\) \? null : correct/);
});

test("Revisão: an annulled question never creates, moves or reactivates a schedule", () => {
  const route = src("app", "api", "quiz-attempt", "route.ts");
  assert.match(route, /if \(!simulado100 && !annulledAnswer\) \{\s*await gradeReviewItem\(/);
  const actions = src("actions", "review.ts");
  // gradeReviewItem writes nothing for an annulled question
  assert.match(actions, /\?\.annulled === true\) return true;/);
  // "Quero revisar" in a Simulado 100Q cannot bring an annulled question (back) into the Revisão
  assert.match(actions, /if \(chosen && \(Array\.isArray\(exam\) \? exam\[0\] : exam\)\?\.annulled === true\) return \{ ok: false, reason: "not_wrong" \};/);
  // the session summary leaves annulled questions out of the percentage and out of "Refazer as erradas"
  const session = src("components", "content", "review-session.tsx");
  assert.match(session, /const scored = answered\.filter\(\(i\) => !isAnnulledItem\(i\)\);/);
  assert.match(session, /!isAnnulledItem\(i\) && results\[itemKey\(i\)\] === "incorrect"/);
  assert.match(session, /!isCorrect && !annulled && item\.remediation/);
});

test("an error classification only on a wrong answer", () => {
  const f = src("actions", "quiz-attempts.ts");
  assert.match(f, /\.eq\("is_correct", false\);/);
});

test("every reader: the accuracy uses valid answers; the wrong list uses only is_correct === false", () => {
  const home = src("app", "app", "page.tsx");
  assert.match(home, /scoreCounts/);
  const rel = src("app", "app", "relatorio", "page.tsx");
  assert.match(rel, /válidas para o desempenho/);
  const roadmap = src("lib", "study-plan", "roadmap.ts");
  assert.match(roadmap, /const valid = validAnswered\(tally\);/);
  const derive = src("lib", "study-plan", "derive.ts");
  assert.doesNotMatch(derive, /!a\.is_correct\b/); // a null must never read as "wrong"
  const cycle = src("components", "content", "medhelp-60d-previous-cycle.tsx");
  assert.match(cycle, /s\.answered - \(s\.annulled \?\? 0\)/);
});
