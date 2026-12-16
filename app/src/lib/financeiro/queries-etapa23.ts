import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { toDateKeyBR } from "@/lib/br-date";
import { dateToMonth } from "./rules";
import { loadSales } from "./revenue";
import type {
  AttachedDocView,
  MovementKind,
  PartnerBalanceView,
  PartnerMovementView,
  RefundEventView,
  RefundFiscalState,
  RefundKindValue,
  SaleProduct,
  SaleView,
  SubstitutionView,
  TaxPeriodView,
  TaxSituation,
  TaxYearView,
} from "./view-types-etapa23";

// Financeiro v3 — the reads behind the Etapa 2 and 3 admin screens (Receitas, Tributos, Notas fiscais, Sócia). Same
// rules as queries.ts: service-role client, called only from server components AFTER getFinanceCtx(), and every
// loader throws on a database error so the page shows "could not load" instead of an empty list that reads as
// "nothing here".

const PAGE = 1000; // PostgREST caps a response at 1000 rows

async function fetchAll<T>(
  query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

type Raw = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" && v.length ? v : null);
const day = (v: unknown): string | null => (typeof v === "string" && v.length >= 10 ? v.slice(0, 10) : null);
const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number(v));

// ── Documents attached to a movement ────────────────────────────────────────────────────────────────────────

/**
 * The active documents linked to movements of the given kinds, keyed "<entityType>:<entityId>". A removed link, an
 * archived document and a document row without a stored file (a failed upload) are left out.
 */
export async function loadAttachedDocs(entityTypes: string[]): Promise<Map<string, AttachedDocView[]>> {
  const admin = createAdminClient();
  const [links, docs] = await Promise.all([
    fetchAll<Raw>((a, b) =>
      admin
        .from("fin_document_links")
        .select("id, document_id, entity_type, entity_id")
        .in("entity_type", entityTypes)
        .is("removed_at", null)
        .order("id")
        .range(a, b),
    ),
    fetchAll<Raw>((a, b) =>
      admin
        .from("fin_documents")
        .select("id, code, title, doc_type, status, current_version")
        .eq("status", "ativo")
        .gt("current_version", 0)
        .order("id")
        .range(a, b),
    ),
  ]);
  const docById = new Map(docs.map((d) => [num(d.id), d]));
  const out = new Map<string, AttachedDocView[]>();
  for (const l of links) {
    const d = docById.get(num(l.document_id));
    if (!d) continue;
    const key = `${String(l.entity_type)}:${String(l.entity_id)}`;
    const list = out.get(key) ?? [];
    list.push({ linkId: num(l.id), documentId: num(d.id), code: String(d.code ?? ""), title: String(d.title ?? ""), docType: String(d.doc_type ?? "outro") });
    out.set(key, list);
  }
  return out;
}

/**
 * Names the document links of Etapas 2 and 3 (the code of the tax month / year / partner movement, and a short
 * identification of the sale for receita / nfse links, which the sale key already holds). Returns a lookup for
 * loadDocuments; a kind it does not know gets null.
 */
export async function loadLinkLabeler(): Promise<(entityType: string, entityId: string) => { label: string; detail: string | null } | null> {
  const admin = createAdminClient();
  const [periods, years, movements] = await Promise.all([
    fetchAll<Raw>((a, b) => admin.from("fin_tax_periods").select("id, code, competence_month").order("id").range(a, b)),
    fetchAll<Raw>((a, b) => admin.from("fin_tax_years").select("id, code").order("id").range(a, b)),
    fetchAll<Raw>((a, b) => admin.from("fin_partner_movements").select("id, code, description").order("id").range(a, b)),
  ]);
  const out = new Map<string, { label: string; detail: string | null }>();
  for (const p of periods) out.set(`tributo:${num(p.id)}`, { label: String(p.code ?? ""), detail: dateToMonth(day(p.competence_month) ?? "") || null });
  for (const y of years) out.set(`tributo_anual:${num(y.id)}`, { label: String(y.code ?? ""), detail: null });
  for (const m of movements) out.set(`socia:${num(m.id)}`, { label: String(m.code ?? ""), detail: str(m.description) });
  return (entityType, entityId) => {
    if (entityType === "receita" || entityType === "nfse") {
      const [product, ref] = entityId.split(":");
      const short = product === "revalida" ? (ref ?? "").slice(0, 8) : (ref ?? "");
      return { label: `${entityType === "nfse" ? "NFS-e" : "Receita"} · ${product === "clinact" ? "ClinAct" : "Revalida"} ${short}`, detail: null };
    }
    return out.get(`${entityType}:${entityId}`) ?? null;
  };
}

