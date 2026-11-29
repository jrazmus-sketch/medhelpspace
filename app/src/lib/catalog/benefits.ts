import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CohortProduct } from "@/types/supabase";
import { storefrontBenefits, type BenefitRow, type StorefrontBenefits } from "./benefits-shared";
import { getCatalogSource } from "./storefront";

/** Every benefit line, both stages. Throws on a read error. */
export async function loadBenefitRows(): Promise<BenefitRow[]> {
  const { data, error } = await createAdminClient()
    .from("sales_benefits")
    .select("id, surface, stage, product_id, kind, text, position, visible")
    .order("position")
    .order("id");
  if (error) throw error;
  return (data ?? []).map((r) => ({
    id: Number(r.id),
    surface: r.surface as BenefitRow["surface"],
    stage: r.stage as BenefitRow["stage"],
    product_id: r.product_id == null ? null : Number(r.product_id),
    kind: (r.kind as BenefitRow["kind"]) ?? null,
    text: String(r.text),
    position: Number(r.position),
    visible: !!r.visible,
  }));
}

/**
 * The benefit lists for the PUBLIC pages: null while the store reads the turmas (the pages then
 * show their own lists, exactly as today) and null on any read error (same fallback — a broken
 * read never empties a card).
 */
export async function getStorefrontBenefits(products: CohortProduct[]): Promise<StorefrontBenefits | null> {
  if ((await getCatalogSource()) !== "produtos") return null;
  try {
    return storefrontBenefits(await loadBenefitRows(), products, false);
  } catch (e) {
    console.error("getStorefrontBenefits failed", e);
    return null;
  }
}
