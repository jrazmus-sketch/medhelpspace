// Correção de gabarito de questão oficial em todas as cópias (Karina 2026-12-11, message 1a26770f767ffb01, answer 3
// SIM). Test environment only. The database side (the correction reaching every copy through the answer-key log,
// the refusal when a copy's page has a draft, the logs per copy, the versions, the rollback) is covered by
// scripts/gabarito-copias-cenarios.js; this covers the editor's side.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const SRC = path.join(process.cwd(), "src");
const src = (...p: string[]) => readFileSync(path.join(SRC, ...p), "utf8").split("\r\n").join("\n");
const locale = (l: string) => JSON.parse(src("locales", "admin", `${l}.json`)).pageEdit.draft as Record<string, string>;

const KEYS = [
  "keyCopiesTitle",
  "keyCopiesIntro",
  "keyCopyPublished",
  "keyCopyUnpublished",
  "keyCopyAnswers",
  "keyCopyAligned",
  "keyCopyBlockedDraft",
  "keyCopyBlockedSamePage",
  "keyCopyBlockedAlternatives",
  "keyCopiesBlocked",
  "keyCopiesBlockedError",
  "keyAnswersHere",
];

test("every new admin string exists in Portuguese and English", () => {
  const pt = locale("pt-BR");
  const en = locale("en");
  for (const k of KEYS) {
    assert.ok(pt[k] && pt[k].length > 0, `pt-BR ${k}`);
    assert.ok(en[k] && en[k].length > 0, `en ${k}`);
  }
  // the older keys of the dialog are still there (no key clobbered)
  for (const k of ["keyAnswersLabel", "keyConsequences", "keyUnanswered", "keyReasonRequired"]) assert.ok(pt[k] && en[k], k);
  assert.match(pt.keyCopiesIntro, /mesma publicação/);
  assert.match(pt.keyCopyBlockedDraft, /nunca é aplicada por cima de um rascunho/);
});

test("the editor sees every copy before publishing, and a blocked copy blocks the button", () => {
  const dialog = src("components", "admin", "content-draft", "publish-dialog.tsx");
  assert.match(dialog, /const copiesBlocked = keyRows\.some\(\(c\) => \(c\.copies \?\? \[\]\)\.some\(\(x\) => x\.blocked != null\)\);/);
  assert.match(dialog, /disabled=\{busy \|\| keyChanges === null \|\| audiocards === null \|\| !decisionsComplete \|\| copiesBlocked\}/);
  // shown for answered and unanswered key changes alike
  assert.equal(dialog.match(/\{copiesField\(c\)\}/g)?.length, 2);
  assert.match(dialog, /if \(res\.error === "KEY_COPIES_BLOCKED"\) \{/);
});

test("the database refusal is reported with the pages it names; nothing else is guessed", () => {
  const action = src("actions", "content-drafts.ts");
  assert.match(action, /if \(error\?\.message === "KEY_COPIES_BLOCKED"\) \{/);
  assert.match(action, /JSON\.parse\(error\.details \?\? "\[\]"\)/);
  // checked before the generic failure
  assert.ok(action.indexOf('error?.message === "KEY_COPIES_BLOCKED"') < action.indexOf('console.error("[publishContentDraft]"'));
});

test("the patch: carried by the answer-key log, independent of the publication function installed", () => {
  const patch = readFileSync(path.join(process.cwd(), "..", "schema-patch-gabarito-copias.sql"), "utf8");
  assert.doesNotMatch(patch, /CREATE OR REPLACE FUNCTION public\.content_draft_publish/);
  assert.match(patch, /AFTER INSERT ON public\.quiz_answer_key_changes/);
  assert.match(patch, /RAISE EXCEPTION 'KEY_COPIES_BLOCKED'/);
  assert.match(patch, /'gabarito_copia'/);
  // annulments are not concerned; only key corrections
  assert.match(patch, /NEW\.kind NOT IN \('correcao_cadastro', 'retificacao_inep', 'sem_respostas'\)/);
});

test("Karina 2026-12-13: a copy must match in number, ORDER and TEXT of the alternatives; the reminder covers the copies' explanations", () => {
  const patch = readFileSync(path.join(process.cwd(), "..", "schema-patch-gabarito-copias.sql"), "utf8").split("\r\n").join("\n");
  assert.match(patch, /CREATE OR REPLACE FUNCTION public\.quiz_answer_texts\(p_answers jsonb\)/);
  // both the editor's list and the publication compare the texts (not only the count)
  assert.match(patch, /WHEN quiz_answer_texts\(c\.answers\) IS DISTINCT FROM quiz_answer_texts\(d\.item -> 'answers'\) THEN 'alternatives'/);
  assert.match(patch, /IF quiz_answer_texts\(c\.answers\) IS DISTINCT FROM quiz_answer_texts\(src\.answers\) THEN/);
  assert.doesNotMatch(patch, /jsonb_array_length\(c\.answers\) <> jsonb_array_length/);
  const pt = locale("pt-BR");
  const en = locale("en");
  assert.match(pt.keyCopyBlockedAlternatives, /quantidade, ordem ou texto/);
  assert.match(pt.keyCopyBlockedAlternatives, /nunca é aplicada a uma cópia divergente/);
  assert.ok(pt.keyReminderCopies && en.keyReminderCopies);
  assert.match(pt.keyReminderCopies, /comentários de todas as cópias afetadas/);
  const dialog = src("components", "admin", "content-draft", "publish-dialog.tsx");
  assert.match(dialog, /const hasCopies = keyRows\.some\(\(c\) => \(c\.copies \?\? \[\]\)\.length > 0\);/);
  assert.match(dialog, /\["Comment", "Wrong", "Feedback", "Pega", "Resumo", "Copies", "Refs"\]/);
  const rollback = readFileSync(path.join(process.cwd(), "..", "schema-patch-gabarito-copias-rollback.sql"), "utf8");
  assert.match(rollback, /DROP FUNCTION IF EXISTS public\.quiz_answer_texts\(jsonb\);/);
});