// ── Receitas / Notas fiscais ────────────────────────────────────────────────────────────────────────────────

/** Every sale (internal tests and R$ 0 enrollments are never in it) with its competence record and documents. */
export async function loadSaleViews(): Promise<SaleView[]> {
  const admin = createAdminClient();
  const [sales, metas, docs] = await Promise.all([
    loadSales(),
    fetchAll<Raw>((a, b) => admin.from("fin_revenue_meta").select("sale_key, competence_month, competence_reason, available_date").order("id").range(a, b)),
    loadAttachedDocs(["receita", "nfse"]),
  ]);
  const metaOf = new Map(metas.map((m) => [String(m.sale_key), m]));
  return sales.map((s) => {
    const m = metaOf.get(s.key);
    const paidDate = s.paidAt ? toDateKeyBR(s.paidAt) || null : null;
    const orderDate = toDateKeyBR(s.orderDate);
    const refDate = paidDate ?? orderDate;
    return {
      key: s.key,
      product: s.product as SaleProduct,
      ref: s.ref,
      item: s.item,
      customerName: s.customerName,
      orderDate,
      paidDate,
      payMonth: refDate.slice(0, 7),
      competenceMonth: m && day(m.competence_month) ? dateToMonth(day(m.competence_month)!) : null,
      competenceReason: m ? str(m.competence_reason) : null,
      availableDate: m ? day(m.available_date) : null,
      operation2026: refDate !== "" && refDate < "2027-01-01",
      baseCents: s.baseCents,
      discountCents: s.discountCents,
      interestCents: s.interestCents,
      chargedCents: s.chargedCents,
      status: s.status,
      refundCents: s.refund?.amountCents ?? null,
      nfseNumber: s.nfse.number,
      nfseStatus: s.nfse.status,
      nfseIssuedOn: s.nfse.issuedAt ? toDateKeyBR(s.nfse.issuedAt) || null : null,
      revenueDocs: docs.get(`receita:${s.key}`) ?? [],
      nfseDocs: docs.get(`nfse:${s.key}`) ?? [],
    };
  });
}

/** Refund / chargeback events, newest first. Voided ones are included (the screen can hide them). */
export async function loadRefundEvents(periods: TaxPeriodView[]): Promise<RefundEventView[]> {
  const admin = createAdminClient();
  const rows = await fetchAll<Raw>((a, b) => admin.from("fin_refund_events").select("*").order("id", { ascending: false }).range(a, b));
  const periodCode = new Map(periods.map((p) => [p.id, p.code]));
  return rows.map((r) => ({
    id: num(r.id),
    saleKey: String(r.sale_key),
    kind: r.kind as RefundKindValue,
    eventDate: day(r.event_date),
    dateSource: String(r.date_source ?? "manual"),
    amountCents: numOrNull(r.amount_cents),
    origin: r.origin === "manual" ? ("manual" as const) : ("automatico" as const),
    fiscalState: (r.fiscal_state as RefundFiscalState) ?? "a_definir",
    fiscalNote: str(r.fiscal_note),
    fiscalPeriodId: r.fiscal_period_id != null ? num(r.fiscal_period_id) : null,
    fiscalPeriodCode: r.fiscal_period_id != null ? (periodCode.get(num(r.fiscal_period_id)) ?? null) : null,
    status: r.status === "anulado" ? ("anulado" as const) : ("ativo" as const),
    voidReason: str(r.void_reason),
  }));
}

// ── Tributos ────────────────────────────────────────────────────────────────────────────────────────────────

/** The monthly Simples Nacional periods, newest first, with the situation computed by the database view. */
export async function loadTaxPeriods(): Promise<TaxPeriodView[]> {
  const admin = createAdminClient();
  const [rows, docs] = await Promise.all([
    fetchAll<Raw>((a, b) => admin.from("fin_tax_period_overview").select("*").order("competence_month", { ascending: false }).range(a, b)),
    loadAttachedDocs(["tributo"]),
  ]);
  return rows.map((r) => ({
    id: num(r.id),
    code: String(r.code ?? ""),
    competenceMonth: dateToMonth(day(r.competence_month) ?? ""),
    situation: r.situation as TaxSituation,
    noMovement: r.no_movement === true,
    officialAmountCents: numOrNull(r.official_amount_cents),
    dueDate: day(r.due_date),
    paidDate: day(r.paid_date),
    paidAmountCents: numOrNull(r.paid_amount_cents),
    retificationInProgress: r.retification_in_progress === true,
    notes: str(r.notes),
    missingDocs: Array.isArray(r.missing_docs) ? (r.missing_docs as unknown[]).map(String) : [],
    hasPendency: r.has_pendency === true,
    cashRegimeHistory: r.cash_regime_history === true,
    docs: docs.get(`tributo:${num(r.id)}`) ?? [],
  }));
}

