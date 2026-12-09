import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CohortProduct } from "@/types/supabase";
import type { CatalogCampaign } from "./pricing";
import {
  catalogSourceOf, saleProducts, toSaleProduct,
  type CatalogSource, type PayContext, type StorefrontCohort, type StorefrontProductRow,
} from "./storefront-shared";
import { installmentNeeds, type PayTemplates } from "./installments-shared";
import { overlayProductTexts, type ProductTextDraft } from "./text-drafts-shared";
import { loadPayTemplates, loadQuotes, lookupOf } from "./installments";

// The store read from the PRODUCT catalog (revalida_products + campaigns). Reached only through
// lib/queries/cohort-products.ts, and only while site_settings.catalog_source = 'produtos'.

/**
 * THE SWITCH. 'turmas' (today) = the store reads the turmas exactly as before; 'produtos' = it reads
 * the catalog. An unreadable setting answers 'turmas'.
 */
export const getCatalogSource = cache(async (): Promise<CatalogSource> => {
  try {
    const { data, error } = await createAdminClient()
      .from("site_settings").select("value").eq("key", "catalog_source").maybeSingle();
    if (error) return "turmas";
    return catalogSourceOf(data?.value);
  } catch {
    return "turmas";
  }
});

/**
 * The general commercial switch of the MedHelp 60D independente (site_settings.medhelp60_independente_ativo,
 * Etapa 1). Commercial only: it decides whether a 60D product can be shown and sold, never a student's rights.
 * Anything but the exact word "true", or an unreadable setting, is OFF.
 */
export const getMedhelp60CommercialSwitch = cache(async (): Promise<boolean> => {
  try {
    const { data, error } = await createAdminClient()
      .from("site_settings").select("value").eq("key", "medhelp60_independente_ativo").maybeSingle();
    if (error) return false;
    return data?.value === "true";
  } catch {
    return false;
  }
});

