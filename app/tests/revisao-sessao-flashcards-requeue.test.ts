/**
 * The Revisão session after merging the two Karina 2026-12-06 features that both live in review-session.tsx:
 *   - Flashcards (wt/flashcards-anki): four Anki buttons, "De novo" puts the card back at the END of the session, the
 *     repeat never counts in the summary and never moves the 1-day schedule, "Já domino isto" only for questions;
 *   - "Revisar o resumo do tema" (wt/memorecards-revisao): the session is a pure state machine saved in the tab, so a
 *     trip to a Resumo and back resumes the same question, answered, without recording it twice.
 * The two meet in `SessionState.extra` (the cards waiting to come back) and `SessionState.sched` (each card's schedule
 * as the server holds it): both must survive the trip, or a card answered "De novo" would vanish from the end of the
 * session — or show an interval the server will not record. `answerFlashcard` / `buildDeck` are the one transition
 * the component uses; the harness below composes them the way the component does (and a scan below checks it does).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  FRESH_STATE,
  RETURN_WINDOW_MS,
  advance,
  answerFlashcard,
  buildDeck,
  itemKeyOf,
  parseItems,
  parseSnapshot,
  shouldGrade,
  shouldResume,
  startRetry,
  withPick,
  withResult,
  type SessionIdentity,
  type SessionSnapshot,
  type SessionState,
} from "@/lib/review/session-resume";
import { answerPlan, gradeCard, previewCard, type CardSchedule, type FlashcardRating } from "@/lib/review/flashcard-anki";

const src = (...p: string[]) =>
  readFileSync(path.join(process.cwd(), "src", ...p), "utf8").replace(/\r\n/g, "\n");
const code = (...p: string[]) =>
  src(...p)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const TODAY = "2026-12-06";
const DUE: SessionIdentity = { mode: "due", page: null };

/** A card that is due today and has climbed twice: its "Bom" would be 6 days if (wrongly) it were graded as due. */
const DUE_CARD: CardSchedule = { ease_factor: 2.5, interval_days: 6, repetitions: 2, lapses: 0, due_date: TODAY };

type Flash = { kind: "flashcard"; id: number; schedule: CardSchedule | null };
type Quiz = { kind: "quiz"; id: number };
type Item = Flash | Quiz;
const F = (id: number, schedule: CardSchedule | null = DUE_CARD): Flash => ({ kind: "flashcard", id, schedule });
const Q = (id: number): Quiz => ({ kind: "quiz", id });
const key = itemKeyOf;

/** What review-session.tsx does on a flashcard button, composed from the same pure functions. */
function rate(items: Item[], s: SessionState, rating: FlashcardRating): SessionState {
  const { baseDeck, deck } = buildDeck(items, s);
  const cur = deck[s.idx];
  assert.equal(cur.kind, "flashcard", "the rating buttons exist only on a flashcard");
  const k = key(cur);
  const plan = answerPlan({ isRepeat: s.idx >= baseDeck.length, rating });
  return answerFlashcard(s, {
    key: k,
    schedule: gradeCard(s.sched[k] ?? (cur as Flash).schedule, rating, TODAY).next,
    counted: plan.countInSummary ? plan.result : null,
    requeue: plan.requeue,
    deckLength: deck.length,
  });
}

/** What it does on "Próximo" after a question: the answer is recorded once (shouldGrade), then on. */
function answerQuiz(
  items: Item[],
  s: SessionState,
  result: "correct" | "incorrect",
  writes: string[],
): SessionState {
  const { deck } = buildDeck(items, s);
  const k = key(deck[s.idx]);
  if (shouldGrade(s, k)) writes.push(k);
  return advance(withResult(s, k, result), deck.length);
}

function snap(state: SessionState, over: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return { v: 1, id: DUE, savedAt: 1_000_000, pendingReturn: true, state, ...over };
}
const saved = (items: Item[]) => ({ v: 1 as const, keys: items.map(key), items });
const roundTrip = (s: SessionSnapshot) => parseSnapshot(JSON.stringify(s))!;

/** The summary: only the base deck, first answers. */
function summary(items: Item[], s: SessionState) {
  const { baseDeck } = buildDeck(items, s);
  const answered = baseDeck.filter((i) => key(i) in s.results);
  const correct = answered.filter((i) => s.results[key(i)] === "correct").length;
  return { answered: answered.length, correct };
}

// ── The pure deck ─────────────────────────────────────────────────────────────────────────────────────────────────

