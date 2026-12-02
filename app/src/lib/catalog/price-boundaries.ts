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

// ── A change announced for an instant, applied by an operation (a launch) ───────────────────────
// Prices and windows change by the clock; texts, benefit lists and coupons do not. When ALL of them
// must change together at one instant (launch of 05/12/2026, Karina's item 12), nothing is left to
// the clock: one database operation applies everything at that instant, and the pages are told
// twice — BEFORE, that a change is expected then (site_settings.storefront_change_expected_at), so
// every cached or open page comes back at the instant; AFTER, that it is in
// (site_settings.storefront_refresh_request, a token the operation rewrites as its last statement).

/** How often a page comes back while the announced change is late. */
export const EXPECTED_CHANGE_POLL_MS = 15_000;
/** After this long the announcement is ignored: a forgotten setting must not keep the pages busy.
 *  62 min = the scheduled launch's whole attempt window (00h00–00h59, launch_0512_scheduled_tick) plus
 *  the commit of its last attempt: a page left open across midnight shows a launch that went in on the
 *  59th minute within 15 s, without a reload (Karina 2026-12-01). */
export const EXPECTED_CHANGE_MAX_LATE_MS = 62 * 60 * 1000;

/**
 * The boundary an announced change gives a page rendered at `nowMs`: the instant itself while it is
 * ahead; once it has passed and the announcement is still there (the operation has not run yet), a
 * short while from now — the page asks again until the change is in. Null with no (valid)
 * announcement, or one that is too old to be believed.
 */
export function expectedChangeBoundary(
  expectedAt: string | null | undefined,
  nowMs: number,
  pollMs: number = EXPECTED_CHANGE_POLL_MS,
  maxLateMs: number = EXPECTED_CHANGE_MAX_LATE_MS,
): string | null {
  if (!expectedAt) return null;
  const t = Date.parse(expectedAt);
  if (Number.isNaN(t)) return null;
  if (t > nowMs) return new Date(t).toISOString();
  if (nowMs - t > maxLateMs) return null;
  return new Date(nowMs + pollMs).toISOString();
}

/**
 * Is the announced change late right now (its instant passed, the announcement still there)? While
 * it is, the cached pages are rebuilt at most once per `pollMs / 2` so each open page gets a copy
 * with a later boundary and keeps asking.
 */
export function expectedChangeLate(
  expectedAt: string | null | undefined,
  sinceMs: number,
  nowMs: number,
  pollMs: number = EXPECTED_CHANGE_POLL_MS,
  maxLateMs: number = EXPECTED_CHANGE_MAX_LATE_MS,
): boolean {
  if (!expectedAt) return false;
  const t = Date.parse(expectedAt);
  if (Number.isNaN(t) || t > nowMs || nowMs - t > maxLateMs) return false;
  return Number.isNaN(sinceMs) || nowMs - sinceMs >= pollMs / 2;
}

/**
 * Did an operation ask for the pages to be rebuilt since the last time they were? The request is a
 * token, not an instant: it becomes visible only when the operation's transaction commits, so no
 * clock comparison can miss it.
 */
export function refreshRequested(request: string | null | undefined, done: string | null | undefined): boolean {
  const r = (request ?? "").trim();
  return r !== "" && r !== (done ?? "").trim();
}
