/**
 * Flashcards — four buttons, Anki style (Karina 2026-12-03, test environment).
 * De novo / Difícil / Bom / Fácil; only De novo is an error; next interval above each button;
 * keys 1–4; the in-session repetition never inflates the schedule; no premature "dominado";
 * existing schedules keep their interval and ease.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  gradeCard,
  previewCard,
  nextCardSm2,
  ratingResult,
  toRating,
  formatInterval,
  isMastered,
  scheduleFromRow,
  RATING_META,
  FLASHCARD_RATINGS,
  NEW_CARD,
  type CardSchedule,
  type FlashcardRating,
} from "@/lib/review/flashcard-anki";
import { nextSm2 } from "@/lib/review/sm2";
import { addDaysKey, diffDaysKey } from "@/lib/br-date";
import { TIPS } from "@/lib/onboarding/tips";

const TODAY = "2026-12-06";
const src = (...p: string[]) => readFileSync(path.join(process.cwd(), "src", ...p), "utf8");
const root = (...p: string[]) => readFileSync(path.join(process.cwd(), "..", ...p), "utf8");

/** A card that is due today, at `interval` days with `ease`, already past the first two steps. */
function dueCard(interval: number, ease = 2.5, repetitions = 3): CardSchedule {
  return { ease_factor: ease, interval_days: interval, repetitions, lapses: 0, due_date: TODAY };
}
const days = (s: CardSchedule | null) => previewCard(s, TODAY);

// ── Intervals (the table approved by Karina as a starting point) ───────────────────────────

test("new card: De novo 1 · Difícil 1 · Bom 1 · Fácil 4 days", () => {
  assert.deepEqual(days(null), { again: 1, hard: 1, good: 1, easy: 4 });
});

test("card at 6 days (ease 2.5): 1 · 7 · 15 · 20 — the values in her print", () => {
  assert.deepEqual(days(dueCard(6)), { again: 1, hard: 7, good: 15, easy: 20 });
});

test("card at 15 days (ease 2.5): 1 · 18 · 38 · 49", () => {
  assert.deepEqual(days(dueCard(15)), { again: 1, hard: 18, good: 38, easy: 49 });
});

test("card at 10 days (ease 2.5): 1 · 12 · 25 · 33", () => {
  assert.deepEqual(days(dueCard(10)), { again: 1, hard: 12, good: 25, easy: 33 });
});

test("second step (learned once, 1 day): 1 · 2 · 6 · 8", () => {
  assert.deepEqual(days(dueCard(1, 2.5, 1)), { again: 1, hard: 2, good: 6, easy: 8 });
});

test("Bom and De novo reproduce the old Acertei / Errei exactly (same intervals as before)", () => {
  for (const ease of [1.3, 1.5, 2.1, 2.5, 2.8]) {
    for (const reps of [0, 1, 2, 3, 5]) {
      for (const interval of [1, 2, 6, 9, 15, 40]) {
        const prev = { ease_factor: ease, interval_days: interval, repetitions: reps, lapses: 1 };
        const good = nextCardSm2(prev, "good");
        const old = nextSm2(prev, "correct");
        assert.deepEqual(good, old, `good ${JSON.stringify(prev)}`);
        const again = nextCardSm2(prev, "again");
        const oldWrong = nextSm2(prev, "incorrect");
        assert.equal(again.interval_days, oldWrong.interval_days);
        assert.equal(again.repetitions, oldWrong.repetitions);
        assert.equal(again.lapses, oldWrong.lapses);
        assert.equal(again.ease_factor, Math.round(oldWrong.ease_factor * 100) / 100);
      }
    }
  }
});

test("order is always De novo ≤ Difícil ≤ Bom < Fácil", () => {
  for (const ease of [1.3, 1.7, 2.5, 3.1]) {
    for (const reps of [0, 1, 2, 4]) {
      for (const interval of [1, 2, 4, 6, 12, 30, 90]) {
        const p = days({ ease_factor: ease, interval_days: interval, repetitions: reps, lapses: 0, due_date: TODAY });
        assert.ok(p.again <= p.hard && p.hard <= p.good && p.good < p.easy, JSON.stringify({ ease, reps, interval, p }));
      }
    }
  }
});

// ── Ease ────────────────────────────────────────────────────────────────────────────────

