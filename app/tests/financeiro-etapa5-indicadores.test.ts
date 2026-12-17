import { test } from "node:test";
import assert from "node:assert/strict";
import type { FinanceData, PagbankMovement } from "@/lib/financeiro/etapa5-types";
import { addMonths, availableBalance, computeCashFlow, computeIndicators, computeProjection, lastDay, monthsBetween, pagbankCovered } from "@/lib/financeiro/indicators";
import { computeDivergences, isOpen } from "@/lib/financeiro/reconcile";
import { closableMonths, computeClosingSteps, financialDone, lastChangeOfMonth, taxDone } from "@/lib/financeiro/closing-steps";

// Financeiro v3 — Etapa 5: indicators, PagBank reconciliation and the 12 closing steps (pure functions).

function base(): FinanceData {
  return {
    sales: [],
    refunds: [],
    expenses: [],
    taxes: [],
    taxYears: [],
    movements: [],
    partnerBalance: { reimbursableCents: 0, reimbursedCents: 0, awaitingCents: 0, loansCents: 0, loanRepaymentsCents: 0 },
    openingBalance: null,
    provisionPercent: null,
    links: [],
    exportPackages: [],
    closings: [],
    pagbank: { imports: [], movements: [], reviewed: new Map() },
    nfseSubstitutions: [],
  };
}

const sale = (key: string, cents: number, paidDay: string, extra: Partial<FinanceData["sales"][number]> = {}): FinanceData["sales"][number] => ({
  key,
  chargedCents: cents,
  paidDay,
  competence: paidDay.slice(0, 7),
  availableDay: null,
  refunded: false,
  refundCents: null,
  nfseStatus: "issued",
  nfseNumber: "1",
  updatedAt: `${paidDay}T12:00:00Z`,
  ...extra,
});

const pbm = (code: string, saleKey: string | null, gross: number, fee: number, eventDay: string, releaseDay: string | null, extra: Partial<PagbankMovement> = {}): PagbankMovement => ({
  transactionCode: code,
  type: "venda",
  installmentNo: 1,
  installmentsTotal: 1,
  eventDay,
  releaseDay,
  settled: !!releaseDay,
  method: "pix",
  grossCents: gross,
  feeCents: fee,
  netCents: gross - fee,
  saleKey,
  ...extra,
});

const expense = (id: number, cents: number, competence: string, extra: Partial<FinanceData["expenses"][number]> = {}): FinanceData["expenses"][number] => ({
  id,
  code: `D-${id}`,
  description: "x",
  amountCents: cents,
  day: `${competence}-05`,
  competence,
  dueDay: `${competence}-10`,
  paidDay: `${competence}-10`,
  funding: "empresa",
  status: "paga",
  recurring: false,
  paymentState: "paga",
  documentState: "anexado",
  partnerState: null,
  updatedAt: `${competence}-10T12:00:00Z`,
  ...extra,
});

const byKey = (xs: ReturnType<typeof computeIndicators>) => new Map(xs.map((x) => [x.key, x]));

test("date helpers: lastDay, addMonths across years, monthsBetween", () => {
  assert.equal(lastDay("2026-02"), "2026-02-28");
  assert.equal(lastDay("2028-02"), "2028-02-29");
  assert.equal(addMonths("2025-12", 1), "2026-01");
  assert.equal(addMonths("2026-01", -1), "2025-12");
  assert.deepEqual(monthsBetween("2025-11", "2026-02"), ["2025-11", "2025-12", "2026-01", "2026-02"]);
});

test("PagBank figures are 'pendente' (never zero) when a month with sales has no imported report", () => {
  const d = base();
  d.sales.push(sale("o:1", 10000, "2026-11-03"));
  const ind = byKey(computeIndicators(d, { from: "2026-11", to: "2026-11" }, "2026-12-16"));
  for (const k of ["recebimentos", "taxas", "aReceber", "liquidos"] as const) {
    assert.equal(ind.get(k)!.state, "pendente", k);
    assert.equal(ind.get(k)!.cents, null, k);
    assert.equal(ind.get(k)!.reasons[0].code, "pagbank_nao_importado");
  }
  assert.equal(ind.get("faturamento")!.cents, 10000);
  assert.equal(ind.get("resultado")!.state, "incompleto");
});

