"use server";

import { revalidatePath } from "next/cache";
import { dbError } from "@/lib/financeiro/errors";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  COST_CENTERS,
  DOC_TYPES,
  FREQUENCIES,
  FUNDING_SOURCES,
  LINK_ENTITY_TYPES,
  PAYMENT_METHODS,
  isDateKey,
  isMonthKey,
  monthToDate,
  possibleDuplicates,
  type DuplicateCandidate,
} from "@/lib/financeiro/rules";
import {
  getFinanceCtx,
  issueUploadTicket,
  linkDocument as linkDocumentServer,
  linkTargetExists,
  registerUpload,
  type FinanceCtx,
  type UploadPurpose,
} from "@/lib/financeiro/server";

// Financeiro v3 — Etapa 1 (Documentos e despesas), Karina 2026-12-16. Every action re-checks the role on the
// server (super_admin / billing_admin) and RETURNS a result: Next redacts thrown errors in production, so the
// screens get a stable error code to translate.

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });

async function ctxOrFail(): Promise<FinanceCtx | null> {
  return getFinanceCtx();
}

const text = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const optText = (v: unknown, max = 2000) => {
  const t = text(v, max);
  return t.length ? t : null;
};
const optId = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null =>
  typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null;

function revalidateFinance() {
  revalidatePath("/admin/financeiro", "layout");
}

// ── Suppliers and categories ───────────────────────────────────────────────────────────────────────────────

/** Finds a supplier by name (case-insensitive) or creates it. */
async function supplierIdFor(ctx: FinanceCtx, name: string | null): Promise<number | null> {
  if (!name) return null;
  const admin = createAdminClient();
  const { data: found } = await admin.from("fin_suppliers").select("id, name").ilike("name", name.replace(/[%_]/g, "\\$&")).limit(1);
  if (found?.length) return found[0].id as number;
  const { data, error } = await admin
    .from("fin_suppliers")
    .insert({ name, created_by: ctx.userId, updated_by: ctx.userId })
    .select("id")
    .single();
  if (error) {
    const { data: again } = await admin.from("fin_suppliers").select("id").ilike("name", name).limit(1);
    return (again?.[0]?.id as number | undefined) ?? null;
  }
  return data.id as number;
}

export async function saveCategory(input: { id?: number | null; name: string; active?: boolean }): Promise<{ ok: true; id: number } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  const name = text(input.name, 120);
  if (!name) return fail("name_required");
  const admin = createAdminClient();
  if (input.id) {
    const { error } = await admin
      .from("fin_categories")
      .update({ name, active: input.active ?? true, updated_by: ctx.userId })
      .eq("id", input.id);
    if (error) return fail(/duplicate/i.test(error.message) ? "duplicate_name" : "save_failed");
    revalidateFinance();
    return { ok: true, id: input.id };
  }
  const { data: last } = await admin.from("fin_categories").select("position").order("position", { ascending: false }).limit(1);
  const { data, error } = await admin
    .from("fin_categories")
    .insert({ name, position: ((last?.[0]?.position as number | undefined) ?? 0) + 1, created_by: ctx.userId, updated_by: ctx.userId })
    .select("id")
    .single();
  if (error || !data) return fail(error && /duplicate/i.test(error.message) ? "duplicate_name" : "save_failed");
  revalidateFinance();
  return { ok: true, id: data.id as number };
}

// ── Expenses ───────────────────────────────────────────────────────────────────────────────────────────────

export interface ExpenseInput {
  id?: number | null;
  description: string;
  supplierName?: string | null;
  categoryId: number;
  amountCents: number;
  expenseDate: string;
  competenceMonth: string; // YYYY-MM
  dueDate?: string | null;
  paidDate?: string | null;
  paymentMethod?: string | null;
  fundingSource: string;
  costCenter?: string | null;
  notes?: string | null;
  /** Confirms a "prevista" occurrence of a recurrence with the real amount. */
  confirmForecast?: boolean;
}

