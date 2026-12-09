import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

// Karina 2026-12-09 (msg 1a25bc53b8659812), section 4: once the MedHelp 60D independente is on sale, an exam postponed
// WITHOUT a new official date stops new sales automatically; enrolled students and orders made before keep every right;
// the team is told in the admin panel; sales resume only with a new official date AND her authorization (a super_admin).
// The database behaviour is proven by scripts/60d-etapa8-cenarios.js (§4); these checks pin the application side.

const app = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");
const root = (p: string) => readFileSync(path.join(process.cwd(), "..", p), "utf8");

test("the database: the order guard's sellable rule requires the official date; unticking it withdraws the authorization", () => {
  const sql = root("schema-patch-60d-etapa8-decisoes.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.medhelp60_product_sellable[\s\S]*?c\.date_confirmed IS TRUE[\s\S]*?\$\$;/);
  assert.match(sql, /SET sales_authorized = false, sales_suspended_reason = 'exam_date_unconfirmed', sales_suspended_at = now\(\)/);
  assert.match(sql, /'medhelp60_sales_auto_suspend'/);
  // Resuming clears the reason only through a new authorization (the guard), never by the date alone.
  assert.match(sql, /IF NEW\.sales_authorized AND OLD\.sales_authorized_at IS NULL THEN NEW\.sales_authorized_at := now\(\); END IF;\s*NEW\.sales_suspended_reason := NULL;/);
  // Nothing in it touches an enrollment, an order or a campaign for §4.
  const s4 = sql.slice(sql.indexOf("-- ── 4. Section 4"), sql.indexOf("-- ── checks"));
  assert.doesNotMatch(s4, /UPDATE public\.(orders|user_cohort_memberships|revalida_campaigns)\b/);
  assert.doesNotMatch(s4, /DELETE FROM/);
});

test("the rollback restores the Etapa 3 bodies and drops the two columns", () => {
  const rb = root("schema-patch-60d-etapa8-decisoes-rollback.sql");
  assert.match(rb, /-- medhelp60_product_sellable: as in schema-patch-60d-etapa3-catalogo\.sql/);
  assert.match(rb, /-- revalida_products_medhelp60_guard: as in schema-patch-60d-etapa3-catalogo\.sql/);
  assert.match(rb, /DROP COLUMN IF EXISTS sales_suspended_reason, DROP COLUMN IF EXISTS sales_suspended_at/);
});

test("authorizing the sale needs the official date; suspending is always allowed", () => {
  const a = app("actions/catalog-admin.ts");
  assert.match(a, /if \(authorized\) \{[\s\S]*?date_confirmed[\s\S]*?return \{ ok: false, error: "NO_OFFICIAL_DATE" \};/);
});

test("unticking a turma's date refreshes the 60D sales page at once (not at the next hourly rebuild)", () => {
  const a = app("actions/admin.ts");
  assert.match(a, /function revalidateStorefront\(\) \{[\s\S]*?revalidatePath\("\/medhelp-60d"\);[\s\S]*?\}/);
});

test("the team is told: bell entry (super_admin, billing_admin) and the product card in Produtos", () => {
  const route = app("app/api/admin/alerts-summary/route.ts");
  assert.match(route, /canBilling \? getMedhelp60SalesSuspendedCount\(\) : Promise\.resolve\(0\)/);
  const bell = app("components/layout/admin-bell.tsx");
  assert.match(bell, /t\("adminBell\.medhelp60SalesSuspended"\)/);
  const card = app("app/admin/produtos/produtos-client.tsx");
  assert.match(card, /if \(!p\.firstCohortDateConfirmed\) missing60\.push\("officialDate"\);/);
  assert.match(card, /t\("catalog\.m60\.auth\.autoSuspended"/);
  assert.match(card, /t\("catalog\.m60\.auth\.resumeRule"\)/);
});

test("every new admin string is in both languages", () => {
  for (const lang of ["pt-BR", "en"]) {
    const d = JSON.parse(app(`locales/admin/${lang}.json`));
    const m = d.catalog.m60;
    for (const v of [m.missingItem.officialDate, m.auth.autoSuspended, m.auth.resumeRule, m.auth.errors.NO_OFFICIAL_DATE, d.adminBell.medhelp60SalesSuspended]) {
      assert.equal(typeof v, "string", lang);
      assert.ok(v.length > 10, lang);
    }
  }
});