test("with no sales at all, PagBank figures are zero with the 'sem_vendas' reason", () => {
  const ind = byKey(computeIndicators(base(), { from: "2026-11", to: "2026-11" }, "2026-12-16"));
  assert.equal(ind.get("recebimentos")!.state, "ok");
  assert.equal(ind.get("recebimentos")!.cents, 0);
  assert.equal(ind.get("recebimentos")!.reasons[0].code, "sem_vendas");
});

test("with the report imported: receipts by release date, fees by event date, receivables, net", () => {
  const d = base();
  d.sales.push(sale("o:1", 10000, "2026-11-03"), sale("o:2", 20000, "2026-11-28"));
  d.pagbank.imports.push({ id: 1, extract: "transacional", from: "2026-11-01", to: "2026-11-30", simulated: true });
  d.pagbank.movements.push(pbm("T1", "o:1", 10000, 99, "2026-11-03", "2026-11-03"), pbm("T2", "o:2", 20000, 500, "2026-11-28", "2026-12-28"));
  const ind = byKey(computeIndicators(d, { from: "2026-11", to: "2026-11" }, "2026-12-16"));
  assert.equal(ind.get("recebimentos")!.cents, 10000);
  assert.equal(ind.get("taxas")!.cents, 599);
  assert.equal(ind.get("aReceber")!.cents, 20000);
  assert.equal(ind.get("liquidos")!.cents, 10000 - 599);
  assert.equal(pagbankCovered(d, "2026-11"), true);
  assert.equal(pagbankCovered(d, "2026-12"), false);
});

test("expenses: forecasts and cancelled are left out; forecasts make the figure 'incompleto'", () => {
  const d = base();
  d.expenses.push(
    expense(1, 5000, "2026-11"),
    expense(2, 7000, "2026-11", { paymentState: "prevista", status: "prevista" }),
    expense(3, 9000, "2026-11", { paymentState: "cancelada" }),
    expense(4, 1000, "2026-11", { funding: "socia", paidDay: null }),
  );
  const ind = byKey(computeIndicators(d, { from: "2026-11", to: "2026-11" }, "2026-12-16"));
  assert.equal(ind.get("despesas")!.cents, 6000);
  assert.equal(ind.get("despesas")!.state, "incompleto");
  assert.deepEqual(ind.get("despesas")!.reasons, [{ code: "previstas_sem_confirmacao", count: 1 }]);
});

test("taxes: provision pending without the percentage; result uses the official amount over the provision", () => {
  const d = base();
  d.sales.push(sale("o:1", 100000, "2026-10-05"));
  d.pagbank.imports.push({ id: 1, extract: "transacional", from: "2026-10-01", to: "2026-10-31", simulated: true });
  d.pagbank.movements.push(pbm("T1", "o:1", 100000, 1000, "2026-10-05", "2026-10-05"));
  let ind = byKey(computeIndicators(d, { from: "2026-10", to: "2026-10" }, "2026-12-16"));
  assert.equal(ind.get("impostosProvisionados")!.state, "pendente");
  assert.equal(ind.get("impostosApurados")!.state, "pendente");
  assert.ok(ind.get("resultado")!.reasons.some((r) => r.code === "tributo_sem_valor"));

  d.provisionPercent = 6;
  ind = byKey(computeIndicators(d, { from: "2026-10", to: "2026-10" }, "2026-12-16"));
  assert.equal(ind.get("impostosProvisionados")!.cents, 6000);
  assert.equal(ind.get("resultado")!.cents, 100000 - 1000 - 6000);

  d.taxes.push({ id: 1, code: "T-1", competence: "2026-10", noMovement: false, officialCents: 4500, dueDay: "2026-11-20", paidDay: "2026-11-18", paidCents: 4500, situation: "pago", missingDocs: [], docTypes: [], updatedAt: "2026-11-18T00:00:00Z" });
  ind = byKey(computeIndicators(d, { from: "2026-10", to: "2026-10" }, "2026-12-16"));
  assert.equal(ind.get("impostosApurados")!.cents, 4500);
  assert.equal(ind.get("resultado")!.cents, 100000 - 1000 - 4500);
  assert.equal(ind.get("resultado")!.state, "ok");
  // The DAS is not an expense: paid in November, it is counted in November's "impostos pagos" only.
  const nov = byKey(computeIndicators(d, { from: "2026-11", to: "2026-11" }, "2026-12-16"));
  assert.equal(nov.get("impostosPagos")!.cents, 4500);
  assert.equal(nov.get("despesas")!.cents, 0);
});

