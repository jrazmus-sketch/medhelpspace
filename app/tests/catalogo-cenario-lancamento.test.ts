import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { saleProducts, toSaleProduct, lojaDescription, type PayContext, type StorefrontCohort, type StorefrontProductRow } from "@/lib/catalog/storefront-shared";
import type { CatalogCampaign } from "@/lib/catalog/pricing";
import { nextBoundary, isPriceStale } from "@/lib/catalog/price-boundaries";
import { DEFAULT_PAY_TEMPLATES, pickPlan, quoteKey, type LadderPlan, type QuoteValue } from "@/lib/catalog/installments-shared";
import { activeSalePriceCents } from "@/lib/cohort-sale";
import { productSnapshot } from "@/lib/product-snapshot";

// The launch of 05/12/2026 (Karina 2026-11-30, e-mail 1a22dcf2894c2a05 — replaces the January plan in
// full), as the store, the sales page and the checkout read it. Her §12 list, bullet by bullet.
//
//   until the launch      2027.1 R$ 2.997,00 · 2027.2 R$ 3.997,00 · no campaign · nothing else on sale
//   05/12/2026 00h00 BRT  2027.1 → R$ 1.897,00 and 2027.2 → R$ 2.097,00 (PERMANENT regular prices);
//                         2028.1 (R$ 2.497,00) and Revalida Plus 2027.2 + 2028.1 (R$ 2.997,00) open
//   no struck price, no percentage, no badge; nothing changes on 20/12 or in January 2027
//   headline = 12x of PagBank's own instalment, the price right below
//
// Database twin: scripts/catalogo-cenarios.js, scenarios 50–64 (LOCAL or the rehearsal copy only).

const T = "2026-12-05T03:00:00.000Z"; // 05/12/2026 00h00 in Brasília
const ms = (iso: string, d = 0) => Date.parse(iso) + d;
const turma = (id: number, slug: string, name: string): StorefrontCohort => ({
  id, slug, name, active: true, archived_at: null, test_date: "2027-09-12", date_confirmed: false, unlock60dDate: "2027-07-14",
});
const base = {
  kind: "revalida" as const, status: "published" as const, next_price_cents: null, next_price_at: null,
  sale_starts_at: null, sale_ends_at: null, show_struck_price: true, show_discount_percent: true, tagline: null,
  second: null, second_cohort_id: null,
  price_headline: "parcelado", headline_installments: 12,
};
const t271 = turma(2, "revalida-2027-1", "Revalida 2027.1"), t272 = turma(4, "revalida-20272", "Revalida 2027.2"), t281 = turma(6, "revalida-2028-1", "Revalida 2028.1");
const products: StorefrontProductRow[] = [
  { ...base, id: 2, slug: "revalida-2027-1", name: "Revalida 2027.1", price_cents: 299700, next_price_cents: 189700, next_price_at: T, display_order: 1, first: t271 },
  { ...base, id: 4, slug: "revalida-20272", name: "Revalida 2027.2", price_cents: 399700, next_price_cents: 209700, next_price_at: T, display_order: 2, first: t272 },
  { ...base, id: 6, slug: "revalida-2028-1", name: "Revalida 2028.1", price_cents: 249700, sale_starts_at: T, display_order: 3, first: t281 },
  { ...base, id: 7, slug: "revalida-plus-2027-2-2028-1", kind: "revalida_plus", name: "Revalida Plus 2027.2 + 2028.1", price_cents: 299700, sale_starts_at: T, display_order: 4,
    first: t272, second: t281, second_cohort_id: 6, tagline: "Uma preparação. Duas oportunidades.",
    access_text: "Acesso contínuo até a data da prova de 2028.1.",
    d60_text: "MedHelp 60D — liberado 60 dias antes da prova de 2027.2.\nMedHelp 60D — liberado 60 dias antes da prova de 2028.1." },
];

