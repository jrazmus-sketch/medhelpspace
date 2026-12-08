// MedHelp 60D independente — helpers of its own sales page (components/landing/medhelp60-sales-view.tsx).
// Pure and client-safe.

import type { CohortProduct } from "@/types/supabase";

/** "2027-02-24" → "24/02/2027" (a Brasília calendar day, never shifted by a time zone); null when absent or invalid. */
export function formatBrDate(day: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day ?? ""));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
}

/** Only the MedHelp 60D products of a list (the admin preview lists the whole catalog). */
export function medhelp60Only(products: readonly CohortProduct[]): CohortProduct[] {
  return products.filter((p) => p.productKind === "medhelp_60d");
}