test("result subtracts refunds and pró-labore; partner reimbursements are not expenses", () => {
  const d = base();
  d.sales.push(sale("o:1", 50000, "2026-10-05"));
  d.provisionPercent = 0;
  d.pagbank.imports.push({ id: 1, extract: "transacional", from: "2026-10-01", to: "2026-10-31", simulated: true });
  d.pagbank.movements.push(pbm("T1", "o:1", 50000, 0, "2026-10-05", "2026-10-05"));
  d.refunds.push({ saleKey: "o:1", day: "2026-10-20", amountCents: 10000, active: true, updatedAt: "2026-10-20T00:00:00Z" });
  d.movements.push(
    { id: 1, code: "S-1", kind: "pro_labore", day: "2026-10-30", competence: "2026-10", amountCents: 3000, classificationPending: false, active: true, updatedAt: "x" },
    { id: 2, code: "S-2", kind: "reembolso", day: "2026-10-30", competence: "2026-10", amountCents: 2000, classificationPending: false, active: true, updatedAt: "x" },
  );
  const ind = byKey(computeIndicators(d, { from: "2026-10", to: "2026-10" }, "2026-12-16"));
  assert.equal(ind.get("resultado")!.cents, 50000 - 10000 - 3000);
});

test("available balance: pending without opening balance; cash in/out after the opening day", () => {
  const d = base();
  assert.equal(availableBalance(d, "2026-11-30", "2026-12-16").state, "pendente");
  d.openingBalance = { day: "2026-10-31", cents: 100000 };
  assert.equal(availableBalance(d, "2026-10-15", "2026-12-16").reasons[0].code, "antes_do_saldo_inicial");
  d.expenses.push(expense(1, 5000, "2026-11"), expense(2, 7000, "2026-11", { funding: "socia" }));
  d.movements.push({ id: 1, code: "S-1", kind: "aporte", day: "2026-11-02", competence: null, amountCents: 20000, classificationPending: false, active: true, updatedAt: "x" });
  const b = availableBalance(d, "2026-11-30", "2026-12-16");
  assert.equal(b.state, "ok");
  assert.equal(b.cents, 100000 + 20000 - 5000);
});

test("cash flow by month and projection (overdue items in the current month)", () => {
  const d = base();
  d.expenses.push(expense(1, 5000, "2026-11"), expense(2, 3000, "2026-11", { paymentState: "vencida", paidDay: null, dueDay: "2026-11-25" }), expense(3, 2000, "2027-01", { paymentState: "a_pagar", paidDay: null, dueDay: "2027-01-10" }));
  const cf = computeCashFlow(d, ["2026-11"]);
  assert.equal(cf[0].outCents, 5000);
  assert.equal(cf[0].inIncomplete, false);
  const pr = computeProjection(d, "2026-12-16", 3);
  assert.deepEqual(pr.map((x) => x.month), ["2026-12", "2027-01", "2027-02"]);
  assert.equal(pr[0].payablesCents, 3000);
  assert.equal(pr[1].payablesCents, 2000);
});

