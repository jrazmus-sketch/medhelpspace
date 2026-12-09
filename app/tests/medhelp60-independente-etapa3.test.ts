import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { toSaleProduct, type StorefrontCohort, type StorefrontProductRow } from "@/lib/catalog/storefront-shared";
import type { CatalogCampaign } from "@/lib/catalog/pricing";
import { MEDHELP60_DEFAULT_TEXTS, medhelp60Display, medhelp60MomentAt, medhelp60OpeningMs } from "@/lib/catalog/medhelp60-moment";
import { MEDHELP60_COUPON_MESSAGE, medhelp60BlockMessage, medhelp60ReasonIn } from "@/lib/catalog/medhelp60-purchase";
import { lineApplies } from "@/lib/catalog/benefits-shared";
import { enrollmentBlockingPurchase, enrollmentInForce } from "@/lib/enrollment/purchase-block";

// MedHelp 60D independente — Etapa 3 (catálogo, campanhas e checkout), Karina 2026-12-08 19:10Z.
// Database side (blocks, order guard, campaign end rule, refunds, rollback): scripts/60d-etapa3-cenarios.js.

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");
const root = (p: string) => readFileSync(path.join(process.cwd(), "..", p), "utf8");

const NOW = Date.parse("2027-01-10T12:00:00Z");
const turma = (over: Partial<StorefrontCohort> = {}): StorefrontCohort => ({
  id: 2, slug: "revalida-2", name: "Turma 2027.2", active: true, archived_at: null,
  test_date: "2027-09-12", date_confirmed: false, unlock60dDate: "2027-07-14", ...over,
});
const m60 = (over: Partial<StorefrontProductRow> = {}): StorefrontProductRow => ({
  id: 11, slug: "medhelp-60d-revalida-2", kind: "medhelp_60d", name: "MedHelp 60D — Turma 2027.2", status: "published",
  price_cents: 109700, next_price_cents: null, next_price_at: null, sale_starts_at: null, sale_ends_at: null,
  show_struck_price: true, show_discount_percent: true, display_order: 5, tagline: null,
  first: turma(), second: null, second_cohort_id: null, sales_authorized: true, commercial_switch_on: true, ...over,
});
const launch = (over: Partial<CatalogCampaign> = {}): CatalogCampaign => ({
  id: 3, name: "Lançamento 60D", badge_label: "LANÇAMENTO", discount_label: "{percentual}% OFF", note: "Nota da campanha",
  starts_at: "2027-01-05T03:00:00.000Z", ends_at: "2027-07-14T03:00:00.000Z", status: "published", prices: { 11: 89700 }, ...over,
});

// ── the moment ───────────────────────────────────────────────────────────────

test("the opening is 00:00 in Brasília of the unlock day; unknown or malformed = null", () => {
  assert.equal(medhelp60OpeningMs("2027-07-14"), Date.parse("2027-07-14T03:00:00Z"));
  assert.equal(medhelp60OpeningMs("2027-07-14T00:00:00"), Date.parse("2027-07-14T03:00:00Z"));
  for (const v of [null, undefined, "", "14/07/2027"]) assert.equal(medhelp60OpeningMs(v), null);
});

test("campaign before the opening = pre-sale, after = launch (same campaign); no campaign = regular", () => {
  const opening = Date.parse("2027-07-14T03:00:00Z");
  assert.deepEqual(medhelp60MomentAt({ campaignOn: true, nowMs: opening - 1, openingMs: opening }), { moment: "pre_venda", accessScheduled: true });
  assert.deepEqual(medhelp60MomentAt({ campaignOn: true, nowMs: opening, openingMs: opening }), { moment: "lancamento", accessScheduled: false });
  assert.deepEqual(medhelp60MomentAt({ campaignOn: false, nowMs: opening - 1, openingMs: opening }), { moment: "regular", accessScheduled: true });
  assert.deepEqual(medhelp60MomentAt({ campaignOn: false, nowMs: opening + 1, openingMs: opening }), { moment: "regular", accessScheduled: false });
});

