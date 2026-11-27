// The commercial catalog — prices, discounts and campaigns (Revalida Plus, etapa 4; Karina
// 2026-11-25 §5). Pure and client-safe: no imports. The admin forms, the storefront and the charge
// all use these functions; the database twins are product_regular_price_cents(), product_offer()
// and product_on_sale() in schema-patch-catalogo-comercial.sql — keep them identical.
//
// Money is always whole CENTS. A discount is stored as the promotional PRICE; the percentage is
// derived from the two prices, so what is advertised is always what is charged.

export type ProductStatus = "draft" | "published" | "closed";

export type CatalogProduct = {
  id: number;
  status: ProductStatus;
  price_cents: number | null;
  /** A programmed PERMANENT change of the regular price (not a promotion). */
  next_price_cents: number | null;
  next_price_at: string | null;
  sale_starts_at: string | null;
  sale_ends_at: string | null;
  show_struck_price: boolean;
  show_discount_percent: boolean;
};

export type CatalogCampaign = {
  id: number;
  name: string;
  badge_label: string | null;
  /** Wording of the discount with the token {percentual}, e.g. "{percentual}% OFF". */
  discount_label: string;
  note: string | null;
  starts_at: string;
  /** EXCLUSIVE end. */
  ends_at: string;
  status: "draft" | "published" | "ended";
  /** product id → promotional price in cents. */
  prices: Record<number, number>;
};

// ── the two-way calculator ────────────────────────────────────────────────────

/** "30" / "33,33" / 12.5 → basis points (3000 / 3333 / 1250), or null when not a valid percentage. */
export function percentToBps(input: string | number): number | null {
  const n = typeof input === "number" ? input : Number(String(input).trim().replace("%", "").replace(",", "."));
  if (!Number.isFinite(n) || n <= 0 || n >= 100) return null;
  const bps = Math.round(n * 100);
  return bps > 0 && bps < 10000 ? bps : null;
}

/** Promotional price for a percentage off, rounded to the cent: R$ 2.997,00 − 30% = R$ 2.097,90. */
export function promoFromPercent(regularCents: number, bps: number): number {
  return regularCents - Math.round((regularCents * bps) / 10000);
}

/** The exact discount between two prices, in basis points (two decimals of a percent). */
export function percentBpsFromPromo(regularCents: number, promoCents: number): number {
  if (regularCents <= 0) return 0;
  return Math.round(((regularCents - promoCents) / regularCents) * 10000);
}

/**
 * The percentage that may be ADVERTISED for a pair of prices: the whole number when that whole
 * number reproduces the promotional price to the cent, otherwise the real figure cut down to one
 * decimal — never more than the discount really applied.
 */
export function advertisedPercent(regularCents: number, promoCents: number): number {
  if (regularCents <= 0 || promoCents >= regularCents) return 0;
  const exact = ((regularCents - promoCents) / regularCents) * 100;
  const whole = Math.round(exact);
  if (whole > 0 && promoFromPercent(regularCents, whole * 100) === promoCents) return whole;
  return Math.floor(exact * 10 + 1e-9) / 10;
}

/** 30 → "30", 33.3 → "33,3" (Brazilian decimal comma). */
export function formatPercent(p: number): string {
  return Number.isInteger(p) ? String(p) : p.toFixed(1).replace(".", ",");
}

export const PERCENT_TOKEN = "{percentual}";
export const DEFAULT_DISCOUNT_LABEL = `${PERCENT_TOKEN}% OFF`;

/** "{percentual}% de desconto" + 30 → "30% de desconto". A label without the token is shown as written. */
export function discountLabel(template: string | null | undefined, percent: number): string {
  const t = template?.trim() ? template.trim() : DEFAULT_DISCOUNT_LABEL;
  return t.split(PERCENT_TOKEN).join(formatPercent(percent));
}

/** "R$ 2.097,90" — always with the cents, as the admin shows a price before saving. */
export function formatCentsBRL(cents: number): string {
  const s = (Math.abs(cents) / 100).toFixed(2);
  const [int, dec] = s.split(".");
  return `${cents < 0 ? "-" : ""}R$ ${int.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${dec}`;
}

/** "2.997,00" / "2997" / "R$ 2.997" → cents, or null. */
export function parseBRLToCents(input: string): number | null {
  const raw = String(input).replace(/[R$\s]/g, "");
  if (!raw) return null;
  const normalized = raw.includes(",") ? raw.replace(/\./g, "").replace(",", ".") : raw;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return Math.round(Number(normalized) * 100);
}

// ── the price in force ────────────────────────────────────────────────────────

/** The regular price at `nowMs`: the programmed permanent change counts from its own instant. */
export function regularPriceCents(p: Pick<CatalogProduct, "price_cents" | "next_price_cents" | "next_price_at">, nowMs: number): number | null {
  if (p.next_price_at != null && p.next_price_cents != null) {
    const at = Date.parse(p.next_price_at);
    if (!Number.isNaN(at) && at <= nowMs) return p.next_price_cents;
  }
  return p.price_cents;
}

export function campaignRunning(c: Pick<CatalogCampaign, "status" | "starts_at" | "ends_at">, nowMs: number): boolean {
  if (c.status !== "published") return false;
  const s = Date.parse(c.starts_at);
  const e = Date.parse(c.ends_at);
  return !Number.isNaN(s) && !Number.isNaN(e) && s <= nowMs && nowMs < e;
}

/**
 * The campaign in force for a product, or null. It counts only when running and strictly below the
 * regular price. Two at once (the admin refuses that overlap): the lower price, then the newer one.
 */
