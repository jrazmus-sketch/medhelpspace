"use server";

import { revalidatePath } from "next/cache";
import { claimStorefrontRefresh, getPriceValidUntil } from "@/lib/catalog/price-sync";

// Called by the public pages themselves when the instant their prices were valid until has passed
// (components/landing/price-sync.tsx). If a price boundary really passed since the cached pages
// were last refreshed, every page that shows a price is regenerated; otherwise nothing happens.
// Takes no argument on purpose: nothing a visitor sends decides whether the pages are rebuilt.
// Only async functions are exported.

const PRICE_PAGES = ["/", "/revalida", "/loja", "/questoes-revalida"];

export async function syncStorefrontPrices(): Promise<{ refreshed: boolean; validUntil: string | null }> {
  try {
    const refreshed = await claimStorefrontRefresh();
    if (refreshed) for (const p of PRICE_PAGES) revalidatePath(p);
    return { refreshed, validUntil: await getPriceValidUntil() };
  } catch (e) {
    console.error("syncStorefrontPrices failed", e);
    return { refreshed: false, validUntil: null };
  }
}
