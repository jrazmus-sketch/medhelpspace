import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { summarizeAccess, type EnrollmentAccess } from "../src/lib/access/levels";

// MedHelp 60D independente — Etapa 1, fundação de acesso (Karina 2026-12-08). The database behaviour is
// proven by scripts/60d-etapa1-cenarios.js on the test databases; these tests hold the code to the same rules.
const APP = process.cwd();
const ROOT = path.join(APP, "..");
const read = (p: string) => readFileSync(p, "utf8").split("\r\n").join("\n");
const patch = read(path.join(ROOT, "schema-patch-60d-etapa1-acesso.sql"));
const rollback = read(path.join(ROOT, "schema-patch-60d-etapa1-acesso-rollback.sql"));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

const row = (o: Partial<EnrollmentAccess>): EnrollmentAccess => ({
  cohortId: 1, level: "completo", isOpen: true, accessEndsOn: null, medhelp60UnlockDate: null,
  medhelp60Open: false, rolledOverFromCohortId: null, ...o,
});

test("summary: an open 'completo' enrollment is the full preparation", () => {
  const a = summarizeAccess([row({})]);
  assert.deepEqual([a.full, a.medhelp60, a.medhelp60Only], [true, false, false]);
});

test("summary: 60D-only student", () => {
  const a = summarizeAccess([row({ level: "medhelp_60d" })]);
  assert.deepEqual([a.full, a.medhelp60, a.medhelp60Only], [false, true, true]);
});

test("summary: the broadest right wins (full + 60D of another edition → not 60D-only)", () => {
  const a = summarizeAccess([row({ level: "medhelp_60d", cohortId: 2 }), row({ cohortId: 1 })]);
  assert.deepEqual([a.full, a.medhelp60Only], [true, false]);
});

test("summary: closed enrollments give nothing; no enrollment gives nothing", () => {
  assert.equal(summarizeAccess([row({ isOpen: false })]).full, false);
  assert.equal(summarizeAccess([row({ level: "medhelp_60d", isOpen: false })]).medhelp60, false);
  assert.deepEqual(summarizeAccess([]), { enrollments: [], full: false, medhelp60: false, medhelp60Only: false });
});

test("patch: the level has NO default (an enrollment without a level gives no access)", () => {
  assert.match(patch, /ADD COLUMN IF NOT EXISTS access_level text,/);
  assert.doesNotMatch(patch, /access_level text[^,;]*DEFAULT/i);
});

test("patch: the full preparation counts ONLY 'completo' enrollments", () => {
  const fn = patch.slice(patch.indexOf("FUNCTION public.user_has_active_membership()"));
  assert.match(fn.slice(0, 600), /ucm\.access_level = 'completo'/);
});

test("patch: a 60D-only enrollment opens ONLY the MedHelp 60D module", () => {
  const fn = patch.slice(patch.indexOf("FUNCTION public.user_has_module_access(mod_id smallint)"));
  assert.match(fn.slice(0, 1400), /ucm\.access_level = 'medhelp_60d'\s+AND mod_id = medhelp60_module_id\(\)/);
});

test("patch: 'completo' module access EXACTLY as before (unlock date only); releases are 60D-only", () => {
  const fn = patch.slice(patch.indexOf("FUNCTION public.user_has_module_access(mod_id smallint)"));
  assert.match(fn.slice(0, 1600), /ucm\.access_level = 'completo'\s+AND membership_is_open\(ucm\.cohort_id, ucm\.rollover_to_cohort_id, ucm\.product_id\)\s+AND a\.unlock_date <= br_today\(\)\)/);
  assert.match(fn.slice(0, 1600), /AND \(a\.unlock_date <= br_today\(\)\s+OR EXISTS \(SELECT 1 FROM module_access_releases/);
  assert.match(patch, /WHERE m\.cohort_id = NEW\.cohort_id AND m\.access_level = 'medhelp_60d'/);
  assert.match(patch, /OR \(m\.access_level = 'medhelp_60d' AND EXISTS \(SELECT 1 FROM module_access_releases/);
});

test("patch: a release never outlives its enrollment (revocation, change of turma or level)", () => {
  assert.match(patch, /AFTER DELETE OR UPDATE OF cohort_id, access_level ON public\.user_cohort_memberships/);
  assert.match(patch, /DELETE FROM public\.module_access_releases r WHERE r\.user_id = OLD\.user_id AND r\.cohort_id = OLD\.cohort_id/);
});

test("patch: the 60D-only end follows the official date + extension", () => {
  assert.match(patch, /br_today\(\) <= GREATEST\(c\.test_date, p_extended_until\)/);
  assert.match(patch, /OLD\.unlock_date <= public\.br_today\(\) AND NEW\.unlock_date > public\.br_today\(\)/);
});

test("patch: the general switch is created OFF; rollback restores the two helpers as they were", () => {
  assert.match(patch, /\('medhelp60_independente_ativo', 'false'\)/);
  assert.match(rollback, /AND membership_is_open\(ucm\.cohort_id, ucm\.rollover_to_cohort_id, ucm\.product_id\)\s+AND a\.unlock_date <= br_today\(\)/);
  assert.doesNotMatch(rollback, /access_level = /);
  // refused once a 60D enrollment exists (Etapa 2 "reversão técnica"): it would become the full preparation
  assert.match(rollback, /ROLLBACK_REFUSED/);
});

test("every enrollment write in the app states its level or carries a product", () => {
  const offenders: string[] = [];
  let seen = 0;
  for (const p of walk(path.join(APP, "src"))) {
    const s = read(p);
    const re = /from\("user_cohort_memberships"\)\s*\.(insert|upsert)\(([^)]*)\)/g;
    for (const m of s.matchAll(re)) {
      seen++;
      const arg = m[2];
      const ok = /access_level: "completo"/.test(arg) || (arg.trim().startsWith("membershipRow,") && /membershipRow\.access_level = "completo"/.test(s) && /membershipRow\.product_id = /.test(s));
      if (!ok) offenders.push(`${path.relative(APP, p)}: ${m[0].slice(0, 90)}`);
    }
  }
  assert.deepEqual(offenders, []);
  assert.ok(seen >= 3, `expected the 3 known enrollment writes, saw ${seen}`);
});

test("get60dAccess reads the member's enrollments through the level-aware reader and honours a release", () => {
  const s = read(path.join(APP, "src", "lib", "medhelp-60d.ts"));
  assert.match(s, /await getViewerAccess\(\)/);
  assert.match(s, /const unlocked = unlockKey <= today \|\| released;/);
  assert.doesNotMatch(s, /from\("user_cohort_memberships"\)/);
});

test("the general switch reader answers OFF when the setting is missing or unreadable", () => {
  const s = read(path.join(APP, "src", "lib", "access", "viewer-access.ts"));
  assert.match(s, /return data\?\.value === "true";/);
  assert.match(s, /catch \{\s+return false;/);
});