const COHORT = "id, slug, name, active, archived_at, test_date, date_confirmed, cohort_module_access ( unlock_date, content_modules ( slug ) )";
const COLUMNS =
  "id, slug, kind, name, first_cohort_id, second_cohort_id, price_cents, status, sale_starts_at, sale_ends_at, display_order, " +
  "next_price_cents, next_price_at, show_struck_price, show_discount_percent, tagline, description, access_text, d60_text, price_note, cta_text, " +
  "price_headline, headline_installments, installment_override_cents, pay_headline_text, pay_below_text, pay_total_text, " +
  "sales_authorized, presale_price_label, presale_access_text, presale_note, launch_price_label, launch_access_text, launch_note, " +
  // revalida_products points at cohorts twice: every embed NAMES its constraint (else PGRST201).
  `first:cohorts!revalida_products_first_cohort_id_fkey ( ${COHORT} ), ` +
  `second:cohorts!revalida_products_second_cohort_id_fkey ( ${COHORT} )`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function cohortOf(v: any): StorefrontCohort | null {
  const c = Array.isArray(v) ? v[0] : v;
  if (!c) return null;
  let unlock: string | null = null;
  for (const a of c.cohort_module_access ?? []) {
    const cm = Array.isArray(a.content_modules) ? a.content_modules[0] : a.content_modules;
    if (cm?.slug === "medhelp-60d") unlock = a.unlock_date ?? null;
  }
  return {
    id: Number(c.id), slug: String(c.slug), name: String(c.name), active: !!c.active,
    archived_at: (c.archived_at as string | null) ?? null,
    test_date: (c.test_date as string | null) ?? null,
    date_confirmed: !!c.date_confirmed,
    unlock60dDate: unlock,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowOf(p: any, commercialSwitchOn = false): StorefrontProductRow {
  return {
    id: Number(p.id), slug: String(p.slug),
    kind: p.kind === "revalida_plus" ? "revalida_plus" : p.kind === "medhelp_60d" ? "medhelp_60d" : "revalida",
    name: String(p.name),
    sales_authorized: p.sales_authorized === true,
    commercial_switch_on: commercialSwitchOn,
    presale_price_label: p.presale_price_label ?? null, presale_access_text: p.presale_access_text ?? null,
    presale_note: p.presale_note ?? null, launch_price_label: p.launch_price_label ?? null,
    launch_access_text: p.launch_access_text ?? null, launch_note: p.launch_note ?? null,
    status: p.status, price_cents: p.price_cents ?? null,
    next_price_cents: p.next_price_cents ?? null, next_price_at: p.next_price_at ?? null,
    sale_starts_at: p.sale_starts_at ?? null, sale_ends_at: p.sale_ends_at ?? null,
    show_struck_price: p.show_struck_price ?? true, show_discount_percent: p.show_discount_percent ?? true,
    display_order: p.display_order ?? 0, tagline: p.tagline ?? null,
    description: p.description ?? null, access_text: p.access_text ?? null, d60_text: p.d60_text ?? null,
    price_note: p.price_note ?? null, cta_text: p.cta_text ?? null,
    // MedHelp 60D independente: its price block always states the instalment and the total (Karina 2026-12-09 §4), so
    // the product is always read as 'parcelado' — PagBank's answer for the price in force, never a guessed number.
    price_headline: p.kind === "medhelp_60d" ? "parcelado" : (p.price_headline ?? "avista"),
    headline_installments: p.headline_installments ?? 12,
    installment_override_cents: p.installment_override_cents ?? null,
    pay_headline_text: p.pay_headline_text ?? null, pay_below_text: p.pay_below_text ?? null, pay_total_text: p.pay_total_text ?? null,
    second_cohort_id: p.second_cohort_id == null ? null : Number(p.second_cohort_id),
    first: cohortOf(p.first), second: cohortOf(p.second),
  };
}

/**
 * The instalment values and payment texts for the products that lead with the instalment. With no
 * such product (every product is 'avista' — the default) nothing is read and nothing is asked of
 * PagBank. Never throws: without it the cards simply lead with the price.
 */
async function payContextFor(
  rows: readonly StorefrontProductRow[],
  campaigns: readonly CatalogCampaign[],
  nowMs: number,
  templatesOverride?: PayTemplates | null,
): Promise<PayContext | null> {
  const needs = installmentNeeds(rows, campaigns, nowMs);
  if (needs.length === 0) return null;
  try {
    const [quotes, templates] = await Promise.all([loadQuotes(needs), templatesOverride ? Promise.resolve(templatesOverride) : loadPayTemplates()]);
    return { quote: lookupOf(quotes), templates };
  } catch (e) {
    console.error("payContextFor failed", e);
    return null;
  }
}

/** The campaigns that can be in force: published ones, with the promotional price of each product. */
async function publishedCampaigns(): Promise<CatalogCampaign[]> {
  const admin = createAdminClient();
  const { data: campaigns, error } = await admin
    .from("revalida_campaigns")
    .select("id, name, badge_label, discount_label, note, starts_at, ends_at, status")
    .eq("status", "published");
  if (error) throw error;
  const ids = (campaigns ?? []).map((c) => Number(c.id));
  if (ids.length === 0) return [];
  const { data: links, error: linkErr } = await admin
    .from("revalida_campaign_products").select("campaign_id, product_id, promo_price_cents").in("campaign_id", ids);
  if (linkErr) throw linkErr;
  return (campaigns ?? []).map((c) => ({
    id: Number(c.id), name: String(c.name),
    badge_label: (c.badge_label as string | null) ?? null,
    discount_label: String(c.discount_label ?? ""),
    note: (c.note as string | null) ?? null,
    starts_at: String(c.starts_at), ends_at: String(c.ends_at),
    status: "published",
    prices: Object.fromEntries(
      (links ?? []).filter((l) => Number(l.campaign_id) === Number(c.id)).map((l) => [Number(l.product_id), Number(l.promo_price_cents)]),
    ),
  }));
}

/**
 * Every product that can be bought now, in display order. Throws on a read error (as the turma reader does).
 * Never a MedHelp 60D product: this list feeds the store AND the sales page, the home offer, the funnels, the
 * coupons and the ambassadors' panel — the 60D product stays out of all of them (loadMedhelp60ForSale).
 */
export async function loadProductsForSale(): Promise<CohortProduct[]> {
  const { data, error } = await createAdminClient()
    .from("revalida_products").select(COLUMNS).eq("status", "published").neq("kind", "medhelp_60d");
  if (error) throw error;
  const rows = (data ?? []).map((p) => rowOf(p));
  const campaigns = await publishedCampaigns();
  const now = Date.now();
  return saleProducts(rows, campaigns, now, await payContextFor(rows, campaigns, now));
}

/**
 * The MedHelp 60D independente products that can be bought now — for the store only, and only once Karina
 * authorized the product AND the general switch is on (both, plus the product's own sale window). Empty
 * otherwise, and on any read error.
 */
export async function loadMedhelp60ForSale(): Promise<CohortProduct[]> {
  try {
    if (!(await getMedhelp60CommercialSwitch())) return [];
    const { data, error } = await createAdminClient()
      .from("revalida_products").select(COLUMNS).eq("status", "published").eq("kind", "medhelp_60d").eq("sales_authorized", true);
    if (error) return [];
    const rows = (data ?? []).map((p) => rowOf(p, true));
    const campaigns = await publishedCampaigns();
    const now = Date.now();
    return saleProducts(rows, campaigns, now, await payContextFor(rows, campaigns, now));
  } catch (e) {
    console.error("loadMedhelp60ForSale failed", e);
    return [];
  }
}

/** One product by its slug, only if it can be bought now. Null otherwise — and on any read error (never sell on an unknown). */
export async function loadProductBySlug(slug: string): Promise<CohortProduct | null> {
  try {
    const { data, error } = await createAdminClient()
      .from("revalida_products").select(COLUMNS).eq("slug", slug).eq("status", "published").maybeSingle();
    if (error || !data) return null;
    // A 60D product also needs the general switch (read only for it): toSaleProduct refuses it otherwise.
    const switchOn = (data as { kind?: string }).kind === "medhelp_60d" ? await getMedhelp60CommercialSwitch() : false;
    return toSaleProduct(rowOf(data, switchOn), await publishedCampaigns(), Date.now());
  } catch (e) {
    console.error("loadProductBySlug failed", slug, e);
    return null;
  }
}

/**
 * The store as it WILL be, for the admin preview only (never for a public page): the catalog at a
 * chosen instant, optionally counting products and campaigns still in draft as if published. A
 * closed product stays out. Nothing is written.
 *
 * With drafts, the preview also passes the products' TEXT drafts (drafted fields over the public ones)
 * and the payment texts with their drafts — the only reader that ever shows a text draft.
 */
export async function loadCatalogPreview(opts: {
  atMs: number;
  includeDrafts: boolean;
  productTextDrafts?: ReadonlyMap<number, ProductTextDraft> | null;
  payTemplates?: PayTemplates | null;
}): Promise<CohortProduct[]> {
  const admin = createAdminClient();
  const [{ data: products, error }, { data: campaigns, error: cErr }, { data: links, error: lErr }] = await Promise.all([
    admin.from("revalida_products").select(COLUMNS),
    admin.from("revalida_campaigns").select("id, name, badge_label, discount_label, note, starts_at, ends_at, status"),
    admin.from("revalida_campaign_products").select("campaign_id, product_id, promo_price_cents"),
  ]);
  if (error) throw error;
  if (cErr) throw cErr;
  if (lErr) throw lErr;
  const counts = (status: unknown) => status === "published" || (opts.includeDrafts && status === "draft");
  const rows = (products ?? [])
    .filter((p) => counts((p as { status?: unknown }).status))
    // The admin preview shows a prepared MedHelp 60D product as it WILL be sold (authorized, switch on) — it is a
    // staff-only page; nothing public reads this.
    .map((p) => overlayProductTexts({ ...rowOf(p, true), sales_authorized: true, preview_without_official_date: true, status: "published" as const }, opts.productTextDrafts?.get(Number((p as { id?: unknown }).id)) ?? null));
  const list: CatalogCampaign[] = (campaigns ?? []).filter((c) => counts(c.status)).map((c) => ({
    id: Number(c.id), name: String(c.name),
    badge_label: (c.badge_label as string | null) ?? null,
    discount_label: String(c.discount_label ?? ""),
    note: (c.note as string | null) ?? null,
    starts_at: String(c.starts_at), ends_at: String(c.ends_at),
    status: "published",
    prices: Object.fromEntries(
      (links ?? []).filter((l) => Number(l.campaign_id) === Number(c.id)).map((l) => [Number(l.product_id), Number(l.promo_price_cents)]),
    ),
  }));
  return saleProducts(rows, list, opts.atMs, await payContextFor(rows, list, opts.atMs, opts.payTemplates ?? null));
}
