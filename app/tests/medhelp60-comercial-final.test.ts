import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { toSaleProduct, type StorefrontCohort, type StorefrontProductRow } from "@/lib/catalog/storefront-shared";
import type { CatalogCampaign } from "@/lib/catalog/pricing";
import { DEFAULT_PAY_TEMPLATES, type QuoteValue } from "@/lib/catalog/installments-shared";
import {
  MEDHELP60_DEFAULT_TEXTS, MEDHELP60_PRICE_TEXTS, medhelp60CampaignLastDay, medhelp60PriceLines,
} from "@/lib/catalog/medhelp60-moment";

// MedHelp 60D independente — Karina's FINAL commercial wording of 2026-12-09 (msg 1a25903f45fa196f, §3.2, §3.4, §3.5, §4).
// Her texts are pinned word for word. Every number on the page comes from the product, its campaign and PagBank's answer:
// the figures below are TEST FIXTURES (the answers she checked in PagBank, parsed/60d-avulso-2026-12-08/parcelas.js), never page text.

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");
const VIEW = "components/landing/medhelp60-sales-view.tsx";
/** The view without its code comments: what a visitor can read. */
const visible = (f: string) => src(f).split(/\r?\n/).filter((l) => !/^\s*(\/\/|\{\/\*)/.test(l)).join("\n");

const NOW = Date.parse("2027-01-10T12:00:00Z");
const turma = (over: Partial<StorefrontCohort> = {}): StorefrontCohort => ({
  id: 2, slug: "revalida-2", name: "Turma 2027.2", active: true, archived_at: null,
  test_date: "2027-09-12", date_confirmed: true, unlock60dDate: "2027-07-14", ...over,
});
// The loader reads the 60D product as 'parcelado' (storefront.ts rowOf), which is what these rows say.
const m60 = (over: Partial<StorefrontProductRow> = {}): StorefrontProductRow => ({
  id: 11, slug: "medhelp-60d-revalida-2", kind: "medhelp_60d", name: "MedHelp 60D — Turma 2027.2", status: "published",
  price_cents: 109700, next_price_cents: null, next_price_at: null, sale_starts_at: null, sale_ends_at: null,
  show_struck_price: true, show_discount_percent: true, display_order: 5, tagline: null,
  price_headline: "parcelado", headline_installments: 12,
  first: turma(), second: null, second_cohort_id: null, sales_authorized: true, commercial_switch_on: true, ...over,
});
const launch = (over: Partial<CatalogCampaign> = {}): CatalogCampaign => ({
  id: 3, name: "Lançamento 60D", badge_label: "LANÇAMENTO", discount_label: "{percentual}% OFF", note: "Nota da campanha",
  starts_at: "2027-01-05T03:00:00.000Z", ends_at: "2027-07-14T03:00:00.000Z", status: "published", prices: { 11: 89700 }, ...over,
});
// PagBank's 12x answers for the two prices (fixtures).
const QUOTES: Record<number, QuoteValue> = {
  89700: { installmentCents: 9277, totalCents: 111327 },
  109700: { installmentCents: 11346, totalCents: 136149 },
};
const pay = { quote: (amount: number, n: number) => (n === 12 ? (QUOTES[amount] ?? null) : null), templates: DEFAULT_PAY_TEMPLATES };

// ── §3.1 hero (unchanged) ─────────────────────────────────────────────────────

test("§3.1 the hero is exactly hers in every moment and names no edital anywhere on the page", () => {
  const v = src(VIEW);
  assert.match(v, /k="m60v\.hero\.eyebrow" fallback="PREPARAÇÃO INTENSIVA"/);
  assert.match(v, /k="m60v\.hero\.title" fallback="MedHelp 60D"/);
  assert.match(v, /k="m60v\.hero\.headline" fallback="A contagem regressiva começou\."/);
  assert.match(v, /k="m60v\.hero\.body" fallback="Preparação estratégica para a reta final do Revalida INEP\."/);
  assert.doesNotMatch(visible(VIEW), /edital/i);
  // the same words are the fallback whatever the moment: no key depends on it
  assert.doesNotMatch(v, /m60v\.hero\.[a-z]+\.(presale|open|launch|regular)/);
});

// ── §3.2 "O que está incluído" ────────────────────────────────────────────────

test("§3.2 the introduction of 'O que está incluído' is her definitive text", () => {
  const v = visible(VIEW);
  assert.ok(v.includes('fallback="Uma metodologia integrada para revisar, fixar e treinar nos últimos 60 dias antes da prova."'));
  assert.doesNotMatch(v, /Os mesmos conteúdos do MedHelp 60D/);
});

// ── §3.4 "Como funciona o acesso" ─────────────────────────────────────────────

test("§3.4 the three steps: hers, word for word; step 2 turns automatically with the opening; step 3 is the same in every moment", () => {
  const v = visible(VIEW);
  assert.ok(v.includes('k="m60v.access.step1" fallback="Você conclui a compra com Pix ou cartão de crédito."'));
  assert.ok(v.includes('fallback="O acesso é programado: o MedHelp 60D é liberado automaticamente 60 dias antes da prova."'));
  assert.ok(v.includes('k="m60v.access.step2.open" fallback="O acesso é imediato após a confirmação do pagamento."'));
  assert.ok(v.includes('fallback="Revise, fixe os conhecimentos essenciais e treine com todos os recursos do intensivo até o dia da prova."'));
  assert.doesNotMatch(v, /Você estuda pelo cronograma/);
  // the switch is the one that already existed: the scheduled wording while any offered edition still waits
  assert.match(v, /\{scheduled \? \(\s*<SiteText[^>]*k="m60v\.access\.step2\.presale"/);
  assert.match(v, /const scheduled = products\.some\(\(p\) => p\.medhelp60\?\.accessScheduled !== false\);/);
  // step 3 has no condition of its own
  assert.match(v, /<Step n=\{3\}>\s*<SiteText\s+as="span"\s+k="m60v\.access\.step3"/);
});

// ── §3.5 final call ───────────────────────────────────────────────────────────

test("§3.5 final call: highlighted title, her sentence right below it, then the button 'Comprar agora' — same in every moment", () => {
  const raw = src(VIEW);
  const v = visible(VIEW);
  assert.ok(v.includes('k="m60v.closing.title" fallback="Revise. Fixe. Treine."'));
  assert.ok(v.includes('fallback="Transforme os últimos dias de preparação em estudo estratégico e direcionado."'));
  assert.doesNotMatch(v, /já representa a sua preparação de reta final/);
  // the title is a heading in the page's accent token; the sentence follows it and comes before the buy buttons
  const from = raw.indexOf("Closing call");
  const closing = raw.slice(from, raw.indexOf("</section>", from));
  const iTitle = closing.indexOf("m60v.closing.title");
  const iBody = closing.indexOf("m60v.closing.body");
  const iButton = closing.indexOf("<BuyButton");
  assert.ok(iTitle > 0 && iBody > iTitle && iButton > iBody, "title < sentence < button");
  assert.match(closing, /<h2[^>]*id="m60v-fechamento"[\s\S]*?color: "var\(--brand-text\)"/);
  // "Comprar agora" is the buy button's own default text
  assert.match(raw, /p\.ctaText\?\.trim\(\) \|\| "Comprar agora"/);
  // semantic tokens only in what was added (no literal colour besides the page's existing background gradient)
  assert.doesNotMatch(closing, /#[0-9a-f]{3,8}\b|rgb\(|rgba\(/i);
});

// ── §4 price lines (pure) ─────────────────────────────────────────────────────

test("§4 the price lines are her sentences with every number filled in from PagBank's answer", () => {
  assert.equal(MEDHELP60_PRICE_TEXTS.cash, "{preco_avista} à vista");
  assert.equal(MEDHELP60_PRICE_TEXTS.card, "ou {parcelas}x de {valor_parcela} no cartão de crédito.");
  assert.equal(MEDHELP60_PRICE_TEXTS.total, "Total parcelado: {total}.");
  const special = medhelp60PriceLines({ priceCents: 89700, installment: { count: 12, ...QUOTES[89700] } });
  assert.deepEqual(special, {
    cash: "R$ 897,00 à vista", cashValue: "R$ 897,00", cashSuffix: "à vista",
    card: "ou 12x de R$ 92,77 no cartão de crédito.", total: "Total parcelado: R$ 1.113,27.",
  });
  const regular = medhelp60PriceLines({ priceCents: 109700, installment: { count: 12, ...QUOTES[109700] } });
  assert.deepEqual(regular, {
    cash: "R$ 1.097,00 à vista", cashValue: "R$ 1.097,00", cashSuffix: "à vista",
    card: "ou 12x de R$ 113,46 no cartão de crédito.", total: "Total parcelado: R$ 1.361,49.",
  });
});

test("§4 without PagBank's answer there is no instalment and no total: never a number guessed by dividing", () => {
  const l = medhelp60PriceLines({ priceCents: 89700, installment: null });
  assert.equal(l.cash, "R$ 897,00 à vista");
  assert.equal(l.card, null);
  assert.equal(l.total, null);
  // the whole path takes PagBank's installment; nothing divides the price
  assert.doesNotMatch(src("lib/catalog/medhelp60-moment.ts").split("export function medhelp60PriceLines")[1], /priceCents\s*\/\s*|\/\s*(12|count)/);
});

test("§4 the last valid day of the special condition: the campaign's end is exclusive (Brasília)", () => {
  assert.equal(medhelp60CampaignLastDay("2027-07-14T03:00:00.000Z"), "13/07/2027");   // ends 00:00 on 14/07 → valid through 13/07
  assert.equal(medhelp60CampaignLastDay("2027-01-12T03:00:00Z"), "11/01/2027");
  assert.equal(medhelp60CampaignLastDay("2027-03-01T03:00:00Z"), "28/02/2027");        // month boundary
  assert.equal(medhelp60CampaignLastDay("2027-01-01T03:00:00Z"), "31/12/2026");        // year boundary
  assert.equal(medhelp60CampaignLastDay("2027-01-12T15:00:00Z"), "12/01/2027");        // ends at noon on 12/01
  for (const v of [null, undefined, "", "amanhã"]) assert.equal(medhelp60CampaignLastDay(v), null);
});

// ── §4 the three moments, as the loader hands them to the store, the sales page and the checkout ──

test("§4 moment 1, pre-sale: label, R$ 897,00 à vista, 12x, total, access scheduled, end of the condition, 'Após a campanha: R$ 1.097,00.'", () => {
  const p = toSaleProduct(m60(), [launch()], NOW, pay)!;
  assert.deepEqual(p.medhelp60, { moment: "pre_venda", accessScheduled: true });
  assert.equal(p.saleBadgeLabel, "Preço exclusivo de pré-venda");
  const l = medhelp60PriceLines({ priceCents: p.priceCents, installment: p.installment });
  assert.deepEqual([l.cash, l.card, l.total], ["R$ 897,00 à vista", "ou 12x de R$ 92,77 no cartão de crédito.", "Total parcelado: R$ 1.113,27."]);
  assert.equal(p.accessText, "Acesso programado.");
  // exam date official → the release date (page) and the end of the special condition are published
  assert.equal(p.dateConfirmed, true);
  assert.equal(p.unlock60dDate, "2027-07-14");
  assert.equal(p.priceNote, "Condição especial até 13/07/2027. Após a campanha: R$ 1.097,00.");
  // never a struck price, a percentage or a coupon for this condition
  assert.equal(p.compareAtPriceCents, null);
  assert.equal(p.compareAtPriceLabel, null);
  assert.equal(p.discountPercent, null);
  assert.equal(p.discountText, null);
  assert.equal(p.savingsLabel, null);
  assert.equal(p.campaignNote, null);
});

test("§4 moment 1 before the exam date is official: not sold publicly; the admin preview publishes no release date and no end date", () => {
  assert.equal(toSaleProduct(m60({ first: turma({ date_confirmed: false }) }), [launch()], NOW, pay), null);
  const p = toSaleProduct(m60({ first: turma({ date_confirmed: false }), preview_without_official_date: true }), [launch()], NOW, pay)!;
  assert.equal(p.dateConfirmed, false);
  assert.equal(p.accessText, "Acesso programado.");
  assert.equal(p.priceNote, "Após a campanha: R$ 1.097,00.");
  const v = src(VIEW);
  assert.match(v, /const opening = scheduled && p\.dateConfirmed \? formatBrDate\(p\.unlock60dDate\) : null;/);
});

test("§4 moment 2, launch campaign after the opening: label, same price lines, immediate access, end of the condition, 'Após a campanha'", () => {
  const p = toSaleProduct(m60({ first: turma({ unlock60dDate: "2027-01-08", date_confirmed: true }) }), [launch({ ends_at: "2027-01-12T03:00:00.000Z" })], NOW, pay)!;
  assert.deepEqual(p.medhelp60, { moment: "lancamento", accessScheduled: false });
  assert.equal(p.saleBadgeLabel, "Preço especial de lançamento");
  const l = medhelp60PriceLines({ priceCents: p.priceCents, installment: p.installment });
  assert.deepEqual([l.cash, l.card, l.total], ["R$ 897,00 à vista", "ou 12x de R$ 92,77 no cartão de crédito.", "Total parcelado: R$ 1.113,27."]);
  assert.equal(p.accessText, "Acesso imediato após a confirmação do pagamento.");
  assert.equal(p.priceNote, "Condição especial até 11/01/2027. Após a campanha: R$ 1.097,00.");
  assert.equal(p.saleEndsAt, "2027-01-12T03:00:00.000Z");
  assert.equal(p.compareAtPriceLabel, null);
  assert.equal(p.discountPercent, null);
});

test("§4 moment 3, no special condition: 'Investimento', R$ 1.097,00 à vista, 12x R$ 113,46, total R$ 1.361,49, immediate access", () => {
  const p = toSaleProduct(m60({ first: turma({ unlock60dDate: "2027-01-01" }) }), [launch({ ends_at: "2027-01-08T03:00:00.000Z" })], NOW, pay)!;
  assert.deepEqual(p.medhelp60, { moment: "regular", accessScheduled: false });
  assert.equal(p.saleBadgeLabel, "Investimento");
  const l = medhelp60PriceLines({ priceCents: p.priceCents, installment: p.installment });
  assert.deepEqual([l.cash, l.card, l.total], ["R$ 1.097,00 à vista", "ou 12x de R$ 113,46 no cartão de crédito.", "Total parcelado: R$ 1.361,49."]);
  assert.equal(p.accessText, "Acesso imediato após a confirmação do pagamento.");
  assert.equal(p.priceNote, null);
  assert.equal(p.isOnSale, false);
  assert.equal(p.compareAtPriceLabel, null);
  assert.equal(p.discountPercent, null);
  // the edition stays identified
  assert.equal(p.firstEdition?.name, "Turma 2027.2");
});

test("§4 the store, the sales page and the checkout read the SAME label / access text / note from the one loader", () => {
  const p = toSaleProduct(m60(), [launch()], NOW, pay)!;
  // the checkout page hands exactly these three fields to its summary; the sales page and the store card read them too
  assert.match(src("app/checkout/page.tsx"), /\{ label: config\.saleBadgeLabel, accessText: config\.accessText \?\? "", note: config\.priceNote \?\? null \}/);
  assert.match(src(VIEW), /p\.saleBadgeLabel[\s\S]*p\.accessText[\s\S]*p\.priceNote/);
  assert.match(src("components/landing/loja-view.tsx"), /cohort\.priceNote/);
  assert.ok(p.saleBadgeLabel && p.accessText && p.priceNote);
  // the store card shows the label in every 60D moment (the regular one included), other products as before
  assert.match(src("components/landing/loja-view.tsx"), /\(cohort\.isOnSale \|\| cohort\.productKind === "medhelp_60d"\) && cohort\.saleBadgeLabel \?/);
});

test("§4 the 60D price block always states the instalment: the loader reads the product as 'parcelado'; the others keep their own setting", () => {
  const s = src("lib/catalog/storefront.ts");
  assert.match(s, /price_headline: p\.kind === "medhelp_60d" \? "parcelado" : \(p\.price_headline \?\? "avista"\),/);
  // with PagBank's answer the product carries it; with another instalment count the line follows it
  const p = toSaleProduct(m60(), [launch()], NOW, pay)!;
  assert.equal(p.installment?.count, 12);
  assert.equal(p.installment?.installmentCents, 9277);
  assert.equal(p.installment?.totalCents, 111327);
  assert.equal(p.headlineInstallments, 12);
});

// ── "Investimento" in public, "Preço regular" inside ──────────────────────────

test("'Investimento' is the public name of the regular price; 'Preço regular' stays in the admin and the rules", () => {
  assert.equal(MEDHELP60_DEFAULT_TEXTS.regularPriceLabel, "Investimento");
  // no public surface of the 60D says "Preço regular" (nothing did before either: the regular moment had no label at all)
  for (const f of [VIEW, "lib/catalog/medhelp60-moment.ts", "lib/catalog/storefront-shared.ts", "components/landing/loja-view.tsx", "app/checkout/checkout-client.tsx"]) {
    assert.doesNotMatch(visible(f), /Preço regular/, f);
  }
  // the admin keeps its own wording, in both languages' sources
  const ptBR = JSON.parse(src("locales/admin/pt-BR.json"));
  assert.equal(ptBR.catalog.product.price, "Preço regular (R$)");
  assert.equal(ptBR.catalog.m60.texts.field.presalePriceLabel, "Texto do preço");
});

test("§4 no hardcoded price, no struck price, no percentage, no coupon on the 60D sales page", () => {
  const v = visible(VIEW);
  assert.doesNotMatch(v, /R\$\s*\d/, "no price typed in the page");
  assert.doesNotMatch(v, /\d+\s*x\s*de/i, "no instalment typed in the page");
  assert.doesNotMatch(v, /compareAtPrice|discountPercent|discountText|savingsLabel|line-through|% ?OFF|cupom|coupon/i);
  const m = src("lib/catalog/medhelp60-moment.ts");
  const texts = m.slice(m.indexOf("export const MEDHELP60_DEFAULT_TEXTS"), m.indexOf("export type Medhelp60MomentTexts"));
  assert.doesNotMatch(texts.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""), /R\$\s*\d|\d{3}/, "the word constants hold no value");
});

// ── the regular sales page and the other products are not touched ─────────────

test("the regular sales page, the Revalida Plus pieces and their texts do not use any of this", () => {
  const regularPieces = [
    "components/landing/revalida-view.tsx", "components/landing/pricing-cta.tsx", "components/landing/sixty-d-section.tsx",
    "app/revalida/page.tsx", "lib/catalog/pricing.ts", "lib/catalog/installments-shared.ts",
  ];
  for (const f of regularPieces) {
    if (!existsSync(path.join(process.cwd(), "src", f))) continue;
    const s = src(f);
    assert.doesNotMatch(s, /medhelp60-moment|medhelp60-sales|Medhelp60SalesView|medhelp60PriceLines/, f);
    assert.doesNotMatch(s, /Revise\. Fixe\. Treine\.|Uma metodologia integrada|Investimento|Total parcelado/, f);
  }
  // other kinds keep their own price headline and label rules
  const plain = toSaleProduct(m60({ id: 7, slug: "revalida-2", kind: "revalida", price_headline: "avista" }), [], NOW, pay)!;
  assert.equal(plain.saleBadgeLabel, null);
  assert.equal(plain.installment, null);
  assert.equal(plain.medhelp60, null);
});

test("section 4 (Karina 2026-12-09): without an OFFICIAL exam date the 60D is not sold — store, sales page, checkout and charge route", () => {
  // Every public reader goes through toSaleProduct: null = no card, the sales page answers 404, the checkout and the
  // charge route refuse the slug. The database refuses the order as well (medhelp60_product_sellable).
  assert.equal(toSaleProduct(m60({ first: turma({ unlock60dDate: "2027-01-08", date_confirmed: false }) }), [launch({ ends_at: "2027-01-12T03:00:00.000Z" })], NOW, pay), null);
  assert.equal(toSaleProduct(m60({ first: turma({ unlock60dDate: "2027-01-01", date_confirmed: false }) }), [], NOW, pay), null);
  const loaders = src("lib/catalog/storefront.ts");
  assert.match(loaders, /return toSaleProduct\(rowOf\(data, switchOn\)/); // checkout + charge route (loadProductBySlug)
  assert.match(loaders, /return saleProducts\(rows, campaigns, now/); // store + sales page (loadMedhelp60ForSale)
  // Only the staff preview shows it, as it would be sold once the date is official.
  const p = toSaleProduct(m60({ first: turma({ unlock60dDate: "2027-01-08", date_confirmed: false }), preview_without_official_date: true }), [launch({ ends_at: "2027-01-12T03:00:00.000Z" })], NOW, pay)!;
  assert.equal(p.medhelp60?.accessScheduled, true);
  assert.equal(p.medhelp60?.moment, "pre_venda");
  assert.equal(p.accessText, MEDHELP60_DEFAULT_TEXTS.presaleAccessText);
  assert.doesNotMatch(p.priceNote ?? "", /Condição especial até/); // no end date derived from an unofficial date
  const reg = toSaleProduct(m60({ first: turma({ unlock60dDate: "2027-01-01", date_confirmed: false }), preview_without_official_date: true }), [], NOW, pay)!;
  assert.equal(reg.medhelp60?.accessScheduled, true);
  assert.equal(reg.accessText, MEDHELP60_DEFAULT_TEXTS.presaleAccessText);
});