test("deck: the base deck, then the cards waiting to come back; a retry's base deck is only its wrong ones", () => {
  const items: Item[] = [F(1), Q(2), F(3), Q(4)];
  assert.deepEqual(buildDeck(items, FRESH_STATE).deck.map(key), ["flashcard:1", "quiz:2", "flashcard:3", "quiz:4"]);
  const s: SessionState = { ...FRESH_STATE, extra: ["flashcard:1", "flashcard:1"] };
  const d = buildDeck(items, s);
  assert.deepEqual(d.baseDeck.map(key), ["flashcard:1", "quiz:2", "flashcard:3", "quiz:4"]);
  assert.deepEqual(d.deck.map(key), [...d.baseDeck.map(key), "flashcard:1", "flashcard:1"], "a card pressed De novo twice waits twice");
  const retry = buildDeck(items, { retryKeys: ["quiz:2", "flashcard:3"], extra: ["flashcard:3"] });
  assert.deepEqual(retry.baseDeck.map(key), ["quiz:2", "flashcard:3"], "the deck's own order, filtered");
  assert.deepEqual(retry.deck.map(key), ["quiz:2", "flashcard:3", "flashcard:3"]);
  assert.deepEqual(items.map(key), ["flashcard:1", "quiz:2", "flashcard:3", "quiz:4"], "the input is untouched");
});

// ── A "De novo" card comes back at the end ────────────────────────────────────────────────────────────────────────

test("De novo: the card goes to the END, the first answer counts, the repeat counts nothing and never ends the session early", () => {
  const items: Item[] = [F(1), F(2)];
  let s = rate(items, FRESH_STATE, "again"); // 1: De novo
  assert.deepEqual(s.extra, ["flashcard:1"]);
  assert.equal(s.done, false);
  assert.equal(s.idx, 1);
  s = rate(items, s, "good"); // 2: Bom — last of the base deck, but 1 is still waiting
  assert.equal(s.done, false, "the session does not end while a De novo card is waiting");
  assert.equal(s.idx, 2, "now on the repeat of card 1");
  assert.equal(buildDeck(items, s).deck.length, 3);
  s = rate(items, s, "easy"); // the repeat of 1, answered Fácil
  assert.equal(s.done, true);
  assert.deepEqual(s.results, { "flashcard:1": "incorrect", "flashcard:2": "correct" }, "the repeat did not change the first answer");
  assert.deepEqual(summary(items, s), { answered: 2, correct: 1 }, "the summary counts the base deck only");
});

test("De novo on the repeat puts the card back again, every time; the summary still counts it once", () => {
  const items: Item[] = [F(1)];
  let s = rate(items, FRESH_STATE, "again");
  s = rate(items, s, "again");
  s = rate(items, s, "again");
  assert.deepEqual(s.extra, ["flashcard:1", "flashcard:1", "flashcard:1"]);
  assert.equal(s.done, false);
  assert.equal(s.idx, 3, "on the last of four showings of the same card");
  s = rate(items, s, "good");
  assert.equal(s.done, true);
  assert.deepEqual(summary(items, s), { answered: 1, correct: 0 });
});

test("a repeat that is not the last showing does not end the session", () => {
  const items: Item[] = [F(1)];
  let s = rate(items, FRESH_STATE, "again");
  s = rate(items, s, "again");
  assert.equal(s.idx, 2);
  assert.equal(buildDeck(items, s).deck.length, 3);
  s = rate(items, s, "good");
  assert.equal(s.done, true);
  // …and with a card answered "good" in the middle of a longer queue, the next waiting one still comes
  const more: Item[] = [F(1), F(2), F(3)];
  let m = rate(more, FRESH_STATE, "again"); // 1 waits
  m = rate(more, m, "again"); // 2 waits
  m = rate(more, m, "good"); // 3
  assert.deepEqual(buildDeck(more, m).deck.map(key), ["flashcard:1", "flashcard:2", "flashcard:3", "flashcard:1", "flashcard:2"]);
  assert.equal(m.idx, 3);
  m = rate(more, m, "good");
  assert.equal(m.done, false);
  m = rate(more, m, "good");
  assert.equal(m.done, true);
});

