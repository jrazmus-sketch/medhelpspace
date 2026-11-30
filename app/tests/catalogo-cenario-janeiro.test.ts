import { test } from "node:test";
import assert from "node:assert/strict";
import { saleProducts, type StorefrontCohort, type StorefrontProductRow } from "@/lib/catalog/storefront-shared";
import type { CatalogCampaign } from "@/lib/catalog/pricing";
import { nextBoundary, isPriceStale } from "@/lib/catalog/price-boundaries";

// Karina's January 2027 plan (2026-11-29), as the store, the sales page and the checkout read it:
// at ONE instant the regular prices change, the new products open and the campaign begins.
// REVISED plan (Karina 2026-11-30, "Resumo dos novos preços — 2026/2027", updated): permanent regular prices with no
// promotional element for 2027.1 / 2027.2, and a 10-day launch condition ONLY on the new products (2028.1 and the Plus).
// Database twin: scripts/catalogo-cenarios.js, scenarios 50–59.

const T = "2027-01-11T03:00:00.000Z"; // 11/01/2027 00h00 in Brasília (example window: 11 to 20/01)
const E = "2027-01-21T03:00:00.000Z";
const ms = (iso: string, d = 0) => Date.parse(iso) + d;
const turma = (id: number, name: string): StorefrontCohort => ({
  id, slug: `revalida-${id}`, name, active: true, archived_at: null,
  test_date: "2027-09-12", date_confirmed: false, unlock60dDate: "2027-07-14",
});
const base = {
  kind: "revalida" as const, status: "published" as const, next_price_cents: null, next_price_at: null,
  sale_starts_at: null, sale_ends_at: null, show_struck_price: true, show_discount_percent: true, tagline: null,
  second: null, second_cohort_id: null,
};
const t271 = turma(1, "Revalida 2027.1"), t272 = turma(2, "Revalida 2027.2"), t281 = turma(3, "Revalida 2028.1");
const products: StorefrontProductRow[] = [
  { ...base, id: 11, slug: "revalida-2027-1", name: "Revalida 2027.1", price_cents: 299700, next_price_cents: 199700, next_price_at: T, display_order: 1, first: t271 },
  { ...base, id: 12, slug: "revalida-2027-2", name: "Revalida 2027.2", price_cents: 399700, next_price_cents: 229700, next_price_at: T, display_order: 2, first: t272 },
  { ...base, id: 13, slug: "revalida-2028-1", name: "Revalida 2028.1", price_cents: 299700, sale_starts_at: T, display_order: 3, first: t281 },
  { ...base, id: 14, slug: "revalida-plus", kind: "revalida_plus", name: "Revalida Plus", price_cents: 349700, sale_starts_at: T, display_order: 4,
    first: t272, second: t281, second_cohort_id: 3,
    access_text: "Acesso contínuo até a data da prova de 2028.1", d60_text: "MedHelp 60D da edição 2027.2\nMedHelp 60D da edição 2028.1" },
];
const campaign: CatalogCampaign = {
  id: 1, name: "Lançamento", badge_label: "LANÇAMENTO", discount_label: "{percentual}% de desconto", note: null,
  starts_at: T, ends_at: E, status: "published", prices: { 13: 249700, 14: 299700 },
};
const shelf = (at: number) =>
  Object.fromEntries(saleProducts(products, [campaign], at).map((p) => [p.slug, [p.priceLabel, p.compareAtPriceLabel ?? null, p.discountPercent ?? null]]));

test("one second before the instant: today's store, nothing of January", () => {
  assert.deepEqual(shelf(ms(T, -1000)), {
    "revalida-2027-1": ["R$ 2.997", null, null],
    "revalida-2027-2": ["R$ 3.997", null, null],
  });
});

test("at the instant, all together: two permanent regular prices with no promotional element, launch condition only on the new products", () => {
  const january = {
    "revalida-2027-1": ["R$ 1.997", null, null],            // new regular price: no struck price, no percentage
    "revalida-2027-2": ["R$ 2.297", null, null],            // new regular price: no struck price, no percentage
    "revalida-2028-1": ["R$ 2.497", "R$ 2.997", 16],
    "revalida-plus": ["R$ 2.997", "R$ 3.497", 14],
  };
  assert.deepEqual(shelf(ms(T)), january);
  assert.deepEqual(shelf(ms(E, -1000)), january, "the same until the last second of the 10 days");
});

