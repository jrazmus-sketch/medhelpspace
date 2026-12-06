"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { PAY_TEXT_KEYS, type PayTemplates } from "@/lib/catalog/installments-shared";
import { isSalesImageKey } from "@/lib/clinact/sales-images";
import { SALES_VIDEO_KEY } from "@/lib/clinact/sales-video";
import {
  PRODUCT_TEXT_FIELDS, cleanProductTexts, cleanResolutions, cleanSiteText, isPayTextKey, productTextsProblem,
  type ProductTextField, type ProductTextsProblem, type SiteTextProblem, type TextConflict,
} from "@/lib/catalog/text-drafts-shared";

// Drafts of the store's TEXTS (Karina 2026-12-05). Schema: schema-patch-catalogo-rascunho-textos.sql;
// rules: lib/catalog/text-drafts-shared.ts.
//
//   Part 1 — a product sheet's texts: save a draft / publish / discard (billing roles, like the sheet).
//   Part 2 — site texts edited inside the preview + the site-wide payment texts: save a draft, publish or
//            discard ALL at once (staff roles; the payment texts stay billing-only, as their live save).
//
// Nothing here touches a price, a campaign, a coupon, an order or an enrollment. Conventions: only async
// functions exported; outcomes RETURNED, never thrown; every change audited.

const BILLING_ROLES = ["super_admin", "billing_admin"];
const STAFF_ROLES = ["super_admin", "billing_admin", "content_admin"];
/** Page texts: the same roles as the live inline edit (actions/inline-edit.ts requireAdmin). */
const PAGE_ROLES = ["super_admin", "content_admin"];
const PAY_KEYS = Object.values(PAY_TEXT_KEYS);

/** site_content slots that hold a URL or an id, saved only through their own validated actions — never drafted. */
function isNonTextSlot(key: string): boolean {
  return isSalesImageKey(key) || key === SALES_VIDEO_KEY;
}

type Admin = ReturnType<typeof createAdminClient>;

async function actor(roles: string[]): Promise<{ userId: string; role: string; admin: Admin } | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
  const role = String(profile?.role ?? "");
  if (!roles.includes(role)) return null;
  return { userId: user.id, role, admin };
}

async function audit(admin: Admin, actorId: string, action: string, details: Record<string, unknown>) {
  const { error } = await admin.from("admin_audit_log").insert({ actor_user_id: actorId, action, target_user_id: null, details });
  if (error) console.error(`${action} audit failed`, error);
}

function refreshPreview() {
  revalidatePath("/admin/produtos");
  revalidatePath("/previa/loja");
  revalidatePath("/previa/revalida");
}

/** After a publish: the pages that show these texts, as a live save refreshes them. */
function refreshPublic() {
  refreshPreview();
  revalidatePath("/");
  revalidatePath("/revalida");
  revalidatePath("/loja");
  revalidatePath("/questoes-revalida");
  revalidatePath("/app", "layout");
}

// ── Part 1: product texts ────────────────────────────────────────────────────

export type ProductDraftSaveResult =
  | { ok: true; drafted: number }
  | { ok: false; error: "UNAUTHORIZED" | "NOT_FOUND" | "GENERIC" | ProductTextsProblem };

/**
 * Saves the texts of a product sheet as a DRAFT. Nothing public changes. `texts` is keyed by column
 * (name, tagline, description, access_text, d60_text, price_note, cta_text, pay_*_text); any other key —
 * a price above all — is ignored. A draft equal to the public texts is removed (drafted = 0).
 */
export async function saveProductTextDraft(id: number, texts: Partial<Record<string, string>>): Promise<ProductDraftSaveResult> {
  const me = await actor(BILLING_ROLES);
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  const { data: p } = await me.admin.from("revalida_products").select("id, slug, kind, name").eq("id", id).maybeSingle();
  if (!p) return { ok: false, error: "NOT_FOUND" };

  const clean = cleanProductTexts(texts ?? {});
  // An individual product whose turma still feeds the store keeps the turma's name (read-only there).
  const { data: src } = await me.admin.from("site_settings").select("value").eq("key", "catalog_source").maybeSingle();
  if (src?.value !== "produtos" && p.kind === "revalida") clean.name = String(p.name);
  const problem = productTextsProblem(clean);
  if (problem) return { ok: false, error: problem };

  const fields: Record<string, string | null> = {};
  for (const f of PRODUCT_TEXT_FIELDS) fields[f] = clean[f];
  const { data, error } = await me.admin.rpc("revalida_product_text_draft_save", { p_product_id: id, p_fields: fields, p_actor: me.userId });
  if (error) {
    if (String(error.message).includes("TEXT_DRAFT_NAME")) return { ok: false, error: "NAME" };
    console.error("saveProductTextDraft failed", error);
    return { ok: false, error: "GENERIC" };
  }
  const drafted = Number(data ?? 0);
  await audit(me.admin, me.userId, "product_texts_draft_save", { product_id: id, slug: p.slug, drafted, fields });
  refreshPreview();
  return { ok: true, drafted };
}

