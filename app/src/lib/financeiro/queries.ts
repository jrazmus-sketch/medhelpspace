import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { dateToMonth } from "./rules";
import type { DocumentState, FundingSource, PartnerState, PaymentState } from "./rules";
import { lastBackupState } from "./backup";
import type {
  CategoryOption,
  DocumentLinkView,
  DocumentVersionView,
  DocumentView,
  ExpenseOption,
  ExpenseRow,
  ExpenseStatus,
  RecurrenceRow,
  SettingView,
} from "./view-types";

// Financeiro v3 (Karina 2026-12-16) — the reads behind the admin screens. Every Financeiro table refuses anon and
// authenticated, so this is always the service-role client, called only from server components AFTER getFinanceCtx().
// Each loader throws on a database error: the page catches it and shows "could not load" instead of an empty list
// that would read as "nothing here" (a missing value is never shown as zero).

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

// ── Lookups ─────────────────────────────────────────────────────────────────────────────────────────────────

export async function loadCategories(): Promise<CategoryOption[]> {
  const admin = createAdminClient();
  const { data, error } = await admin.from("fin_categories").select("id, name, active").order("position").order("id");
  if (error) throw new Error(error.message);
  return (data ?? []).map((c: Raw) => ({ id: num(c.id), name: String(c.name), active: c.active !== false }));
}

export async function loadSupplierNames(): Promise<string[]> {
  const admin = createAdminClient();
  const rows = await fetchAll<Raw>((a, b) => admin.from("fin_suppliers").select("id, name").order("name").range(a, b));
  return rows.map((s) => String(s.name));
}

/** id → display name (falls back to the e-mail); an unknown id is simply absent. */
export async function loadProfileNames(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((i): i is string => !!i))];
  const map = new Map<string, string>();
  const admin = createAdminClient();
  for (let i = 0; i < unique.length; i += 100) {
    const { data } = await admin.from("profiles").select("id, display_name, email").in("id", unique.slice(i, i + 100));
    for (const p of (data ?? []) as Raw[]) {
      map.set(String(p.id), str(p.display_name) ?? str(p.email) ?? "—");
    }
  }
  return map;
}

// ── Expenses ────────────────────────────────────────────────────────────────────────────────────────────────

/** Every expense (cancelled included), newest first, with the supplier and category names. */
export async function loadExpenseRows(): Promise<ExpenseRow[]> {
  const admin = createAdminClient();
  const [rows, cats, sups] = await Promise.all([
    fetchAll<Raw>((a, b) =>
      admin
        .from("fin_expense_overview")
        .select("*")
        .order("expense_date", { ascending: false })
        .order("id", { ascending: false })
        .range(a, b),
    ),
    fetchAll<Raw>((a, b) => admin.from("fin_categories").select("id, name").order("id").range(a, b)),
    fetchAll<Raw>((a, b) => admin.from("fin_suppliers").select("id, name").order("id").range(a, b)),
  ]);
  const catName = new Map(cats.map((c) => [num(c.id), String(c.name)]));
  const supName = new Map(sups.map((s) => [num(s.id), String(s.name)]));
  return rows.map((r) => ({
    id: num(r.id),
    code: String(r.code ?? ""),
    description: String(r.description ?? ""),
    supplierName: r.supplier_id != null ? (supName.get(num(r.supplier_id)) ?? null) : null,
    categoryId: num(r.category_id),
    categoryName: catName.get(num(r.category_id)) ?? "—",
    amountCents: num(r.amount_cents),
    expenseDate: day(r.expense_date) ?? "",
    competenceMonth: dateToMonth(day(r.competence_month) ?? ""),
    dueDate: day(r.due_date),
    paidDate: day(r.paid_date),
    paymentMethod: str(r.payment_method),
    fundingSource: r.funding_source as FundingSource,
    costCenter: str(r.cost_center),
    notes: str(r.notes),
    status: r.status as ExpenseStatus,
    cancelReason: str(r.cancel_reason),
    docsNotApplicable: r.docs_not_applicable === true,
    docsNaReason: str(r.docs_na_reason),
    recurrenceId: r.recurrence_id != null ? num(r.recurrence_id) : null,
    paymentBatchRef: str(r.payment_batch_ref),
    partnerConfirmedAt: str(r.partner_confirmed_at),
    documentsCount: num(r.documents_count),
    documentState: r.document_state as DocumentState,
    paymentState: r.payment_state as PaymentState,
    partnerState: (r.partner_state as PartnerState | null) ?? null,
    reimbursedCents: num(r.reimbursed_cents),
  }));
}