test("reconciliation: transaction without sale, sale without transaction, different amount, reviewed note", () => {
  const d = base();
  d.sales.push(sale("o:1", 10000, "2026-11-03"), sale("o:2", 20000, "2026-11-10"), sale("o:3", 30000, "2026-11-12"));
  d.pagbank.imports.push({ id: 1, extract: "transacional", from: "2026-11-01", to: "2026-11-30", simulated: true });
  d.pagbank.movements.push(pbm("T1", "o:1", 10000, 0, "2026-11-03", "2026-11-03"), pbm("T9", null, 5000, 0, "2026-11-05", null), pbm("T3", "o:3", 29000, 0, "2026-11-12", null));
  const ds = computeDivergences(d);
  const kinds = ds.map((x) => `${x.kind}:${x.key}`).sort();
  assert.deepEqual(kinds, ["pedido_sem_transacao:sem_transacao:o:2", "transacao_sem_pedido:sem_pedido:T9", "valor_diferente:valor:o:3:29000"]);
  d.pagbank.reviewed.set("sem_pedido:T9", "Venda avulsa conferida");
  assert.equal(computeDivergences(d).filter(isOpen).length, 2);
});

test("reconciliation: installments compared only once all are in; uncovered months are not flagged", () => {
  const d = base();
  d.sales.push(sale("o:1", 30000, "2026-11-03"), sale("o:2", 10000, "2026-10-03"));
  d.pagbank.imports.push({ id: 1, extract: "transacional", from: "2026-11-01", to: "2026-11-30", simulated: true });
  d.pagbank.movements.push(pbm("T1", "o:1", 10000, 0, "2026-11-03", null, { installmentsTotal: 3, installmentNo: 1 }));
  assert.equal(computeDivergences(d).length, 0);
  d.pagbank.movements.push(pbm("T1", "o:1", 10000, 0, "2026-11-03", null, { installmentsTotal: 3, installmentNo: 2 }), pbm("T1", "o:1", 10000, 0, "2026-11-03", null, { installmentsTotal: 3, installmentNo: 3 }));
  assert.equal(computeDivergences(d).length, 0);
});

test("closing steps: confirmation needed for 1, 4 and 7; no sales → 2, 3 and 6 not applicable", () => {
  const d = base();
  let steps = computeClosingSteps(d, "2026-10");
  const s = (n: number) => steps.find((x) => x.n === n)!;
  assert.equal(s(1).state, "pendente");
  assert.ok(s(1).reasons.some((r) => r.code === "aguardando_confirmacao"));
  assert.equal(s(2).state, "nao_aplicavel");
  assert.equal(s(3).state, "nao_aplicavel");
  assert.equal(s(6).state, "nao_aplicavel");
  assert.equal(s(8).reasons[0].code, "periodo_nao_criado");
  assert.equal(financialDone(steps), false);

  const conf = { by: "u", at: "2026-11-01T00:00:00Z" };
  d.closings.push({ id: 1, kind: "mes", start: "2026-10-01", status: "aberto", confirmations: { receitas: conf, despesas: conf, socia: conf }, bankBalanceCents: null, bankBalanceDay: null, notes: null, closedAt: null });
  steps = computeClosingSteps(d, "2026-10");
  assert.equal(financialDone(steps), true);
  assert.equal(taxDone(steps), false);
});

