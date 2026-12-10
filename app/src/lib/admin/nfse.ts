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
  type BacklogSale,
  type NfseBacklog,
} from "@/lib/admin/nfse-rule";

export type { NfseBacklog } from "@/lib/admin/nfse-rule";

const PAGE = 1000;

type OrderRow = {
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
  paid_at: string;
  refunded_at: string | null;
  nfse_status: string | null;
};

export async function getNfseSales(): Promise<BacklogSale[]> {
  const admin = createAdminClient();

  // Only the rows that can count: a paid sale with no nota recorded, or a refunded
  // sale whose nota is still issued. Paged past PostgREST's 1000-row cap.
  const orders: OrderRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("orders")
      .select(
        "created_at, status, nfse_status, " +
          "charge_paid_at:pagbank_response->>paid_at, " +
          "order_paid_at:pagbank_response->charges->0->>paid_at, " +
          "pb_status:pagbank_response->>status, " +
          "pb_paid:pagbank_response->amount->summary->>paid, " +
          "pb_refunded:pagbank_response->amount->summary->>refunded",
      )
      .eq("internal_test", false)
      // A R$ 0 "Matrícula gratuita" never gets a zero-value NFS-e (Karina 2026-10-28).
      .gt("amount_cents", 0)
      .or("and(status.eq.paid,nfse_status.is.null),and(status.eq.refunded,nfse_status.eq.issued)")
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
      .select("paid_at, refunded_at, nfse_status")
      .eq("environment", getSubscriptionsEnv())
      .eq("internal_test", false)
      .gt("amount_cents", 0)
      .or("and(refunded_at.is.null,nfse_status.is.null),and(refunded_at.not.is.null,nfse_status.eq.issued)")
      .order("paid_at", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as unknown as InvoiceRow[];
    invoices.push(...rows);
    if (rows.length < PAGE) break;
  }

  return [
    ...orders.map((o) => {
      const refunded = o.status === "refunded";
      return {
        paidMs: paidAtMs(o.charge_paid_at ?? o.order_paid_at, o.created_at),
        real: true,
        nfseStatus: o.nfse_status,
        refunded,
        refundKind: refunded ? revalidaRefundKind(o.pb_status, o.pb_paid, o.pb_refunded) : null,
      };
    }),
    // A ClinAct refund (button or recorded by hand) is always the whole charge.
    ...invoices.map((i) => ({
      paidMs: new Date(i.paid_at).getTime(),
      real: true,
      nfseStatus: i.nfse_status,
      refunded: i.refunded_at != null,
      refundKind: i.refunded_at != null ? ("full" as const) : null,
    })),
  ];
}

export async function getNfseBacklog(): Promise<NfseBacklog> {
  return computeNfseBacklog(await getNfseSales(), Date.now());
}
