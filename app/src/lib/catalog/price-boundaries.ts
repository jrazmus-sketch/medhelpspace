// When can a price shown on the store change? (Karina 2026-11-29: the sales page, the store and
// the checkout must show the same price at the same moment — a campaign that ended may not stay
// advertised on a cached page while the checkout already charges the regular price.)
//
// Pure and client-safe. A "boundary" is an instant at which something a visitor sees can change by
// the clock alone: a promotion or campaign starting or ending, a product's or turma's sales
// opening or closing, a programmed regular price taking effect, a launch condition opening or
// closing. Changes made by hand in the admin are not boundaries — those refresh the pages at once.

/** The first boundary strictly after `nowMs`, as an ISO string, or null when none is ahead. */
export function nextBoundary(instants: readonly (string | null | undefined)[], nowMs: number): string | null {
  let best: number | null = null;
  for (const iso of instants) {
    if (!iso) continue;
    const t = Date.parse(iso);
    if (Number.isNaN(t) || t <= nowMs) continue;
    if (best == null || t < best) best = t;
  }
  return best == null ? null : new Date(best).toISOString();
}

/** Did a boundary fall in (fromMs, toMs]? Then every cached page rendered before it is out of date. */
export function boundaryPassed(instants: readonly (string | null | undefined)[], fromMs: number, toMs: number): boolean {
  for (const iso of instants) {
    if (!iso) continue;
    const t = Date.parse(iso);
    if (!Number.isNaN(t) && t > fromMs && t <= toMs) return true;
  }
  return false;
}

/** Is a page rendered with `validUntil` out of date at `nowMs`? */
export function isPriceStale(validUntil: string | null | undefined, nowMs: number): boolean {
  if (!validUntil) return false;
  const t = Date.parse(validUntil);
  return !Number.isNaN(t) && nowMs >= t;
}

/** setTimeout cannot wait longer than 2^31 − 1 ms (about 24 days): wait in steps. */
export const MAX_TIMER_MS = 2_000_000_000;

/** Milliseconds to wait before checking again: up to the boundary (plus a small margin), never past the timer limit. */
export function waitFor(validUntil: string | null | undefined, nowMs: number, marginMs = 1500): number | null {
  if (!validUntil) return null;
  const t = Date.parse(validUntil);
  if (Number.isNaN(t)) return null;
  return Math.min(Math.max(t - nowMs + marginMs, 0), MAX_TIMER_MS);
}