function validateExpense(input: ExpenseInput): string | null {
  if (!text(input.description, 300)) return "description_required";
  if (!optId(input.categoryId)) return "category_required";
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) return "amount_invalid";
  if (!isDateKey(input.expenseDate)) return "date_invalid";
  if (!isMonthKey(input.competenceMonth)) return "competence_invalid";
  if (input.dueDate && !isDateKey(input.dueDate)) return "date_invalid";
  if (input.paidDate && !isDateKey(input.paidDate)) return "date_invalid";
  if (input.paymentMethod && !oneOf(PAYMENT_METHODS, input.paymentMethod)) return "payment_method_invalid";
  if (!oneOf(FUNDING_SOURCES, input.fundingSource)) return "funding_required";
  if (input.costCenter && !oneOf(COST_CENTERS, input.costCenter)) return "cost_center_invalid";
  return null;
}

export async function saveExpense(input: ExpenseInput): Promise<{ ok: true; id: number; code: string } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  const invalid = validateExpense(input);
  if (invalid) return fail(invalid);
  const admin = createAdminClient();
  const supplierId = await supplierIdFor(ctx, optText(input.supplierName, 160));
  const fields = {
    description: text(input.description, 300),
    supplier_id: supplierId,
    category_id: input.categoryId,
    amount_cents: input.amountCents,
    expense_date: input.expenseDate,
    competence_month: monthToDate(input.competenceMonth),
    due_date: input.dueDate || null,
    paid_date: input.paidDate || null,
    payment_method: input.paymentMethod || null,
    funding_source: input.fundingSource,
    cost_center: input.costCenter || null,
    notes: optText(input.notes),
    updated_by: ctx.userId,
  };
  if (input.id) {
    const { data: cur } = await admin.from("fin_expenses").select("id, status, funding_source").eq("id", input.id).maybeSingle();
    if (!cur) return fail("not_found");
    if (cur.status === "cancelada") return fail("cancelled");
    const patch: Record<string, unknown> = { ...fields };
    if (cur.status === "prevista" && input.confirmForecast) patch.status = "confirmada";
    // A change of funding source to "empresa" drops the partner confirmation (the check forbids keeping it).
    if (input.fundingSource !== "socia") patch.partner_confirmed_at = null;
    if (input.fundingSource !== "socia") patch.partner_confirmed_by = null;
    const { data, error } = await admin.from("fin_expenses").update(patch).eq("id", input.id).select("id, code").single();
    if (error || !data) return fail(error ? dbError(error) : "save_failed");
    revalidateFinance();
    return { ok: true, id: data.id as number, code: data.code as string };
  }
  const { data, error } = await admin
    .from("fin_expenses")
    .insert({ ...fields, status: "confirmada", created_by: ctx.userId })
    .select("id, code")
    .single();
  if (error || !data) {
    console.error("[saveExpense]", error?.message);
    return fail("save_failed");
  }
  revalidateFinance();
  return { ok: true, id: data.id as number, code: data.code as string };
}

/** Warning only (plan v3 item 7): same supplier, same amount and a date within 7 days. */
export async function checkExpenseDuplicates(input: {
  id?: number | null;
  supplierName?: string | null;
  amountCents: number;
  expenseDate: string;
}): Promise<{ ok: true; matches: { id: number; code: string; expense_date: string }[] } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  const name = optText(input.supplierName, 160);
  if (!name || !isDateKey(input.expenseDate) || !(input.amountCents > 0)) return { ok: true, matches: [] };
  const admin = createAdminClient();
  const { data: sup } = await admin.from("fin_suppliers").select("id").ilike("name", name.replace(/[%_]/g, "\\$&")).limit(1);
  const supplierId = (sup?.[0]?.id as number | undefined) ?? null;
  if (!supplierId) return { ok: true, matches: [] };
  const { data } = await admin
    .from("fin_expenses")
    .select("id, code, supplier_id, amount_cents, expense_date, status")
    .eq("supplier_id", supplierId)
    .eq("amount_cents", input.amountCents);
  const matches = possibleDuplicates(
    { id: input.id ?? null, supplier_id: supplierId, amount_cents: input.amountCents, expense_date: input.expenseDate },
    (data ?? []) as DuplicateCandidate[],
  ).map((m) => ({ id: m.id, code: m.code, expense_date: m.expense_date }));
  return { ok: true, matches };
}

