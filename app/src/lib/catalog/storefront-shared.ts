// A catalog product (revalida_products) as the storefront, the checkout and the charge read it —
// used ONLY while site_settings.catalog_source = 'produtos' (Revalida Plus, etapa 4, part 3).
//
// Pure and client-safe. It hands back the same CohortProduct shape the turma reader produces
// (lib/queries/cohort-products.ts), so everything downstream — price block, coupon preview,
// installments, charge, order snapshot — needs no second code path. The rules are the ones of
// lib/catalog/pricing.ts; the database twins are product_on_sale() and product_offer().

import type { CohortProduct } from "@/types/supabase";
import { productOffer, productOnSale, type CatalogCampaign, type CatalogProduct } from "./pricing";
import {
  headlineInstallmentsOf, installmentDisplay, priceHeadlineOf,
  type InstallmentConfig, type PayTemplates, type QuoteLookup,
} from "./installments-shared";

export type CatalogSource = "turmas" | "produtos";

/** Anything but the exact word "produtos" keeps the store on the turmas — the switch fails to today's behaviour. */
export function catalogSourceOf(value: unknown): CatalogSource {
  return value === "produtos" ? "produtos" : "turmas";
}

export type StorefrontCohort = {
  id: number;
  slug: string;
  name: string;
  active: boolean;
  archived_at: string | null;
  test_date?: string | null;
  date_confirmed?: boolean | null;
  unlock60dDate?: string | null;
};

export type StorefrontProductRow = CatalogProduct & InstallmentConfig & {
  slug: string;
  kind: "revalida" | "revalida_plus";
  name: string;
  display_order: number | null;
  tagline: string | null;
  /** The product's own texts (schema-patch-product-texts.sql); absent / empty = the card's shared text. */
  description?: string | null;
  access_text?: string | null;
  d60_text?: string | null;
  price_note?: string | null;
  cta_text?: string | null;
  first: StorefrontCohort | null;
  second: StorefrontCohort | null;
  second_cohort_id: number | null;
};

// Same output as formatBRL in lib/queries/cohort-products.ts (that file is server-only).
function brl(cents: number): string {
  return `R$ ${(cents / 100).toLocaleString("pt-BR", {
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/** What the instalment headline needs beyond the product: the stored PagBank answers and the site's payment texts. */
export type PayContext = { quote: QuoteLookup; templates: PayTemplates };

const live = (c: StorefrontCohort | null): c is StorefrontCohort => !!c && c.active && c.archived_at == null;

/**
 * The product as a purchasable item at `nowMs`, or null when it cannot be bought: not published,
 * no price, outside its own sale window, or one of its turmas inactive / archived. A Revalida Plus
 * needs both editions, in that order.
 */
export function toSaleProduct(
  row: StorefrontProductRow,
  campaigns: readonly CatalogCampaign[],
  nowMs: number,
  pay?: PayContext | null,
): CohortProduct | null {
  if (!productOnSale(row, nowMs)) return null;
  if (!live(row.first)) return null;
  const plus = row.kind === "revalida_plus";
  if (plus && (!live(row.second) || row.second.id === row.first.id)) return null;
  if (!plus && row.second_cohort_id != null) return null;
  const offer = productOffer(row, campaigns, nowMs);
  if (!offer || offer.priceCents < 0) return null;

  const onSale = offer.campaign != null;
  const struck = onSale ? offer.struckCents : null;
  return {
    // orders.cohort_id and the membership are keyed on the FIRST edition.
    id: row.first.id,
    slug: row.slug,
    name: row.name,
    productId: row.id,
    productKind: row.kind,
    priceCents: offer.priceCents,
    priceLabel: brl(offer.priceCents),
    regularPriceCents: offer.regularCents,
    compareAtPriceCents: struck,
    compareAtPriceLabel: struck == null ? null : brl(struck),
    isOnSale: onSale,
    // Never above the discount really applied (33,3% is shown as "33" here; the exact wording is discountText).
    discountPercent: onSale && offer.discountText != null && offer.percent != null ? Math.floor(offer.percent) : null,
    discountText: onSale ? offer.discountText : null,
    savingsLabel: struck == null ? null : `Economize ${brl(struck - offer.priceCents)}`,
    saleBadgeLabel: offer.campaign?.badgeLabel ?? null,
    campaignNote: offer.campaign?.note ?? null,
    saleEndsAt: offer.campaign?.endsAt ?? null,
    displayOrder: row.display_order ?? 0,
    tagline: row.tagline?.trim() || null,
    description: row.description?.trim() || null,
    accessText: row.access_text?.trim() || null,
    // One line per MedHelp 60D cycle (a Plus has two).
    sixtyDayLines: (row.d60_text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
    priceNote: row.price_note?.trim() || null,
    ctaText: row.cta_text?.trim() || null,
    // The instalment headline, when the product is set to it AND a value is known for this price
    // (PagBank's stored answer, or the value typed for the regular price). Otherwise the price leads.
    installment: installmentDisplay({
      config: row,
      priceCents: offer.priceCents,
      campaignOn: onSale,
      quote: pay?.quote(offer.priceCents, headlineInstallmentsOf(row.headline_installments)) ?? null,
      templates: pay?.templates ?? null,
    }),
    headlineInstallments: priceHeadlineOf(row.price_headline) === "parcelado" ? headlineInstallmentsOf(row.headline_installments) : null,
    firstEdition: { cohortId: row.first.id, slug: row.first.slug, name: row.first.name },
    secondEdition: plus && row.second ? { cohortId: row.second.id, slug: row.second.slug, name: row.second.name } : null,
    testDate: row.first.test_date ?? null,
    unlock60dDate: row.first.unlock60dDate ?? null,
    dateConfirmed: row.first.date_confirmed ?? false,
  };
}

/** Products for sale, in the storefront's order (display order, then id). */
export function saleProducts(
  rows: readonly StorefrontProductRow[],
  campaigns: readonly CatalogCampaign[],
  nowMs: number,
  pay?: PayContext | null,
): CohortProduct[] {
  return [...rows]
    .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0) || a.id - b.id)
    .map((r) => toSaleProduct(r, campaigns, nowMs, pay))
    .filter((p): p is CohortProduct => p != null);
}

/** The store's meta description: "turma" while only single turmas are sold, "preparação" once a Revalida Plus is on the shelf. */
export function lojaDescription(hasPlus: boolean): string {
  return hasPlus
    ? "Escolha sua preparação e comece agora. Acesso imediato, garantia de 7 dias."
    : "Escolha sua turma e comece agora. Acesso imediato, garantia de 7 dias.";
}
