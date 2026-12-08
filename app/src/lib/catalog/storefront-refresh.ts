import "server-only";
import { revalidatePath } from "next/cache";
import { claimStorefrontRefresh, getPriceValidUntil } from "./price-sync";

// Every public page that shows a price. ONE list: the pages' own refresh (actions/storefront-sync.ts),
// the public refresh route the database calls right after a launch (api/storefront-sync) and the
// daily cron (api/cron/storefront-refresh) all regenerate exactly these.
// "/medhelp-60d" = the MedHelp 60D sales page (404 unless on sale): its wording turns at the opening and at the
// campaign end like the store's.
export const PRICE_PAGES = ["/", "/revalida", "/loja", "/questoes-revalida", "/medhelp-60d"] as const;

export function revalidatePricePages(): void {
  for (const p of PRICE_PAGES) revalidatePath(p);
}

/**
 * If a price boundary passed since the cached pages were last refreshed, or an operation (a launch)
 * asked for a refresh, regenerate every price page — once: the claim is recorded in the database, so
 * a second caller finds nothing due. Decided entirely on the server: it takes no input, so whoever
 * calls it (a visitor's page, the database scheduler) cannot make it do anything else.
 * `ok: false` = the claim could not be read or recorded (the caller may try again).
 */
export async function refreshStorefrontIfDue(): Promise<{ ok: boolean; refreshed: boolean; validUntil: string | null }> {
  try {
    const refreshed = await claimStorefrontRefresh();
    if (refreshed) revalidatePricePages();
    return { ok: true, refreshed, validUntil: await getPriceValidUntil() };
  } catch (e) {
    console.error("refreshStorefrontIfDue failed", e);
    return { ok: false, refreshed: false, validUntil: null };
  }
}
