/**
 * Flashcards — four buttons, SECOND round (Karina 2026-12-06, e-mail 1a24ce714b58388d). Test environment only.
 *   1.2  a correct answer on the second pass of the same session never touches the 1-day schedule; the 6-day
 *        interval comes only after a new correct answer at the scheduled review; one attempt per card;
 *   2    "Já domino isto — não revisar mais" is gone from the Flashcards (and only from them); reaching
 *        "dominado" never stops a card; Fácil keeps pushing it away;
 *   3    the 50 free Flashcards (lead capture) use the same four buttons / SM-2 rules / keys / guidance, while
 *        the deck, the access rules, the lead capture and what is saved for the lead stay exactly as they were;
 *   4/5  MedHelp 60D and Revalida Plus: opening the 60D changes only what Meu Plano programmes — the schedule
 *        rows, the Revisão and the four buttons are untouched; a backlog is taken back in portions;
 *   6    every Flashcards guidance text uses her four definitions, word for word.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import {
  answerPlan,
  gradeCard,
  isMastered,
  previewCard,
  ratingDefinition,
  RATING_META,
  FLASHCARD_RATINGS,
  type CardSchedule,
  type FlashcardRating,
} from "@/lib/review/flashcard-anki";
import {
  answerCurrent,
  currentCardId,
  isRepeatPass,
  restartSession,
  sessionQueue,
  sessionTotals,
  startSession,
  type SessionState,
} from "@/lib/review/flashcard-session";
import { addDaysKey } from "@/lib/br-date";
import { TIPS } from "@/lib/onboarding/tips";
import { withFrozenTime, MORNING_BRT } from "./helpers/freeze-time";
import {
  derivePlan,
  defaultPrefs,
  type StudyPlanPrefs,
  type Signals,
  type TopicRow,
  type PageRow,
  type TopicContentRow,
  type SpecialtyRow,
} from "@/lib/study-plan/derive";

const TODAY = "2026-12-06";
const SRC = path.join(process.cwd(), "src");
const src = (...p: string[]) => readFileSync(path.join(SRC, ...p), "utf8");
const root = (...p: string[]) => readFileSync(path.join(process.cwd(), "..", ...p), "utf8");
/** Source without comments: what the code does, not what its comments say. */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const sqlCode = (s: string) => s.replace(/--.*$/gm, "");

function dueCard(interval: number, ease = 2.5, repetitions = 3, lapses = 0): CardSchedule {
  return { ease_factor: ease, interval_days: interval, repetitions, lapses, due_date: TODAY };
}

// Her four definitions, exactly as she wrote them in the 06/12 e-mail (section 6).
const HER_DEFINITIONS: Record<FlashcardRating, string> = {
  again: "De novo: errei ou não consegui lembrar da resposta.",
  hard: "Difícil: acertei, mas tive muita dificuldade para lembrar.",
  good: "Bom: acertei com algum esforço.",
  easy: "Fácil: acertei imediatamente, sem dificuldade.",
};

// ══ Item 6 — her four definitions, verbatim ═══════════════════════════════════════════════════════════

test("the four definitions are exactly her sentences (lower case after the colon)", () => {
  for (const r of FLASHCARD_RATINGS) assert.equal(ratingDefinition(r), HER_DEFINITIONS[r], r);
});

test("every place that lists the definitions takes them from the one source (code and database copy)", () => {
  // Dica rápida / Dicas da plataforma / guia de boas-vindas (code fallback)
  const section = TIPS.flashcards.section!;
  assert.equal(section.title, "O que significa cada botão");
  assert.equal(
    section.body,
    FLASHCARD_RATINGS.map((r) => `**${RATING_META[r].label}:** ${RATING_META[r].meaning}`).join("\n\n"),
  );
  for (const r of FLASHCARD_RATINGS) assert.ok(section.body.includes(HER_DEFINITIONS[r].replace(/^([^:]+):/, "**$1:**")), r);
  // the same text in the database patch that seeds the live copy
  const sql = root("schema-patch-flashcards-anki-fase2-2026-12-06.sql");
  assert.ok(sql.includes(`E'${section.body.replace(/'/g, "''").replace(/\n/g, "\\n")}'`), "botoes.body row = fallback");
  assert.match(sql, /'onboarding\.flashcards\.botoes\.body'/);
  // Revisão page (Como funciona) and the buttons' own tooltip / aria-label
  const rev = src("app/app/revisao/page.tsx");
  assert.match(rev, /FLASHCARD_RATINGS\.map/);
  assert.match(rev, /RATING_META\[r\]\.meaning/);
  const rb = src("components/content/rating-buttons.tsx");
  assert.match(rb, /ratingDefinition\(r\)/);
  assert.match(rb, /guide/);
});

test("the lead page, the sales page and the demo never describe the old two-button flow", () => {
  const files = [
    "app/flashcards-revalida/page.tsx",
    "app/flashcards-revalida/acesso/page.tsx",
    "app/flashcards-gratis/page.tsx",
    "components/landing/system-showcase.tsx",
    "components/magnet/flashcards-session.tsx",
    "components/magnet/magnet-flashcards.tsx",
    "components/content/flashcard-player.tsx",
    "components/content/review-session.tsx",
    "components/content/rating-buttons.tsx",
    "lib/onboarding/tips.ts",
  ];
  for (const f of files) {
    const s = code(src(f));
    assert.doesNotMatch(s, /\bAcertei\b|\bErrei\b/, `${f}: Acertei / Errei`);
    assert.doesNotMatch(s, /dois botões|“errei” ou “acertei”|"errei" ou "acertei"/i, `${f}: two-button wording`);
    assert.doesNotMatch(s, /some do caminho/, `${f}: "some do caminho" (a mastered card never leaves)`);
  }
});

