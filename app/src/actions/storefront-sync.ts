"use server";

import { refreshStorefrontIfDue } from "@/lib/catalog/storefront-refresh";

// Called by the public pages themselves when the instant their prices were valid until has passed
// (components/landing/price-sync.tsx). If a price boundary really passed since the cached pages
// were last refreshed, every page that shows a price is regenerated; otherwise nothing happens.
// Takes no argument on purpose: nothing a visitor sends decides whether the pages are rebuilt.
// The same body serves GET /api/storefront-sync (called by the database right after a launch).
// Only async functions are exported.

export async function syncStorefrontPrices(): Promise<{ refreshed: boolean; validUntil: string | null }> {
  const { refreshed, validUntil } = await refreshStorefrontIfDue();
  return { refreshed, validUntil };
}
