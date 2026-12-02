import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { USE_MOCK_DATA, MOCK_COHORT_PRODUCTS } from "@/lib/mock-data";
import { todayKeyBR } from "@/lib/br-date";
import {
  buildFunnelConfig,
  FUNNEL_SETTING_KEYS,
  type FunnelCohortRow,
  type FunnelConfig,
  type FunnelCouponRow,
} from "@/lib/cohorts/funnel-config-shared";
import { getCatalogSource } from "@/lib/catalog/storefront";
import { getReleaseState } from "@/lib/cohorts/released";

// One read of turmas + settings + coupons → everything the funnels need (default turma, the turmas
// a visitor may pick, the "quando" text, the coupon each funnel offers). Rules and types:
// lib/cohorts/funnel-config-shared.ts. Cached per request; crons call it once per run.
//
// On a read error it THROWS: a funnel that silently fell back to a guessed turma or a guessed
// coupon is exactly the bug this module removes.
export const getFunnelConfig = cache(async (): Promise<FunnelConfig> => {
  const nowIso = new Date().toISOString();
  const today = todayKeyBR();

  if (USE_MOCK_DATA) {
    return buildFunnelConfig({
      cohorts: MOCK_COHORT_PRODUCTS.map((c) => ({
        slug: c.slug,
        name: c.name,
        test_date: c.testDate,
        date_confirmed: c.dateConfirmed,
        active: true,
        is_for_sale: true,
        display_order: c.displayOrder,
        sale_ends_at: null,
        funnel_when_label: null,
      })),
      settings: {},
      coupons: [],
      nowIso,
      today,
    });
  }

  const admin = createAdminClient();
  const [cohorts, settings, coupons] = await Promise.all([
    admin
      .from("cohorts")
      .select("slug, name, test_date, date_confirmed, active, is_for_sale, display_order, sale_ends_at, funnel_when_label"),
    admin.from("site_settings").select("key, value").in("key", Object.values(FUNNEL_SETTING_KEYS)),
    admin
      .from("coupons")
      .select("code, discount_type, discount_value, active, archived_at, starts_at, expires_at, applies_to_cohort_slugs"),
  ]);
  if (cohorts.error) throw cohorts.error;
  if (settings.error) throw settings.error;
  if (coupons.error) throw coupons.error;
  // A turma created for a launch is not shown before its sales open; and where the store reads the
  // product catalog, "can be picked" follows the product on sale, not the turma's own flag.
  const [release, source] = await Promise.all([getReleaseState(), getCatalogSource()]);

  return buildFunnelConfig({
    cohorts: (cohorts.data ?? []) as FunnelCohortRow[],
    settings: Object.fromEntries((settings.data ?? []).map((r) => [r.key as string, r.value as string | null])),
    coupons: (coupons.data ?? []) as FunnelCouponRow[],
    nowIso,
    today,
    release: { unreleased: release.unreleased, purchasable: source === "produtos" ? release.purchasable : null },
  });
});

/** The turma used when a lead or a link names none. */
export async function getDefaultCohortSlug(): Promise<string> {
  return (await getFunnelConfig()).defaultCohort;
}