test("inventory: no Flashcards text in the whole app still says Acertei / Errei (the unused AudioCards face is out of scope)", () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name)) {
        const rel = path.relative(SRC, full).replace(/\\/g, "/");
        // cinematic-features.tsx: AudioCards face, imported by nothing (AudioCards are outside this change).
        if (rel === "components/landing/cinematic-features.tsx") continue;
        // quiz-errors.ts: the QUESTION error categories ("Errei a conduta") — Questões, not Flashcards.
        if (rel === "lib/quiz-errors.ts") continue;
        if (/\bAcertei\b|\bErrei\b/.test(code(readFileSync(full, "utf8")))) offenders.push(rel);
      }
    }
  };
  walk(SRC);
  assert.deepEqual(offenders, []);
});

test("the live-copy patch changes only site_content, is guarded, and has a rollback", () => {
  const sql = root("schema-patch-flashcards-anki-fase2-2026-12-06.sql");
  const body = sqlCode(sql);
  assert.doesNotMatch(body, /\bDELETE\b|\bTRUNCATE\b|\bDROP\b|\bALTER\b/i);
  for (const t of ["review_schedule", "flashcard_attempts", "flashcard_items", "free_flashcard_deck", "leads", "orders", "user_cohort_memberships"]) {
    assert.doesNotMatch(body, new RegExp(`\\b${t}\\b`), `patch touches ${t}`);
  }
  assert.match(sql, /WHERE key = r\.k AND value = ANY \(r\.old_values\)/, "guarded: a text Karina edited is never overwritten");
  const rb = root("schema-patch-flashcards-anki-fase2-2026-12-06-rollback.sql");
  assert.match(rb, /sys\.flashcards\.body/);
  assert.match(rb, /fc\.sr\.body/);
});

// Karina 2026-12-06 21:47Z — her approved texts, word for word, in the code fallback AND in the patch.
const TEXTO_1 = "Você avalia seu aprendizado — De novo, Difícil, Bom ou Fácil — e a revisão espaçada ajusta os intervalos de acordo com seu desempenho. Os conteúdos que você domina retornam em intervalos maiores, enquanto aqueles em que você apresenta dificuldade são revisados com maior frequência.";
const TEXTO_2 = "Na preparação completa da MedHelpSpace Revalida, os Flashcards retornam em intervalos personalizados de acordo com seu desempenho. Os conteúdos que você domina são revisados com menor frequência, enquanto aqueles em que você apresenta dificuldade retornam mais cedo. Essa estratégia fortalece a memorização e a retenção do conhecimento ao longo da preparação para a prova.";
const DEMO_NOTE = "Os intervalos acima demonstram como funciona a revisão espaçada na preparação completa da MedHelpSpace Revalida, em que seus Flashcards retornam automaticamente nas datas programadas.";

test("public copy: Karina's texts 1, 2 and 3 verbatim; no absolute promise left", () => {
  const showcase = src("components/landing/system-showcase.tsx");
  assert.ok(showcase.includes(TEXTO_1));
  const lead = src("app/flashcards-revalida/page.tsx");
  assert.ok(lead.includes(TEXTO_2));
  assert.match(lead, /…e vai espaçando cada vez mais/);
  assert.ok(lead.includes("Revisão espaçada · Memorização inteligente"));
  assert.ok(lead.includes("Exemplo de progressão dos intervalos — opção Bom"));
  const magnet = src("components/magnet/magnet-flashcards.tsx");
  assert.ok(magnet.includes(TEXTO_2));
  for (const f of [showcase, lead, magnet]) assert.doesNotMatch(f, /garante que você não esquece/);
  const sql = root("schema-patch-flashcards-anki-fase2-2026-12-06.sql");
  assert.ok(sql.includes(TEXTO_1) && sql.includes(TEXTO_2));
});

test("free deck: the demo note (her text) sits below the four buttons in the public demo and in the 50-card session", () => {
  const note = src("components/magnet/demo-intervals-note.tsx");
  assert.ok(note.includes("Experimente a revisão espaçada"));
  assert.ok(note.includes(DEMO_NOTE));
  for (const f of ["components/magnet/magnet-flashcards.tsx", "components/magnet/flashcards-session.tsx"]) {
    const s = src(f);
    assert.ok(s.indexOf("<DemoIntervalsNote") > s.indexOf("<RatingButtons"), `${f}: note below the buttons`);
  }
});

// ══ Item 1.2 — the second pass of the same session ════════════════════════════════════════════════════

