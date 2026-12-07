/**
 * Flashcards — two small changes asked by Karina on 2026-12-06 (test environment only):
 *   1. PROGRESS COUNTERS: the total of ORIGINAL cards stays fixed during the session (16 stays 16, 50 stays 50,
 *      the Revisão's "Item N de M" keeps M); the cards sent back by "De novo" are shown apart as
 *      "De novo — revendo · Repetição k de n". Presentation only: the algorithm, review_schedule, the attempt
 *      history, the statistics and the final summary are untouched.
 *   2. QUICK TIP: "Como funcionam os flashcards" carries her text word for word, bold exactly where she put it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { type FlashcardRating } from "@/lib/review/flashcard-anki";
import {
  answerCurrent,
  currentCardId,
  sessionProgressOf,
  sessionQueue,
  sessionTotals,
  startSession,
  type SessionState,
} from "@/lib/review/flashcard-session";
import { progressText, RECOVERY_LABEL, recoveryPasses, sessionProgress } from "@/lib/review/flashcard-progress";
import { TIPS } from "@/lib/onboarding/tips";

const TODAY = "2026-12-06";
const SRC = path.join(process.cwd(), "src");
const src = (...p: string[]) => readFileSync(path.join(SRC, ...p), "utf8");
const root = (...p: string[]) => readFileSync(path.join(process.cwd(), "..", ...p), "utf8");
/** Source without comments: what the code does, not what its comments say. */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const ids = (n: number) => Array.from({ length: n }, (_, i) => 100 + i);

/** Press the given ratings in order; the label the student sees BEFORE each press is collected too. */
function play(s0: SessionState, ratings: FlashcardRating[]) {
  let s = s0;
  const labels: string[] = [];
  const outcomes = [];
  for (const r of ratings) {
    const p = sessionProgressOf(s);
    labels.push((p.recovering ? `${RECOVERY_LABEL} · ` : "") + progressText(p, "Card"));
    const o = answerCurrent(s, r, TODAY);
    outcomes.push(o);
    s = o.next;
  }
  return { state: s, labels, outcomes };
}

// ══ 1. Progress counters ═══════════════════════════════════════════════════════════════════════════

test("public demo: 16 cards, one 'De novo' — the total stays 16 (never 17) and the repeat is 'Repetição 1 de 1'", () => {
  const originals = Array<FlashcardRating>(16).fill("good");
  originals[2] = "again"; // card 3 is answered "De novo"
  const { labels, state } = play(startSession(ids(16)), [...originals, "good"]); // + the repetition of card 3
  assert.equal(labels.length, 17, "17 presses: 16 originals + 1 repetition");
  assert.equal(sessionQueue(state).length, 17, "the queue itself still grows (the algorithm is unchanged)");
  assert.deepEqual(labels.slice(0, 3), ["Card 1 de 16", "Card 2 de 16", "Card 3 de 16"]);
  assert.equal(labels[15], "Card 16 de 16");
  assert.ok(labels.slice(0, 16).every((l) => l.endsWith(" de 16")), "no step ever shows a total other than 16");
  assert.ok(labels.every((l) => !/ de 17$/.test(l)), "never 17");
  assert.equal(labels[16], "De novo — revendo · Repetição 1 de 1");
  assert.equal(state.done, true);
});

test("50-card lead session: 'Card N de 50' all the way, even with several 'De novo'; 51 never appears", () => {
  const ratings: FlashcardRating[] = Array.from({ length: 50 }, (_, i) => (i % 10 === 4 ? "again" : "good")); // 5 De novo
  const { labels } = play(startSession(ids(50)), [...ratings, ...Array<FlashcardRating>(5).fill("good")]);
  assert.equal(labels.length, 55);
  assert.ok(labels.slice(0, 50).every((l, i) => l === `Card ${i + 1} de 50`));
  assert.deepEqual(labels.slice(50), [1, 2, 3, 4, 5].map((k) => `De novo — revendo · Repetição ${k} de 5`));
  assert.ok(labels.every((l) => !/ de 5[1-9]$/.test(l)), "no total above 50");
});

test("the progress bar follows the fixed total: original cards answered / total; full during the recovery", () => {
  const s0 = startSession(ids(4));
  assert.equal(sessionProgressOf(s0).barPercent, 0);
  const a = answerCurrent(s0, "again", TODAY).next; // De novo on card 1
  assert.equal(sessionProgressOf(a).barPercent, 25, "one of 4 original cards done — the extra card does not dilute it");
  const b = answerCurrent(a, "good", TODAY).next;
  assert.equal(sessionProgressOf(b).barPercent, 50);
  const c = answerCurrent(b, "good", TODAY).next;
  const d = answerCurrent(c, "good", TODAY).next; // now on the repeat of card 1
  assert.equal(sessionProgressOf(d).recovering, true);
  assert.equal(sessionProgressOf(d).barPercent, 100);
});

