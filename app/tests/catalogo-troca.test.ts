import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

// Revalida Plus, etapa 4, part 5: the switch of the store between the turmas and the product
// catalog. The database does it and checks itself (scripts/catalogo-cenarios.js, scenarios 39–49);
// here: who may call it, that outcomes are returned, and that the Turmas screen says where prices
// live after the switch.

const root = process.cwd();
const src = (p: string) => readFileSync(path.join(root, "src", p), "utf8");
const patch = readFileSync(path.join(root, "..", "schema-patch-catalogo-cutover.sql"), "utf8");

test("the switch is one database function that verifies every price and undoes itself on any difference", () => {
  assert.match(patch, /IF v_blockers IS NOT NULL THEN RAISE EXCEPTION 'CUTOVER_BLOCKED %'/);
  assert.match(patch, /WHERE x\.expected IS DISTINCT FROM x\.got;\s+IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'CUTOVER_PRICE_MISMATCH %'/);
  // the check runs AFTER the flip, inside the same call: a raise undoes the flip and the migrated campaigns
  assert.ok(patch.indexOf("UPDATE site_settings SET value = 'produtos'") < patch.indexOf("CUTOVER_PRICE_MISMATCH"));
  assert.match(patch, /FOR UPDATE;/, "one switch at a time");
  assert.equal((patch.match(/INSERT INTO admin_audit_log/g) ?? []).length, 2);
  assert.equal((patch.match(/REVOKE ALL ON FUNCTION public\.catalog_/g) ?? []).length, 4);
});

test("installing the patch switches nothing", () => {
  const outside = patch.split(/CREATE OR REPLACE FUNCTION/)[0];
  assert.doesNotMatch(outside, /UPDATE site_settings|UPDATE public\.site_settings/);
  assert.doesNotMatch(patch, /^SELECT (public\.)?catalog_switch_to_/m);
});

test("only a super_admin can switch, and the outcome is returned, never thrown", () => {
  const a = src("actions/catalog-switch-admin.ts");
  assert.match(a, /if \(profile\?\.role !== "super_admin"\) return \{ ok: false, error: "UNAUTHORIZED" \};/);
  assert.doesNotMatch(a, /throw /);
  assert.ok([...a.matchAll(/^export\s+(.*)$/gm)].every((m) => m[1].startsWith("async function ")));
  assert.match(a, /rpc\(target === "produtos" \? "catalog_switch_to_products" : "catalog_switch_to_turmas"/);
  assert.doesNotMatch(a, /from\("site_settings"\)/, "the action never writes the switch itself");
  for (const p of ["/revalida", "/loja", "/checkout"]) assert.ok(a.includes(`"${p}"`), `${p} is refreshed after a switch`);
});

test("nothing else in the app can change where the store reads from", () => {
  for (const f of ["actions/catalog-admin.ts", "actions/benefits-admin.ts", "actions/launch-conditions-admin.ts", "actions/cohort-admin.ts"]) {
    assert.doesNotMatch(src(f), /catalog_source["'`]\s*\)?[\s\S]{0,80}\.(update|upsert)\(/, f);
    assert.doesNotMatch(src(f), /value:\s*"produtos"/, f);
  }
});

test("after the switch the Turmas screen says prices moved and locks its commercial fields", () => {
  const c = src("app/admin/cohorts/cohorts-client.tsx");
  assert.match(c, /const commerceLocked = catalogSource === "produtos";/);
  assert.equal((c.match(/disabled=\{commerceLocked\}/g) ?? []).length, 8, "price, promotional price, two days, badge, order, sale end, for sale");
  assert.match(c, /disabled=\{isPending \|\| commerceLocked \|\|/);
  assert.match(c, /cohorts\.commerceMoved\.title/);
  assert.match(src("app/admin/cohorts/page.tsx"), /catalogSource=\{catalogSource\}/);
});

test("the switch card and the Turmas notice have every text in both admin languages", () => {
  const keys = (o: unknown, prefix = ""): string[] =>
    o && typeof o === "object" ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => keys(v, `${prefix}${k}.`)) : [prefix.slice(0, -1)];
  const pt = JSON.parse(src("locales/admin/pt-BR.json"));
  const en = JSON.parse(src("locales/admin/en.json"));
  assert.deepEqual(keys(pt.catalog.switch).sort(), keys(en.catalog.switch).sort());
  assert.deepEqual(keys(pt.cohorts.commerceMoved).sort(), keys(en.cohorts.commerceMoved).sort());
  // every blocker the database can report has its sentence
  for (const code of [...patch.matchAll(/'blocker', '([A-Z_]+)'/g)].map((m) => m[1]).filter((c) => c !== "ALREADY_PRODUCTS")) {
    assert.ok(pt.catalog.switch.blockers[code], `missing sentence for blocker ${code}`);
  }
  for (const e of ["UNAUTHORIZED", "BLOCKED", "PRICE_MISMATCH", "ALREADY", "FAILED"]) assert.ok(pt.catalog.switch.errors[e], e);
});
