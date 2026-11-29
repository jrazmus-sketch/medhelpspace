import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { USE_MOCK_DATA } from "@/lib/mock-data";
import { boundaryPassed, nextBoundary } from "./price-boundaries";
import { getCatalogSource } from "./storefront";

// The instants at which a price shown on the store can change by the clock (price-boundaries.ts),
// read from whichever source the store uses. Every public page that shows a price carries the next
// one (`validUntil`); when it passes, the page's own visitors ask for a refresh (actions/storefront-sync).

/** Every boundary instant known today. Throws on a read error. */
export async function loadPriceInstants(): Promise<string[]> {
  if (USE_MOCK_DATA) return [];
  const admin = createAdminClient();
  const out: (string | null)[] = [];

  // The launch condition's banner opens and closes by the clock under both sources.
  const { data: promos, error: promoErr } = await admin.from("cohort_promotions").select("starts_at, ends_at").eq("active", true);
  if (promoErr) throw promoErr;
  for (const p of promos ?? []) out.push(p.starts_at as string, p.ends_at as string);

  if ((await getCatalogSource()) === "produtos") {
    const [{ data: products, error: pErr }, { data: campaigns, error: cErr }] = await Promise.all([
      admin.from("revalida_products").select("sale_starts_at, sale_ends_at, next_price_at").eq("status", "published"),
      admin.from("revalida_campaigns").select("starts_at, ends_at").eq("status", "published"),
    ]);
    if (pErr) throw pErr;
    if (cErr) throw cErr;
    for (const p of products ?? []) out.push(p.sale_starts_at as string | null, p.sale_ends_at as string | null, p.next_price_at as string | null);
    for (const c of campaigns ?? []) out.push(c.starts_at as string, c.ends_at as string);
  } else {
    const { data: turmas, error } = await admin
      .from("cohorts")
      .select("sale_price_starts_at, sale_price_ends_at, sale_ends_at")
      .eq("active", true)
      .eq("is_for_sale", true);
    if (error) throw error;
    for (const t of turmas ?? []) out.push(t.sale_price_starts_at as string | null, t.sale_price_ends_at as string | null, t.sale_ends_at as string | null);
  }
  return out.filter((x): x is string => !!x);
}

/**
 * Until when the prices rendered NOW stay true: the next boundary, or null when none is ahead.
 * On a read error it answers "now": the page then asks for a refresh as soon as it is opened —
 * never a price left unchecked.
 */
export const getPriceValidUntil = cache(async (): Promise<string | null> => {
  try {
    return nextBoundary(await loadPriceInstants(), Date.now());
  } catch (e) {
    console.error("getPriceValidUntil failed", e);
    return new Date().toISOString();
  }
});

const SYNC_KEY = "storefront_synced_at";

/**
 * Has a boundary passed since the cached pages were last refreshed for one? Decided entirely on
 * the server (the caller sends nothing), so asking again and again costs one small read.
 * Returns whether a refresh is due and records it.
 */
export async function claimStorefrontRefresh(nowMs: number = Date.now()): Promise<boolean> {
  if (USE_MOCK_DATA) return false;
  const admin = createAdminClient();
  const { data: row } = await admin.from("site_settings").select("value").eq("key", SYNC_KEY).maybeSingle();
  const since = row?.value ? Date.parse(String(row.value)) : NaN;
  const instants = await loadPriceInstants();
  // First run ever: refresh once, so pages cached before this mechanism existed are brought up to date.
  const due = Number.isNaN(since) ? true : boundaryPassed(instants, since, nowMs);
  if (!due) return false;
  const { error } = await admin.from("site_settings").upsert({ key: SYNC_KEY, value: new Date(nowMs).toISOString() }, { onConflict: "key" });
  if (error) console.error("claimStorefrontRefresh: could not record the refresh", error);
  return true;
}