export type PublishResult<K extends string = string> =
  | { ok: true; changed: string[]; keptPublic: string[]; forced: string[] }
  | { ok: false; error: "CONFLICT"; conflicts: TextConflict<K>[] }
  | { ok: false; error: "UNAUTHORIZED" | "NO_DRAFT" | "PAY_TEXTS_NEED_BILLING" | "PAGE_TEXTS_NEED_CONTENT" | "GENERIC" };

type RpcPublish = {
  status: "no_draft" | "conflict" | "published";
  conflicts?: { field?: string; key?: string; base: string | null; public: string | null; draft: string | null }[];
  changes?: Record<string, unknown>;
  kept_public?: string[];
  forced?: string[];
};

function publishOutcome<K extends string>(data: unknown): PublishResult<K> {
  const r = (data ?? {}) as RpcPublish;
  if (r.status === "no_draft") return { ok: false, error: "NO_DRAFT" };
  if (r.status === "conflict") {
    return {
      ok: false,
      error: "CONFLICT",
      conflicts: (r.conflicts ?? []).map((c) => ({ field: String(c.field ?? c.key) as K, base: c.base ?? null, public: c.public ?? null, draft: c.draft ?? null })),
    };
  }
  if (r.status === "published") {
    return { ok: true, changed: Object.keys(r.changes ?? {}), keptPublic: r.kept_public ?? [], forced: r.forced ?? [] };
  }
  return { ok: false, error: "GENERIC" };
}

/**
 * Publishes a product's draft texts in one step (database function: copies, audits, clears the draft).
 * A field whose public value changed since the draft was based on it comes back as a CONFLICT and nothing
 * is published until `resolutions` names, for each, 'draft' (publish it anyway) or 'public' (keep it).
 */
export async function publishProductTextDraft(id: number, resolutions: Record<string, string> = {}): Promise<PublishResult<ProductTextField>> {
  const me = await actor(BILLING_ROLES);
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  const { data, error } = await me.admin.rpc("revalida_product_text_draft_publish", {
    p_product_id: id, p_actor: me.userId, p_resolutions: cleanResolutions(resolutions),
  });
  if (error) {
    console.error("publishProductTextDraft failed", error);
    return { ok: false, error: "GENERIC" };
  }
  const out = publishOutcome<ProductTextField>(data);
  if (out.ok) refreshPublic();
  return out;
}

/** Throws the draft away. The public texts are untouched. */
export async function discardProductTextDraft(id: number): Promise<{ ok: true } | { ok: false; error: "UNAUTHORIZED" | "NO_DRAFT" | "GENERIC" }> {
  const me = await actor(BILLING_ROLES);
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  const { data, error } = await me.admin.from("revalida_product_text_drafts").delete().eq("product_id", id).select("fields, base");
  if (error) {
    console.error("discardProductTextDraft failed", error);
    return { ok: false, error: "GENERIC" };
  }
  if (!data || data.length === 0) return { ok: false, error: "NO_DRAFT" };
  await audit(me.admin, me.userId, "product_texts_draft_discard", { product_id: id, discarded: data[0] });
  refreshPreview();
  return { ok: true };
}

// ── Part 2: site texts ───────────────────────────────────────────────────────

export type SiteDraftSaveResult =
  | { ok: true; drafted: boolean }
  | { ok: false; error: "UNAUTHORIZED" | "UNKNOWN_KEY" | "PAY_TEXTS_NEED_BILLING" | "PAGE_TEXTS_NEED_CONTENT" | "GENERIC" | SiteTextProblem };

async function saveOneSiteDraft(me: { userId: string; role: string; admin: Admin }, key: string, raw: string): Promise<SiteDraftSaveResult> {
  if (typeof key !== "string" || !key || key.length > 200 || isNonTextSlot(key)) return { ok: false, error: "UNKNOWN_KEY" };
  const pay = isPayTextKey(key);
  if (pay && !BILLING_ROLES.includes(me.role)) return { ok: false, error: "PAY_TEXTS_NEED_BILLING" };
  if (!pay && !PAGE_ROLES.includes(me.role)) return { ok: false, error: "PAGE_TEXTS_NEED_CONTENT" };
  if (!pay) {
    // Only a text the site already has: the preview edits existing texts, it never invents keys.
    const { data: row } = await me.admin.from("site_content").select("key").eq("key", key).maybeSingle();
    if (!row) return { ok: false, error: "UNKNOWN_KEY" };
  }
  const clean = cleanSiteText(key, typeof raw === "string" ? raw : "");
  if (!clean.ok) return { ok: false, error: clean.error };
  const { data, error } = await me.admin.rpc("site_content_draft_save", { p_key: key, p_value: clean.value, p_actor: me.userId });
  if (error) {
    console.error("site_content_draft_save failed", key, error);
    return { ok: false, error: "GENERIC" };
  }
  return { ok: true, drafted: data === true };
}

