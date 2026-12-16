"use server";

import { revalidatePath } from "next/cache";
import { dbError } from "@/lib/financeiro/errors";
import { createAdminClient } from "@/lib/supabase/admin";
import { toDateKeyBR } from "@/lib/br-date";
import { isDateKey, isMonthKey, monthToDate } from "@/lib/financeiro/rules";
import { getFinanceCtx } from "@/lib/financeiro/server";
import { loadSales } from "@/lib/financeiro/revenue";

// Financeiro v3 — Etapa 3 (Receitas, competência e movimentações da sócia), Karina 2026-12-16.
// Orders and ClinAct invoices are only READ here; everything recorded lives in fin_* side tables. No fiscal rule is
// presumed: competence is typed in with a reason, and a refund's fiscal effect stays "a definir" until recorded.

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });
const text = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const optText = (v: unknown, max = 2000) => {
  const t = text(v, max);
  return t.length ? t : null;
};
// ClinAct invoice ids are text (PagBank "INVO_<uuid>"); same pattern as the CHECK in the Etapa 3 patch.
const SALE_KEY = /^(revalida:[0-9a-f-]{36}|clinact:[A-Za-z0-9_-]{1,80})$/;
const posInt = (v: unknown) => Number.isInteger(v) && (v as number) > 0;

function revalidateFinance() {
  revalidatePath("/admin/financeiro", "layout");
}

async function saleExists(saleKey: string): Promise<boolean> {
  const [product, ref] = saleKey.split(":");
  const admin = createAdminClient();
  const { data } =
    product === "revalida"
      ? await admin.from("orders").select("id").eq("id", ref).maybeSingle()
      : await admin.from("clinact_invoices").select("id").eq("id", ref).maybeSingle();
  return !!data;
}

// ── Revenue competence and availability ────────────────────────────────────────────────────────────────

/**
 * Records (or clears) the fiscal competence of a sale. Always with a reason, always audited — the change history is
 * kept by the audit trigger. Plan v3 item 4: until the accountant confirms the rule, nothing is filled in by itself.
 */
export async function setRevenueCompetence(
  saleKey: string,
  competenceMonth: string | null,
  reason: string,
): Promise<{ ok: true } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (!SALE_KEY.test(saleKey)) return fail("link_invalid");
  if (competenceMonth && !isMonthKey(competenceMonth)) return fail("competence_invalid");
  if (text(reason).length < 3) return fail("reason_required");
  if (!(await saleExists(saleKey))) return fail("not_found");
  const admin = createAdminClient();
  const value = competenceMonth ? monthToDate(competenceMonth) : null;
  const { data: cur } = await admin.from("fin_revenue_meta").select("id").eq("sale_key", saleKey).maybeSingle();
  const { error } = cur
    ? await admin
        .from("fin_revenue_meta")
        .update({ competence_month: value, competence_reason: value ? text(reason) : null, notes: value ? undefined : text(reason), updated_by: ctx.userId })
        .eq("id", cur.id)
    : await admin
        .from("fin_revenue_meta")
        .insert({ sale_key: saleKey, competence_month: value, competence_reason: value ? text(reason) : null, created_by: ctx.userId, updated_by: ctx.userId });
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}

/** The date the PagBank made the money available (typed in now; Etapa 5 fills it from the reports). */
export async function setRevenueAvailableDate(saleKey: string, availableDate: string | null): Promise<{ ok: true } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (!SALE_KEY.test(saleKey)) return fail("link_invalid");
  if (availableDate && !isDateKey(availableDate)) return fail("date_invalid");
  if (!(await saleExists(saleKey))) return fail("not_found");
  const admin = createAdminClient();
  const { data: cur } = await admin.from("fin_revenue_meta").select("id").eq("sale_key", saleKey).maybeSingle();
  const { error } = cur
    ? await admin.from("fin_revenue_meta").update({ available_date: availableDate, updated_by: ctx.userId }).eq("id", cur.id)
    : await admin.from("fin_revenue_meta").insert({ sale_key: saleKey, available_date: availableDate, created_by: ctx.userId, updated_by: ctx.userId });
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}

// ── Refunds and chargebacks ─────────────────────────────────────────────────────────────────────────────

/**
 * Records one automatic event for each refunded sale that has none yet (idempotent: unique per sale). The sale itself
 * is never changed. Dates come from the platform's own records; when unknown the event shows "data a confirmar".
 */
