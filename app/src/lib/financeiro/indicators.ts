import type { CashFlowMonth, CashFlowProjection, FinanceData, Indicator, IndicatorKey, Reason } from "./etapa5-types";

// Financeiro v3 — Etapa 5: the indicator panel (plan v3 item 15) and the cash flow (item 13). Pure functions over
// FinanceData. A figure that depends on a PagBank report not yet imported, or on a value not yet typed in, comes out
// "incompleto" (computed without that part, with the reason) or "pendente" (cannot be computed) — never as a zero.
// Each value is counted once: the DAS is not an expense category, reimbursements and other partner movements are not
// operating expenses, and partner-paid expenses count once, as expenses.

export const monthOf = (day: string) => day.slice(0, 7);
export const firstDay = (m: string) => `${m}-01`;
export function lastDay(m: string): string {
  const [y, mo] = m.split("-").map(Number);
  return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, "0")}`;
}
export function addMonths(m: string, k: number): string {
  const [y, mo] = m.split("-").map(Number);
  const t = y * 12 + (mo - 1) + k;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

const inMonths = (m: string | null, from: string, to: string) => !!m && m >= from && m <= to;
const inDays = (d: string | null, from: string, to: string) => !!d && d >= from && d <= to;
const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);

/** Partner movements that take money out of the company's account. */
const PARTNER_OUT = new Set(["reembolso", "pro_labore", "encargos_pro_labore", "distribuicao_lucros", "outra_retirada", "devolucao_emprestimo"]);
/** Partner movements that bring money into the company's account. */
const PARTNER_IN = new Set(["aporte", "emprestimo"]);
const PRO_LABORE = new Set(["pro_labore", "encargos_pro_labore"]);
const OPEN_PAYABLE = new Set(["a_pagar", "vence_7_dias", "vencida"]);

const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

/**
 * A month is covered when the Transacional extracts imported (the sales) span every day of it, in one file or in
 * several (the EDI is delivered one day at a time). The Financeiro only says when the money was released.
 * With `today`, the month in progress only needs to be covered through yesterday (PagBank delivers the EDI on D+1).
 */
export function pagbankCovered(data: FinanceData, m: string, today?: string): boolean {
  const a = firstDay(m);
  let b = lastDay(m);
  if (today) {
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    if (yesterday < b) b = yesterday;
    if (b < a) return true;
  }
  const spans = data.pagbank.imports
    .filter((i) => i.extract === "transacional" && i.to >= a && i.from <= b)
    .map((i) => [i.from, i.to] as const)
    .sort((x, y) => (x[0] < y[0] ? -1 : 1));
  let need = a;
  for (const [from, to] of spans) {
    if (from > need) return false;
    if (to >= need) need = nextDay(to);
    if (need > b) return true;
  }
  return need > b;
}

/** Months (of the list) that had sales and whose PagBank report was not imported. */
function uncoveredSalesMonths(data: FinanceData, months: string[], today?: string): string[] {
  const withSales = new Set(data.sales.filter((s) => s.paidDay).map((s) => monthOf(s.paidDay!)));
  return months.filter((m) => withSales.has(m) && !pagbankCovered(data, m, today));
}

const ok = (key: IndicatorKey, cents: number | null, extra: Partial<Indicator> = {}): Indicator => ({ key, state: "ok", cents, reasons: [], ...extra });

export interface Period {
  from: string; // YYYY-MM
  to: string; // YYYY-MM
}

export function computeIndicators(data: FinanceData, p: Period, today: string): Indicator[] {
  const d0 = firstDay(p.from);
  const d1 = lastDay(p.to);
  const months = monthsBetween(p.from, p.to);
  const snapshotDay = d1 < today ? d1 : today;

  // ── Revenue by competence ───────────────────────────────────────────────────────────────────────────
  const salesIn = data.sales.filter((s) => inMonths(s.competence, p.from, p.to));
  const noCompetence = data.sales.filter((s) => !s.competence && s.paidDay && inDays(s.paidDay, d0, d1));
  const faturamentoCents = sum(salesIn, (s) => s.chargedCents);
  const faturamento: Indicator = {
    key: "faturamento",
    state: noCompetence.length ? "incompleto" : "ok",
    cents: faturamentoCents,
    count: salesIn.length,
    reasons: noCompetence.length ? [{ code: "sem_competencia", count: noCompetence.length }] : [],
  };

  // ── PagBank-dependent figures ───────────────────────────────────────────────────────────────────────
  const anySales = data.sales.some((s) => s.paidDay && s.paidDay <= d1);
  const missingPb = uncoveredSalesMonths(data, months, today);
  const pbReason: Reason[] = missingPb.length ? [{ code: "pagbank_nao_importado", count: missingPb.length }] : [];
  const pbState = (): Indicator["state"] => (missingPb.length ? "pendente" : "ok");
  const pb = data.pagbank.movements;
  const sales = pb.filter((m) => m.type === "venda");
  const recebCents = sum(sales.filter((m) => m.settled && inDays(m.releaseDay, d0, d1)), (m) => m.grossCents);
  const taxasCents = sum(pb.filter((m) => inDays(m.eventDay, d0, d1)), (m) => m.feeCents);
  // Still to be received: sale installments not released yet, less the cancellations / chargebacks that happened
  // before the release (they only exist, unsettled, in the Transacional).
  const aReceberCents =
    sum(
      sales.filter((m) => m.eventDay <= snapshotDay && !(m.settled && m.releaseDay && m.releaseDay <= snapshotDay)),
      (m) => m.grossCents,
    ) + sum(pb.filter((m) => m.type !== "venda" && m.type !== "taxa" && !m.settled && m.eventDay <= snapshotDay), (m) => m.grossCents);
  const pbIndicator = (key: IndicatorKey, cents: number): Indicator => {
    if (!anySales) return ok(key, 0, { reasons: [{ code: "sem_vendas" }] });
    const st = pbState();
    return { key, state: st, cents: st === "pendente" ? null : cents, reasons: pbReason };
  };
  const recebimentos = pbIndicator("recebimentos", recebCents);
  const taxas = pbIndicator("taxas", taxasCents);
  const aReceber = pbIndicator("aReceber", aReceberCents);
  const liquidos = pbIndicator("liquidos", recebCents - taxasCents);

  // ── Operating expenses (competence) ─────────────────────────────────────────────────────────────────
  const live = data.expenses.filter((e) => e.paymentState !== "cancelada");
  const expIn = live.filter((e) => inMonths(e.competence, p.from, p.to) && e.paymentState !== "prevista");
  const forecasts = live.filter((e) => inMonths(e.competence, p.from, p.to) && e.paymentState === "prevista");
  const despesasCents = sum(expIn, (e) => e.amountCents);
  const despesas: Indicator = {
    key: "despesas",
    state: forecasts.length ? "incompleto" : "ok",
    cents: despesasCents,
    count: expIn.length,
    reasons: forecasts.length ? [{ code: "previstas_sem_confirmacao", count: forecasts.length }] : [],
  };

  // ── Taxes ───────────────────────────────────────────────────────────────────────────────────────────
  const taxesIn = data.taxes.filter((t) => inMonths(t.competence, p.from, p.to));
  const lastClosedMonth = addMonths(monthOf(today), -1);
  const pendingTax = taxesIn.filter((t) => !t.noMovement && t.officialCents === null && t.competence <= lastClosedMonth);
  const apuradosCents = sum(taxesIn, (t) => (t.noMovement ? 0 : t.officialCents ?? 0));
  const impostosApurados: Indicator = !taxesIn.length
    ? { key: "impostosApurados", state: "pendente", cents: null, reasons: [{ code: "sem_periodos_tributarios" }] }
    : {
        key: "impostosApurados",
        state: pendingTax.length ? "incompleto" : "ok",
        cents: apuradosCents,
        reasons: pendingTax.length ? [{ code: "apuracao_pendente", count: pendingTax.length }] : [],
      };
  const provisionFor = (cents: number) => (data.provisionPercent === null ? null : Math.round((cents * data.provisionPercent) / 100));
  const provisao = provisionFor(faturamentoCents);
  const impostosProvisionados: Indicator =
    provisao === null
      ? { key: "impostosProvisionados", state: "pendente", cents: null, reasons: [{ code: "percentual_nao_informado" }] }
      : { key: "impostosProvisionados", state: faturamento.state, cents: provisao, reasons: faturamento.reasons };
  const impostosPagos = ok(
    "impostosPagos",
    sum(data.taxes.filter((t) => inDays(t.paidDay, d0, d1)), (t) => t.paidCents ?? 0),
  );

  // ── Management result ───────────────────────────────────────────────────────────────────────────────
  const reasons: Reason[] = [];
  let incomplete = faturamento.state !== "ok" || despesas.state !== "ok";
  reasons.push(...faturamento.reasons, ...despesas.reasons);
  const estornosCents = sum(data.refunds.filter((r) => r.active && inDays(r.day, d0, d1)), (r) => r.amountCents);
  let taxesForResult = 0;
  let monthsWithoutTax = 0;
  for (const m of months) {
    const t = data.taxes.find((x) => x.competence === m);
    if (t && (t.noMovement || t.officialCents !== null)) {
      taxesForResult += t.noMovement ? 0 : t.officialCents!;
      continue;
    }
    const monthRevenue = sum(data.sales.filter((s) => s.competence === m), (s) => s.chargedCents);
    const prov = provisionFor(monthRevenue);
    if (prov !== null) taxesForResult += prov;
    else if (monthRevenue > 0) monthsWithoutTax++;
  }
  if (monthsWithoutTax) {
    incomplete = true;
    reasons.push({ code: "tributo_sem_valor", count: monthsWithoutTax });
  }
  if (taxas.state !== "ok") {
    incomplete = true;
    reasons.push(...taxas.reasons);
  }
  const proLaboreCents = sum(
    data.movements.filter((m) => m.active && PRO_LABORE.has(m.kind) && inMonths(m.competence ?? monthOf(m.day), p.from, p.to)),
    (m) => m.amountCents,
  );
  const resultadoCents = faturamentoCents - estornosCents - (taxas.cents ?? 0) - despesasCents - taxesForResult - proLaboreCents;
  const resultado: Indicator = { key: "resultado", state: incomplete ? "incompleto" : "ok", cents: resultadoCents, reasons: dedupe(reasons) };

  // ── Available balance, partner balance, payables, documents ─────────────────────────────────────────
  const saldoDisponivel = availableBalance(data, d1, today);
  const pbBal = data.partnerBalance;
  const saldoSocia = ok("saldoSocia", pbBal.reimbursableCents - pbBal.reimbursedCents + pbBal.loansCents - pbBal.loanRepaymentsCents);
  const payables = live.filter((e) => e.funding === "empresa" && OPEN_PAYABLE.has(e.paymentState));
  const taxDue = data.taxes.filter((t) => (t.situation === "a_vencer" || t.situation === "em_atraso") && (t.officialCents ?? 0) > 0);
  const contasPagar = ok("contasPagar", sum(payables, (e) => e.amountCents) + sum(taxDue, (t) => t.officialCents ?? 0), {
    count: payables.length + taxDue.length,
  });
  const docsPending =
    live.filter((e) => e.documentState === "pendente").length + data.taxes.filter((t) => t.missingDocs.length > 0 && t.competence <= monthOf(today)).length;
  const documentosPendentes = ok("documentosPendentes", null, { count: docsPending });

  return [
    faturamento,
    recebimentos,
    aReceber,
    taxas,
    liquidos,
    despesas,
    impostosProvisionados,
    impostosApurados,
    impostosPagos,
    resultado,
    saldoDisponivel,
    saldoSocia,
    contasPagar,
    documentosPendentes,
  ];
}

function dedupe(rs: Reason[]): Reason[] {
  const seen = new Map<string, Reason>();
  for (const r of rs) if (!seen.has(r.code)) seen.set(r.code, r);
  return [...seen.values()];
}

/**
 * Saldo financeiro disponível at the end of `endDay`: the opening balance typed in, plus the cash that came in (PagBank
 * releases, contributions and loans from the partner), minus the cash that went out (expenses paid by the company,
 * DAS paid, reimbursements, pró-labore and its charges, profit distributions, loan repayments, other withdrawals).
 */
export function availableBalance(data: FinanceData, endDay: string, today: string): Indicator {
  if (!data.openingBalance) return { key: "saldoDisponivel", state: "pendente", cents: null, reasons: [{ code: "saldo_inicial_nao_informado" }] };
  const start = data.openingBalance.day;
  if (endDay < start) return { key: "saldoDisponivel", state: "pendente", cents: null, reasons: [{ code: "antes_do_saldo_inicial" }] };
  const end = endDay < today ? endDay : today;
  const after = (d: string | null) => !!d && d > start && d <= end;
  const flows = cashLines(data, after);
  const months = monthsBetween(monthOf(start), monthOf(end));
  const missing = uncoveredSalesMonths(data, months, today);
  return {
    key: "saldoDisponivel",
    state: missing.length ? "incompleto" : "ok",
    cents: data.openingBalance.cents + flows.inCents - flows.outCents,
    reasons: missing.length ? [{ code: "pagbank_nao_importado", count: missing.length }] : [],
  };
}

/** Cash in / out for the days accepted by `inWindow`, by line. */
function cashLines(data: FinanceData, inWindow: (d: string | null) => boolean) {
  const lines: Record<string, number> = {};
  const add = (k: string, c: number) => (lines[k] = (lines[k] ?? 0) + c);
  for (const m of data.pagbank.movements) if (m.settled && inWindow(m.releaseDay)) add(m.type === "venda" ? "pagbank" : "pagbank_ajustes", m.netCents);
  for (const m of data.movements) {
    if (!m.active || !inWindow(m.day)) continue;
    if (PARTNER_IN.has(m.kind)) add(m.kind, m.amountCents);
    else if (PARTNER_OUT.has(m.kind)) add(m.kind, -m.amountCents);
  }
  for (const e of data.expenses) if (e.paymentState !== "cancelada" && e.funding === "empresa" && inWindow(e.paidDay)) add("despesas", -e.amountCents);
  for (const t of data.taxes) if (inWindow(t.paidDay)) add("das", -(t.paidCents ?? 0));
  const entries = Object.entries(lines);
  return {
    inCents: sum(entries.filter(([, c]) => c > 0), ([, c]) => c),
    outCents: Math.abs(sum(entries.filter(([, c]) => c < 0), ([, c]) => c)),
    lines: entries.map(([key, cents]) => ({ key, cents })),
  };
}

/** Realized cash flow, month by month (plan v3 item 13), by payment / availability date. */
export function computeCashFlow(data: FinanceData, months: string[], today?: string): CashFlowMonth[] {
  return months.map((m) => {
    const a = firstDay(m);
    const b = lastDay(m);
    const f = cashLines(data, (d) => inDays(d, a, b));
    return { month: m, inCents: f.inCents, outCents: f.outCents, inIncomplete: uncoveredSalesMonths(data, [m], today).length > 0, lines: f.lines };
  });
}

/** Projected cash flow: payables, taxes due and PagBank receivables in the next months (item 13). */
export function computeProjection(data: FinanceData, today: string, count = 3): CashFlowProjection[] {
  const first = monthOf(today);
  const pbKnown = !data.sales.some((s) => s.paidDay) || data.pagbank.imports.length > 0;
  return monthsBetween(first, addMonths(first, count - 1)).map((m) => {
    const a = firstDay(m);
    const b = lastDay(m);
    const due = (d: string | null) => {
      if (!d) return false;
      // Overdue items are projected in the current month.
      if (m === first) return d <= b;
      return d >= a && d <= b;
    };
    const payables = data.expenses.filter(
      (e) => e.funding === "empresa" && (OPEN_PAYABLE.has(e.paymentState) || e.paymentState === "prevista") && due(e.dueDay ?? e.day),
    );
    const taxes = data.taxes.filter((t) => !t.paidDay && (t.officialCents ?? 0) > 0 && due(t.dueDay));
    const receivables = data.pagbank.movements.filter((x) => x.type === "venda" && !x.settled && due(x.releaseDay));
    return {
      month: m,
      payablesCents: sum(payables, (e) => e.amountCents),
      taxesCents: sum(taxes, (t) => t.officialCents ?? 0),
      receivablesCents: pbKnown ? sum(receivables, (x) => x.netCents) : null,
    };
  });
}
