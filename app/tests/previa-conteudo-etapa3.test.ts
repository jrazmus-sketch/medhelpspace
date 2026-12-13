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
import {
  ANNULLED_TITLE,
  currentKeyLetters,
  KEY_UPDATED_TEXT,
  KEY_UPDATED_TITLE,
  pickNotice,
} from "@/lib/quiz/key-update-text";
import { keyDecisionKey, letterMismatches } from "@/lib/content-drafts/shared";
import { keyChangedSince, keySeenOf } from "@/lib/quiz/key-seen";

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

test("question pages take a draft; the arquivo and retirados pages do not (Flashcards decks joined in Etapa 4)", () => {
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: null, slug: "cardiologia-questoes" }), true);
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: null, slug: "simulado-100q-1" }), true);
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: 3, slug: "retirados-x" }), false);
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
  // An annulled official question keeps its mark in the preview (no verdict, as on the student page — 2026.2 Q26 test).
  const ann = previewContentFrom(quizPayload([{ ...q(10, 0), annulled: true }, { ...q(11, 0), annulled: false }, q(12, 0)]));
  assert.deepEqual(ann.questions!.map((x) => x.annulled), [true, false, undefined]);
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
  // (11/12, answer 3: a copy of an official question that cannot receive the correction also blocks the button)
  assert.match(d, /disabled=\{busy \|\| keyChanges === null \|\| audiocards === null \|\| !decisionsComplete \|\| copiesBlocked\}/);
  assert.match(d, /publishContentDraft\(pageId, revision, acceptLive, keyDecisions\(\)(, deckPage \? changeKind : null)?\)/);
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
  // Etapa 5: the administrator's Edição rápida draft view rides along; the preview itself is unchanged.
  assert.match(view, /planUnits=\{planUnits\}\s+preview=\{preview\}\s+draftView=\{draftView\}\s+\/>/);
  const api = src("app", "api", "quiz-attempt", "route.ts");
  assert.match(api, /if \(fromContentPreview\(request\)\) return NextResponse\.json\(\{ ok: false, preview: true \}\);/);
  assert.match(api, /pathname\.startsWith\("\/app\/previa-conteudo"\)/);
});

