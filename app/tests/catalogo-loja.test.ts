import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { catalogSourceOf, saleProducts, toSaleProduct, type StorefrontCohort, type StorefrontProductRow } from "@/lib/catalog/storefront-shared";
import type { CatalogCampaign } from "@/lib/catalog/pricing";
import { productSnapshot } from "@/lib/product-snapshot";

// Revalida Plus, etapa 4, part 3: the store, the checkout and the charge read the PRODUCT catalog
// when site_settings.catalog_source = 'produtos' — and exactly what they read today otherwise.
// Database side (coupons): scripts/catalogo-cenarios.js, scenarios 22–30.

const NOW = Date.parse("2027-01-10T12:00:00Z");
const turma = (id: number, over: Partial<StorefrontCohort> = {}): StorefrontCohort => ({
  id, slug: `revalida-${id}`, name: `Turma ${id}`, active: true, archived_at: null,
  test_date: "2027-09-12", date_confirmed: false, unlock60dDate: "2027-07-14", ...over,
});
const product = (over: Partial<StorefrontProductRow> = {}): StorefrontProductRow => ({
  id: 7, slug: "revalida-2", kind: "revalida", name: "Revalida 2027.2", status: "published", price_cents: 299700,
  next_price_cents: null, next_price_at: null, sale_starts_at: null, sale_ends_at: null,
  show_struck_price: true, show_discount_percent: true, display_order: 2, tagline: null,
  first: turma(2), second: null, second_cohort_id: null, ...over,
});
const plus = (over: Partial<StorefrontProductRow> = {}) =>
  product({ id: 9, slug: "revalida-plus-2027", kind: "revalida_plus", name: "Revalida Plus 2027", price_cents: 399700,
    display_order: 1, first: turma(2), second: turma(3), second_cohort_id: 3, ...over });
const campaign = (prices: Record<number, number>, over: Partial<CatalogCampaign> = {}): CatalogCampaign => ({
  id: 1, name: "Ano Novo", badge_label: "ANO NOVO", discount_label: "{percentual}% de desconto", note: "Até 20/01",
  starts_at: "2027-01-05T03:00:00.000Z", ends_at: "2027-01-21T03:00:00.000Z", status: "published", prices, ...over,
});

test("the switch: only the exact word 'produtos' turns the product catalog on", () => {
  assert.equal(catalogSourceOf("produtos"), "produtos");
  for (const v of ["turmas", "", null, undefined, "Produtos", "products", 1]) assert.equal(catalogSourceOf(v), "turmas");
});

test("a turma's own product: the turma's id, the product's slug and price, no campaign", () => {
  const p = toSaleProduct(product(), [], NOW)!;
  assert.equal(p.id, 2, "orders and the membership are keyed on the turma");
  assert.equal(p.slug, "revalida-2");
  assert.equal(p.productId, 7);
  assert.equal(p.productKind, "revalida");
  assert.equal(p.priceCents, 299700);
  assert.equal(p.priceLabel, "R$ 2.997");
  assert.equal(p.regularPriceCents, 299700);
  assert.equal(p.isOnSale, false);
  assert.equal(p.compareAtPriceCents, null);
  assert.equal(p.discountPercent, null);
  assert.equal(p.secondEdition, null);
  assert.equal(p.testDate, "2027-09-12");
  assert.equal(p.unlock60dDate, "2027-07-14");
});

test("a campaign in force: the promotional price is what is charged, with her plan's figures", () => {
  const p = toSaleProduct(product(), [campaign({ 7: 209790 })], NOW)!;
  assert.equal(p.priceCents, 209790);
  assert.equal(p.priceLabel, "R$ 2.097,90");
  assert.equal(p.compareAtPriceCents, 299700);
  assert.equal(p.compareAtPriceLabel, "R$ 2.997");
  assert.equal(p.discountPercent, 30);
  assert.equal(p.discountText, "30% de desconto");
  assert.equal(p.saleBadgeLabel, "ANO NOVO");
  assert.equal(p.campaignNote, "Até 20/01");
  assert.equal(p.saleEndsAt, "2027-01-21T03:00:00.000Z");
  assert.equal(p.savingsLabel, "Economize R$ 899,10");
});