export function toExpenseOptions(rows: ExpenseRow[]): ExpenseOption[] {
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    description: r.description,
    supplierName: r.supplierName,
    amountCents: r.amountCents,
    expenseDate: r.expenseDate,
    status: r.status,
  }));
}

export async function loadRecurrences(): Promise<RecurrenceRow[]> {
  const admin = createAdminClient();
  const [rows, cats, sups] = await Promise.all([
    fetchAll<Raw>((a, b) => admin.from("fin_recurrences").select("*").order("id", { ascending: false }).range(a, b)),
    fetchAll<Raw>((a, b) => admin.from("fin_categories").select("id, name").order("id").range(a, b)),
    fetchAll<Raw>((a, b) => admin.from("fin_suppliers").select("id, name").order("id").range(a, b)),
  ]);
  const catName = new Map(cats.map((c) => [num(c.id), String(c.name)]));
  const supName = new Map(sups.map((s) => [num(s.id), String(s.name)]));
  return rows.map((r) => ({
    id: num(r.id),
    description: String(r.description ?? ""),
    supplierName: r.supplier_id != null ? (supName.get(num(r.supplier_id)) ?? null) : null,
    categoryId: num(r.category_id),
    categoryName: catName.get(num(r.category_id)) ?? "—",
    amountCents: num(r.amount_cents),
    frequency: r.frequency === "anual" ? "anual" : "mensal",
    dueDay: r.due_day != null ? num(r.due_day) : null,
    startMonth: dateToMonth(day(r.start_month) ?? ""),
    endMonth: day(r.end_month) ? dateToMonth(day(r.end_month)!) : null,
    paymentMethod: str(r.payment_method),
    fundingSource: r.funding_source as FundingSource,
    costCenter: str(r.cost_center),
    notes: str(r.notes),
    active: r.active !== false,
    endReason: str(r.end_reason),
  }));
}

// ── Overview counters ───────────────────────────────────────────────────────────────────────────────────────

export interface Agg {
  count: number;
  cents: number;
}
export interface ExpenseMetrics {
  overdue: Agg;
  due7: Agg;
  forecasts: Agg;
  /** Confirmed (not forecast, not cancelled) expenses with no document and not marked "não aplicável". */
  docsPending: Agg;
  partnerAwaitingDocs: Agg;
  partnerAwaitingConfirmation: Agg;
  partnerReimbursable: Agg;
}

export async function loadExpenseMetrics(): Promise<ExpenseMetrics> {
  const admin = createAdminClient();
  const rows = await fetchAll<Raw>((a, b) =>
    admin
      .from("fin_expense_overview")
      .select("id, status, payment_state, document_state, partner_state, amount_cents, reimbursed_cents")
      .order("id")
      .range(a, b),
  );
  const zero = (): Agg => ({ count: 0, cents: 0 });
  const m: ExpenseMetrics = {
    overdue: zero(),
    due7: zero(),
    forecasts: zero(),
    docsPending: zero(),
    partnerAwaitingDocs: zero(),
    partnerAwaitingConfirmation: zero(),
    partnerReimbursable: zero(),
  };
  const add = (agg: Agg, cents: number) => {
    agg.count += 1;
    agg.cents += cents;
  };
  for (const r of rows) {
    const cents = num(r.amount_cents);
    if (r.payment_state === "vencida") add(m.overdue, cents);
    if (r.payment_state === "vence_7_dias") add(m.due7, cents);
    if (r.status === "prevista") add(m.forecasts, cents);
    if (r.status === "confirmada" && r.document_state === "pendente") add(m.docsPending, cents);
    if (r.partner_state === "aguardando_documentacao") add(m.partnerAwaitingDocs, cents);
    if (r.partner_state === "aguardando_confirmacao") add(m.partnerAwaitingConfirmation, cents);
    // Still to reimburse: the remainder of fully reimbursable and partly reimbursed expenses.
    if (r.partner_state === "reembolsavel" || r.partner_state === "reembolsado_parcial") add(m.partnerReimbursable, cents - num(r.reimbursed_cents));
  }
  return m;
}

