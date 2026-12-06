import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extraMinutesFor, nextExtraStep, adiantarHref } from "@/lib/study-plan/adiantar";

// Karina 2026-12-02 item 3: "Quero adiantar mais 30 min" counts only on the day it was asked for.
describe("adiantar — bound to the day", () => {
  const today = "2026-12-05";
  it("applies on the same day", () => {
    assert.equal(extraMinutesFor("30", today, today), 30);
    assert.equal(extraMinutesFor("90", today, today), 90);
  });
  it("a saved link / bookmark on a later day carries no extra time", () => {
    assert.equal(extraMinutesFor("30", "2026-12-04", today), 0);
  });
  it("an old link without the day (the published format) carries no extra time", () => {
    assert.equal(extraMinutesFor("30", undefined, today), 0);
  });
  it("a reload on the same day keeps the same total — never added twice", () => {
    const first = extraMinutesFor("30", today, today);
    const reload = extraMinutesFor("30", today, today);
    assert.equal(reload, first);
  });
  it("only the offered steps are accepted", () => {
    assert.equal(extraMinutesFor("45", today, today), 0);
    assert.equal(extraMinutesFor("9999", today, today), 0);
  });
  it("the link names the next step and today", () => {
    assert.equal(nextExtraStep(0), 30);
    assert.equal(nextExtraStep(30), 60);
    assert.equal(nextExtraStep(120), null);
    assert.equal(adiantarHref(60, today), "/app/plano?adiantar=60&dia=2026-12-05");
  });
});
