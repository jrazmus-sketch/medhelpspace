// What an order says was bought, frozen at charge time (orders.product_snapshot).
//
// Pure, no server imports. Karina 2026-11-25: later changes to prices, descriptions or the
// commercial configuration of a product must never change an existing order — so the order keeps
// its own copy instead of pointing at rows that will be edited. Amounts actually charged stay in
// the order's own columns (base_amount_cents, discount_cents, interest_cents, amount_cents); this
// records the product, the editions it covers and the public price in force.

import type { CohortProduct } from "@/types/supabase";

export type ProductSnapshot = {
  v: 1;
  product: { id: number | null; slug: string; kind: "revalida" | "revalida_plus" | "medhelp_60d"; name: string };
  /** The editions contracted, in order. One for Revalida, two for Revalida Plus. */
  editions: { cohort_id: number; slug: string; name: string }[];
  /** Regular price of the product when the order was made. */
  regular_price_cents: number;
  /** Public price in force (the campaign price while one was on; else the regular price). */
  price_cents: number;
  /** The campaign in force, or null. */
  campaign: { label: string | null; discount_percent: number | null; ends_at: string | null } | null;
  /** MedHelp 60D independente: the moment of the sale and the access announced to the buyer. */
  medhelp60?: { moment: "pre_venda" | "lancamento" | "regular"; access_scheduled: boolean } | null;
};

export function productSnapshot(product: CohortProduct): ProductSnapshot {
  return {
    v: 1,
    product: {
      id: product.productId ?? null,
      slug: product.slug,
      kind: product.productKind ?? "revalida",
      name: product.name,
    },
    // One edition for Revalida, two for Revalida Plus — the TURMAS, in order.
    editions: [
      product.firstEdition
        ? { cohort_id: product.firstEdition.cohortId, slug: product.firstEdition.slug, name: product.firstEdition.name }
        : { cohort_id: product.id, slug: product.slug, name: product.name },
      ...(product.secondEdition
        ? [{ cohort_id: product.secondEdition.cohortId, slug: product.secondEdition.slug, name: product.secondEdition.name }]
        : []),
    ],
    regular_price_cents: product.regularPriceCents ?? product.compareAtPriceCents ?? product.priceCents,
    price_cents: product.priceCents,
    campaign: product.isOnSale
      ? { label: product.saleBadgeLabel, discount_percent: product.discountPercent, ends_at: product.saleEndsAt }
      : null,
    ...(product.medhelp60
      ? { medhelp60: { moment: product.medhelp60.moment, access_scheduled: product.medhelp60.accessScheduled } }
      : {}),
  };
}
