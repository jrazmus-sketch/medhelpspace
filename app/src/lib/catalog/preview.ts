import "server-only";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CohortProduct } from "@/types/supabase";
import { brasiliaInputToIso, isoToBrasiliaInput } from "./pricing";
import { storefrontBenefits, type StorefrontBenefits } from "./benefits-shared";
import { loadBenefitRows } from "./benefits";
import { loadCatalogPreview } from "./storefront";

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
  const products = await loadCatalogPreview({ atMs, includeDrafts: drafts });
  const rows = await loadBenefitRows();
  return {
    products,
    benefits: storefrontBenefits(rows, products, drafts),
    at: isoToBrasiliaInput(new Date(atMs).toISOString()),
    atChosen: chosen != null,
    drafts,
  };
}