test("an unknown opening never promises immediate access", () => {
  assert.deepEqual(medhelp60MomentAt({ campaignOn: true, nowMs: NOW, openingMs: null }), { moment: "pre_venda", accessScheduled: true });
  assert.equal(medhelp60MomentAt({ campaignOn: false, nowMs: NOW, openingMs: null }).accessScheduled, true);
});

test("Karina's wording, word for word (e-mail of 2026-12-08 §7, final presentation of 2026-12-09 §4)", () => {
  assert.equal(MEDHELP60_DEFAULT_TEXTS.presalePriceLabel, "Preço exclusivo de pré-venda");
  assert.equal(MEDHELP60_DEFAULT_TEXTS.presaleAccessText, "Acesso programado.");
  assert.equal(MEDHELP60_DEFAULT_TEXTS.launchPriceLabel, "Preço especial de lançamento");
  assert.equal(MEDHELP60_DEFAULT_TEXTS.launchAccessText, "Acesso imediato após a confirmação do pagamento.");
  // 2026-12-09 §4: her final lines have no complementary sentence; the public name of the regular price is "Investimento".
  assert.equal(MEDHELP60_DEFAULT_TEXTS.presaleNote, "");
  assert.equal(MEDHELP60_DEFAULT_TEXTS.launchNote, "");
  assert.equal(MEDHELP60_DEFAULT_TEXTS.regularPriceLabel, "Investimento");
});

test("display: each moment's label, access text and note; the product's own text wins over the default", () => {
  const pre = medhelp60Display({ texts: {}, moment: "pre_venda", accessScheduled: true, regularPriceLabel: "R$ 1.097,00" });
  assert.deepEqual(pre, {
    badge: "Preço exclusivo de pré-venda", accessText: "Acesso programado.",
    priceNote: "Após a campanha: R$ 1.097,00.",
  });
  const lan = medhelp60Display({ texts: {}, moment: "lancamento", accessScheduled: false, regularPriceLabel: "R$ 1.097,00" });
  assert.deepEqual(lan, {
    badge: "Preço especial de lançamento", accessText: "Acesso imediato após a confirmação do pagamento.",
    priceNote: "Após a campanha: R$ 1.097,00.",
  });
  const own = medhelp60Display({ texts: { presale_price_label: "  Pré-venda  ", presale_note: "" }, moment: "pre_venda", accessScheduled: true, regularPriceLabel: "R$ 1.097,00" });
  assert.equal(own.badge, "Pré-venda");
  assert.equal(own.priceNote, "Após a campanha: R$ 1.097,00.");
  // a complementary text typed in the admin is still shown, before the end of the condition
  const typed = medhelp60Display({ texts: { presale_note: "Texto do produto" }, moment: "pre_venda", accessScheduled: true, regularPriceLabel: "R$ 1.097,00", campaignEndsOn: "13/07/2027" });
  assert.equal(typed.priceNote, "Texto do produto Condição especial até 13/07/2027. Após a campanha: R$ 1.097,00.");
  const reg = medhelp60Display({ texts: {}, moment: "regular", accessScheduled: false, regularPriceLabel: "R$ 1.097,00" });
  assert.deepEqual(reg, { badge: "Investimento", accessText: "Acesso imediato após a confirmação do pagamento.", priceNote: null });
});

test("regular price before the opening (no campaign) still says the access is scheduled", () => {
  const d = medhelp60Display({ texts: {}, moment: "regular", accessScheduled: true, regularPriceLabel: "R$ 1.097,00" });
  assert.equal(d.accessText, "Acesso programado.");
});

// ── the store card ───────────────────────────────────────────────────────────

