// "Verificar pagamento no PagBank" (Administração → Financeiro, Karina 2026-12-04) — the pure rules.
// No server imports, so the tests exercise exactly what the route runs.
//
// The button does, for ONE pending order and on demand, what the 06h recovery (cron reconcile-pix) does for every
// pending order: it asks PagBank about that order's own transaction and, only when PagBank says PAID for the order's
// exact amount, hands it to finalizePaidOrder — the regular purchase flow (order, enrollment, access, e-mail, admin
// notification, Meta purchase, nota backlog), idempotent and race-safe. Nothing here charges, refunds or creates.
import type { PagBankCharge, PagBankOrder } from "./types";

/** What the screen tells the admin. One message per kind (locale keys billing.verifyResult.<kind>). */
export type VerifyOutcome =
  | { kind: "released" } //            PagBank confirmed; this click released the access
  | { kind: "already_paid" } //        the order was already paid (another path got there first)
  | { kind: "not_pending" } //         the order is not pending (refunded, declined, cancelled…) — nothing done
  | { kind: "no_transaction" } //      the order never reached PagBank (no transaction id to consult)
  | { kind: "waiting" } //             PagBank has no payment yet
  | { kind: "not_paid"; pagbankStatus: string } // PagBank settled it as not paid (declined / canceled)
  | { kind: "transaction_mismatch" } // the transaction PagBank returned is not this order's
  | { kind: "amount_mismatch"; paidCents: number | null; expectedCents: number }
  | { kind: "duplicate_payment" } //   paid, but the buyer had already paid this turma — admins told to refund
  | { kind: "held" } //                paid, but the access could not be released (alert sent; needs a decision)
  | { kind: "pagbank_error" }; //      PagBank could not be reached / answered with an error

export interface VerifyOrderRow {
  id: string;
  status: string;
  payment_method: string;
  amount_cents: number;
  pagbank_order_id: string | null;
  pagbank_charge_id: string | null;
}

/** Which PagBank resource identifies this order's transaction, or null when it never reached PagBank. */
export function transactionToConsult(
  order: VerifyOrderRow,
): { type: "order"; id: string } | { type: "charge"; id: string } | null {
  if (order.payment_method === "pix") {
    return order.pagbank_order_id?.startsWith("ORDE_") ? { type: "order", id: order.pagbank_order_id } : null;
  }
  return order.pagbank_charge_id?.startsWith("CHAR_") ? { type: "charge", id: order.pagbank_charge_id } : null;
}

/** The settled charge to finalize, from what PagBank returned (a Pix order's charges, or the card charge itself). */
export function paidChargeFrom(
  source: { type: "order"; order: PagBankOrder } | { type: "charge"; charge: PagBankCharge },
): PagBankCharge | null {
  if (source.type === "order") return source.order.charges?.find((c) => c.status === "PAID") ?? null;
  return source.charge.status === "PAID" ? source.charge : null;
}

/** The status PagBank reports when nothing is paid (shown and audited). */
export function unpaidStatusFrom(
  source: { type: "order"; order: PagBankOrder } | { type: "charge"; charge: PagBankCharge },
): string {
  if (source.type === "order") {
    const c = source.order.charges ?? [];
    return c.length ? String(c[c.length - 1].status) : "WAITING";
  }
  return String(source.charge.status);
}

/**
 * Checks the transaction and the amount BEFORE anything is released (Karina: "conferência da transação e do valor
 * correspondente ao pedido"). The transaction must carry this order's id as its reference (when PagBank returns one)
 * and the settled value must equal the order's amount in cents.
 */
export function checkSettlement(
  order: Pick<VerifyOrderRow, "id" | "amount_cents">,
  references: (string | null | undefined)[],
  paid: PagBankCharge,
): VerifyOutcome | null {
  const refs = references.filter((r): r is string => typeof r === "string" && r.length > 0);
  if (refs.some((r) => r !== order.id)) return { kind: "transaction_mismatch" };
  const paidCents = typeof paid.amount?.value === "number" ? paid.amount.value : null;
  if (paidCents !== order.amount_cents) {
    return { kind: "amount_mismatch", paidCents, expectedCents: order.amount_cents };
  }
  return null;
}

/** What happened, read back from the database after finalizePaidOrder ran (its return value alone cannot tell). */
export function outcomeAfterFinalize(args: {
  wonRace: boolean;
  statusAfter: string | null;
  otherPaidOrderForTurma: boolean;
}): VerifyOutcome {
  if (args.statusAfter !== "paid") return { kind: "held" };
  if (args.otherPaidOrderForTurma) return { kind: "duplicate_payment" };
  return args.wonRace ? { kind: "released" } : { kind: "already_paid" };
}

/** Outcomes that changed something on the order (the screen reloads the list after them). */
export function outcomeChangedOrder(o: VerifyOutcome): boolean {
  return o.kind === "released" || o.kind === "already_paid" || o.kind === "duplicate_payment";
}
