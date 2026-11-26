import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildFunnelConfig,
  cohortChoices,
  whenLabelFor,
  whenLabelOf,
  examPhrase,
  turmasPhrase,
  examDateOf,
  UNDECIDED,
  type FunnelCohortRow,
  type FunnelCouponRow,
} from "@/lib/cohorts/funnel-config-shared";

// Revalida Plus, etapa 1 (Karina 2026-11-25): a turma created in the admin works in every funnel
// without a code change — default turma, picker, "quando" text and offered coupon come from the DB.

const row = (o: Partial<FunnelCohortRow> & { slug: string }): FunnelCohortRow => ({
  name: o.slug,
  test_date: null,
  date_confirmed: false,
  active: true,
  is_for_sale: true,
  display_order: 0,
  sale_ends_at: null,
  funnel_when_label: null,
  ...o,
});
const coupon = (o: Partial<FunnelCouponRow> & { code: string }): FunnelCouponRow => ({
  discount_type: "percent",
  discount_value: 10,
  active: true,
  archived_at: null,
  starts_at: null,
  expires_at: null,
  applies_to_cohort_slugs: null,
  ...o,
});

const TODAY = "2026-11-26";
const NOW = "2026-11-26T15:00:00.000Z";
// Production today.
const PROD_COHORTS = [
  row({ slug: "revalida-2026-2", name: "Revalida 2026.2", test_date: "2026-09-13", date_confirmed: true, is_for_sale: false, display_order: 1, funnel_when_label: "13 de setembro" }),
  row({ slug: "revalida-2027-1", name: "Revalida 2027.1", test_date: "2027-04-25", display_order: 2, funnel_when_label: "início de 2027" }),
  row({ slug: "test-cohort-2028", name: "Test Cohort 2028", test_date: "2028-06-15", active: false, is_for_sale: false }),
  row({ slug: "revalida-20272", name: "Revalida 2027.2", test_date: "2027-09-12", display_order: 3, funnel_when_label: "setembro de 2027" }),
];
const PROD_COUPONS = [
  coupon({ code: "BEMVINDO10", applies_to_cohort_slugs: ["revalida-2027-1", "revalida-20272"] }),
  coupon({ code: "FLASH5", discount_value: 5 }),
  coupon({ code: "REVALIDA5", discount_value: 5, active: false, applies_to_cohort_slugs: ["revalida-2026-2"] }),
];
const PROD_SETTINGS = {
  default_cohort_slug: "revalida-2027-1",
  funnel_welcome_coupon_code: "BEMVINDO10",
  funnel_recovery_coupon_code: "BEMVINDO10",
  funnel_undecided_coupon_code: "FLASH5",
};
const prod = () =>
  buildFunnelConfig({ cohorts: PROD_COHORTS, settings: PROD_SETTINGS, coupons: PROD_COUPONS, nowIso: NOW, today: TODAY });

test("with today's data the funnels behave exactly as the old constants did", () => {
  const c = prod();
  assert.equal(c.defaultCohort, "revalida-2027-1");
  assert.deepEqual(c.pickable.map((p) => p.slug), ["revalida-2027-1", "revalida-20272"]);
  assert.deepEqual(c.welcome, {
    "revalida-2027-1": { code: "BEMVINDO10", percent: 10 },
    "revalida-20272": { code: "BEMVINDO10", percent: 10 },
    [UNDECIDED]: { code: "FLASH5", percent: 5 },
  });
  assert.deepEqual(c.recovery, {
    "revalida-2027-1": { code: "BEMVINDO10", percent: 10 },
    "revalida-20272": { code: "BEMVINDO10", percent: 10 },
  });
  assert.equal(whenLabelOf(c, "revalida-2027-1"), "início de 2027");
  assert.equal(whenLabelOf(c, "revalida-20272"), "setembro de 2027");
  assert.equal(examDateOf(c, "revalida-2027-1"), "2027-04-25");
  assert.deepEqual(cohortChoices(c), [
    { slug: "revalida-2027-1", label: "Revalida 2027.1", when: "Início de 2027", note: "Próxima prova" },
    { slug: "revalida-20272", label: "Revalida 2027.2", when: "Setembro de 2027", note: "Mais tempo" },
  ]);
  // an inactive turma is nowhere
  assert.equal(c.cohorts.some((x) => x.slug === "test-cohort-2028"), false);
});

