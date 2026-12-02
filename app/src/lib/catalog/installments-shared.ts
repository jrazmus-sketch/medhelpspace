// The instalment as the headline of a price block (launch of 05/12/2026 — Karina 2026-11-30, §4 and §9):
//
//     12x de R$ 196,20
//     ou R$ 1.897,00 à vista
//
// Pure and client-safe. The VALUE is never computed here: it is what PagBank answers for the amount
// in force (the fee call the checkout makes — lib/pagbank/api.ts getInstallmentOptions), kept in
// installment_quotes by lib/catalog/installments.ts, or a value typed in the admin. Because a quote
// belongs to an AMOUNT, the regular price, a programmed price and a campaign price each get their
// own instalment with nothing to configure. No value known = no instalment headline: the card shows
// the price, as always — never a number guessed by dividing.

import type { ProductInstallment } from "@/types/supabase";
import { campaignRunning, formatCentsBRL, productOffer, type CatalogCampaign, type CatalogProduct } from "./pricing";

export type PriceHeadline = "avista" | "parcelado";

export const MIN_HEADLINE_INSTALLMENTS = 2;
export const MAX_HEADLINE_INSTALLMENTS = 12;
export const DEFAULT_HEADLINE_INSTALLMENTS = 12;

/** Anything but the exact word keeps the price as the headline. */
export function priceHeadlineOf(value: unknown): PriceHeadline {
  return value === "parcelado" ? "parcelado" : "avista";
}

/** A whole number of instalments from 2 to 12; anything else = 12. */
export function headlineInstallmentsOf(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= MIN_HEADLINE_INSTALLMENTS && n <= MAX_HEADLINE_INSTALLMENTS ? n : DEFAULT_HEADLINE_INSTALLMENTS;
}

// ── PagBank's answer ──────────────────────────────────────────────────────────

/** One plan of PagBank's ladder (lib/pagbank/types.ts InstallmentOption) — structural, so this file imports nothing server-side. */
export type LadderPlan = { installments: number; installmentValue: number; totalValue: number; interestFree?: boolean };

export type QuoteValue = { installmentCents: number; totalCents: number };

/**
 * THE one way a plan is read out of a ladder — used to fill the storefront's cache AND by the
 * checkout summary, so for one amount both show the same figure. Null when PagBank offers no such plan.
 */
export function pickPlan(plans: readonly LadderPlan[] | null | undefined, installments: number): QuoteValue | null {
  const p = (plans ?? []).find((x) => x.installments === installments);
  if (!p) return null;
  const installmentCents = Math.round(Number(p.installmentValue));
  const totalCents = Math.round(Number(p.totalValue));
  if (!Number.isFinite(installmentCents) || !Number.isFinite(totalCents) || installmentCents <= 0 || totalCents <= 0) return null;
  return { installmentCents, totalCents };
}

/** The rows a ladder becomes in installment_quotes: every plan from 2x up (1x is the price itself). */
export function quoteRowsFromLadder(amountCents: number, plans: readonly LadderPlan[], fetchedAtIso: string) {
  const rows: { amount_cents: number; installments: number; installment_cents: number; total_cents: number; fetched_at: string }[] = [];
  for (let n = MIN_HEADLINE_INSTALLMENTS; n <= MAX_HEADLINE_INSTALLMENTS; n++) {
    const q = pickPlan(plans, n);
    if (q) rows.push({ amount_cents: amountCents, installments: n, installment_cents: q.installmentCents, total_cents: q.totalCents, fetched_at: fetchedAtIso });
  }
  return rows;
}

// How long a stored quote is used before PagBank is asked again. One hour = how often the public
// pages are rebuilt anyway (revalidate 3600): a change of PagBank's fee table reaches the cards
// within about two hours at worst, at the cost of at most 24 read-only calls a day per amount — of
// the very call every checkout page load already makes. The checkout itself never uses the cache.
// A quote past this age is still SHOWN while PagBank cannot be reached (the last known answer).
export const QUOTE_TTL_MS = 60 * 60 * 1000;

export function quoteIsFresh(fetchedAtIso: string | null | undefined, nowMs: number, ttlMs: number = QUOTE_TTL_MS): boolean {
  if (!fetchedAtIso) return false;
  const t = Date.parse(fetchedAtIso);
  return !Number.isNaN(t) && nowMs - t < ttlMs;
}

export const quoteKey = (amountCents: number, installments: number) => `${amountCents}:${installments}`;

