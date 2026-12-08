import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { boundaryPassed, isPriceStale, MAX_TIMER_MS, nextBoundary, waitFor } from "@/lib/catalog/price-boundaries";

// Karina 2026-11-29 (etapa 5): the sales page, the store and the checkout show the same price at
// the same moment. A cached page knows until when its prices are true and refreshes itself at that
// instant; a buyer with the checkout open is told the new value before paying.

const at = (iso: string) => Date.parse(iso);
const END = "2026-12-20T03:00:00.000Z"; // 19/12 23h59 BRT, exclusive end = 20/12 00h00 BRT
const START = "2027-01-05T03:00:00.000Z";

test("the next boundary is the first instant ahead; past, empty and invalid ones are ignored", () => {
  assert.equal(nextBoundary([START, END, null, undefined, "", "not a date", "2026-11-01T00:00:00Z"], at("2026-12-01T00:00:00Z")), END);
  assert.equal(nextBoundary([START, END], at(END)), START, "the boundary itself is no longer ahead");
  assert.equal(nextBoundary([END], at("2027-01-01T00:00:00Z")), null);
  assert.equal(nextBoundary([], at("2026-12-01T00:00:00Z")), null);
});

test("a page is out of date from the very instant of the boundary", () => {
  assert.equal(isPriceStale(END, at(END) - 1), false);
  assert.equal(isPriceStale(END, at(END)), true);
  assert.equal(isPriceStale(null, at(END)), false, "no boundary ahead: nothing to refresh");
  assert.equal(isPriceStale("garbage", at(END)), false);
});

test("the cached pages are rebuilt once per boundary, whoever asks and however often", () => {
  const synced = at("2026-12-19T12:00:00Z");
  assert.equal(boundaryPassed([END, START], synced, at(END) - 1), false, "before the campaign ends: nothing to do");
  assert.equal(boundaryPassed([END, START], synced, at(END)), true, "at the end: rebuild");
  assert.equal(boundaryPassed([END, START], at(END), at(END) + 60_000), false, "already rebuilt for it: the next calls do nothing");
  assert.equal(boundaryPassed([END, START], at(END), at(START) + 1), true, "the next boundary counts again");
});

test("the page waits exactly until the boundary, in steps the browser's timer can hold", () => {
  assert.equal(waitFor(END, at(END) - 10_000, 1500), 11_500);
  assert.equal(waitFor(END, at(END) + 5_000, 1500), 0);
  assert.equal(waitFor(null, 0), null);
  assert.equal(waitFor("2030-01-01T00:00:00Z", at("2026-12-01T00:00:00Z")), MAX_TIMER_MS);
  assert.ok(MAX_TIMER_MS < 2 ** 31);
});

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");

test("every boundary of the source in use is read: turma promotions, product windows, programmed prices, campaigns, launch condition", () => {
  const s = src("lib/catalog/price-sync.ts");
  for (const col of ["sale_price_starts_at", "sale_price_ends_at", "sale_ends_at", "sale_starts_at", "next_price_at"]) assert.ok(s.includes(col), col);
  // (+ the derived opening of a MedHelp 60D launch campaign: its wording turns at the opening)
  assert.match(s, /from\("revalida_campaigns"\)\.select\("starts_at, ends_at(?:, derived_opening_at)?"\)\.eq\("status", "published"\)/);
  assert.match(s, /from\("cohort_promotions"\)\.select\("starts_at, ends_at"\)\.eq\("active", true\)/);
  assert.match(s, /return new Date\(\)\.toISOString\(\);/, "an unreadable boundary means 'check now', never 'never'");
});

test("nothing a visitor sends decides whether the pages are rebuilt", () => {
  const a = src("actions/storefront-sync.ts");
  assert.match(a, /export async function syncStorefrontPrices\(\): Promise</, "the action takes no argument");
  assert.ok([...a.matchAll(/^export\s+(.*)$/gm)].every((m) => m[1].startsWith("async function ")));
  assert.match(a, /refreshStorefrontIfDue\(\)/, "the action and the public route share one body");
  const shared = src("lib/catalog/storefront-refresh.ts");
  for (const p of ["/", "/revalida", "/loja", "/questoes-revalida"]) assert.ok(shared.includes(`"${p}"`), p);
  assert.match(src("lib/catalog/price-sync.ts"), /boundaryPassed\(instants, since, nowMs\)/);
});

test("the three public pages that show a price carry its validity and hide it while it is refreshed", () => {
  for (const f of ["app/loja/page.tsx", "app/revalida/page.tsx", "app/page.tsx"]) assert.match(src(f), /getPriceValidUntil\(\)/, f);
  assert.match(src("components/landing/loja-view.tsx"), /<PriceSync validUntil=\{priceValidUntil\}>/);
  assert.match(src("components/landing/revalida-view.tsx"), /<PriceSync validUntil=\{priceValidUntil\}>/);
  assert.match(src("app/page.tsx"), /<PriceSync validUntil=\{priceValidUntil\}>/);
  assert.match(src("components/landing/loja-view.tsx"), /<LivePrice className="text-foreground">/);
  assert.match(src("components/landing/pricing-cta.tsx"), /<LivePrice>\s+<div className="mb-1 overflow-hidden">/);
  const sync = src("components/landing/price-sync.tsx");
  assert.match(sync, /attemptedFor\.current === validUntil/, "one attempt per rendered copy: a failed refresh never hides the price for good");
  assert.match(sync, /setTimeout\(\(\) => \{ if \(!cancelled\) setStale\(false\); \}, 8000\)/);
});

test("checkout: the page re-reads itself at the boundary and payment waits until the buyer accepts the new value", () => {
  const c = src("app/checkout/checkout-client.tsx");
  assert.match(c, /const priceChanged = acceptedAmountCents !== amountCents;/);
  assert.equal((c.match(/if \(priceChanged\) \{ setError\(PRICE_CHANGED_NOTICE\); return; \}/g) ?? []).length, 2, "Pix and card");
  assert.match(c, /Antes: <span className="line-through">\{fmtBRL\(acceptedAmountCents\)\}<\/span>\. Agora:\{" "\}\s+<strong>\{fmtBRL\(amountCents\)\}<\/strong>/);
  assert.match(c, /Continuar com o novo valor/);
  assert.equal((c.match(/if \(data\.priceChanged\) router\.refresh\(\);/g) ?? []).length, 2, "a refused charge re-reads the page instead of asking to reload");
  assert.match(c, /setAppliedCoupon\(null\);/, "a coupon calculated on the old value is asked for again");
  assert.match(src("app/checkout/page.tsx"), /priceValidUntil=\{priceValidUntil\}/);
  // the server refusal stays as the backstop
  assert.match(src("app/api/pagbank/charge/route.ts"), /body\.expectedPriceCents !== product\.priceCents[\s\S]{0,120}priceChanged: true/);
});