// PagBank's own answers (GET /charges/fees/calculate, the checkout's call) read on 30/11/2026 for
// the four new prices, 12x — identical to her simulator. 299700 and 399700 are today's prices: no
// quote is needed for them to prove the rule (an amount without a stored answer shows the price).
const PAGBANK_12X: Record<number, QuoteValue> = {
  189700: { installmentCents: 19620, totalCents: 235437 },
  209700: { installmentCents: 21688, totalCents: 260259 },
  249700: { installmentCents: 25825, totalCents: 309903 },
  299700: { installmentCents: 30997, totalCents: 371958 },
};
const ladderFor = (amount: number): LadderPlan[] => [
  { installments: 1, installmentValue: amount, totalValue: amount, interestFree: true },
  { installments: 12, installmentValue: PAGBANK_12X[amount].installmentCents, totalValue: PAGBANK_12X[amount].totalCents, interestFree: false },
];
// The store's cache is filled with pickPlan() over the ladder — the function the checkout summary uses.
const stored = new Map<string, QuoteValue>(Object.keys(PAGBANK_12X).map((a) => [quoteKey(Number(a), 12), pickPlan(ladderFor(Number(a)), 12)!]));
const pay: PayContext = { quote: (amount, n) => stored.get(quoteKey(amount, n)) ?? null, templates: DEFAULT_PAY_TEMPLATES };

const shelf = (at: number, campaigns: CatalogCampaign[] = []) =>
  Object.fromEntries(saleProducts(products, campaigns, at, pay).map((p) => [p.slug, p.priceCents]));
const LAUNCHED = { "revalida-2027-1": 189700, "revalida-20272": 209700, "revalida-2028-1": 249700, "revalida-plus-2027-2-2028-1": 299700 };
const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");

test("§12.1 — after Black Friday ends the turmas are back at their regular prices by themselves", () => {
  // The store still reads the turmas on 01/12: the promotional price counts only inside its window.
  const bf = { sale_price_starts_at: "2026-11-20T03:00:00.000Z", sale_price_ends_at: "2026-12-01T03:00:00.000Z" };
  const t1 = { price_cents: 299700, sale_price_cents: 149850, ...bf }, t2 = { price_cents: 399700, sale_price_cents: 199850, ...bf };
  assert.equal(activeSalePriceCents(t1, ms("2026-12-01T02:59:59.000Z")), 149850, "30/11 23h59m59 BRT: Black Friday still on");
  assert.equal(activeSalePriceCents(t1, ms("2026-12-01T03:00:00.000Z")), null, "01/12 00h00 BRT: R$ 2.997,00 again");
  assert.equal(activeSalePriceCents(t2, ms("2026-12-01T03:00:00.000Z")), null, "01/12 00h00 BRT: R$ 3.997,00 again");
});

test("§12.2 — today's prices are kept until the launch: one second before, 2.997 / 3.997 and nothing else", () => {
  assert.deepEqual(shelf(ms("2026-12-01T03:00:00.000Z")), { "revalida-2027-1": 299700, "revalida-20272": 399700 });
  assert.deepEqual(shelf(ms(T, -1000)), { "revalida-2027-1": 299700, "revalida-20272": 399700 });
});

test("§12.3, §12.4, §12.5 — at ONE instant: 2027.1 → R$ 1.897,00 and 2027.2 → R$ 2.097,00 (permanent), 2028.1 and the Plus open", () => {
  assert.deepEqual(shelf(ms(T)), LAUNCHED);
  assert.deepEqual(Object.keys(shelf(ms(T))), ["revalida-2027-1", "revalida-20272", "revalida-2028-1", "revalida-plus-2027-2-2028-1"], "in her order");
});

test("§12.6 — the four products carry no struck price, no percentage, no badge, no savings line, no campaign note", () => {
  const list = saleProducts(products, [], ms(T), pay);
  assert.equal(list.length, 4);
  for (const p of list) {
    assert.equal(p.isOnSale, false, p.slug);
    assert.equal(p.compareAtPriceCents, null, p.slug);
    assert.equal(p.compareAtPriceLabel, null, p.slug);
    assert.equal(p.discountPercent, null, p.slug);
    assert.equal(p.discountText ?? null, null, p.slug);
    assert.equal(p.saleBadgeLabel, null, p.slug);
    assert.equal(p.savingsLabel, null, p.slug);
    assert.equal(p.campaignNote ?? null, null, p.slug);
    assert.equal(p.saleEndsAt, null, p.slug);
    assert.equal(p.regularPriceCents, p.priceCents, "the new price IS the regular price");
  }
});