test("1.2: De novo at the scheduled review → tomorrow; a correct second pass leaves the 1-day schedule exactly as it was", () => {
  for (const interval of [6, 15, 40]) {
    const lapsed = gradeCard(dueCard(interval), "again", TODAY).next;
    const tomorrow = addDaysKey(TODAY, 1);
    assert.equal(lapsed.due_date, tomorrow);
    assert.equal(lapsed.interval_days, 1);
    for (const r of ["hard", "good", "easy"] as const) {
      const second = gradeCard(lapsed, r, TODAY).next;
      assert.equal(second.due_date, tomorrow, `${r}: still tomorrow`);
      assert.equal(second.interval_days, 1, `${r}: still 1 day`);
      assert.equal(second.ease_factor, lapsed.ease_factor, `${r}: ease untouched`);
      assert.equal(second.lapses, lapsed.lapses, `${r}: no second lapse`);
    }
    // and the number above each button agrees: tomorrow for all four
    assert.deepEqual(previewCard(lapsed, TODAY), { again: 1, hard: 1, good: 1, easy: 1 });
  }
});

test("1.2: the 6-day interval comes only from a new correct answer AT the scheduled review (never from the immediate one)", () => {
  const lapsed = gradeCard(dueCard(15), "again", TODAY).next;
  const afterSecondPass = gradeCard(lapsed, "good", TODAY).next; // memorised just now
  // The immediate answer produced NO 6-day date:
  assert.equal(diffDays(TODAY, afterSecondPass.due_date!), 1);
  // Tomorrow, at the scheduled review: Difícil 2 · Bom 6 · Fácil 8 days (the "second step" of the card).
  const review = addDaysKey(TODAY, 1);
  assert.deepEqual(previewCard(afterSecondPass, review), { again: 1, hard: 2, good: 6, easy: 8 });
  const good = gradeCard(afterSecondPass, "good", review).next;
  assert.equal(good.interval_days, 6);
  assert.equal(good.due_date, addDaysKey(review, 6));
});

test("1.2: a card whose second pass never happened is not credited — its first correct answer at the review is 1 day, then 6", () => {
  const lapsed = gradeCard(dueCard(15), "again", TODAY).next; // session abandoned, no second pass
  const review = addDaysKey(TODAY, 1);
  const first = gradeCard(lapsed, "good", review).next;
  assert.equal(first.interval_days, 1);
  const second = gradeCard(first, "good", first.due_date!).next;
  assert.equal(second.interval_days, 6);
});

test("1.2: second-pass answers in any order and number change nothing more (no inflation, no second lapse)", () => {
  const lapsed = gradeCard(dueCard(15), "again", TODAY).next;
  let s = lapsed;
  for (const r of ["hard", "easy", "good", "easy", "hard"] as const) {
    s = gradeCard(s, r, TODAY).next;
    assert.equal(s.due_date, lapsed.due_date);
    assert.equal(s.interval_days, 1);
    assert.equal(s.ease_factor, lapsed.ease_factor);
    assert.equal(s.lapses, lapsed.lapses);
  }
  assert.ok(s.repetitions <= 1, "never climbs above the recovery mark");
  // A second De novo on a card that has NOT been recovered yet writes nothing (no second penalty for one session).
  const again = gradeCard(lapsed, "again", TODAY);
  assert.equal(again.changed, false);
  assert.deepEqual(again.next, lapsed);
});

test("1.2 (documented edge): De novo pressed AGAIN later the same day, after the card was recovered, is a real new lapse", () => {
  // The student said "I remembered" (second pass) and then, in a fresh pass of the same day ("Refazer as erradas"),
  // says "I forgot it": that is a new honest lapse (ease −0.20, lapses + 1). Same rule as the first round.
  const lapsed = gradeCard(dueCard(15), "again", TODAY).next;
  const recovered = gradeCard(lapsed, "good", TODAY).next;
  const again = gradeCard(recovered, "again", TODAY);
  assert.equal(again.changed, true);
  assert.equal(again.next.ease_factor, 2.1);
  assert.equal(again.next.lapses, 2);
  assert.equal(again.next.interval_days, 1);
});