export function campaignFor(productId: number, regularCents: number, campaigns: readonly CatalogCampaign[], nowMs: number): CatalogCampaign | null {
  let best: CatalogCampaign | null = null;
  for (const c of campaigns) {
    const promo = c.prices[productId];
    if (promo == null || promo < 0 || promo >= regularCents || !campaignRunning(c, nowMs)) continue;
    if (!best) { best = c; continue; }
    const bp = best.prices[productId];
    if (promo < bp || (promo === bp && c.id > best.id)) best = c;
  }
  return best;
}

export type ProductOffer = {
  regularCents: number;
  /** What is charged now. */
  priceCents: number;
  campaign: { id: number; name: string; badgeLabel: string | null; note: string | null; endsAt: string } | null;
  /** Whole or one-decimal percentage really applied; null without a campaign. */
  percent: number | null;
  /** The discount as it is worded on the price ("30% OFF"); null when hidden or no campaign. */
  discountText: string | null;
  /** The regular price to strike through; null when hidden or no campaign. */
  struckCents: number | null;
};

/** Everything the price block needs. Null when the product has no price yet. */
export function productOffer(p: CatalogProduct, campaigns: readonly CatalogCampaign[], nowMs: number): ProductOffer | null {
  const regular = regularPriceCents(p, nowMs);
  if (regular == null) return null;
  const c = campaignFor(p.id, regular, campaigns, nowMs);
  if (!c) return { regularCents: regular, priceCents: regular, campaign: null, percent: null, discountText: null, struckCents: null };
  const price = c.prices[p.id];
  const percent = advertisedPercent(regular, price);
  return {
    regularCents: regular,
    priceCents: price,
    campaign: { id: c.id, name: c.name, badgeLabel: c.badge_label?.trim() || null, note: c.note?.trim() || null, endsAt: c.ends_at },
    percent,
    discountText: p.show_discount_percent && percent > 0 ? discountLabel(c.discount_label, percent) : null,
    struckCents: p.show_struck_price ? regular : null,
  };
}

/**
 * Can the product be bought at `nowMs`? Published, priced, inside its own sale window. (The turmas
 * must also be active and not archived — the loader checks that; here is the product's own rule.)
 */
export function productOnSale(p: CatalogProduct, nowMs: number): boolean {
  if (p.status !== "published" || regularPriceCents(p, nowMs) == null) return false;
  if (p.sale_starts_at) {
    const s = Date.parse(p.sale_starts_at);
    if (Number.isNaN(s) || nowMs < s) return false;
  }
  if (p.sale_ends_at) {
    const e = Date.parse(p.sale_ends_at);
    if (Number.isNaN(e) || nowMs >= e) return false;
  }
  return true;
}

// ── campaign checks for the admin ─────────────────────────────────────────────

export type CampaignProblem =
  | { code: "WINDOW"; }
  | { code: "NO_PRODUCTS" }
  | { code: "PRICE_NOT_BELOW_REGULAR"; productId: number }
  | { code: "OVERLAP"; productId: number; otherCampaignId: number; otherCampaignName: string };

/**
 * What stops a campaign from being published. `regular` = each product's regular price DURING the
 * campaign (a programmed price change before its start already counts). Two published campaigns
 * may not share a product at the same time: the price a visitor sees must have one answer.
 */
export function campaignProblems(
  c: Pick<CatalogCampaign, "id" | "starts_at" | "ends_at" | "prices">,
  regular: Record<number, number | null>,
  others: readonly CatalogCampaign[],
): CampaignProblem[] {
  const out: CampaignProblem[] = [];
  const s = Date.parse(c.starts_at);
  const e = Date.parse(c.ends_at);
  if (Number.isNaN(s) || Number.isNaN(e) || e <= s) out.push({ code: "WINDOW" });
  const ids = Object.keys(c.prices).map(Number);
  if (ids.length === 0) out.push({ code: "NO_PRODUCTS" });
  for (const id of ids) {
    const r = regular[id];
    if (r == null || c.prices[id] < 0 || c.prices[id] >= r) out.push({ code: "PRICE_NOT_BELOW_REGULAR", productId: id });
    for (const o of others) {
      if (o.id === c.id || o.status !== "published" || o.prices[id] == null) continue;
      const os = Date.parse(o.starts_at);
      const oe = Date.parse(o.ends_at);
      if (s < oe && os < e) out.push({ code: "OVERLAP", productId: id, otherCampaignId: o.id, otherCampaignName: o.name });
    }
  }
  return out;
}

// ── Brasília date and time in the admin forms ─────────────────────────────────
// Campaigns start and end at an HOUR, stated in Brasília time whatever the admin's own time zone.
// Brazil has had no daylight saving time since 2019: Brasília is UTC−3 all year.

const BR_OFFSET_MS = 3 * 60 * 60 * 1000;

/** "2026-12-05T00:00" (Brasília wall clock) → ISO instant, or null. */
export function brasiliaInputToIso(local: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const ms = Date.UTC(y, mo - 1, d, h, mi) + BR_OFFSET_MS;
  const back = new Date(ms - BR_OFFSET_MS);
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59) return null;
  return new Date(ms).toISOString();
}

/** ISO instant → "2026-12-05T00:00" in Brasília, for a datetime-local field. Empty when absent. */
export function isoToBrasiliaInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  return new Date(ms - BR_OFFSET_MS).toISOString().slice(0, 16);
}

/** ISO instant → "05/12/2026 às 00h00" (Brasília). */
export function formatBrasilia(iso: string | null | undefined): string {
  const v = isoToBrasiliaInput(iso);
  if (!v) return "";
  const [date, time] = v.split("T");
  const [y, m, d] = date.split("-");
  return `${d}/${m}/${y} às ${time.replace(":", "h")}`;
}