test("ease: De novo −0.20, Difícil −0.15, Bom 0, Fácil +0.15 — floor 1.3, two decimals", () => {
  const e = (r: FlashcardRating, ease = 2.5) => gradeCard(dueCard(6, ease), r, TODAY).next.ease_factor;
  assert.equal(e("again"), 2.3);
  assert.equal(e("hard"), 2.35);
  assert.equal(e("good"), 2.5);
  assert.equal(e("easy"), 2.65);
  assert.equal(e("again", 1.3), 1.3);
  assert.equal(e("hard", 1.3), 1.3);
  assert.equal(e("hard", 1.4), 1.3);
  assert.equal(e("again", 1.45), 1.3);
});

test("new card: De novo / Difícil / Bom all give 1 day but leave a different ease (and later intervals)", () => {
  const a = gradeCard(null, "again", TODAY).next;
  const h = gradeCard(null, "hard", TODAY).next;
  const g = gradeCard(null, "good", TODAY).next;
  assert.deepEqual([a.interval_days, h.interval_days, g.interval_days], [1, 1, 1]);
  assert.deepEqual([a.ease_factor, h.ease_factor, g.ease_factor], [2.3, 2.35, 2.5]);
  assert.deepEqual([a.repetitions, h.repetitions, g.repetitions], [0, 1, 1]);
  assert.deepEqual([a.lapses, h.lapses, g.lapses], [1, 0, 0]);
  // Then always Bom on the due day: the paths diverge.
  const path = (first: FlashcardRating) => {
    let s: CardSchedule = gradeCard(null, first, TODAY).next;
    let day = TODAY;
    const out: number[] = [s.interval_days];
    for (let i = 0; i < 3; i++) {
      day = s.due_date!;
      s = gradeCard(s, "good", day).next;
      out.push(s.interval_days);
    }
    return out;
  };
  assert.deepEqual(path("again"), [1, 1, 6, 14]);
  assert.deepEqual(path("hard"), [1, 6, 14, 33]);
  assert.deepEqual(path("good"), [1, 6, 15, 38]);
  assert.deepEqual(path("easy"), [4, 6, 16, 42]);
});

// ── Difícil = acerto; only De novo = erro ────────────────────────────────────────────────

test("only De novo is an error (stats, 'Só as que errei', Refazer as erradas)", () => {
  assert.equal(ratingResult("again"), "incorrect");
  assert.equal(ratingResult("hard"), "correct");
  assert.equal(ratingResult("good"), "correct");
  assert.equal(ratingResult("easy"), "correct");
  // "Só as que errei" lists repetitions = 0: Difícil never lands there, De novo always does.
  assert.ok(gradeCard(dueCard(6), "hard", TODAY).next.repetitions > 0);
  assert.equal(gradeCard(dueCard(6), "again", TODAY).next.repetitions, 0);
});

test("old two-button values map onto the four buttons; anything else is refused", () => {
  assert.equal(toRating("correct"), "good");
  assert.equal(toRating("incorrect"), "again");
  for (const r of FLASHCARD_RATINGS) assert.equal(toRating(r), r);
  assert.equal(toRating("great"), null);
  assert.equal(toRating(undefined), null);
});

// ── In-session repetition: no inflation ─────────────────────────────────────────────────

test("De novo, then the same card again today: never climbs, never a second lapse", () => {
  const lapsed = gradeCard(dueCard(15), "again", TODAY).next; // due tomorrow, reps 0, ease 2.3, lapses 1
  assert.equal(lapsed.due_date, addDaysKey(TODAY, 1));
  // The repetition in the session: every button keeps tomorrow.
  assert.deepEqual(days(lapsed), { again: 1, hard: 1, good: 1, easy: 1 });
  const again2 = gradeCard(lapsed, "again", TODAY);
  assert.equal(again2.changed, false, "a second De novo writes nothing");
  assert.deepEqual(again2.next, lapsed);
  for (const r of ["hard", "good", "easy"] as const) {
    const o = gradeCard(lapsed, r, TODAY);
    assert.equal(o.next.due_date, lapsed.due_date, `${r} keeps tomorrow`);
    assert.equal(o.next.interval_days, 1);
    assert.equal(o.next.ease_factor, 2.3, `${r} never changes ease on a repeat`);
    assert.equal(o.next.lapses, 1);
    assert.equal(o.next.repetitions, 1, "recovered (leaves 'Só as que errei'), like the old Errei → Acertei");
    // and passing it again later today changes nothing more
    const again = gradeCard(o.next, "easy", TODAY);
    assert.equal(again.changed, false);
  }
});

