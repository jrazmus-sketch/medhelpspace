import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CatalogCampaign } from "@/lib/catalog/pricing";
import { ProdutosClient, type ProductRow } from "./produtos-client";
import { loadPayTemplates } from "@/lib/catalog/installments";
import { PAY_TEXT_KEYS, headlineInstallmentsOf, priceHeadlineOf, type PayTemplates } from "@/lib/catalog/installments-shared";
import { loadProductTextDrafts, loadSiteTextDrafts, type SiteTextDraftRow } from "@/lib/catalog/text-drafts";
import { siteTextConflicts } from "@/lib/catalog/text-drafts-shared";

// Comercial → Produtos e campanhas (Revalida Plus, etapa 4). Money-facing: billing tier only,
// like /admin/coupons. Rules: lib/catalog/pricing.ts; writes: actions/catalog-admin.ts.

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

  const [{ data: products }, { data: cohorts }, { data: campaigns }, { data: links }, { data: source }] = await Promise.all([
    admin
      .from("revalida_products")
      .select("id, slug, kind, name, first_cohort_id, second_cohort_id, price_cents, status, sale_starts_at, sale_ends_at, display_order, next_price_cents, next_price_at, show_struck_price, show_discount_percent, tagline, description, access_text, d60_text, price_note, cta_text, price_headline, headline_installments, installment_override_cents, pay_headline_text, pay_below_text, pay_total_text")
      .order("display_order")
      .order("id"),
    admin.from("cohorts").select("id, name, test_date, active, archived_at").order("test_date"),
    admin.from("revalida_campaigns").select("id, name, badge_label, discount_label, note, starts_at, ends_at, status").order("starts_at", { ascending: false }),
    admin.from("revalida_campaign_products").select("campaign_id, product_id, promo_price_cents"),
    admin.from("site_settings").select("value").eq("key", "catalog_source").maybeSingle(),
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

  const cohortById = new Map((cohorts ?? []).map((c) => [c.id as number, c]));
  // Products of an archived turma are out of the operational register, like the turma itself.
  const rows: ProductRow[] = (products ?? [])
    .filter((p) => cohortById.get(p.first_cohort_id as number)?.archived_at == null)
    .map((p) => ({
      id: p.id as number,
      slug: p.slug as string,
      kind: p.kind as "revalida" | "revalida_plus",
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

  const campaignRows: CatalogCampaign[] = (campaigns ?? []).map((c) => ({
    id: c.id as number,
    name: c.name as string,
    badge_label: (c.badge_label ?? null) as string | null,
    discount_label: c.discount_label as string,
    note: (c.note ?? null) as string | null,
    starts_at: c.starts_at as string,
    ends_at: c.ends_at as string,
    status: c.status as CatalogCampaign["status"],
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
      siteDrafts={siteDraftRows.map((d) => ({ key: d.key, value: d.value, current: d.current, conflict: conflicted.has(d.key) }))}
      payDraft={Object.keys(payDraft).length > 0 ? payDraft : null}
    />
  );
}