export async function cancelExpense(id: number, reason: string): Promise<{ ok: true } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  const r = text(reason, 500);
  if (r.length < 3) return fail("reason_required");
  const { data: changed, error } = await createAdminClient()
    .from("fin_expenses")
    .update({ status: "cancelada", cancel_reason: r, updated_by: ctx.userId })
    .eq("id", id)
    .neq("status", "cancelada")
    .select("id");
  if (error) return fail(dbError(error));
  if (!changed?.length) return fail("not_found");
  revalidateFinance();
  return { ok: true };
}

/**
 * Marks several expenses as paid on one date — e.g. paying a card invoice marks the purchases of that invoice as
 * paid; it never creates a new expense (plan v3 item 7, no double counting).
 */
export async function markExpensesPaid(ids: number[], paidDate: string, batchRef: string | null): Promise<{ ok: true; updated: number } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  if (!isDateKey(paidDate)) return fail("date_invalid");
  const clean = ids.filter((i) => Number.isInteger(i) && i > 0).slice(0, 500);
  if (!clean.length) return fail("nothing_selected");
  const { data, error } = await createAdminClient()
    .from("fin_expenses")
    .update({ paid_date: paidDate, payment_batch_ref: optText(batchRef, 120), updated_by: ctx.userId })
    .in("id", clean)
    .eq("status", "confirmada")
    .is("paid_date", null)
    .select("id");
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true, updated: data?.length ?? 0 };
}

/** Marks that an expense needs no document (e.g. a bank fee with no receipt), with the reason. */
export async function setDocumentsNotApplicable(id: number, notApplicable: boolean, reason: string | null): Promise<{ ok: true } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  const r = optText(reason, 300);
  if (notApplicable && (!r || r.length < 3)) return fail("reason_required");
  const { error } = await createAdminClient()
    .from("fin_expenses")
    .update({ docs_not_applicable: notApplicable, docs_na_reason: notApplicable ? r : null, updated_by: ctx.userId })
    .eq("id", id);
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}

/**
 * Confirms an expense paid with the partner's own money (plan v3 item 8): only then, with a document (or
 * "não aplicável") it becomes "reembolsável". Undo is allowed, with the audit keeping both steps.
 */
export async function confirmPartnerExpense(id: number, confirmed: boolean): Promise<{ ok: true } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  const admin = createAdminClient();
  const { data: cur } = await admin.from("fin_expenses").select("funding_source, status").eq("id", id).maybeSingle();
  if (!cur) return fail("not_found");
  if (cur.funding_source !== "socia" || cur.status !== "confirmada") return fail("not_partner_expense");
  const { error } = await admin
    .from("fin_expenses")
    .update({
      partner_confirmed_at: confirmed ? new Date().toISOString() : null,
      partner_confirmed_by: confirmed ? ctx.userId : null,
      updated_by: ctx.userId,
    })
    .eq("id", id);
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}

// ── Recurrences ────────────────────────────────────────────────────────────────────────────────────────────

export interface RecurrenceInput {
  id?: number | null;
  description: string;
  supplierName?: string | null;
  categoryId: number;
  amountCents: number;
  frequency: string;
  dueDay?: number | null;
  startMonth: string; // YYYY-MM
  endMonth?: string | null;
  paymentMethod?: string | null;
  fundingSource: string;
  costCenter?: string | null;
  notes?: string | null;
}

export async function saveRecurrence(input: RecurrenceInput): Promise<{ ok: true; id: number } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  if (!text(input.description, 300)) return fail("description_required");
  if (!optId(input.categoryId)) return fail("category_required");
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) return fail("amount_invalid");
  if (!oneOf(FREQUENCIES, input.frequency)) return fail("frequency_invalid");
  if (input.dueDay != null && !(Number.isInteger(input.dueDay) && input.dueDay >= 1 && input.dueDay <= 31)) return fail("due_day_invalid");
  if (!isMonthKey(input.startMonth)) return fail("competence_invalid");
  if (input.endMonth && (!isMonthKey(input.endMonth) || input.endMonth < input.startMonth)) return fail("end_month_invalid");
  if (input.paymentMethod && !oneOf(PAYMENT_METHODS, input.paymentMethod)) return fail("payment_method_invalid");
  if (!oneOf(FUNDING_SOURCES, input.fundingSource)) return fail("funding_required");
  if (input.costCenter && !oneOf(COST_CENTERS, input.costCenter)) return fail("cost_center_invalid");
  const admin = createAdminClient();
  const fields = {
    description: text(input.description, 300),
    supplier_id: await supplierIdFor(ctx, optText(input.supplierName, 160)),
    category_id: input.categoryId,
    amount_cents: input.amountCents,
    frequency: input.frequency,
    due_day: input.dueDay ?? null,
    start_month: monthToDate(input.startMonth),
    end_month: input.endMonth ? monthToDate(input.endMonth) : null,
    payment_method: input.paymentMethod || null,
    funding_source: input.fundingSource,
    cost_center: input.costCenter || null,
    notes: optText(input.notes),
    updated_by: ctx.userId,
  };
  if (input.id) {
    const { error } = await admin.from("fin_recurrences").update(fields).eq("id", input.id);
    if (error) return fail(dbError(error));
    revalidateFinance();
    return { ok: true, id: input.id };
  }
  const { data, error } = await admin.from("fin_recurrences").insert({ ...fields, created_by: ctx.userId }).select("id").single();
  if (error || !data) return fail(error ? dbError(error) : "save_failed");
  revalidateFinance();
  return { ok: true, id: data.id as number };
}

