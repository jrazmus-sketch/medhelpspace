import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSimulatedEdi, parseEdiAmount, parseEdiDate, parseEdiFile, parseEdiTime, saleKeyFor } from "@/lib/financeiro/pagbank-edi";
import { consolidatePagbank, type StoredPagbankRow } from "@/lib/financeiro/pagbank-consolidate";
import { pagbankCovered } from "@/lib/financeiro/indicators";
import type { FinanceData } from "@/lib/financeiro/etapa5-types";

// Financeiro v3 — Etapa 5: PagBank EDI reader (official layout v3.01), simulated files, consolidation and coverage.

const ORDER = "0b5d3a7e-1c2f-4a6b-9d8e-7f6a5b4c3d2e";
const KNOWN = new Set([`revalida:${ORDER}`]);

// A sale of the official sample 3 (3×, "M"): the totals repeat on every installment line.
const sample3 = {
  detalhes: [1, 2, 3].map((p) => ({
    movimento_api_codigo: `A${p}`,
    tipo_registro: "1",
    data_inicial_transacao: "2024-04-09",
    hora_inicial_transacao: "10:00:00",
    data_venda_ajuste: "2024-04-09",
    hora_venda_ajuste: "10:00:05",
    tipo_evento: "1",
    codigo_transacao: "TX3",
    codigo_venda: ORDER,
    valor_total_transacao: 300.0,
    valor_parcela: p === 3 ? 96.35 : 96.34,
    pagamento_prazo: "M",
    plano: "3",
    parcela: String(p),
    quantidade_parcelas: "3",
    data_prevista_pagamento: `2024-0${4 + p}-09`,
    valor_original_transacao: 300.0,
    taxa_intermediacao: 8.97,
    tarifa_intermediacao: 2.0,
    valor_liquido_transacao: 289.03,
    meio_pagamento: "3",
    cartao_bin: "520048",
    cartao_holder: "3917",
    nsu: "052908999403",
  })),
};

test("helpers: dates (ISO, AAAAMMDD, dd/mm/aaaa), times, amounts (unsigned, comma or point)", () => {
  assert.equal(parseEdiDate("2024-07-30"), "2024-07-30");
  assert.equal(parseEdiDate("20190225"), "2019-02-25");
  assert.equal(parseEdiDate("30/07/2024"), "2024-07-30");
  assert.equal(parseEdiDate("2024-02-30"), null);
  assert.equal(parseEdiTime("014706"), "01:47:06");
  assert.equal(parseEdiTime("14:35:04"), "14:35:04");
  assert.equal(parseEdiAmount("108.96"), 10896);
  assert.equal(parseEdiAmount("1.234,56"), 123456);
  assert.equal(parseEdiAmount("-2.00"), 200);
  assert.equal(parseEdiAmount("abc"), null);
  assert.equal(saleKeyFor(ORDER.toUpperCase(), KNOWN), `revalida:${ORDER}`);
  assert.equal(saleKeyFor("667667", KNOWN), null);
});

test("installments: one movement per line, fees on the first installment, sum of gross = ticket; no card data kept", () => {
  const r = parseEdiFile(JSON.stringify(sample3), "t.json", KNOWN);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.extract, "transacional");
  assert.equal(r.movements.length, 3);
  assert.deepEqual(r.movements.map((m) => m.fee_cents), [1097, 0, 0]);
  assert.equal(r.movements.reduce((a, m) => a + m.gross_cents, 0), 30000);
  assert.equal(r.movements.reduce((a, m) => a + m.net_cents, 0), 28903);
  assert.ok(r.movements.every((m) => m.sale_key === `revalida:${ORDER}` && m.installments_total === 3 && m.payment_method === "credito"));
  const flat = JSON.stringify(r.movements);
  for (const secret of ["520048", "3917", "052908999403"]) assert.ok(!flat.includes(secret), secret);
});

