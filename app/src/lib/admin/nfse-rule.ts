// The NFS-e issuing rule — pure, shared by the fiscal screen (/admin/notas-fiscais),
// the admin bell and the daily digest (lib/admin/nfse.ts) and the admin dashboard
// (lib/admin/dashboard-stats.ts), so the four always show the same numbers.
//
// Karina 2026-12-10 (adjustments A–E): a paid sale's NFS-e is pending to issue
// RIGHT AFTER the payment is confirmed — no wait for the satisfaction guarantee.
// The guarantee date ("Em garantia até DD/MM/AAAA") stays on the screen ONLY as
// administrative follow-up; it never delays issuing and never changes the
// student's rights. Issuing and cancelling stay MANUAL on the Emissor Nacional.
//
// - Revalida: the guarantee starts at the payment confirmation AND the access
//   release — the later of the two (a payment found by the daily reconcile or
//   released by "Verificar pagamento" grants access hours after PagBank's paid_at).
// - ClinAct: the guarantee is the first charge's only; a renewal is not a new
//   purchase (unchanged).
// - A FULL refund of a sale whose nota is active → "NFS-e a cancelar".
//   A partial refund or a chargeback is NEVER presumed to cancel the whole nota →
//   "NFS-e a conferir".
// - A pending nota whose payment was confirmed in an earlier month (Brasília) is
//   flagged "de mês anterior": an administrative indicator, not a legal deadline.
// - Internal tests and R$ 0 enrollments are never a nota (unchanged).
//
// Karina 2026-12-10 (before publication, points 1 and 2):
// - A sale refunded BEFORE its nota was recorded also goes to "NFS-e a conferir"
//   until the fiscal situation is analysed and resolved — never presumed exempt.
// - "NFS-e a conferir" ends when the check is recorded as concluded (who, when and
//   the treatment, in admin_audit_log — no row is changed or deleted) or when the
//   situation changes on its own (the nota is registered or cancelled). A recorded
//   conclusion holds only for the situation it was made for: if the refund kind or
//   the nota's state changes afterwards, the sale is back in "a conferir".
// - Nothing here cancels a nota or changes a financial or fiscal rule.

import { toDateKeyBR } from "@/lib/br-date";

export const GUARANTEE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type RefundKind = "full" | "partial" | "chargeback";

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : t;
};

/** When the payment was confirmed: PagBank's paid_at, else the order's creation. */
export function paidAtMs(paidAt: string | null | undefined, createdAt: string): number {
  return ms(paidAt) ?? new Date(createdAt).getTime();
}

/**
 * Start of the satisfaction guarantee: the later of the payment confirmation and
 * the access release (Revalida membership `joined_at`); the payment alone when the
 * access time is unknown (ClinAct, a refunded order whose membership was revoked).
 */
export function guaranteeStartMs(
  paidAt: string | null | undefined,
  createdAt: string,
  accessAt?: string | null,
): number {
  const paid = paidAtMs(paidAt, createdAt);
  const access = ms(accessAt);
  return access != null && access > paid ? access : paid;
}

/** Last day of the guarantee period (administrative follow-up only). */
export function guaranteeEndMs(startMs: number): number {
  return startMs + GUARANTEE_DAYS * DAY_MS;
}

/**
 * What kind of refund a refunded Revalida order was, from the stored PagBank
 * charge. A chargeback and a partial refund are told apart from a full refund so
 * neither is treated as cancelling the whole nota. The admin "Estornar" route
 * always refunds the full amount.
 */
export function revalidaRefundKind(
  pagbankStatus: string | null | undefined,
  summaryPaid: number | string | null | undefined,
  summaryRefunded: number | string | null | undefined,
): RefundKind {
  if (pagbankStatus === "CHARGEBACK") return "chargeback";
  const paid = Number(summaryPaid);
  const refunded = Number(summaryRefunded);
  if (Number.isFinite(paid) && Number.isFinite(refunded) && refunded > 0 && refunded < paid) {
    return "partial";
  }
  return "full";
}

/** Audit-log actions that record (and reopen) a concluded fiscal check. */
export const REVIEW_CONCLUDED_ACTION = "nfse_review_concluded";
export const REVIEW_REOPENED_ACTION = "nfse_review_reopened";

/** The nota's state when a fiscal check is needed: none recorded, or still issued. */
export type ReviewNotaState = "none" | "issued";

