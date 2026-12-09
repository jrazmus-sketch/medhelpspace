"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  brasiliaInputToIso,
  campaignProblems,
  regularPriceCents,
  type CampaignProblem,
  type CatalogCampaign,
  type ProductStatus,
} from "@/lib/catalog/pricing";
import {
  PAY_TEXT_KEYS, PAY_TEXT_MAX, claimsNoInterest, installmentInputProblem, installmentNeeds,
  type InstallmentInputProblem, type PayTemplates,
} from "@/lib/catalog/installments-shared";
import { loadQuotes, type StoredQuote } from "@/lib/catalog/installments";

// The commercial catalog in the admin — products and campaigns (Revalida Plus, etapa 4; Karina
// 2026-11-25 §4–5). Schema: schema-patch-catalogo-comercial.sql. Rules: lib/catalog/pricing.ts.
//
// Conventions (as actions/cohort-admin.ts): only async functions are exported; expected outcomes
// are RETURNED, never thrown; every change is audited. Billing roles only (prices are money).
//
// While site_settings.catalog_source = 'turmas' the storefront still reads the turmas, and an
// INDIVIDUAL product's price / status / sale end / order are mirrored from its turma — this file
// refuses to edit those four there, so there is never a second place to change a live price.

const BILLING_ROLES = ["super_admin", "billing_admin"];

async function requireBilling() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !BILLING_ROLES.includes(profile.role as string)) throw new Error("Unauthorized");
  return { userId: user.id, admin };
}

/** MedHelp 60D commercial authorization: super_admin only (Karina 2026-12-08 — "minha autorização comercial"). */
async function requireSuperAdmin(): Promise<{ userId: string; admin: ReturnType<typeof createAdminClient> } | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (profile?.role !== "super_admin") return null;
  return { userId: user.id, admin };
}

type Admin = ReturnType<typeof createAdminClient>;

async function audit(admin: Admin, actorId: string, action: string, details: Record<string, unknown>) {
  const { error } = await admin
    .from("admin_audit_log")
    .insert({ actor_user_id: actorId, action, target_user_id: null, details });
  if (error) console.error(`${action} audit failed`, error);
}

function refresh() {
  revalidatePath("/admin/produtos");
  revalidatePath("/");
  revalidatePath("/revalida");
  revalidatePath("/loja");
  revalidatePath("/questoes-revalida");
  revalidatePath("/medhelp-60d");
}

async function catalogSource(admin: Admin): Promise<"turmas" | "produtos"> {
  const { data } = await admin.from("site_settings").select("value").eq("key", "catalog_source").maybeSingle();
  return data?.value === "produtos" ? "produtos" : "turmas";
}

const PRODUCT_COLUMNS =
  "id, slug, kind, name, first_cohort_id, second_cohort_id, price_cents, status, sale_starts_at, sale_ends_at, display_order, next_price_cents, next_price_at, show_struck_price, show_discount_percent, tagline, description, access_text, d60_text, price_note, cta_text, price_headline, headline_installments, installment_override_cents, pay_headline_text, pay_below_text, pay_total_text, sales_authorized, sales_authorized_at, presale_price_label, presale_access_text, presale_note, launch_price_label, launch_access_text, launch_note";