test("closing steps: sales without PagBank report → 2 and 3 pending; without NFS-e → 6 pending", () => {
  const d = base();
  d.sales.push(sale("o:1", 10000, "2026-10-03", { nfseStatus: null }));
  const steps = computeClosingSteps(d, "2026-10");
  const s = (n: number) => steps.find((x) => x.n === n)!;
  assert.equal(s(2).reasons[0].code, "pagbank_nao_importado");
  assert.equal(s(3).state, "pendente");
  assert.equal(s(6).reasons[0].code, "venda_sem_nfse");
  // Report imported, the sale has no transaction: step 3 pending until that divergence is checked with a note.
  d.pagbank.imports.push({ id: 1, extract: "transacional", from: "2026-10-01", to: "2026-10-31", simulated: true });
  const s3 = () => computeClosingSteps(d, "2026-10").find((x) => x.n === 3)!;
  assert.equal(s3().state, "pendente");
  d.pagbank.reviewed.set("sem_transacao:o:1", "Conferida");
  assert.equal(s3().state, "concluida");
});

test("closing steps 8–11: documents, official amount, no-tax month, DAS paid", () => {
  const d = base();
  const tax = { id: 1, code: "T-1", competence: "2026-10", noMovement: false, officialCents: 4500 as number | null, dueDay: "2026-11-20", paidDay: null as string | null, paidCents: null as number | null, situation: "a_vencer", missingDocs: [], docTypes: ["pgdas_d", "recibo_pgdas", "extrato_apuracao", "guia_das"], updatedAt: "2026-11-01T00:00:00Z" };
  d.taxes.push(tax);
  let steps = computeClosingSteps(d, "2026-10");
  const s = (n: number) => steps.find((x) => x.n === n)!;
  assert.equal(s(8).state, "concluida");
  assert.equal(s(9).state, "concluida");
  assert.equal(s(10).state, "concluida");
  assert.deepEqual(s(11).reasons, [{ code: "das_nao_pago" }]);
  tax.paidDay = "2026-11-18";
  steps = computeClosingSteps(d, "2026-10");
  assert.deepEqual(s(11).reasons, [{ code: "falta_comprovante_das" }]);
  tax.docTypes.push("comprovante_das");
  steps = computeClosingSteps(d, "2026-10");
  assert.equal(s(11).state, "concluida");
  assert.equal(taxDone(steps), true);
  tax.noMovement = true;
  tax.officialCents = null;
  steps = computeClosingSteps(d, "2026-10");
  assert.equal(s(11).state, "nao_aplicavel");
});

test("closing step 12: package must cover the month with all 7 groups and be newer than the last change", () => {
  const d = base();
  d.expenses.push(expense(1, 5000, "2026-10", { updatedAt: "2026-11-05T00:00:00Z" }));
  const s12 = () => computeClosingSteps(d, "2026-10").find((x) => x.n === 12)!;
  assert.equal(s12().reasons[0].code, "pacote_nao_gerado");
  d.exportPackages.push({ id: 1, mode: "mes", from: "2026-10-01", to: "2026-10-31", groups: ["01", "02", "03"], status: "concluido", finishedAt: "2026-11-10T00:00:00Z" });
  assert.equal(s12().reasons[0].code, "pacote_nao_gerado");
  d.exportPackages.push({ id: 2, mode: "mes", from: "2026-10-01", to: "2026-10-31", groups: ["01", "02", "03", "04", "05", "06", "07"], status: "concluido", finishedAt: "2026-11-10T00:00:00Z" });
  assert.equal(s12().state, "concluida");
  d.links.push({ entityType: "despesa", entityId: "1", docType: "nota_fiscal", changedAt: "2026-11-12T00:00:00Z" });
  assert.equal(lastChangeOfMonth(d, "2026-10"), "2026-11-12T00:00:00Z");
  assert.equal(s12().reasons[0].code, "pacote_desatualizado");
});

test("closable months: opening month through the previous month, newest first", () => {
  assert.deepEqual(closableMonths(null, "2026-12-16"), []);
  assert.deepEqual(closableMonths("2026-09-15", "2026-12-16"), ["2026-11", "2026-10", "2026-09"]);
  assert.deepEqual(closableMonths("2025-06-04", "2026-01-02").at(-1), "2025-06");
});
