import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Karina 2026-11-26: historical links of an edition that ended must not block "Excluir"; the turma
// leaves the register and its history stays untouched. Database proof: scripts/turma-exclusao-cenarios.js.

const ROOT = join(process.cwd(), "..");
const patch = readFileSync(join(ROOT, "schema-patch-cohort-archive.sql"), "utf8");

function reasons(kind: string): string[] {
  const re = new RegExp(String.raw`SELECT '(\w+)'(?:::text)?(?: AS reason)?, (?:count\(\*\)(?: AS n)?|1::bigint), '` + kind + "'", "g");
  return [...patch.matchAll(re)].map((m) => m[1]);
}

test("every reason the database can give has a sentence in both languages", () => {
  const all = [...reasons("blocking"), ...reasons("historical")];
  for (const r of ["memberships_open", "passages_incoming", "orders_pending", "nfse_pending", "commissions_open", "plus_products", "for_sale", "default_cohort", "not_ended"]) {
    assert.ok(reasons("blocking").includes(r), `blocking: ${r}`);
  }
  for (const r of ["orders", "leads", "coupons", "announcements", "support_tickets", "memberships_ended"]) {
    assert.ok(reasons("historical").includes(r), `historical: ${r}`);
  }
  for (const loc of ["pt-BR", "en"]) {
    const d = JSON.parse(readFileSync(join(process.cwd(), `src/locales/admin/${loc}.json`), "utf8")).cohorts;
    for (const r of all) {
      assert.ok(d.delete.reasons[`${r}_one`] && d.delete.reasons[`${r}_other`], `${loc}: reasons.${r}`);
    }
    for (const k of ["archiveIntro", "archiveKeeps", "confirmArchive"]) assert.ok(d.delete[k], `${loc}: delete.${k}`);
    for (const k of ["title_one", "title_other", "hint", "line", "restore"]) assert.ok(d.archived[k], `${loc}: archived.${k}`);
  }
});

test("archiving changes the turma row only — never a historical record", () => {
  const body = patch.slice(patch.indexOf("CREATE OR REPLACE FUNCTION public.admin_delete_cohort"), patch.indexOf("CREATE OR REPLACE FUNCTION public.admin_restore_cohort"));
  const archive = body.slice(body.indexOf("IF v_historical IS NOT NULL"), body.indexOf("DELETE FROM public.cohort_module_access"));
  assert.match(archive, /UPDATE public\.cohorts\s+SET archived_at = now\(\), active = false, is_for_sale = false/);
  assert.ok(!/\b(orders|leads|coupons|announcements|support_tickets|user_cohort_memberships)\b/.test(archive.replace(/--.*$/gm, "")), "the archive branch touches a historical table");
  assert.ok(body.indexOf("v_blocking IS NOT NULL") < body.indexOf("v_historical IS NOT NULL"), "blocking links are refused before anything else");
  assert.match(patch, /CHECK \(archived_at IS NULL OR \(NOT active AND NOT is_for_sale\)\)/);
});

test("the Turmas screen keeps archived turmas out of the regular list", () => {
  const page = readFileSync(join(process.cwd(), "src/app/admin/cohorts/page.tsx"), "utf8");
  assert.match(page, /const rows = \(cohorts \?\? \[\]\)\.filter\(\(c\) => c\.archived_at == null\)/);
  assert.match(page, /archived=\{\(cohorts \?\? \[\]\)\s*\.filter\(\(c\) => c\.archived_at != null\)/);
});