test("recovery label format: 'De novo — revendo' + 'Repetição k de n' (n = cards sent back in that pass)", () => {
  assert.equal(RECOVERY_LABEL, "De novo — revendo");
  const { labels } = play(startSession(ids(5)), ["good", "again", "good", "again", "good", "good", "good"]);
  assert.deepEqual(labels.slice(0, 5), ["Card 1 de 5", "Card 2 de 5", "Card 3 de 5", "Card 4 de 5", "Card 5 de 5"]);
  assert.deepEqual(labels.slice(5), ["De novo — revendo · Repetição 1 de 2", "De novo — revendo · Repetição 2 de 2"]);
});

test("a card sent back AGAIN during the recovery forms the next pass; a running pass keeps its denominator", () => {
  // 5 originals: De novo on #2 and #4 → pass 1 = [2, 4]; pressing De novo on the first repetition (#2) sends it
  // to the end → pass 2 = [2] ("Repetição 1 de 1"). The denominator of pass 1 stays 2 while it is on.
  const { labels, state } = play(startSession(ids(5)), [
    "good", "again", "good", "again", "good", // originals
    "again", "good", // pass 1: repetition 1 (De novo again), repetition 2
    "good", // pass 2
  ]);
  assert.deepEqual(labels.slice(5), [
    "De novo — revendo · Repetição 1 de 2",
    "De novo — revendo · Repetição 2 de 2",
    "De novo — revendo · Repetição 1 de 1",
  ]);
  assert.equal(state.done, true);
});

test("invariants over every rating sequence of a small deck: fixed total, 1 ≤ k ≤ n, bar never above 100, same queue as before", () => {
  const N = 4;
  const LIMIT = 9; // presses explored per sequence
  const rate: FlashcardRating[] = ["again", "good"];
  let sequences = 0;
  const walk = (s: SessionState, depth: number) => {
    if (s.done || depth === LIMIT) return;
    for (const r of rate) {
      const p = sessionProgressOf(s);
      assert.equal(p.total, N, "total of original cards is fixed");
      assert.ok(p.barPercent >= 0 && p.barPercent <= 100);
      if (p.recovering) {
        assert.ok(p.repetition >= 1 && p.repetition <= p.repetitions, `k=${p.repetition} n=${p.repetitions}`);
        assert.ok(p.repetitions <= s.relearn.length, "a pass never holds more cards than were sent back");
        assert.equal(p.position, N);
      } else {
        assert.ok(p.position >= 1 && p.position <= N);
      }
      // while on the original cards the label always ends with the fixed total
      if (!p.recovering) assert.match(progressText(p, "Card"), /^Card [1-4] de 4$/);
      walk(answerCurrent(s, r, TODAY).next, depth + 1);
      sequences += 1;
    }
  };
  walk(startSession(ids(N)), 0);
  assert.ok(sequences > 200, `explored ${sequences} presses`);
});

test("recoveryPasses: pass boundaries come from where each card was sent back", () => {
  assert.deepEqual(recoveryPasses(5, []), []);
  // two cards sent back while answering original positions 1 and 3 → pass 1 at queue positions [5, 7)
  assert.deepEqual(recoveryPasses(5, [1, 3]), [{ start: 5, end: 7 }]);
  // one of them (answered at position 5) goes back again → pass 2 at [7, 8)
  assert.deepEqual(recoveryPasses(5, [1, 3, 5]), [{ start: 5, end: 7 }, { start: 7, end: 8 }]);
  // …and that one again, at position 7 → pass 3 at [8, 9)
  assert.deepEqual(recoveryPasses(5, [1, 3, 5, 7]), [{ start: 5, end: 7 }, { start: 7, end: 8 }, { start: 8, end: 9 }]);
});

test("sessionProgress handles the edges: empty deck, a single card, a position past the passes", () => {
  assert.deepEqual(sessionProgress(0, 0, []), { recovering: false, total: 0, position: 1, repetition: 0, repetitions: 0, barPercent: 0 });
  const one = sessionProgress(1, 0, []);
  assert.equal(progressText(one, "Item"), "Item 1 de 1");
  const past = sessionProgress(3, 9, [0]); // idx outside any known pass: still never k > n
  assert.ok(past.repetition <= past.repetitions);
});

test("the Revisão wording is 'Item N de M' with M = original items; the recovery reads the same as in the player", () => {
  assert.equal(progressText(sessionProgress(12, 4, []), "Item"), "Item 5 de 12");
  // 12 items, one flashcard sent back from position 7 → the repeat is queue position 12
  assert.equal(progressText(sessionProgress(12, 11, [7]), "Item"), "Item 12 de 12");
  assert.equal(progressText(sessionProgress(12, 12, [7]), "Item"), "Repetição 1 de 1");
});

// ── No change in what is recorded ─────────────────────────────────────────────────────────────────────

