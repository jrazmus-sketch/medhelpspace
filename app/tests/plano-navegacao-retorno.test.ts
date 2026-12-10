import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  PLAN_LABELS, lessonHref, orderForPlanVisit, parsePlanParam, planTargetReached, planUnitsOf, withPlanContext,
} from "@/lib/study-plan/plan-context";

// Karina 2026-12-09 — "URGENTE — Correções na navegação do Meu Plano e registro de conclusão do MedVoice".
// Meu Plano → abrir atividade → realizar → registrar → "Concluir e voltar ao Meu Plano"; the Estudar menu unchanged.

const src = (rel: string) => readFileSync(path.join(process.cwd(), "src", rel), "utf8");

test("her button text is used verbatim", () => {
  assert.equal(PLAN_LABELS.conclude, "Concluir e voltar ao Meu Plano");
});

test("item 4: a MedVoice activity opens ITS lesson (?s=), never the page's first one", () => {
  assert.equal(lessonHref("/app/saude-coletiva/saude-coletiva-medvoice", 593), "/app/saude-coletiva/saude-coletiva-medvoice?s=593");
  const derive = src("lib/study-plan/derive.ts");
  // The fragment the lesson page ignored is gone from every plan link.
  assert.doesNotMatch(derive, /#section-\$\{/);
  assert.match(derive, /lessonHref\(pageLink, lessonId\)/);
  assert.match(derive, /lessonHref\(pageLinkDone, lessonId\)/);
  // The page selects the lesson from ?s= (a lesson of another page falls back to the first: never a plan lesson).
  assert.match(src("components/content/text-lesson-renderer.tsx"), /activeLesson\.id === selectedLessonId/);
});

test("the plan link carries the scheduled amount, keeping the activity's own query and fragment", () => {
  assert.equal(withPlanContext("/app/x/y?tema=asma", 16), "/app/x/y?tema=asma&plano=16");
  assert.equal(withPlanContext("/app/x/fc?grupo=84", 30), "/app/x/fc?grupo=84&plano=30");
  assert.equal(withPlanContext("/app/x/mv?s=593", 1), "/app/x/mv?s=593&plano=1");
  assert.equal(withPlanContext("/app/x/ru", 1), "/app/x/ru?plano=1");
  assert.equal(withPlanContext("/app/x/y#a", 3), "/app/x/y?plano=3#a");
  assert.equal(withPlanContext("/app/x/y", 0), "/app/x/y?plano=1");
  assert.equal(planUnitsOf({ kind: "quiz", units: 16 }), 16);
  assert.equal(planUnitsOf({ kind: "flashcards", units: 29.6 }), 30);
  assert.equal(planUnitsOf({ kind: "audio", units: 11 }), 1, "a lesson is one activity, not its minutes");
  assert.equal(planUnitsOf({ kind: "revalida_up", units: 1 }), 1);
});

test("only a well-formed ?plano= turns a visit into a plan visit", () => {
  assert.equal(parsePlanParam("16"), 16);
  assert.equal(parsePlanParam(["5", "9"]), 5);
  for (const bad of [undefined, null, "", "0", "-3", "abc", "1.5", "99999", "2e3"]) {
    assert.equal(parsePlanParam(bad as string | undefined), null, String(bad));
  }
});

test("the scheduled part is reached at the planned amount, or when the material has fewer", () => {
  assert.equal(planTargetReached(15, 16, 19), false);
  assert.equal(planTargetReached(16, 16, 19), true);
  assert.equal(planTargetReached(5, 30, 5), true, "a group with fewer cards than scheduled ends when all are done");
  assert.equal(planTargetReached(0, 3, 0), false, "nothing to do never reads as done");
});

test("a plan visit meets the scheduled questions first; nothing is hidden or duplicated", () => {
  const qs = [1, 2, 3, 4, 5, 6].map((id) => ({ id }));
  // Answered right: 1, 4. Answered wrong: 2. Not answered: 3, 5, 6.
  const verdicts = new Map<number, boolean>([[1, true], [2, false], [4, true]]);
  assert.deepEqual(orderForPlanVisit(qs, verdicts).map((q) => q.id), [3, 5, 6, 2, 1, 4]);
  assert.deepEqual(orderForPlanVisit(qs, new Map()).map((q) => q.id), [1, 2, 3, 4, 5, 6]);
});

test("Meu Plano's activity rows — and only they — carry the plan context", () => {
  const list = src("app/app/plano/today-list.tsx");
  assert.match(list, /href=\{withPlanContext\(item\.href, planUnitsOf\(item\)\)\}/);
  assert.equal((list.match(/withPlanContext\(/g) ?? []).length, 1, "fixed blocks (Revisão, 60D, simulados) keep their links");
});

test("each material reacts to the plan context only when it is present (Estudar keeps its navigation)", () => {
  const page = (src("app/app/[specialty]/[slug]/page.tsx") + src("components/content/content-page-view.tsx"));
  assert.match(page, /planUnits=\{parsePlanParam\(plano\)\}/);
  // Revalida Up opened from a Revisão session stays a review (no plan strip there).
  assert.match(page, /planVisit=\{planUnits != null && sessionReturn == null\}/);
  assert.match(page, /planVisit=\{planUnits != null && page\.track_id === MEDVOICE_TRACK_ID\}/);

  const quiz = src("components/content/quiz-player.tsx");
  assert.match(quiz, /plan = null/);
  // The usual "Próxima questão / Ver resultado" stays; the plan box replaces it only at the planned amount.
  assert.match(quiz, /answered && !offerPlanReturn &&/);
  assert.match(quiz, /PLAN_LABELS\.continueQuestions/);
  // Going back waits for the answer being saved.
  assert.match(quiz, /pendingAnswer\.current = request/);
  // Simulados keep the exam's order.
  assert.match(src("components/content/quiz-renderer.tsx"), /planUnits != null && page\?\.view !== "simulados"/);

  const fc = src("components/content/flashcard-player.tsx");
  assert.match(fc, /planVisit = null/);
  // Counted with the plan's own rule: the first answer of a card (never the "De novo" repeat).
  assert.match(fc, /if \(planVisit && plan\.recordAttempt\)/);
  // Rating, interval and history paths untouched by the plan visit.
  assert.match(fc, /enqueue\(\(\) => updateFlashcardSM2\(card\.id, rating\)\)/);
  // The existing "Próximo tema" / "Voltar aos temas" stay.
  assert.match(fc, /Próximo tema\{nextCategoryName/);
  assert.match(fc, /← Voltar aos temas/);
  assert.match(src("components/content/flashcard-renderer.tsx"), /planVisit=\{planUnits != null && grupo \? \{ target: planUnits \} : null\}/);
});

test("MedVoice: one completion rule (95% of the audio); opening the page records nothing; replays keep the record", () => {
  const panel = src("components/content/plan-session.tsx");
  // The panel listens for the player's own completion event — it never fires it.
  assert.match(panel, /addEventListener\("mhs:lesson-complete"/);
  assert.doesNotMatch(panel, /dispatchEvent/);
  // It only re-confirms a completion that already happened (idempotent write).
  assert.match(panel, /done \? recordLessonCompletion\(lessonId, pageId\) : undefined/);
  assert.match(src("actions/lesson-completions.ts"), /ignoreDuplicates: true/);
  assert.match(src("components/content/audio-player-engine.ts"), /audio\.currentTime \/ audio\.duration >= 0\.95/);

  const renderer = src("components/content/text-lesson-renderer.tsx");
  // A plan visit stays on its lesson: no "contínuo" jump away from the conclusion.
  assert.match(renderer, /nextHref=\{nextLesson && !planLesson \?/);
  // The lesson list's links (?s=) drop `plano`: another lesson is ordinary listening.
  assert.match(src("components/content/lesson-sidebar.tsx"), /href=\{`\?s=\$\{e\.id\}`\}/);
});