export async function syncRefundEvents(): Promise<{ ok: true; created: number; failed: number } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  const admin = createAdminClient();
  const sales = (await loadSales()).filter((s) => s.refund);
  const { data: existing, error: readError } = await admin.from("fin_refund_events").select("sale_key").eq("origin", "automatico");
  if (readError) return fail(dbError(readError));
  const have = new Set((existing ?? []).map((e) => e.sale_key as string));
  let created = 0;
  let failed = 0;
  for (const s of sales) {
    if (have.has(s.key) || !s.refund) continue;
    const kind =
      s.refund.kind === "chargeback" ? "chargeback" : s.refund.kind === "partial" ? "estorno_parcial" : s.refund.viaPlatform ? "estorno_plataforma" : "estorno_pagbank";
    const { error } = await admin.from("fin_refund_events").insert({
      sale_key: s.key,
      kind,
      event_date: s.refund.at ? toDateKeyBR(s.refund.at) : null,
      date_source: s.refund.at ? s.refund.atSource : "manual",
      amount_cents: s.refund.amountCents && s.refund.amountCents > 0 ? s.refund.amountCents : null,
      origin: "automatico",
      created_by: ctx.userId,
      updated_by: ctx.userId,
    });
    // One sale that cannot be recorded does not stop the others; the screen reports how many failed.
    if (!error) created++;
    else if (!/duplicate key/i.test(error.message)) failed++;
  }
  revalidateFinance();
  return { ok: true, created, failed };
}

export interface RefundEventInput {
  id?: number | null;
  saleKey: string;
  kind: string;
  eventDate: string | null;
  amountCents: number | null;
}

/** A manual event (e.g. a second partial refund) or the correction of the date / amount of an event. */
export async function saveRefundEvent(input: RefundEventInput): Promise<{ ok: true; id: number } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (!SALE_KEY.test(input.saleKey)) return fail("link_invalid");
  if (!["estorno_plataforma", "estorno_pagbank", "chargeback", "estorno_parcial"].includes(input.kind)) return fail("kind_invalid");
  if (input.eventDate && !isDateKey(input.eventDate)) return fail("date_invalid");
  if (input.amountCents !== null && !posInt(input.amountCents)) return fail("amount_invalid");
  if (!(await saleExists(input.saleKey))) return fail("not_found");
  const admin = createAdminClient();
  if (input.id) {
    const { error } = await admin
      .from("fin_refund_events")
      .update({ kind: input.kind, event_date: input.eventDate, ...(input.eventDate ? { date_source: "manual" } : {}), amount_cents: input.amountCents, updated_by: ctx.userId })
      .eq("id", input.id)
      .eq("status", "ativo");
    if (error) return fail(dbError(error));
    revalidateFinance();
    return { ok: true, id: input.id };
  }
  const { data, error } = await admin
    .from("fin_refund_events")
    .insert({
      sale_key: input.saleKey,
      kind: input.kind,
      event_date: input.eventDate,
      date_source: "manual",
      amount_cents: input.amountCents,
      origin: "manual",
      created_by: ctx.userId,
      updated_by: ctx.userId,
    })
    .select("id")
    .single();
  if (error || !data) return fail(error ? dbError(error) : "save_failed");
  revalidateFinance();
  return { ok: true, id: data.id as number };
}

/**
 * Records the fiscal treatment of a refund once the accountant defines it (e.g. rectification of the PGDAS-D of the
 * original competence, linked to that tax month). Never applied automatically.
 */
export async function setRefundFiscal(
  id: number,
  fiscalState: string,
  note: string | null,
  taxPeriodId: number | null,
): Promise<{ ok: true } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (!["a_definir", "retificacao_pgdas", "sem_ajuste", "outro"].includes(fiscalState)) return fail("kind_invalid");
  if (fiscalState !== "a_definir" && text(note).length < 3) return fail("reason_required");
  if (taxPeriodId !== null && !posInt(taxPeriodId)) return fail("link_invalid");
  const { data: changed, error } = await createAdminClient()
    .from("fin_refund_events")
    .update({ fiscal_state: fiscalState, fiscal_note: optText(note), fiscal_period_id: taxPeriodId, updated_by: ctx.userId })
    .eq("id", id)
    .eq("status", "ativo")
    .select("id");
  if (error) return fail(dbError(error));
  if (!changed?.length) return fail("not_found");
  revalidateFinance();
  return { ok: true };
}