/** A concluded fiscal check, as recorded. */
export type ReviewConclusion = {
  refundKind: RefundKind;
  notaState: ReviewNotaState;
  /** The amount refunded when the check was concluded (PagBank summary); null when not reported. */
  refundedAmount: number | null;
  at: string;
  note: string;
};

/**
 * Whether a sale needs a fiscal check ("NFS-e a conferir") and on which nota state:
 * refunded before any nota was recorded ("none"), or a partial refund / chargeback
 * whose nota is still issued ("issued"). A full refund with an issued nota is
 * "NFS-e a cancelar", not this. Null when no check is needed.
 */
export function reviewNotaState(
  refunded: boolean,
  nfseStatus: string | null,
  refundKind: RefundKind | null,
): ReviewNotaState | null {
  if (!refunded) return null;
  if (nfseStatus == null) return "none";
  if (nfseStatus === "issued" && refundKind !== "full") return "issued";
  return null;
}

/**
 * The amount refunded so far, as PagBank's summary reports it (Revalida). Null when it
 * is not reported (ClinAct, or a sale without the summary). A further refund changes it.
 */
export function refundedAmount(summaryRefunded: number | string | null | undefined): number | null {
  if (summaryRefunded == null || summaryRefunded === "") return null;
  const n = Number(summaryRefunded);
  return Number.isFinite(n) ? n : null;
}

/**
 * A recorded conclusion counts only for the same refund kind, nota state AND refunded
 * amount, so a later refund (another partial refund, a full refund, a chargeback) or a
 * nota change brings the sale back to "NFS-e a conferir" (Karina 2026-12-10: new
 * financial events are never hidden by an earlier conclusion).
 */
export function reviewConcluded(
  conclusion: Pick<ReviewConclusion, "refundKind" | "notaState" | "refundedAmount"> | null | undefined,
  refundKind: RefundKind | null,
  notaState: ReviewNotaState | null,
  refunded: number | null,
): boolean {
  return (
    conclusion != null &&
    notaState != null &&
    conclusion.refundKind === refundKind &&
    conclusion.notaState === notaState &&
    (conclusion.refundedAmount ?? null) === (refunded ?? null)
  );
}

/** Brasília calendar month as a comparable number (year * 12 + month). */
export function monthIndexBR(atMs: number): number {
  const key = toDateKeyBR(new Date(atMs));
  return Number(key.slice(0, 4)) * 12 + (Number(key.slice(5, 7)) - 1);
}

export type BacklogSale = {
  /** Payment confirmation time (ms). */
  paidMs: number;
  /** Not an internal test and not a R$ 0 enrollment. */
  real: boolean;
  nfseStatus: string | null;
  refunded: boolean;
  refundKind: RefundKind | null;
  /** The fiscal check was recorded as concluded for the current situation. */
  reviewDone?: boolean;
};

export type NfseBacklog = {
  /** Paid, not refunded, nota not recorded — pending to issue right away. */
  ready: number;
  /** Of `ready`, the ones whose payment was confirmed in an earlier month. */
  atRisk: number;
  /** Age in days of the oldest pending nota. */
  oldestDays: number | null;
  /** Fully refunded with an active nota — cancel it on the Emissor Nacional. */
  toCancel: number;
  /**
   * Fiscal check pending: a partial refund or chargeback with an active nota, or a
   * sale refunded before its nota — until the check is recorded as concluded.
   */
  toReview: number;
};

export function computeNfseBacklog(sales: BacklogSale[], nowMs: number): NfseBacklog {
  const nowMonth = monthIndexBR(nowMs);
  let ready = 0, atRisk = 0, toCancel = 0, toReview = 0, oldestMs = -1;
  for (const s of sales) {
    if (!s.real) continue;
    if (!s.refunded) {
      if (s.nfseStatus != null) continue;
      ready += 1;
      if (monthIndexBR(s.paidMs) < nowMonth) atRisk += 1;
      oldestMs = Math.max(oldestMs, nowMs - s.paidMs);
    } else if (s.nfseStatus === "issued" && s.refundKind === "full") {
      toCancel += 1;
    } else if (reviewNotaState(true, s.nfseStatus, s.refundKind) && !s.reviewDone) {
      toReview += 1;
    }
  }
  return {
    ready,
    atRisk,
    oldestDays: ready > 0 ? Math.max(0, Math.floor(oldestMs / DAY_MS)) : null,
    toCancel,
    toReview,
  };
}
