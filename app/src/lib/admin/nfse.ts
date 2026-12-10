// Shared NFS-e backlog — the single source of truth for "which sales need a nota
// issued, and which notas need cancelling or checking". Used by the admin bell
// route, the daily digest cron and the admin dashboard. The rule itself is pure and
// lives in lib/admin/nfse-rule.ts, which the fiscal screen also uses.
//
// Karina 2026-12-10: a nota is pending to issue right after the payment is
// confirmed (no wait for the 7-day guarantee). "atRisk" = pending notas whose
// payment was confirmed in an earlier month — an administrative indicator, not a
// legal deadline.
//
// Internal tests (orders/clinact_invoices.internal_test) are never a nota to issue,
// and neither is a R$ 0 "Matrícula gratuita" (100% coupon — Karina 2026-10-28).

import { createAdminClient } from "@/lib/supabase/admin";
import { getSubscriptionsEnv } from "@/lib/pagbank/subscriptions";
import {
  computeNfseBacklog,
  paidAtMs,
  revalidaRefundKind,
  reviewConcluded,
  reviewNotaState,
  REVIEW_CONCLUDED_ACTION,
  REVIEW_REOPENED_ACTION,
  type BacklogSale,
  type NfseBacklog,
  type RefundKind,
  type ReviewConclusion,
  type ReviewNotaState,
  refundedAmount,
} from "@/lib/admin/nfse-rule";

export type { NfseBacklog } from "@/lib/admin/nfse-rule";

const PAGE = 1000;

type OrderRow = {
  id: string;
  created_at: string;
  status: string;
  nfse_status: string | null;
  charge_paid_at: string | null;
  order_paid_at: string | null;
  pb_status: string | null;
  pb_paid: number | string | null;
  pb_refunded: number | string | null;
};

type InvoiceRow = {
  id: string;
  paid_at: string;
  refunded_at: string | null;
  nfse_status: string | null;
};

/** Key of a sale in the recorded fiscal checks: "revalida:<order id>" / "clinact:<invoice id>". */
export const reviewKey = (kind: "revalida" | "clinact", id: string) => `${kind}:${id}`;

/**
 * The fiscal checks recorded as concluded and not reopened since (Karina
 * 2026-12-10, point 2). They live in admin_audit_log, which keeps every record —
 * who, when and the treatment — so nothing on the sale is changed or deleted.
 */
export async function getNfseReviewConclusions(): Promise<Map<string, ReviewConclusion>> {
  const admin = createAdminClient();
  const out = new Map<string, ReviewConclusion>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("admin_audit_log")
      .select("id, action, created_at, details")
      .in("action", [REVIEW_CONCLUDED_ACTION, REVIEW_REOPENED_ACTION])
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as {
      action: string;
      created_at: string;
      details: {
        product?: string;
        order_id?: string;
        invoice_id?: string;
        refund_kind?: RefundKind;
        nota_state?: ReviewNotaState;
        refunded_amount?: number | null;
        note?: string;
      } | null;
    }[];
    for (const r of rows) {
      const d = r.details ?? {};
      const kind = d.product === "clinact" ? "clinact" : "revalida";
      const id = kind === "clinact" ? d.invoice_id : d.order_id;
      if (!id) continue;
      const key = reviewKey(kind, id);
      if (r.action === REVIEW_REOPENED_ACTION) {
        out.delete(key);
      } else if (d.refund_kind && d.nota_state) {
        out.set(key, {
          refundKind: d.refund_kind,
          notaState: d.nota_state,
          refundedAmount: typeof d.refunded_amount === "number" ? d.refunded_amount : null,
          at: r.created_at,
          note: d.note ?? "",
        });
      }
    }
    if (rows.length < PAGE) break;
  }
  return out;
}

export async function getNfseSales(): Promise<BacklogSale[]> {
  const admin = createAdminClient();

  // Only the rows that can count: a sale with no nota recorded (paid → to issue;
  // refunded → fiscal check), or a refunded sale whose nota is still issued. Paged
  // past PostgREST's 1000-row cap.
  const orders: OrderRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("orders")
      .select(
        "id, created_at, status, nfse_status, " +
          "charge_paid_at:pagbank_response->>paid_at, " +
          "order_paid_at:pagbank_response->charges->0->>paid_at, " +
          "pb_status:pagbank_response->>status, " +
          "pb_paid:pagbank_response->amount->summary->>paid, " +
          "pb_refunded:pagbank_response->amount->summary->>refunded",
      )
      .eq("internal_test", false)
      // A R$ 0 "Matrícula gratuita" never gets a zero-value NFS-e (Karina 2026-10-28).
      .gt("amount_cents", 0)
      .or("and(status.in.(paid,refunded),nfse_status.is.null),and(status.eq.refunded,nfse_status.eq.issued)")
      .order("created_at", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as unknown as OrderRow[];
    orders.push(...rows);
    if (rows.length < PAGE) break;
  }

  const invoices: InvoiceRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("clinact_invoices")
      .select("id, paid_at, refunded_at, nfse_status")
      .eq("environment", getSubscriptionsEnv())
      .eq("internal_test", false)
      .gt("amount_cents", 0)
      .or("nfse_status.is.null,and(refunded_at.not.is.null,nfse_status.eq.issued)")
      .order("paid_at", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as unknown as InvoiceRow[];
    invoices.push(...rows);
    if (rows.length < PAGE) break;
  }

  const conclusions = await getNfseReviewConclusions();
  const done = (
    key: string,
    refunded: boolean,
    nfseStatus: string | null,
    kind: RefundKind | null,
    amount: number | null,
  ) => reviewConcluded(conclusions.get(key), kind, reviewNotaState(refunded, nfseStatus, kind), amount);

  return [
    ...orders.map((o) => {
      const refunded = o.status === "refunded";
      const refundKind = refunded ? revalidaRefundKind(o.pb_status, o.pb_paid, o.pb_refunded) : null;
      return {
        paidMs: paidAtMs(o.charge_paid_at ?? o.order_paid_at, o.created_at),
        real: true,
        nfseStatus: o.nfse_status,
        refunded,
        refundKind,
        reviewDone: done(
          reviewKey("revalida", o.id),
          refunded,
          o.nfse_status,
          refundKind,
          refunded ? refundedAmount(o.pb_refunded) : null,
        ),
      };
    }),
    // A ClinAct refund (button or recorded by hand) is always the whole charge.
    ...invoices.map((i) => {
      const refunded = i.refunded_at != null;
      const refundKind = refunded ? ("full" as const) : null;
      return {
        paidMs: new Date(i.paid_at).getTime(),
        real: true,
        nfseStatus: i.nfse_status,
        refunded,
        refundKind,
        reviewDone: done(reviewKey("clinact", i.id), refunded, i.nfse_status, refundKind, null),
      };
    }),
  ];
}

export async function getNfseBacklog(): Promise<NfseBacklog> {
  return computeNfseBacklog(await getNfseSales(), Date.now());
}
