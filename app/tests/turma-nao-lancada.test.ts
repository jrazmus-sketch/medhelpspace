import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { releaseState, type ReleaseCohort } from "@/lib/cohorts/released-shared";
import { buildFunnelConfig, type FunnelCohortRow } from "@/lib/cohorts/funnel-config-shared";
import { purchaseContent } from "@/lib/meta/capi-payload";

// A turma created for a launch must not be seen by the public before its sales open (Karina
// 2026-11-30, §11): not in the store, not by direct link, not in the free funnels' turma pickers,
// not as a turma a lead may name. The store / checkout / charge side is in
// catalogo-cenario-lancamento.test.ts (§12.18); here: the pickers.

const NOW = "2026-12-03T12:00:00.000Z";
const cohorts: ReleaseCohort[] = [
  { id: 1, slug: "revalida-2026-2", active: true, is_for_sale: false, sale_ends_at: null },   // retired, had students
  { id: 2, slug: "revalida-2027-1", active: true, is_for_sale: true, sale_ends_at: null },
  { id: 4, slug: "revalida-20272", active: true, is_for_sale: true, sale_ends_at: null },
  { id: 6, slug: "revalida-2028-1", active: true, is_for_sale: false, sale_ends_at: null },   // created for the launch
  { id: 9, slug: "antiga-inativa", active: false, is_for_sale: false, sale_ends_at: null },
];
const used = new Set([1, 2, 4]);
const individual = (slug: string) => ({ slug, individual: true, editionSlugs: [slug] });

test("a turma never sold and not on sale is unreleased; a retired turma that had students is not", () => {
  const s = releaseState({ source: "turmas", cohorts, productsOnSale: [], usedCohortIds: used, nowIso: NOW });
  assert.deepEqual([...s.unreleased], ["revalida-2028-1"]);
  assert.deepEqual([...s.purchasable].sort(), ["revalida-2027-1", "revalida-20272"]);
});

test("under the product catalog the PRODUCT decides: the turma's own 'à venda' flag opens nothing early", () => {
  // someone ticked "à venda" on the new turma before the instant — the catalog still says not on sale
  const early = cohorts.map((c) => (c.id === 6 ? { ...c, is_for_sale: true } : c));
  const before = releaseState({ source: "produtos", cohorts: early, productsOnSale: [individual("revalida-2027-1"), individual("revalida-20272")], usedCohortIds: used, nowIso: NOW });
  assert.equal(before.unreleased.has("revalida-2028-1"), true);
  assert.equal(before.purchasable.has("revalida-2028-1"), false);
  // at the instant its product is on sale: released and purchasable with nothing to flip by hand
  const at = releaseState({
    source: "produtos", cohorts,
    productsOnSale: [individual("revalida-2027-1"), individual("revalida-20272"), individual("revalida-2028-1"),
      { slug: "revalida-plus-2027-2-2028-1", individual: false, editionSlugs: ["revalida-20272", "revalida-2028-1"] }],
    usedCohortIds: used, nowIso: NOW,
  });
  assert.equal(at.unreleased.size, 0);
  assert.equal(at.purchasable.has("revalida-2028-1"), true);
  assert.equal(at.purchasable.has("revalida-plus-2027-2-2028-1"), false, "a Plus is not a turma a funnel can link to");
  // a Plus on sale alone already makes its second edition public
  const plusOnly = releaseState({ source: "produtos", cohorts, productsOnSale: [{ slug: "p", individual: false, editionSlugs: ["revalida-20272", "revalida-2028-1"] }], usedCohortIds: used, nowIso: NOW });
  assert.equal(plusOnly.unreleased.has("revalida-2028-1"), false);
  assert.equal(plusOnly.purchasable.has("revalida-2028-1"), false);
});

test("a turma whose sale window closed stops being purchasable but stays public", () => {
  const closed = cohorts.map((c) => (c.id === 2 ? { ...c, sale_ends_at: "2026-12-01T03:00:00.000Z" } : c));
  const s = releaseState({ source: "turmas", cohorts: closed, productsOnSale: [], usedCohortIds: used, nowIso: NOW });
  assert.equal(s.purchasable.has("revalida-2027-1"), false);
  assert.equal(s.unreleased.has("revalida-2027-1"), false);
});

const funnelRow = (slug: string, name: string, test_date: string, sale: boolean): FunnelCohortRow => ({
  slug, name, test_date, date_confirmed: false, active: true, is_for_sale: sale, display_order: 0, sale_ends_at: null, funnel_when_label: null,
});
const funnelCohorts = [
  funnelRow("revalida-2027-1", "Revalida 2027.1", "2027-04-25", true),
  funnelRow("revalida-20272", "Revalida 2027.2", "2027-09-12", true),
  funnelRow("revalida-2028-1", "Revalida 2028.1", "2028-04-23", true), // flag ticked early
];
const build = (release?: Parameters<typeof buildFunnelConfig>[0]["release"]) =>
  buildFunnelConfig({ cohorts: funnelCohorts, settings: { default_cohort_slug: "revalida-2027-1" }, coupons: [], nowIso: NOW, today: "2026-12-03", release });