test("the repeat never moves the 1-day schedule that De novo set; the previews show what the server will record", () => {
  const items: Item[] = [F(1)];
  assert.ok(previewCard(DUE_CARD, TODAY).good > 1, "as it came, a Bom would climb");
  let s = rate(items, FRESH_STATE, "again");
  const lapsed = s.sched["flashcard:1"];
  assert.equal(lapsed.interval_days, 1);
  assert.equal(lapsed.lapses, 1);
  assert.deepEqual(previewCard(lapsed, TODAY), { again: 1, hard: 1, good: 1, easy: 1 });
  s = rate(items, s, "easy"); // the repeat
  assert.equal(s.sched["flashcard:1"].interval_days, 1, "Fácil on the repeat does not climb");
  assert.equal(s.sched["flashcard:1"].lapses, 1, "and no second lapse");
});

// ── It survives a trip to a Resumo ────────────────────────────────────────────────────────────────────────────────

test("a De novo flashcard still comes back at the end after the student read a Resumo and returned (snapshot round trip)", () => {
  const items: Item[] = [F(1), Q(2), F(3), Q(4)];
  const writes: string[] = [];
  let s = rate(items, FRESH_STATE, "again"); // 1: De novo, queued
  s = withPick(s, "quiz:2", 1);
  s = withResult(s, "quiz:2", "incorrect"); // 2: wrong; "Revisar o resumo do tema" records it first
  writes.push("quiz:2");
  const left = roundTrip(snap(s)); // …the tab saved it before the Resumo opened

  assert.deepEqual(left.state, s, "everything came back, nothing else");
  assert.deepEqual(left.state.extra, ["flashcard:1"], "the De novo card is still waiting");
  assert.deepEqual(left.state.sched["flashcard:1"], s.sched["flashcard:1"], "with its schedule");
  const now = 1_000_000 + 10 * 60 * 1000;
  assert.equal(shouldResume(left, parseItems(JSON.stringify(saved(items))), DUE, now), true);

  let r = left.state; // resumed: "Próximo" on the answered question does not record it again
  r = answerQuiz(items, r, "incorrect", writes);
  assert.deepEqual(writes, ["quiz:2"], "the question was recorded once, before leaving");
  r = rate(items, r, "good"); // 3
  r = answerQuiz(items, r, "correct", writes); // 4
  assert.equal(r.done, false, "the De novo card has not been seen again yet");
  assert.equal(r.idx, 4);
  const { baseDeck, deck } = buildDeck(items, r);
  assert.equal(deck[r.idx].id, 1, "it comes back last");
  assert.equal(r.idx >= baseDeck.length, true, "as a repeat");
  r = rate(items, r, "good"); // the repeat
  assert.equal(r.done, true);
  assert.deepEqual(summary(items, r), { answered: 4, correct: 2 }, "1 incorrect (first answer), 2 incorrect, 3 and 4 correct");
});

test("the schedule kept for the buttons survives too: after the trip the previews are still the lapsed card's, not the stale ones", () => {
  const items: Item[] = [F(1), Q(2)];
  const s = rate(items, FRESH_STATE, "again");
  const back = roundTrip(snap(s)).state;
  const stale = previewCard(DUE_CARD, TODAY);
  const kept = previewCard(back.sched["flashcard:1"] ?? DUE_CARD, TODAY);
  assert.notDeepEqual(stale, kept, "the schedule as it came is not what the server holds now");
  assert.deepEqual(kept, { again: 1, hard: 1, good: 1, easy: 1 });
});

test("the position may be among the waiting cards; one past them, or a waiting card that is not in the saved deck, is not resumed", () => {
  const items: Item[] = [F(1), Q(2)];
  const now = 1_000_000 + 60 * 1000;
  const withExtra = (over: Partial<SessionState>) => snap({ ...FRESH_STATE, ...over });
  assert.equal(shouldResume(withExtra({ idx: 2, extra: ["flashcard:1"] }), saved(items), DUE, now), true);
  assert.equal(shouldResume(withExtra({ idx: 3, extra: ["flashcard:1"] }), saved(items), DUE, now), false);
  assert.equal(shouldResume(withExtra({ idx: 2, extra: [] }), saved(items), DUE, now), false, "without the waiting card the deck ends at 2");
  assert.equal(shouldResume(withExtra({ idx: 2, extra: ["flashcard:99"] }), saved(items), DUE, now), false);
  assert.equal(
    shouldResume(withExtra({ sched: { "flashcard:99": { ...DUE_CARD } } }), saved(items), DUE, now),
    false,
    "a schedule for a card that is not in the saved deck",
  );
  assert.equal(shouldResume(withExtra({ idx: 1 }), saved(items), DUE, 1_000_000 + RETURN_WINDOW_MS + 1), false, "the window still applies");
});

// ── Old snapshots, junk ───────────────────────────────────────────────────────────────────────────────────────────