test("a turma created in the admin appears in the picker at once, and is offered a coupon only when the coupon covers it", () => {
  const cohorts = [...PROD_COHORTS, row({ slug: "revalida-2028-1", name: "Revalida 2028.1", test_date: "2028-04-20", display_order: 4 })];
  let c = buildFunnelConfig({ cohorts, settings: PROD_SETTINGS, coupons: PROD_COUPONS, nowIso: NOW, today: TODAY });
  assert.deepEqual(c.pickable.map((p) => p.slug), ["revalida-2027-1", "revalida-20272", "revalida-2028-1"]);
  // BEMVINDO10 is valid for 2027.1 + 2027.2 only → no code is offered for 2028.1 (never one checkout refuses)
  assert.equal(c.welcome["revalida-2028-1"], undefined);
  // only the first and the last carry a note
  assert.deepEqual(cohortChoices(c).map((x) => x.note), ["Próxima prova", undefined, "Mais tempo"]);
  // unconfirmed date and no text of its own → semester and year, never a month
  assert.equal(whenLabelOf(c, "revalida-2028-1"), "1º semestre de 2028");

  // she adds the turma to the coupon in /admin/coupons → it is offered
  const coupons = [coupon({ code: "BEMVINDO10", applies_to_cohort_slugs: ["revalida-2027-1", "revalida-20272", "revalida-2028-1"] })];
  c = buildFunnelConfig({ cohorts, settings: PROD_SETTINGS, coupons, nowIso: NOW, today: TODAY });
  assert.deepEqual(c.welcome["revalida-2028-1"], { code: "BEMVINDO10", percent: 10 });
});

test("the 'quando' text never shows a month for an unconfirmed date", () => {
  assert.equal(whenLabelFor({ test_date: "2027-09-12", date_confirmed: false, funnel_when_label: null }), "2º semestre de 2027");
  assert.equal(whenLabelFor({ test_date: "2027-04-25", date_confirmed: true, funnel_when_label: null }), "25 de abril de 2027");
  assert.equal(whenLabelFor({ test_date: "2027-04-25", date_confirmed: true, funnel_when_label: "  abril  " }), "abril");
  assert.equal(whenLabelFor({ test_date: null, date_confirmed: false, funnel_when_label: null }), "");
});

test("a coupon that is inactive, archived, expired, not yet started or not a percentage is never offered", () => {
  for (const bad of [
    { active: false },
    { archived_at: "2026-01-01T00:00:00Z" },
    { expires_at: "2026-11-01T00:00:00Z" },
    { starts_at: "2027-01-01T00:00:00Z" },
    { discount_type: "fixed_cents", discount_value: 10000 },
  ]) {
    const c = buildFunnelConfig({
      cohorts: PROD_COHORTS,
      settings: PROD_SETTINGS,
      coupons: [coupon({ code: "BEMVINDO10", ...bad }), coupon({ code: "FLASH5", discount_value: 5, ...bad })],
      nowIso: NOW,
      today: TODAY,
    });
    assert.deepEqual(c.welcome, {}, JSON.stringify(bad));
    assert.deepEqual(c.recovery, {}, JSON.stringify(bad));
  }
  // a turma-scoped coupon is never the undecided track's code
  const c = buildFunnelConfig({
    cohorts: PROD_COHORTS,
    settings: { ...PROD_SETTINGS, funnel_undecided_coupon_code: "BEMVINDO10" },
    coupons: PROD_COUPONS,
    nowIso: NOW,
    today: TODAY,
  });
  assert.equal(c.welcome[UNDECIDED], undefined);
});