// ── Backup status ───────────────────────────────────────────────────────────────────────────────────────────

export const BACKUP_STALE_HOURS = 36;

export interface BackupView {
  /** null = no run has happened yet. */
  lastStatus: "ok" | "parcial" | "erro" | "em_andamento" | null;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastCopied: number | null;
  lastFailed: number | null;
  /** The most recent run that finished "ok" (not necessarily the last run). */
  lastOkAt: string | null;
  /** Versions stored but not yet in the backup zone. */
  pending: number;
  /** The first error line of the last run, when it failed. */
  firstError: string | null;
  /** Why the card is a warning; null = no warning. */
  warning: "erro" | "parcial" | "stale" | "never" | null;
}

export async function loadBackupView(): Promise<BackupView> {
  const { last, pending } = await lastBackupState();
  const admin = createAdminClient();
  const { data: ok } = await admin
    .from("fin_backup_runs")
    .select("started_at, finished_at")
    .eq("status", "ok")
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  const lastOkAt = ok ? (str(ok.finished_at) ?? str(ok.started_at)) : null;
  const status = (last?.status as BackupView["lastStatus"]) ?? null;
  const details = (last?.details ?? {}) as { errors?: unknown };
  const firstError = Array.isArray(details.errors) && typeof details.errors[0] === "string" ? (details.errors[0] as string) : null;

  let warning: BackupView["warning"] = null;
  if (status === "erro") warning = "erro";
  else if (status === "parcial") warning = "parcial";
  else if (pending > 0) {
    if (!lastOkAt) warning = "never";
    else if (Date.now() - Date.parse(lastOkAt) > BACKUP_STALE_HOURS * 3_600_000) warning = "stale";
  }
  return {
    lastStatus: status,
    lastStartedAt: str(last?.started_at),
    lastFinishedAt: str(last?.finished_at),
    lastCopied: last ? num(last.copied) : null,
    lastFailed: last ? num(last.failed) : null,
    lastOkAt,
    pending,
    firstError,
    warning,
  };
}

// ── Documents ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The document centre: every active or archived document that has at least one stored file, with its versions and
 * links. `expenses` names the expense links (code and description).
 */
