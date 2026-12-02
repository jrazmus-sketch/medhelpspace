import { createAdminClient } from "@/lib/supabase/admin";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getFunnelConfig } from "@/lib/cohorts/funnel-config";
import { FUNNEL_SETTING_KEYS, whenLabelFor } from "@/lib/cohorts/funnel-config-shared";
import { CohortsClient } from "./cohorts-client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Turmas" };

export default async function CohortsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).single();

  const [
    { data: cohorts },
    { data: memberships },
    { data: modules },
    { data: access },
    { data: settingRows },
    { data: couponRows },
    funnel,
    { data: waitingRows },
  ] = await Promise.all([
    admin
      .from("cohorts")
      .select("id, slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active, price_cents, sale_price_cents, sale_price_starts_at, sale_price_ends_at, sale_badge_label, is_for_sale, display_order, sale_ends_at, funnel_when_label, archived_at")
      .order("display_order")
      .order("id"),
    admin.from("user_cohort_memberships").select("cohort_id"),
    admin.from("content_modules").select("id, name, unlock_offset_days").order("id"),
    admin.from("cohort_module_access").select("cohort_id, content_module_id, is_manual_override"),
    admin.from("site_settings").select("key, value").in("key", Object.values(FUNNEL_SETTING_KEYS)),
    admin
      .from("coupons")
      .select("code, discount_type, discount_value, applies_to_cohort_slugs")
      .eq("active", true)
      .is("archived_at", null)
      .eq("discount_type", "percent")
      .order("code"),
    getFunnelConfig(),
    admin.rpc("plus_passages_waiting"),
  ]);
  const setting = (key: string) =>
    ((settingRows ?? []).find((r) => r.key === key)?.value as string | null | undefined) ?? "";
  const hasSetting = (key: string) => (settingRows ?? []).some((r) => r.key === key && r.value != null);

  const countByCohort = new Map<number, number>();
  for (const m of memberships ?? []) {
    const id = m.cohort_id as number;
    countByCohort.set(id, (countByCohort.get(id) ?? 0) + 1);
  }

  // Archived turmas are out of the operational register: listed only under "Turmas arquivadas".
  const rows = (cohorts ?? []).filter((c) => c.archived_at == null).map((c) => ({
    id: c.id as number,
    slug: c.slug as string,
    name: c.name as string,
    test_date: c.test_date as string,
    date_confirmed: (c.date_confirmed ?? false) as boolean,
    membership_starts_at: c.membership_starts_at as string,
    membership_ends_at: c.membership_ends_at as string,
    member_count: countByCohort.get(c.id as number) ?? 0,
    active: (c.active ?? true) as boolean,
    price_cents: (c.price_cents ?? null) as number | null,
    sale_price_cents: (c.sale_price_cents ?? null) as number | null,
    sale_price_starts_at: (c.sale_price_starts_at ?? null) as string | null,
    sale_price_ends_at: (c.sale_price_ends_at ?? null) as string | null,
    sale_badge_label: (c.sale_badge_label ?? null) as string | null,
    is_for_sale: (c.is_for_sale ?? false) as boolean,
    display_order: (c.display_order ?? 0) as number,
    sale_ends_at: (c.sale_ends_at ?? null) as string | null,
    funnel_when_label: (c.funnel_when_label ?? null) as string | null,
    funnel_when_derived: whenLabelFor({
      test_date: c.test_date as string,
      date_confirmed: (c.date_confirmed ?? false) as boolean,
      funnel_when_label: null,
    }),
  }));

  // After the switch to the product catalog, prices and sale status are set in Produtos e campanhas.
  const { data: sourceRow } = await admin.from("site_settings").select("value").eq("key", "catalog_source").maybeSingle();
  const catalogSource: "turmas" | "produtos" = sourceRow?.value === "produtos" ? "produtos" : "turmas";

  return (
    <CohortsClient
      catalogSource={catalogSource}
      waitingPassages={(() => {
        const name = (id: number) => ((cohorts ?? []).find((c) => c.id === id)?.name as string | undefined) ?? String(id);
        const groups = new Map<string, { cohortName: string; nextCohortName: string; reason: string; students: number }>();
        for (const w of (waitingRows ?? []) as { from_cohort_id: number; to_cohort_id: number; reason: string }[]) {
          const key = `${w.from_cohort_id}:${w.to_cohort_id}:${w.reason}`;
          const g = groups.get(key) ?? { cohortName: name(w.from_cohort_id), nextCohortName: name(w.to_cohort_id), reason: w.reason, students: 0 };
          g.students += 1;
          groups.set(key, g);
        }
        return [...groups.values()];
      })()}
      canDelete={profile?.role === "super_admin"}
      archived={(cohorts ?? [])
        .filter((c) => c.archived_at != null)
        .map((c) => ({
          id: c.id as number,
          name: c.name as string,
          test_date: String(c.test_date).slice(0, 10),
          archived_at: c.archived_at as string,
        }))}
      funnel={{
        settings: {
          defaultCohort: setting(FUNNEL_SETTING_KEYS.defaultCohort) || funnel.defaultCohort,
          welcomeCoupon: setting(FUNNEL_SETTING_KEYS.welcomeCoupon).toUpperCase(),
          recoveryCoupon: setting(FUNNEL_SETTING_KEYS.recoveryCoupon).toUpperCase(),
          undecidedCoupon: setting(FUNNEL_SETTING_KEYS.undecidedCoupon).toUpperCase(),
          flashcardsCoupon: hasSetting(FUNNEL_SETTING_KEYS.flashcardsCoupon)
            ? setting(FUNNEL_SETTING_KEYS.flashcardsCoupon).toUpperCase()
            : null,
        },
        resolvedDefault: funnel.defaultCohort,
        coupons: (couponRows ?? []).map((c) => {
          const scope = c.applies_to_cohort_slugs as string[] | null;
          const names = scope
            ? scope.map((s) => (cohorts ?? []).find((x) => x.slug === s)?.name ?? s).join(", ")
            : null;
          return {
            code: (c.code as string).toUpperCase(),
            label: `${c.code} — ${c.discount_value}%${names ? ` · ${names}` : ""}`,
            allTurmas: scope == null,
          };
        }),
      }}
      rows={rows}
      modules={(modules ?? []).map((m) => ({
        id: m.id as number,
        name: m.name as string,
        unlock_offset_days: m.unlock_offset_days as number,
      }))}
      access={(access ?? []).map((a) => ({
        cohort_id: a.cohort_id as number,
        content_module_id: a.content_module_id as number,
        is_manual_override: (a.is_manual_override ?? false) as boolean,
      }))}
    />
  );
}