test("when the launch condition ends the new products go back to their regular price by themselves", () => {
  assert.deepEqual(shelf(ms(E)), {
    "revalida-2027-1": ["R$ 1.997", null, null],
    "revalida-2027-2": ["R$ 2.297", null, null],
    "revalida-2028-1": ["R$ 2.997", null, null],
    "revalida-plus": ["R$ 3.497", null, null],
  });
});

test("second phase, after the 2027.1 exam: regular prices only, 2027.1 out of the store, two new products", () => {
  const X = "2027-04-26T03:00:00.000Z";
  const t282 = turma(4, "Revalida 2028.2");
  const phase2: StorefrontProductRow[] = [
    { ...base, id: 11, slug: "revalida-2027-1", name: "Revalida 2027.1", price_cents: 199700, sale_ends_at: X, display_order: 1, first: t271 },
    { ...base, id: 12, slug: "revalida-2027-2", name: "Revalida 2027.2", price_cents: 229700, next_price_cents: 199700, next_price_at: X, display_order: 2, first: t272 },
    { ...base, id: 13, slug: "revalida-2028-1", name: "Revalida 2028.1", price_cents: 299700, next_price_cents: 249700, next_price_at: X, display_order: 3, first: t281 },
    { ...base, id: 15, slug: "revalida-2028-2", name: "Revalida 2028.2", price_cents: 299700, sale_starts_at: X, display_order: 4, first: t282 },
    { ...base, id: 14, slug: "revalida-plus", kind: "revalida_plus", name: "Revalida Plus", price_cents: 349700, next_price_cents: 329700, next_price_at: X, display_order: 5,
      first: t272, second: t281, second_cohort_id: 3 },
    { ...base, id: 16, slug: "revalida-plus-2", kind: "revalida_plus", name: "Revalida Plus 2028", price_cents: 399700, sale_starts_at: X, display_order: 6,
      first: t281, second: t282, second_cohort_id: 4 },
  ];
  const at = (when: number) =>
    Object.fromEntries(saleProducts(phase2, [campaign], when).map((p) => [p.slug, [p.priceLabel, p.compareAtPriceLabel ?? null, p.discountPercent ?? null]]));
  assert.deepEqual(at(ms(X, -1000)), {
    "revalida-2027-1": ["R$ 1.997", null, null],
    "revalida-2027-2": ["R$ 2.297", null, null],
    "revalida-2028-1": ["R$ 2.997", null, null],
    "revalida-plus": ["R$ 3.497", null, null],
  });
  assert.deepEqual(at(ms(X)), {
    "revalida-2027-2": ["R$ 1.997", null, null],
    "revalida-2028-1": ["R$ 2.497", null, null],
    "revalida-2028-2": ["R$ 2.997", null, null],
    "revalida-plus": ["R$ 3.297", null, null],
    "revalida-plus-2": ["R$ 3.997", null, null],
  });
});

test("the Plus carries its own texts and its two editions; the single turmas keep the shared texts", () => {
  const list = saleProducts(products, [campaign], ms(T));
  const plus = list.find((p) => p.slug === "revalida-plus")!;
  assert.equal(plus.accessText, "Acesso contínuo até a data da prova de 2028.1");
  assert.deepEqual(plus.sixtyDayLines, ["MedHelp 60D da edição 2027.2", "MedHelp 60D da edição 2028.1"]);
  assert.equal(plus.firstEdition?.name, "Revalida 2027.2");
  assert.equal(plus.secondEdition?.name, "Revalida 2028.1");
  for (const p of list.filter((x) => x.slug !== "revalida-plus")) {
    assert.equal(p.accessText, null);
    assert.deepEqual(p.sixtyDayLines, []);
  }
});

test("price sync: the instant and the campaign end are the moments every open page refreshes", () => {
  const instants = [...products.flatMap((p) => [p.sale_starts_at, p.sale_ends_at, p.next_price_at]), campaign.starts_at, campaign.ends_at];
  assert.equal(nextBoundary(instants, ms(T, -86_400_000)), T);
  assert.equal(isPriceStale(T, ms(T, -1)), false);
  assert.equal(isPriceStale(T, ms(T)), true, "a page rendered before the instant is out of date AT the instant");
  assert.equal(nextBoundary(instants, ms(T)), E);
  assert.equal(nextBoundary(instants, ms(E)), null);
});