export async function voidRefundEvent(id: number, reason: string): Promise<{ ok: true } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (text(reason).length < 3) return fail("reason_required");
  const { data: changed, error } = await createAdminClient()
    .from("fin_refund_events")
    .update({ status: "anulado", void_reason: text(reason), updated_by: ctx.userId })
    .eq("id", id)
    .eq("status", "ativo")
    .eq("origin", "manual")
    .select("id");
  if (error) return fail(dbError(error));
  if (!changed?.length) return fail("not_found");
  revalidateFinance();
  return { ok: true };
}

// ── Partner movements ───────────────────────────────────────────────────────────────────────────────────

const MOVEMENT_KINDS = [
  "reembolso",
  "aporte",
  "emprestimo",
  "devolucao_emprestimo",
  "pro_labore",
  "encargos_pro_labore",
  "distribuicao_lucros",
  "outra_retirada",
] as const;

export interface PartnerMovementInput {
  id?: number | null;
  kind: string;
  movementDate: string;
  competenceMonth: string | null;
  amountCents: number;
  description: string | null;
  classificationPending: boolean;
}

export async function savePartnerMovement(input: PartnerMovementInput): Promise<{ ok: true; id: number } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (!(MOVEMENT_KINDS as readonly string[]).includes(input.kind)) return fail("kind_invalid");
  if (!isDateKey(input.movementDate)) return fail("date_invalid");
  if (input.competenceMonth && !isMonthKey(input.competenceMonth)) return fail("competence_invalid");
  if ((input.kind === "pro_labore" || input.kind === "encargos_pro_labore") && !input.competenceMonth) return fail("competence_required");
  if (!posInt(input.amountCents)) return fail("amount_invalid");
  if (input.kind === "distribuicao_lucros" && text(input.description).length < 3) return fail("description_required");
  const row = {
    kind: input.kind,
    movement_date: input.movementDate,
    competence_month: input.competenceMonth ? monthToDate(input.competenceMonth) : null,
    amount_cents: input.amountCents,
    description: optText(input.description),
    classification_pending: input.kind === "outra_retirada" ? true : !!input.classificationPending,
    updated_by: ctx.userId,
  };
  const admin = createAdminClient();
  if (input.id) {
    // The kind of a reimbursement with expenses attached cannot change (the allocations would lose their meaning).
    const { data: cur } = await admin.from("fin_partner_movements").select("kind, status").eq("id", input.id).maybeSingle();
    if (!cur || cur.status !== "ativo") return fail("not_found");
    if (cur.kind === "reembolso" && input.kind !== "reembolso") {
      const { count } = await admin.from("fin_reimbursement_allocations").select("id", { count: "exact", head: true }).eq("movement_id", input.id).eq("status", "ativo");
      if ((count ?? 0) > 0) return fail("has_allocations");
    }
    const { error } = await admin.from("fin_partner_movements").update(row).eq("id", input.id);
    if (error) return fail(/FIN_REEMBOLSO_ACIMA/.test(error.message) ? "reimbursement_above" : "save_failed");
    revalidateFinance();
    return { ok: true, id: input.id };
  }
  const { data, error } = await admin.from("fin_partner_movements").insert({ ...row, created_by: ctx.userId }).select("id").single();
  if (error || !data) return fail(error ? dbError(error) : "save_failed");
  revalidateFinance();
  return { ok: true, id: data.id as number };
}

/** Cancelled with a reason, never deleted; its reimbursement allocations are voided with the same reason. */
export async function cancelPartnerMovement(id: number, reason: string): Promise<{ ok: true } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (text(reason).length < 3) return fail("reason_required");
  // One database statement voids the allocations and cancels the movement together (all or nothing).
  const { error } = await createAdminClient().rpc("fin_cancel_partner_movement", { p_id: id, p_reason: text(reason), p_actor: ctx.userId });
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}

/** Links a reimbursement to an expense paid by the partner (partial allowed; limits enforced by the database). */
export async function allocateReimbursement(movementId: number, expenseId: number, amountCents: number): Promise<{ ok: true } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (!posInt(movementId) || !posInt(expenseId)) return fail("link_invalid");
  if (!posInt(amountCents)) return fail("amount_invalid");
  const { error } = await createAdminClient()
    .from("fin_reimbursement_allocations")
    .insert({ movement_id: movementId, expense_id: expenseId, amount_cents: amountCents, created_by: ctx.userId, updated_by: ctx.userId });
  if (error) {
    if (/FIN_REEMBOLSO_ACIMA/.test(error.message)) return fail("reimbursement_above");
    if (/FIN_DESPESA_NAO_REEMBOLSAVEL/.test(error.message)) return fail("expense_not_reimbursable");
    if (/FIN_REEMBOLSO_INVALIDO/.test(error.message)) return fail("movement_not_reimbursement");
    return fail("save_failed");
  }
  revalidateFinance();
  return { ok: true };
}