export async function loadTaxYears(): Promise<TaxYearView[]> {
  const admin = createAdminClient();
  const [rows, docs] = await Promise.all([
    fetchAll<Raw>((a, b) => admin.from("fin_tax_years").select("*").order("year", { ascending: false }).range(a, b)),
    loadAttachedDocs(["tributo_anual"]),
  ]);
  return rows.map((r) => ({
    id: num(r.id),
    year: num(r.year),
    code: String(r.code ?? ""),
    notes: str(r.notes),
    docs: docs.get(`tributo_anual:${num(r.id)}`) ?? [],
  }));
}

// ── NFS-e substitutions ─────────────────────────────────────────────────────────────────────────────────────

export async function loadSubstitutions(): Promise<SubstitutionView[]> {
  const admin = createAdminClient();
  const rows = await fetchAll<Raw>((a, b) => admin.from("fin_nfse_substitutions").select("*").order("id", { ascending: false }).range(a, b));
  return rows.map((r) => ({
    id: num(r.id),
    product: r.product === "clinact" ? ("clinact" as const) : ("revalida" as const),
    saleRef: String(r.sale_ref),
    originalNumber: String(r.original_number ?? ""),
    substituteNumber: String(r.substitute_number ?? ""),
    eventDate: day(r.event_date) ?? "",
    reason: String(r.reason ?? ""),
    status: r.status === "anulado" ? ("anulado" as const) : ("ativo" as const),
    voidReason: str(r.void_reason),
  }));
}

// ── Sócia ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Partner movements (cancelled ones included, newest first) with their documents and active allocations.
 * `expenseOf` names an expense by id (the page already holds every expense row).
 */
export async function loadPartnerMovements(expenseOf: (id: number) => { code: string; description: string } | null): Promise<PartnerMovementView[]> {
  const admin = createAdminClient();
  const [rows, allocs, docs] = await Promise.all([
    fetchAll<Raw>((a, b) =>
      admin.from("fin_partner_movements").select("*").order("movement_date", { ascending: false }).order("id", { ascending: false }).range(a, b),
    ),
    fetchAll<Raw>((a, b) =>
      admin.from("fin_reimbursement_allocations").select("id, movement_id, expense_id, amount_cents").eq("status", "ativo").order("id").range(a, b),
    ),
    loadAttachedDocs(["socia"]),
  ]);
  const allocsByMovement = new Map<number, PartnerMovementView["allocations"]>();
  for (const a of allocs) {
    const e = expenseOf(num(a.expense_id));
    const list = allocsByMovement.get(num(a.movement_id)) ?? [];
    list.push({
      id: num(a.id),
      movementId: num(a.movement_id),
      expenseId: num(a.expense_id),
      expenseCode: e?.code ?? `#${num(a.expense_id)}`,
      expenseDescription: e?.description ?? "",
      amountCents: num(a.amount_cents),
    });
    allocsByMovement.set(num(a.movement_id), list);
  }
  return rows.map((r) => {
    const allocations = allocsByMovement.get(num(r.id)) ?? [];
    return {
      id: num(r.id),
      code: String(r.code ?? ""),
      kind: r.kind as MovementKind,
      movementDate: day(r.movement_date) ?? "",
      competenceMonth: day(r.competence_month) ? dateToMonth(day(r.competence_month)!) : null,
      amountCents: num(r.amount_cents),
      description: str(r.description),
      classificationPending: r.classification_pending === true,
      status: r.status === "cancelado" ? ("cancelado" as const) : ("ativo" as const),
      cancelReason: str(r.cancel_reason),
      docs: docs.get(`socia:${num(r.id)}`) ?? [],
      allocations,
      allocatedCents: allocations.reduce((sum, a) => sum + a.amountCents, 0),
    };
  });
}

/** The two balances of the partner — reimbursement and loan — read from the database view; never added together. */
export async function loadPartnerBalance(): Promise<PartnerBalanceView> {
  const { data, error } = await createAdminClient().from("fin_partner_balance").select("*").limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  const r = (data ?? {}) as Raw;
  return {
    reimbursableCents: num(r.reimbursable_cents),
    reimbursedCents: num(r.reimbursed_cents),
    awaitingCents: num(r.awaiting_cents),
    loansCents: num(r.loans_cents),
    loanRepaymentsCents: num(r.loan_repayments_cents),
  };
}
