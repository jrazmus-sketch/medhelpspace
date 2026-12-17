import type { FinanceData } from "./etapa5-types";
import { monthOf, pagbankCovered } from "./indicators";

// Financeiro v3 — Etapa 5: PagBank reconciliation (plan v3 item 14). Pure: compares the imported movements with the
// platform's sales and lists what does not match, for a person to check. Never changes orders, payments, enrollments
// or access. A divergence an administrator marked as checked keeps its note and leaves the "open" list.

export type DivergenceKind = "transacao_sem_pedido" | "pedido_sem_transacao" | "valor_diferente";

export interface Divergence {
  key: string;
  kind: DivergenceKind;
  month: string;
  transactionCode: string | null;
  saleKey: string | null;
  expectedCents: number | null;
  foundCents: number | null;
  reviewedNote: string | null;
}

export function computeDivergences(data: FinanceData): Divergence[] {
  const out: Divergence[] = [];
  const note = (k: string) => data.pagbank.reviewed.get(k) ?? null;
  const saleByKey = new Map(data.sales.map((s) => [s.key, s]));
  const sales = data.pagbank.movements.filter((m) => m.type === "venda");

  // 1. Transactions with no sale on the platform.
  const seenCodes = new Set<string>();
  for (const m of sales) {
    if (m.saleKey && saleByKey.has(m.saleKey)) continue;
    if (seenCodes.has(m.transactionCode)) continue;
    seenCodes.add(m.transactionCode);
    const k = `sem_pedido:${m.transactionCode}`;
    const all = sales.filter((x) => x.transactionCode === m.transactionCode);
    out.push({
      key: k,
      kind: "transacao_sem_pedido",
      month: monthOf(m.eventDay),
      transactionCode: m.transactionCode,
      saleKey: null,
      expectedCents: null,
      foundCents: all.reduce((a, x) => a + x.grossCents, 0),
      reviewedNote: note(k),
    });
  }

  // 2. Paid sales of a month whose report was imported, with no transaction in it.
  const bySale = new Map<string, typeof sales>();
  for (const m of sales) if (m.saleKey) bySale.set(m.saleKey, [...(bySale.get(m.saleKey) ?? []), m]);
  for (const s of data.sales) {
    if (!s.paidDay) continue;
    const m = monthOf(s.paidDay);
    const found = bySale.get(s.key);
    if (!found) {
      if (!pagbankCovered(data, m)) continue;
      const k = `sem_transacao:${s.key}`;
      out.push({ key: k, kind: "pedido_sem_transacao", month: m, transactionCode: null, saleKey: s.key, expectedCents: s.chargedCents, foundCents: null, reviewedNote: note(k) });
      continue;
    }
    // 3. Different amounts: compared once every installment of the transaction is in.
    const total = found[0].installmentsTotal;
    if (total && new Set(found.map((x) => x.installmentNo)).size < total) continue;
    const gross = found.reduce((a, x) => a + x.grossCents, 0);
    if (gross !== s.chargedCents) {
      const k = `valor:${s.key}:${gross}`;
      out.push({ key: k, kind: "valor_diferente", month: m, transactionCode: found[0].transactionCode, saleKey: s.key, expectedCents: s.chargedCents, foundCents: gross, reviewedNote: note(k) });
    }
  }
  return out.sort((a, b) => (a.month === b.month ? a.key.localeCompare(b.key) : a.month < b.month ? 1 : -1));
}

export const isOpen = (d: Divergence) => d.reviewedNote === null;
