// Pré-visualização nos editores de conteúdo — Etapa 3: Questões e Simulados (Karina 2026-12-10, msg 1a2625f49246b221).
// Test environment only. Covers: which question pages take a draft, the draft's questions (payload, comparison,
// preview), the answer-key confirmation (her criteria: same record vs. new question, official questions), the
// publication function's guarantees, the preview recording nothing, Edição rápida / direct saves never writing under
// a draft, and the "Gabarito atualizado" notice (her text, word for word). The database behaviour itself is run by
// scripts/previa-etapa3-cenarios.js on the test databases.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  isDraftEligible,
  isQuestionPage,
  normalizePayload,
  samePayload,
  snapshotChanges,
  type DraftPayload,
} from "@/lib/content-drafts/shared";
import { previewContentFrom } from "@/lib/content-drafts/preview-content";
import { currentKeyLetters, KEY_UPDATED_TEXT, KEY_UPDATED_TITLE } from "@/lib/quiz/key-update-text";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const read = (...p: string[]) => readFileSync(path.join(...p), "utf8").split("\r\n").join("\n");
const src = (...p: string[]) => read(SRC, ...p);
const patch = read(ROOT, "..", "schema-patch-previa-conteudo-etapa3.sql");
const rollback = read(ROOT, "..", "schema-patch-previa-conteudo-etapa3-rollback.sql");

function quizPayload(questions: DraftPayload["questions"]): DraftPayload {
  return normalizePayload({
    page: { title: "Questões", slug: "q", status: "publish", specialty_id: 1, track_id: null, view: "quiz", content_module_id: null, notes: null },
    lessons: [],
    questions,
  });
}
const q = (id: number | null, correct: number, texts = ["A1", "B1", "C1", "D1"]) => ({
  id,
  question: `<p>Enunciado ${id}</p>`,
  answers: texts.map((t, i) => ({ text: t, correct: i === correct, feedback: "" })),
  media_url: null,
  explanation_html: "<p>Comentário</p>",
});

// ── which pages ───────────────────────────────────────────────────────────────

test("question pages take a draft; Flashcards, the arquivo and retirados pages do not", () => {
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: null, slug: "cardiologia-questoes" }), true);
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: null, slug: "simulado-100q-1" }), true);
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: 3, slug: "x" }), false);
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: null, slug: "questoes-arquivadas" }), false);
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: null, slug: "retirados-cardiologia" }), false);
  assert.equal(isQuestionPage({ type: "h5p-quiz", track_id: null }), true);
  assert.equal(isQuestionPage({ type: "h5p-quiz", track_id: 3 }), false);
});

// ── the draft's questions ─────────────────────────────────────────────────────

test("questions compare by content; moving an alternative is a change of the alternatives only", () => {
  const a = quizPayload([q(1, 1), q(2, 0)]);
  const b = quizPayload(JSON.parse(JSON.stringify(a.questions)));
  assert.equal(samePayload(a, b), true);
  const moved = quizPayload([
    { ...q(1, 1), answers: [a.questions![0].answers[1], a.questions![0].answers[0], ...a.questions![0].answers.slice(2)] },
    q(2, 0),
  ]);
  const changes = snapshotChanges(a, moved);
  assert.deepEqual(changes.map((c) => c.kind), ["question"]);
  assert.equal(changes[0].kind === "question" && changes[0].field, "answers");
  // The key travels with its text: the correct alternative is still "B1", now at letter A.
  assert.equal(moved.questions![0].answers[0].text, "B1");
  assert.equal(moved.questions![0].answers[0].correct, true);
});

test("added, removed and reordered questions are reported", () => {
  const before = quizPayload([q(1, 0), q(2, 0), q(3, 0)]);
  const after = quizPayload([q(3, 0), q(1, 0), q(null, 2)]);
  const kinds = snapshotChanges(before, after).map((c) => c.kind).sort();
  assert.deepEqual(kinds, ["order", "question-removed"]);
});