test("hidden and not purchasable without BOTH the product's authorization and the general switch", () => {
  assert.equal(toSaleProduct(m60({ sales_authorized: false }), [], NOW), null);
  assert.equal(toSaleProduct(m60({ commercial_switch_on: false }), [], NOW), null);
  assert.equal(toSaleProduct(m60({ sales_authorized: undefined, commercial_switch_on: undefined }), [], NOW), null);
  assert.equal(toSaleProduct(m60({ status: "draft" }), [], NOW), null);
  // Karina 2026-12-09 §4: nor without an OFFICIAL exam date (the admin preview alone still shows it).
  assert.equal(toSaleProduct(m60(), [], NOW), null);
  assert.ok(toSaleProduct(m60({ preview_without_official_date: true }), [], NOW));
  assert.ok(toSaleProduct(m60({ first: turma({ date_confirmed: true }) }), [], NOW));
});

test("the authorization and the switch are read only for the 60D product (other kinds unaffected)", () => {
  const regular = m60({ id: 7, slug: "revalida-2", kind: "revalida", sales_authorized: false, commercial_switch_on: false });
  assert.ok(toSaleProduct(regular, [], NOW));
});

test("pre-sale: special price, no struck price, no percentage, Karina's texts, the regular price with cents", () => {
  // The admin preview of a product whose edition has no official date yet (publicly it is not sold: §4 of 2026-12-09).
  const p = toSaleProduct(m60({ preview_without_official_date: true }), [launch()], NOW)!;
  assert.equal(p.priceCents, 89700);
  assert.equal(p.compareAtPriceCents, null);
  assert.equal(p.compareAtPriceLabel, null);
  assert.equal(p.discountPercent, null);
  assert.equal(p.discountText, null);
  assert.equal(p.savingsLabel, null);
  assert.equal(p.saleBadgeLabel, "Preço exclusivo de pré-venda");
  assert.equal(p.accessText, "Acesso programado.");
  // exam date not official in this fixture: the end of the condition (derived from the opening) is not published yet
  assert.equal(p.priceNote, "Após a campanha: R$ 1.097,00.");
  assert.equal(p.campaignNote, null);
  assert.deepEqual(p.medhelp60, { moment: "pre_venda", accessScheduled: true });
});

test("after the opening the SAME campaign reads as launch, with immediate access", () => {
  const p = toSaleProduct(m60({ first: turma({ unlock60dDate: "2027-01-08", date_confirmed: true }) }), [launch({ ends_at: "2027-01-12T03:00:00.000Z" })], NOW)!;
  assert.equal(p.priceCents, 89700);
  assert.equal(p.saleBadgeLabel, "Preço especial de lançamento");
  assert.equal(p.accessText, "Acesso imediato após a confirmação do pagamento.");
  assert.equal(p.saleEndsAt, "2027-01-12T03:00:00.000Z");
  assert.deepEqual(p.medhelp60, { moment: "lancamento", accessScheduled: false });
});

test("campaign over: regular R$ 1.097, labelled \"Investimento\" (the public name of the regular price)", () => {
  const p = toSaleProduct(m60({ first: turma({ unlock60dDate: "2027-01-01", date_confirmed: true }) }), [launch({ ends_at: "2027-01-08T03:00:00.000Z" })], NOW)!;
  assert.equal(p.priceCents, 109700);
  assert.equal(p.saleBadgeLabel, "Investimento");
  assert.equal(p.isOnSale, false);
  assert.deepEqual(p.medhelp60, { moment: "regular", accessScheduled: false });
});

test("exam postponed (new opening ahead): the store says 'Acesso programado' again, never immediate access", () => {
  const p = toSaleProduct(m60({ first: turma({ unlock60dDate: "2027-09-01", date_confirmed: true }) }), [], NOW)!;
  assert.equal(p.accessText, "Acesso programado.");
  assert.equal(p.medhelp60?.accessScheduled, true);
});

// ── benefits, blocks, enrollment in force ────────────────────────────────────