function slugify(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** A datetime-local value typed in Brasília time → ISO; "" → null; anything else → "invalid". */
function when(input: string | null | undefined): string | null | "invalid" {
  const v = (input ?? "").trim();
  if (!v) return null;
  return brasiliaInputToIso(v) ?? "invalid";
}

// ── products ─────────────────────────────────────────────────────────────────

/** A Revalida Plus product: two consecutive editions, born as a DRAFT with no price. */
export async function createPlusProduct(input: {
  name: string;
  firstCohortId: number;
  secondCohortId: number;
}): Promise<{ ok: true; id: number } | { ok: false; error: "NAME" | "EDITIONS" | "EDITIONS_ORDER" | "DUPLICATE" | "GENERIC" }> {
  const { userId, admin } = await requireBilling();
  const name = input.name.trim();
  if (!name) return { ok: false, error: "NAME" };
  if (!input.firstCohortId || !input.secondCohortId || input.firstCohortId === input.secondCohortId) {
    return { ok: false, error: "EDITIONS" };
  }
  const base = slugify(name) || "revalida-plus";
  for (let n = 1; n <= 20; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const { data, error } = await admin
      .from("revalida_products")
      .insert({
        slug,
        kind: "revalida_plus",
        name,
        first_cohort_id: input.firstCohortId,
        second_cohort_id: input.secondCohortId,
        status: "draft",
      })
      .select("id")
      .single();
    if (!error && data) {
      await audit(admin, userId, "product_create", { product_id: data.id, slug, name, first_cohort_id: input.firstCohortId, second_cohort_id: input.secondCohortId });
      refresh();
      return { ok: true, id: data.id as number };
    }
    const msg = error?.message ?? "";
    if (msg.includes("REVALIDA_PLUS_EDITIONS_ORDER")) return { ok: false, error: "EDITIONS_ORDER" };
    if (msg.includes("revalida_products_one_plus_per_pair")) return { ok: false, error: "DUPLICATE" };
    if (msg.includes("revalida_products_slug_key")) continue; // slug taken: try the next suffix
    console.error("createPlusProduct failed", error);
    return { ok: false, error: "GENERIC" };
  }
  return { ok: false, error: "GENERIC" };
}

// ── MedHelp 60D independente (Karina 2026-12-08, Etapa 3) ─────────────────────
//
// One product per edition (turma), born a DRAFT, NOT authorized for sale and with no price. Selling it needs
// three separate things, none of them automatic: the product published, its sale authorized (super_admin) and
// the general switch on (super_admin). A confirmed exam date or a published edital changes none of them.

/** The MedHelp 60D product of one edition: a draft, not authorized, no price. */
export async function createMedhelp60Product(input: {
  cohortId: number;
  name?: string;
}): Promise<{ ok: true; id: number } | { ok: false; error: "EDITIONS" | "DUPLICATE" | "GENERIC" }> {
  const { userId, admin } = await requireBilling();
  if (!Number.isInteger(input.cohortId) || input.cohortId <= 0) return { ok: false, error: "EDITIONS" };
  const { data: cohort } = await admin.from("cohorts").select("id, slug, name").eq("id", input.cohortId).maybeSingle();
  if (!cohort) return { ok: false, error: "EDITIONS" };
  const name = (input.name ?? "").trim() || `MedHelp 60D — ${cohort.name as string}`;
  const base = `medhelp-60d-${slugify(String(cohort.slug ?? cohort.name)) || cohort.id}`;
  for (let n = 1; n <= 20; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const { data, error } = await admin
      .from("revalida_products")
      // sales_authorized is forced to false by the database on every new 60D product.
      .insert({ slug, kind: "medhelp_60d", name, first_cohort_id: input.cohortId, status: "draft", sales_authorized: false })
      .select("id")
      .single();
    if (!error && data) {
      await audit(admin, userId, "product_create", { product_id: data.id, slug, name, kind: "medhelp_60d", first_cohort_id: input.cohortId });
      refresh();
      return { ok: true, id: data.id as number };
    }
    const msg = error?.message ?? "";
    if (msg.includes("revalida_products_one_medhelp60_per_cohort")) return { ok: false, error: "DUPLICATE" };
    if (msg.includes("revalida_products_slug_key")) continue;
    console.error("createMedhelp60Product failed", error);
    return { ok: false, error: "GENERIC" };
  }
  return { ok: false, error: "GENERIC" };
}

/**
 * Authorizes (or suspends) the sale of ONE MedHelp 60D product. super_admin only. Suspending stops new sales
 * only: it never touches an enrollment, an order or a right already bought.
 */
export async function setMedhelp60SalesAuthorized(
  id: number,
  authorized: boolean,
): Promise<{ ok: true } | { ok: false; error: "UNAUTHORIZED" | "NOT_FOUND" | "NOT_60D" | "NO_OFFICIAL_DATE" | "GENERIC" }> {
  const who = await requireSuperAdmin();
  if (!who) return { ok: false, error: "UNAUTHORIZED" };
  const { userId, admin } = who;
  const { data: p } = await admin.from("revalida_products").select("id, slug, kind, sales_authorized, first_cohort_id").eq("id", id).maybeSingle();
  if (!p) return { ok: false, error: "NOT_FOUND" };
  if (p.kind !== "medhelp_60d") return { ok: false, error: "NOT_60D" };
  if (Boolean(p.sales_authorized) === authorized) return { ok: true };
  // No sale without an official exam date (Karina 2026-12-09, section 4): the date is confirmed in Turmas first, then the
  // sale is authorized. Suspending is always allowed.
  if (authorized) {
    const { data: c, error: cErr } = await admin.from("cohorts").select("date_confirmed").eq("id", p.first_cohort_id as number).maybeSingle();
    if (cErr) return { ok: false, error: "GENERIC" };
    if (c?.date_confirmed !== true) return { ok: false, error: "NO_OFFICIAL_DATE" };
  }
  const { error } = await admin.from("revalida_products").update({ sales_authorized: authorized }).eq("id", id);
  if (error) {
    console.error("setMedhelp60SalesAuthorized failed", error);
    return { ok: false, error: "GENERIC" };
  }
  await audit(admin, userId, authorized ? "medhelp60_sales_authorize" : "medhelp60_sales_suspend", { product_id: id, slug: p.slug });
  refresh();
  revalidatePath("/checkout");
  return { ok: true };
}

/**
 * The general commercial switch of the independent MedHelp 60D (site_settings.medhelp60_independente_ativo).
 * super_admin only. COMMERCIAL ONLY: it shows / sells the product or not; no access rule reads it, so turning
 * it off never grants nor removes anyone's access.
 */
export async function setMedhelp60CommercialSwitch(
  on: boolean,
): Promise<{ ok: true } | { ok: false; error: "UNAUTHORIZED" | "GENERIC" }> {
  const who = await requireSuperAdmin();
  if (!who) return { ok: false, error: "UNAUTHORIZED" };
  const { userId, admin } = who;
  const { data: before } = await admin.from("site_settings").select("value").eq("key", "medhelp60_independente_ativo").maybeSingle();
  const value = on ? "true" : "false";
  if ((before?.value as string | undefined) === value) return { ok: true };
  const { error } = await admin
    .from("site_settings")
    .upsert({ key: "medhelp60_independente_ativo", value, updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) {
    console.error("setMedhelp60CommercialSwitch failed", error);
    return { ok: false, error: "GENERIC" };
  }
  await audit(admin, userId, "medhelp60_commercial_switch", { before: before?.value ?? null, after: value });
  refresh();
  revalidatePath("/checkout");
  return { ok: true };
}

export type ProductInput = {
  name: string;
  tagline: string;
  /** Cents, or null = no price yet. */
  priceCents: number | null;
  status: ProductStatus;
  /** datetime-local values in Brasília time; "" = open. */
  saleStartsAt: string;
  saleEndsAt: string;
  displayOrder: number;
  nextPriceCents: number | null;
  nextPriceAt: string;
  showStruckPrice: boolean;
  showDiscountPercent: boolean;
  /** The product's own commercial texts (etapa 5). Empty = the card's shared / computed text. */
  description: string;
  accessText: string;
  d60Text: string;
  priceNote: string;
  ctaText: string;
  /** How the price is presented (launch of 05/12/2026). Absent = left as it is. */
  priceHeadline?: "avista" | "parcelado";
  headlineInstallments?: number;
  /** A typed instalment, in cents; null = automatic (PagBank). */
  installmentOverrideCents?: number | null;
  payHeadlineText?: string;
  payBelowText?: string;
  payTotalText?: string;
};

type ProductError =
  | "NOT_FOUND" | "NAME" | "PRICE" | "PUBLISHED_NEEDS_PRICE" | "DATES" | "WINDOW_ORDER"
  | "NEXT_PRICE_PAIR" | "CAMPAIGN_NOT_BELOW" | "GENERIC" | InstallmentInputProblem;

export async function updateProduct(
  id: number,
  input: ProductInput,
): Promise<{ ok: true } | { ok: false; error: ProductError; campaign?: string }> {
  const { userId, admin } = await requireBilling();
  const { data: before } = await admin.from("revalida_products").select(PRODUCT_COLUMNS).eq("id", id).maybeSingle();
  if (!before) return { ok: false, error: "NOT_FOUND" };

  const source = await catalogSource(admin);
  const mirrored = source === "turmas" && before.kind === "revalida";

  const name = input.name.trim();
  if (!name) return { ok: false, error: "NAME" };
  const bad = (n: number | null) => n != null && (!Number.isInteger(n) || n < 0);
  if (bad(input.priceCents) || bad(input.nextPriceCents)) return { ok: false, error: "PRICE" };

  const saleStarts = when(input.saleStartsAt);
  const saleEnds = when(input.saleEndsAt);
  const nextAt = when(input.nextPriceAt);
  if (saleStarts === "invalid" || saleEnds === "invalid" || nextAt === "invalid") return { ok: false, error: "DATES" };
  if (saleStarts && saleEnds && Date.parse(saleEnds) <= Date.parse(saleStarts)) return { ok: false, error: "WINDOW_ORDER" };
  if ((input.nextPriceCents == null) !== (nextAt == null)) return { ok: false, error: "NEXT_PRICE_PAIR" };

  // A programmed price whose moment has passed IS the regular price now: fold it in first, so an
  // edit of the regular price is never shadowed by an old programmed one.
  const now = Date.now();
  let price = input.priceCents;
  let nextCents = input.nextPriceCents;
  let nextIso = nextAt;
  if (nextIso && nextCents != null && Date.parse(nextIso) <= now) {
    price = nextCents;
    nextCents = null;
    nextIso = null;
  }

  // The product's own texts: trimmed, empty = none; the MedHelp 60D text keeps its lines (one per cycle).
  const text = (v: string | undefined, max: number) => (v ?? "").trim().slice(0, max) || null;
  const lines = (v: string | undefined, max: number) =>
    (v ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join("\n").slice(0, max) || null;
  const patch: Record<string, unknown> = {
    tagline: input.tagline.trim() || null,
    description: text(input.description, 300),
    access_text: text(input.accessText, 160),
    d60_text: lines(input.d60Text, 400),
    price_note: text(input.priceNote, 200),
    cta_text: text(input.ctaText, 60),
    sale_starts_at: saleStarts,
    next_price_cents: nextCents,
    next_price_at: nextIso,
    // A MedHelp 60D special price is shown with no struck price and no percentage (the database forces it too).
    show_struck_price: before.kind === "medhelp_60d" ? false : input.showStruckPrice,
    show_discount_percent: before.kind === "medhelp_60d" ? false : input.showDiscountPercent,
  };
  // The presentation of the price: which number leads, how many instalments, a typed value, the texts.
  // Editable under both sources (read only where the store reads the catalog, and in the preview).
  if (input.priceHeadline !== undefined) {
    const headline = input.priceHeadline;
    const installments = input.headlineInstallments ?? Number(before.headline_installments ?? 12);
    const override = input.installmentOverrideCents ?? null;
    const texts = { headline: input.payHeadlineText, below: input.payBelowText, total: input.payTotalText };
    const problem = installmentInputProblem({
      headline, installments, overrideCents: override,
      priceCents: (mirrored ? (before.price_cents as number | null) : price) ?? null,
      hasNextPrice: nextCents != null,
      texts,
    });
    if (problem) return { ok: false, error: problem };
    Object.assign(patch, {
      price_headline: headline,
      headline_installments: installments,
      installment_override_cents: override,
      pay_headline_text: text(texts.headline, PAY_TEXT_MAX.headline),
      pay_below_text: text(texts.below, PAY_TEXT_MAX.below),
      pay_total_text: text(texts.total, PAY_TEXT_MAX.total),
    });
  }
  if (!mirrored) {
    if (input.status === "published" && price == null) return { ok: false, error: "PUBLISHED_NEEDS_PRICE" };
    Object.assign(patch, {
      name,
      price_cents: price,
      status: input.status,
      sale_ends_at: saleEnds,
      display_order: Number.isFinite(input.displayOrder) ? Math.trunc(input.displayOrder) : 0,
    });
  }

  // A running or coming published campaign must stay below the regular price it will meet.
  const finalPrice = (mirrored ? (before.price_cents as number | null) : price) ?? null;
  const { data: links } = await admin
    .from("revalida_campaign_products")
    .select("promo_price_cents, campaign:revalida_campaigns(id, name, status, starts_at, ends_at)")
    .eq("product_id", id);
  for (const l of links ?? []) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = (Array.isArray((l as any).campaign) ? (l as any).campaign[0] : (l as any).campaign) as
      | { name: string; status: string; starts_at: string; ends_at: string }
      | null;
    if (!c || c.status !== "published" || Date.parse(c.ends_at) <= now) continue;
    const regularThen = regularPriceCents(
      { price_cents: finalPrice, next_price_cents: nextCents, next_price_at: nextIso },
      Math.max(now, Date.parse(c.starts_at)),
    );
    if (regularThen == null || (l.promo_price_cents as number) >= regularThen) {
      return { ok: false, error: "CAMPAIGN_NOT_BELOW", campaign: c.name };
    }
  }

  const { error } = await admin.from("revalida_products").update(patch).eq("id", id);
  if (error) {
    console.error("updateProduct failed", error);
    return { ok: false, error: "GENERIC" };
  }

  const changes: Record<string, { before: unknown; after: unknown }> = {};
  for (const [k, v] of Object.entries(patch)) {
    const b = (before as Record<string, unknown>)[k] ?? null;
    const same = k.endsWith("_at") ? (b ? Date.parse(String(b)) : null) === (v ? Date.parse(String(v)) : null) : b === (v ?? null);
    if (!same) changes[k] = { before: b, after: v ?? null };
  }
  if (Object.keys(changes).length > 0) await audit(admin, userId, "product_update", { product_id: id, slug: before.slug, changes });
  refresh();
  return { ok: true };
}

/** A Plus or MedHelp 60D product that nothing references (no order, no enrollment) can be removed; never an individual one. */
export async function deleteProduct(
  id: number,
): Promise<{ ok: true } | { ok: false; error: "NOT_FOUND" | "INDIVIDUAL" | "NOT_DRAFT" | "IN_USE" | "GENERIC" }> {
  const { userId, admin } = await requireBilling();
  const { data: p } = await admin.from("revalida_products").select(PRODUCT_COLUMNS).eq("id", id).maybeSingle();
  if (!p) return { ok: false, error: "NOT_FOUND" };
  if (p.kind !== "revalida_plus" && p.kind !== "medhelp_60d") return { ok: false, error: "INDIVIDUAL" };
  if (p.status === "published") return { ok: false, error: "NOT_DRAFT" };
  const [{ count: orders }, { count: members }] = await Promise.all([
    admin.from("orders").select("id", { count: "exact", head: true }).eq("product_id", id),
    admin.from("user_cohort_memberships").select("user_id", { count: "exact", head: true }).eq("product_id", id),
  ]);
  if ((orders ?? 0) > 0 || (members ?? 0) > 0) return { ok: false, error: "IN_USE" };
  const { error } = await admin.from("revalida_products").delete().eq("id", id);
  if (error) {
    if (error.code === "23503") return { ok: false, error: "IN_USE" };
    console.error("deleteProduct failed", error);
    return { ok: false, error: "GENERIC" };
  }
  await audit(admin, userId, "product_delete", { product_id: id, deleted: p });
  refresh();
  return { ok: true };
}

// ── campaigns ────────────────────────────────────────────────────────────────

export type CampaignInput = {
  name: string;
  badgeLabel: string;
  discountLabel: string;
  note: string;
  /** datetime-local values in Brasília time. */
  startsAt: string;
  endsAt: string;
  /** Participating products and their promotional price in cents. */
  prices: { productId: number; promoCents: number }[];
  /**
   * fixed (default) = ends_at as typed. medhelp60_launch = the MedHelp 60D campaign: ONE 60D product, its end
   * derived by the database (the later of the opening and start + minDurationDays, never after the sale end);
   * endsAt is then ignored.
   */
  endRule?: "fixed" | "medhelp60_launch";
  minDurationDays?: number | null;
};

type CampaignError =
  | "NOT_FOUND" | "NAME" | "DATES" | "PRICE" | "PROBLEMS" | "PUBLISHED" | "GENERIC"
  | "MEDHELP60_RULE" | "MEDHELP60_ONE_PRODUCT" | "MIN_DAYS" | "NO_TIME" | "ENDED";

/** A database refusal of the MedHelp 60D campaign rules, as a CampaignError (null = not one of them). */
function medhelp60CampaignError(message: string | null | undefined): CampaignError | null {
  const m = String(message ?? "");
  if (m.includes("MEDHELP60_CAMPAIGN_RULE") || m.includes("MEDHELP60_CAMPAIGN_PRODUCT")) return "MEDHELP60_RULE";
  if (m.includes("MEDHELP60_CAMPAIGN_ONE_PRODUCT")) return "MEDHELP60_ONE_PRODUCT";
  if (m.includes("MEDHELP60_CAMPAIGN_NO_TIME")) return "NO_TIME";
  if (m.includes("MEDHELP60_CAMPAIGN_ENDED")) return "ENDED";
  if (m.includes("revalida_campaigns_end_rule_check")) return "MIN_DAYS";
  return null;
}
type CampaignResult = { ok: true; id: number } | { ok: false; error: CampaignError; problems?: CampaignProblem[] };

async function loadCampaigns(admin: Admin): Promise<CatalogCampaign[]> {
  const [{ data: rows }, { data: links }] = await Promise.all([
    admin.from("revalida_campaigns").select("id, name, badge_label, discount_label, note, starts_at, ends_at, status"),
    admin.from("revalida_campaign_products").select("campaign_id, product_id, promo_price_cents"),
  ]);
  return (rows ?? []).map((r) => ({
    id: r.id as number,
    name: r.name as string,
    badge_label: (r.badge_label as string | null) ?? null,
    discount_label: r.discount_label as string,
    note: (r.note as string | null) ?? null,
    starts_at: r.starts_at as string,
    ends_at: r.ends_at as string,
    status: r.status as CatalogCampaign["status"],
    prices: Object.fromEntries(
      (links ?? []).filter((l) => l.campaign_id === r.id).map((l) => [l.product_id as number, l.promo_price_cents as number]),
    ),
  }));
}

/** Each product's regular price as it will be when the campaign starts (or now, if it already has). */
async function regularAtStart(admin: Admin, productIds: number[], startsAtIso: string): Promise<Record<number, number | null>> {
  if (productIds.length === 0) return {};
  const { data } = await admin
    .from("revalida_products")
    .select("id, price_cents, next_price_cents, next_price_at")
    .in("id", productIds);
  const at = Math.max(Date.now(), Date.parse(startsAtIso));
  const out: Record<number, number | null> = {};
  for (const id of productIds) out[id] = null;
  for (const p of data ?? []) {
    out[p.id as number] = regularPriceCents(
      { price_cents: p.price_cents as number | null, next_price_cents: p.next_price_cents as number | null, next_price_at: p.next_price_at as string | null },
      at,
    );
  }
  return out;
}

/**
 * Creates (id = null) or updates a campaign. A new one is a DRAFT. A published one may be edited,
 * but only into something that could itself be published — otherwise the edit is refused whole.
 */
export async function saveCampaign(id: number | null, input: CampaignInput): Promise<CampaignResult> {
  const { userId, admin } = await requireBilling();
  const name = input.name.trim();
  if (!name) return { ok: false, error: "NAME" };
  const launch = input.endRule === "medhelp60_launch";
  const minDays = launch ? Number(input.minDurationDays) : null;
  if (launch && (!Number.isInteger(minDays) || (minDays as number) < 1 || (minDays as number) > 60)) return { ok: false, error: "MIN_DAYS" };
  const starts = when(input.startsAt);
  // A launch campaign's end is the database's; until it is derived (right below) it is start + the minimum.
  const ends =
    launch && starts && starts !== "invalid"
      ? new Date(Date.parse(starts) + (minDays as number) * 86_400_000).toISOString()
      : when(input.endsAt);
  if (!starts || !ends || starts === "invalid" || ends === "invalid" || Date.parse(ends) <= Date.parse(starts)) {
    return { ok: false, error: "DATES" };
  }
  const prices: Record<number, number> = {};
  for (const p of input.prices) {
    if (!Number.isInteger(p.productId) || !Number.isInteger(p.promoCents) || p.promoCents < 0) return { ok: false, error: "PRICE" };
    prices[p.productId] = p.promoCents;
  }
  // MedHelp 60D: a 60D product only in a launch campaign, and a launch campaign = exactly one 60D product.
  const priced = Object.keys(prices).map(Number);
  if (priced.length > 0) {
    const { data: kinds } = await admin.from("revalida_products").select("id, kind").in("id", priced);
    const has60 = (kinds ?? []).some((k) => k.kind === "medhelp_60d");
    if (!launch && has60) return { ok: false, error: "MEDHELP60_RULE" };
    if (launch && (kinds ?? []).some((k) => k.kind !== "medhelp_60d")) return { ok: false, error: "MEDHELP60_RULE" };
  }
  if (launch && priced.length > 1) return { ok: false, error: "MEDHELP60_ONE_PRODUCT" };

  const all = await loadCampaigns(admin);
  const existing = id == null ? null : all.find((c) => c.id === id) ?? null;
  if (id != null && !existing) return { ok: false, error: "NOT_FOUND" };

  if (existing?.status === "published") {
    const problems = campaignProblems(
      { id: existing.id, starts_at: starts, ends_at: ends, prices },
      await regularAtStart(admin, Object.keys(prices).map(Number), starts),
      all,
    );
    if (problems.length > 0) return { ok: false, error: "PROBLEMS", problems };
  }

  const row = {
    name,
    badge_label: input.badgeLabel.trim() || null,
    discount_label: input.discountLabel.trim() || "{percentual}% OFF",
    note: input.note.trim() || null,
    starts_at: starts,
    ends_at: ends,
    end_rule: launch ? "medhelp60_launch" : "fixed",
    min_duration_days: launch ? minDays : null,
    updated_at: new Date().toISOString(),
  };

  let campaignId = id;
  if (campaignId == null) {
    const { data, error } = await admin.from("revalida_campaigns").insert({ ...row, status: "draft" }).select("id").single();
    if (error || !data) {
      const known = medhelp60CampaignError(error?.message);
      if (known) return { ok: false, error: known };
      console.error("saveCampaign insert failed", error);
      return { ok: false, error: "GENERIC" };
    }
    campaignId = data.id as number;
  } else {
    const { error } = await admin.from("revalida_campaigns").update(row).eq("id", campaignId);
    if (error) {
      const known = medhelp60CampaignError(error.message);
      if (known) return { ok: false, error: known };
      console.error("saveCampaign update failed", error);
      return { ok: false, error: "GENERIC" };
    }
  }

  // The participating products: replace the set (a campaign holds a handful of rows).
  const keep = Object.keys(prices).map(Number);
  const del = admin.from("revalida_campaign_products").delete().eq("campaign_id", campaignId);
  const { error: delErr } = keep.length > 0 ? await del.not("product_id", "in", `(${keep.join(",")})`) : await del;
  const { error: upErr } =
    keep.length > 0
      ? await admin
          .from("revalida_campaign_products")
          .upsert(keep.map((pid) => ({ campaign_id: campaignId, product_id: pid, promo_price_cents: prices[pid] })))
      : { error: null };
  if (delErr || upErr) {
    const known = medhelp60CampaignError((delErr ?? upErr)?.message);
    if (known) return { ok: false, error: known };
    console.error("saveCampaign products failed", delErr ?? upErr);
    return { ok: false, error: "GENERIC" };
  }

  await audit(admin, userId, existing ? "campaign_update" : "campaign_create", {
    campaign_id: campaignId,
    before: existing ? { ...existing } : null,
    after: { ...row, prices },
  });
  refresh();
  return { ok: true, id: campaignId };
}

/** draft → published. Refused, with every reason, when the campaign could not show one clear price. */
export async function publishCampaign(id: number): Promise<CampaignResult> {
  const { userId, admin } = await requireBilling();
  const all = await loadCampaigns(admin);
  const c = all.find((x) => x.id === id);
  if (!c) return { ok: false, error: "NOT_FOUND" };
  if (c.status === "published") return { ok: true, id };
  const problems = campaignProblems(c, await regularAtStart(admin, Object.keys(c.prices).map(Number), c.starts_at), all);
  if (problems.length > 0) return { ok: false, error: "PROBLEMS", problems };
  const { error } = await admin
    .from("revalida_campaigns")
    .update({ status: "published", ended_at: null, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) {
    console.error("publishCampaign failed", error);
    return { ok: false, error: "GENERIC" };
  }
  await audit(admin, userId, "campaign_publish", { campaign_id: id, name: c.name, starts_at: c.starts_at, ends_at: c.ends_at, prices: c.prices });
  refresh();
  return { ok: true, id };
}

/** published → draft (taken back before or during its window) or → ended (closed for good, by hand). */
export async function setCampaignStatus(id: number, to: "draft" | "ended"): Promise<CampaignResult> {
  const { userId, admin } = await requireBilling();
  const { data: c } = await admin.from("revalida_campaigns").select("id, name, status").eq("id", id).maybeSingle();
  if (!c) return { ok: false, error: "NOT_FOUND" };
  const { error } = await admin
    .from("revalida_campaigns")
    .update({ status: to, ended_at: to === "ended" ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) {
    console.error("setCampaignStatus failed", error);
    return { ok: false, error: "GENERIC" };
  }
  await audit(admin, userId, to === "ended" ? "campaign_end" : "campaign_unpublish", { campaign_id: id, name: c.name, before: c.status });
  refresh();
  return { ok: true, id };
}

/** Removes a campaign that is not published (orders keep their own frozen copy of what was bought). */
export async function deleteCampaign(id: number): Promise<CampaignResult> {
  const { userId, admin } = await requireBilling();
  const all = await loadCampaigns(admin);
  const c = all.find((x) => x.id === id);
  if (!c) return { ok: false, error: "NOT_FOUND" };
  if (c.status === "published") return { ok: false, error: "PUBLISHED" };
  const { error } = await admin.from("revalida_campaigns").delete().eq("id", id);
  if (error) {
    console.error("deleteCampaign failed", error);
    return { ok: false, error: "GENERIC" };
  }
  await audit(admin, userId, "campaign_delete", { campaign_id: id, deleted: c });
  refresh();
  return { ok: true, id };
}

// ── the instalment shown on the cards ─────────────────────────────────────────

/**
 * Ask PagBank NOW for the instalments of this product's prices — the one in force, the programmed
 * one and those of its campaigns still ahead — and store the answers (installment_quotes). It is the
 * same fee simulation the checkout runs; nothing is charged. Works whatever the headline is set to,
 * so the value can be seen before choosing to show it.
 */
export async function refreshInstallmentQuotes(
  id: number,
): Promise<{ ok: true; quotes: StoredQuote[] } | { ok: false; error: "NOT_FOUND" | "NO_PRICE" | "PAGBANK" }> {
  const { userId, admin } = await requireBilling();
  const { data: p } = await admin.from("revalida_products").select(PRODUCT_COLUMNS).eq("id", id).maybeSingle();
  if (!p) return { ok: false, error: "NOT_FOUND" };
  const { data: links } = await admin
    .from("revalida_campaign_products")
    .select("promo_price_cents, campaign:revalida_campaigns(id, name, badge_label, discount_label, note, starts_at, ends_at, status)")
    .eq("product_id", id);
  const campaigns: CatalogCampaign[] = [];
  for (const l of links ?? []) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = (Array.isArray((l as any).campaign) ? (l as any).campaign[0] : (l as any).campaign) as Record<string, unknown> | null;
    if (!c) continue;
    campaigns.push({
      id: Number(c.id), name: String(c.name), badge_label: (c.badge_label as string | null) ?? null,
      discount_label: String(c.discount_label ?? ""), note: (c.note as string | null) ?? null,
      starts_at: String(c.starts_at), ends_at: String(c.ends_at), status: c.status as CatalogCampaign["status"],
      prices: { [id]: Number(l.promo_price_cents) },
    });
  }
  const needs = installmentNeeds(
    [{
      id, status: p.status as ProductStatus, price_cents: (p.price_cents as number | null) ?? null,
      next_price_cents: (p.next_price_cents as number | null) ?? null, next_price_at: (p.next_price_at as string | null) ?? null,
      sale_starts_at: null, sale_ends_at: null, show_struck_price: true, show_discount_percent: true,
      // As if it led with the instalment: the value is what is being asked for.
      price_headline: "parcelado", headline_installments: Number(p.headline_installments ?? 12),
    }],
    campaigns,
    Date.now(),
  );
  if (needs.length === 0) return { ok: false, error: "NO_PRICE" };
  const asked = Date.now();
  const quotes = [...(await loadQuotes(needs, { force: true })).values()];
  const fresh = quotes.filter((q) => Date.parse(q.fetchedAt) >= asked - 1000);
  await audit(admin, userId, "installment_quote_refresh", {
    product_id: id, slug: p.slug,
    amounts: [...new Set(needs.map((n) => n.amountCents))],
    answered: [...new Set(fresh.map((q) => q.amountCents))],
  });
  // PagBank answered for none of the amounts: say so (what was stored before is still there).
  if (fresh.length === 0) return { ok: false, error: "PAGBANK" };
  revalidatePath("/admin/produtos");
  refresh();
  return { ok: true, quotes };
}

/**
 * The site's payment texts — used by every product that has none of its own. Tokens: {parcelas},
 * {valor_parcela}, {preco_avista}, {total}. An empty headline / line below = the built-in wording;
 * an empty third line = no third line.
 */
export async function savePaymentTexts(
  input: PayTemplates,
): Promise<{ ok: true } | { ok: false; error: "PAY_TEXT_LENGTH" | "PAY_TEXT_NO_INTEREST" | "GENERIC" }> {
  const { userId, admin } = await requireBilling();
  const clean: PayTemplates = { headline: input.headline.trim(), below: input.below.trim(), total: input.total.trim() };
  for (const k of ["headline", "below", "total"] as const) {
    if (clean[k].length > PAY_TEXT_MAX[k]) return { ok: false, error: "PAY_TEXT_LENGTH" };
    if (claimsNoInterest(clean[k])) return { ok: false, error: "PAY_TEXT_NO_INTEREST" };
  }
  const keys = Object.values(PAY_TEXT_KEYS);
  const { data: beforeRows } = await admin.from("site_content").select("key, value").in("key", keys);
  const beforeMap = Object.fromEntries((beforeRows ?? []).map((r) => [r.key as string, r.value as string]));
  const rows = (["headline", "below", "total"] as const).map((k) => ({
    key: PAY_TEXT_KEYS[k], value: clean[k], updated_by: userId, updated_at: new Date().toISOString(),
  }));
  const { error } = await admin.from("site_content").upsert(rows, { onConflict: "key" });
  if (error) {
    console.error("savePaymentTexts failed", error);
    return { ok: false, error: "GENERIC" };
  }
  const changes: Record<string, { before: unknown; after: unknown }> = {};
  for (const r of rows) if ((beforeMap[r.key] ?? null) !== r.value) changes[r.key] = { before: beforeMap[r.key] ?? null, after: r.value };
  if (Object.keys(changes).length > 0) await audit(admin, userId, "payment_texts_update", { changes });
  refresh();
  return { ok: true };
}
