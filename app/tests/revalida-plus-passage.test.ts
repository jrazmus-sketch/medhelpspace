import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { plusEditions } from "@/lib/pagbank/finalize";

// Revalida Plus, etapa 2 (Karina 2026-11-25/26): one membership for two editions, the passage
// at the end of the first turma's access once the exam was held, refunds that find the
// membership in whichever turma it is. The database side is exercised end to end by
// scripts/revalida-plus-cenarios.js (22 scenarios in a rolled-back transaction).

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

test("a Plus order grants the first edition with the passage to the second pending", () => {
  assert.deepEqual(plusEditions({ kind: "revalida_plus", first_cohort_id: 4, second_cohort_id: 7 }, 4), { secondCohortId: 7 });
  assert.deepEqual(plusEditions([{ kind: "revalida_plus", first_cohort_id: 4, second_cohort_id: 7 }], 4), { secondCohortId: 7 });
  // a single-edition order, or an order from before the catalog, grants as always
  assert.equal(plusEditions({ kind: "revalida", first_cohort_id: 4, second_cohort_id: null }, 4), null);
  assert.equal(plusEditions(null, 4), null);
  assert.equal(plusEditions(undefined, 4), null);
});

test("a Plus product that does not start on the order's turma is never granted", () => {
  assert.equal(plusEditions({ kind: "revalida_plus", first_cohort_id: 5, second_cohort_id: 7 }, 4), "mismatch");
  assert.equal(plusEditions({ kind: "revalida_plus", first_cohort_id: 4, second_cohort_id: null }, 4), "mismatch");
  assert.equal(plusEditions({ kind: "revalida_plus", first_cohort_id: 4, second_cohort_id: 4 }, 4), "mismatch");
  const finalize = read("src/lib/pagbank/finalize.ts");
  assert.match(finalize, /plus === "mismatch"[\s\S]{0,900}return \{ wonRace: false \}/);
  assert.match(finalize, /if \(plus\) membershipRow\.rollover_to_cohort_id = plus\.secondCohortId/);
});

test("both refund paths revoke through the ONE database rule — neither deletes memberships itself", () => {
  for (const file of ["src/app/api/pagbank/webhook/route.ts", "src/app/api/admin/billing/refund/route.ts"]) {
    const src = read(file);
    assert.match(src, /rpc\("revoke_membership_for_order"/, file);
    assert.doesNotMatch(src, /from\("user_cohort_memberships"\)\s*\.delete\(\)/, file);
  }
});

test("the passage rule in the patch: end of access + confirmed date + exam held, Plus only", () => {
  const sql = readFileSync(join(root, "..", "schema-patch-revalida-plus-passage.sql"), "utf8");
  assert.match(sql, /WHEN p\.kind = 'revalida_plus'\s+THEN c\.membership_ends_at <= now\(\) AND c\.date_confirmed AND c\.test_date < br_today\(\)/);
  // the launch condition keeps its own rule
  assert.match(sql, /ELSE c\.membership_ends_at <= now\(\) \+ p_lookahead/);
  // the waiting Plus student keeps access until the SECOND turma's access ends
  assert.match(sql, /p\.kind = 'revalida_plus'\)\s+AND EXISTS \(SELECT 1 FROM public\.cohorts t\s+WHERE t\.id = p_rollover_to_cohort_id AND now\(\) <= t\.membership_ends_at\)/);
  for (const fn of ["membership_is_open(smallint, smallint, smallint)", "plus_passages_waiting()", "revoke_membership_for_order(uuid)", "admin_upgrade_membership_to_plus(uuid, smallint)"]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated`), fn);
  }
});

test("a turma the student will pass to cannot be bought again", () => {
  assert.match(read("src/app/api/pagbank/charge/route.ts"), /cohort_id\.eq\.\$\{product\.id\},rollover_to_cohort_id\.eq\.\$\{product\.id\}/);
  assert.match(read("src/app/checkout/page.tsx"), /rollover_to_cohort_id as number \| null\) === config\.id/);
});
