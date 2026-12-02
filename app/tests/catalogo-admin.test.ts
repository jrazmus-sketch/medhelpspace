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
  assert.deepEqual(fns.sort(), ["createPlusProduct", "deleteCampaign", "deleteProduct", "publishCampaign", "refreshInstallmentQuotes", "saveCampaign", "savePaymentTexts", "setCampaignStatus", "updateProduct"]);
  for (const fn of fns) {
    const body = actions.slice(actions.indexOf(`export async function ${fn}`));
    assert.match(body.slice(0, body.indexOf("\n}\n")), /await requireBilling\(\)/, fn);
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
  assert.match(actions, /if \(p\.kind !== "revalida_plus"\) return \{ ok: false, error: "INDIVIDUAL" \}/);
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
    "catalog.campaign.errors": ["NOT_FOUND", "NAME", "DATES", "PRICE", "PROBLEMS", "PUBLISHED", "GENERIC"],
    "catalog.campaign.problems": ["WINDOW", "NO_PRODUCTS", "PRICE_NOT_BELOW_REGULAR", "OVERLAP"],
    "catalog.campaign.state": ["draft", "running", "scheduled", "finished", "ended"],
    "catalog.campaign.confirm": ["end", "delete"],
    "catalog.status": ["draft", "published", "closed", "programmed"],
    "catalog.kind": ["revalida", "revalida_plus"],
    "catalog.product.statusHint": ["draft", "published", "closed"],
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
