import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { toSaleProduct, type StorefrontCohort, type StorefrontProductRow } from "@/lib/catalog/storefront-shared";

// Revalida Plus, etapa 5 (Karina 2026-11-29): each product carries its OWN commercial texts — description,
// access validity, MedHelp 60D line(s), price note and buy-button text. Empty = the card's shared text.

const NOW = Date.parse("2027-01-10T12:00:00Z");
const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");
const root = (p: string) => readFileSync(path.join(process.cwd(), "..", p), "utf8");
const turma = (id: number): StorefrontCohort => ({
  id, slug: `revalida-${id}`, name: `Turma ${id}`, active: true, archived_at: null,
  test_date: "2027-09-12", date_confirmed: false, unlock60dDate: "2027-07-14",
});
const product = (over: Partial<StorefrontProductRow> = {}): StorefrontProductRow => ({
  id: 7, slug: "revalida-2", kind: "revalida", name: "Revalida 2027.2", status: "published", price_cents: 299700,
  next_price_cents: null, next_price_at: null, sale_starts_at: null, sale_ends_at: null,
  show_struck_price: true, show_discount_percent: true, display_order: 2, tagline: null,
  first: turma(2), second: null, second_cohort_id: null, ...over,
});

test("a product with no text of its own hands the card nothing — the shared texts stay", () => {
  const p = toSaleProduct(product(), [], NOW)!;
  assert.equal(p.description, null);
  assert.equal(p.accessText, null);
  assert.deepEqual(p.sixtyDayLines, []);
  assert.equal(p.priceNote, null);
  assert.equal(p.ctaText, null);
  // spaces only count as empty
  const blank = toSaleProduct(product({ description: "  ", access_text: " ", d60_text: " \n ", price_note: "", cta_text: " " }), [], NOW)!;
  assert.equal(blank.description, null);
  assert.equal(blank.accessText, null);
  assert.deepEqual(blank.sixtyDayLines, []);
  assert.equal(blank.priceNote, null);
  assert.equal(blank.ctaText, null);
});

test("the product's own texts reach the card exactly as written", () => {
  const p = toSaleProduct(product({
    description: "Preparação completa para duas edições.",
    access_text: "Acesso contínuo até a prova de 2028.1",
    d60_text: "MedHelp 60D da edição 2027.2\r\n\r\n  MedHelp 60D da edição 2028.1  ",
    price_note: "Pagamento único.",
    cta_text: "Quero o Revalida Plus",
  }), [], NOW)!;
  assert.equal(p.description, "Preparação completa para duas edições.");
  assert.equal(p.accessText, "Acesso contínuo até a prova de 2028.1");
  assert.deepEqual(p.sixtyDayLines, ["MedHelp 60D da edição 2027.2", "MedHelp 60D da edição 2028.1"], "one line per cycle");
  assert.equal(p.priceNote, "Pagamento único.");
  assert.equal(p.ctaText, "Quero o Revalida Plus");
});

test("both cards use the product's text when it has one and the shared text otherwise", () => {
  for (const file of ["components/landing/loja-view.tsx", "components/landing/pricing-cta.tsx"]) {
    const s = src(file);
    assert.match(s, /cohort\.accessText \? <span>\{cohort\.accessText\}<\/span> : <SiteText/, `${file}: validity`);
    assert.match(s, /cohort\.ctaText \? <span>\{cohort\.ctaText\}<\/span> : <SiteText/, `${file}: button`);
    assert.match(s, /cohort\.priceNote &&/, `${file}: price note`);
    assert.match(s, /cohort\.description &&/, `${file}: description`);
    assert.match(s, /ownSixtyDayLines\.length === 0 &&/, `${file}: the computed 60D line only when the product wrote none`);
  }
});

test("the texts are editable on every product, whatever the store reads (never locked with the turma's fields)", () => {
  const a = src("actions/catalog-admin.ts");
  const patch = a.slice(a.indexOf("const patch: Record<string, unknown> = {"));
  const always = patch.slice(0, patch.indexOf("};"));
  for (const col of ["description", "access_text", "d60_text", "price_note", "cta_text"]) {
    assert.match(always, new RegExp("\\b" + col + ":"), `${col} is in the always-editable part`);
    assert.match(src("lib/catalog/storefront.ts"), new RegExp("\\b" + col + "\\b"), `${col} is read by the store`);
  }
});

test("the patch only adds nullable columns, and has a rollback", () => {
  const sql = root("schema-patch-product-texts.sql");
  for (const col of ["description", "access_text", "d60_text", "price_note", "cta_text"]) {
    assert.match(sql, new RegExp("ADD COLUMN IF NOT EXISTS " + col + "\\s+text", "i"));
  }
  assert.doesNotMatch(sql, /NOT NULL|DROP TABLE|TRUNCATE|UPDATE\s+cohorts/i);
  assert.match(root("schema-patch-product-texts-rollback.sql"), /DROP COLUMN IF EXISTS description/i);
});

test("every admin label of the new fields exists in both languages", () => {
  for (const f of ["locales/admin/pt-BR.json", "locales/admin/en.json"]) {
    const c = JSON.parse(src(f)).catalog.product;
    for (const k of ["description", "accessText", "d60Text", "priceNote", "ctaText"]) {
      assert.ok(c[k], `${f}: ${k}`);
      assert.ok(c[`${k}Hint`], `${f}: ${k}Hint`);
    }
  }
});