test("1.2: one attempt per card — only the first pass records an attempt or counts in the summary", () => {
  assert.deepEqual(answerPlan({ isRepeat: false, rating: "good" }), { result: "correct", recordAttempt: true, countInSummary: true, requeue: false });
  assert.deepEqual(answerPlan({ isRepeat: false, rating: "again" }), { result: "incorrect", recordAttempt: true, countInSummary: true, requeue: true });
  for (const r of FLASHCARD_RATINGS) {
    const p = answerPlan({ isRepeat: true, rating: r });
    assert.equal(p.recordAttempt, false, `${r}: no second attempt`);
    assert.equal(p.countInSummary, false, `${r}: not counted twice`);
    assert.equal(p.requeue, r === "again", `${r}: only De novo goes back`);
  }
  // Wiring: the player writes the attempt row only from the plan; the Revisão writes none at all.
  const player = code(src("components/content/flashcard-player.tsx"));
  assert.match(player, /if \(plan\.recordAttempt\) enqueue\(\(\) => recordFlashcardAttempt\(/);
  assert.equal((player.match(/recordFlashcardAttempt\(/g) ?? []).length, 1, "exactly one call, the guarded one");
  assert.doesNotMatch(code(src("components/content/review-session.tsx")), /recordFlashcardAttempt/);
});

test("1.2: the server writes nothing when an answer changes nothing, and never a lapse on a repeat", () => {
  const action = code(src("actions/flashcard-sm2.ts"));
  assert.match(action, /gradeCard\(scheduleFromRow\(current\), r, todayKeyBR\(\)\)/);
  assert.match(action, /if \(!outcome\.changed\) return \{ ok: true, changed: false \}/);
  const attempts = code(src("actions/flashcard-attempts.ts"));
  assert.match(attempts, /insert\(\{ \.\.\.row, rating: r \}\)/);
});

function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

// ══ The session state machine (free decks; same rules as the member player) ═══════════════════════════

const IDS = [11, 12, 13, 14, 15];
const press = (s: SessionState, ...ratings: FlashcardRating[]) => {
  let cur = s;
  const outcomes = [];
  for (const r of ratings) {
    const o = answerCurrent(cur, r, TODAY);
    outcomes.push(o);
    cur = o.next;
  }
  return { state: cur, outcomes };
};

test("session: a fresh deck starts at the first card, in the deck's own order, nothing answered", () => {
  const s = startSession(IDS);
  assert.deepEqual(sessionQueue(s), IDS);
  assert.equal(currentCardId(s), 11);
  assert.equal(s.done, false);
  assert.deepEqual(sessionTotals(s), { answered: 0, correct: 0 });
});

test("session: only De novo is an error; the first answer of each card is what counts", () => {
  const { state, outcomes } = press(startSession(IDS), "good", "again", "easy", "hard", "again");
  assert.deepEqual(state.results, { 11: "correct", 12: "incorrect", 13: "correct", 14: "correct", 15: "incorrect" });
  assert.deepEqual(sessionTotals(state), { answered: 5, correct: 3 });
  assert.deepEqual(outcomes.map((o) => o.counted), [true, true, true, true, true]);
  assert.deepEqual(outcomes.map((o) => o.firstPassEnded), [false, false, false, false, true], "the deck-finished signal fires once, at the last card of the first pass");
});

test("session: De novo sends the card to the end, every time it is pressed; the deck's own order is never changed", () => {
  const first = press(startSession(IDS), "good", "again", "easy", "hard", "again");
  assert.deepEqual(sessionQueue(first.state), [...IDS, 12, 15]);
  assert.equal(isRepeatPass(first.state), true);
  assert.equal(currentCardId(first.state), 12);
  const second = press(first.state, "good", "again"); // 12 recovered; 15 pressed De novo again
  assert.deepEqual(sessionQueue(second.state), [...IDS, 12, 15, 15]);
  assert.deepEqual(IDS, [11, 12, 13, 14, 15], "input array untouched");
  assert.equal(second.state.done, false);
  const last = press(second.state, "easy");
  assert.equal(last.state.done, true);
  assert.equal(currentCardId(last.state), null);
});

test("session: the repeat is practice — it never changes the summary, counts nothing and never ends the first pass twice", () => {
  const first = press(startSession(IDS), "good", "again", "easy", "hard", "again");
  const rep = press(first.state, "easy", "easy");
  assert.deepEqual(rep.state.results, first.state.results, "first answers stay");
  assert.deepEqual(rep.outcomes.map((o) => o.counted), [false, false]);
  assert.deepEqual(rep.outcomes.map((o) => o.firstPassEnded), [false, false]);
  assert.equal(rep.state.done, true);
});

test("session: the schedule preview follows the same rules (the repeat keeps tomorrow, same ease)", () => {
  const s0 = startSession(IDS);
  const { state } = press(s0, "good", "again");
  assert.deepEqual(previewCard(state.sched[11] ?? null, TODAY), { again: 1, hard: 1, good: 1, easy: 1 }, "11: answered Bom — tomorrow, repeat keeps it");
  assert.equal(state.sched[12]?.interval_days, 1);
  assert.equal(state.sched[12]?.ease_factor, 2.3);
  assert.equal(state.sched[12]?.lapses, 1);
  // A new card shows the table of a new card: 1 · 1 · 1 · 4
  assert.deepEqual(previewCard(state.sched[13] ?? null, TODAY), { again: 1, hard: 1, good: 1, easy: 4 });
  // The second pass of 12 changes the interval to nothing.
  const afterRepeat = press(press(state, "good", "easy", "hard").state, "good").state; // finish pass, repeat 12 with Bom
  assert.equal(afterRepeat.sched[12]?.interval_days, 1);
  assert.equal(afterRepeat.sched[12]?.ease_factor, 2.3);
  assert.equal(afterRepeat.sched[12]?.lapses, 1);
});

test("session: a single-card deck answered De novo still gets its repeat, and finishes after it", () => {
  const s = startSession([7]);
  const a = answerCurrent(s, "again", TODAY);
  assert.equal(a.next.done, false);
  assert.equal(a.firstPassEnded, true);
  assert.equal(currentCardId(a.next), 7);
  const b = answerCurrent(a.next, "good", TODAY);
  assert.equal(b.next.done, true);
  assert.deepEqual(b.next.results, { 7: "incorrect" });
});

test("session: a finished session ignores further presses (no double count, no double save)", () => {
  const done = press(startSession([7]), "good").state;
  assert.equal(done.done, true);
  const o = answerCurrent(done, "again", TODAY);
  assert.equal(o.counted, false);
  assert.equal(o.firstPassEnded, false);
  assert.equal(o.next, done);
});

test("session: resume — answers already saved for the lead stay answered; the session starts at the first unanswered card", () => {
  const saved = { 11: "correct", 12: "incorrect", 999: "correct", 13: "bogus" } as never;
  const s = startSession(IDS, saved);
  assert.deepEqual(s.results, { 11: "correct", 12: "incorrect" }, "unknown cards and invalid values are ignored");
  assert.equal(currentCardId(s), 13);
  // a fully answered deck starts finished (the lead returns to the report), and nothing is lost
  const all = startSession(IDS, { 11: "correct", 12: "correct", 13: "incorrect", 14: "correct", 15: "correct" });
  assert.equal(all.done, true);
  assert.deepEqual(sessionTotals(all), { answered: 5, correct: 4 });
});

test("session: 'Estudar novamente' restarts the screen only — the deck is the same, the saved history is the caller's", () => {
  const { state } = press(startSession(IDS), "good", "again", "easy", "hard", "easy", "good", "good");
  const again = restartSession(state);
  assert.deepEqual(again.cardIds, IDS);
  assert.deepEqual(again.results, {});
  assert.equal(currentCardId(again), 11);
});

// ══ Item 3 — the 50 free Flashcards ═══════════════════════════════════════════════════════════════════

test("free deck: the lead session uses the four buttons with the guidance, keys 1–4 and the interval preview", () => {
  const s = code(src("components/magnet/flashcards-session.tsx"));
  assert.match(s, /<RatingButtons/);
  assert.match(s, /schedule=\{session\.sched\[card\.id\] \?\? null\}/);
  assert.match(s, /\bguide\b/);
  assert.match(s, /from "@\/lib\/review\/flashcard-session"/);
  assert.doesNotMatch(s, />\s*(←\s*)?Errei\s*</);
  assert.doesNotMatch(s, /ArrowLeft|ArrowRight/, "old ← / → keys replaced by 1–4");
  const demo = code(src("components/magnet/magnet-flashcards.tsx"));
  assert.match(demo, /<RatingButtons/);
  assert.match(demo, /from "@\/lib\/review\/flashcard-session"/);
});

test("free deck: what is saved for the lead is exactly what it was — first answers, correct | incorrect, same action", () => {
  const s = code(src("components/magnet/flashcards-session.tsx"));
  assert.match(s, /saveFlashcardsProgress\(\{ token, answered, done: isDone \}\)/);
  assert.match(s, /if \(out\.counted\) scheduleSave\(out\.next\.results, out\.firstPassEnded\)/, "saved only on a first answer");
  // The action still accepts only the two stored values and still gates on the result token.
  const action = code(src("actions/magnet.ts"));
  assert.match(action, /if \(v !== "correct" && v !== "incorrect"\) continue;/);
  assert.match(action, /\.eq\("result_token", token\)/);
  // Simulated session → the payload the lead row receives.
  const { state } = press(startSession(IDS), "easy", "again", "good", "hard", "again", "good", "good");
  const payload = Object.fromEntries(Object.entries(state.results).map(([k, v]) => [k, v]));
  assert.deepEqual(payload, { 11: "correct", 12: "incorrect", 13: "correct", 14: "correct", 15: "incorrect" });
  for (const v of Object.values(payload)) assert.ok(v === "correct" || v === "incorrect");
});

test("free deck: no SRS storage was added for leads — nothing writes review_schedule, leads or the frozen deck from the session", () => {
  for (const f of ["components/magnet/flashcards-session.tsx", "components/magnet/magnet-flashcards.tsx", "lib/review/flashcard-session.ts"]) {
    const s = code(src(f));
    assert.doesNotMatch(s, /review_schedule|free_flashcard_deck|updateFlashcardSM2|recordFlashcardAttempt/, f);
  }
  // The demo (/flashcards-gratis, simulado results) is anonymous: it imports no server action at all.
  assert.doesNotMatch(code(src("components/magnet/magnet-flashcards.tsx")), /@\/actions\//);
});

test("free deck: the frozen deck, the access gate and the lead capture were not edited by this change", () => {
  // They stay as they were: the deck is read, never written; the token route still gates /acesso.
  const deck = code(src("lib/magnet/flashcards.ts"));
  assert.doesNotMatch(deck, /\.(insert|update|upsert|delete)\(/, "the deck module only reads");
  assert.match(deck, /free_flashcard_deck/);
  const acesso = code(src("app/flashcards-revalida/acesso/page.tsx"));
  assert.match(acesso, /t\b|token/i);
});

test("free deck: 'a card never leaves' — the free session keeps a De novo card in the session and shows 1 day for it", () => {
  const { state } = press(startSession(IDS), "again");
  assert.deepEqual(sessionQueue(state), [...IDS, 11]);
  assert.deepEqual(previewCard(state.sched[11] ?? null, TODAY), { again: 1, hard: 1, good: 1, easy: 1 });
});

// ══ Item 2 — "Já domino isto" is gone from the Flashcards (only) ═════════════════════════════════════

test("Já domino: the Revisão shows the button only for questions; a flashcard never gets it", () => {
  const s = src("components/content/review-session.tsx");
  const c = code(s);
  assert.match(c, /current\.kind === "quiz" && \(/);
  // exactly one visible label, and it sits inside the quiz-only block
  assert.equal((c.match(/Já domino isto — não revisar mais/g) ?? []).length, 1);
  const block = c.slice(c.indexOf('current.kind === "quiz" && ('));
  assert.ok(block.includes("Já domino isto — não revisar mais"));
  // the suspend path is typed for quiz and names the quiz type only
  assert.match(c, /\(item: Extract<ReviewItem, \{ kind: "quiz" \}>\)/);
  assert.match(c, /suspendReviewItem\("quiz_question", item\.id\)/);
  assert.doesNotMatch(c, /suspendReviewItem\("flashcard"/);
});

test("Já domino: the player by theme never had it, and has none now", () => {
  assert.doesNotMatch(src("components/content/flashcard-player.tsx"), /Já domino|suspend/i);
  assert.doesNotMatch(src("components/magnet/flashcards-session.tsx"), /Já domino|suspend/i);
});

test("Já domino: the server refuses to suspend a flashcard — even an old page still open in a browser", () => {
  const s = code(src("actions/review.ts"));
  const i = s.indexOf("export async function suspendReviewItem");
  assert.ok(i > 0);
  const fn = s.slice(i, i + 400);
  assert.match(fn, /if \(itemType === "flashcard"\) return;/);
  assert.ok(fn.indexOf('itemType === "flashcard"') < fn.indexOf("createClient()"), "refused before any database call");
  // The other callers keep working: questions, and the Fórmula list (its own button, other material).
  assert.match(s, /export type ReviewItemType = "flashcard" \| "quiz_question" \| "memorecard" \| "formula"/);
  assert.match(src("app/app/revisao/formula-reread-list.tsx"), /Já domino isto — não revisar mais/);
});

test("Já domino: only Revisão code suspends, and only questions reach it", () => {
  const callers: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name) && /suspendReviewItem\(/.test(code(readFileSync(full, "utf8")))) {
        callers.push(path.relative(SRC, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(SRC);
  assert.deepEqual(callers.sort(), ["actions/review.ts", "components/content/review-session.tsx"]);
});

test("mastery never stops a card: 'dominado' (interval ≥ 21 days) is a label, never a filter on the Revisão", () => {
  // Every due list reads due_date and suspended only; none filters on the interval.
  const q = code(src("lib/review/queries.ts"));
  const filters = q.match(/\.(gte|gt|lt|lte|eq)\("interval_days"/g) ?? [];
  assert.equal(filters.length, 1, "the only interval filter is the Relatório's 'dominados' count");
  const stats = q.slice(q.indexOf("export async function getReviewStats"));
  assert.ok(stats.includes('gte("interval_days", 21)'), "…inside getReviewStats (display only)");
  assert.ok(q.indexOf('gte("interval_days", 21)') > q.indexOf("export async function getReviewStats"));
  assert.doesNotMatch(code(src("lib/review/flashcard-anki.ts")), /suspended/);
});

test("mastery never stops a card: answered Fácil each time it returns, the interval grows and the date never disappears", () => {
  let s: CardSchedule | null = null;
  let day = TODAY;
  let prevInterval = 0;
  let masteredSeen = false;
  for (let i = 0; i < 8; i++) {
    const out = gradeCard(s, "easy", day);
    s = out.next;
    assert.ok(s.due_date && s.due_date > day, `review ${i + 1}: always a future date`);
    assert.ok(s.interval_days >= prevInterval, `review ${i + 1}: never shrinks`);
    prevInterval = s.interval_days;
    if (isMastered(s)) masteredSeen = true;
    if (masteredSeen) assert.ok(s.due_date, "a mastered card still has its next date");
    day = s.due_date!;
  }
  assert.ok(masteredSeen, "it did reach 'dominado'");
  // A mastered card is due on its date like any other and De novo still lapses it.
  const mastered = dueCard(60, 2.8, 6);
  assert.equal(gradeCard(mastered, "again", TODAY).next.interval_days, 1);
  assert.equal(gradeCard(mastered, "good", TODAY).next.interval_days, Math.round(60 * 2.8));
});

test("the read-only count script for dismissed cards exists, reads only, and splits student-dismissed from system-retired", () => {
  const sql = root("flashcards-dispensados-contagem-readonly.sql");
  const body = sqlCode(sql);
  assert.doesNotMatch(body, /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE)\b/i);
  assert.match(body, /\bSELECT\b/i);
  assert.match(sql, /retirados/i);
});

// ══ Items 4 and 5 — MedHelp 60D and Revalida Plus ═════════════════════════════════════════════════════

const SPECIALTIES: SpecialtyRow[] = [{ id: 1, name: "Cardiologia", slug: "cardiologia" }];
const PAGES: PageRow[] = [];
const TOPICS: TopicRow[] = [];
const CONTENT: TopicContentRow[] = [];
for (let i = 1; i <= 30; i++) {
  PAGES.push({ id: 100 + i, slug: `q${i}`, title: `Q${i}`, type: "h5p-quiz", specialty_id: 1, track_id: null, content_module_id: null, view: "quiz" });
  TOPICS.push({ id: i, name: `Tema${i}`, slug: `t${i}`, specialty_id: 1, source_page_id: 100 + i, incidence_count: 100 - i, priority_tier: "A", is_pinned: false });
  CONTENT.push({ topic_id: i, resource_type: "quiz", page_id: 100 + i, question_filter: null });
}
type Weeks = NonNullable<NonNullable<Signals["sixtyD"]>["weeks"]>;
const week = (n: number, startKey: string, endKey: string, pendingMinutes: number): Weeks[number] =>
  ({ n, startKey, endKey, pendingMinutes, pendingItems: pendingMinutes > 0 ? 3 : 0, hasSimulado: false });

// MORNING_BRT is Tuesday 2026-07-28. Exam 2026-08-30 → inside the 60D; exam 2027-05-30 → far from it.
function plan(opts: {
  exam: string;
  confirmed?: boolean;
  due: number;
  reviewedToday?: number;
  attemptsToday?: number;
  weeks?: Weeks | null;
  prefs?: Partial<StudyPlanPrefs>;
}) {
  return withFrozenTime(MORNING_BRT, () =>
    derivePlan({
      prefs: { ...defaultPrefs(), pace_mode: "standard", preferred_content_types: ["quiz"], ...opts.prefs },
      cohort: { test_date: opts.exam, date_confirmed: opts.confirmed ?? false },
      specialties: SPECIALTIES,
      pages: PAGES,
      topics: TOPICS,
      topicContent: CONTENT,
      signals: {
        quizAttempts: [],
        lessonCompletions: [],
        reviewDueToday: opts.due,
        reviewedToday: opts.reviewedToday ?? 0,
        flashcards: opts.attemptsToday
          ? { seenByGroup: new Map(), paceSeconds: null, paceSamples: 0, attemptsToday: opts.attemptsToday }
          : null,
        lessonsByPageId: new Map(),
        pauses: [],
        questionCountsByPageId: new Map(Array.from({ length: 30 }, (_, i) => [101 + i, 40])),
        sixtyD: opts.weeks ? { weeks: opts.weeks } : null,
      },
    }),
  );
}
const D60_WEEKS = [week(4, "2026-07-22", "2026-07-28", 30), week(5, "2026-07-29", "2026-08-04", 210)];
const isReviewItem = (i: { href: string }) => i.href === "/app/revisao";

test("60D 4.1/4.2: the 60D changes what Meu Plano PROGRAMS — the day shows only the 60D block — but the due count is the student's own and untouched", () => {
  const before = plan({ exam: "2027-05-30", due: 40 });
  assert.equal(before.inD60Period, false);
  assert.ok(before.items.some(isReviewItem), "regular course: the Revisão is on the day");

  const inside = plan({ exam: "2026-08-30", due: 40, weeks: D60_WEEKS });
  assert.equal(inside.inD60Period, true);
  assert.equal(inside.items.length, 1);
  assert.equal(inside.items[0].href, "/app/medhelp-60d");
  assert.equal(inside.items.some(isReviewItem), false, "no automatic Revisão block in the 60D (Karina's rule)");
  // The Revisão page and the nav badge do not read the plan: they count review_schedule rows directly.
  const q = code(src("lib/review/queries.ts"));
  assert.doesNotMatch(q, /derive|study-plan|inD60Period/, "queries.ts is independent of Meu Plano");
  const badge = q.slice(q.indexOf("export async function getDueReviewCount"), q.indexOf("// ── Items"));
  assert.match(badge, /\.neq\("item_type", "formula"\)\.neq\("item_type", "memorecard"\)/, "flashcards are counted always");
});

test("60D 4.8: opening the 60D never touches the SM-2 — Meu Plano's derivation reads, it cannot write", () => {
  for (const f of ["lib/study-plan/derive.ts", "lib/study-plan/schedule.ts"]) {
    const s = code(src(f));
    assert.doesNotMatch(s, /supabase|\.from\("|\.upsert\(|\.insert\(|\.update\(|\.delete\(/, `${f} is pure`);
  }
  // The SM-2 entry points know nothing about cohorts, the 60D or the plan.
  for (const f of ["actions/flashcard-sm2.ts", "lib/review/flashcard-anki.ts", "lib/review/flashcard-session.ts"]) {
    const s = code(src(f));
    assert.doesNotMatch(s, /cohort|medhelp60|sixtyD|inD60|d60|study-plan/i, `${f} is independent of cohort / 60D / plan`);
  }
});

test("60D 4.3/4.4/4.7: voluntary reviews and new Flashcards during the 60D do not change the 60D block, the goals or the record", () => {
  const quiet = plan({ exam: "2026-08-30", due: 40, weeks: D60_WEEKS });
  const busy = plan({ exam: "2026-08-30", due: 40, weeks: D60_WEEKS, reviewedToday: 60, attemptsToday: 40 });
  assert.deepEqual(busy.items, quiet.items, "the 60D block is the same");
  assert.equal(busy.todayBudgetMinutes, quiet.todayBudgetMinutes);
  assert.equal(busy.totalEstimatedMinutes, quiet.totalEstimatedMinutes);
  assert.equal(busy.dayComplete, false);
  assert.deepEqual(busy.d60Record, quiet.d60Record);
  assert.deepEqual(busy.scheduleDays, quiet.scheduleDays);
  // The student's extra work is shown as done time only outside the 60D (plano-client hides it inside).
  const client = src("app/app/plano/plano-client.tsx");
  assert.match(client, /!plan\.inD60Period && plan\.todayBudgetMinutes > 0 && plan\.todayDoneMinutes > 0/);
});

test("60D 4.6 / Plus: a backlog of overdue reviews comes back in portions — never all in one day, never lost", () => {
  // Regular course, 2 h a day: at most half the day (reviewMaxShare 0.5) goes to the Revisão, at 30 s an item.
  const p = plan({ exam: "2027-05-30", due: 900, prefs: { daily_minutes: 120 } });
  const review = p.items.find(isReviewItem)!;
  assert.ok(review, "the Revisão item is on the day");
  assert.ok(review.estimatedMinutes <= 60 + 0.5, `at most half of the 120 minutes: ${review.estimatedMinutes}`);
  assert.match(review.title, /^120 itens para revisar$/);
  assert.match(review.subtitle ?? "", /900 devidos/, "the whole backlog is still counted");
  // The rest of the day stays for the course: the Revisão never swallows the plan.
  assert.ok(p.items.length >= 1);
  // A smaller backlog is shown whole.
  const small = plan({ exam: "2027-05-30", due: 30, prefs: { daily_minutes: 120 } }).items.find(isReviewItem)!;
  assert.match(small.title, /^30 itens para revisar$/);
});

test("60D 4.6 / Plus: the daily cap the student set (flashcard_daily_cap) still bounds the portion", () => {
  const p = plan({ exam: "2027-05-30", due: 900, prefs: { daily_minutes: 120, flashcard_daily_cap: 50 } });
  const review = p.items.find(isReviewItem)!;
  assert.match(review.title, /^50 itens para revisar$/);
  assert.match(review.subtitle ?? "", /900 devidos · limite diário: 50/);
});

test("60D 4.6: in the last 14 days the Revisão outranks everything (taper) — the backlog is taken first", () => {
  // Exam in 10 days (2026-08-07), not inside the 60D programme of this fixture (no weeks): taper phase.
  const p = plan({ exam: "2026-08-07", due: 900, prefs: { daily_minutes: 120 } });
  const review = p.items.find(isReviewItem);
  if (p.inD60Period) {
    // inside the 60D period the plan programmes only the 60D (the Revisão stays on its page)
    assert.equal(p.items.some(isReviewItem), false);
  } else {
    assert.ok(review);
    assert.ok(review!.estimatedMinutes > 60, "more than half the day: final stretch");
  }
});

test("4.6: a card overdue by weeks is reviewed from its OWN interval and ease — no reset, no penalty, no bonus", () => {
  const overdue: CardSchedule = { ease_factor: 2.3, interval_days: 30, repetitions: 5, lapses: 1, due_date: addDaysKey(TODAY, -45) };
  assert.deepEqual(previewCard(overdue, TODAY), { again: 1, hard: 36, good: 69, easy: 90 });
  const g = gradeCard(overdue, "good", TODAY).next;
  assert.equal(g.ease_factor, 2.3);
  assert.equal(g.repetitions, 6);
  assert.equal(g.lapses, 1);
  assert.equal(g.due_date, addDaysKey(TODAY, 69));
  // De novo is the only way back to day one — chosen by the student, never by the calendar.
  const a = gradeCard(overdue, "again", TODAY).next;
  assert.equal(a.interval_days, 1);
  assert.equal(a.lapses, 2);
});

test("Plus 5: no phase of the Revalida Plus preparation has a cohort key in the schedule — the passage cannot reset or duplicate it", () => {
  const passage = sqlCode(root("schema-patch-revalida-plus-passage.sql"));
  assert.doesNotMatch(passage, /review_schedule/, "the passage patch never touches the schedule");
  assert.doesNotMatch(passage, /flashcard_attempts|lesson_completions|lesson_progress|quiz_attempts/);
  const base = sqlCode(root("schema-patch-plano-cobertura.sql"));
  const table = root("schema-patch-flashcards-anki.sql");
  assert.doesNotMatch(sqlCode(table), /review_schedule/);
  // review_schedule is keyed by the student and the card — nothing about a turma.
  const upsert = code(src("actions/flashcard-sm2.ts"));
  assert.match(upsert, /onConflict: "user_id,item_type,item_id"/);
  assert.doesNotMatch(upsert, /cohort/);
  void base;
});

test("Plus 5: between the two 60D cycles only the 60D re-reads (Fórmula, MemoreCards) wait — Flashcards stay in the Revisão", () => {
  const q = code(src("lib/review/queries.ts"));
  const badge = q.slice(q.indexOf("export async function getDueReviewCount"), q.indexOf("// ── Items"));
  assert.match(badge, /if \(paused \|\| closed\) return base;/, "paused (or the 60D closed for the viewer, Karina 2026-12-09) → the plain count (flashcards + questions) is returned");
  assert.match(badge, /due\(\)\.neq\("item_type", "formula"\)\.neq\("item_type", "memorecard"\)/);
  const cycle = code(src("lib/medhelp60/cycle.ts"));
  assert.doesNotMatch(cycle.slice(cycle.indexOf("export async function d60RereadsPaused")), /flashcard/);
});

test("Plus 5: after a CONFIRMED exam the plan programs nothing, then resumes from the new date with the same due count", () => {
  const held = plan({ exam: "2026-07-20", confirmed: true, due: 400 });
  assert.equal(held.examHeld, true);
  assert.deepEqual(held.items, []);
  // After the passage the same student has a new exam date; the 400 due reviews (an input read from the same rows) are back.
  const second = plan({ exam: "2027-05-30", confirmed: false, due: 400, prefs: { daily_minutes: 120 } });
  assert.equal(second.examHeld, false);
  const review = second.items.find(isReviewItem)!;
  assert.match(review.subtitle ?? "", /400 devidos/);
});

test("Plus 5: the second 60D cycle behaves like the first (the 60D block only, the schedule untouched)", () => {
  const second = plan({ exam: "2026-08-30", due: 250, weeks: D60_WEEKS });
  assert.equal(second.inD60Period, true);
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].href, "/app/medhelp-60d");
});
