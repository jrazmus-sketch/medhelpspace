"use server";

import { revalidatePath } from "next/cache";
import { dbError } from "@/lib/financeiro/errors";
import { createAdminClient } from "@/lib/supabase/admin";
import { todayKeyBR } from "@/lib/br-date";
import { isDateKey, isMonthKey } from "@/lib/financeiro/rules";
import { finAudit, getFinanceCtx } from "@/lib/financeiro/server";
import { loadFinanceData } from "@/lib/financeiro/etapa5-data";
import { CONFIRM_KEYS, closableMonths, computeClosingSteps, financialDone } from "@/lib/financeiro/closing-steps";
import { addMonths } from "@/lib/financeiro/indicators";

// Financeiro v3 — Etapa 5: monthly and annual closing (plan v3 item 16). Closing and reopening are written as events
// (fin_closing_events): the database moves the status, refuses a reopening without a reason, and — while a month is
// closed — refuses changes to its financial records. The steps are recomputed here, never trusted from the browser.

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });
type Ok = { ok: true };

function revalidateFinance() {
  revalidatePath("/admin/financeiro", "layout");
}

async function ensureClosing(kind: "mes" | "ano", start: string, userId: string): Promise<{ id: number; status: string; confirmations: Record<string, unknown> } | null> {
  const admin = createAdminClient();
  const read = () => admin.from("fin_closings").select("id, status, confirmations").eq("period_kind", kind).eq("period_start", start).maybeSingle();
  const { data } = await read();
  if (data) return data as never;
  const { error } = await admin.from("fin_closings").insert({ period_kind: kind, period_start: start, created_by: userId, updated_by: userId });
  if (error && !/duplicate key/i.test(error.message)) return null;
  const again = await read();
  return (again.data as never) ?? null;
}

async function openingDay(): Promise<string | null> {
  const { data } = await createAdminClient().from("fin_settings").select("value").eq("key", "data_abertura_empresa").maybeSingle();
  return isDateKey(data?.value) ? (data!.value as string) : null;
}

async function monthAllowed(month: string): Promise<boolean> {
  return isMonthKey(month) && closableMonths(await openingDay(), todayKeyBR()).includes(month);
}

/** Records (or withdraws) the confirmation a step asks for: steps 1, 4 and 7. */
export async function confirmClosingStep(month: string, step: number, confirmed: boolean): Promise<Ok | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  const key = CONFIRM_KEYS[step];
  if (!key || !(await monthAllowed(month))) return fail("selection_invalid");
  const row = await ensureClosing("mes", `${month}-01`, ctx.userId);
  if (!row) return fail("save_failed");
  if (row.status === "fechado") return fail("month_closed");
  const confirmations = { ...(row.confirmations ?? {}) } as Record<string, unknown>;
  if (confirmed) confirmations[key] = { by: ctx.userId, at: new Date().toISOString() };
  else delete confirmations[key];
  const { error } = await createAdminClient().from("fin_closings").update({ confirmations, updated_by: ctx.userId }).eq("id", row.id).eq("status", "aberto");
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}

/** The bank balance informed at the closing, to compare with the computed available balance; and the notes. */
export async function saveClosingBank(month: string, input: { cents: number | null; day: string | null; notes: string | null }): Promise<Ok | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (!(await monthAllowed(month))) return fail("selection_invalid");
  const cents = input.cents === null ? null : Number(input.cents);
  if (cents !== null && !Number.isInteger(cents)) return fail("amount_invalid");
  if (cents !== null && !isDateKey(input.day)) return fail("date_invalid");
  const row = await ensureClosing("mes", `${month}-01`, ctx.userId);
  if (!row) return fail("save_failed");
  if (row.status === "fechado") return fail("month_closed");
  const notes = typeof input.notes === "string" && input.notes.trim() ? input.notes.trim().slice(0, 2000) : null;
  const { error } = await createAdminClient()
    .from("fin_closings")
    .update({ bank_balance_cents: cents, bank_balance_date: cents === null ? null : input.day, notes, updated_by: ctx.userId })
    .eq("id", row.id)
    .eq("status", "aberto");
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}