test("Refazer / Recomeçar the same day after a pass: nothing moves; a real De novo still lapses", () => {
  const passed = gradeCard(dueCard(6), "good", TODAY).next; // 15 days
  for (const r of ["hard", "good", "easy"] as const) {
    const o = gradeCard(passed, r, TODAY);
    assert.equal(o.changed, false);
    assert.deepEqual(o.next, passed);
    assert.equal(o.days, 15, "the preview shows the date already set");
  }
  const lapse = gradeCard(passed, "again", TODAY);
  assert.equal(lapse.changed, true);
  assert.equal(lapse.next.interval_days, 1);
  assert.equal(lapse.next.ease_factor, 2.3);
});

test("studying a theme again on a later day, before the date: no early climb", () => {
  const passed = gradeCard(dueCard(6), "easy", TODAY).next; // 20 days
  const later = addDaysKey(TODAY, 3);
  const o = gradeCard(passed, "easy", later);
  assert.equal(o.changed, false);
  assert.equal(o.days, 17);
  // on the due day it advances normally
  const onDue = gradeCard(passed, "good", passed.due_date!);
  assert.equal(onDue.changed, true);
  assert.equal(onDue.next.interval_days, Math.round(20 * 2.65));
});

// ── No premature "dominado" (interval ≥ 21 days, the Relatório's definition) ────────────

function firstMasteredDay(button: FlashcardRating, studyEveryDay: boolean): number {
  let s: CardSchedule | null = null;
  for (let d = 0; d < 120; d++) {
    const day = addDaysKey(TODAY, d);
    if (!studyEveryDay && s && s.due_date! > day) continue;
    // several passes the same day (De novo repetition, Refazer, Recomeçar) must not matter
    for (let k = 0; k < 3; k++) s = gradeCard(s, button, day).next;
    if (isMastered(s)) return d;
  }
  return -1;
}

test("Bom every time: dominado only at the 4th review, day 22 — studying daily changes nothing", () => {
  assert.equal(firstMasteredDay("good", false), 22);
  assert.equal(firstMasteredDay("good", true), 22);
});

test("Fácil every time: dominado at the 3rd review, day 12 — never within the first days", () => {
  assert.equal(firstMasteredDay("easy", false), 12);
  assert.equal(firstMasteredDay("easy", true), 12);
});

test("a card answered today is never 'dominada' (the old header counted every card not due today)", () => {
  for (const r of FLASHCARD_RATINGS) assert.equal(isMastered(gradeCard(null, r, TODAY).next), false);
  assert.equal(isMastered(gradeCard(dueCard(15), "again", TODAY).next), false);
  assert.equal(isMastered(dueCard(21)), true);
});

// ── Preview = what is written ───────────────────────────────────────────────────────────

test("the number above each button is the interval actually stored", () => {
  const states: (CardSchedule | null)[] = [
    null,
    dueCard(1, 2.5, 1),
    dueCard(6),
    dueCard(15, 1.9),
    { ...dueCard(6), due_date: addDaysKey(TODAY, 4) },
    gradeCard(dueCard(9), "again", TODAY).next,
  ];
  for (const s of states) {
    const p = previewCard(s, TODAY);
    for (const r of FLASHCARD_RATINGS) {
      const o = gradeCard(s, r, TODAY);
      assert.equal(p[r], o.days);
      assert.equal(diffDaysKey(TODAY, o.next.due_date!), o.days);
    }
  }
});

test("interval labels fit four buttons at 375 px", () => {
  assert.equal(formatInterval(1), "1 dia");
  assert.equal(formatInterval(7), "7 dias");
  assert.equal(formatInterval(30), "30 dias");
  assert.equal(formatInterval(38), "1,3 mês");
  assert.equal(formatInterval(75), "2,5 meses");
  assert.equal(formatInterval(400), "1,1 ano");
  for (const d of [1, 4, 15, 20, 49, 120, 365, 900]) assert.ok(formatInterval(d).length <= 9, formatInterval(d));
});

// ── Existing schedules are preserved ─────────────────────────────────────────────────────

test("a stored row is read as it is (ease arrives as a string), nothing reset", () => {
  const s = scheduleFromRow({ ease_factor: "2.18", interval_days: 23, repetitions: 4, lapses: 2, due_date: "2026-12-20" });
  assert.deepEqual(s, { ease_factor: 2.18, interval_days: 23, repetitions: 4, lapses: 2, due_date: "2026-12-20" });
  // Not due yet: any button but De novo keeps it exactly.
  for (const r of ["hard", "good", "easy"] as const) assert.deepEqual(gradeCard(s, r, TODAY).next, s);
  // Due: continues from its own interval and ease.
  const due = { ...s!, due_date: TODAY };
  assert.equal(gradeCard(due, "good", TODAY).next.interval_days, Math.round(23 * 2.18));
  assert.equal(scheduleFromRow(null), null);
  assert.deepEqual(NEW_CARD, { ease_factor: 2.5, interval_days: 1, repetitions: 0, lapses: 0 });
});