/** Ends a recurrence (no new "prevista" occurrence); occurrences already created stay as they are. */
export async function endRecurrence(id: number, reason: string): Promise<{ ok: true } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  const r = text(reason, 300);
  if (r.length < 3) return fail("reason_required");
  const { error } = await createAdminClient()
    .from("fin_recurrences")
    .update({ active: false, end_reason: r, updated_by: ctx.userId })
    .eq("id", id);
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}

// ── Documents ──────────────────────────────────────────────────────────────────────────────────────────────

export interface StartUploadInput {
  kind: "novo" | "versao";
  documentId?: number | null;
  replaceReason?: string | null;
  title?: string | null;
  docType?: string | null;
  referenceDate?: string | null;
  competenceMonth?: string | null;
  supplierName?: string | null;
  notes?: string | null;
  link?: { entityType: string; entityId: string } | null;
}

/** Step 1 of an upload: a private address for ONE file, valid for this administrator only. */
export async function startDocumentUpload(input: StartUploadInput): Promise<{ ok: true; path: string; signedUrl: string } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  if (input.kind === "versao" && (!optId(input.documentId) || text(input.replaceReason, 500).length < 3)) return fail("reason_required");
  if (input.docType && !oneOf(DOC_TYPES, input.docType)) return fail("doc_type_invalid");
  if (input.referenceDate && !isDateKey(input.referenceDate)) return fail("date_invalid");
  if (input.competenceMonth && !isMonthKey(input.competenceMonth)) return fail("competence_invalid");
  if (input.link && (!oneOf(LINK_ENTITY_TYPES, input.link.entityType) || !text(input.link.entityId, 80))) return fail("link_invalid");
  if (input.link && !(await linkTargetExists(oneOf(LINK_ENTITY_TYPES, input.link.entityType)!, text(input.link.entityId, 80)))) return fail("not_found");
  const purpose: UploadPurpose = {
    kind: input.kind,
    documentId: optId(input.documentId) ?? undefined,
    replaceReason: optText(input.replaceReason, 500) ?? undefined,
    title: optText(input.title, 200) ?? undefined,
    docType: (oneOf(DOC_TYPES, input.docType) ?? "outro"),
    referenceDate: input.referenceDate || null,
    competenceMonth: input.competenceMonth || null,
    supplierId: await supplierIdFor(ctx, optText(input.supplierName, 160)),
    notes: optText(input.notes),
    link: input.link ? { entityType: oneOf(LINK_ENTITY_TYPES, input.link.entityType)!, entityId: text(input.link.entityId, 80) } : null,
  };
  const r = await issueUploadTicket(ctx, purpose);
  if (!r.ok) return fail(r.error);
  return { ok: true, path: r.path, signedUrl: r.signedUrl };
}

/** Step 2: after the browser sent the file — real type, size and fingerprint are checked, then it is registered. */
export async function finishDocumentUpload(
  path: string,
  originalName: string,
): Promise<{ ok: true; documentId: number; versionNo: number; sameFileAs: { code: string; versionNo: number }[] } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  if (typeof path !== "string" || !/^\d{4}\/[0-9a-f-]{36}$/.test(path)) return fail("ticket_invalid");
  const r = await registerUpload(ctx, path, text(originalName, 255));
  if (!r.ok) return fail(r.error);
  revalidateFinance();
  return { ok: true, documentId: r.documentId, versionNo: r.versionNo, sameFileAs: r.sameFileAs };
}

