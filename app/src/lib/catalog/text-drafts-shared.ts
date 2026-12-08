// Drafts of the store's TEXTS (Karina 2026-12-05) — pure and client-safe.
//
// Part 1: the text columns of a product sheet (revalida_product_text_drafts).
// Part 2: site_content texts edited inside the staff preview, and the site-wide payment texts
//         (site_content_drafts).
//
// Her condition: each drafted field remembers the PUBLIC value it was based on. At publish, a field whose
// public value changed since is a CONFLICT and needs an explicit choice — the draft never silently
// overwrites a newer correction. A field the draft did not change never touches the public value.
//
// The database functions (schema-patch-catalogo-rascunho-textos.sql) apply the same rules atomically:
// revalida_product_text_draft_save / _publish, site_content_draft_save / site_content_drafts_publish.
// Keep both identical. Prices are never part of a draft.

import { PAY_TEXT_KEYS, PAY_TEXT_MAX, claimsNoInterest } from "./installments-shared";

// ── Part 1: product texts ────────────────────────────────────────────────────

/** The product columns a draft may carry — the twin of revalida_product_text_columns(). Never a price. */
export const PRODUCT_TEXT_FIELDS = [
  "name", "tagline", "description", "access_text", "d60_text", "price_note", "cta_text",
  "pay_headline_text", "pay_below_text", "pay_total_text",
  // MedHelp 60D independente: the texts of each moment of the campaign (schema-patch-60d-etapa3-catalogo.sql).
  "presale_price_label", "presale_access_text", "presale_note", "launch_price_label", "launch_access_text", "launch_note",
] as const;
export type ProductTextField = (typeof PRODUCT_TEXT_FIELDS)[number];
export type ProductTexts = Record<ProductTextField, string | null>;

/** Columns that are never drafted (live on save as before). Listed so a test can prove they stay out. */
export const PRODUCT_LIVE_FIELDS = [
  "price_cents", "next_price_cents", "next_price_at", "status", "sale_starts_at", "sale_ends_at",
  "display_order", "price_headline", "headline_installments", "installment_override_cents",
  "show_struck_price", "show_discount_percent",
] as const;

/**
 * Maximum length per text column — the same limits updateProduct applies (and the table CHECK). The
 * name and the tagline are not cut (as in updateProduct); their numbers only size the inputs.
 */
export const PRODUCT_TEXT_MAX: Record<ProductTextField, number> = {
  name: 120,
  tagline: 200,
  description: 300,
  access_text: 160,
  d60_text: 400,
  price_note: 200,
  cta_text: 60,
  pay_headline_text: PAY_TEXT_MAX.headline,
  pay_below_text: PAY_TEXT_MAX.below,
  pay_total_text: PAY_TEXT_MAX.total,
  presale_price_label: 80,
  presale_access_text: 160,
  presale_note: 200,
  launch_price_label: 80,
  launch_access_text: 160,
  launch_note: 200,
};

/** The sheet's form keys ↔ the columns. */
export const PRODUCT_TEXT_FORM_KEYS: Record<ProductTextField, string> = {
  name: "name",
  tagline: "tagline",
  description: "description",
  access_text: "accessText",
  d60_text: "d60Text",
  price_note: "priceNote",
  cta_text: "ctaText",
  pay_headline_text: "payHeadlineText",
  pay_below_text: "payBelowText",
  pay_total_text: "payTotalText",
  presale_price_label: "presalePriceLabel",
  presale_access_text: "presaleAccessText",
  presale_note: "presaleNote",
  launch_price_label: "launchPriceLabel",
  launch_access_text: "launchAccessText",
  launch_note: "launchNote",
};

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "") || null;
const lines = (v: unknown, max: number) =>
  (typeof v === "string" ? v : "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join("\n").slice(0, max) || null;

/**
 * The texts as they would be stored — exactly as updateProduct cleans them: trimmed, empty = none,
 * the MedHelp 60D text keeps one line per cycle. The name is never empty (checked by productTextsProblem).
 */
export function cleanProductTexts(input: Partial<Record<string, unknown>>): ProductTexts {
  const out = {} as ProductTexts;
  for (const f of PRODUCT_TEXT_FIELDS) {
    const v = input[f];
    if (f === "name") out.name = typeof v === "string" ? v.trim() || null : null;
    else if (f === "tagline") out.tagline = typeof v === "string" ? v.trim() || null : null;
    else if (f === "d60_text") out.d60_text = lines(v, PRODUCT_TEXT_MAX.d60_text);
    else out[f] = text(v, PRODUCT_TEXT_MAX[f]);
  }
  return out;
}

export type ProductTextsProblem = "NAME" | "PAY_TEXT_LENGTH" | "PAY_TEXT_NO_INTEREST";

/** Why a set of texts could not be published (the same checks the live save makes on texts). */
export function productTextsProblem(t: ProductTexts): ProductTextsProblem | null {
  if (!t.name) return "NAME";
  for (const [f, max] of [["pay_headline_text", PAY_TEXT_MAX.headline], ["pay_below_text", PAY_TEXT_MAX.below], ["pay_total_text", PAY_TEXT_MAX.total]] as const) {
    const v = t[f] ?? "";
    if (v.length > max) return "PAY_TEXT_LENGTH";
    if (claimsNoInterest(v)) return "PAY_TEXT_NO_INTEREST";
  }
  return null;
}

export type ProductTextDraft = { fields: Partial<ProductTexts>; base: Partial<ProductTexts>; savedAt: string | null };

const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) === (b ?? null);

