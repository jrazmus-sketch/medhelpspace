import "server-only";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CohortProduct } from "@/types/supabase";
import { brasiliaInputToIso, isoToBrasiliaInput } from "./pricing";
import { storefrontBenefits, type StorefrontBenefits } from "./benefits-shared";
import { loadBenefitRows } from "./benefits";
import { loadCatalogPreview } from "./storefront";
import { loadPayTemplates } from "./installments";
import { loadProductTextDrafts, loadSiteTextDrafts, type SiteTextDraftRow } from "./text-drafts";
import { draftedFields, overlaySiteContent, siteTextConflicts } from "./text-drafts-shared";
import { getSiteContent } from "@/lib/queries/site-content";
import type { SiteContentMap } from "@/components/landing/site-text";

// The admin preview of the store (/previa/loja, /previa/revalida): the real page components fed
// with the PRODUCT catalog — whatever site_settings.catalog_source says — at a chosen instant,
// with drafts counted or not. Read-only; never reachable by a visitor.

const PREVIEW_ROLES = ["super_admin", "billing_admin", "content_admin"];

export type PreviewParams = { em?: string; rascunhos?: string };

export type CatalogPreview = {
  products: CohortProduct[];
  benefits: StorefrontBenefits;
  /** The instant previewed, as the Brasília wall clock of the form field ("2027-01-10T12:00"). */
  at: string;
  /** True when the date was chosen (not "now"). */
  atChosen: boolean;
  drafts: boolean;
  /** The site texts WITH their drafts, for the nested provider — only when drafts are shown (else null = the published ones). */
  siteRows: SiteContentMap | null;
  /** Every drafted site text (Part 2), shown or not, with its conflict if the public text moved since. */
  siteDrafts: (SiteTextDraftRow & { conflict: boolean })[];
  /** Products whose sheet has a text draft (Part 1) — published in the product sheet. */
  productDrafts: { id: number; name: string; fields: number }[];
};


/** Staff only. Anyone else is sent to the public store — the preview does not exist for them. */
export async function requirePreviewAccess(): Promise<void> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/previa/loja");
  const { data: profile } = await createAdminClient().from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (!profile || !PREVIEW_ROLES.includes(String(profile.role))) redirect("/loja");
}

export async function loadPreview(params: PreviewParams): Promise<CatalogPreview> {
  const chosen = params.em ? brasiliaInputToIso(params.em) : null;
  const atMs = chosen ? Date.parse(chosen) : Date.now();
  // Published only unless drafts are asked for: a draft is also what a retired turma's product is.
  const drafts = params.rascunhos === "1";
  // The text drafts are read whatever is shown (the bar lists them); a read error shows none.
  const [productTextDrafts, siteDrafts] = await Promise.all([
    loadProductTextDrafts().catch((e) => { console.error("preview: product text drafts", e); return new Map(); }),
    loadSiteTextDrafts().catch((e) => { console.error("preview: site text drafts", e); return [] as SiteTextDraftRow[]; }),
  ]);
  const overlay = Object.fromEntries(siteDrafts.map((d) => [d.key, d.value]));
  const products = await loadCatalogPreview({
    atMs,
    includeDrafts: drafts,
    productTextDrafts: drafts ? productTextDrafts : null,
    payTemplates: drafts && siteDrafts.length > 0 ? await loadPayTemplates(overlay) : null,
  });
  const rows = await loadBenefitRows();
  const conflicts = new Set(siteTextConflicts(siteDrafts, Object.fromEntries(siteDrafts.map((d) => [d.key, d.current]))).map((c) => c.field));
  return {
    products,
    benefits: storefrontBenefits(rows, products, drafts),
    at: isoToBrasiliaInput(new Date(atMs).toISOString()),
    atChosen: chosen != null,
    drafts,
    siteRows: drafts ? overlaySiteContent(await getSiteContent(), siteDrafts) : null,
    siteDrafts: siteDrafts.map((d) => ({ ...d, conflict: conflicts.has(d.key) })),
    productDrafts: await productDraftList(productTextDrafts),
  };
}

async function productDraftList(drafts: Map<number, Parameters<typeof draftedFields>[0]>): Promise<CatalogPreview["productDrafts"]> {
  const list = [...drafts.entries()].map(([id, d]) => ({ id, fields: draftedFields(d).length })).filter((d) => d.fields > 0);
  if (list.length === 0) return [];
  const { data } = await createAdminClient().from("revalida_products").select("id, name").in("id", list.map((d) => d.id));
  const names = new Map((data ?? []).map((r) => [Number(r.id), String(r.name)]));
  return list.map((d) => ({ ...d, name: names.get(d.id) ?? `#${d.id}` }));
}
