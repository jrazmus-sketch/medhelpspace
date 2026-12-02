// Pure helpers for cohort promotions ("condição especial de lançamento").
//
// No server imports on purpose: the cron routes, the storefront, client
// components and the node:test suite all need these, and the DB-backed loader
// (lib/cohort-promotions.ts) is server-only. Same split as library-filters.ts.

import { toDateKeyBR } from "@/lib/br-date";
import { UNDECIDED_COHORT } from "@/lib/magnet/links";
import type { CouponTable } from "@/lib/cohorts/funnel-config-shared";

export type ActivePromotion = {
  id: number;
  slug: string;
  /** The turma the buyer purchases (at its normal price). */
  cohortId: number;
  cohortSlug: string;
  cohortName: string;
  /** The turma the buyer is moved onto when `cohort` closes. */
  rolloverToCohortId: number;
  rolloverToCohortSlug: string;
  rolloverToCohortName: string;
  startsAt: string;
  /** EXCLUSIVE upper bound (local midnight after the last valid day). */
  endsAt: string;
  blocksCoupons: boolean;
  /** Last valid day in Brasília, "DD/MM/AAAA" — what the banner says. */
  lastDayLabel: string;
};

/** Shown wherever a coupon is refused because of the promotion. */
export const COUPON_BLOCKED_MESSAGE =
  "Durante a condição especial de lançamento, cupons não se aplicam a esta turma.";

/** True while `now` is inside [startsAt, endsAt). */
export function isPromotionOpen(
  p: { startsAt: string; endsAt: string },
  nowMs: number = Date.now(),
): boolean {
  const start = Date.parse(p.startsAt);
  const end = Date.parse(p.endsAt);
  if (Number.isNaN(start) || Number.isNaN(end)) return false;
  return nowMs >= start && nowMs < end;
}

/**
 * The last day an exclusive `endsAt` still covers, as a Brazilian calendar key.
 * 2026-10-06T03:00Z (midnight BRT) → "2026-10-05".
 */
export function lastDayKeyBR(endsAtIso: string): string {
  const end = Date.parse(endsAtIso);
  if (Number.isNaN(end)) return "";
  return toDateKeyBR(new Date(end - 1));
}

/** "2026-10-05" → "05/10/2026". */
export function formatDateKeyBR(key: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

/**
 * Turma slugs whose coupon OFFERS (drip emails, reward pages) are paused right
 * now. The undecided track counts too whenever any blocking promotion is open:
 * its all-turma FLASH5 would be refused on the promo turma, and "don't send a
 * code we then refuse at checkout" is the whole point (Karina, decision 3).
 */
export function pausedCouponCohorts(
  promotions: ActivePromotion[],
  sale?: CouponSaleState,
  /** The codes the funnels offer per turma (getFunnelConfig) — needed only for the `sale` rule. */
  offered: { welcome: CouponTable; recovery: CouponTable; flashcards?: CouponTable } = { welcome: {}, recovery: {} },
): Set<string> {
  const paused = new Set<string>();
  for (const p of promotions) {
    if (!p.blocksCoupons) continue;
    paused.add(p.cohortSlug);
    paused.add(UNDECIDED_COHORT);
  }
  // A promotional price (Black Friday) refuses every coupon NOT marked combinable
  // (coupons.combinable_with_offers — redeem_coupon raises COUPON_NOT_COMBINABLE). Each
  // turma is offered one code per table (welcome / recovery: BEMVINDO10 today), so the
  // turma's offers pause when any code it is offered would be refused. The undecided
  // track's all-turma FLASH5 pauses as soon as ANY turma is on sale — the lead may pick it.
  if (sale && sale.saleCohorts.size > 0) {
    const combinable = (code: string | undefined) => !code || sale.combinableCodes.has(code.toUpperCase());
    for (const cohort of sale.saleCohorts) {
      if (
        !combinable(offered.welcome[cohort]?.code) ||
        !combinable(offered.recovery[cohort]?.code) ||
        !combinable(offered.flashcards?.[cohort]?.code)
      ) {
        paused.add(cohort);
      }
    }
    if (
      !combinable(offered.welcome[UNDECIDED_COHORT]?.code) ||
      !combinable(offered.flashcards?.[UNDECIDED_COHORT]?.code)
    ) {
      paused.add(UNDECIDED_COHORT);
    }
  }
  return paused;
}

/** Which turmas have their promotional price in force now, and which coupons may stack on it. */
export type CouponSaleState = {
  saleCohorts: Set<string>;
  /** Upper-cased codes with combinable_with_offers = true. */
  combinableCodes: Set<string>;
};

/**
 * The coupon to OFFER a lead for this turma, or null while offers are paused.
 * `table` is getFunnelConfig().welcome / .recovery, which lists a code ONLY for the
 * turmas that coupon is valid for — so a turma without an entry is offered nothing.
 * `fallbackCohort` is kept for callers that still want another turma's entry; the
 * funnels no longer pass it (a code valid for 2027.1 is refused on any other turma).
 */
export function offeredCoupon<T>(
  table: Record<string, T>,
  cohort: string,
  paused: Set<string>,
  fallbackCohort?: string,
): T | null {
  if (table[cohort] !== undefined) return paused.has(cohort) ? null : table[cohort];
  if (fallbackCohort && table[fallbackCohort] !== undefined) {
    return paused.has(fallbackCohort) ? null : table[fallbackCohort];
  }
  return null;
}

const COUPON_VAR_RE = /\{\{\s*coupon/;

/**
 * Does this email template put the coupon in front of the reader? Checked on the
 * RESOLVED template (DB row or code default), so a template Karina edits later to
 * mention {{coupon}} is paused too, without a code change.
 */
export function templateMentionsCoupon(
  t: Partial<Record<"subject" | "kicker" | "headline" | "body_html" | "cta_label" | "cta_href", string>> | null | undefined,
): boolean {
  if (!t) return false;
  return [t.subject, t.kicker, t.headline, t.body_html, t.cta_label, t.cta_href].some(
    (s) => typeof s === "string" && COUPON_VAR_RE.test(s),
  );
}