/** The stored answer for an amount, or null. */
export type QuoteLookup = (amountCents: number, installments: number) => QuoteValue | null;

// ── the payment texts ─────────────────────────────────────────────────────────

export type PayTemplates = { headline: string; below: string; total: string };

/** Her format (§4). The third line is empty by default: she decides whether one is shown. */
export const DEFAULT_PAY_TEMPLATES: PayTemplates = {
  headline: "{parcelas}x de {valor_parcela}",
  below: "ou {preco_avista} à vista",
  total: "",
};

/** The site-wide texts live in site_content under these keys (edited in Produtos e campanhas). */
export const PAY_TEXT_KEYS: Record<keyof PayTemplates, string> = {
  headline: "pricing.pay.headline",
  below: "pricing.pay.below",
  total: "pricing.pay.total",
};

export const PAY_TEXT_MAX: Record<keyof PayTemplates, number> = { headline: 80, below: 120, total: 160 };

export const PAY_TOKENS = ["{parcelas}", "{valor_parcela}", "{preco_avista}", "{total}"] as const;
const VALUE_TOKEN = "{valor_parcela}";

/** "sem juros" may never be said of a plan that charges interest (Karina §4). */
export function claimsNoInterest(text: string | null | undefined): boolean {
  return /sem\s+(juros|acr[ée]scimo)/i.test(text ?? "");
}

/** The site's templates from site_content values; a missing headline / line below = the built-in one. */
export function payTemplatesFrom(values: Partial<Record<keyof PayTemplates, string | null | undefined>>): PayTemplates {
  const v = (k: keyof PayTemplates) => (values[k] ?? "").trim();
  return {
    headline: v("headline") || DEFAULT_PAY_TEMPLATES.headline,
    below: v("below") || DEFAULT_PAY_TEMPLATES.below,
    // Stored empty = no third line.
    total: values.total == null ? DEFAULT_PAY_TEMPLATES.total : v("total"),
  };
}

function fill(template: string, vars: Record<string, string>): string {
  let out = template;
  for (const [k, val] of Object.entries(vars)) out = out.split(k).join(val);
  return out.replace(/\s+/g, " ").trim();
}

// ── the headline ──────────────────────────────────────────────────────────────

export type InstallmentConfig = {
  price_headline?: string | null;
  headline_installments?: number | null;
  installment_override_cents?: number | null;
  pay_headline_text?: string | null;
  pay_below_text?: string | null;
  pay_total_text?: string | null;
};

/**
 * What the price block shows when the product leads with the instalment, or null when it leads with
 * the price: not set to 'parcelado', or no value known for `priceCents`.
 *
 * A value typed by hand belongs to the REGULAR price: while a campaign is in force (`campaignOn`)
 * only PagBank's answer for the campaign price is used. A value whose instalments add up to less
 * than the price is never shown (it would advertise less than what is charged).
 */
export function installmentDisplay(input: {
  config: InstallmentConfig;
  priceCents: number;
  campaignOn: boolean;
  quote: QuoteValue | null;
  templates?: PayTemplates | null;
}): ProductInstallment | null {
  const { config, priceCents } = input;
  if (priceHeadlineOf(config.price_headline) !== "parcelado" || !(priceCents > 0)) return null;
  const count = headlineInstallmentsOf(config.headline_installments);

  const override = config.installment_override_cents;
  let value: QuoteValue | null = null;
  let manual = false;
  if (!input.campaignOn && override != null && Number.isInteger(override) && override > 0 && override * count >= priceCents) {
    value = { installmentCents: override, totalCents: override * count };
    manual = true;
  } else if (input.quote && input.quote.installmentCents > 0 && input.quote.totalCents >= priceCents) {
    value = input.quote;
  }
  if (!value) return null;

  const site = input.templates ?? DEFAULT_PAY_TEMPLATES;
  const interest = value.totalCents > priceCents;
  // The product's own text, else the site's; a text that says "sem juros" over a plan with interest is not used.
  const pick = (own: string | null | undefined, k: keyof PayTemplates): string => {
    for (const t of [own?.trim() || null, site[k], DEFAULT_PAY_TEMPLATES[k]]) {
      if (t == null) continue;
      if (interest && claimsNoInterest(t)) continue;
      if (t !== "" || k === "total") return t;
    }
    return DEFAULT_PAY_TEMPLATES[k];
  };
  const vars = {
    "{parcelas}": String(count),
    [VALUE_TOKEN]: formatCentsBRL(value.installmentCents),
    "{preco_avista}": formatCentsBRL(priceCents),
    "{total}": formatCentsBRL(value.totalCents),
  };
  const headlineTemplate = pick(config.pay_headline_text, "headline");
  const at = headlineTemplate.indexOf(VALUE_TOKEN);
  const headline = fill(headlineTemplate, vars);
  const total = fill(pick(config.pay_total_text, "total"), vars);
  return {
    count,
    installmentCents: value.installmentCents,
    totalCents: value.totalCents,
    manual,
    headline,
    // The value is the big number; a headline written without the token is shown whole.
    headlineBefore: at < 0 ? "" : fill(headlineTemplate.slice(0, at), vars),
    headlineValue: at < 0 ? headline : vars[VALUE_TOKEN],
    headlineAfter: at < 0 ? "" : fill(headlineTemplate.slice(at + VALUE_TOKEN.length), vars),
    below: fill(pick(config.pay_below_text, "below"), vars),
    total: total || null,
  };
}

