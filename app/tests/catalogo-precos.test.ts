import { test } from "node:test";
import assert from "node:assert/strict";
import {
  advertisedPercent, brasiliaInputToIso, campaignFor, campaignProblems, discountLabel, formatBrasilia,
  formatCentsBRL, isoToBrasiliaInput, parseBRLToCents, percentBpsFromPromo, percentToBps, productOffer,
  productOnSale, promoFromPercent, regularPriceCents,
  type CatalogCampaign, type CatalogProduct,
} from "@/lib/catalog/pricing";

// Revalida Plus, etapa 4 (Karina 2026-11-25 §5): prices, the two-way discount calculator and
// campaigns. Every figure below is from her commercial plan. Database twins: scripts/catalogo-cenarios.js.

const product = (over: Partial<CatalogProduct> = {}): CatalogProduct => ({
  id: 1, status: "published", price_cents: 299700, next_price_cents: null, next_price_at: null,
  sale_starts_at: null, sale_ends_at: null, show_struck_price: true, show_discount_percent: true, ...over,
});
const campaign = (over: Partial<CatalogCampaign> = {}): CatalogCampaign => ({
  id: 10, name: "Ano Novo", badge_label: "ANO NOVO", discount_label: "{percentual}% de desconto", note: null,
  starts_at: "2027-01-05T03:00:00.000Z", ends_at: "2027-01-20T03:00:00.000Z", status: "published",
  prices: { 1: 209790 }, ...over,
});
const at = (iso: string) => Date.parse(iso);

test("percentage → promotional price, to the cent, with her plan's figures", () => {
  const cases: [number, number, number][] = [
    [299700, 50, 149850], [399700, 50, 199850],   // Black Friday
    [299700, 40, 179820], [399700, 40, 239820],   // 5–19/12
    [229700, 30, 160790], [299700, 30, 209790], [399700, 30, 279790], // Ano Novo
  ];
  for (const [regular, pct, promo] of cases) {
    assert.equal(promoFromPercent(regular, percentToBps(pct)!), promo, `${regular} − ${pct}%`);
    assert.equal(advertisedPercent(regular, promo), pct);
    assert.equal(percentBpsFromPromo(regular, promo), pct * 100);
  }
});

test("promotional price → percentage: never advertises more than is applied", () => {
  // R$ 2.997,00 → R$ 1.999,00 is 33,29…% off: "33,2" — cut down, never rounded up to 33,3.
  assert.equal(advertisedPercent(299700, 199900), 33.2);
  assert.equal(discountLabel("{percentual}% OFF", advertisedPercent(299700, 199900)), "33,2% OFF");
  // one cent under a round percentage still shows the round figure only when it reproduces the price
  assert.equal(advertisedPercent(299700, 209789), 30);
  assert.equal(promoFromPercent(299700, 3000), 209790);
  assert.equal(advertisedPercent(100000, 100000), 0);
});

test("percentage input accepts comma and two decimals, refuses nonsense", () => {
  assert.equal(percentToBps("30"), 3000);
  assert.equal(percentToBps("33,33%"), 3333);
  assert.equal(percentToBps(12.5), 1250);
  for (const bad of ["0", "100", "-5", "abc", ""]) assert.equal(percentToBps(bad), null, bad);
});

test("money: parse and format in Brazilian notation", () => {
  assert.equal(parseBRLToCents("2.997,00"), 299700);
  assert.equal(parseBRLToCents("R$ 2.097,90"), 209790);
  assert.equal(parseBRLToCents("1997"), 199700);
  assert.equal(parseBRLToCents("12,345"), null);
  assert.equal(formatCentsBRL(209790), "R$ 2.097,90");
  assert.equal(formatCentsBRL(149850), "R$ 1.498,50");
});

test("the discount wording uses the computed number; a label without the token is shown as written", () => {
  assert.equal(discountLabel("{percentual}% OFF", 50), "50% OFF");
  assert.equal(discountLabel("{percentual}% de desconto", 30), "30% de desconto");
  assert.equal(discountLabel("", 40), "40% OFF");
  assert.equal(discountLabel("Condição especial", 40), "Condição especial");
});

test("a campaign is in force only when published and inside its window; then the regular price returns by itself", () => {
  const p = product();
  const c = campaign();
  assert.equal(productOffer(p, [c], at("2027-01-05T02:59:59Z"))!.priceCents, 299700);
  const on = productOffer(p, [c], at("2027-01-05T03:00:00Z"))!;
  assert.deepEqual([on.priceCents, on.struckCents, on.percent, on.discountText], [209790, 299700, 30, "30% de desconto"]);
  assert.equal(on.campaign!.badgeLabel, "ANO NOVO");
  const after = productOffer(p, [c], at("2027-01-20T03:00:00Z"))!;
  assert.deepEqual([after.priceCents, after.campaign, after.struckCents, after.discountText], [299700, null, null, null]);
  assert.equal(productOffer(p, [campaign({ status: "draft" })], at("2027-01-10T12:00:00Z"))!.campaign, null);
  assert.equal(productOffer(p, [campaign({ status: "ended" })], at("2027-01-10T12:00:00Z"))!.campaign, null);
});

