// Questões anuladas pelo Inep — complement of preview Etapa 3 (Karina 2026-12-11: 1a266a74a8041a5f, 1a266aad9229ad6d,
// 1a2671650ebba505). Test environment only. Covers: her texts word for word; the "Anulada" mark following the official
// registration on every copy; after the answer no alternative shown as the official answer and the choice never shown
// as wrong (Questões, topic view, mini simulados, Simulados 100Q — one player — and the Revisão); the "updated after
// your answer" notice only for a student who answered before the annulment was registered, on any copy; an annulment
// published during an open simulado recorded without asking for a new choice; counting rule of 11/12 in anuladas-contabilizacao.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ANNULLED_NO_KEY_TEXT, annulledStatement, examAnnulled, withAnnulled } from "@/lib/quiz/annulled";
import { ANNULLED_TEXT, ANNULLED_TITLE, pickNoticeForCopies } from "@/lib/quiz/key-update-text";

const SRC = path.join(process.cwd(), "src");
const src = (...p: string[]) => readFileSync(path.join(SRC, ...p), "utf8").split("\r\n").join("\n");

test("her texts, word for word", () => {
  assert.equal(ANNULLED_TITLE, "Questão anulada pelo Inep");
  assert.equal(
    ANNULLED_TEXT,
    "A informação de anulação desta questão foi atualizada na plataforma após a sua resposta. Seu resultado anterior foi preservado. Consulte o comentário atualizado.",
  );
  assert.equal(ANNULLED_NO_KEY_TEXT, "Não há gabarito oficial vigente. Consulte o comentário.");
  // the 11/12 15h32 wording is gone everywhere
  for (const f of [src("lib", "quiz", "key-update-text.ts"), src("components", "content", "key-updated-notice.tsx")]) {
    assert.doesNotMatch(f, /Esta questão foi anulada pelo Inep após a sua resposta/);
  }
});

test("the 'Anulada' mark follows the official registration (display only, every copy alike)", () => {
  const plain = "<h3><strong>Questão 37 · Revalida 2024.2</strong></h3>\n<p>Uma paciente…</p>";
  const marked = "<h3><strong>Questão 6 · Revalida 2022.1 · Anulada</strong></h3>\n<p>Um homem…</p>";
  assert.equal(annulledStatement(plain, true), "<h3><strong>Questão 37 · Revalida 2024.2 · Anulada</strong></h3>\n<p>Uma paciente…</p>");
  assert.equal(annulledStatement(marked, true), marked); // never doubled
  assert.equal(annulledStatement(marked, false), "<h3><strong>Questão 6 · Revalida 2022.1</strong></h3>\n<p>Um homem…</p>");
  assert.equal(annulledStatement(plain, false), plain);
  // no official registration (null): untouched, whatever it says
  assert.equal(annulledStatement(marked, null), marked);
  assert.equal(annulledStatement("<p>Sem cabeçalho</p>", true), "<p>Sem cabeçalho</p>");
  assert.equal(examAnnulled({ exam: [{ annulled: true }] }), true);
  assert.equal(examAnnulled({ exam: { annulled: false } }), false);
  assert.equal(examAnnulled({ exam: null }), null);
  assert.deepEqual(withAnnulled([{ id: 1, exam: { annulled: true } }, { id: 2, exam: null }]), [
    { id: 1, annulled: true },
    { id: 2, annulled: null },
  ]);
});

