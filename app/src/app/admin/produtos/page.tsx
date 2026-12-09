import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CatalogCampaign } from "@/lib/catalog/pricing";
import { ProdutosClient, type CampaignRow, type ProductRow } from "./produtos-client";
import { loadPayTemplates } from "@/lib/catalog/installments";
import { PAY_TEXT_KEYS, headlineInstallmentsOf, priceHeadlineOf, type PayTemplates } from "@/lib/catalog/installments-shared";
import { loadProductTextDrafts, loadSiteTextDrafts, type SiteTextDraftRow } from "@/lib/catalog/text-drafts";
import { siteTextConflicts } from "@/lib/catalog/text-drafts-shared";

// Comercial → Produtos e campanhas (Revalida Plus, etapa 4). Money-facing: billing tier only,
// like /admin/coupons. Rules: lib/catalog/pricing.ts; writes: actions/catalog-admin.ts.
// MedHelp 60D independente (Karina 2026-12-08): the 60D products, their sales authorization, the general
// commercial switch (super_admin only) and the launch campaign rule are managed here too.

export const dynamic = "force-dynamic";
export const metadata = { title: "Produtos e campanhas" };

export default async function ProdutosPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !["super_admin", "billing_admin"].includes(profile.role as string)) redirect("/admin");

  const [{ data: products }, { data: cohorts }, { data: campaigns }, { data: links }, { data: source }, { data: m60Switch }] = await Promise.all([
    admin
      .from("revalida_products")
      .select("id, slug, kind, name, first_cohort_id, second_cohort_id, price_cents, status, sale_starts_at, sale_ends_at, display_order, next_price_cents, next_price_at, show_struck_price, show_discount_percent, tagline, description, access_text, d60_text, price_note, cta_text, price_headline, headline_installments, installment_override_cents, pay_headline_text, pay_below_text, pay_total_text, sales_authorized, sales_authorized_at, presale_price_label, presale_access_text, presale_note, launch_price_label, launch_access_text, launch_note")
      .order("display_order")
      .order("id"),
    admin.from("cohorts").select("id, name, test_date, date_confirmed, active, archived_at").order("test_date"),
    admin.from("revalida_campaigns").select("id, name, badge_label, discount_label, note, starts_at, ends_at, status, end_rule, min_duration_days, derived_opening_at").order("starts_at", { ascending: false }),
    admin.from("revalida_campaign_products").select("campaign_id, product_id, promo_price_cents"),
    admin.from("site_settings").select("value").eq("key", "catalog_source").maybeSingle(),
    // The general commercial switch of the independent MedHelp 60D (commercial only: it never touches access).
    admin.from("site_settings").select("value").eq("key", "medhelp60_independente_ativo").maybeSingle(),
  ]);

  // What the switch to the product catalog would do and what stops it (null before the patch exists).
  const { data: reportRows, error: reportErr } = await admin.rpc("catalog_cutover_report");
  const cutoverReport = reportErr
    ? null
    : ((reportRows ?? []) as { kind: string; code: string; detail: string }[]).map((r) => ({ kind: r.kind, code: r.code, detail: r.detail }));

  // The texts drafts (Karina 2026-12-05). A read error shows none — the page still works.
  const [textDrafts, siteDraftRows] = await Promise.all([
    loadProductTextDrafts().catch((e) => { console.error("produtos: product text drafts", e); return new Map(); }),
    loadSiteTextDrafts().catch((e) => { console.error("produtos: site text drafts", e); return [] as SiteTextDraftRow[]; }),
  ]);
  const conflicted = new Set(siteTextConflicts(siteDraftRows, Object.fromEntries(siteDraftRows.map((d) => [d.key, d.current]))).map((c) => c.field));
  const payDraft: Partial<PayTemplates> = {};
  for (const k of ["headline", "below", "total"] as const) {
    const d = siteDraftRows.find((r) => r.key === PAY_TEXT_KEYS[k]);
    if (d) payDraft[k] = d.value;
  }

  // The opening of each MedHelp 60D product's edition (unlock date, 00:00 Brasília), or null = not set.
  // A read error shows "not set" — the page still works.
  const openings = new Map<number, string | null>();
  await Promise.all(
    (products ?? [])
      .filter((p) => p.kind === "medhelp_60d")
      .map(async (p) => {
        const { data, error } = await admin.rpc("medhelp60_opening_at", { p_product_id: p.id as number });
        if (error) console.error("produtos: medhelp60_opening_at", error);
        openings.set(p.id as number, error || !data ? null : String(data));
      }),
  );

  // MedHelp 60D products whose sale was suspended automatically (exam date no longer official), with the instant. A read
  // error (e.g. the Etapa 8 patch not applied yet) shows none — the page still works.
  const autoSuspended = new Map<number, string | null>();
  {
    const { data, error } = await admin.rpc("medhelp60_sales_suspended_no_official_date");
    if (error) console.error("produtos: medhelp60_sales_suspended_no_official_date", error);
    for (const r of (Array.isArray(data) ? data : []) as { product_id: number; suspended_at: string | null }[]) {
      autoSuspended.set(Number(r.product_id), r.suspended_at ?? null);
    }
  }

  const cohortById = new Map((cohorts ?? []).map((c) => [c.id as number, c]));
  // Products of an archived turma are out of the operational register, like the turma itself.
  const rows: ProductRow[] = (products ?? [])
    .filter((p) => cohortById.get(p.first_cohort_id as number)?.archived_at == null)
    .map((p) => ({
      id: p.id as number,
      slug: p.slug as string,
      kind: p.kind as ProductRow["kind"],
      name: p.name as string,
      firstCohortName: (cohortById.get(p.first_cohort_id as number)?.name as string | undefined) ?? "",
      secondCohortName:
        p.second_cohort_id == null ? null : ((cohortById.get(p.second_cohort_id as number)?.name as string | undefined) ?? ""),
      price_cents: (p.price_cents ?? null) as number | null,
      status: p.status as ProductRow["status"],
      sale_starts_at: (p.sale_starts_at ?? null) as string | null,
      sale_ends_at: (p.sale_ends_at ?? null) as string | null,
      display_order: (p.display_order ?? 0) as number,
      next_price_cents: (p.next_price_cents ?? null) as number | null,
      next_price_at: (p.next_price_at ?? null) as string | null,
      show_struck_price: (p.show_struck_price ?? true) as boolean,
      show_discount_percent: (p.show_discount_percent ?? true) as boolean,
      tagline: (p.tagline ?? null) as string | null,
      description: (p.description ?? null) as string | null,
      access_text: (p.access_text ?? null) as string | null,
      d60_text: (p.d60_text ?? null) as string | null,
      price_note: (p.price_note ?? null) as string | null,
      cta_text: (p.cta_text ?? null) as string | null,
      price_headline: priceHeadlineOf(p.price_headline),
      headline_installments: headlineInstallmentsOf(p.headline_installments),
      installment_override_cents: (p.installment_override_cents ?? null) as number | null,
      pay_headline_text: (p.pay_headline_text ?? null) as string | null,
      pay_below_text: (p.pay_below_text ?? null) as string | null,
      pay_total_text: (p.pay_total_text ?? null) as string | null,
      sales_authorized: p.sales_authorized === true,
      sales_authorized_at: (p.sales_authorized_at ?? null) as string | null,
      presale_price_label: (p.presale_price_label ?? null) as string | null,
      presale_access_text: (p.presale_access_text ?? null) as string | null,
      presale_note: (p.presale_note ?? null) as string | null,
      launch_price_label: (p.launch_price_label ?? null) as string | null,
      launch_access_text: (p.launch_access_text ?? null) as string | null,
      launch_note: (p.launch_note ?? null) as string | null,
      medhelp60OpeningAt: openings.get(p.id as number) ?? null,
      firstCohortDateConfirmed: cohortById.get(p.first_cohort_id as number)?.date_confirmed === true,
      medhelp60AutoSuspendedAt: autoSuspended.has(p.id as number) ? (autoSuspended.get(p.id as number) ?? "") : null,
      textDraft: textDrafts.get(p.id as number) ?? null,
    }));

  // The instalment values already stored (what PagBank last answered per amount) and the site's
  // payment texts. Reading them asks nothing of PagBank; "Consultar o PagBank" on a product does.
  const [{ data: quoteRows }, payTemplates] = await Promise.all([
    admin.from("installment_quotes").select("amount_cents, installments, installment_cents, total_cents, fetched_at"),
    loadPayTemplates(),
  ]);
  const quotes = (quoteRows ?? []).map((q) => ({
    amountCents: Number(q.amount_cents), installments: Number(q.installments),
    installmentCents: Number(q.installment_cents), totalCents: Number(q.total_cents), fetchedAt: String(q.fetched_at),
  }));

  const campaignRows: CampaignRow[] = (campaigns ?? []).map((c) => ({
    id: c.id as number,
    name: c.name as string,
    badge_label: (c.badge_label ?? null) as string | null,
    discount_label: c.discount_label as string,
    note: (c.note ?? null) as string | null,
    starts_at: c.starts_at as string,
    ends_at: c.ends_at as string,
    status: c.status as CatalogCampaign["status"],
    end_rule: c.end_rule === "medhelp60_launch" ? "medhelp60_launch" : "fixed",
    min_duration_days: (c.min_duration_days ?? null) as number | null,
    derived_opening_at: (c.derived_opening_at ?? null) as string | null,
    prices: Object.fromEntries(
      (links ?? []).filter((l) => l.campaign_id === c.id).map((l) => [l.product_id as number, l.promo_price_cents as number]),
    ),
  }));

  return (
    <ProdutosClient
      source={source?.value === "produtos" ? "produtos" : "turmas"}
      products={rows}
      campaigns={campaignRows}
      cohorts={(cohorts ?? [])
        .filter((c) => c.active && c.archived_at == null)
        .map((c) => ({ id: c.id as number, name: c.name as string }))}
      nowIso={new Date().toISOString()}
      quotes={quotes}
      payTemplates={payTemplates}
      cutover={{ report: cutoverReport, canSwitch: profile.role === "super_admin" }}
      isSuperAdmin={profile.role === "super_admin"}
      medhelp60On={m60Switch?.value === "true"}
      siteDrafts={siteDraftRows.map((d) => ({ key: d.key, value: d.value, current: d.current, conflict: conflicted.has(d.key) }))}
      payDraft={Object.keys(payDraft).length > 0 ? payDraft : null}
    />
  );
}
