import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSubscriptionsEnv } from "@/lib/pagbank/subscriptions";
import {
  guaranteeEndMs,
  guaranteeStartMs,
  monthIndexBR,
  paidAtMs,
  revalidaRefundKind,
  reviewConcluded,
  reviewNotaState,
  type RefundKind,
  refundedAmount,
} from "@/lib/admin/nfse-rule";
import { getNfseReviewConclusions, reviewKey } from "@/lib/admin/nfse";
import { NotasFiscaisClient, type FiscalRow, type Situation } from "./notas-fiscais-client";

export const metadata = { title: "Notas Fiscais" };

// The NFS-e is pending to issue right after the payment is confirmed (Karina
// 2026-12-10). The 7-day guarantee ("Em garantia até DD/MM/AAAA") is shown ONLY as
// administrative follow-up, for a Revalida order and a ClinAct FIRST charge (a
// renewal is not a new purchase). The rule is shared with the bell, the daily
// digest and the dashboard: lib/admin/nfse-rule.ts.

// Links from the bell / dashboard open the matching filter.
const SITUATION_PARAM: Record<string, Situation> = {
  "a-cancelar": "toCancel",
  "a-conferir": "toReview",
};

// One fiscal screen for every product (Karina 2026-10-27): Revalida orders and
// each paid ClinAct invoice (first charge and every renewal) become rows of the
// same shape. Issuing stays MANUAL on the national Emissor; this page only
// shows the data to copy and records what was done there.
//
// internal_test rows (every record before 28/10/2026 — MedHelpSpace had made no
// sale yet — and any later test marked by hand) are history, not sales: the
// client lists them only under "Testes internos".

interface TomadorColumns {
  tomador_type: "aluno" | "pf" | "pj" | null;
  tomador_name: string | null;
  tomador_document: string | null;
  tomador_email: string | null;
  tomador_phone: string | null;
  tomador_cep: string | null;
  tomador_street: string | null;
  tomador_number: string | null;
  tomador_complement: string | null;
  tomador_neighborhood: string | null;
  tomador_city: string | null;
  tomador_state: string | null;
}

const TOMADOR_SELECT =
  "tomador_type, tomador_name, tomador_document, tomador_email, tomador_phone, tomador_cep, " +
  "tomador_street, tomador_number, tomador_complement, tomador_neighborhood, tomador_city, tomador_state";

/** The tomador chosen in "Dados para a nota fiscal", or null on a legacy row. */
function storedTomador(r: TomadorColumns): FiscalRow["tomador"] {
  if (!r.tomador_type) return null;
  return {
    type: r.tomador_type,
    name: r.tomador_name ?? "",
    doc: r.tomador_document ?? "",
    email: r.tomador_email ?? "",
    phone: r.tomador_phone ?? "",
    cep: r.tomador_cep ?? "",
    address: [r.tomador_street, r.tomador_number].filter(Boolean).join(", "),
    complement: r.tomador_complement ?? "",
    neighborhood: r.tomador_neighborhood ?? "",
    cityState: [r.tomador_city, r.tomador_state].filter(Boolean).join(" - "),
  };
}

interface RawOrder extends TomadorColumns {
  id: string;
  user_id: string;
  cohort_id: number;
  amount_cents: number;
  base_amount_cents: number | null;
  discount_cents: number | null;
  interest_cents: number | null;
  payment_method: string;
  cc_installments: number | null;
  status: string;
  created_at: string;
  // Payment time from the stored PagBank snapshot: a charge carries `paid_at`
  // at the top level; an order snapshot (card checkout) under `charges[0]`.
  charge_paid_at: string | null;
  order_paid_at: string | null;
  // The stored PagBank charge tells a chargeback / partial refund from a full one.
  pb_status: string | null;
  pb_paid: number | string | null;
  pb_refunded: number | string | null;
  billing_person_type: string | null;
  billing_company_name: string | null;
  billing_cnpj: string | null;
  billing_company_email: string | null;
  billing_first_name: string | null;
  billing_last_name: string | null;
  billing_cpf: string | null;
  billing_cep: string | null;
  billing_address: string | null;
  billing_number: string | null;
  billing_neighborhood: string | null;
  billing_city: string | null;
  billing_state: string | null;
  billing_phone: string | null;
  nfse_status: string | null;
  nfse_number: string | null;
  nfse_verificacao: string | null;
  nfse_issued_at: string | null;
  nfse_cancelled_at: string | null;
  internal_test: boolean;
}

