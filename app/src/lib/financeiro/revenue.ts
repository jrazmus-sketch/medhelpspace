import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSubscriptionsEnv } from "@/lib/pagbank/subscriptions";
import { revalidaRefundKind, type RefundKind } from "@/lib/admin/nfse-rule";

// Financeiro v3 — one list for the revenue of MedHelpSpace Revalida (orders: turmas, Revalida Plus, MedHelp 60D)
// and ClinAct (each paid invoice: first charge and every renewal), plan v3 items 4–6. READ-ONLY over orders and
// clinact_invoices: the checkout, PagBank, refunds, enrollments and access are never touched from here.
// Internal tests and R$ 0 enrollments are not sales and are left out (CLAUDE.md, Financeiro rules).

export type Product = "revalida" | "clinact";

export interface SaleRow {
  /** "revalida:<order uuid>" or "clinact:<invoice id>" — the stable key used by every Financeiro record. */
  key: string;
  product: Product;
  ref: string;
  /** Turma / product name (Revalida) or plan (ClinAct). */
  item: string;
  customerName: string;
  customerDoc: string;
  orderDate: string; // ISO
  paidAt: string | null; // ISO, payment confirmation
  baseCents: number | null;
  discountCents: number | null;
  interestCents: number | null;
  chargedCents: number;
  paymentMethod: string | null;
  installments: number | null;
  status: "paid" | "refunded";
  refund: null | {
    kind: RefundKind;
    /** When the refund / chargeback happened, from the platform's own records; null when unknown. */
    at: string | null;
    atSource: "alerta" | "auditoria" | "cobranca" | "desconhecida";
    amountCents: number | null;
    /** Refunded from the admin panel (Estornar) rather than notified by PagBank. */
    viaPlatform: boolean;
  };
  nfse: { status: string | null; number: string | null; verificacao: string | null; issuedAt: string | null; cancelledAt: string | null };
}

const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

