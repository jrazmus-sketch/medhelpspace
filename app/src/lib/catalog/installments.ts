import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { USE_MOCK_DATA } from "@/lib/mock-data";
import { getInstallmentOptions } from "@/lib/pagbank/api";
import {
  PAY_TEXT_KEYS, payTemplatesFrom, quoteIsFresh, quoteKey, quoteRowsFromLadder,
  type LadderPlan, type PayTemplates, type QuoteLookup, type QuoteValue,
} from "./installments-shared";

// The instalment values the STORE shows (installment_quotes): PagBank's own answer for an amount,
// asked with getInstallmentOptions() — the function the checkout uses — and kept for QUOTE_TTL_MS.
// Service role only. A page is never held up by PagBank: the call has a short limit, a failure
// falls back to the last stored answer, and with no answer at all the card leads with the price.

export type StoredQuote = QuoteValue & { amountCents: number; installments: number; fetchedAt: string };

const PAGBANK_LIMIT_MS = 4000;
// After a failed call, do not ask again for the same amount for a while (per server instance).
const RETRY_AFTER_MS = 5 * 60 * 1000;
const failedAt = new Map<number, number>();

function withLimit<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("PagBank fee simulation timed out")), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

/** Store a ladder PagBank answered for `amountCents` (no card BIN: the standard ladder). Never throws. */
export async function storeLadder(amountCents: number, plans: readonly LadderPlan[], nowMs: number = Date.now()): Promise<StoredQuote[]> {
  if (USE_MOCK_DATA || !Number.isInteger(amountCents) || amountCents <= 0) return [];
  const rows = quoteRowsFromLadder(amountCents, plans, new Date(nowMs).toISOString());
  if (rows.length === 0) return [];
  try {
    const { error } = await createAdminClient().from("installment_quotes").upsert(rows, { onConflict: "amount_cents,installments" });
    if (error) console.error("installment_quotes: could not store", amountCents, error.message);
  } catch (e) {
    console.error("installment_quotes: could not store", amountCents, e);
  }
  return rows.map((r) => ({ amountCents: r.amount_cents, installments: r.installments, installmentCents: r.installment_cents, totalCents: r.total_cents, fetchedAt: r.fetched_at }));
}

/** Ask PagBank now for one amount and store the answer. Null when PagBank did not answer. */
async function fetchLadder(amountCents: number, nowMs: number): Promise<StoredQuote[] | null> {
  try {
    const plans = await withLimit(getInstallmentOptions(amountCents), PAGBANK_LIMIT_MS);
    if (plans.length === 0) throw new Error("empty ladder");
    failedAt.delete(amountCents);
    return await storeLadder(amountCents, plans, nowMs);
  } catch (e) {
    failedAt.set(amountCents, nowMs);
    console.error("installment quote: PagBank did not answer for", amountCents, e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * The stored quotes for these (amount, instalments), asking PagBank first for the ones missing or
 * older than the TTL (`force` = ask for all). `ask: false` only reads what is stored.
 * Never throws: on any failure the answer is whatever is known, possibly nothing.
 */
export async function loadQuotes(
  needs: readonly { amountCents: number; installments: number }[],
  opts: { ask?: boolean; force?: boolean } = {},
): Promise<Map<string, StoredQuote>> {
  const out = new Map<string, StoredQuote>();
  if (USE_MOCK_DATA || needs.length === 0) return out;
  const nowMs = Date.now();
  const amounts = [...new Set(needs.map((n) => n.amountCents))];
  try {
    const { data, error } = await createAdminClient()
      .from("installment_quotes")
      .select("amount_cents, installments, installment_cents, total_cents, fetched_at")
      .in("amount_cents", amounts);
    if (error) throw error;
    for (const r of data ?? []) {
      const q: StoredQuote = {
        amountCents: Number(r.amount_cents), installments: Number(r.installments),
        installmentCents: Number(r.installment_cents), totalCents: Number(r.total_cents), fetchedAt: String(r.fetched_at),
      };
      out.set(quoteKey(q.amountCents, q.installments), q);
    }
  } catch (e) {
    console.error("installment_quotes: could not read", e);
    // Without the cache there is nothing to compare against: do not hammer PagBank from a page render.
    if (!opts.force) return out;
  }
  if (opts.ask === false) return out;

  const due = amounts.filter((a) => {
    if (opts.force) return true;
    const wanted = needs.filter((n) => n.amountCents === a);
    const stale = wanted.some((n) => !quoteIsFresh(out.get(quoteKey(a, n.installments))?.fetchedAt, nowMs));
    if (!stale) return false;
    const failed = failedAt.get(a);
    return failed == null || nowMs - failed >= RETRY_AFTER_MS;
  });
  const fresh = await Promise.all(due.map((a) => fetchLadder(a, nowMs)));
  for (const list of fresh) for (const q of list ?? []) out.set(quoteKey(q.amountCents, q.installments), q);
  return out;
}

export function lookupOf(quotes: Map<string, StoredQuote>): QuoteLookup {
  return (amountCents, installments) => quotes.get(quoteKey(amountCents, installments)) ?? null;
}

/** The site-wide payment texts (site_content pricing.pay.*); the built-in ones when unset or unreadable. */
export async function loadPayTemplates(overlay?: Readonly<Record<string, string>> | null): Promise<PayTemplates> {
  if (USE_MOCK_DATA) return payTemplatesFrom({});
  try {
    const { data, error } = await createAdminClient().from("site_content").select("key, value").in("key", Object.values(PAY_TEXT_KEYS));
    if (error) throw error;
    const byKey = new Map((data ?? []).map((r) => [String(r.key), r.value as string | null]));
    // The staff preview with drafts only: drafted payment texts over the published ones.
    for (const key of Object.values(PAY_TEXT_KEYS)) if (overlay && key in overlay) byKey.set(key, overlay[key]);
    return payTemplatesFrom({
      headline: byKey.get(PAY_TEXT_KEYS.headline),
      below: byKey.get(PAY_TEXT_KEYS.below),
      total: byKey.has(PAY_TEXT_KEYS.total) ? (byKey.get(PAY_TEXT_KEYS.total) ?? "") : undefined,
    });
  } catch (e) {
    console.error("payment texts: could not read", e);
    return payTemplatesFrom({});
  }
}