export async function updateDocument(input: {
  id: number;
  title: string;
  docType: string;
  referenceDate?: string | null;
  competenceMonth?: string | null;
  supplierName?: string | null;
  notes?: string | null;
}): Promise<{ ok: true } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  if (!text(input.title, 200)) return fail("name_required");
  if (!oneOf(DOC_TYPES, input.docType)) return fail("doc_type_invalid");
  if (input.referenceDate && !isDateKey(input.referenceDate)) return fail("date_invalid");
  if (input.competenceMonth && !isMonthKey(input.competenceMonth)) return fail("competence_invalid");
  const { error } = await createAdminClient()
    .from("fin_documents")
    .update({
      title: text(input.title, 200),
      doc_type: input.docType,
      reference_date: input.referenceDate || null,
      competence_month: input.competenceMonth ? monthToDate(input.competenceMonth) : null,
      supplier_id: await supplierIdFor(ctx, optText(input.supplierName, 160)),
      notes: optText(input.notes),
      updated_by: ctx.userId,
    })
    .eq("id", input.id);
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}

export async function archiveDocument(id: number, reason: string): Promise<{ ok: true } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  const r = text(reason, 500);
  if (r.length < 3) return fail("reason_required");
  const { error } = await createAdminClient()
    .from("fin_documents")
    .update({ status: "arquivado", archive_reason: r, updated_by: ctx.userId })
    .eq("id", id);
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}

/** Links an existing document to a movement (e.g. a batch-uploaded receipt to its expense). */
export async function linkDocument(documentId: number, entityType: string, entityId: string): Promise<{ ok: true } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  const et = oneOf(LINK_ENTITY_TYPES, entityType);
  if (!optId(documentId) || !et || !text(entityId, 80)) return fail("link_invalid");
  if (!(await linkTargetExists(et, text(entityId, 80)))) return fail("not_found");
  const ok = await linkDocumentServer(ctx, documentId, et, text(entityId, 80));
  if (!ok) return fail("save_failed");
  revalidateFinance();
  return { ok: true };
}

/** Removes a link logically (kept in the history with the reason); the document itself stays. */
export async function unlinkDocument(linkId: number, reason: string): Promise<{ ok: true } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  const r = text(reason, 300);
  if (r.length < 3) return fail("reason_required");
  const { error } = await createAdminClient()
    .from("fin_document_links")
    .update({ removed_at: new Date().toISOString(), removed_by: ctx.userId, removed_reason: r, updated_by: ctx.userId })
    .eq("id", linkId)
    .is("removed_at", null);
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}

// ── Settings (typed in by an administrator; nothing presumed) ────────────────────────────────────────────

const SETTING_KEYS = ["data_abertura_empresa", "saldo_inicial", "percentual_provisao_tributos"] as const;

export async function saveFinanceSetting(key: string, value: unknown, note: string | null): Promise<{ ok: true } | Fail> {
  const ctx = await ctxOrFail();
  if (!ctx) return fail("unauthorized");
  const k = oneOf(SETTING_KEYS, key);
  if (!k) return fail("setting_invalid");
  if (k === "data_abertura_empresa" && !isDateKey(value)) return fail("date_invalid");
  if (k === "saldo_inicial") {
    const v = value as { date?: unknown; cents?: unknown } | null;
    if (!v || !isDateKey(v.date) || !Number.isInteger(v.cents)) return fail("setting_invalid");
  }
  if (k === "percentual_provisao_tributos" && !(typeof value === "number" && value >= 0 && value <= 100)) return fail("setting_invalid");
  const admin = createAdminClient();
  const { data: cur } = await admin.from("fin_settings").select("id").eq("key", k).maybeSingle();
  const { error } = cur
    ? await admin.from("fin_settings").update({ value, note: optText(note, 500), updated_by: ctx.userId }).eq("id", cur.id)
    : await admin.from("fin_settings").insert({ key: k, value, note: optText(note, 500), created_by: ctx.userId, updated_by: ctx.userId });
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}