test("a snapshot saved before the re-queue existed still parses (no extra, no sched); malformed ones are refused", () => {
  const old =
    '{"v":1,"id":{"mode":"due","page":null},"savedAt":1000000,"pendingReturn":true,' +
    '"state":{"idx":1,"results":{"quiz:1":"incorrect"},"picks":{"quiz:1":2},"done":false,"retryKeys":null}}';
  const p = parseSnapshot(old);
  assert.ok(p, "tolerant of the old shape");
  assert.deepEqual(p.state, {
    idx: 1,
    results: { "quiz:1": "incorrect" },
    picks: { "quiz:1": 2 },
    done: false,
    retryKeys: null,
    extra: [],
    sched: {},
  });
  assert.equal(shouldResume(p, saved([Q(1), Q(2)]), DUE, 1_000_000 + 1000), true, "and it resumes as before");

  const good = snap({ ...FRESH_STATE, extra: ["flashcard:1"], sched: { "flashcard:1": DUE_CARD } });
  assert.deepEqual(roundTrip(good), good, "the new fields round-trip exactly");
  const bad = (st: Record<string, unknown>) =>
    parseSnapshot(JSON.stringify({ ...good, state: { ...good.state, ...st } }));
  assert.equal(bad({ extra: [1] }), null);
  assert.equal(bad({ extra: "flashcard:1" }), null);
  assert.equal(bad({ sched: [] }), null);
  assert.equal(bad({ sched: { "flashcard:1": { ...DUE_CARD, interval_days: -1 } } }), null);
  assert.equal(bad({ sched: { "flashcard:1": { ...DUE_CARD, ease_factor: "2.5" } } }), null);
  assert.equal(bad({ sched: { "flashcard:1": { ...DUE_CARD, due_date: 5 } } }), null);
  assert.equal(bad({ sched: { "flashcard:1": null } }), null);
  assert.deepEqual(bad({ sched: { "flashcard:1": { ...DUE_CARD, due_date: null } } })?.state.sched["flashcard:1"].due_date, null);
});

// ── Refazer as erradas ────────────────────────────────────────────────────────────────────────────────────────────

test("Refazer as erradas: the waiting cards belong to the pass that ended (cleared); the schedules stay; first answers count again", () => {
  const items: Item[] = [F(1), F(2)];
  let s = rate(items, FRESH_STATE, "again"); // 1 wrong, queued
  s = rate(items, s, "good"); // 2
  s = rate(items, s, "good"); // repeat of 1
  assert.equal(s.done, true);
  const wrong = buildDeck(items, s).baseDeck.filter((i) => s.results[key(i)] === "incorrect").map(key);
  assert.deepEqual(wrong, ["flashcard:1"]);
  const r = startRetry(s, wrong);
  assert.deepEqual(r.extra, []);
  assert.deepEqual(r.sched, s.sched, "what the server holds does not change because a new pass starts");
  assert.equal(r.idx, 0);
  assert.equal(r.done, false);
  assert.equal(shouldGrade(r, "flashcard:1"), true, "its first answer in the new pass counts");
  const d = buildDeck(items, r);
  assert.deepEqual(d.deck.map(key), ["flashcard:1"]);
  const again = rate(items, r, "easy");
  assert.equal(again.done, true);
  assert.deepEqual(summary(items, again), { answered: 1, correct: 1 });
  assert.equal(again.sched["flashcard:1"].interval_days, 1, "an early Fácil does not climb a lapsed card");
});

// ── The merged component ──────────────────────────────────────────────────────────────────────────────────────────

