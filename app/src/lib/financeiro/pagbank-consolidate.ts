import type { PagbankMovement } from "./etapa5-types";

// Financeiro v3 — Etapa 5: from the stored EDI lines (Transacional + Financeiro) to the movements the indicators, the
// cash flow and the reconciliation read, each counted once. Pure.
//   • A sale installment is one movement: its sale data from the Transacional line (or the Financeiro one, when only
//     that was imported), "settled" with the Financeiro date when the Financeiro line exists, otherwise expected on
//     the Transacional "data prevista".
//   • Other events (cancellation, chargeback, fees, adjustments) come from the Financeiro when it has them (they moved
//     money, on that date); otherwise from the Transacional (not settled: they reduce what is still to be received).
//   • Signs: a cancellation / chargeback / debit fee is negative in netCents; fee events go to feeCents (positive when
//     charged, negative when returned).

export interface StoredPagbankRow {
  extract: "transacional" | "financeiro";
  transactionCode: string;
  eventCode: string;
  type: string;
  sign: number;
  installmentNo: number;
  installmentsTotal: number | null;
  eventDay: string;
  eventTime: string;
  releaseDay: string | null;
  method: string | null;
  grossCents: number;
  feeCents: number;
  netCents: number;
  saleKey: string | null;
}

export function consolidatePagbank(rows: StoredPagbankRow[]): PagbankMovement[] {
  const out: PagbankMovement[] = [];
  const sales = new Map<string, { t?: StoredPagbankRow; f?: StoredPagbankRow }>();
  const others = new Map<string, { t: StoredPagbankRow[]; f: StoredPagbankRow[] }>();
  for (const r of rows) {
    if (r.type === "venda") {
      const k = `${r.transactionCode}|${Math.max(1, r.installmentNo)}`;
      const g = sales.get(k) ?? {};
      if (r.extract === "transacional") g.t = r;
      else if (!g.f || r.eventDay < g.f.eventDay) g.f = r;
      sales.set(k, g);
    } else {
      const k = `${r.transactionCode}|${r.eventCode}`;
      const g = others.get(k) ?? { t: [], f: [] };
      (r.extract === "financeiro" ? g.f : g.t).push(r);
      others.set(k, g);
    }
  }
  for (const { t, f } of sales.values()) {
    const src = t ?? f!;
    out.push({
      transactionCode: src.transactionCode,
      type: "venda",
      installmentNo: Math.max(1, src.installmentNo),
      installmentsTotal: src.installmentsTotal,
      eventDay: t?.eventDay ?? f!.eventDay,
      releaseDay: f ? f.eventDay : t!.releaseDay,
      settled: !!f,
      method: src.method,
      grossCents: src.grossCents,
      feeCents: src.feeCents,
      netCents: src.netCents,
      saleKey: t?.saleKey ?? f?.saleKey ?? null,
    });
  }
  for (const g of others.values()) {
    const settled = g.f.length > 0;
    for (const r of settled ? g.f : g.t) {
      const s = r.sign < 0 ? -1 : 1;
      const fee = r.type === "taxa";
      out.push({
        transactionCode: r.transactionCode,
        type: r.type,
        installmentNo: r.installmentNo,
        installmentsTotal: r.installmentsTotal,
        eventDay: r.eventDay,
        releaseDay: settled ? r.eventDay : null,
        settled,
        method: r.method,
        grossCents: fee ? 0 : s * r.netCents,
        feeCents: fee ? -s * r.netCents : 0,
        netCents: s * r.netCents,
        saleKey: r.saleKey,
      });
    }
  }
  return out;
}