export async function closeMonth(month: string): Promise<Ok | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (!(await monthAllowed(month))) return fail("selection_invalid");
  const row = await ensureClosing("mes", `${month}-01`, ctx.userId);
  if (!row) return fail("save_failed");
  const steps = computeClosingSteps(await loadFinanceData(), month);
  if (!financialDone(steps)) return fail("closing_steps_pending");
  const { error } = await createAdminClient().from("fin_closing_events").insert({ closing_id: row.id, action: "fechamento", actor: ctx.userId });
  if (error) return fail(dbError(error));
  await finAudit(ctx.userId, "fechamento_mensal", "fin_closings", row.id, { mes: month });
  revalidateFinance();
  return { ok: true };
}

export async function reopenMonth(month: string, reason: string): Promise<Ok | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  const r = typeof reason === "string" ? reason.trim() : "";
  if (r.length < 3) return fail("reason_required");
  if (!isMonthKey(month)) return fail("selection_invalid");
  const admin = createAdminClient();
  const { data: row } = await admin.from("fin_closings").select("id, status").eq("period_kind", "mes").eq("period_start", `${month}-01`).maybeSingle();
  if (!row) return fail("not_found");
  // A month inside a closed year is reopened only after the year.
  const { data: year } = await admin.from("fin_closings").select("status").eq("period_kind", "ano").eq("period_start", `${month.slice(0, 4)}-01-01`).maybeSingle();
  if (year?.status === "fechado") return fail("year_closed");
  const { error } = await admin.from("fin_closing_events").insert({ closing_id: row.id, action: "reabertura", reason: r.slice(0, 1000), actor: ctx.userId });
  if (error) return fail(dbError(error));
  await finAudit(ctx.userId, "reabertura_mensal", "fin_closings", row.id as number, { mes: month, motivo: r.slice(0, 1000) });
  revalidateFinance();
  return { ok: true };
}

/** Annual closing: every month of the year (from the opening) closed, and the DEFIS attached to the year. */
export async function closeYear(year: number): Promise<Ok | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  const opening = await openingDay();
  const today = todayKeyBR();
  if (!Number.isInteger(year) || !opening || year < Number(opening.slice(0, 4)) || year >= Number(today.slice(0, 4))) return fail("selection_invalid");
  const data = await loadFinanceData();
  const first = `${year}-01` < opening.slice(0, 7) ? opening.slice(0, 7) : `${year}-01`;
  for (let m = first; m <= `${year}-12`; m = addMonths(m, 1)) {
    if (!data.closings.some((c) => c.kind === "mes" && c.start === `${m}-01` && c.status === "fechado")) return fail("months_not_closed");
  }
  const ty = data.taxYears.find((y) => y.year === year);
  if (!ty || !data.links.some((l) => l.entityType === "tributo_anual" && l.entityId === String(ty.id) && l.docType === "defis")) return fail("defis_missing");
  const row = await ensureClosing("ano", `${year}-01-01`, ctx.userId);
  if (!row) return fail("save_failed");
  const { error } = await createAdminClient().from("fin_closing_events").insert({ closing_id: row.id, action: "fechamento", actor: ctx.userId });
  if (error) return fail(dbError(error));
  await finAudit(ctx.userId, "fechamento_anual", "fin_closings", row.id, { ano: year });
  revalidateFinance();
  return { ok: true };
}

export async function reopenYear(year: number, reason: string): Promise<Ok | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  const r = typeof reason === "string" ? reason.trim() : "";
  if (r.length < 3) return fail("reason_required");
  if (!Number.isInteger(year)) return fail("selection_invalid");
  const admin = createAdminClient();
  const { data: row } = await admin.from("fin_closings").select("id").eq("period_kind", "ano").eq("period_start", `${year}-01-01`).maybeSingle();
  if (!row) return fail("not_found");
  const { error } = await admin.from("fin_closing_events").insert({ closing_id: row.id, action: "reabertura", reason: r.slice(0, 1000), actor: ctx.userId });
  if (error) return fail(dbError(error));
  await finAudit(ctx.userId, "reabertura_anual", "fin_closings", row.id as number, { ano: year, motivo: r.slice(0, 1000) });
  revalidateFinance();
  return { ok: true };
}