export async function voidAllocation(id: number, reason: string): Promise<{ ok: true } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (text(reason).length < 3) return fail("reason_required");
  const { data: changed, error } = await createAdminClient()
    .from("fin_reimbursement_allocations")
    .update({ status: "anulado", void_reason: text(reason), updated_by: ctx.userId })
    .eq("id", id)
    .eq("status", "ativo")
    .select("id");
  if (error) return fail(dbError(error));
  if (!changed?.length) return fail("not_found");
  revalidateFinance();
  return { ok: true };
}

// ── Competence suggestion rule (plan v3 items 4 and 21) ─────────────────────────────────────────────────

const COMPETENCE_RULES = ["confirmacao_pagamento", "emissao_nfse"] as const;

/**
 * Records the revenue-recognition rule confirmed with the accountant. Until it is recorded, no competence is
 * suggested. The note says who confirmed it and when (e.g. "Contador, e-mail de 20/12/2026").
 */
export async function setCompetenceRule(rule: string | null, note: string): Promise<{ ok: true } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (rule !== null && !(COMPETENCE_RULES as readonly string[]).includes(rule)) return fail("kind_invalid");
  if (text(note).length < 3) return fail("reason_required");
  const admin = createAdminClient();
  const { data: cur } = await admin.from("fin_settings").select("key").eq("key", "regra_competencia").maybeSingle();
  const row = { value: rule, note: text(note), updated_by: ctx.userId };
  const { error } = cur
    ? await admin.from("fin_settings").update(row).eq("key", "regra_competencia")
    : await admin.from("fin_settings").insert({ key: "regra_competencia", ...row, created_by: ctx.userId });
  if (error) return fail(dbError(error));
  revalidateFinance();
  return { ok: true };
}

/**
 * Applies the recorded rule to the chosen sales that still have no competence (never overwrites one already set).
 * Each row keeps the reason "Regra: …" and goes to the audit history.
 */
export async function applyCompetenceSuggestion(saleKeys: string[]): Promise<{ ok: true; applied: number; skipped: number } | Fail> {
  const ctx = await getFinanceCtx();
  if (!ctx) return fail("unauthorized");
  if (!Array.isArray(saleKeys) || saleKeys.length === 0 || saleKeys.length > 2000 || !saleKeys.every((k) => SALE_KEY.test(k))) return fail("link_invalid");
  const admin = createAdminClient();
  const { data: setting } = await admin.from("fin_settings").select("value").eq("key", "regra_competencia").maybeSingle();
  const rule = setting?.value as string | null | undefined;
  if (!rule || !(COMPETENCE_RULES as readonly string[]).includes(rule)) return fail("competence_rule_missing");
  const wanted = new Set(saleKeys);
  const sales = (await loadSales()).filter((s) => wanted.has(s.key));
  const metaOf = new Map<string, { id: number; sale_key: string; competence_month: string | null }>();
  for (let i = 0; i < saleKeys.length; i += 100) {
    const { data: metas, error: mErr } = await admin.from("fin_revenue_meta").select("id, sale_key, competence_month").in("sale_key", saleKeys.slice(i, i + 100));
    if (mErr) return fail("save_failed");
    for (const m of metas ?? []) metaOf.set(m.sale_key as string, m as never);
  }
  let applied = 0;
  let skipped = 0;
  for (const s of sales) {
    const m = metaOf.get(s.key);
    if (m?.competence_month) { skipped++; continue; }
    const source = rule === "confirmacao_pagamento" ? s.paidAt : s.nfse.status === "issued" ? s.nfse.issuedAt : null;
    if (!source) { skipped++; continue; }
    const month = monthToDate(toDateKeyBR(source).slice(0, 7));
    const reason = rule === "confirmacao_pagamento" ? "Regra: mês da confirmação do pagamento" : "Regra: mês da emissão da NFS-e";
    const { error } = m
      ? await admin.from("fin_revenue_meta").update({ competence_month: month, competence_reason: reason, updated_by: ctx.userId }).eq("id", m.id)
      : await admin.from("fin_revenue_meta").insert({ sale_key: s.key, competence_month: month, competence_reason: reason, created_by: ctx.userId, updated_by: ctx.userId });
    if (error) return fail(dbError(error));
    applied++;
  }
  revalidateFinance();
  return { ok: true, applied, skipped: skipped + (saleKeys.length - sales.length) };
}
