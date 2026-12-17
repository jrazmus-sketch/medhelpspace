import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadFinanceData } from "./etapa5-data";
import { loadProfileNames } from "./queries";
import { closableMonths, computeClosingSteps, financialDone, taxDone } from "./closing-steps";
import { addMonths, availableBalance, computeCashFlow, computeIndicators, computeProjection, lastDay, monthOf, monthsBetween, pagbankCovered } from "./indicators";
import { computeDivergences, isOpen } from "./reconcile";
import type { CashFlowMonth, CashFlowProjection, Indicator, MonthClosingView, YearClosingView } from "./etapa5-types";
import type { Divergence } from "./reconcile";

// Financeiro v3 — Etapa 5: what the Visão geral, Fechamento and PagBank screens receive.

async function openingDay(): Promise<string | null> {
  const { data } = await createAdminClient().from("fin_settings").select("value").eq("key", "data_abertura_empresa").maybeSingle();
  const v = data?.value;
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

export interface DashboardView {
  period: { from: string; to: string };
  indicators: Indicator[];
  cashFlow: CashFlowMonth[];
  projection: CashFlowProjection[];
  openDivergences: number;
  simulatedPagbank: boolean;
}

export async function loadDashboard(from: string, to: string, today: string): Promise<DashboardView> {
  const data = await loadFinanceData();
  const year = to.slice(0, 4);
  const cfFrom = `${year}-01`;
  const cfTo = monthOf(today) < `${year}-12` && year === today.slice(0, 4) ? monthOf(today) : `${year}-12`;
  return {
    period: { from, to },
    indicators: computeIndicators(data, { from, to }, today),
    cashFlow: computeCashFlow(data, monthsBetween(cfFrom, cfTo), today),
    projection: computeProjection(data, today),
    openDivergences: computeDivergences(data).filter((d) => d.reviewedNote === null).length,
    simulatedPagbank: data.pagbank.imports.some((i) => i.simulated),
  };
}

export interface ClosingListItem {
  month: string;
  status: "aberto" | "fechado";
  financialDone: boolean;
  taxDone: boolean;
  pending: number;
}
export interface ClosingListView {
  openingDay: string | null;
  months: ClosingListItem[];
  years: { year: number; status: "aberto" | "fechado" }[];
}

export async function loadClosingList(today: string): Promise<ClosingListView> {
  const [data, opening] = await Promise.all([loadFinanceData(), openingDay()]);
  const months = closableMonths(opening, today).map((m) => {
    const steps = computeClosingSteps(data, m);
    const row = data.closings.find((c) => c.kind === "mes" && c.start === `${m}-01`);
    return { month: m, status: row?.status ?? "aberto", financialDone: financialDone(steps), taxDone: taxDone(steps), pending: steps.filter((s) => s.state === "pendente").length };
  });
  const years: ClosingListView["years"] = [];
  if (opening) {
    for (let y = Number(today.slice(0, 4)) - 1; y >= Number(opening.slice(0, 4)); y--) {
      const row = data.closings.find((c) => c.kind === "ano" && c.start === `${y}-01-01`);
      years.push({ year: y, status: row?.status ?? "aberto" });
    }
  }
  return { openingDay: opening, months, years };
}

async function closingEvents(closingId: number | undefined): Promise<MonthClosingView["events"]> {
  if (!closingId) return [];
  const { data, error } = await createAdminClient().from("fin_closing_events").select("action, reason, at, actor").eq("closing_id", closingId).order("at", { ascending: false });
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  const names = await loadProfileNames(rows.map((r) => r.actor as string));
  return rows.map((r) => ({ action: r.action as "fechamento" | "reabertura", reason: (r.reason as string | null) ?? null, at: r.at as string, by: names.get(r.actor as string) ?? "—" }));
}

export async function loadMonthClosing(month: string, today: string): Promise<MonthClosingView | null> {
  const [data, opening] = await Promise.all([loadFinanceData(), openingDay()]);
  if (!closableMonths(opening, today).includes(month)) return null;
  const row = data.closings.find((c) => c.kind === "mes" && c.start === `${month}-01`);
  const confirmers = Object.values(row?.confirmations ?? {}).map((c) => c?.by);
  const names = await loadProfileNames(confirmers);
  const steps = computeClosingSteps(data, month, names);
  return {
    month,
    status: row?.status ?? "aberto",
    closedAt: row?.status === "fechado" ? row.closedAt : null,
    steps,
    financialDone: financialDone(steps),
    taxDone: taxDone(steps),
    bankBalanceCents: row?.bankBalanceCents ?? null,
    bankBalanceDay: row?.bankBalanceDay ?? null,
    computedBalance: availableBalance(data, row?.bankBalanceDay ?? lastDay(month), today),
    notes: row?.notes ?? null,
    events: await closingEvents(row?.id),
  };
}

export async function loadYearClosing(year: number, today: string): Promise<YearClosingView | null> {
  const [data, opening] = await Promise.all([loadFinanceData(), openingDay()]);
  if (!opening || year < Number(opening.slice(0, 4)) || year >= Number(today.slice(0, 4))) return null;
  const row = data.closings.find((c) => c.kind === "ano" && c.start === `${year}-01-01`);
  const months = monthsBetween(`${year}-01`, `${year}-12`).map((m) => {
    if (m < opening.slice(0, 7)) return { month: m, status: "fora" as const };
    const c = data.closings.find((x) => x.kind === "mes" && x.start === `${m}-01`);
    return { month: m, status: c?.status ?? ("aberto" as const) };
  });
  const ty = data.taxYears.find((y) => y.year === year);
  const defisAttached = !!ty && data.links.some((l) => l.entityType === "tributo_anual" && l.entityId === String(ty.id) && l.docType === "defis");
  const from = `${year}-01` < opening.slice(0, 7) ? opening.slice(0, 7) : `${year}-01`;
  return {
    year,
    status: row?.status ?? "aberto",
    closedAt: row?.status === "fechado" ? row.closedAt : null,
    months,
    defisAttached,
    allMonthsClosed: months.every((m) => m.status !== "aberto"),
    summary: computeIndicators(data, { from, to: `${year}-12` }, today).filter((i) =>
      ["faturamento", "despesas", "impostosApurados", "impostosPagos", "resultado", "saldoDisponivel"].includes(i.key),
    ),
    events: await closingEvents(row?.id),
  };
}

export interface PagbankView {
  imports: { id: number; fileName: string; layout: string; extract: "transacional" | "financeiro"; from: string; to: string; read: number; new: number; updated: number; unchanged: number; ignored: number; simulated: boolean; at: string; by: string }[];
  divergences: Divergence[];
  movementsCount: number;
  months: { month: string; covered: boolean; financial: boolean; sales: number; open: number }[];
}

export async function loadPagbankView(today: string): Promise<PagbankView> {
  const admin = createAdminClient();
  const [data, importsRes, opening] = await Promise.all([
    loadFinanceData(),
    admin
      .from("fin_pagbank_imports")
      .select("id, file_name, layout, extract, period_from, period_to, rows_read, rows_new, rows_updated, rows_unchanged, rows_ignored, simulated, created_at, created_by")
      .order("created_at", { ascending: false })
      .limit(200),
    openingDay(),
  ]);
  if (importsRes.error) throw new Error(importsRes.error.message);
  const rows = importsRes.data ?? [];
  const names = await loadProfileNames(rows.map((r) => r.created_by as string));
  const divergences = computeDivergences(data);
  const months: PagbankView["months"] = [];
  if (opening) {
    for (let m = monthOf(today); m >= monthOf(opening); m = addMonths(m, -1)) {
      const sales = data.sales.filter((s) => s.paidDay && monthOf(s.paidDay) === m).length;
      const covered = pagbankCovered(data, m, today);
      const financial = data.pagbank.imports.some((i) => i.extract === "financeiro" && i.from <= lastDay(m) && i.to >= `${m}-01`);
      const open = divergences.filter((d) => d.month === m && isOpen(d)).length;
      months.push({ month: m, covered, financial, sales, open });
    }
  }
  return {
    imports: rows.map((r) => ({
      id: r.id as number,
      fileName: r.file_name as string,
      layout: r.layout as string,
      extract: r.extract as "transacional" | "financeiro",
      from: r.period_from as string,
      to: r.period_to as string,
      read: r.rows_read as number,
      new: r.rows_new as number,
      updated: r.rows_updated as number,
      unchanged: r.rows_unchanged as number,
      ignored: r.rows_ignored as number,
      simulated: !!r.simulated,
      at: r.created_at as string,
      by: names.get(r.created_by as string) ?? "—",
    })),
    divergences,
    movementsCount: data.pagbank.movements.length,
    months,
  };
}