test("default turma: the admin's choice while it is active, otherwise the soonest turma on sale", () => {
  const settings = (slug: string | null) => ({ ...PROD_SETTINGS, default_cohort_slug: slug });
  const build = (slug: string | null, cohorts = PROD_COHORTS, today = TODAY) =>
    buildFunnelConfig({ cohorts, settings: settings(slug), coupons: [], nowIso: NOW, today }).defaultCohort;
  assert.equal(build("revalida-20272"), "revalida-20272");
  assert.equal(build(null), "revalida-2027-1");
  assert.equal(build("does-not-exist"), "revalida-2027-1");
  assert.equal(build("test-cohort-2028"), "revalida-2027-1", "an inactive turma is never the default");
  // after the 2027.1 exam, with no choice saved, the next one on sale takes over
  assert.equal(build(null, PROD_COHORTS, "2027-05-01"), "revalida-20272");
  // nothing on sale → still an existing turma
  const none = PROD_COHORTS.map((c) => ({ ...c, is_for_sale: false }));
  assert.equal(build(null, none), "revalida-20272");
  assert.equal(build(null, []), UNDECIDED);
});

test("a turma whose sale closed is not pickable", () => {
  const cohorts = PROD_COHORTS.map((c) => (c.slug === "revalida-2027-1" ? { ...c, sale_ends_at: "2026-11-20T00:00:00Z" } : c));
  const c = buildFunnelConfig({ cohorts, settings: PROD_SETTINGS, coupons: PROD_COUPONS, nowIso: NOW, today: TODAY });
  assert.deepEqual(c.pickable.map((p) => p.slug), ["revalida-20272"]);
});

test("the patch seeds exactly what the code had, and the deletion only happens with no dependency", () => {
  const sql = readFileSync(join(import.meta.dirname, "..", "..", "schema-patch-cohort-admin-autonomy.sql"), "utf8");
  assert.match(sql, /\('default_cohort_slug',\s+'revalida-2027-1'\)/);
  assert.match(sql, /\('funnel_welcome_coupon_code',\s+'BEMVINDO10'\)/);
  assert.match(sql, /\('funnel_undecided_coupon_code',\s+'FLASH5'\)/);
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  // every dependency Karina must be told about is a reason
  for (const reason of ["memberships", "orders", "plus_products", "leads", "coupons", "promotions", "ambassadors", "announcements", "support_tickets", "default_cohort", "for_sale"]) {
    assert.match(sql, new RegExp(`'${reason}'`), reason);
  }
  assert.match(sql, /FOR UPDATE;[\s\S]*cohort_delete_blockers\(p_cohort_id\)[\s\S]*COHORT_HAS_DEPENDENCIES[\s\S]*DELETE FROM public\.cohorts/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.admin_delete_cohort\(smallint\) FROM PUBLIC, anon, authenticated/);
});

test("the questions funnel keeps its approved sentence under each turma", () => {
  assert.equal(examPhrase("Início de 2027"), "Prova no início de 2027");
  assert.equal(examPhrase("Setembro de 2027"), "Prova em setembro de 2027");
  assert.equal(examPhrase("1º semestre de 2028"), "Prova no 1º semestre de 2028");
  assert.equal(examPhrase("25 de abril de 2027"), "Prova em 25 de abril de 2027");
  assert.equal(examPhrase(""), "");
});

test("the sales page names the turmas on sale from the database, in the wording it had", () => {
  assert.equal(turmasPhrase(["Revalida 2027.1", "Revalida 2027.2"]), "Revalida 2027.1 e 2027.2");
  assert.equal(turmasPhrase(["Revalida 2027.1", "Revalida 2027.2"], " / "), "Revalida 2027.1 / 2027.2");
  assert.equal(turmasPhrase(["Revalida 2027.1", "Revalida 2027.2", "Revalida 2028.1"]), "Revalida 2027.1, 2027.2 e 2028.1");
  assert.equal(turmasPhrase(["Revalida 2027.1", "Revalida 2027.2", "Revalida 2028.1"], " / "), "Revalida 2027.1 / 2027.2 / 2028.1");
  assert.equal(turmasPhrase(["Revalida 2027.2"]), "Revalida 2027.2");
  assert.equal(turmasPhrase([]), "");
  const root = join(import.meta.dirname, "..", "src");
  const faq = readFileSync(join(root, "components/landing/faq-section.tsx"), "utf8");
  assert.match(faq, /Disponíveis: \{turmas\}\./);
  assert.doesNotMatch(faq + readFileSync(join(root, "components/landing/sixty-d-section.tsx"), "utf8"), /2027\.[12]/);
});
