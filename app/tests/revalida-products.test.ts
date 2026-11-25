// Revalida Plus, etapa 1 — the product catalog (schema-patch-revalida-products.sql).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { productSnapshot } from "@/lib/product-snapshot";
import type { CohortProduct } from "@/types/supabase";

const base: CohortProduct = {
  id: 2, slug: "revalida-2027-1", name: "Revalida 2027.1", productId: 2, productKind: "revalida",
  priceCents: 149850, priceLabel: "R$ 1.498,50", compareAtPriceCents: 299700, compareAtPriceLabel: "R$ 2.997",
  isOnSale: true, discountPercent: 50, savingsLabel: "Economize R$ 1.498,50", saleBadgeLabel: "BLACK FRIDAY",
  saleEndsAt: "2026-12-01T03:00:00+00:00", displayOrder: 2, testDate: "2027-04-25", unlock60dDate: "2027-02-24",
  dateConfirmed: false,
};

test("the order snapshot keeps product, edition, regular price and the campaign in force", () => {
  const s = productSnapshot(base);
  assert.deepEqual(s.product, { id: 2, slug: "revalida-2027-1", kind: "revalida", name: "Revalida 2027.1" });
  assert.deepEqual(s.editions, [{ cohort_id: 2, slug: "revalida-2027-1", name: "Revalida 2027.1" }]);
  assert.equal(s.regular_price_cents, 299700);
  assert.equal(s.price_cents, 149850);
  assert.deepEqual(s.campaign, { label: "BLACK FRIDAY", discount_percent: 50, ends_at: "2026-12-01T03:00:00+00:00" });
});

test("outside a campaign the regular price is the price and there is no campaign", () => {
  const s = productSnapshot({ ...base, priceCents: 299700, compareAtPriceCents: null, isOnSale: false, discountPercent: null, saleBadgeLabel: null, saleEndsAt: null });
  assert.equal(s.regular_price_cents, 299700);
  assert.equal(s.price_cents, 299700);
  assert.equal(s.campaign, null);
});

const root = new URL("../../", import.meta.url);
const patch = readFileSync(new URL("schema-patch-revalida-products.sql", root), "utf8");

test("the membership never gets a foreign key to orders or a second one to cohorts (PGRST201)", () => {
  const fks = [...patch.matchAll(/ALTER TABLE public\.user_cohort_memberships[\s\S]*?;/g)].map((m) => m[0]).join("\n");
  assert.ok(!/REFERENCES public\.(orders|cohorts)/.test(fks));
});

test("the charge records the product and the grant carries it with the paying order", () => {
  const charge = readFileSync(new URL("src/app/api/pagbank/charge/route.ts", new URL("../", import.meta.url)), "utf8");
  assert.ok(charge.includes("product_id: product.productId ?? null"));
  assert.ok(charge.includes("product_snapshot: productSnapshot(product)"));
  const fin = readFileSync(new URL("src/lib/pagbank/finalize.ts", new URL("../", import.meta.url)), "utf8");
  assert.ok(fin.includes("source_order_id: orderId"));
});
