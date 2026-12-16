"use server";

import { revalidatePath } from "next/cache";
import { dbError } from "@/lib/financeiro/errors";
import { createAdminClient } from "@/lib/supabase/admin";
import { todayKeyBR } from "@/lib/br-date";
import { isDateKey, isMonthKey, monthOfDate, monthToDate, monthsBetween } from "@/lib/financeiro/rules";
import { getFinanceCtx } from "@/lib/financeiro/server";

// Financeiro v3 — Etapa 2 (Tributos e notas fiscais), Karina 2026-12-16. The platform calculates no tax: official
// values come from the PGDAS-D / DAS and are typed in. Every action re-checks the role and returns a result.

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });
const text = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const optText = (v: unknown, max = 2000) => {
  const t = text(v, max);
  return t.length ? t : null;
};
const centsOrNull = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number.isInteger(v) && (v as number) >= 0 ? (v as number) : NaN);

function revalidateFinance() {
  revalidatePath("/admin/financeiro", "layout");
  revalidatePath("/admin/notas-fiscais");
}

/**
 * Creates the monthly periods from the company opening date (typed in Configurações) up to the current month.
 * Existing months are never touched. Without the opening date nothing is created (it is never presumed).
 */
export async function generateTaxPeriods(): Promise<{ ok: true; created: number } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  const admin = createAdminClient();
  const { data: setting } = await admin.from("fin_settings").select("value").eq("key", "data_abertura_empresa").maybeSingle();
  const opening = setting?.value as unknown;
  if (!isDateKey(opening)) return fail("opening_date_missing");
  const months = monthsBetween(monthOfDate(opening), monthOfDate(todayKeyBR()));
  const { data: existing } = await admin.from("fin_tax_periods").select("competence_month");
  const have = new Set((existing ?? []).map((e) => (e.competence_month as string).slice(0, 7)));
  const rows = months.filter((m) => !have.has(m)).map((m) => ({ competence_month: monthToDate(m), created_by: ctx.userId, updated_by: ctx.userId }));
  let created = 0;
  for (const row of rows) {
    const { error } = await admin.from("fin_tax_periods").insert(row);
    if (!error) created++;
    else if (!/duplicate key/i.test(error.message)) return fail("save_failed");
  }
  revalidateFinance();
  return { ok: true, created };
}

/** Adds one month by hand (e.g. a month before the opening date was typed in). */
export async function addTaxPeriod(competenceMonth: string): Promise<{ ok: true; id: number } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (!isMonthKey(competenceMonth)) return fail("competence_invalid");
  if (competenceMonth > monthOfDate(todayKeyBR())) return fail("competence_future");
  const { data, error } = await createAdminClient()
    .from("fin_tax_periods")
    .insert({ competence_month: monthToDate(competenceMonth), created_by: ctx.userId, updated_by: ctx.userId })
    .select("id")
    .single();
  if (error || !data) return fail(error && /duplicate key/i.test(error.message) ? "period_exists" : "save_failed");
  revalidateFinance();
  return { ok: true, id: data.id as number };
}

export interface TaxPeriodInput {
  id: number;
  noMovement: boolean;
  officialAmountCents: number | null;
  dueDate: string | null;
  paidDate: string | null;
  paidAmountCents: number | null;
  retificationInProgress: boolean;
  notes: string | null;
}

/**
 * Records what the PGDAS-D / DAS say for a month. A DAS paid in the following month is recorded here, in its
 * original competence, with no reopening of any financial closing.
 */