test("free-deck session: the recorded effects are exactly what they were — first answers, schedule, queue order, summary", () => {
  const IDS = [11, 12, 13, 14, 15];
  const { state, outcomes } = play(startSession(IDS), ["good", "again", "easy", "hard", "again", "good", "again", "good"]);
  assert.deepEqual(state.results, { 11: "correct", 12: "incorrect", 13: "correct", 14: "correct", 15: "incorrect" });
  assert.deepEqual(sessionTotals(state), { answered: 5, correct: 3 });
  assert.deepEqual(sessionQueue(state), [...IDS, 12, 15, 15]);
  assert.deepEqual(state.relearn, [12, 15, 15]);
  assert.deepEqual(outcomes.map((o) => o.counted), [true, true, true, true, true, false, false, false]);
  assert.deepEqual(outcomes.map((o) => o.firstPassEnded), [false, false, false, false, true, false, false, false]);
  assert.equal(currentCardId(state), null);
  assert.equal(state.done, true);
});

test("the counters were wired into the four places that re-queue a card, and only the presentation changed", () => {
  const files = [
    "components/magnet/magnet-flashcards.tsx", // public demo (16 cards)
    "components/magnet/flashcards-session.tsx", // 50 free lead cards
    "components/content/flashcard-player.tsx", // Flashcards por tema
    "components/content/review-session.tsx", // Revisão
  ];
  for (const f of files) {
    const s = code(src(f));
    assert.match(s, /from "@\/lib\/review\/flashcard-progress"/, `${f} uses the shared counters`);
    assert.match(s, /RECOVERY_LABEL/, `${f} shows the recovery label`);
    assert.match(s, /progress\.barPercent/, `${f} bar uses the fixed total`);
    assert.doesNotMatch(s, /de \{queue\.length\}|de \{deck\.length\}/, `${f}: the growing queue length is no longer the total`);
    assert.doesNotMatch(s, /\/ queue\.length|\/ deck\.length/, `${f}: the bar is not divided by the growing queue`);
  }
  // Writes untouched: same calls, same guard, nothing added by the counters.
  const player = code(src("components/content/flashcard-player.tsx"));
  assert.match(player, /if \(plan\.recordAttempt\) enqueue\(\(\) => recordFlashcardAttempt\(card\.id, rating, sessionId\)\);/);
  assert.match(player, /enqueue\(\(\) => updateFlashcardSM2\(card\.id, rating\)\);/);
  assert.match(player, /const plan = answerPlan\(\{ isRepeat, rating \}\);/);
  const review = code(src("components/content/review-session.tsx"));
  assert.match(review, /updateFlashcardSM2\(item\.id, rating, item\.specialtyId\)/);
  // (merged session state machine: the repeat is read from the session state, same answerPlan)
  assert.match(review, /const plan = answerPlan\(\{ isRepeat: stateRef\.current\.idx >= baseDeck\.length, rating \}\);/);
  // The counters module reads and writes nothing.
  const mod = code(src("lib/review/flashcard-progress.ts"));
  assert.doesNotMatch(mod, /import |supabase|fetch\(|@\/actions\/|review_schedule|flashcard_attempts/);
});

// ══ 2. Quick tip text ═════════════════════════════════════════════════════════════════════════════════

const KARINA_TIP =
  "Toque para virar o cartão e ver a resposta. Depois, escolha a opção que melhor representa seu desempenho: **De novo, Difícil, Bom ou Fácil.** Acima de cada botão, você verá quando o cartão retornará para revisão. No computador, utilize as teclas **1, 2, 3 e 4.**";

test("quick tip 'Como funcionam os flashcards': her text word for word, bold only on her two spans", () => {
  const tip = TIPS.flashcards;
  assert.equal(tip.title, "Como funcionam os flashcards");
  assert.equal(tip.body, KARINA_TIP);
  assert.deepEqual(tip.body.match(/\*\*[^*]+\*\*/g), ["**De novo, Difícil, Bom ou Fácil.**", "**1, 2, 3 e 4.**"]);
  assert.doesNotMatch(tip.body, /honestidade/i);
  // the box "O que significa cada botão" is untouched
  assert.equal(tip.section!.title, "O que significa cada botão");
  assert.equal(
    tip.section!.body,
    "**De novo:** errei ou não consegui lembrar da resposta.\n\n**Difícil:** acertei, mas tive muita dificuldade para lembrar.\n\n**Bom:** acertei com algum esforço.\n\n**Fácil:** acertei imediatamente, sem dificuldade.",
  );
});

test("the database patch seeds the same tip text; no Flashcards instruction in code or in the patch still says 'honestidade'", () => {
  const sql = root("schema-patch-flashcards-anki.sql");
  assert.ok(sql.includes(`'${KARINA_TIP}'`), "onboarding.flashcards.body row = Karina's text");
  assert.match(sql, /'onboarding\.flashcards\.body'/);
  assert.doesNotMatch(sql, /honestidade/i);
  assert.doesNotMatch(code(src("lib/onboarding/tips.ts")), /honestidade/i);
  // the rollback restores the old two-button wording on purpose (it is the way back), and keys on the row, not on the text
  const rb = root("schema-patch-flashcards-anki-rollback.sql");
  assert.match(rb, /WHERE key = 'onboarding\.flashcards\.body'/);
});
