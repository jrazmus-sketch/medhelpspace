import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { USE_MOCK_DATA } from "@/lib/mock-data";
import { boundaryPassed, expectedChangeBoundary, expectedChangeLate, nextBoundary, refreshRequested } from "./price-boundaries";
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
      admin.from("revalida_products").select("id, kind, sale_starts_at, sale_ends_at, next_price_at").eq("status", "published"),
      admin.from("revalida_campaigns").select("starts_at, ends_at, derived_opening_at").eq("status", "published"),
    ]);
    if (pErr) throw pErr;
    if (cErr) throw cErr;
    for (const p of products ?? []) out.push(p.sale_starts_at as string | null, p.sale_ends_at as string | null, p.next_price_at as string | null);
    // MedHelp 60D: at the opening the access wording turns from "Acesso programado" to immediate access.
    for (const p of (products ?? []).filter((x) => x.kind === "medhelp_60d")) {
      const { data: opening, error: oErr } = await admin.rpc("medhelp60_opening_at", { p_product_id: p.id as number });
      if (oErr) throw oErr;
      out.push((opening as string | null) ?? null);
    }
    // A MedHelp 60D launch campaign also changes its wording at the opening ("pré-venda" → "lançamento").
    for (const c of campaigns ?? []) out.push(c.starts_at as string, c.ends_at as string, (c.derived_opening_at as string | null) ?? null);
  } else {
    const { data: turmas, error } = await admin
      .from("cohorts")
      .select("sale_price_starts_at, sale_price_ends_at, sale_ends_at")
      .eq("active", true)
      .eq("is_for_sale", true);
    if (error) throw error;
    for (const t of turmas ?? []) out.push(t.sale_price_starts_at as string | null, t.sale_price_ends_at as string | null, t.sale_ends_at as string | null);
  }
  // A change announced for an instant (a launch applied by one operation, not by the clock).
  const { data: expected, error: eErr } = await admin.from("site_settings").select("value").eq("key", "storefront_change_expected_at").maybeSingle();
  if (eErr) throw eErr;
  const announced = (expected?.value as string | null) ?? null;
  // The instant itself (so the first refresh after it is claimed like any boundary) and, while the
  // change is late, a boundary a short while ahead.
  if (announced && expectedChangeBoundary(announced, Date.now()) != null) out.push(announced, expectedChangeBoundary(announced, Date.now()));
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
// An operation that changes what the store shows all at once (a launch) announces its instant here
// before, and rewrites the request token when it is in — see price-boundaries.ts.
const EXPECTED_KEY = "storefront_change_expected_at";
const REQUEST_KEY = "storefront_refresh_request";
const REQUEST_DONE_KEY = "storefront_refresh_done";

async function loadSyncSettings(): Promise<Record<string, string | null>> {
  const { data, error } = await createAdminClient()
    .from("site_settings").select("key, value").in("key", [SYNC_KEY, EXPECTED_KEY, REQUEST_KEY, REQUEST_DONE_KEY]);
  if (error) throw error;
  return Object.fromEntries((data ?? []).map((r) => [String(r.key), (r.value as string | null) ?? null]));
}

/**
 * Has a boundary passed since the cached pages were last refreshed for one — or did an operation
 * ask for a refresh, or is an announced change late? Decided entirely on the server (the caller
 * sends nothing), so asking again and again costs two small reads.
 * Returns whether a refresh is due and records it.
 */
export async function claimStorefrontRefresh(nowMs: number = Date.now()): Promise<boolean> {
  if (USE_MOCK_DATA) return false;
  const admin = createAdminClient();
  const settings = await loadSyncSettings();
  const since = settings[SYNC_KEY] ? Date.parse(String(settings[SYNC_KEY])) : NaN;
  const instants = await loadPriceInstants();
  const requested = refreshRequested(settings[REQUEST_KEY], settings[REQUEST_DONE_KEY]);
  // First run ever: refresh once, so pages cached before this mechanism existed are brought up to date.
  const due =
    Number.isNaN(since) ? true
    : requested || boundaryPassed(instants, since, nowMs) || expectedChangeLate(settings[EXPECTED_KEY], since, nowMs);
  if (!due) return false;
  const rows = [{ key: SYNC_KEY, value: new Date(nowMs).toISOString() }];
  if (requested) rows.push({ key: REQUEST_DONE_KEY, value: String(settings[REQUEST_KEY]).trim() });
  const { error } = await admin.from("site_settings").upsert(rows, { onConflict: "key" });
  if (error) console.error("claimStorefrontRefresh: could not record the refresh", error);
  return true;
}