test("§12.7, §12.8 — the 12x instalment leads and the price sits right below, with its cents (her four figures)", () => {
  const block = Object.fromEntries(saleProducts(products, [], ms(T), pay).map((p) => [p.name, [p.installment?.headline, p.installment?.below, p.installment?.total]]));
  assert.deepEqual(block, {
    "Revalida 2027.1": ["12x de R$ 196,20", "ou R$ 1.897,00 à vista", null],
    "Revalida 2027.2": ["12x de R$ 216,88", "ou R$ 2.097,00 à vista", null],
    "Revalida 2028.1": ["12x de R$ 258,25", "ou R$ 2.497,00 à vista", null],
    "Revalida Plus 2027.2 + 2028.1": ["12x de R$ 309,97", "ou R$ 2.997,00 à vista", null],
  });
  // never the price divided by twelve
  for (const p of saleProducts(products, [], ms(T), pay)) assert.notEqual(p.installment!.installmentCents, Math.round(p.priceCents / 12));
});

test("§12.9 — the instalment on the card is the plan the checkout offers for the same amount", () => {
  for (const p of saleProducts(products, [], ms(T), pay)) {
    // what the checkout page computes from ITS ladder for this product's price
    const atCheckout = pickPlan(ladderFor(p.priceCents), p.headlineInstallments!)!;
    assert.equal(p.installment!.installmentCents, atCheckout.installmentCents, p.slug);
    assert.equal(p.installment!.totalCents, atCheckout.totalCents, p.slug);
  }
  // one source: the store's cache is filled by the checkout's own PagBank function, and both read a plan with pickPlan
  assert.match(src("lib/catalog/installments.ts"), /import \{ getInstallmentOptions \} from "@\/lib\/pagbank\/api"/);
  assert.match(src("lib/catalog/installments.ts"), /quoteRowsFromLadder\(amountCents, plans/);
  assert.match(src("lib/catalog/installments-shared.ts"), /const q = pickPlan\(plans, n\)/);
  const checkout = src("app/checkout/page.tsx");
  assert.match(checkout, /getInstallmentOptions\(config\.priceCents\)/);
  assert.match(checkout, /pickPlan\(initialInstallments, config\.headlineInstallments\)/);
  assert.match(checkout, /storeLadder\(config\.priceCents, initialInstallments\)/, "the checkout's fresh answer refreshes the store's value");
});

test("§12.10 — price sync: the launch instant is the moment every open page refreshes, and the instalment changes with the price", () => {
  const instants = products.flatMap((p) => [p.sale_starts_at, p.sale_ends_at, p.next_price_at]);
  assert.equal(nextBoundary(instants, ms(T, -86_400_000)), T);
  assert.equal(isPriceStale(T, ms(T, -1)), false);
  assert.equal(isPriceStale(T, ms(T)), true, "a page rendered before the instant is out of date AT the instant");
  const before = saleProducts(products, [], ms(T, -1000), pay).find((p) => p.slug === "revalida-20272")!;
  const after = saleProducts(products, [], ms(T), pay).find((p) => p.slug === "revalida-20272")!;
  assert.equal(before.priceCents, 399700);
  assert.equal(before.installment, null, "no PagBank answer stored for R$ 3.997,00 in this test: the card shows the price, never a guess");
  assert.equal(after.installment!.headline, "12x de R$ 216,88");
  const p271 = (at: number) => saleProducts(products, [], at, pay).find((p) => p.slug === "revalida-2027-1")!;
  assert.equal(p271(ms(T, -1000)).installment!.headline, "12x de R$ 309,97", "R$ 2.997,00 before the instant");
  assert.equal(p271(ms(T)).installment!.headline, "12x de R$ 196,20", "R$ 1.897,00 from the instant on");
  // the three surfaces read the same product through the same two readers
  for (const f of ["app/loja/page.tsx", "app/revalida/page.tsx"]) assert.match(src(f), /getCohortsForSale\(\)/, f);
  for (const f of ["app/checkout/page.tsx", "app/api/pagbank/charge/route.ts", "app/api/pagbank/installments/route.ts"]) assert.match(src(f), /getCohortProduct\(/, f);
});

test("§12.12, §12.13 — what is bought is recorded as it is: a single turma, or the Plus with its two editions in order", () => {
  const list = saleProducts(products, [], ms(T), pay);
  const single = productSnapshot(list.find((p) => p.slug === "revalida-2028-1")!);
  assert.equal(single.product.kind, "revalida");
  assert.deepEqual(single.editions.map((e) => e.slug), ["revalida-2028-1"]);
  assert.equal(single.price_cents, 249700);
  const plus = list.find((p) => p.productKind === "revalida_plus")!;
  const snap = productSnapshot(plus);
  assert.equal(snap.product.kind, "revalida_plus");
  assert.deepEqual(snap.editions.map((e) => e.slug), ["revalida-20272", "revalida-2028-1"], "first edition, then the second");
  assert.equal(snap.price_cents, 299700);
  assert.equal(snap.campaign, null);
  assert.equal(plus.id, t272.id, "the order and the membership are keyed on the FIRST edition");
});

test("§6 — the Plus says what it is: its call, its two editions, its own access text and its two MedHelp 60D cycles", () => {
  const list = saleProducts(products, [], ms(T), pay);
  const plus = list.find((p) => p.productKind === "revalida_plus")!;
  assert.equal(plus.tagline, "Uma preparação. Duas oportunidades.");
  assert.equal(plus.firstEdition?.name, "Revalida 2027.2");
  assert.equal(plus.secondEdition?.name, "Revalida 2028.1");
  assert.equal(plus.accessText, "Acesso contínuo até a data da prova de 2028.1.");
  assert.equal(plus.sixtyDayLines?.length, 2);
  for (const p of list.filter((x) => x.productKind !== "revalida_plus")) assert.equal(p.secondEdition ?? null, null);
  // a Plus shares the turma id of the single 2027.2: nothing on the page may be keyed by it
  assert.equal(plus.id, list.find((p) => p.slug === "revalida-20272")!.id);
  assert.equal(new Set(list.map((p) => p.slug)).size, 4);
  const card = src("components/landing/pricing-cta.tsx");
  assert.match(card, /cohorts\.find\(\(c\) => c\.slug === selectedSlug\) \?\? cohorts\[0\]/, "the choice is kept by slug");
  assert.doesNotMatch(card, /useState\(0\)|cohorts\[selected\]|selected === i/, "never by position in the list");
  assert.match(card, /key=\{c\.slug\}/);
  assert.match(src("components/landing/loja-view.tsx"), /<CohortCard key=\{cohort\.slug\}/);
  assert.equal(lojaDescription(true).includes("turma"), false, "the store's description does not call a Plus a turma");
  assert.equal(lojaDescription(false), "Escolha sua turma e comece agora. Acesso imediato, garantia de 7 dias.", "unchanged while only turmas are sold");
});

test("§12.17 — nothing changes by itself on 20/12 or in January or February: no boundary is left after the launch", () => {
  const instants = products.flatMap((p) => [p.sale_starts_at, p.sale_ends_at, p.next_price_at]);
  assert.equal(nextBoundary(instants, ms(T)), null, "no programmed price, no campaign, no sale end ahead");
  for (const day of ["2026-12-19T03:00:00.000Z", "2026-12-20T03:00:00.000Z", "2026-12-21T03:00:00.000Z", "2027-01-01T03:00:00.000Z", "2027-01-11T03:00:00.000Z", "2027-01-21T03:00:00.000Z", "2027-02-28T03:00:00.000Z"]) {
    assert.deepEqual(shelf(ms(day)), LAUNCHED, day);
    for (const p of saleProducts(products, [], ms(day), pay)) assert.equal(p.isOnSale, false, `${day} ${p.slug}`);
  }
});

test("§12.18 — the new products cannot be bought before the instant, by any reader", () => {
  for (const slug of ["revalida-2028-1", "revalida-plus-2027-2-2028-1"]) {
    const row = products.find((p) => p.slug === slug)!;
    assert.equal(toSaleProduct(row, [], ms(T, -1000), pay), null, `${slug}: not for sale one second before`);
    assert.equal(toSaleProduct({ ...row, status: "draft" }, [], ms(T), pay), null, `${slug}: a draft is never for sale`);
    assert.notEqual(toSaleProduct(row, [], ms(T), pay), null, `${slug}: for sale at the instant`);
  }
  // the direct link and the charge both stop at the same null — before any coupon, order or charge exists
  const page = src("app/checkout/page.tsx");
  assert.match(page, /const config = cohortSlug \? await getCohortProduct\(cohortSlug\) : null;\s*if \(!config\) \{\s*redirect\("\/loja"\);/);
  const charge = src("app/api/pagbank/charge/route.ts");
  const gate = charge.indexOf("const product = await getCohortProduct(cohortSlug);");
  assert.ok(gate > 0);
  assert.match(charge.slice(gate, gate + 200), /if \(!product\) \{\s*return NextResponse\.json\(\{ error: "Turma inválida" \}, \{ status: 400 \}\);/);
  for (const later of ["admin.rpc(\"redeem_coupon\"", ".from(\"orders\")", "createCharge(", "createPixOrder("]) {
    const at = charge.indexOf(later);
    assert.ok(at === -1 || at > gate, `${later} comes after the product gate`);
  }
  assert.match(src("app/api/pagbank/installments/route.ts"), /getCohortProduct\(/);
  assert.match(src("app/api/coupons/validate/route.ts"), /getCohortProduct\(/);
  // and the catalog reader sells nothing on an unknown: a read error is "not for sale"
  assert.match(src("lib/catalog/storefront.ts"), /if \(error \|\| !data\) return null;/);
});

test("future campaigns still work on the new prices: price, exact percentage, and the instalment of the CAMPAIGN price", () => {
  const camp: CatalogCampaign = {
    id: 9, name: "Campanha futura", badge_label: "SEMANA DO REVALIDA", discount_label: "{percentual}% OFF", note: "Até 20/03",
    starts_at: "2027-03-10T03:00:00.000Z", ends_at: "2027-03-21T03:00:00.000Z", status: "published", prices: { 6: 189700 },
  };
  const during = saleProducts(products, [camp], ms("2027-03-15T12:00:00.000Z"), pay).find((p) => p.slug === "revalida-2028-1")!;
  assert.equal(during.priceCents, 189700);
  assert.equal(during.compareAtPriceLabel, "R$ 2.497");
  assert.equal(during.saleBadgeLabel, "SEMANA DO REVALIDA");
  assert.equal(during.discountText, "24% OFF", "24,03% is never rounded up");
  assert.equal(during.installment!.headline, "12x de R$ 196,20", "the instalment of R$ 1.897,00, not of the regular price");
  assert.equal(during.installment!.below, "ou R$ 1.897,00 à vista");
  const after = saleProducts(products, [camp], ms("2027-03-21T03:00:00.000Z"), pay).find((p) => p.slug === "revalida-2028-1")!;
  assert.equal(after.priceCents, 249700);
  assert.equal(after.isOnSale, false);
  assert.equal(after.installment!.headline, "12x de R$ 258,25", "back to the regular price and ITS instalment by itself");
  // the products outside the campaign never move
  const others = saleProducts(products, [camp], ms("2027-03-15T12:00:00.000Z"), pay).filter((p) => p.slug !== "revalida-2028-1");
  assert.deepEqual(others.map((p) => [p.priceCents, p.isOnSale]), [[189700, false], [209700, false], [299700, false]]);
});