test("a product outside the campaign keeps its regular price (2027.1 does not take part in Ano Novo)", () => {
  const o = productOffer(product({ id: 2, price_cents: 199700 }), [campaign()], at("2027-01-10T12:00:00Z"))!;
  assert.deepEqual([o.priceCents, o.campaign], [199700, null]);
});

test("a permanent change of the regular price is not a promotion", () => {
  const p = product({ next_price_cents: 199700, next_price_at: "2027-01-04T03:00:00.000Z" });
  assert.equal(regularPriceCents(p, at("2027-01-04T02:59:00Z")), 299700);
  assert.equal(regularPriceCents(p, at("2027-01-04T03:00:00Z")), 199700);
  const o = productOffer(p, [], at("2027-01-10T00:00:00Z"))!;
  assert.deepEqual([o.priceCents, o.struckCents, o.percent, o.discountText, o.campaign], [199700, null, null, null, null]);
});

test("the display switches hide the struck price or the percentage without touching the price charged", () => {
  const t = at("2027-01-10T12:00:00Z");
  const a = productOffer(product({ show_struck_price: false }), [campaign()], t)!;
  assert.deepEqual([a.priceCents, a.struckCents, a.discountText], [209790, null, "30% de desconto"]);
  const b = productOffer(product({ show_discount_percent: false }), [campaign()], t)!;
  assert.deepEqual([b.priceCents, b.struckCents, b.discountText], [209790, 299700, null]);
});

test("a campaign price that is not below the regular price is ignored", () => {
  const t = at("2027-01-10T12:00:00Z");
  assert.equal(campaignFor(1, 199700, [campaign()], t), null);
  assert.equal(productOffer(product({ price_cents: 199700 }), [campaign()], t)!.priceCents, 199700);
});

test("two campaigns at once: the lower price, then the newer one", () => {
  const t = at("2027-01-10T12:00:00Z");
  const a = campaign({ id: 10, prices: { 1: 209790 } });
  const b = campaign({ id: 11, prices: { 1: 179820 } });
  assert.equal(campaignFor(1, 299700, [a, b], t)!.id, 11);
  assert.equal(campaignFor(1, 299700, [a, campaign({ id: 12 })], t)!.id, 12);
});

test("draft and closed products are never for sale; a published one only inside its sale window", () => {
  const t = at("2027-01-10T12:00:00Z");
  assert.equal(productOnSale(product({ status: "draft" }), t), false);
  assert.equal(productOnSale(product({ status: "closed" }), t), false);
  assert.equal(productOnSale(product(), t), true);
  assert.equal(productOnSale(product({ price_cents: null }), t), false);
  assert.equal(productOnSale(product({ sale_starts_at: "2027-01-15T03:00:00Z" }), t), false);
  assert.equal(productOnSale(product({ sale_ends_at: "2027-01-10T12:00:00Z" }), t), false);
  assert.equal(productOnSale(product({ sale_starts_at: "2027-01-01T03:00:00Z", sale_ends_at: "2027-02-01T03:00:00Z" }), t), true);
});

test("publishing a campaign is refused for a bad window, no product, a price not below regular, or an overlap", () => {
  const c = campaign({ id: 20, prices: { 1: 209790, 2: 199700 } });
  const problems = campaignProblems(c, { 1: 299700, 2: 199700 }, [campaign({ id: 10, name: "Outra" })]);
  assert.deepEqual(problems.map((p) => p.code).sort(), ["OVERLAP", "PRICE_NOT_BELOW_REGULAR"]);
  assert.deepEqual(campaignProblems(campaign({ id: 21, prices: {} }), {}, []).map((p) => p.code), ["NO_PRODUCTS"]);
  assert.deepEqual(
    campaignProblems(campaign({ id: 22, ends_at: "2027-01-05T03:00:00.000Z" }), { 1: 299700 }, []).map((p) => p.code),
    ["WINDOW"],
  );
  // back to back is not an overlap (the end is exclusive); a draft never blocks
  const next = campaign({ id: 23, starts_at: "2027-01-20T03:00:00.000Z", ends_at: "2027-01-25T03:00:00.000Z" });
  assert.deepEqual(campaignProblems(next, { 1: 299700 }, [campaign()]), []);
  assert.deepEqual(campaignProblems(campaign({ id: 24 }), { 1: 299700 }, [campaign({ status: "draft" })]), []);
});

test("dates and hours are Brasília time, whatever the admin's own time zone", () => {
  assert.equal(brasiliaInputToIso("2026-12-05T00:00"), "2026-12-05T03:00:00.000Z");
  assert.equal(brasiliaInputToIso("2026-12-19T23:59"), "2026-12-20T02:59:00.000Z");
  assert.equal(brasiliaInputToIso("2026-02-30T10:00"), null);
  assert.equal(isoToBrasiliaInput("2026-12-05T03:00:00.000Z"), "2026-12-05T00:00");
  assert.equal(formatBrasilia("2026-12-20T02:59:00.000Z"), "19/12/2026 às 23h59");
});