export async function loadDocuments(expenses: ExpenseOption[], labelOther?: (entityType: string, entityId: string) => { label: string; detail: string | null } | null): Promise<DocumentView[]> {
  const admin = createAdminClient();
  const [docs, versions, links, sups] = await Promise.all([
    fetchAll<Raw>((a, b) => admin.from("fin_documents").select("*").order("id", { ascending: false }).range(a, b)),
    fetchAll<Raw>((a, b) =>
      admin
        .from("fin_document_versions")
        .select("id, document_id, version_no, original_filename, content_type, size_bytes, sha256, replace_reason, uploaded_by, uploaded_at, backup_copied_at")
        .order("id")
        .range(a, b),
    ),
    fetchAll<Raw>((a, b) =>
      admin
        .from("fin_document_links")
        .select("id, document_id, entity_type, entity_id, created_at, removed_at, removed_reason")
        .order("id")
        .range(a, b),
    ),
    fetchAll<Raw>((a, b) => admin.from("fin_suppliers").select("id, name").order("id").range(a, b)),
  ]);
  const names = await loadProfileNames([...versions.map((v) => str(v.uploaded_by)), ...docs.map((d) => str(d.updated_by))]);
  const supName = new Map(sups.map((s) => [num(s.id), String(s.name)]));
  const expenseById = new Map(expenses.map((e) => [String(e.id), e]));

  const versionsByDoc = new Map<number, DocumentVersionView[]>();
  for (const v of versions) {
    const list = versionsByDoc.get(num(v.document_id)) ?? [];
    list.push({
      id: num(v.id),
      versionNo: num(v.version_no),
      originalFilename: String(v.original_filename ?? ""),
      contentType: String(v.content_type ?? ""),
      sizeBytes: num(v.size_bytes),
      sha256: String(v.sha256 ?? ""),
      replaceReason: str(v.replace_reason),
      uploadedByName: names.get(String(v.uploaded_by)) ?? "—",
      uploadedAt: String(v.uploaded_at ?? ""),
      backupCopiedAt: str(v.backup_copied_at),
    });
    versionsByDoc.set(num(v.document_id), list);
  }
  const linksByDoc = new Map<number, DocumentLinkView[]>();
  for (const l of links) {
    const type = String(l.entity_type);
    const id = String(l.entity_id);
    const exp = type === "despesa" ? expenseById.get(id) : undefined;
    // Etapas 2 and 3: tax months and years, partner movements, sales and NFS-e are named by their code.
    const extra = type === "despesa" ? null : (labelOther?.(type, id) ?? null);
    const list = linksByDoc.get(num(l.document_id)) ?? [];
    list.push({
      id: num(l.id),
      entityType: type,
      entityId: id,
      label: exp ? exp.code : (extra?.label ?? `${type} #${id}`),
      detail: exp ? exp.description : (extra?.detail ?? null),
      createdAt: String(l.created_at ?? ""),
      removedAt: str(l.removed_at),
      removedReason: str(l.removed_reason),
    });
    linksByDoc.set(num(l.document_id), list);
  }

  return (
    docs
      // A document row without any stored file (an upload that failed half-way) has nothing to show or open.
      .filter((d) => num(d.current_version) > 0)
      .map((d) => ({
        id: num(d.id),
        code: String(d.code ?? ""),
        title: String(d.title ?? ""),
        docType: String(d.doc_type ?? "outro"),
        referenceDate: day(d.reference_date),
        competenceMonth: day(d.competence_month) ? dateToMonth(day(d.competence_month)!) : null,
        supplierName: d.supplier_id != null ? (supName.get(num(d.supplier_id)) ?? null) : null,
        notes: str(d.notes),
        status: d.status === "arquivado" ? ("arquivado" as const) : ("ativo" as const),
        archiveReason: str(d.archive_reason),
        currentVersion: num(d.current_version),
        updatedAt: String(d.updated_at ?? ""),
        updatedByName: names.get(String(d.updated_by)) ?? "—",
        versions: (versionsByDoc.get(num(d.id)) ?? []).sort((a, b) => b.versionNo - a.versionNo),
        links: linksByDoc.get(num(d.id)) ?? [],
      }))
  );
}

// ── Settings ────────────────────────────────────────────────────────────────────────────────────────────────

export async function loadSettings(): Promise<SettingView[]> {
  const admin = createAdminClient();
  const { data, error } = await admin.from("fin_settings").select("key, value, note, updated_by, updated_at");
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Raw[];
  const names = await loadProfileNames(rows.map((r) => str(r.updated_by)));
  return rows.map((r) => ({
    key: String(r.key),
    value: r.value ?? null,
    note: str(r.note),
    updatedAt: String(r.updated_at ?? ""),
    updatedByName: names.get(String(r.updated_by)) ?? "—",
  }));
}
