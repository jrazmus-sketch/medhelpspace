import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { examCountdown } from "@/lib/exam-countdown";
import { todayKeyBR, diffDaysKey } from "@/lib/br-date";

// The home page's "Até a prova" counts Brazilian calendar days, like Meu Plano (2026-12-09: between 21h and
// 24h BRT the old instant-based count showed one day fewer than Meu Plano).

test("same count as Meu Plano all day long, including after 21h BRT", () => {
  // 08/12/2026 in Brazil at 10h, 20h59, 21h00 and 23h59 BRT (UTC-3) — exam 07/01/2027.
  for (const iso of ["2026-12-08T13:00:00Z", "2026-12-08T23:59:00Z", "2026-12-09T00:00:00Z", "2026-12-09T02:59:00Z"]) {
    const now = new Date(iso);
    const c = examCountdown("2027-01-07", true, now);
    assert.deepEqual(c, { days: 30, label: "7 jan 2027" }, iso);
    assert.equal(c!.days, diffDaysKey(todayKeyBR(now), "2027-01-07"), iso); // Meu Plano's own formula
  }
  // At 00h00 BRT on 09/12 it becomes 29.
  assert.equal(examCountdown("2027-01-07", true, new Date("2026-12-09T03:00:00Z"))!.days, 29);
});

test("the printed date is the stored calendar date (cohorts.test_date is a date column)", () => {
  const now = new Date("2026-12-08T13:00:00Z");
  for (const [v, label] of [["2027-01-07", "7 jan 2027"], ["2027-04-25", "25 abr 2027"], ["2028-12-31", "31 dez 2028"]]) {
    assert.equal(examCountdown(v, true, now)!.label, label, v);
  }
});

test("exam day is 0, never negative; nothing without a confirmed date", () => {
  assert.equal(examCountdown("2027-01-07", true, new Date("2027-01-07T15:00:00Z"))!.days, 0);
  assert.equal(examCountdown("2027-01-07", true, new Date("2027-01-10T15:00:00Z"))!.days, 0);
  assert.equal(examCountdown("2027-01-07", false), null);
  assert.equal(examCountdown("2027-01-07", null), null);
  assert.equal(examCountdown(null, true), null);
  assert.equal(examCountdown("", true), null);
  assert.equal(examCountdown("2027-13-45", true), null);
});

test("the home page uses it (no instant-based count left)", () => {
  const page = readFileSync(path.join(process.cwd(), "src/app/app/page.tsx"), "utf8");
  assert.match(page, /examCountdown\(activeCohort\?\.test_date, activeCohort\?\.date_confirmed, new Date\(nowMs\)\)/);
  assert.doesNotMatch(page, /new Date\(activeCohort\.test_date\)/);
});