test("the extra notice only for an answer given before the annulment was registered — on any copy", () => {
  const t0 = 1_000;
  const annul = { at: 1_500, previous: "", kind: "anulacao_inep" };
  // already annulled when the student answered: no notice (the usual presentation)
  assert.equal(pickNoticeForCopies([annul], 2_000, 2_000), null);
  // answered before: the annulled notice
  assert.deepEqual(pickNoticeForCopies([annul], t0, t0), { previous: "", kind: "annulled" });
  // the student answered only the OTHER copy before the annulment: still the notice on this one
  assert.deepEqual(pickNoticeForCopies([annul], null, t0), { previous: "", kind: "annulled" });
  // never answered any copy: nothing
  assert.equal(pickNoticeForCopies([annul], null, null), null);
  // a key change is per record: an answer to another copy does not bring it
  const key = { at: 1_500, previous: "B", kind: "correcao_cadastro" };
  assert.equal(pickNoticeForCopies([key], null, t0), null);
  assert.deepEqual(pickNoticeForCopies([key], t0, t0), { previous: "B", kind: "key" });
  // annulment reverted later: no annulled notice
  assert.equal(pickNoticeForCopies([annul, { at: 1_600, previous: "", kind: "anulacao_revertida" }], t0, t0), null);

  const loader = src("lib", "quiz", "key-update-notices.ts");
  // copies = records sharing the official registration; only their ANNULMENTS are borrowed
  assert.match(loader, /\.select\("id, exam_question_id"\)\.in\("exam_question_id"/);
  assert.match(loader, /flatMap\(\(c\) => \(changes\.get\(c\) \?\? \[\]\)\.filter\(isAnnulment\)\)/);
  assert.doesNotMatch(loader, /\.update\(|\.insert\(|\.delete\(/);
});

test("Questões / topic view / mini simulados / Simulados 100Q: no official answer shown, the choice never shown as wrong", () => {
  const player = src("components", "content", "quiz-player.tsx");
  // the flag comes with every question the player receives
  const renderer = src("components", "content", "quiz-renderer.tsx");
  assert.equal((renderer.match(/exam:exam_questions\(annulled\)/g) ?? []).length, 2); // section + topic view
  assert.match(renderer, /annulled\?: boolean \| null;/);
  // answered: the chosen one is marked as chosen, the others neutral — no green, no red
  assert.match(
    player,
    /\} else if \(annulled\) \{\s+\/\/ No official answer[^\n]*\n\s+cls \+= idx === selectedIdx \? " border-brand bg-brand\/10 cursor-default" : " border-border\/40 opacity-50 cursor-default";\s+\} else if \(idx === selectedIdx\) \{/,
  );
  // one box, her texts; never the generic key notice on an annulled question
  assert.match(player, /\{annulled \? \(\s+<AnnulledNotice updated=\{keyNotice\.get\(question\.id\)\?\.kind === "annulled"\} answered=\{answered && !stale\} \/>/);
  // no "why wrong" box, no "Por que você errou?" on an annulled question
  assert.match(player, /answered && !stale && !annulled && feedback &&/);
  assert.match(player, /!selectedAnswer\.correct && attemptId && !annulled &&/);
  // the analysis stays, without calling the others "incorretas"
  assert.match(player, /annulled \? "Análise das alternativas:" : "Análise das alternativas incorretas:"/);
  // the result list: no ✓/✗ for an annulled question
  assert.match(player, /\{neutral \? "–" : ok \? "✓" : "✗"\}/);
  // title mark from the registration
  assert.match(player, /annulledStatement\(question\.question, annulled \|\| question\.annulled\)/);
  const notice = src("components", "content", "key-updated-notice.tsx");
  assert.match(notice, /if \(!updated && !answered\) return null;/);
  assert.match(notice, /\{updated && <p className="mt-1 text-foreground">\{ANNULLED_TEXT\}<\/p>\}/);
  assert.match(notice, /\{answered && <p className="mt-1 text-foreground">\{ANNULLED_NO_KEY_TEXT\}<\/p>\}/);
});

test("Revisão: the same presentation", () => {
  const session = src("components", "content", "review-session.tsx");
  const queries = src("lib", "review", "queries.ts");
  assert.equal((queries.match(/exam:exam_questions\(annulled\)/g) ?? []).length, 2); // daily queue + page session
  assert.equal((queries.match(/annulled: examAnnulled\(qq\),/g) ?? []).length, 2);
  assert.match(session, /: annulled\s+\? isThisSelected\s+\? "chosen"\s+: "muted"/);
  assert.match(session, /\{!annulled && \(\s+<p/); // no "Você acertou." / "Resposta incorreta."
  assert.match(session, /<AnnulledNotice updated=\{item\.keyUpdatedKind === "annulled"\} answered=\{answered\} \/>/);
  assert.match(session, /htmlProps\(annulledStatement\(item\.question, item\.annulled\)\)/);
});

test("annulment published during an open simulado: recorded, no new choice asked, session untouched", () => {
  const api = src("app", "api", "quiz-attempt", "route.ts");
  assert.match(api, /annulledSeen: z\.boolean\(\)\.optional\(\),/);
  // became annulled while the page was open → recorded, flagged back to the player (never a 409)
  assert.match(api, /if \(annulledSeen === false && annulledNowInDb\) \{\s+annulledNow = true;\s+\} else if/);
  // the mark removed while the page showed it annulled → an official answer is back: answer again (409)
  assert.match(api, /\(annulledSeen === true && !annulledNowInDb\) \|\| \(keySeen && keyChangedSince\(keySeen, answers\)\)/);
  // decided before anything is written; only for a viewer who may open the page
  assert.ok(api.indexOf("annulledNow = true") < api.indexOf('admin.from("quiz_attempts").insert'));
  assert.match(api, /return NextResponse\.json\(\{\s*ok: true,\s*attemptId: inserted\.id,\s*\.\.\.\(annulledAnswer \? \{ annulled: true \} : \{\}\),\s*\.\.\.\(annulledNow \? \{ annulledNow: true \} : \{\}\),\s*\}\);/);
  const player = src("components", "content", "quiz-player.tsx");
  assert.match(player, /annulledSeen: isAnnulled\(question\),/);
  assert.match(player, /if \(data\?\.annulledNow\) \{\s+setAnnulledNow\(\(prev\) => new Set\(prev\)\.add\(question\.id\)\);\s+router\.refresh\(\);/);
  // the other answers of the session are not touched by it (only this question's own verdict becomes "annulled")
  const at = player.indexOf("if (data?.annulledNow)");
  const block = player.slice(at, player.indexOf("}", player.indexOf("router.refresh();", at)));
  assert.doesNotMatch(block, /setResults|delete next/);
  assert.match(player, /if \(data\?\.annulled\) setResults\(\(prev\) => \(\{ \.\.\.prev, \[question\.id\]: null \}\)\);/);
});

// Superseded on 11/12 (her answer 2, message 1a26770f767ffb01): the counting rule is now that an annulled answer is
// neither a hit nor a miss — tests/anuladas-contabilizacao.test.ts. What stays from before: the page still sends the
// grading as given and the database classifies it (an answer given before an annulment keeps its verdict).
test("grading as sent; the database classifies an annulled answer (her 11/12 counting rule)", () => {
  const api = src("app", "api", "quiz-attempt", "route.ts");
  const row = api.match(/const row = \{([\s\S]*?)\};/);
  assert.ok(row);
  assert.match(row[1], /is_correct: isCorrect,/);
  const player = src("components", "content", "quiz-player.tsx");
  assert.match(player, /const correct = question\.answers\[idx\]\.correct;/);
  assert.match(player, /const verdict: boolean \| null = isAnnulled\(question\) \? null : correct;/);
  assert.match(player, /setResults\(\(prev\) => \(\{ \.\.\.prev, \[question\.id\]: verdict \}\)\);/);
  const session = src("components", "content", "review-session.tsx");
  assert.match(session, /onClick=\{\(\) => onGraded\(isCorrect \? "correct" : "incorrect"\)\}/);
});