/**
 * Every (amount, instalments) a 'parcelado' product can show: the price in force at `nowMs`, and —
 * so the answer is already stored when the clock gets there — its regular price, its programmed
 * price and its price in every published campaign that has not ended.
 */
export function installmentNeeds(
  rows: readonly (CatalogProduct & InstallmentConfig)[],
  campaigns: readonly CatalogCampaign[],
  nowMs: number,
): { amountCents: number; installments: number }[] {
  const seen = new Map<string, { amountCents: number; installments: number }>();
  const add = (amountCents: number | null | undefined, installments: number) => {
    if (amountCents == null || !Number.isInteger(amountCents) || amountCents <= 0) return;
    seen.set(quoteKey(amountCents, installments), { amountCents, installments });
  };
  for (const r of rows) {
    if (priceHeadlineOf(r.price_headline) !== "parcelado") continue;
    const n = headlineInstallmentsOf(r.headline_installments);
    const offer = productOffer(r, campaigns, nowMs);
    add(offer?.priceCents, n);
    add(offer?.regularCents, n);
    add(r.price_cents, n);
    add(r.next_price_cents, n);
    for (const c of campaigns) {
      if (c.status !== "published" || c.prices[r.id] == null) continue;
      const end = Date.parse(c.ends_at);
      if (campaignRunning(c, nowMs) || (!Number.isNaN(end) && end > nowMs)) add(c.prices[r.id], n);
    }
  }
  return [...seen.values()];
}

// ── the admin form ────────────────────────────────────────────────────────────

export type InstallmentInputProblem = "HEADLINE_MODE" | "INSTALLMENTS_RANGE" | "OVERRIDE_VALUE" | "OVERRIDE_BELOW_PRICE" | "OVERRIDE_WITH_NEXT_PRICE" | "PAY_TEXT_LENGTH" | "PAY_TEXT_NO_INTEREST";

/**
 * What stops the instalment fields of a product from being saved. A typed value must cover the
 * price (N × value ≥ the price) and cannot live together with a programmed price — from that date
 * it would be the instalment of a price no longer charged; the automatic value follows by itself.
 */
export function installmentInputProblem(input: {
  headline: string;
  installments: number;
  overrideCents: number | null;
  priceCents: number | null;
  hasNextPrice: boolean;
  texts: Partial<Record<keyof PayTemplates, string | null | undefined>>;
}): InstallmentInputProblem | null {
  if (input.headline !== "avista" && input.headline !== "parcelado") return "HEADLINE_MODE";
  const n = input.installments;
  if (!Number.isInteger(n) || n < MIN_HEADLINE_INSTALLMENTS || n > MAX_HEADLINE_INSTALLMENTS) return "INSTALLMENTS_RANGE";
  const o = input.overrideCents;
  if (o != null) {
    if (!Number.isInteger(o) || o <= 0) return "OVERRIDE_VALUE";
    if (input.priceCents != null && o * n < input.priceCents) return "OVERRIDE_BELOW_PRICE";
    if (input.hasNextPrice) return "OVERRIDE_WITH_NEXT_PRICE";
  }
  for (const k of ["headline", "below", "total"] as const) {
    const t = (input.texts[k] ?? "").trim();
    if (t.length > PAY_TEXT_MAX[k]) return "PAY_TEXT_LENGTH";
    if (claimsNoInterest(t)) return "PAY_TEXT_NO_INTEREST";
  }
  return null;
}