/** One text edited inside the preview → its draft. Nothing public changes. */
export async function saveSiteTextDraft(key: string, value: string): Promise<SiteDraftSaveResult> {
  const me = await actor(STAFF_ROLES);
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  const res = await saveOneSiteDraft(me, key, value);
  if (res.ok) {
    await audit(me.admin, me.userId, "site_text_draft_save", { key, value: res.drafted ? value : null, drafted: res.drafted });
    refreshPreview();
  }
  return res;
}

/** The site-wide payment texts (Produtos e campanhas) saved as a draft instead of live. */
export async function savePaymentTextsDraft(input: PayTemplates): Promise<SiteDraftSaveResult> {
  const me = await actor(BILLING_ROLES);
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  // Validate all three before writing any.
  for (const k of ["headline", "below", "total"] as const) {
    const c = cleanSiteText(PAY_TEXT_KEYS[k], input?.[k] ?? "");
    if (!c.ok) return { ok: false, error: c.error };
  }
  let drafted = false;
  for (const k of ["headline", "below", "total"] as const) {
    const res = await saveOneSiteDraft(me, PAY_TEXT_KEYS[k], input?.[k] ?? "");
    if (!res.ok) return res;
    drafted = drafted || res.drafted;
  }
  await audit(me.admin, me.userId, "payment_texts_draft_save", { headline: input.headline, below: input.below, total: input.total, drafted });
  refreshPreview();
  return { ok: true, drafted };
}

/**
 * Publishes EVERY drafted site text at once (database function: copies, audits, clears). Conflicts
 * (the public text changed since the draft was based on it) come back and nothing is published until
 * each is resolved: 'draft' = publish it anyway, 'public' = keep the current public text.
 */
export async function publishSiteTextDrafts(resolutions: Record<string, string> = {}): Promise<PublishResult> {
  const me = await actor(STAFF_ROLES);
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  // Each role publishes only what it may edit live (Karina 2026-12-06), not even inside a joint
  // publication: a content admin never the payment texts, a billing admin only the payment texts. The
  // database function refuses the WHOLE publication when a drafted key falls outside, on the same locked
  // rows it would publish (no gap between a check here and the publish). super_admin: everything.
  const isContent = me.role === "content_admin";
  const isBilling = me.role === "billing_admin";
  const { data, error } = await me.admin.rpc("site_content_drafts_publish", {
    p_actor: me.userId,
    p_resolutions: cleanResolutions(resolutions),
    p_forbidden_keys: isContent ? PAY_KEYS : null,
    p_allowed_keys: isBilling ? PAY_KEYS : null,
  });
  if (error) {
    console.error("publishSiteTextDrafts failed", error);
    return { ok: false, error: "GENERIC" };
  }
  if ((data as { status?: string } | null)?.status === "forbidden") {
    return { ok: false, error: isBilling ? "PAGE_TEXTS_NEED_CONTENT" : "PAY_TEXTS_NEED_BILLING" };
  }
  const out = publishOutcome(data);
  if (out.ok) refreshPublic();
  return out;
}

/**
 * Throws the drafted site texts away. The public texts are untouched. Each role discards only what it
 * may edit (Karina 2026-12-06): a content admin the page texts, a billing admin the payment texts.
 */
export async function discardSiteTextDrafts(): Promise<{ ok: true; count: number } | { ok: false; error: "UNAUTHORIZED" | "NO_DRAFT" | "GENERIC" }> {
  const me = await actor(STAFF_ROLES);
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  const payList = `(${PAY_KEYS.map((k) => `"${k}"`).join(",")})`;
  let del = me.admin.from("site_content_drafts").delete().neq("key", "");
  if (me.role === "content_admin") del = del.not("key", "in", payList);
  if (me.role === "billing_admin") del = del.in("key", PAY_KEYS);
  const { data, error } = await del.select("key, value, base_value");
  if (error) {
    console.error("discardSiteTextDrafts failed", error);
    return { ok: false, error: "GENERIC" };
  }
  if (!data || data.length === 0) return { ok: false, error: "NO_DRAFT" };
  await audit(me.admin, me.userId, "site_texts_draft_discard", { discarded: data });
  refreshPreview();
  return { ok: true, count: data.length };
}