test("benefit lines: a 60D product takes only the lines written for IT (never the preparation's lines)", () => {
  const p = { productId: 11, productKind: "medhelp_60d" as const };
  assert.equal(lineApplies({ product_id: 11, kind: null }, p), true);
  assert.equal(lineApplies({ product_id: 7, kind: null }, p), false);
  assert.equal(lineApplies({ product_id: null, kind: null }, p), false);
  assert.equal(lineApplies({ product_id: null, kind: "revalida" }, p), false);
  // the existing products are unchanged
  assert.equal(lineApplies({ product_id: null, kind: null }, { productId: 7, productKind: "revalida" }), true);
});

test("block reasons: read from a database error, pt-BR messages, coupons refused", () => {
  assert.equal(medhelp60ReasonIn('new row violates: MEDHELP60_HAS_FULL_PREPARATION'), "MEDHELP60_HAS_FULL_PREPARATION");
  assert.equal(medhelp60ReasonIn("duplicate key"), null);
  assert.equal(medhelp60BlockMessage("MEDHELP60_ALREADY_ENROLLED"), "Você já tem o MedHelp 60D desta edição.");
  assert.equal(medhelp60BlockMessage("MEDHELP60_COVERED_BY_PLUS"), "Seu Revalida Plus já inclui o MedHelp 60D desta edição.");
  assert.match(medhelp60BlockMessage("MEDHELP60_ORDER_WITHOUT_PRODUCT"), /suporte/);
  assert.equal(MEDHELP60_COUPON_MESSAGE, "Cupons não se aplicam ao MedHelp 60D.");
});

test("a 60D enrollment is in force until the exam day (Brasília) or the extension, whichever is later", () => {
  const row = (over = {}) => ({
    cohort_id: 2, rollover_to_cohort_id: null, access_level: "medhelp_60d", access_extended_until: null,
    cohort: { membership_ends_at: "2026-01-01T00:00:00Z", test_date: "2027-09-12" }, ...over,
  });
  assert.equal(enrollmentInForce(row(), "2027-09-13T02:59:00Z"), true);   // 12/09 23:59 in Brasília
  assert.equal(enrollmentInForce(row(), "2027-09-13T03:00:00Z"), false);  // 13/09 00:00 in Brasília
  assert.equal(enrollmentInForce(row({ access_extended_until: "2027-10-01" }), "2027-09-20T12:00:00Z"), true);
  assert.equal(enrollmentInForce(row({ cohort: { membership_ends_at: null, test_date: null } }), "2030-01-01T00:00:00Z"), true);
  // the regular enrollment keeps its own rule (membership_ends_at)
  assert.equal(enrollmentInForce(row({ access_level: "completo" }), "2027-01-10T12:00:00Z"), false);
  // one student, one enrollment: a 60D enrollment in force blocks buying another turma
  assert.ok(enrollmentBlockingPurchase([row()], 5, "2027-01-10T12:00:00Z"));
});

// ── the wiring (source checks) ───────────────────────────────────────────────

test("the 60D product never enters the general sale list (store cards, sales page, home, funnels, coupons)", () => {
  const s = src("lib/catalog/storefront.ts");
  assert.match(s, /\.neq\("kind", "medhelp_60d"\)/);
  assert.match(s, /export async function loadMedhelp60ForSale/);
  assert.match(src("app/loja/page.tsx"), /getMedhelp60ForSale/);
});

