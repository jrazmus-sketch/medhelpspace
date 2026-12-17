import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { toDateKeyBR } from "@/lib/br-date";
import { loadSales } from "./revenue";
import type { FinanceData } from "./etapa5-types";
import { consolidatePagbank } from "./pagbank-consolidate";

// Financeiro v3 — Etapa 5: one read of everything the indicators (item 15), the cash flow (item 13) and the closing
// checklist (item 16) need, normalized to calendar keys ("YYYY-MM-DD") and months ("YYYY-MM"). Read-only.

type Row = Record<string, unknown>;

async function all(q: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as Row[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

const month = (d: unknown) => (typeof d === "string" && /^\d{4}-\d{2}/.test(d) ? d.slice(0, 7) : null);
const day = (d: unknown) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : null);
const n = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

export async function loadFinanceData(): Promise<FinanceData> {
  const admin = createAdminClient();
  const [sales, metas, refunds, expenses, taxes, taxYears, movements, balanceRes, settings, links, docs, versions, packages, closings, pbImports, pbMovements, pbReviews, subs] =
    await Promise.all([
      loadSales(),
      all((a, b) => admin.from("fin_revenue_meta").select("sale_key, competence_month, available_date, updated_at").range(a, b)),
      all((a, b) => admin.from("fin_refund_events").select("sale_key, kind, event_date, amount_cents, status, updated_at").range(a, b)),
      all((a, b) =>
        admin
          .from("fin_expense_overview")
          .select("id, code, description, amount_cents, expense_date, competence_month, due_date, paid_date, funding_source, status, recurrence_id, payment_state, document_state, partner_state, updated_at")
          .order("id")
          .range(a, b),
      ),
      all((a, b) =>
        admin
          .from("fin_tax_period_overview")
          .select("id, code, competence_month, no_movement, official_amount_cents, due_date, paid_date, paid_amount_cents, situation, missing_docs, doc_types, updated_at")
          .order("competence_month")
          .range(a, b),
      ),
      all((a, b) => admin.from("fin_tax_years").select("id, year, code").range(a, b)),
      all((a, b) =>
        admin.from("fin_partner_movements").select("id, code, kind, movement_date, competence_month, amount_cents, classification_pending, status, updated_at").range(a, b),
      ),
      admin.from("fin_partner_balance").select("*").maybeSingle(),
      all((a, b) => admin.from("fin_settings").select("key, value").range(a, b)),
      all((a, b) => admin.from("fin_document_links").select("document_id, entity_type, entity_id, created_at").is("removed_at", null).range(a, b)),
      all((a, b) => admin.from("fin_documents").select("id, doc_type, status").range(a, b)),
      all((a, b) => admin.from("fin_document_versions").select("document_id, uploaded_at").range(a, b)),
      all((a, b) => admin.from("fin_export_packages").select("id, mode, period_from, period_to, groups, status, created_at, finished_at").range(a, b)),
      all((a, b) => admin.from("fin_closings").select("*").range(a, b)),
      all((a, b) => admin.from("fin_pagbank_imports").select("id, extract, period_from, period_to, simulated, created_at").range(a, b)),
      all((a, b) =>
        admin
          .from("fin_pagbank_movements")
          .select("extract, transaction_code, event_code, movement_type, sign, installment_no, installments_total, event_date, event_time, release_date, payment_method, gross_cents, fee_cents, net_cents, sale_key")
          .range(a, b),
      ),
      all((a, b) => admin.from("fin_pagbank_reviews").select("divergence_key, note").range(a, b)),
      all((a, b) => admin.from("fin_nfse_substitutions").select("status, original_number, substitute_number").range(a, b)),
    ]);

  const metaBy = new Map(metas.map((m) => [m.sale_key as string, m]));
  const setting = (k: string) => settings.find((s) => s.key === k)?.value ?? null;
  const opening = setting("saldo_inicial") as { date?: string; cents?: number } | null;
  const provision = setting("percentual_provisao_tributos");
  const activeDocs = new Map(docs.filter((d) => d.status === "ativo").map((d) => [d.id as number, d.doc_type as string]));
  const docLastVersion = new Map<number, string>();
  for (const v of versions) {
    const id = v.document_id as number;
    const at = v.uploaded_at as string;
    if (!docLastVersion.has(id) || at > docLastVersion.get(id)!) docLastVersion.set(id, at);
  }
  const b = (balanceRes.data ?? {}) as Row;

  return {
    sales: sales.map((s) => {
      const meta = metaBy.get(s.key);
      return {
        key: s.key,
        chargedCents: s.chargedCents,
        paidDay: s.paidAt ? toDateKeyBR(s.paidAt) : null,
        competence: month(meta?.competence_month),
        availableDay: day(meta?.available_date),
        refunded: s.status === "refunded",
        refundCents: s.refund?.amountCents ?? null,
        nfseStatus: s.nfse.status,
        nfseNumber: s.nfse.number,
        updatedAt: (meta?.updated_at as string | undefined) ?? null,
      };
    }),
    refunds: refunds.map((r) => ({
      saleKey: r.sale_key as string,
      day: day(r.event_date),
      amountCents: Number(r.amount_cents ?? 0),
      active: r.status === "ativo",
      updatedAt: r.updated_at as string,
    })),
    expenses: expenses.map((e) => ({
      id: e.id as number,
      code: e.code as string,
      description: e.description as string,
      amountCents: Number(e.amount_cents),
      day: day(e.expense_date),
      competence: month(e.competence_month),
      dueDay: day(e.due_date),
      paidDay: day(e.paid_date),
      funding: e.funding_source as "empresa" | "socia",
      status: e.status as string,
      recurring: e.recurrence_id != null,
      paymentState: e.payment_state as string,
      documentState: e.document_state as string,
      partnerState: (e.partner_state as string | null) ?? null,
      updatedAt: e.updated_at as string,
    })),
    taxes: taxes.map((t) => ({
      id: t.id as number,
      code: t.code as string,
      competence: month(t.competence_month)!,
      noMovement: !!t.no_movement,
      officialCents: n(t.official_amount_cents),
      dueDay: day(t.due_date),
      paidDay: day(t.paid_date),
      paidCents: n(t.paid_amount_cents),
      situation: t.situation as string,
      missingDocs: (Array.isArray(t.missing_docs) ? t.missing_docs : []) as string[],
      docTypes: (Array.isArray(t.doc_types) ? t.doc_types : []) as string[],
      updatedAt: t.updated_at as string,
    })),
    taxYears: taxYears.map((y) => ({ id: y.id as number, year: Number(y.year), code: y.code as string })),
    movements: movements.map((m) => ({
      id: m.id as number,
      code: m.code as string,
      kind: m.kind as string,
      day: day(m.movement_date)!,
      competence: month(m.competence_month),
      amountCents: Number(m.amount_cents),
      classificationPending: !!m.classification_pending,
      active: m.status === "ativo",
      updatedAt: m.updated_at as string,
    })),
    partnerBalance: {
      reimbursableCents: Number(b.reimbursable_cents ?? 0),
      reimbursedCents: Number(b.reimbursed_cents ?? 0),
      awaitingCents: Number(b.awaiting_cents ?? 0),
      loansCents: Number(b.loans_cents ?? 0),
      loanRepaymentsCents: Number(b.loan_repayments_cents ?? 0),
    },
    openingBalance: opening && typeof opening.date === "string" && Number.isInteger(opening.cents) ? { day: opening.date, cents: opening.cents as number } : null,
    provisionPercent: typeof provision === "number" ? provision : null,
    links: links
      .filter((l) => activeDocs.has(l.document_id as number))
      .map((l) => ({
        entityType: l.entity_type as string,
        entityId: String(l.entity_id),
        docType: activeDocs.get(l.document_id as number)!,
        changedAt: [l.created_at as string, docLastVersion.get(l.document_id as number) ?? ""].sort().pop()!,
      })),
    exportPackages: packages.map((p) => ({
      id: p.id as number,
      mode: p.mode as string,
      from: p.period_from as string,
      to: p.period_to as string,
      groups: (p.groups as string[]) ?? [],
      status: p.status as string,
      finishedAt: (p.finished_at as string | null) ?? null,
    })),
    closings: closings.map((c) => ({
      id: c.id as number,
      kind: c.period_kind as "mes" | "ano",
      start: c.period_start as string,
      status: c.status as "aberto" | "fechado",
      confirmations: (c.confirmations ?? {}) as Record<string, { by: string; at: string } | undefined>,
      bankBalanceCents: n(c.bank_balance_cents),
      bankBalanceDay: day(c.bank_balance_date),
      notes: (c.notes as string | null) ?? null,
      closedAt: (c.closed_at as string | null) ?? null,
    })),
    pagbank: {
      imports: pbImports.map((i) => ({ id: i.id as number, extract: i.extract as "transacional" | "financeiro", from: day(i.period_from)!, to: day(i.period_to)!, simulated: !!i.simulated })),
      movements: consolidatePagbank(
        pbMovements.map((m) => ({
          extract: m.extract as "transacional" | "financeiro",
          transactionCode: m.transaction_code as string,
          eventCode: m.event_code as string,
          type: m.movement_type as string,
          sign: Number(m.sign),
          installmentNo: Number(m.installment_no),
          installmentsTotal: n(m.installments_total),
          eventDay: day(m.event_date)!,
          eventTime: (m.event_time as string) ?? "",
          releaseDay: day(m.release_date),
          method: (m.payment_method as string | null) ?? null,
          grossCents: Number(m.gross_cents),
          feeCents: Number(m.fee_cents),
          netCents: Number(m.net_cents),
          saleKey: (m.sale_key as string | null) ?? null,
        })),
      ),
      reviewed: new Map(pbReviews.map((r) => [r.divergence_key as string, r.note as string])),
    },
    nfseSubstitutions: subs.map((s) => ({ active: s.status === "ativo" })),
  };
}