test("the funnels do not know an unreleased turma: not pickable, not listed, never the default", () => {
  const before = build({ unreleased: new Set(["revalida-2028-1"]), purchasable: new Set(["revalida-2027-1", "revalida-20272"]) });
  assert.deepEqual(before.cohorts.map((c) => c.slug), ["revalida-2027-1", "revalida-20272"]);
  assert.deepEqual(before.pickable.map((c) => c.slug).sort(), ["revalida-2027-1", "revalida-20272"]);
  assert.equal(before.defaultCohort, "revalida-2027-1");
  const after = build({ unreleased: new Set(), purchasable: new Set(["revalida-2027-1", "revalida-20272", "revalida-2028-1"]) });
  assert.deepEqual(after.pickable.map((c) => c.slug).sort(), ["revalida-2027-1", "revalida-20272", "revalida-2028-1"]);
  // without release information (the store reads the turmas) the rule is the one it always was
  assert.deepEqual(build().pickable.map((c) => c.slug).sort(), ["revalida-2027-1", "revalida-20272", "revalida-2028-1"]);
  assert.deepEqual(build({ unreleased: new Set(), purchasable: null }).pickable.length, 3);
});

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");

test("every place a visitor chooses or names a turma asks the release state", () => {
  const picker = src("lib/magnet/simulado.ts");
  assert.match(picker, /hidden = \(await getReleaseState\(\)\)\.unreleased;/);
  assert.match(picker, /return data\.filter\(\(c\) => !hidden\.has\(c\.slug as string\)\)\.map/);
  assert.match(picker, /release state unreadable", e\);\s*return \[\];/, "unreadable = no options");
  const valid = src("lib/magnet/cohort-rollover.ts");
  assert.match(valid, /return await isReleasedCohort\(s\);/);
  assert.match(valid, /release state unreadable", e\);\s*return false;/, "unreadable = the turma cannot be named");
  const funnel = src("lib/cohorts/funnel-config.ts");
  assert.match(funnel, /release: \{ unreleased: release\.unreleased, purchasable: source === "produtos" \? release\.purchasable : null \}/);
  const loader = src("lib/cohorts/released.ts");
  assert.match(loader, /^import "server-only";/);
  assert.match(loader, /if \(error\) throw error;/);
  assert.match(loader, /rollover_to_cohort_id\.eq\./, "a turma students will pass to is not unreleased");
  // nothing public lists turmas or products for a crawler
  const sitemap = src("app/sitemap.ts");
  assert.doesNotMatch(sitemap, /cohorts|revalida_products|checkout/);
  for (const f of ["app/loja/page.tsx", "app/revalida/page.tsx", "components/landing/loja-view.tsx", "components/landing/revalida-view.tsx", "components/landing/pricing-cta.tsx"]) {
    assert.doesNotMatch(src(f), /application\/ld\+json/, `${f}: no Offer markup that could name a product early`);
  }
  // the preview is staff only and never indexed
  for (const f of ["app/previa/loja/page.tsx", "app/previa/revalida/page.tsx"]) {
    assert.match(src(f), /await requirePreviewAccess\(\);/, f);
    assert.match(src(f), /robots: \{ index: false, follow: false \}/, f);
  }
});

test("Meta Purchase names the product bought — a Plus as itself, a turma exactly as before", () => {
  assert.deepEqual(purchaseContent({ slug: "revalida-20272", name: "Revalida 2027.2" }, { slug: "revalida-20272", name: "Revalida 2027.2" }),
    { contentId: "revalida_revalida-20272", contentName: "Revalida 2027.2" });
  assert.deepEqual(purchaseContent({ slug: "revalida-20272", name: "Revalida 2027.2" }, { slug: "revalida-plus-2027-2-2028-1", name: "Revalida Plus 2027.2 + 2028.1" }),
    { contentId: "revalida_revalida-plus-2027-2-2028-1", contentName: "Revalida Plus 2027.2 + 2028.1" });
  assert.deepEqual(purchaseContent({ slug: "revalida-2027-1", name: "Revalida 2027.1" }, null),
    { contentId: "revalida_revalida-2027-1", contentName: "Revalida 2027.1" }, "an order from before the catalog");
  // the same id InitiateCheckout sends from the checkout page
  assert.match(src("app/checkout/checkout-client.tsx"), /contentId: `revalida_\$\{cohortSlug\}`/);
  // the checkout no longer calls a Plus a "Turma", and words a campaign as the campaign does
  const checkout = src("app/checkout/checkout-client.tsx");
  assert.match(checkout, /\{(?:medhelp60 \? "Intensivo" : )?twoEditions \? "Duas edições consecutivas" : "Turma"\}/);
  assert.match(checkout, /saleBadge\.text \?\? `\$\{saleBadge\.percent\}% OFF`/);
});
