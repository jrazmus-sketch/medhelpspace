import type { ClosingRow, ClosingStep, FinanceData, Reason, StepState } from "./etapa5-types";
import { addMonths, firstDay, lastDay, monthOf, pagbankCovered } from "./indicators";
import { computeDivergences, isOpen } from "./reconcile";

// Financeiro v3 — Etapa 5: the 12 steps of the monthly closing (plan v3 item 16). Steps 1–7 are the financial
// closing; steps 8–11 are the month's tax obligations, done in the following month, and do not hold the closing back.
// Step 12 (the accounting package) turns "desatualizado" again whenever something of the month changes after it.

/** Steps that also need a person's confirmation, and the key the confirmation is stored under. */
export const CONFIRM_KEYS: Record<number, string> = { 1: "receitas", 4: "despesas", 7: "socia" };
export const FINANCIAL_STEPS = [1, 2, 3, 4, 5, 6, 7];
export const TAX_STEPS = [8, 9, 10, 11];

const HREF: Record<number, string> = {
  1: "/admin/financeiro/receitas",
  2: "/admin/financeiro/pagbank",
  3: "/admin/financeiro/pagbank",
  4: "/admin/financeiro/despesas",
  5: "/admin/financeiro/despesas",
  6: "/admin/financeiro/notas-fiscais",
  7: "/admin/financeiro/socia",
  8: "/admin/financeiro/tributos",
  9: "/admin/financeiro/tributos",
  10: "/admin/financeiro/tributos",
  11: "/admin/financeiro/tributos",
  12: "/admin/financeiro/exportar",
};

const ALL_GROUPS = ["01", "02", "03", "04", "05", "06", "07"];
const inMonth = (d: string | null | undefined, m: string) => !!d && d.slice(0, 7) === m;

/** The last time anything of the month changed (records, their documents). */
export function lastChangeOfMonth(data: FinanceData, m: string): string | null {
  const stamps: string[] = [];
  const ids = { despesa: new Set<string>(), tributo: new Set<string>(), socia: new Set<string>(), venda: new Set<string>() };
  for (const e of data.expenses)
    if (e.competence === m) {
      stamps.push(e.updatedAt);
      ids.despesa.add(String(e.id));
    }
  for (const t of data.taxes)
    if (t.competence === m) {
      stamps.push(t.updatedAt);
      ids.tributo.add(String(t.id));
    }
  for (const x of data.movements)
    if (inMonth(x.day, m)) {
      stamps.push(x.updatedAt);
      ids.socia.add(String(x.id));
    }
  for (const s of data.sales)
    if (s.competence === m) {
      if (s.updatedAt) stamps.push(s.updatedAt);
      ids.venda.add(s.key);
    }
  for (const r of data.refunds) if (inMonth(r.day, m)) stamps.push(r.updatedAt);
  for (const l of data.links) {
    const set =
      l.entityType === "despesa" ? ids.despesa : l.entityType === "tributo" ? ids.tributo : l.entityType === "socia" ? ids.socia : l.entityType === "nfse" || l.entityType === "receita" ? ids.venda : null;
    if (set?.has(l.entityId)) stamps.push(l.changedAt);
  }
  return stamps.length ? stamps.sort().pop()! : null;
}

function step(n: number, state: StepState, reasons: Reason[], closing: ClosingRow | undefined, names: Map<string, string>): ClosingStep {
  const key = CONFIRM_KEYS[n];
  const c = key ? closing?.confirmations?.[key] : undefined;
  const needs = !!key;
  // A step that also needs confirmation is only "concluída" once confirmed.
  const final: StepState = needs && state === "concluida" && !c ? "pendente" : state;
  return {
    n,
    state: final,
    needsConfirmation: needs,
    confirmed: !!c,
    confirmedBy: c ? names.get(c.by) ?? undefined : undefined,
    reasons: needs && state === "concluida" && !c ? [...reasons, { code: "aguardando_confirmacao" }] : reasons,
    href: HREF[n],
  };
}