test("no direct write to a question page that has a draft (answer fields go INTO the draft since Etapa 5; Salvar tudo refuses)", () => {
  const inline = src("actions", "inline-edit.ts");
  // Etapa 5: a question of a draft-eligible page is saved into its draft; the direct path keeps its guard.
  assert.match(inline, /const target = await draftTarget\("quiz_questions", questionId\);\n\s+if \(target\) \{/);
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
  assert.match(loader, /\.in\("kind", \["correcao_cadastro", "retificacao_inep", "anulacao_inep", "anulacao_revertida"\]\)/);
  assert.match(loader, /\.eq\("user_id", user\.id\)/);
  // (11/12: an annulment logged on any copy of the same official question counts for all of them — see
  // tests/previa-etapa3-anuladas.test.ts)
  assert.match(loader, /pickNoticeForCopies\(list, own != null \? new Date\(own\)\.getTime\(\) : null,/);
  assert.doesNotMatch(loader, /\.update\(|\.insert\(|\.delete\(/);
  const player = src("components", "content", "quiz-player.tsx");
  assert.match(player, /<KeyUpdatedNotice previous=\{keyNotice\.get\(question\.id\)!\.previous\} kind=\{keyNotice\.get\(question\.id\)!\.kind\} answers=\{question\.answers\} \/>/);
  const session = src("components", "content", "review-session.tsx");
  assert.match(session, /item\.keyUpdatedFrom != null && item\.keyUpdatedKind !== "annulled" && <KeyUpdatedNotice/);
});

// ── Karina 2026-12-11 (approval of Etapa 3, msg 1a26323ca7dda842) ───────────────────────────────────────────────

test("the letter written in an alternative's text must be the letter shown (client mirror of the database rule)", () => {
  const ok = ["<div><strong>(A) melanoma.</strong></div>", "&nbsp;(B) b", "(C) c", "(D) d"].map((text) => ({ text }));
  assert.deepEqual(letterMismatches(ok), []);
  // the production case found on 11/12: 2025.1 Q76 on neoplasias-em-dermatologia, two "(C)"
  const dup = ["(A) a", "(B) b", "(C) carcinoma basocelular.", "(C) carcinoma basocelular."].map((text) => ({ text }));
  assert.deepEqual(letterMismatches(dup), ["D"]);
  // moving an alternative that carries its letter is caught; alternatives with no written letter are not checked
  assert.deepEqual(letterMismatches([{ text: "(B) b" }, { text: "(A) a" }]), ["A", "B"]);
  assert.deepEqual(letterMismatches([{ text: "sem letra" }, { text: "A. fumigatus" }]), []);
  assert.match(patch, /CREATE OR REPLACE FUNCTION public\.quiz_answer_letter_mismatches/);
  assert.match(patch, /'error', 'LETTER_MISMATCH'/);
  assert.match(patch, /'error', 'OFFICIAL_ALTERNATIVES'/);
});

test("official questions: the booklet's order — no moving, adding or removing alternatives in the draft editor", () => {
  const quiz = src("app", "admin", "pages", "[id]", "edit", "quiz-editor.tsx");
  assert.match(quiz, /\{!\(onChange && q\.official\) && \(<>/);
  assert.match(quiz, /quizEditor\.officialOrder/);
  assert.match(quiz, /quizEditor\.letterMismatch/);
  const pt = JSON.parse(read(SRC, "locales", "admin", "pt-BR.json"));
  const en = JSON.parse(read(SRC, "locales", "admin", "en.json"));
  for (const k of ["officialOrder", "letterMismatch", "annulled", "annulledHint"]) {
    assert.ok(pt.quizEditor[k] && en.quizEditor[k], k);
  }
});

test("a reason is required for every key change and every annulment; the reminder lists her six items", () => {
  const d = src("components", "admin", "content-draft", "publish-dialog.tsx");
  assert.match(d, /if \(d\.reason\.trim\(\) === ""\) return false;/);
  assert.match(d, /data-testid="key-changes-unanswered"/);
  assert.match(d, /data-testid="annulments"/);
  assert.match(d, /data-testid="key-reminder"/);
  const pt = JSON.parse(read(SRC, "locales", "admin", "pt-BR.json")).pageEdit.draft;
  assert.deepEqual(
    ["Comment", "Wrong", "Feedback", "Pega", "Resumo", "Refs"].map((k) => pt[`keyReminder${k}`]),
    [
      "O comentário da questão;",
      "A análise das alternativas incorretas;",
      "Os comentários individuais das alternativas;",
      "O Pega Revalida;",
      "O Resumo-chave;",
      "As referências bibliográficas, quando aplicável.",
    ],
  );
  // The database refuses a key change or an annulment without a reason, answered or not.
  assert.match(patch, /IF dec IS NULL OR length\(btrim\(coalesce\(dec ->> 'reason', ''\)\)\) = 0 THEN/);
  assert.equal(keyDecisionKey({ change: "key", question_id: 7 }), "7");
  assert.equal(keyDecisionKey({ change: "annulment", question_id: 7 }), "a7");
});

test("annulment by Inep: same record, marked on exam_questions, logged, nothing recalculated", () => {
  assert.match(patch, /'anulacao_inep', 'anulacao_revertida'/);
  assert.match(patch, /UPDATE exam_questions e\s+SET annulled = \(x ->> 'annulled'\)::boolean/);
  assert.doesNotMatch(patch, /UPDATE quiz_attempts/);
  assert.match(patch, /CASE WHEN e\.id IS NOT NULL THEN jsonb_build_object\('annulled', e\.annulled\)/);
});

test("the student notice: \"Questão anulada pelo Inep\" for an annulment after the answer, else \"Gabarito atualizado\"", () => {
  assert.equal(ANNULLED_TITLE, "Questão anulada pelo Inep");
  const t0 = 1000;
  assert.equal(pickNotice([], t0), null);
  assert.equal(pickNotice([{ at: 500, previous: "B", kind: "correcao_cadastro" }], t0), null); // before the answer
  assert.deepEqual(pickNotice([{ at: 1500, previous: "B", kind: "retificacao_inep" }], t0), { previous: "B", kind: "key" });
  assert.deepEqual(pickNotice([{ at: 1500, previous: "C", kind: "anulacao_inep" }], t0), { previous: "", kind: "annulled" });
  // annulled then the mark removed: back to no annulment notice
  assert.equal(
    pickNotice([{ at: 1500, previous: "C", kind: "anulacao_inep" }, { at: 1600, previous: "C", kind: "anulacao_revertida" }], t0),
    null,
  );
  // a key change and an annulment: the annulment notice
  assert.deepEqual(
    pickNotice([{ at: 1500, previous: "B", kind: "retificacao_inep" }, { at: 1600, previous: "C", kind: "anulacao_inep" }], t0),
    { previous: "", kind: "annulled" },
  );
});

test("a key changed while a simulado was open: the answer is not recorded under the new key", () => {
  const before = [
    { text: "(A) a", correct: false },
    { text: "(B) b", correct: true },
    { text: "(C) c", correct: false },
  ];
  const seen = keySeenOf(before);
  assert.deepEqual(seen, { letters: ["B"], texts: ["b"] }); // the written letter is not part of the text compared
  assert.equal(keyChangedSince(seen, before), false);
  // key B → C
  assert.equal(keyChangedSince(seen, before.map((a, i) => ({ ...a, correct: i === 2 }))), true);
  // reordering keeps the key with its text: not a change
  assert.equal(keyChangedSince(seen, [before[1], before[0], before[2]]), false);
  // fixing the wording of the correct alternative in place: not a change
  assert.equal(keyChangedSince(seen, [before[0], { text: "(B) b corrigida", correct: true }, before[2]]), false);
  // another alternative marked correct and moved into the old letter: a change
  assert.equal(
    keyChangedSince(seen, [before[0], { text: "(C) c", correct: true }, { text: "(B) b", correct: false }]),
    true,
  );
  // the written letters follow a reorder: still not a change
  const lettered = [
    { text: "<div><strong>(A) a</strong></div>", correct: false },
    { text: "<div><strong>(B) b</strong></div>", correct: true },
  ];
  assert.equal(
    keyChangedSince(keySeenOf(lettered), [
      { text: "<div><strong>(A) b</strong></div>", correct: true },
      { text: "<div><strong>(B) a</strong></div>", correct: false },
    ]),
    false,
  );
  const api = src("app", "api", "quiz-attempt", "route.ts");
  // Only for a viewer who may open the question's own page (else the 409 would reveal the key of a gated question).
  assert.match(
    api,
    /if \(answers && page && Number\(cur\?\.page_id\) === pageId && \(await mayOpenQuestionPage\(page, scopeChecked\)\)\) \{[\s\S]*?\(keySeen && keyChangedSince\(keySeen, answers\)\)\) \{\s+return NextResponse\.json\(\{ ok: false, keyChanged: true \}, \{ status: 409 \}\);/,
  );
  assert.match(api, /if \(scopeChecked\) return true;\s+if \(await isViewerStaff\(\)\) return true;\s+if \(page\.status !== "publish"\) return false;\s+if \(!\(await viewerHasActiveMembership\(\)\)\) return false;\s+return page\.content_module_id == null \|\| \(await viewerHasModuleAccess\(/);
  assert.match(api, /studyTopicId = null;\s+scopeChecked = true;/);
  // checked before anything is written
  assert.ok(api.indexOf("keyChangedSince(keySeen") < api.indexOf('admin.from("quiz_attempts").insert'));
  const player = src("components", "content", "quiz-player.tsx");
  assert.match(player, /keySeen: keySeenOf\(question\.answers\),/);
  assert.match(player, /if \(res\.status === 409\) \{/);
  assert.match(player, /delete next\[question\.id\];/);
});

test("answers are stored as right/wrong only: reordering alternatives can never misstate a student's history", () => {
  const api = src("app", "api", "quiz-attempt", "route.ts");
  const row = api.match(/const row = \{([\s\S]*?)\};/);
  assert.ok(row);
  assert.deepEqual(
    [...row[1].matchAll(/^\s*(\w+):/gm)].map((m) => m[1]),
    ["user_id", "question_id", "page_id", "specialty_id", "is_correct"],
  );
});

test("the drafts never reach the retired free simulado or its 60D mirror", () => {
  for (const text of [src("actions", "content-drafts.ts"), patch]) {
    assert.doesNotMatch(text, /mirrorQuizPageToFunnel|mirrorQuizQuestionToFunnel|lib\/simulado\/mirror|simulado_funnel|magnet_simulado/);
  }
});