test("events: sign from the type table, cancel fee as 'taxa', informational lines and Cashout refused", () => {
  const rows = [
    { tipo_evento: "6", codigo_transacao: "TX9", data_venda_ajuste: "2024-05-02", data_movimentacao: "2024-05-02", valor_parcela: 57.67, parcela: "0" },
    { tipo_evento: "26", codigo_transacao: "TX9", data_venda_ajuste: "2024-05-02", data_movimentacao: "2024-05-02", valor_parcela: 0.8, parcela: "0" },
    { tipo_evento: "29", codigo_transacao: "TX9", data_venda_ajuste: "2024-05-02", data_movimentacao: "2024-05-02", valor_parcela: 10 },
    { tipo_evento: "99", codigo_transacao: "TX9", data_venda_ajuste: "2024-05-02", valor_parcela: 10 },
  ];
  const r = parseEdiFile(JSON.stringify({ detalhes: rows }), "f.json", KNOWN);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.extract, "financeiro");
  assert.deepEqual(
    r.movements.map((m) => [m.movement_type, m.sign, m.gross_cents, m.fee_cents, m.net_cents]),
    [
      ["cancelamento", -1, 5767, 0, 5767],
      ["taxa", -1, 0, 80, 80],
    ],
  );
  assert.deepEqual(r.ignored.map((i) => i.code).sort(), ["evento_desconhecido", "evento_informativo"]);
  const cash = parseEdiFile(JSON.stringify({ detalhes: [{ tipo_registro: "4", codigo_cashout: "X" }] }), "c.json", KNOWN);
  assert.deepEqual(cash, { ok: false, code: "pagbank_cashout" });
});

test("CSV with the technical names (any case, ';' and decimal comma); unknown layout refused", () => {
  const csv = "﻿CODIGO_TRANSACAO;TIPO_EVENTO;DATA_VENDA_AJUSTE;HORA_VENDA_AJUSTE;VALOR_PARCELA;VALOR_TOTAL_TRANSACAO;VALOR_LIQUIDO_TRANSACAO;CODIGO_VENDA;MEIO_PAGAMENTO\r\nTXP;01;20241105;101500;99,01;100,00;99,01;" + ORDER + ";11\r\n";
  const r = parseEdiFile(csv, "edi.csv", KNOWN);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.layout, "edi_csv");
  assert.equal(r.movements[0].event_date, "2024-11-05");
  assert.equal(r.movements[0].event_time, "10:15:00");
  assert.equal(r.movements[0].gross_cents, 10000);
  assert.equal(r.movements[0].fee_cents, 99);
  assert.equal(r.movements[0].payment_method, "pix");
  assert.deepEqual(parseEdiFile("Data;Descrição;Valor\n01/11/2024;Venda;100,00", "painel.csv", KNOWN), { ok: false, code: "pagbank_layout_unknown" });
  assert.deepEqual(parseEdiFile("{oops", "x.json", KNOWN), { ok: false, code: "pagbank_invalid_json" });
});

test("simulated files: marked, Transacional has the sales, Financeiro the releases in the period", () => {
  const sales = [
    { key: `revalida:${ORDER}`, chargedCents: 30000, paidDay: "2026-11-10", method: "credit_card", installments: 3 },
    { key: "revalida:11111111-2222-4333-8444-555555555555", chargedCents: 10000, paidDay: "2026-11-12", method: "pix", installments: 1 },
  ];
  const t = parseEdiFile(buildSimulatedEdi(sales, "2026-11-01", "2026-11-30", "transacional"), "sim-t.json", KNOWN);
  assert.ok(t.ok);
  if (!t.ok) return;
  assert.equal(t.simulated, true);
  assert.equal(t.movements.length, 4);
  assert.equal(t.movements.filter((m) => m.transaction_code === t.movements[0].transaction_code).reduce((a, m) => a + m.gross_cents, 0), 30000);
  const f = parseEdiFile(buildSimulatedEdi(sales, "2026-11-01", "2026-12-31", "financeiro"), "sim-f.json", KNOWN);
  assert.ok(f.ok);
  if (!f.ok) return;
  assert.equal(f.extract, "financeiro");
  // Pix the same day (12/11); card installment 1 on 10/12. Installments 2 and 3 fall after the period.
  assert.deepEqual(f.movements.map((m) => m.event_date).sort(), ["2026-11-12", "2026-12-10"]);
});