interface RawInvoice extends TomadorColumns {
  id: string;
  user_id: string;
  plan_key: "mensal" | "anual";
  occurrence: number;
  amount_cents: number;
  billed_at: string;
  paid_at: string;
  period_start: string;
  period_end: string;
  billing_name: string | null;
  billing_tax_id: string | null;
  billing_phone: string | null;
  refunded_at: string | null;
  refunded_by: string | null;
  refund_id: string | null;
  nfse_status: string | null;
  nfse_number: string | null;
  nfse_verificacao: string | null;
  nfse_issued_at: string | null;
  nfse_cancelled_at: string | null;
  internal_test: boolean;
}

export default async function NotasFiscaisPage({
  searchParams,
}: {
  searchParams: Promise<{ situacao?: string }>;
}) {
  // Role gate: this page exposes buyer fiscal PII (CPF, CNPJ, address), so
  // restrict to billing roles even though the layout already blocks members.
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const admin = createAdminClient();

  const { data: me } = await admin
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (!me || !["super_admin", "billing_admin"].includes(me.role as string)) {
    redirect("/admin");
  }

  // Paid AND refunded orders: a refunded sale stays visible ("Reembolsada"),
  // and one whose nota was already issued is the one that needs cancelling.
  const [{ data: ordersData }, { data: invoicesData }, { data: profiles }, { data: cohorts }] =
    await Promise.all([
      admin
        .from("orders")
        .select(
          "id, user_id, cohort_id, amount_cents, base_amount_cents, discount_cents, " +
            "interest_cents, payment_method, cc_installments, status, created_at, " +
            "charge_paid_at:pagbank_response->>paid_at, " +
            "order_paid_at:pagbank_response->charges->0->>paid_at, " +
            "pb_status:pagbank_response->>status, " +
            "pb_paid:pagbank_response->amount->summary->>paid, " +
            "pb_refunded:pagbank_response->amount->summary->>refunded, " +
            "billing_person_type, billing_company_name, billing_cnpj, billing_company_email, " +
            "billing_first_name, billing_last_name, billing_cpf, billing_cep, " +
            "billing_address, billing_number, billing_neighborhood, billing_city, " +
            "billing_state, billing_phone, " +
            "nfse_status, nfse_number, nfse_verificacao, nfse_issued_at, nfse_cancelled_at, internal_test, " +
            TOMADOR_SELECT,
        )
        .in("status", ["paid", "refunded"])
        .order("created_at", { ascending: false })
        .limit(1000),
      admin
        .from("clinact_invoices")
        .select(
          "id, user_id, plan_key, occurrence, amount_cents, billed_at, paid_at, " +
            "period_start, period_end, billing_name, billing_tax_id, billing_phone, refunded_at, refunded_by, refund_id, " +
            "nfse_status, nfse_number, nfse_verificacao, nfse_issued_at, nfse_cancelled_at, " +
            "internal_test, " +
            TOMADOR_SELECT,
        )
        // Sandbox invoices never need a nota.
        .eq("environment", getSubscriptionsEnv())
        .order("paid_at", { ascending: false })
        .limit(1000),
      admin.from("profiles").select("id, email, display_name"),
      admin.from("cohorts").select("id, name"),
    ]);
  const orders = (ordersData ?? []) as unknown as RawOrder[];
  const invoices = (invoicesData ?? []) as unknown as RawInvoice[];

  // When the access was released: the membership the order granted (joined_at).
  // A refunded order's membership was revoked — its guarantee is not shown anyway.
  const accessAt = new Map<string, string>();
  const paidIds = orders.filter((o) => o.status === "paid").map((o) => o.id);
  for (let i = 0; i < paidIds.length; i += 200) {
    const { data: ms } = await admin
      .from("user_cohort_memberships")
      .select("source_order_id, joined_at")
      .in("source_order_id", paidIds.slice(i, i + 200));
    for (const m of (ms ?? []) as { source_order_id: string; joined_at: string | null }[]) {
      if (m.joined_at) accessAt.set(m.source_order_id, m.joined_at);
    }
  }

  // Fiscal checks recorded as concluded (Karina 2026-12-10, point 2). One counts
  // only for the situation it was made for — the same rule the alerts use.
  const conclusions = await getNfseReviewConclusions();
  const reviewFor = (
    kind: "revalida" | "clinact",
    id: string,
    refunded: boolean,
    nfseStatus: string | null,
    refundKind: RefundKind | null,
    amount: number | null,
  ): FiscalRow["review"] => {
    const c = conclusions.get(reviewKey(kind, id));
    return reviewConcluded(c, refundKind, reviewNotaState(refunded, nfseStatus, refundKind), amount) && c
      ? { at: c.at, note: c.note }
      : null;
  };

  const profileMap = new Map(
    (profiles ?? []).map((p) => [
      p.id as string,
      { email: p.email as string, name: p.display_name as string | null },
    ]),
  );
  const cohortMap = new Map(
    (cohorts ?? []).map((c) => [c.id as number, c.name as string]),
  );

  // eslint-disable-next-line react-hooks/purity -- server component, one render per request
  const now = Date.now();
  const nowMonth = monthIndexBR(now);

  const orderRows: FiscalRow[] = orders.map((o) => {
    const account = profileMap.get(o.user_id);
    const isPj = o.billing_person_type === "pj";
    const studentName = `${o.billing_first_name ?? ""} ${o.billing_last_name ?? ""}`.trim();
    const original = o.base_amount_cents ?? o.amount_cents;
    const discount = o.discount_cents ?? 0;
    const paidAt = o.charge_paid_at ?? o.order_paid_at ?? null;
    // Guarantee from the payment confirmation AND the access release, never the
    // order's creation (a Pix can be paid days later).
    const eligibleMs = guaranteeEndMs(guaranteeStartMs(paidAt, o.created_at, accessAt.get(o.id)));
    const refunded = o.status === "refunded";
    const refundKind = refunded ? revalidaRefundKind(o.pb_status, o.pb_paid, o.pb_refunded) : null;
    return {
      kind: "revalida",
      id: o.id,
      userId: o.user_id,
      product: `Turma ${cohortMap.get(o.cohort_id) ?? "—"}`,
      descriptionTarget: cohortMap.get(o.cohort_id) ?? "—",
      planKey: null,
      occurrence: null,
      periodStart: null,
      periodEnd: null,
      saleDate: o.created_at,
      paidAt,
      paymentMethod: o.payment_method,
      installments: o.cc_installments,
      refunded,
      refund: null,
      refundKind,
      review: reviewFor(
        "revalida",
        o.id,
        refunded,
        o.nfse_status,
        refundKind,
        refunded ? refundedAmount(o.pb_refunded) : null,
      ),
      previousMonth: monthIndexBR(paidAtMs(paidAt, o.created_at)) < nowMonth,
      originalCents: original,
      discountCents: discount,
      // Orders from before coupons/interest were tracked have no base — then
      // the charged amount IS the original price and nothing was added.
      surchargeCents: o.interest_cents ?? 0,
      totalCents: o.amount_cents,
      // The tomador chosen in "Dados para a nota fiscal" (orders from 28/10/2026).
      // Before that block, Pessoa Física = the student was the tomador.
      tomador: storedTomador(o) ?? {
        type: isPj ? "pj" : "aluno",
        name: isPj ? o.billing_company_name ?? "" : studentName,
        doc: isPj ? o.billing_cnpj ?? "" : o.billing_cpf ?? "",
        email: isPj ? o.billing_company_email ?? "" : account?.email ?? "",
        phone: o.billing_phone ?? "",
        cep: o.billing_cep ?? "",
        address: [o.billing_address, o.billing_number].filter(Boolean).join(", "),
        complement: "",
        neighborhood: o.billing_neighborhood ?? "",
        cityState: [o.billing_city, o.billing_state].filter(Boolean).join(" - "),
      },
      // A separate student only when someone other than the student is the tomador.
      // billing_first/last_name + billing_cpf are always the student.
      student: (o.tomador_type ? o.tomador_type !== "aluno" : isPj)
        ? { name: studentName, cpf: o.billing_cpf ?? "", email: account?.email ?? "" }
        : null,
      listName:
        o.tomador_name ||
        (isPj ? o.billing_company_name ?? "" : studentName || account?.name || account?.email || "—"),
      listEmail: account?.email ?? "—",
      eligibleAt: new Date(eligibleMs).toISOString(),
      inGuarantee: now < eligibleMs,
      nfseStatus: o.nfse_status,
      nfseNumber: o.nfse_number,
      nfseVerificacao: o.nfse_verificacao,
      nfseIssuedAt: o.nfse_issued_at,
      nfseCancelledAt: o.nfse_cancelled_at,
      internalTest: o.internal_test,
    };
  });

  const invoiceRows: FiscalRow[] = invoices.map((i) => {
    const account = profileMap.get(i.user_id);
    const firstCharge = i.occurrence <= 1;
    const eligibleMs = guaranteeEndMs(new Date(i.paid_at).getTime());
    return {
      kind: "clinact",
      id: i.id,
      userId: i.user_id,
      product: `ClinAct — plano ${i.plan_key}`,
      descriptionTarget: i.plan_key,
      planKey: i.plan_key,
      occurrence: i.occurrence,
      periodStart: i.period_start,
      periodEnd: i.period_end,
      saleDate: i.billed_at,
      paidAt: i.paid_at,
      paymentMethod: "credit_card",
      installments: 1,
      refunded: i.refunded_at != null,
      refund: i.refunded_at
        ? {
            at: i.refunded_at,
            by: i.refunded_by
              ? profileMap.get(i.refunded_by)?.name || profileMap.get(i.refunded_by)?.email || null
              : null,
            byApp: i.refund_id != null,
          }
        : null,
      // A ClinAct refund (button or recorded by hand) is always the whole charge.
      refundKind: i.refunded_at != null ? "full" : null,
      review: reviewFor(
        "clinact",
        i.id,
        i.refunded_at != null,
        i.nfse_status,
        i.refunded_at != null ? "full" : null,
        null,
      ),
      previousMonth: monthIndexBR(new Date(i.paid_at).getTime()) < nowMonth,
      originalCents: i.amount_cents,
      discountCents: 0,
      surchargeCents: 0,
      totalCents: i.amount_cents,
      // The tomador is what was chosen in "Dados para a nota fiscal" — never the
      // cardholder (billing_*), which is payment data only. A subscription from
      // before that block has none: shown as "não informado", not guessed.
      tomador: storedTomador(i),
      // The student is the account; listed apart whenever it is not the tomador.
      student:
        i.tomador_type === "aluno"
          ? null
          : { name: account?.name ?? "", cpf: "", email: account?.email ?? "" },
      listName: i.tomador_name || account?.name || account?.email || "—",
      listEmail: account?.email ?? "—",
      eligibleAt: new Date(eligibleMs).toISOString(),
      inGuarantee: firstCharge && now < eligibleMs,
      nfseStatus: i.nfse_status,
      nfseNumber: i.nfse_number,
      nfseVerificacao: i.nfse_verificacao,
      nfseIssuedAt: i.nfse_issued_at,
      nfseCancelledAt: i.nfse_cancelled_at,
      internalTest: i.internal_test,
    };
  });

  const rows = [...orderRows, ...invoiceRows].sort(
    (a, b) => new Date(b.paidAt ?? b.saleDate).getTime() - new Date(a.paidAt ?? a.saleDate).getTime(),
  );

  const sp = await searchParams;
  const initialSituation = SITUATION_PARAM[sp.situacao ?? ""] ?? "pending";

  return <NotasFiscaisClient rows={rows} initialSituation={initialSituation} />;
}