/** The fields the draft really changes (draft value ≠ the value it was based on). */
export function draftedFields(d: Pick<ProductTextDraft, "fields" | "base"> | null | undefined): ProductTextField[] {
  if (!d) return [];
  return PRODUCT_TEXT_FIELDS.filter((f) => f in d.fields && !same(d.fields[f], d.base[f]));
}

export type TextConflict<K extends string = string> = { field: K; base: string | null; public: string | null; draft: string | null };

/**
 * The drafted fields whose PUBLIC value changed since the draft was based on it — the twin of the
 * conflict check in revalida_product_text_draft_publish(). A field already equal to the draft is not a conflict.
 */
export function productTextConflicts(
  d: Pick<ProductTextDraft, "fields" | "base"> | null | undefined,
  current: Partial<ProductTexts>,
): TextConflict<ProductTextField>[] {
  if (!d) return [];
  const out: TextConflict<ProductTextField>[] = [];
  for (const f of draftedFields(d)) {
    const draft = d.fields[f] ?? null, base = d.base[f] ?? null, pub = current[f] ?? null;
    if (same(draft, pub)) continue;
    if (!same(pub, base)) out.push({ field: f, base, public: pub, draft });
  }
  return out;
}

/** What the published texts would be after publishing — `keepPublic` = the conflicting fields she keeps as they are. */
export function publishedProductTexts(
  d: Pick<ProductTextDraft, "fields" | "base"> | null | undefined,
  current: ProductTexts,
  keepPublic: readonly string[] = [],
): ProductTexts {
  const out = { ...current };
  for (const f of draftedFields(d)) if (!keepPublic.includes(f)) out[f] = d!.fields[f] ?? null;
  return out;
}

/**
 * A product row as the PREVIEW with drafts shows it: the drafted fields over the public ones (a field
 * the draft did not change keeps the public value, even one corrected after the draft was saved).
 * Never used by a public page.
 */
export function overlayProductTexts<R extends Partial<ProductTexts>>(row: R, d: Pick<ProductTextDraft, "fields" | "base"> | null | undefined): R {
  if (!d) return row;
  const out: R = { ...row };
  for (const f of draftedFields(d)) (out as Record<string, unknown>)[f] = d.fields[f] ?? null;
  return out;
}

// ── Part 2: site texts ───────────────────────────────────────────────────────

export type SiteTextDraft = { key: string; value: string; base: string; savedAt?: string | null };

const PAY_KEY_KIND: Record<string, keyof typeof PAY_TEXT_MAX> = Object.fromEntries(
  (Object.entries(PAY_TEXT_KEYS) as [keyof typeof PAY_TEXT_MAX, string][]).map(([k, key]) => [key, k]),
);

export const isPayTextKey = (key: string) => key in PAY_KEY_KIND;

export const SITE_DRAFT_MAX = 10000;

export type SiteTextProblem = "EMPTY" | "LENGTH" | "PAY_TEXT_LENGTH" | "PAY_TEXT_NO_INTEREST";

/**
 * A drafted site text, cleaned as the live inline save cleans it (trimmed; empty refused). The payment
 * texts keep their own rules: empty allowed (= the built-in wording / no third line), their own maximum,
 * and never "sem juros".
 */
export function cleanSiteText(key: string, raw: string): { ok: true; value: string } | { ok: false; error: SiteTextProblem } {
  const value = (raw ?? "").trim();
  const pay = PAY_KEY_KIND[key];
  if (pay) {
    if (value.length > PAY_TEXT_MAX[pay]) return { ok: false, error: "PAY_TEXT_LENGTH" };
    if (claimsNoInterest(value)) return { ok: false, error: "PAY_TEXT_NO_INTEREST" };
    return { ok: true, value };
  }
  if (!value) return { ok: false, error: "EMPTY" };
  if (value.length > SITE_DRAFT_MAX) return { ok: false, error: "LENGTH" };
  return { ok: true, value };
}

/** Twin of site_content_drafts_publish(): the drafts whose public value moved since they were based on it. */
export function siteTextConflicts(drafts: readonly SiteTextDraft[], current: Readonly<Record<string, string | null | undefined>>): TextConflict[] {
  const out: TextConflict[] = [];
  for (const d of drafts) {
    const pub = current[d.key] ?? "";
    if (d.value === pub) continue;
    if (pub !== d.base) out.push({ field: d.key, base: d.base, public: pub, draft: d.value });
  }
  return out;
}

/** The site_content map with the drafts over it — for the PREVIEW with drafts only. */
export function overlaySiteContent<T extends { id: number; value: string }>(
  rows: Readonly<Record<string, T>>,
  drafts: readonly SiteTextDraft[],
): Record<string, T | { id: number; value: string }> {
  const out: Record<string, T | { id: number; value: string }> = { ...rows };
  for (const d of drafts) {
    const row = rows[d.key];
    out[d.key] = row ? { ...row, value: d.value } : { id: 0, value: d.value };
  }
  return out;
}

/** Resolutions sent to publish: only 'draft' | 'public' per field, anything else dropped. */
export function cleanResolutions(input: unknown): Record<string, "draft" | "public"> {
  const out: Record<string, "draft" | "public"> = {};
  if (!input || typeof input !== "object") return out;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (typeof k === "string" && k.length <= 200 && (v === "draft" || v === "public")) out[k] = v;
  }
  return out;
}