test("the preview shows the draft's questions; new ones get a negative id and are never posted", () => {
  const p = previewContentFrom(quizPayload([q(10, 2), q(null, 1)]));
  assert.deepEqual(p.questions!.map((x) => x.id), [10, -2]);
  assert.deepEqual(p.questions!.map((x) => x.position), [1, 2]);
  // Lesson pages carry no questions.
  const lesson = previewContentFrom(normalizePayload({ ...quizPayload(undefined), lessons: [] }));
  assert.equal(lesson.questions, undefined);
});

// ── the editor ────────────────────────────────────────────────────────────────

test("the editor puts the questions in the draft and never saves them directly on a draft page", () => {
  const edit = src("app", "admin", "pages", "[id]", "edit", "edit-client.tsx");
  assert.match(edit, /const questionDraft = isQuiz && draftEligible;/);
  assert.match(edit, /\.\.\.\(questionDraft \? \{ questions: questionState \} : \{\}\)/);
  assert.match(edit, /\.\.\.\(questionDraft \? \{ questions: publishedQuestions \} : \{\}\)/);
  // Draft mode: no imperative save handle, so the page-level save never writes quiz_questions.
  assert.match(edit, /<QuizEditor\s+pageId=\{page\.id\}\s+initial=\{quizQuestions\}\s+initialDraft=\{init\?\.questions \?\? null\}\s+onChange=\{setQuestionState\}/);
  assert.match(edit, /questionPage=\{questionDraft\}/);
  const quiz = src("app", "admin", "pages", "[id]", "edit", "quiz-editor.tsx");
  // Alternatives move with their text, "correct" mark and comment together.
  assert.match(quiz, /function moveAnswer\(/);
  assert.match(quiz, /\[answers\[aIdx\], answers\[swap\]\] = \[answers\[swap\], answers\[aIdx\]\]/);
  assert.match(quiz, /key=\{q\.key\}/);
});

test("the publication dialog shows each answered key change with Karina's five items and both options", () => {
  const d = src("components", "admin", "content-draft", "publish-dialog.tsx");
  for (const key of ["keyPrevious", "keyNew", "keyAnswersLabel", "keyConsequencesLabel", "keyOptions", "keyOptionSame", "keyOptionNew", "keyReason"]) {
    assert.match(d, new RegExp(`pageEdit\\.draft\\.${key}`), key);
  }
  // An official Revalida question cannot be published as a new question.
  assert.match(d, /disabled=\{c\.official\}/);
  // Publishing waits for a decision on every answered question.
  assert.match(d, /disabled=\{busy \|\| keyChanges === null \|\| !decisionsComplete\}/);
  assert.match(d, /publishContentDraft\(pageId, revision, acceptLive, keyDecisions\(\)\)/);
  const pt = JSON.parse(read(SRC, "locales", "admin", "pt-BR.json")).pageEdit.draft;
  assert.equal(pt.keyPrevious, "Gabarito anterior");
  assert.equal(pt.keyNew, "Novo gabarito");
  assert.equal(pt.keyAnswersLabel, "Quantidade de respostas já registradas");
  assert.equal(pt.keyConsequencesLabel, "Consequências da alteração");
  assert.equal(pt.keyOptions, "Opções disponíveis para publicação");
  assert.equal(pt.keyOptionNew, "Publicar como questão nova");
  const en = JSON.parse(read(SRC, "locales", "admin", "en.json")).pageEdit.draft;
  for (const k of Object.keys(pt)) assert.ok(k in en, `en.json misses pageEdit.draft.${k}`);
});

// ── the database (patch text; behaviour in scripts/previa-etapa3-cenarios.js) ──

test("a key change is only a real change of the correct alternative (not a reorder, not a text fix)", () => {
  assert.match(patch, /CREATE OR REPLACE FUNCTION public\.quiz_answer_key_changed/);
  assert.match(patch, /quiz_answer_key_changes/);
  assert.match(patch, /'correcao_cadastro'/);
  assert.match(patch, /'retificacao_inep'/);
  assert.match(patch, /'questao_nova'/);
});

test("publication: answered key changes need a decision; official questions stay in the same record", () => {
  assert.match(patch, /KEY_CHANGE_UNCONFIRMED/);
  assert.match(patch, /KEY_CHANGE_OFFICIAL_SAME_RECORD/);
  assert.match(patch, /INVALID_QUESTION/);
  // Removing or renewing a question never deletes an answered one: it goes through the archive function.
  assert.match(patch, /archive_or_delete_quiz_questions/);
  assert.doesNotMatch(patch, /DELETE FROM public\.quiz_attempts/i);
  assert.doesNotMatch(patch, /UPDATE public\.quiz_attempts/i);
  // Service role only.
  assert.match(patch, /GRANT EXECUTE ON FUNCTION public\.content_draft_publish\(bigint, integer, uuid, jsonb, jsonb\) TO service_role/i);
});

test("the rollback keeps drafts and the history: it refuses while either exists", () => {
  assert.match(rollback, /quiz_answer_key_changes/);
  assert.match(rollback, /RAISE EXCEPTION/);
  const r1 = read(ROOT, "..", "schema-patch-previa-conteudo-etapa1-rollback.sql");
  assert.match(r1, /content_drafts/);
});

// ── nothing is recorded in the preview ─────────────────────────────────────────

test("the preview's questions record nothing and read nothing of the viewer's own record", () => {
  const r = src("components", "content", "quiz-renderer.tsx");
  assert.match(r, /const draftQuestions = preview\?\.questions \?\? null;/);
  assert.match(r, /isMiniSimulado && !preview \? await loadSimuladoRun/);
  assert.match(r, /preview \? \[\] : await loadChosenForReview/);
  assert.match(r, /const keyUpdated = preview \? \[\] : await loadKeyUpdateNotices/);
  const view = src("components", "content", "content-page-view.tsx");
  assert.match(view, /planUnits=\{planUnits\}\s+preview=\{preview\}\s+\/>/);
  const api = src("app", "api", "quiz-attempt", "route.ts");
  assert.match(api, /if \(fromContentPreview\(request\)\) return NextResponse\.json\(\{ ok: false, preview: true \}\);/);
  assert.match(api, /pathname\.startsWith\("\/app\/previa-conteudo"\)/);
});

test("no direct write to a question page that has a draft (Edição rápida, answer fields, Salvar tudo)", () => {
  const inline = src("actions", "inline-edit.ts");
  assert.match(inline, /table !== "quiz_questions"/);
  assert.match(inline, /if \(await pageHasDraft\("quiz_questions", questionId\)\) return \{ ok: false, error: "PAGE_HAS_DRAFT" \};/);
  const admin = src("actions", "admin.ts");
  assert.match(admin, /export async function updateQuizQuestions[\s\S]{0,400}if \(await pageHasContentDraft\(pageId\)\) throw new Error\("PAGE_HAS_DRAFT"\);/);
});

// ── "Gabarito atualizado" ───────────────────────────────────────────────────────

test("the notice is Karina's text, word for word, and shows the earlier key next to the current one", () => {
  assert.equal(KEY_UPDATED_TITLE, "Gabarito atualizado");
  assert.equal(
    KEY_UPDATED_TEXT,
    "O gabarito desta questão foi atualizado após a sua resposta. O resultado original foi preservado. Consulte o gabarito e o comentário atualizados.",
  );
  assert.equal(currentKeyLetters([{ correct: false }, { correct: false }, { correct: true }]), "C");
  const loader = src("lib", "quiz", "key-update-notices.ts");
  // Same-record corrections only, and only after the student's own answer; nothing recalculated.
  assert.match(loader, /\.in\("kind", \["correcao_cadastro", "retificacao_inep"\]\)/);
  assert.match(loader, /\.eq\("user_id", user\.id\)/);
  assert.match(loader, /c\.at > at/);
  assert.doesNotMatch(loader, /\.update\(|\.insert\(|\.delete\(/);
  const player = src("components", "content", "quiz-player.tsx");
  assert.match(player, /<KeyUpdatedNotice previous=\{keyNotice\.get\(question\.id\)!\} answers=\{question\.answers\} \/>/);
  const session = src("components", "content", "review-session.tsx");
  assert.match(session, /item\.keyUpdatedFrom != null && <KeyUpdatedNotice/);
});