/** Every sale, newest first (paginated past the 1000-row API cap). */
export async function loadSales(): Promise<SaleRow[]> {
  const admin = createAdminClient();
  // The JSON-path aliases in the selects defeat the typed select parser, so rows are read as plain records.
  const page = async <T,>(q: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) => {
    const out: T[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await q(from, from + 999);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as T[];
      out.push(...rows);
      if (rows.length < 1000) break;
    }
    return out;
  };

  const [orders, invoices, cohortsRes, refundAlerts, refundAudit] = await Promise.all([
    page<Record<string, unknown>>((a, b) =>
      admin
        .from("orders")
        .select(
          "id, cohort_id, amount_cents, base_amount_cents, discount_cents, interest_cents, payment_method, cc_installments, status, created_at, " +
            "charge_paid_at:pagbank_response->>paid_at, order_paid_at:pagbank_response->charges->0->>paid_at, " +
            "pb_status:pagbank_response->>status, pb_paid:pagbank_response->amount->summary->>paid, pb_refunded:pagbank_response->amount->summary->>refunded, " +
            "billing_person_type, billing_company_name, billing_cnpj, billing_first_name, billing_last_name, billing_cpf, tomador_type, tomador_name, tomador_document, " +
            "nfse_status, nfse_number, nfse_verificacao, nfse_issued_at, nfse_cancelled_at, product_snapshot",
        )
        .in("status", ["paid", "refunded"])
        .eq("internal_test", false)
        .gt("amount_cents", 0)
        .order("created_at", { ascending: false })
        .range(a, b),
    ),
    page<Record<string, unknown>>((a, b) =>
      admin
        .from("clinact_invoices")
        .select(
          "id, plan_key, occurrence, amount_cents, billed_at, paid_at, refunded_at, refunded_by, billing_name, billing_tax_id, tomador_type, tomador_name, tomador_document, " +
            "nfse_status, nfse_number, nfse_verificacao, nfse_issued_at, nfse_cancelled_at",
        )
        .eq("environment", getSubscriptionsEnv())
        .eq("internal_test", false)
        .not("paid_at", "is", null)
        .gt("amount_cents", 0)
        .order("paid_at", { ascending: false })
        .range(a, b),
    ),
    admin.from("cohorts").select("id, name"),
    page<Record<string, unknown>>((a, b) => admin.from("admin_alerts").select("context_id, created_at").eq("event_type", "refund").range(a, b)),
    page<Record<string, unknown>>((a, b) =>
      admin.from("admin_audit_log").select("details, created_at").eq("action", "order_refunded").range(a, b),
    ),
  ]);
  const cohortName = new Map((cohortsRes.data ?? []).map((c) => [c.id as number, c.name as string]));
  const alertAt = new Map(refundAlerts.map((r) => [String(r.context_id), r.created_at as string]));
  const auditAt = new Map<string, string>();
  for (const r of refundAudit) {
    const id = (r.details as { order_id?: string } | null)?.order_id;
    if (id) auditAt.set(id, r.created_at as string);
  }

  const out: SaleRow[] = [];
  for (const o of orders) {
    const id = o.id as string;
    const tomadorName = (o.tomador_name as string | null) ??
      (o.billing_person_type === "pj" ? (o.billing_company_name as string | null) : [o.billing_first_name, o.billing_last_name].filter(Boolean).join(" ")) ?? "";
    const tomadorDoc = (o.tomador_document as string | null) ?? (o.billing_person_type === "pj" ? (o.billing_cnpj as string | null) : (o.billing_cpf as string | null)) ?? "";
    const snap = o.product_snapshot as { product?: { name?: string } } | null;
    const refunded = o.status === "refunded";
    out.push({
      key: `revalida:${id}`,
      product: "revalida",
      ref: id,
      item: snap?.product?.name ?? cohortName.get(o.cohort_id as number) ?? "—",
      customerName: tomadorName || "—",
      customerDoc: tomadorDoc,
      orderDate: o.created_at as string,
      paidAt: (o.charge_paid_at as string | null) ?? (o.order_paid_at as string | null) ?? null,
      baseCents: num(o.base_amount_cents),
      discountCents: num(o.discount_cents),
      interestCents: num(o.interest_cents),
      chargedCents: o.amount_cents as number,
      paymentMethod: (o.payment_method as string | null) ?? null,
      installments: num(o.cc_installments),
      status: refunded ? "refunded" : "paid",
      refund: refunded
        ? {
            kind: revalidaRefundKind(o.pb_status as string | null, o.pb_paid as string | null, o.pb_refunded as string | null),
            at: alertAt.get(id) ?? auditAt.get(id) ?? null,
            atSource: alertAt.has(id) ? "alerta" : auditAt.has(id) ? "auditoria" : "desconhecida",
            // PagBank reports 0 / nothing for some full refunds: the charged amount is then the refunded amount.
            amountCents: num(o.pb_refunded) || (o.amount_cents as number),
            viaPlatform: auditAt.has(id),
          }
        : null,
      nfse: {
        status: (o.nfse_status as string | null) ?? null,
        number: (o.nfse_number as string | null) ?? null,
        verificacao: (o.nfse_verificacao as string | null) ?? null,
        issuedAt: (o.nfse_issued_at as string | null) ?? null,
        cancelledAt: (o.nfse_cancelled_at as string | null) ?? null,
      },
    });
  }
  for (const i of invoices) {
    const id = String(i.id);
    const refundedAt = (i.refunded_at as string | null) ?? null;
    out.push({
      key: `clinact:${id}`,
      product: "clinact",
      ref: id,
      item: `ClinAct ${i.plan_key ?? ""}${(i.occurrence as number | null) && (i.occurrence as number) > 1 ? ` (renovação ${i.occurrence})` : ""}`.trim(),
      customerName: ((i.tomador_name as string | null) ?? (i.billing_name as string | null)) || "—",
      customerDoc: ((i.tomador_document as string | null) ?? (i.billing_tax_id as string | null)) || "",
      orderDate: (i.billed_at as string | null) ?? (i.paid_at as string),
      paidAt: (i.paid_at as string | null) ?? null,
      baseCents: null,
      discountCents: null,
      interestCents: null,
      chargedCents: i.amount_cents as number,
      paymentMethod: "cartao",
      installments: 1,
      status: refundedAt ? "refunded" : "paid",
      refund: refundedAt
        ? { kind: "full", at: refundedAt, atSource: "cobranca", amountCents: i.amount_cents as number, viaPlatform: i.refunded_by != null }
        : null,
      nfse: {
        status: (i.nfse_status as string | null) ?? null,
        number: (i.nfse_number as string | null) ?? null,
        verificacao: (i.nfse_verificacao as string | null) ?? null,
        issuedAt: (i.nfse_issued_at as string | null) ?? null,
        cancelledAt: (i.nfse_cancelled_at as string | null) ?? null,
      },
    });
  }
  out.sort((a, b) => (b.paidAt ?? b.orderDate).localeCompare(a.paidAt ?? a.orderDate));
  return out;
}