export async function saveTaxPeriod(input: TaxPeriodInput): Promise<{ ok: true } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  const official = centsOrNull(input.officialAmountCents);
  const paidAmount = centsOrNull(input.paidAmountCents);
  if (Number.isNaN(official) || Number.isNaN(paidAmount)) return fail("amount_invalid");
  if (input.dueDate && !isDateKey(input.dueDate)) return fail("date_invalid");
  if (input.paidDate && !isDateKey(input.paidDate)) return fail("date_invalid");
  if (input.noMovement && (official ?? 0) > 0) return fail("no_movement_with_tax");
  if (input.paidDate && !((official ?? 0) > 0)) return fail("payment_without_tax");
  if (paidAmount === 0) return fail("amount_invalid");
  const { data: changed, error } = await createAdminClient()
    .from("fin_tax_periods")
    .update({
      no_movement: !!input.noMovement,
      official_amount_cents: input.noMovement ? 0 : official,
      due_date: input.dueDate || null,
      paid_date: input.paidDate || null,
      paid_amount_cents: input.paidDate ? paidAmount : null,
      retification_in_progress: !!input.retificationInProgress,
      notes: optText(input.notes),
      updated_by: ctx.userId,
    })
    .eq("id", input.id)
    .select("id");
  if (error) return fail(dbError(error));
  if (!changed?.length) return fail("not_found");
  revalidateFinance();
  return { ok: true };
}

export async function saveTaxYear(year: number, notes: string | null): Promise<{ ok: true; id: number } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (!Number.isInteger(year) || year < 2000 || year > Number(todayKeyBR().slice(0, 4))) return fail("year_invalid");
  const admin = createAdminClient();
  const { data: cur } = await admin.from("fin_tax_years").select("id").eq("year", year).maybeSingle();
  if (cur) {
    const { error } = await admin.from("fin_tax_years").update({ notes: optText(notes), updated_by: ctx.userId }).eq("id", cur.id);
    if (error) return fail(dbError(error));
    revalidateFinance();
    return { ok: true, id: cur.id as number };
  }
  const { data, error } = await admin
    .from("fin_tax_years")
    .insert({ year, notes: optText(notes), created_by: ctx.userId, updated_by: ctx.userId })
    .select("id")
    .single();
  if (error || !data) return fail(error ? dbError(error) : "save_failed");
  revalidateFinance();
  return { ok: true, id: data.id as number };
}

// ── NFS-e substitutions (plan v3 item 10) ─────────────────────────────────────────────────────────────────

export async function saveNfseSubstitution(input: {
  product: string;
  saleRef: string;
  originalNumber: string;
  substituteNumber: string;
  eventDate: string;
  reason: string;
}): Promise<{ ok: true; id: number } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (input.product !== "revalida" && input.product !== "clinact") return fail("link_invalid");
  const saleRef = text(input.saleRef, 80);
  if (!saleRef) return fail("link_invalid");
  if (!text(input.originalNumber, 60) || !text(input.substituteNumber, 60)) return fail("number_required");
  if (text(input.originalNumber, 60) === text(input.substituteNumber, 60)) return fail("same_number");
  if (!isDateKey(input.eventDate)) return fail("date_invalid");
  if (text(input.reason, 500).length < 3) return fail("reason_required");
  const admin = createAdminClient();
  const table = input.product === "revalida" ? "orders" : "clinact_invoices";
  const { data: sale } = await admin.from(table).select("id").eq("id", input.product === "revalida" ? saleRef : Number(saleRef)).maybeSingle();
  if (!sale) return fail("not_found");
  const { data, error } = await admin
    .from("fin_nfse_substitutions")
    .insert({
      product: input.product,
      sale_ref: saleRef,
      original_number: text(input.originalNumber, 60),
      substitute_number: text(input.substituteNumber, 60),
      event_date: input.eventDate,
      reason: text(input.reason, 500),
      created_by: ctx.userId,
      updated_by: ctx.userId,
    })
    .select("id")
    .single();
  if (error || !data) return fail(error ? dbError(error) : "save_failed");
  revalidateFinance();
  return { ok: true, id: data.id as number };
}

/** A substitution typed by mistake is voided with a reason (never deleted). */
export async function voidNfseSubstitution(id: number, reason: string): Promise<{ ok: true } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (text(reason, 500).length < 3) return fail("reason_required");
  const { data: changed, error } = await createAdminClient()
    .from("fin_nfse_substitutions")
    .update({ status: "anulado", void_reason: text(reason, 500), updated_by: ctx.userId })
    .eq("id", id)
    .eq("status", "ativo")
    .select("id");
  if (error) return fail(dbError(error));
  if (!changed?.length) return fail("not_found");
  revalidateFinance();
  return { ok: true };
}
