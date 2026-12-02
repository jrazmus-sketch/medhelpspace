import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { USE_MOCK_DATA } from "@/lib/mock-data";
import { getCatalogSource, loadProductsForSale } from "@/lib/catalog/storefront";
import { releaseState, type ReleaseCohort, type ReleaseProduct, type ReleaseState } from "./released-shared";

// Which turmas can be bought now and which the public may not see yet — rule in released-shared.ts.
// Read by the funnels (lib/cohorts/funnel-config.ts), the free simulado's turma picker and the
// validation of a turma a lead names. THROWS on a read error: the callers already treat an
// unreadable turma list as "show nothing / refuse", which is the safe side for a launch.

export const getReleaseState = cache(async (): Promise<ReleaseState> => {
  if (USE_MOCK_DATA) return { purchasable: new Set(), unreleased: new Set() };
  const admin = createAdminClient();
  const [{ data: cohorts, error }, source] = await Promise.all([
    admin.from("cohorts").select("id, slug, active, is_for_sale, sale_ends_at"),
    getCatalogSource(),
  ]);
  if (error) throw error;
  const rows = (cohorts ?? []) as ReleaseCohort[];

  let productsOnSale: ReleaseProduct[] = [];
  if (source === "produtos") {
    productsOnSale = (await loadProductsForSale()).map((p) => ({
      slug: p.slug,
      individual: p.productKind !== "revalida_plus",
      editionSlugs: [p.firstEdition?.slug, p.secondEdition?.slug].filter((s): s is string => !!s),
    }));
  }

  // "Ever used" is asked only for the turmas that are not on sale now — normally none or one or two.
  const nowIso = new Date().toISOString();
  const first = releaseState({ source, cohorts: rows, productsOnSale, usedCohortIds: new Set(), nowIso });
  const used = new Set<number>();
  for (const c of rows.filter((r) => first.unreleased.has(r.slug))) {
    const [members, orders] = await Promise.all([
      admin.from("user_cohort_memberships").select("user_id", { count: "exact", head: true }).or(`cohort_id.eq.${c.id},rollover_to_cohort_id.eq.${c.id}`),
      admin.from("orders").select("id", { count: "exact", head: true }).eq("cohort_id", c.id),
    ]);
    if (members.error) throw members.error;
    if (orders.error) throw orders.error;
    if ((members.count ?? 0) > 0 || (orders.count ?? 0) > 0) used.add(c.id);
  }
  return releaseState({ source, cohorts: rows, productsOnSale, usedCohortIds: used, nowIso });
});

/** May a visitor name this turma (lead forms, pickers)? False while it is unreleased. */
export async function isReleasedCohort(slug: string): Promise<boolean> {
  return !(await getReleaseState()).unreleased.has(slug);
}
