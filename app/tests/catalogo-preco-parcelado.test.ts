import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_PAY_TEMPLATES, QUOTE_TTL_MS, claimsNoInterest, headlineInstallmentsOf, installmentDisplay, installmentInputProblem,
  installmentNeeds, payTemplatesFrom, pickPlan, priceHeadlineOf, quoteIsFresh, quoteRowsFromLadder,
  type LadderPlan,
} from "@/lib/catalog/installments-shared";
import { toSaleProduct, type StorefrontCohort, type StorefrontProductRow } from "@/lib/catalog/storefront-shared";
import type { CatalogCampaign } from "@/lib/catalog/pricing";

// The instalment as the headline of a price block (Karina 2026-11-30, §4 and §9):
// "12x de R$ 196,20" / "ou R$ 1.897,00 à vista". The value is PagBank's answer for the amount in
// force (or one typed in the admin) — never a division — and without a value the price leads.

const NOW = Date.parse("2026-12-05T12:00:00Z");
const ladder: LadderPlan[] = [
  { installments: 1, installmentValue: 189700, totalValue: 189700, interestFree: true },
  { installments: 6, installmentValue: 35180, totalValue: 211080, interestFree: false },
  { installments: 12, installmentValue: 19620, totalValue: 235437, interestFree: false },
];
const quote12 = pickPlan(ladder, 12)!;
const turma: StorefrontCohort = { id: 2, slug: "revalida-2027-1", name: "Revalida 2027.1", active: true, archived_at: null };
const row = (over: Partial<StorefrontProductRow> = {}): StorefrontProductRow => ({
  id: 2, slug: "revalida-2027-1", kind: "revalida", name: "Revalida 2027.1", status: "published", price_cents: 189700,
  next_price_cents: null, next_price_at: null, sale_starts_at: null, sale_ends_at: null,
  show_struck_price: true, show_discount_percent: true, display_order: 1, tagline: null,
  first: turma, second: null, second_cohort_id: null, ...over,
});
const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");

test("inert by default: a product that was never touched leads with the price, and nothing is asked of PagBank", () => {
  assert.equal(priceHeadlineOf(undefined), "avista");
  assert.equal(priceHeadlineOf("Parcelado"), "avista", "only the exact word turns it on");
  assert.equal(priceHeadlineOf("parcelado"), "parcelado");
  const p = toSaleProduct(row(), [], NOW, { quote: () => quote12, templates: DEFAULT_PAY_TEMPLATES })!;
  assert.equal(p.installment, null);
  assert.equal(p.headlineInstallments, null);
  assert.equal(p.priceLabel, "R$ 1.897", "the price block of today");
  assert.deepEqual(installmentNeeds([row()], [], NOW), [], "no 'parcelado' product: no quote is read, no call is made");
  // the public readers under 'turmas' do not go near any of this
  const turmas = src("lib/queries/cohort-products.ts");
  assert.doesNotMatch(turmas, /installment|price_headline/);
  assert.match(src("lib/catalog/storefront.ts"), /if \(needs\.length === 0\) return null;/);
});

test("her format: the instalment in front, the price right below with its cents, no third line unless written", () => {
  const d = installmentDisplay({ config: { price_headline: "parcelado" }, priceCents: 189700, campaignOn: false, quote: quote12 })!;
  assert.equal(d.headline, "12x de R$ 196,20");
  assert.deepEqual([d.headlineBefore, d.headlineValue, d.headlineAfter], ["12x de", "R$ 196,20", ""]);
  assert.equal(d.below, "ou R$ 1.897,00 à vista");
  assert.equal(d.total, null);
  assert.equal(d.count, 12);
  assert.equal(d.totalCents, 235437);
  assert.equal(d.manual, false);
});

test("the number of instalments is hers to choose; a plan PagBank does not offer shows the price instead", () => {
  const six = installmentDisplay({ config: { price_headline: "parcelado", headline_installments: 6 }, priceCents: 189700, campaignOn: false, quote: pickPlan(ladder, 6) })!;
  assert.equal(six.headline, "6x de R$ 351,80");
  assert.equal(pickPlan(ladder, 10), null);
  assert.equal(installmentDisplay({ config: { price_headline: "parcelado", headline_installments: 10 }, priceCents: 189700, campaignOn: false, quote: pickPlan(ladder, 10) }), null);
  assert.equal(headlineInstallmentsOf(1), 12);
  assert.equal(headlineInstallmentsOf(13), 12);
  assert.equal(headlineInstallmentsOf("7"), 7);
});

