import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { PRODUCT_TEXT_FIELDS, type ProductTextDraft, type ProductTexts, type SiteTextDraft } from "./text-drafts-shared";

// Readers of the TEXT drafts (schema-patch-catalogo-rascunho-textos.sql). Used ONLY by the staff preview
// (/previa/*), /admin/produtos and the draft actions — never by a public page, the checkout, an e-mail,
// Financeiro or an order snapshot (a test holds every other reader to that).

function textsOf(v: unknown): Partial<ProductTexts> {
  const out: Partial<ProductTexts> = {};
  if (!v || typeof v !== "object") return out;
  const o = v as Record<string, unknown>;
  for (const f of PRODUCT_TEXT_FIELDS) {
    if (!(f in o)) continue;
    const x = o[f];
    out[f] = typeof x === "string" ? x : null;
  }
  return out;
}

/** Every product's text draft, by product id. Throws on a read error. */
export async function loadProductTextDrafts(): Promise<Map<number, ProductTextDraft>> {
  const { data, error } = await createAdminClient()
    .from("revalida_product_text_drafts")
    .select("product_id, fields, base, saved_at");
  if (error) throw error;
  return new Map(
    (data ?? []).map((r) => [
      Number(r.product_id),
      { fields: textsOf(r.fields), base: textsOf(r.base), savedAt: (r.saved_at as string | null) ?? null },
    ]),
  );
}

export type SiteTextDraftRow = SiteTextDraft & { current: string };

/** Every drafted site text with the public value it has NOW ('' when site_content has no row). Throws on a read error. */
export async function loadSiteTextDrafts(): Promise<SiteTextDraftRow[]> {
  const admin = createAdminClient();
  const { data, error } = await admin.from("site_content_drafts").select("key, value, base_value, saved_at").order("key");
  if (error) throw error;
  const keys = (data ?? []).map((r) => String(r.key));
  if (keys.length === 0) return [];
  const { data: cur, error: curErr } = await admin.from("site_content").select("key, value").in("key", keys);
  if (curErr) throw curErr;
  const byKey = new Map((cur ?? []).map((r) => [String(r.key), String(r.value ?? "")]));
  return (data ?? []).map((r) => ({
    key: String(r.key),
    value: String(r.value),
    base: String(r.base_value ?? ""),
    savedAt: (r.saved_at as string | null) ?? null,
    current: byKey.get(String(r.key)) ?? "",
  }));
}
