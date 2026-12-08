import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Revalida Plus, etapa 4 — the Produtos e campanhas admin (Karina 2026-11-25 §4–5). Source guards
// for the rules that must not quietly go away; the calculations are in catalogo-precos.test.ts.

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const actions = read("src/actions/catalog-admin.ts");
const page = read("src/app/admin/produtos/page.tsx");
const client = read("src/app/admin/produtos/produtos-client.tsx");

test("the screen and every write are for the billing roles only", () => {
  assert.match(page, /\["super_admin", "billing_admin"\]\.includes\(profile\.role/);
  const fns = [...actions.matchAll(/^export async function (\w+)/gm)].map((m) => m[1]);
  assert.deepEqual(fns.sort(), [
    "createMedhelp60Product", "createPlusProduct", "deleteCampaign", "deleteProduct", "publishCampaign", "refreshInstallmentQuotes",
    "saveCampaign", "savePaymentTexts", "setCampaignStatus", "setMedhelp60CommercialSwitch", "setMedhelp60SalesAuthorized", "updateProduct",
  ]);
  // The MedHelp 60D sale authorization and the general switch are Karina's commercial authorization: super_admin only.
  const superOnly = ["setMedhelp60CommercialSwitch", "setMedhelp60SalesAuthorized"];
  for (const fn of fns) {
    const body = actions.slice(actions.indexOf(`export async function ${fn}`));
    assert.match(body.slice(0, body.indexOf("\n}\n")), superOnly.includes(fn) ? /await requireSuperAdmin\(\)/ : /await requireBilling\(\)/, fn);
  }
});

test('"use server" file exports only async functions', () => {
  const exported = [...actions.matchAll(/^export (?!type )(\w+ \w+)/gm)].map((m) => m[1]);
  assert.ok(exported.every((e) => e === "async function"), exported.join(", "));
});

test("while the public site reads the turmas, an individual product's live fields are not edited here", () => {
  assert.match(actions, /const mirrored = source === "turmas" && before\.kind === "revalida"/);
  assert.match(actions, /if \(!mirrored\) \{[\s\S]*?price_cents: price,[\s\S]*?status: input\.status,/);
  assert.match(client, /const mirrored = source === "turmas" && p\.kind === "revalida"/);
});

test("a new Plus is born as a draft; a campaign is born as a draft; publishing checks every problem", () => {
  assert.match(actions, /kind: "revalida_plus",[\s\S]*?status: "draft"/);
  assert.match(actions, /insert\(\{ \.\.\.row, status: "draft" \}\)/);
  const publish = actions.slice(actions.indexOf("export async function publishCampaign"));
  assert.match(publish.slice(0, publish.indexOf("\n}\n")), /campaignProblems\(/);
});

test("a published campaign cannot be deleted, and a product with orders or enrollments cannot be deleted", () => {
  assert.match(actions, /if \(c\.status === "published"\) return \{ ok: false, error: "PUBLISHED" \}/);
  assert.match(actions, /from\("orders"\)[\s\S]*?eq\("product_id", id\)/);
  assert.match(actions, /if \(p\.kind !== "revalida_plus" && p\.kind !== "medhelp_60d"\) return \{ ok: false, error: "INDIVIDUAL" \}/);
});

test("every change is audited and the labels exist in both languages", () => {
  const acts = [...new Set([...actions.matchAll(/"((?:product|campaign)_[a-z]+)"/g)].map((m) => m[1]))].filter((a) => !a.endsWith("_id"));
  assert.deepEqual(acts.sort(), ["campaign_create", "campaign_delete", "campaign_end", "campaign_publish", "campaign_unpublish", "campaign_update", "product_create", "product_delete", "product_update"]);
  for (const lang of ["pt-BR", "en"]) {
    const d = JSON.parse(read(`src/locales/admin/${lang}.json`));
    for (const a of acts) assert.ok(d.auditLog.actions[a], `${lang} ${a}`);
    assert.ok(d.nav.products && d.catalog.title, lang);
  }
});

test("every catalog label the screen asks for exists in both languages", () => {
  const keys = new Set([...client.matchAll(/t\("(catalog\.[\w.]+)"/g)].map((m) => m[1]));
  const dyn: Record<string, string[]> = {
    "catalog.product.errors": ["NOT_FOUND", "NAME", "PRICE", "PUBLISHED_NEEDS_PRICE", "DATES", "WINDOW_ORDER", "NEXT_PRICE_PAIR", "CAMPAIGN_NOT_BELOW", "GENERIC"],
    "catalog.product.deleteErrors": ["NOT_FOUND", "INDIVIDUAL", "NOT_DRAFT", "IN_USE", "GENERIC"],
    "catalog.plus.errors": ["NAME", "EDITIONS", "EDITIONS_ORDER", "DUPLICATE", "GENERIC"],
    "catalog.campaign.errors": ["NOT_FOUND", "NAME", "DATES", "PRICE", "PROBLEMS", "PUBLISHED", "GENERIC", "MEDHELP60_RULE", "MEDHELP60_ONE_PRODUCT", "MIN_DAYS", "NO_TIME", "ENDED"],
    "catalog.campaign.problems": ["WINDOW", "NO_PRODUCTS", "PRICE_NOT_BELOW_REGULAR", "OVERLAP"],
    "catalog.campaign.state": ["draft", "running", "scheduled", "finished", "ended"],
    "catalog.campaign.confirm": ["end", "delete"],
    "catalog.status": ["draft", "published", "closed", "programmed"],
    "catalog.kind": ["revalida", "revalida_plus", "medhelp_60d"],
    "catalog.product.statusHint": ["draft", "published", "closed"],
    // MedHelp 60D independente (Etapa 3)
    "catalog.m60.errors": ["EDITIONS", "DUPLICATE", "GENERIC"],
    "catalog.m60.switch.errors": ["UNAUTHORIZED", "GENERIC"],
    "catalog.m60.auth.errors": ["UNAUTHORIZED", "NOT_FOUND", "NOT_60D", "GENERIC"],
    "catalog.m60.missingItem": ["published", "window", "authorized", "switch", "catalog"],
    "catalog.m60.texts.group": ["presale", "launch"],
    "catalog.m60.texts.field": ["presalePriceLabel", "presaleAccessText", "presaleNote", "launchPriceLabel", "launchAccessText", "launchNote"],
  };
  for (const [base, subs] of Object.entries(dyn)) for (const s of subs) keys.add(`${base}.${s}`);
  for (const lang of ["pt-BR", "en"]) {
    const d = JSON.parse(read(`src/locales/admin/${lang}.json`));
    for (const k of keys) {
      const v = k.split(".").reduce((o: unknown, part) => (o as Record<string, unknown> | undefined)?.[part], d);
      assert.equal(typeof v, "string", `${lang}: ${k}`);
    }
  }
});

test("the screen has no hardcoded Portuguese sentences (admin strings go through the locale files)", () => {
  const text = client.replace(/\/\/.*$/gm, "").replace(/placeholder="[^"]*"/g, "");
  assert.doesNotMatch(text, />\s*[A-ZÁÉÍÓÚ][a-záéíóúãõç]+ [a-záéíóúãõç ]{6,}</);
});

// ── MedHelp 60D independente (Karina 2026-12-08, Etapa 3): the admin screen ─────────────────────────

test("MedHelp 60D: the audit labels of the sale authorization and the general switch exist in both languages", () => {
  for (const a of ["medhelp60_sales_authorize", "medhelp60_sales_suspend", "medhelp60_commercial_switch"]) {
    assert.match(actions, new RegExp(`"${a}"`), a);
    for (const lang of ["pt-BR", "en"]) {
      const d = JSON.parse(read(`src/locales/admin/${lang}.json`));
      assert.ok(d.auditLog.actions[a], `${lang} ${a}`);
    }
  }
});

test("MedHelp 60D: only super_admin sees the authorize / suspend and the switch buttons; ON asks to confirm", () => {
  assert.match(page, /isSuperAdmin=\{profile\.role === "super_admin"\}/);
  assert.match(page, /medhelp60On=\{m60Switch\?\.value === "true"\}/);
  assert.match(client, /\{is60 && m60\.isSuperAdmin && \(/);
  const card = client.slice(client.indexOf("function Medhelp60Card"), client.indexOf("// ── campaigns"));
  assert.match(card, /\{isSuperAdmin \? \(\s*confirmOn \? \(/);
  assert.match(card, /switchOn \? change\(false\) : setConfirmOn\(true\)/);
  assert.match(card, /onClick=\{\(\) => change\(true\)\}/);
});

test("MedHelp 60D: no struck price, no percentage, no per-cycle text on the product; the six moment texts are drafted", () => {
  assert.match(client, /showStruckPrice: is60 \? false : p\.show_struck_price/);
  assert.match(client, /showDiscountPercent: is60 \? false : p\.show_discount_percent/);
  assert.match(client, /\{is60 \? \(\s*<p[^>]*>\{t\("catalog\.m60\.noStruck"\)\}<\/p>/);
  assert.match(client, /\{!is60 && \(\s*<label className="space-y-1">\s*<span className=\{labelCls\}>\{t\("catalog\.product\.d60Text"\)\}/);
  // the six moment texts are read from the shared field list (drafted, never saved live) and use Karina's wording as placeholders
  for (const k of ["presalePriceLabel", "presaleAccessText", "presaleNote", "launchPriceLabel", "launchAccessText", "launchNote"]) {
    assert.match(client, new RegExp(`key: "${k}"`), k);
  }
  assert.match(client, /placeholder=\{MEDHELP60_DEFAULT_TEXTS\[key\]\}/);
  assert.doesNotMatch(actions.slice(actions.indexOf("export async function updateProduct"), actions.indexOf("export async function deleteProduct")), /presale_|launch_/);
});

test("MedHelp 60D: a launch campaign has no typed end, one product, no percentage; the fixed rule offers no 60D product", () => {
  const editor = client.slice(client.indexOf("function CampaignEditor"), client.indexOf("function CampaignCard"));
  assert.match(editor, /endsAt: launch \? "" : endsAt,\s*endRule,\s*minDurationDays: launch \? minDaysNum : null,/);
  assert.match(editor, /const offered = products\.filter\(\(p\) => \(p\.kind === "medhelp_60d"\) === launch\)/);
  assert.match(editor, /if \(launch && on\) for \(const o of offered\) if \(o\.id !== p\.id\) out\[o\.id\] = \{ \.\.\.out\[o\.id\], on: false \}/);
  assert.match(editor, /\{!launch && \(\s*<>\s*<label className="space-y-1">\s*<span className=\{labelCls\}>\{t\("catalog\.campaign\.badge"\)\}/);
  assert.match(editor, /launch \? chosen\.length !== 1 : chosen\.length === 0/);
  // the rule is chosen at creation only
  assert.match(editor, /disabled=\{c != null \|\| isPending\}/);
});