test("no value known = the price leads: never a number guessed by dividing", () => {
  assert.equal(installmentDisplay({ config: { price_headline: "parcelado" }, priceCents: 189700, campaignOn: false, quote: null }), null);
  const p = toSaleProduct(row({ price_headline: "parcelado" }), [], NOW)!;
  assert.equal(p.installment, null);
  assert.equal(p.headlineInstallments, 12, "the checkout still knows which plan to name from its own ladder");
  // an answer that adds up to less than the price is not an instalment of this price
  assert.equal(installmentDisplay({ config: { price_headline: "parcelado" }, priceCents: 189700, campaignOn: false, quote: { installmentCents: 15808, totalCents: 189696 } }), null);
});

test("PagBank's ladder becomes one stored row per plan from 2x up, for the AMOUNT asked", () => {
  const rows = quoteRowsFromLadder(189700, ladder, "2026-11-30T20:00:00.000Z");
  assert.deepEqual(rows.map((r) => [r.amount_cents, r.installments, r.installment_cents, r.total_cents]), [[189700, 6, 35180, 211080], [189700, 12, 19620, 235437]]);
  assert.equal(quoteIsFresh("2026-11-30T20:00:00.000Z", Date.parse("2026-11-30T20:59:59.000Z")), true);
  assert.equal(quoteIsFresh("2026-11-30T20:00:00.000Z", Date.parse("2026-11-30T21:00:00.000Z")), false, "asked again after the TTL");
  assert.equal(QUOTE_TTL_MS, 3_600_000);
  assert.equal(quoteIsFresh(null, NOW), false);
});

test("the instalment follows the price: regular, programmed and campaign prices are each asked for ahead of time", () => {
  const T = "2026-12-05T03:00:00.000Z";
  const camp: CatalogCampaign = { id: 1, name: "c", badge_label: null, discount_label: "", note: null, starts_at: "2027-03-10T03:00:00.000Z", ends_at: "2027-03-21T03:00:00.000Z", status: "published", prices: { 2: 149700 } };
  const ended: CatalogCampaign = { ...camp, id: 2, starts_at: "2026-11-01T03:00:00.000Z", ends_at: "2026-11-30T03:00:00.000Z", prices: { 2: 99900 } };
  const draft: CatalogCampaign = { ...camp, id: 3, status: "draft", prices: { 2: 88800 } };
  const r = row({ price_cents: 299700, next_price_cents: 189700, next_price_at: T, price_headline: "parcelado" });
  const amounts = installmentNeeds([r], [camp, ended, draft], Date.parse(T) - 86_400_000).map((n) => n.amountCents).sort((a, b) => a - b);
  assert.deepEqual(amounts, [149700, 189700, 299700], "today's price, the programmed price and the coming campaign; not an ended or a draft campaign");
  // and each amount shows ITS OWN stored answer
  const answers: Record<number, { installmentCents: number; totalCents: number }> = {
    299700: { installmentCents: 30997, totalCents: 371958 }, 189700: quote12, 149700: { installmentCents: 15483, totalCents: 185792 },
  };
  const pay = { quote: (a: number) => answers[a] ?? null, templates: DEFAULT_PAY_TEMPLATES };
  assert.equal(toSaleProduct(r, [camp], Date.parse(T) - 1000, pay)!.installment!.headline, "12x de R$ 309,97");
  assert.equal(toSaleProduct(r, [camp], Date.parse(T), pay)!.installment!.headline, "12x de R$ 196,20");
  const during = toSaleProduct(r, [camp], Date.parse("2027-03-15T03:00:00.000Z"), pay)!;
  assert.equal(during.installment!.headline, "12x de R$ 154,83");
  assert.equal(during.installment!.below, "ou R$ 1.497,00 à vista");
  assert.equal(during.compareAtPriceLabel, "R$ 1.897", "the struck regular price is still the campaign's business");
});

test("a value typed by hand: used for the regular price, never during a campaign, never below the price", () => {
  const cfg = { price_headline: "parcelado", installment_override_cents: 19900 };
  const manual = installmentDisplay({ config: cfg, priceCents: 189700, campaignOn: false, quote: quote12 })!;
  assert.equal(manual.headline, "12x de R$ 199,00");
  assert.equal(manual.manual, true);
  assert.equal(manual.totalCents, 238800);
  // a campaign price has its own instalment: PagBank's
  const promo = installmentDisplay({ config: cfg, priceCents: 149700, campaignOn: true, quote: { installmentCents: 15483, totalCents: 185792 } })!;
  assert.equal(promo.headline, "12x de R$ 154,83");
  assert.equal(promo.manual, false);
  // 12 × R$ 100,00 is less than R$ 1.897,00: not shown; PagBank's answer is
  const low = installmentDisplay({ config: { ...cfg, installment_override_cents: 10000 }, priceCents: 189700, campaignOn: false, quote: quote12 })!;
  assert.equal(low.manual, false);
  assert.equal(low.headline, "12x de R$ 196,20");
});