test("checkout page, charge route and payment confirmation all ask the database who may buy", () => {
  assert.match(src("app/checkout/page.tsx"), /medhelp60PurchaseBlock\(/);
  const charge = src("app/api/pagbank/charge/route.ts");
  assert.match(charge, /medhelp60PurchaseBlock\(/);
  assert.match(charge, /MEDHELP60_COUPON_MESSAGE/);
  const fin = src("lib/pagbank/finalize.ts");
  assert.match(fin, /medhelp60PurchaseBlock\(/);
  assert.match(fin, /stage: "medhelp60_blocked"/);
  assert.match(fin, /stage: "product_unreadable"/);
});

test("authorizing a sale and the general switch are super_admin only", () => {
  const a = src("actions/catalog-admin.ts");
  for (const fn of ["setMedhelp60SalesAuthorized", "setMedhelp60CommercialSwitch"]) {
    const body = a.slice(a.indexOf(`export async function ${fn}`), a.indexOf("export", a.indexOf(`export async function ${fn}`) + 10));
    assert.match(body, /requireSuperAdmin\(\)/, fn);
  }
});

test("the opening is a refresh instant of the price pages (the wording turns at 00:00, not at the next hourly rebuild)", () => {
  assert.match(src("lib/catalog/price-sync.ts"), /medhelp60_opening_at/);
  assert.match(src("lib/catalog/price-sync.ts"), /derived_opening_at/);
});

test("database patch: a new 60D product is born NOT authorized; no struck price; the switch is never read by access", () => {
  const p = root("schema-patch-60d-etapa3-catalogo.sql");
  assert.match(p, /NEW\.sales_authorized := false/);
  assert.match(p, /NEW\.show_struck_price := false/);
  assert.match(p, /MEDHELP60_CAMPAIGN_RULE/);
  const rb = root("schema-patch-60d-etapa3-catalogo-rollback.sql");
  assert.match(rb, /ROLLBACK_REFUSED/);
});

// Browser check (2026-12-08): what the store and the checkout say around a MedHelp 60D card.
test("no 'Acesso imediato' next to a 60D bought before its opening (store trust line and top bar, checkout top bar)", () => {
  const loja = src("components/landing/loja-view.tsx");
  assert.match(loja, /!cohorts\.some\(\(c\) => c\.medhelp60\?\.accessScheduled\) && \(/);
  assert.match(loja, /<AnnouncementBar immediateAccess=\{!cohorts\.some\(\(c\) => c\.medhelp60\?\.accessScheduled\)\} \/>/);
  const bar = src("components/landing/announcement-bar.tsx");
  assert.match(bar, /const MSG_SCHEDULED = "GARANTIA INCONDICIONAL DE 7 DIAS · "/);
  assert.doesNotMatch(bar.split("MSG_SCHEDULED =")[1].split("\n")[0], /IMEDIATO/);
  assert.match(src("app/checkout/page.tsx"), /<AnnouncementBar immediateAccess=\{!\(medhelp60 && config\.medhelp60\?\.accessScheduled !== false\)\} \/>/);
});

test("the 60D card is labelled 'Intensivo' and carries no per-turma 60D line; its checkout summary never says 'sistema completo'", () => {
  const loja = src("components/landing/loja-view.tsx");
  assert.match(loja, /cohort\.productKind === "medhelp_60d" \? <SiteText as="span" k="loja\.card\.medhelp60" fallback="Intensivo" \/>/);
  assert.match(loja, /sixtyDay=\{cohort\.productKind === "medhelp_60d" \? null : sixtyDay\}/);
  assert.match(loja, /ownSixtyDayLines\.length === 0 && sixtyDay && \(/);
  const ck = src("app/checkout/checkout-client.tsx");
  assert.match(ck, /\(medhelp60\s*\?\s*\["Acesso em todos os dispositivos"\]/);
});

test("checkout: a regular student of the same edition reads the real reason, not 'sua matrícula na MedHelp 60D está ativa'", () => {
  const page = src("app/checkout/page.tsx");
  const block = page.indexOf("medhelp60PurchaseBlock(createAdminClient()");
  const member = page.indexOf("alreadyMember = !medhelp60 && (memberships ?? []).some(");
  assert.ok(block > 0 && member > block, "the 60D database check runs first, as in the charge route");
  assert.match(page, /if \(!alreadyMember && !purchaseBlocked\) \{\r?\n\s*const blocking = enrollmentBlockingPurchase\(/);
  assert.equal(medhelp60BlockMessage("MEDHELP60_HAS_FULL_PREPARATION"), "Você já tem a preparação completa desta edição, que inclui o MedHelp 60D.");
});