test("the merged component: no conflict markers; the state machine is the base and carries the flashcard pieces", () => {
  const raw = src("components", "content", "review-session.tsx");
  assert.doesNotMatch(raw, /^(<<<<<<<|=======|>>>>>>>)/m);
  const c = code("components", "content", "review-session.tsx");
  // both sides' props
  assert.match(c, /items: serverItems,\s+mode = "due",\s+page = null,\s+userId,/);
  // the base: saved state, one record per question
  assert.match(c, /const update = useCallback\(/);
  assert.match(c, /shouldResume\(snap, saved, id, Date\.now\(\)\)/);
  // the deck comes from the pure function the tests above use
  assert.match(c, /const \{ baseDeck, deck \} = useMemo\(\s+\(\) => buildDeck\(items, \{ retryKeys: state\.retryKeys, extra: state\.extra \}\)/);
  assert.match(c, /const isRepeat = state\.idx >= baseDeck\.length;/);
  // the flashcard transition is exactly the one tested here
  assert.match(
    c,
    /answerPlan\(\{ isRepeat: stateRef\.current\.idx >= baseDeck\.length, rating \}\)/,
  );
  assert.match(
    c,
    /answerFlashcard\(s, \{\s+key,\s+schedule: gradeCard\(s\.sched\[key\] \?\? item\.schedule, rating, today\)\.next,\s+counted: plan\.countInSummary \? plan\.result : null,\s+requeue: plan\.requeue,\s+deckLength: deck\.length,\s+\}\)/,
  );
  // the summary counts the base deck only; "Refazer as erradas" starts from it
  assert.match(c, /const answered = baseDeck\.filter\(\(i\) => itemKey\(i\) in results\);/);
  assert.match(c, /const wrong = baseDeck\.filter\(\(i\) => !isAnnulledItem\(i\) && results\[itemKey\(i\)\] === "incorrect"\)\.map\(itemKey\);/);
  // the repeat is labelled, and remounts the card (the same card twice in a row must not keep its flipped state)
  // (since 2026-12-07 the label comes from lib/review/flashcard-progress.ts and the total stays on the original items)
  assert.match(c, /progress\.recovering\s+\? `\$\{RECOVERY_LABEL\} · `/);
  assert.match(c, /key=\{`\$\{itemKey\(current\)\}-\$\{idx\}`\}/);
  assert.match(c, /schedule=\{state\.sched\[itemKey\(current\)\] \?\? current\.schedule\}/);
});

test("the merged component: flashcards are NOT recorded through gradeReviewItem / startGrade — only updateFlashcardSM2 with the rating", () => {
  const c = code("components", "content", "review-session.tsx");
  // every call to the question write names the question type; there is no flashcard branch
  const calls = [...c.matchAll(/gradeReviewItem\(([^)]*)\)/g)].map((m) => m[1]);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^"quiz_question", item\.id, result, item\.specialtyId$/);
  assert.doesNotMatch(c, /"flashcard" : "quiz_question"/);
  assert.match(c, /const startGrade = useCallback\(\s+\(item: Extract<ReviewItem, \{ kind: "quiz" \}>, result: Result\)/);
  assert.match(c, /const grade = useCallback\(\s+\(item: Extract<ReviewItem, \{ kind: "quiz" \}>, result: Result\)/);
  assert.match(c, /const recordForLeaving = useCallback\(\s+async \(item: Extract<ReviewItem, \{ kind: "quiz" \}>/);
  // the flashcard write: one at a time, with the rating; the rating buttons are the player's
  assert.match(c, /flashWrites\.current = flashWrites\.current\s+\.then\(\(\) => updateFlashcardSM2\(item\.id, rating, item\.specialtyId\)\)/);
  assert.equal((c.match(/updateFlashcardSM2\(/g) ?? []).length, 1);
  assert.match(c, /<RatingButtons /);
  assert.doesNotMatch(c, /recordFlashcardAttempt/, "the Revisão writes no attempt row");
  // the question writes keep their own once-per-answer map
  assert.match(c, /const writes = useRef\(new Map<string, Promise<boolean>>\(\)\);/);
  assert.match(c, /writes\.current\.clear\(\);/);
});

test("the merged component: 'Já domino isto — não revisar mais' only for questions, and only the question type is suspended", () => {
  const c = code("components", "content", "review-session.tsx");
  assert.equal((c.match(/Já domino isto — não revisar mais/g) ?? []).length, 1);
  const block = c.slice(c.indexOf('current.kind === "quiz" && ('));
  assert.ok(block.includes("Já domino isto — não revisar mais"), "inside the quiz-only block");
  assert.ok(c.indexOf('current.kind === "quiz" && (') > c.indexOf("onBeforeLeave={(r, leaving)"), "after the cards are rendered");
  assert.match(c, /const suspend = useCallback\(\s+\(item: Extract<ReviewItem, \{ kind: "quiz" \}>\) => \{\s+void suspendReviewItem\("quiz_question", item\.id\);/);
  assert.doesNotMatch(c, /suspendReviewItem\("flashcard"/);
  assert.doesNotMatch(c, /suspendReviewItem\(item\.kind/);
  // suspending a question moves on through the same pure step (no isLast / setDone left over)
  assert.match(c, /update\(\(s\) => advance\(s, deck\.length\)\)/);
  assert.doesNotMatch(c, /\bsetDone\b|\bsetIdx\b|\bsetExtra\b|\bsetResults\b|\bsetRetryKeys\b/);
});