test("presentation switches hide the struck price and the percentage — never the price charged", () => {
  const hidden = toSaleProduct(product({ show_struck_price: false, show_discount_percent: false }), [campaign({ 7: 209790 })], NOW)!;
  assert.equal(hidden.priceCents, 209790);
  assert.equal(hidden.isOnSale, true);
  assert.equal(hidden.compareAtPriceCents, null);
  assert.equal(hidden.compareAtPriceLabel, null);
  assert.equal(hidden.savingsLabel, null);
  assert.equal(hidden.discountPercent, null);
  assert.equal(hidden.discountText, null);
  assert.equal(hidden.regularPriceCents, 299700, "the order snapshot still knows the regular price");
  assert.equal(productSnapshot(hidden).regular_price_cents, 299700);
});

test("a percentage that is not whole is never shown above the real discount", () => {
  const p = toSaleProduct(product(), [campaign({ 7: 199800 })], NOW)!; // 33,33…%
  assert.equal(p.discountPercent, 33);
  assert.equal(p.discountText, "33,3% de desconto");
});

test("not purchasable: draft, closed, no price, outside its window, turma inactive or archived", () => {
  const none = (over: Partial<StorefrontProductRow>) => assert.equal(toSaleProduct(product(over), [], NOW), null);
  none({ status: "draft" });
  none({ status: "closed" });
  none({ price_cents: null });
  none({ sale_starts_at: "2027-02-01T03:00:00.000Z" });
  none({ sale_ends_at: "2027-01-10T12:00:00.000Z" }); // the end is exclusive
  none({ first: turma(2, { active: false }) });
  none({ first: turma(2, { archived_at: "2027-01-01T00:00:00Z" }) });
  none({ first: null });
});

test("Revalida Plus: one product, two editions, keyed on the first; refused when the second is not live", () => {
  const p = toSaleProduct(plus(), [], NOW)!;
  assert.equal(p.id, 2);
  assert.equal(p.slug, "revalida-plus-2027");
  assert.equal(p.productKind, "revalida_plus");
  assert.deepEqual(p.firstEdition, { cohortId: 2, slug: "revalida-2", name: "Turma 2" });
  assert.deepEqual(p.secondEdition, { cohortId: 3, slug: "revalida-3", name: "Turma 3" });
  assert.equal(toSaleProduct(plus({ second: turma(3, { active: false }) }), [], NOW), null);
  assert.equal(toSaleProduct(plus({ second: null }), [], NOW), null);
  assert.equal(toSaleProduct(plus({ second: turma(2), second_cohort_id: 2 }), [], NOW), null, "the same turma twice is not a Plus");
});

test("the order keeps what was bought: product, BOTH editions, regular and charged price, the campaign", () => {
  const s = productSnapshot(toSaleProduct(plus(), [campaign({ 9: 279790 })], NOW)!);
  assert.deepEqual(s.product, { id: 9, slug: "revalida-plus-2027", kind: "revalida_plus", name: "Revalida Plus 2027" });
  assert.deepEqual(s.editions, [
    { cohort_id: 2, slug: "revalida-2", name: "Turma 2" },
    { cohort_id: 3, slug: "revalida-3", name: "Turma 3" },
  ]);
  assert.equal(s.regular_price_cents, 399700);
  assert.equal(s.price_cents, 279790);
  assert.deepEqual(s.campaign, { label: "ANO NOVO", discount_percent: 30, ends_at: "2027-01-21T03:00:00.000Z" });
  // a turma's own product records its turma once
  assert.deepEqual(productSnapshot(toSaleProduct(product(), [], NOW)!).editions, [{ cohort_id: 2, slug: "revalida-2", name: "Turma 2" }]);
});

test("the storefront lists what can be bought, in the catalog's order", () => {
  const list = saleProducts([product(), plus(), product({ id: 8, slug: "revalida-4", status: "draft", first: turma(4) })], [], NOW);
  assert.deepEqual(list.map((p) => p.slug), ["revalida-plus-2027", "revalida-2"]);
});

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");