const row = (over: Partial<StoredPagbankRow>): StoredPagbankRow => ({
  extract: "transacional",
  transactionCode: "TX",
  eventCode: "01",
  type: "venda",
  sign: 1,
  installmentNo: 1,
  installmentsTotal: 1,
  eventDay: "2026-11-10",
  eventTime: "10:00:00",
  releaseDay: "2026-12-10",
  method: "credito",
  grossCents: 10000,
  feeCents: 439,
  netCents: 9561,
  saleKey: `revalida:${ORDER}`,
  ...over,
});

test("consolidation: a sale counted once; settled by the Financeiro line; events from the Financeiro when present", () => {
  let out = consolidatePagbank([row({})]);
  assert.equal(out.length, 1);
  assert.equal(out[0].settled, false);
  assert.equal(out[0].releaseDay, "2026-12-10");
  out = consolidatePagbank([row({}), row({ extract: "financeiro", eventDay: "2026-12-11", releaseDay: "2026-12-11", installmentNo: 0 })]);
  assert.equal(out.length, 1);
  assert.equal(out[0].settled, true);
  assert.equal(out[0].releaseDay, "2026-12-11");
  assert.equal(out[0].eventDay, "2026-11-10");
  assert.equal(out[0].feeCents, 439);
  // Cancellation in both extracts: only the Financeiro one (it moved money); fee event negative net, positive fee.
  out = consolidatePagbank([
    row({ eventCode: "06", type: "cancelamento", sign: -1, netCents: 5000, grossCents: 5000, feeCents: 0 }),
    row({ extract: "financeiro", eventCode: "06", type: "cancelamento", sign: -1, netCents: 5000, grossCents: 5000, feeCents: 0, eventDay: "2026-12-15" }),
    row({ extract: "financeiro", eventCode: "26", type: "taxa", sign: -1, netCents: 80, grossCents: 0, feeCents: 80, eventDay: "2026-12-15" }),
  ]);
  const cancel = out.filter((m) => m.type === "cancelamento");
  assert.equal(cancel.length, 1);
  assert.equal(cancel[0].netCents, -5000);
  assert.equal(cancel[0].settled, true);
  const fee = out.find((m) => m.type === "taxa")!;
  assert.equal(fee.feeCents, 80);
  assert.equal(fee.netCents, -80);
});

test("coverage: a month is covered by Transacional files that together span every day", () => {
  const d = { pagbank: { imports: [] as FinanceData["pagbank"]["imports"] } } as FinanceData;
  d.pagbank.imports.push({ id: 1, extract: "transacional", from: "2026-11-01", to: "2026-11-15", simulated: true });
  assert.equal(pagbankCovered(d, "2026-11"), false);
  d.pagbank.imports.push({ id: 2, extract: "financeiro", from: "2026-11-16", to: "2026-11-30", simulated: true });
  assert.equal(pagbankCovered(d, "2026-11"), false);
  d.pagbank.imports.push({ id: 3, extract: "transacional", from: "2026-11-17", to: "2026-12-05", simulated: true });
  assert.equal(pagbankCovered(d, "2026-11"), false);
  d.pagbank.imports.push({ id: 4, extract: "transacional", from: "2026-11-16", to: "2026-11-16", simulated: true });
  assert.equal(pagbankCovered(d, "2026-11"), true);
  // The month in progress: covered through yesterday (EDI on D+1); on the 1st there is nothing to cover yet.
  assert.equal(pagbankCovered(d, "2026-12"), false);
  assert.equal(pagbankCovered(d, "2026-12", "2026-12-06"), true);
  assert.equal(pagbankCovered(d, "2026-12", "2026-12-07"), false);
  assert.equal(pagbankCovered(d, "2027-01", "2027-01-01"), true);
});