export function computeClosingSteps(data: FinanceData, m: string, names: Map<string, string> = new Map()): ClosingStep[] {
  const closing = data.closings.find((c) => c.kind === "mes" && c.start === firstDay(m));
  const steps: ClosingStep[] = [];
  const paidIn = data.sales.filter((s) => inMonth(s.paidDay, m));

  // 1. Revenue by competence.
  const noComp = paidIn.filter((s) => !s.competence).length;
  steps.push(step(1, noComp ? "pendente" : "concluida", noComp ? [{ code: "sem_competencia", count: noComp }] : [], closing, names));

  // 2–3. PagBank reconciliation and fees.
  const pbMonth = data.pagbank.movements.filter((x) => inMonth(x.eventDay, m));
  if (!paidIn.length && !pbMonth.length) {
    steps.push(step(2, "nao_aplicavel", [{ code: "sem_vendas" }], closing, names));
    steps.push(step(3, "nao_aplicavel", [{ code: "sem_vendas" }], closing, names));
  } else if (!pagbankCovered(data, m)) {
    steps.push(step(2, "pendente", [{ code: "pagbank_nao_importado", count: 1 }], closing, names));
    steps.push(step(3, "pendente", [{ code: "pagbank_nao_importado", count: 1 }], closing, names));
  } else {
    const open = computeDivergences(data).filter((d) => d.month === m && isOpen(d)).length;
    steps.push(step(2, open ? "pendente" : "concluida", open ? [{ code: "divergencias_abertas", count: open }] : [], closing, names));
    const matched = new Set(pbMonth.filter((x) => x.type === "venda" && x.saleKey).map((x) => x.saleKey));
    // A sale with no transaction whose divergence was checked (with a note) no longer holds the step back.
    const noFee = paidIn.filter((s) => !matched.has(s.key) && !data.pagbank.reviewed.has(`sem_transacao:${s.key}`)).length;
    steps.push(step(3, noFee ? "pendente" : "concluida", noFee ? [{ code: "transacao_sem_taxa", count: noFee }] : [], closing, names));
  }

  // 4. Expenses of the period: no forecast left unconfirmed (+ confirmation that all were recorded).
  const live = data.expenses.filter((e) => e.paymentState !== "cancelada");
  const forecasts = live.filter((e) => e.competence === m && e.paymentState === "prevista").length;
  steps.push(step(4, forecasts ? "pendente" : "concluida", forecasts ? [{ code: "previstas_sem_confirmacao", count: forecasts }] : [], closing, names));

  // 5. Documents: no expense of the month waiting for its document ("não aplicável" does not count).
  const docs = live.filter((e) => e.competence === m && e.documentState === "pendente").length;
  steps.push(step(5, docs ? "pendente" : "concluida", docs ? [{ code: "documentos_pendentes", count: docs }] : [], closing, names));

  // 6. Invoices: every sale of the month has its NFS-e (or was dispensed); a cancellation has its document.
  if (!paidIn.length) steps.push(step(6, "nao_aplicavel", [{ code: "sem_vendas" }], closing, names));
  else {
    const noNfse = paidIn.filter((s) => !["issued", "skipped", "cancelled"].includes(s.nfseStatus ?? "")).length;
    const cancelNoDoc = paidIn.filter(
      (s) => s.nfseStatus === "cancelled" && !data.links.some((l) => l.entityType === "nfse" && l.entityId === s.key && l.docType === "nfse_cancelamento"),
    ).length;
    const r: Reason[] = [];
    if (noNfse) r.push({ code: "venda_sem_nfse", count: noNfse });
    if (cancelNoDoc) r.push({ code: "cancelamento_sem_documento", count: cancelNoDoc });
    steps.push(step(6, r.length ? "pendente" : "concluida", r, closing, names));
  }

  // 7. Partner: movements classified, partner-paid expenses documented and confirmed (+ confirmation).
  const unclassified = data.movements.filter((x) => x.active && inMonth(x.day, m) && x.classificationPending).length;
  const partnerOpen = live.filter(
    (e) => e.competence === m && e.funding === "socia" && (e.partnerState === "aguardando_documentacao" || e.partnerState === "aguardando_confirmacao"),
  ).length;
  const r7: Reason[] = [];
  if (unclassified) r7.push({ code: "classificacao_pendente", count: unclassified });
  if (partnerOpen) r7.push({ code: "despesa_socia_pendente", count: partnerOpen });
  steps.push(step(7, r7.length ? "pendente" : "concluida", r7, closing, names));

  // 8–11. Tax obligations of the competence.
  const t = data.taxes.find((x) => x.competence === m);
  if (!t) {
    for (const n of TAX_STEPS) steps.push(step(n, "pendente", [{ code: "periodo_nao_criado" }], closing, names));
  } else {
    const has = (d: string) => t.docTypes.includes(d);
    const miss = (ds: string[]): Reason[] => ds.filter((d) => !has(d)).map((d) => ({ code: `falta_${d}` }));
    const r8 = miss(["pgdas_d", "recibo_pgdas"]);
    steps.push(step(8, r8.length ? "pendente" : "concluida", r8, closing, names));
    const official = t.noMovement || t.officialCents !== null;
    steps.push(step(9, official ? "concluida" : "pendente", official ? [] : [{ code: "valor_oficial_pendente" }], closing, names));
    const r10 = miss(["extrato_apuracao"]);
    steps.push(step(10, r10.length ? "pendente" : "concluida", r10, closing, names));
    const withoutTax = t.noMovement || t.officialCents === 0;
    if (withoutTax) steps.push(step(11, "nao_aplicavel", [{ code: "sem_imposto" }], closing, names));
    else {
      const r11 = miss(["guia_das"]);
      if (!t.paidDay) r11.push({ code: "das_nao_pago" });
      else r11.push(...miss(["comprovante_das"]));
      steps.push(step(11, r11.length ? "pendente" : "concluida", r11, closing, names));
    }
  }

  // 12. Accounting package generated after the month's last change.
  const a = firstDay(m);
  const b = lastDay(m);
  const pkgs = data.exportPackages.filter(
    (p) => p.status === "concluido" && p.mode !== "datas" && p.from <= a && p.to >= b && ALL_GROUPS.every((g) => p.groups.includes(g)) && p.finishedAt,
  );
  const latest = pkgs.map((p) => p.finishedAt!).sort().pop() ?? null;
  const changed = lastChangeOfMonth(data, m);
  if (!latest) steps.push(step(12, "pendente", [{ code: "pacote_nao_gerado" }], closing, names));
  else if (changed && changed > latest) steps.push(step(12, "pendente", [{ code: "pacote_desatualizado" }], closing, names));
  else steps.push(step(12, "concluida", [], closing, names));

  return steps;
}

export const financialDone = (steps: ClosingStep[]) => steps.filter((s) => FINANCIAL_STEPS.includes(s.n)).every((s) => s.state !== "pendente");
export const taxDone = (steps: ClosingStep[]) => steps.filter((s) => TAX_STEPS.includes(s.n)).every((s) => s.state !== "pendente");

/** The months a closing can exist for: from the company's opening month to the month before the current one. */
export function closableMonths(openingDay: string | null, today: string): string[] {
  if (!openingDay) return [];
  const out: string[] = [];
  const last = addMonths(monthOf(today), -1);
  for (let m = monthOf(openingDay); m <= last; m = addMonths(m, 1)) out.push(m);
  return out.reverse();
}