test("the readers change only under the switch; every caller still goes through the same two functions", () => {
  const readers = src("lib/queries/cohort-products.ts");
  assert.equal((readers.match(/\(await getCatalogSource\(\)\) === "produtos"/g) ?? []).length, 2);
  assert.match(readers, /=== "produtos"\) return loadProductsForSale\(\)/);
  assert.match(readers, /=== "produtos"\) return loadProductBySlug\(slug\)/);
  const loader = src("lib/catalog/storefront.ts");
  assert.match(loader, /if \(error\) return "turmas"/, "an unreadable switch keeps today's store");
  assert.match(loader, /catch \{\s*return "turmas";/);
  // revalida_products points at cohorts twice: an embed must name its constraint (PGRST201 otherwise)
  assert.match(loader, /first:cohorts!revalida_products_first_cohort_id_fkey/);
  assert.match(loader, /second:cohorts!revalida_products_second_cohort_id_fkey/);
  assert.match(readers, /first:cohorts!revalida_products_first_cohort_id_fkey/);
  // nothing else reads the catalog to decide a price
  for (const f of ["app/api/pagbank/charge/route.ts", "app/api/coupons/validate/route.ts", "app/api/pagbank/installments/route.ts", "app/checkout/page.tsx"]) {
    assert.match(src(f), /getCohortProduct\(/, f);
    assert.doesNotMatch(src(f), /revalida_campaigns|from\("revalida_products"\)/, f);
  }
});

test("a pending Pix of another product of the same turma is never reused or resumed", () => {
  const charge = src("app/api/pagbank/charge/route.ts");
  assert.match(charge, /reusableProductId == null \|\| reusableProductId === \(product\.productId \?\? null\)/);
  assert.doesNotMatch(charge, /NextResponse\.json\(reusable\)/, "internal fields are stripped before the answer");
  const page = src("app/checkout/page.tsx");
  assert.match(page, /sameProduct && pending\?\.pix_qr_text/);
  assert.match(page, /Number\(\(m as \{ cohort_id: number \}\)\.cohort_id\) === config\.id/, "already-a-member is decided by the turma, not by the product's slug");
});

test("coupons read the list price and the offer through ONE database function that follows the switch", () => {
  const patch = readFileSync(path.join(process.cwd(), "..", "schema-patch-catalogo-cupons.sql"), "utf8");
  assert.equal((patch.match(/FROM sale_terms_for_slug\(p_cohort_slug\)/g) ?? []).length, 2, "preview_coupon and redeem_coupon");
  assert.match(patch, /IF v_source IS DISTINCT FROM 'produtos' THEN\s+RETURN QUERY SELECT \(SELECT c\.price_cents FROM cohorts c WHERE c\.slug = p_slug\), cohort_sale_price_active\(p_slug\);/);
  assert.match(src("app/admin/coupons/page.tsx"), /getCouponTargets\(\)/);
});

// ── part 4: what the buyer and the admin are told was bought ─────────────────────────────────
import { purchasedName } from "@/lib/pagbank/finalize";

test("a Revalida Plus purchase is named as the product; a single edition as its turma", () => {
  assert.equal(purchasedName({ kind: "revalida_plus", name: "Revalida Plus 2027" }, "Revalida 2027.1"), "Revalida Plus 2027");
  assert.equal(purchasedName([{ kind: "revalida_plus", name: " Revalida Plus 2027 " }], "Revalida 2027.1"), "Revalida Plus 2027");
  assert.equal(purchasedName({ kind: "revalida", name: "Revalida 2027.1" }, "Revalida 2027.1"), "Revalida 2027.1");
  assert.equal(purchasedName({ kind: "revalida_plus", name: "" }, "Revalida 2027.1"), "Revalida 2027.1");
  assert.equal(purchasedName(null, "Revalida 2027.1"), "Revalida 2027.1");
  assert.match(src("lib/pagbank/finalize.ts"), /cohortName: boughtName,/);
});

test("every text of the sales page that is rendered has its editable row seeded", () => {
  const seed = readFileSync(path.join(process.cwd(), "..", "schema-patch-seed-sales-texts.sql"), "utf8");
  assert.match(seed, /ON CONFLICT \(key\) DO NOTHING/, "her edits are never overwritten");
  const faq = src("components/landing/faq-section.tsx");
  for (const i of [12, 13, 14]) {
    const q = (seed.match(new RegExp(String.raw`\('faq\.${i}\.q', '([^']+)'\)`)) ?? [])[1];
    const a = (seed.match(new RegExp(String.raw`\('faq\.${i}\.a', '([^']+)'\)`)) ?? [])[1];
    assert.ok(q && faq.includes(`q: "${q}"`), `faq.${i}.q is the text shown today`);
    assert.ok(a && faq.includes(`a: "${a}"`), `faq.${i}.a is the text shown today`);
  }
});