test("the admin refuses what would show a wrong instalment", () => {
  const ok = { headline: "parcelado", installments: 12, overrideCents: null, priceCents: 189700, hasNextPrice: false, texts: {} };
  assert.equal(installmentInputProblem(ok), null);
  assert.equal(installmentInputProblem({ ...ok, headline: "outro" }), "HEADLINE_MODE");
  assert.equal(installmentInputProblem({ ...ok, installments: 1 }), "INSTALLMENTS_RANGE");
  assert.equal(installmentInputProblem({ ...ok, installments: 13 }), "INSTALLMENTS_RANGE");
  assert.equal(installmentInputProblem({ ...ok, overrideCents: 0 }), "OVERRIDE_VALUE");
  assert.equal(installmentInputProblem({ ...ok, overrideCents: 15808 }), "OVERRIDE_BELOW_PRICE", "R$ 1.897,00 ÷ 12 is not what is charged");
  assert.equal(installmentInputProblem({ ...ok, overrideCents: 19620, hasNextPrice: true }), "OVERRIDE_WITH_NEXT_PRICE");
  assert.equal(installmentInputProblem({ ...ok, overrideCents: 19620 }), null);
  assert.equal(installmentInputProblem({ ...ok, texts: { below: "ou {preco_avista} à vista, 12x sem juros" } }), "PAY_TEXT_NO_INTEREST");
  assert.equal(installmentInputProblem({ ...ok, texts: { headline: "x".repeat(81) } }), "PAY_TEXT_LENGTH");
  const action = src("actions/catalog-admin.ts");
  assert.match(action, /const problem = installmentInputProblem\(/, "checked on the server, not only in the form");
  assert.match(action, /if \(problem\) return \{ ok: false, error: problem \};/);
  assert.match(action, /"installment_quote_refresh"/, "asking PagBank from the admin is audited");
  assert.match(action, /"payment_texts_update"/);
});

test("payment texts are hers: per product, else the site's, else the built-in — with the four tokens", () => {
  const site = payTemplatesFrom({ headline: "", below: "ou {preco_avista} no Pix ou à vista", total: "no cartão de crédito · total de {total}" });
  assert.equal(site.headline, DEFAULT_PAY_TEMPLATES.headline, "an empty site headline is the built-in one");
  const d = installmentDisplay({ config: { price_headline: "parcelado" }, priceCents: 189700, campaignOn: false, quote: quote12, templates: site })!;
  assert.equal(d.below, "ou R$ 1.897,00 no Pix ou à vista");
  assert.equal(d.total, "no cartão de crédito · total de R$ 2.354,37");
  const own = installmentDisplay({
    config: { price_headline: "parcelado", pay_headline_text: "Em até {parcelas}x de {valor_parcela} no cartão", pay_below_text: "À vista: {preco_avista}", pay_total_text: "Total parcelado: {total}" },
    priceCents: 189700, campaignOn: false, quote: quote12, templates: site,
  })!;
  assert.equal(own.headline, "Em até 12x de R$ 196,20 no cartão");
  assert.deepEqual([own.headlineBefore, own.headlineValue, own.headlineAfter], ["Em até 12x de", "R$ 196,20", "no cartão"]);
  assert.equal(own.below, "À vista: R$ 1.897,00");
  assert.equal(own.total, "Total parcelado: R$ 2.354,37");
  assert.equal(payTemplatesFrom({}).total, "", "no third line until she writes one");
  assert.equal(payTemplatesFrom({ total: "" }).total, "");
});

test("'sem juros' is never said of a plan that charges interest", () => {
  assert.equal(claimsNoInterest("12x sem juros"), true);
  assert.equal(claimsNoInterest("12x SEM  JUROS"), true);
  assert.equal(claimsNoInterest("parcelamento com acréscimo"), false);
  // even if such a text reached the database, the card falls back to the built-in wording
  const d = installmentDisplay({
    config: { price_headline: "parcelado", pay_headline_text: "{parcelas}x de {valor_parcela} sem juros", pay_total_text: "sem juros" },
    priceCents: 189700, campaignOn: false, quote: quote12, templates: { headline: "{parcelas}x sem juros de {valor_parcela}", below: "ou {preco_avista} à vista", total: "" },
  })!;
  assert.equal(d.headline, "12x de R$ 196,20");
  assert.equal(d.total, null);
  for (const f of ["components/landing/pricing-cta.tsx", "components/landing/loja-view.tsx", "lib/catalog/installments-shared.ts"]) {
    const code = src(f).split("\n").filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*") && !l.trim().startsWith("/*") && !l.trim().startsWith("{/*")).join("\n");
    assert.doesNotMatch(code.replace(/claimsNoInterest[\s\S]*?\n\}/, ""), /sem juros/i, f);
  }
});

test("PagBank is never in the way of a page: a limit on the call, the last answer on failure, nothing thrown", () => {
  const server = src("lib/catalog/installments.ts");
  assert.match(server, /^import "server-only";/, "service role only");
  assert.match(server, /withLimit\(getInstallmentOptions\(amountCents\), PAGBANK_LIMIT_MS\)/);
  assert.match(server, /catch \(e\) \{\s*failedAt\.set\(amountCents, nowMs\);/);
  assert.match(server, /return null;\s*\}\s*\}/);
  assert.match(src("lib/catalog/storefront.ts"), /catch \(e\) \{\s*console\.error\("payContextFor failed", e\);\s*return null;/);
  // the two views show the same block, inside the price that is hidden while it is being refreshed
  for (const f of ["components/landing/pricing-cta.tsx", "components/landing/loja-view.tsx"]) {
    const code = src(f);
    assert.match(code, /inst\.headlineValue/, f);
    assert.match(code, /inst\.below/, f);
    assert.match(code, /inst\.total &&/, f);
    const start = code.indexOf("<LivePrice"), value = code.indexOf("inst.headlineValue"), end = code.indexOf("</LivePrice>", value);
    assert.ok(start >= 0 && value > start && end > value, `${f}: the instalment sits inside <LivePrice>`);
  }
  // the preview and the public store go through the same loader
  const loader = src("lib/catalog/storefront.ts");
  assert.match(loader, /saleProducts\(rows, campaigns, now, await payContextFor\(rows, campaigns, now\)\)/);
  // (the preview with drafts may hand over the payment texts with their drafts — Karina 2026-12-05)
  assert.match(loader, /saleProducts\(rows, list, opts\.atMs, await payContextFor\(rows, list, opts\.atMs, opts\.payTemplates \?\? null\)\)/);
});

test("the patch is additive, idempotent, lock-bounded, and the quote table is closed to the browser", () => {
  const sql = readFileSync(path.join(process.cwd(), "..", "schema-patch-catalogo-parcelamento.sql"), "utf8");
  assert.match(sql, /SET LOCAL lock_timeout = '3s';/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS price_headline\s+text\s+NOT NULL DEFAULT 'avista'/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS headline_installments\s+smallint NOT NULL DEFAULT 12/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.installment_quotes/);
  assert.match(sql, /PRIMARY KEY \(amount_cents, installments\)/);
  assert.match(sql, /ALTER TABLE public\.installment_quotes ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /REVOKE ALL ON public\.installment_quotes FROM PUBLIC, anon, authenticated;/);
  assert.doesNotMatch(sql, /\bDROP\b|\bDELETE FROM\b|UPDATE public\.(cohorts|revalida_products)/i, "nothing existing is changed");
  const back = readFileSync(path.join(process.cwd(), "..", "schema-patch-catalogo-parcelamento-rollback.sql"), "utf8");
  assert.match(back, /DROP TABLE IF EXISTS public\.installment_quotes;/);
  for (const c of ["price_headline", "headline_installments", "installment_override_cents", "pay_headline_text", "pay_below_text", "pay_total_text"]) {
    assert.match(sql, new RegExp(`ADD COLUMN IF NOT EXISTS ${c}\\b`), c);
    assert.match(back, new RegExp(`DROP COLUMN IF EXISTS ${c}\\b`), c);
  }
});

test("admin strings exist in both languages", () => {
  const pt = JSON.parse(src("locales/admin/pt-BR.json")).catalog, en = JSON.parse(src("locales/admin/en.json")).catalog;
  const keys = (o: Record<string, unknown>, pre = ""): string[] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v as Record<string, unknown>, `${pre}${k}.`) : [`${pre}${k}`]));
  assert.deepEqual(keys(pt.pay).sort(), keys(en.pay).sort());
  assert.ok(keys(pt.pay).length >= 30);
  for (const e of ["HEADLINE_MODE", "INSTALLMENTS_RANGE", "OVERRIDE_VALUE", "OVERRIDE_BELOW_PRICE", "OVERRIDE_WITH_NEXT_PRICE", "PAY_TEXT_LENGTH", "PAY_TEXT_NO_INTEREST"]) {
    assert.ok(pt.product.errors[e], e);
    assert.ok(en.product.errors[e], e);
  }
  const client = src("app/admin/produtos/produtos-client.tsx");
  for (const m of client.matchAll(/t\("catalog\.pay\.([a-zA-Z.]+)"/g)) {
    const v = m[1].split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], pt.pay);
    assert.ok(typeof v === "string", `catalog.pay.${m[1]}`);
  }
});