test("the patch never touches review_schedule and only adds an optional column", () => {
  const sql = root("schema-patch-flashcards-anki.sql").replace(/--.*$/gm, "");
  assert.doesNotMatch(sql, /review_schedule/i);
  assert.doesNotMatch(sql, /\bDELETE\b|\bTRUNCATE\b|\bDROP\b/i);
  assert.doesNotMatch(sql, /UPDATE\s+(public\.)?flashcard_attempts/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS rating text;/);
});

// ── UI wiring ──────────────────────────────────────────────────────────────────────────

test("player by theme and Revisão use the four buttons; Acertei/Errei gone from both", () => {
  for (const f of ["components/content/flashcard-player.tsx", "components/content/review-session.tsx"]) {
    const s = src(f);
    assert.match(s, /<RatingButtons/, f);
    assert.doesNotMatch(s, />\s*(←\s*)?Errei\s*</, f);
    assert.doesNotMatch(s, />\s*Acertei(\s*→)?\s*</, f);
    assert.doesNotMatch(s, /e.code === "Arrow(Left|Right)"/, `${f}: old ← / → shortcuts replaced by 1–4`);
  }
  const rb = src("components/content/rating-buttons.tsx");
  for (const k of ["Digit1", "Digit2", "Digit3", "Digit4"]) assert.match(rb, new RegExp(k));
  assert.match(rb, /1 \/ 2 \/ 3 \/ 4 para responder com o teclado/);
  assert.match(rb, /min-h-11/, "tap target ≥ 44 px");
  assert.match(rb, /grid-cols-4/, "four in a row, also at 375 px");
});

test("colours come only from the --rate-* tokens, defined for light AND dark", () => {
  const rb = src("components/content/rating-buttons.tsx");
  assert.doesNotMatch(rb, /#[0-9a-f]{3,8}\b|rgba?\(|\b(red|orange|green|blue|amber|emerald)-\d{2,3}\b/i);
  const css = src("app/globals.css");
  for (const r of ["again", "hard", "good", "easy"]) {
    for (const part of ["bg", "bg-hover", "fg", "border"]) {
      const n = (css.match(new RegExp(`--rate-${r}-${part}:`, "g")) ?? []).length;
      assert.equal(n, 2, `--rate-${r}-${part} in :root and .dark`);
    }
  }
});

test("the free 50-card deck now uses the same four buttons (Karina 2026-12-06, item 3) — see flashcards-anki-fase2.test.ts", () => {
  const fs = src("components/magnet/flashcards-session.tsx");
  assert.match(fs, /<RatingButtons/);
  assert.doesNotMatch(fs, />\s*(←\s*)?Errei\s*</);
});

// ── Tips: her four meanings, verbatim, in code AND in the database patch ─────────────────

test("quick tip carries her four meanings verbatim (lower case after the colon); database rows equal the code fallback", () => {
  const tip = TIPS.flashcards;
  assert.equal(tip.title, "Como funcionam os flashcards");
  assert.ok(tip.section, "section 'O que significa cada botão'");
  for (const r of FLASHCARD_RATINGS) {
    assert.ok(tip.section!.body.includes(`**${RATING_META[r].label}:** ${RATING_META[r].meaning}`), r);
  }
  assert.doesNotMatch(tip.body + tip.reviewNote, /\berrou\b|\bacertou\b/);
  const sql = root("schema-patch-flashcards-anki.sql");
  const sqlStr = (s: string) => s.replace(/'/g, "''");
  assert.ok(sql.includes(`'${sqlStr(tip.body)}'`), "body row = fallback");
  assert.ok(sql.includes(`'${sqlStr(tip.reviewNote!)}'`), "review row = fallback");
  assert.ok(sql.includes(`'${sqlStr(tip.section!.title)}'`), "section title row = fallback");
  // The four definitions were re-seeded in lower case, as she wrote them, by the second-round patch.
  const sql2 = root("schema-patch-flashcards-anki-fase2-2026-12-06.sql");
  assert.ok(sql2.includes(`E'${sqlStr(tip.section!.body).replace(/\n/g, "\\n")}'`), "section body row = fallback");
});
