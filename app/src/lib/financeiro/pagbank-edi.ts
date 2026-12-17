// Financeiro v3 — Etapa 5: reader for PagBank's official EDI layout ("Extrato Eletrônico", spec v3.01 of 07/07/2026:
// Transacional and Financeiro extracts). Pure: no I/O. Karina 2026-12-16 (1a280ca83d802582): built on the official
// documentation and on simulated data; validating the real files is left for later.
//
// What the spec says and this reader follows:
//   • one line per event (sale, cancellation, chargeback, fee…) and per installment; values are unsigned and the sign
//     comes from the event type (`tipo_evento`) table. A value that arrives already negative is accepted (abs).
//   • the per-installment amount is `valor_parcela`; the transaction totals repeat on every installment line, so the
//     seller's fees (`valor_original_transacao` − `valor_liquido_transacao`) are put on the first installment only.
//   • dates arrive as "AAAA-MM-DD" (JSON) or "AAAAMMDD" (spec text); times as "HH:MM:SS" or "HHMMSS".
//   • `codigo_venda` = the order's reference_id (our order id for Revalida).
// Only financial fields are kept: no BIN, last digits, NSU, authorization code, TX ID or anything about the buyer.

export type EdiExtract = "transacional" | "financeiro";
export type MovementType = "venda" | "cancelamento" | "chargeback" | "disputa" | "taxa" | "ajuste" | "outro";

export interface EdiMovement {
  transaction_code: string;
  event_code: string;
  movement_type: MovementType;
  sign: 1 | -1;
  installment_no: number;
  installments_total: number | null;
  event_date: string;
  event_time: string;
  release_date: string | null;
  payment_method: "pix" | "boleto" | "credito" | "debito" | "outro" | null;
  gross_cents: number;
  fee_cents: number;
  net_cents: number;
  reference: string | null;
  sale_key: string | null;
  api_code: string | null;
  details: Record<string, string | number>;
}

export interface EdiIssue {
  line: number;
  code: string;
}

export interface EdiParseResult {
  ok: true;
  layout: "edi_json" | "edi_csv";
  extract: EdiExtract;
  simulated: boolean;
  rowsRead: number;
  movements: EdiMovement[];
  ignored: EdiIssue[];
  firstDay: string | null;
  lastDay: string | null;
}

export type EdiParseFail = { ok: false; code: string; line?: number };

/** Sign of each event type (spec table "Tipo Evento", column "Sinal"). */
export const EVENT_SIGN: Record<string, 1 | -1> = {
  "01": 1, "02": 1, "03": -1, "04": -1, "05": -1, "06": -1, "07": 1, "08": 1, "09": -1, "10": 1, "11": -1, "12": 1,
  "16": 1, "18": 1, "19": -1, "20": 1, "21": -1, "22": 1, "23": -1, "24": 1, "25": 1, "26": -1, "27": -1, "28": 1,
  "29": -1, "30": 1, "31": -1, "32": 1, "33": 1, "34": -1, "35": 1,
};

export function movementTypeOf(event: string): MovementType {
  if (event === "01") return "venda";
  if (event === "06") return "cancelamento";
  if (["05", "11", "12", "35"].includes(event)) return "chargeback";
  if (["09", "10"].includes(event)) return "disputa";
  if (["26", "27", "28"].includes(event)) return "taxa";
  if (["02", "03"].includes(event)) return "ajuste";
  return "outro";
}

/** Events that are not money movements of a sale: balances, custody blocks, deadline changes. Not imported. */
const INFORMATIONAL = new Set(["07", "08", "29", "30", "31", "32"]);

const METHOD: Record<string, EdiMovement["payment_method"]> = {
  "2": "boleto", "3": "credito", "8": "debito", "11": "pix", "14": "credito", "15": "debito",
};

/** Field names normalized: lower case, no underscores (accepts the legacy camelCase twins). */
const norm = (k: string) => k.trim().toLowerCase().replace(/[_\s]/g, "");

type Rec = Map<string, string>;

function toRec(o: Record<string, unknown>): Rec {
  const r: Rec = new Map();
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined && typeof v !== "object") r.set(norm(k), String(v).trim());
  return r;
}

const get = (r: Rec, ...names: string[]) => {
  for (const n of names) {
    const v = r.get(norm(n));
    if (v !== undefined && v !== "") return v;
  }
  return null;
};

export function parseEdiDate(v: string | null): string | null {
  if (!v) return null;
  const s = v.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (!m) {
    const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
    if (br) m = [s, br[3], br[2], br[1]] as unknown as RegExpExecArray;
  }
  if (!m) return null;
  const d = `${m[1]}-${m[2]}-${m[3]}`;
  const t = new Date(`${d}T00:00:00Z`);
  return Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== d ? null : d;
}

export function parseEdiTime(v: string | null): string {
  if (!v) return "";
  const s = v.trim();
  const m = /^(\d{2}):?(\d{2}):?(\d{2})$/.exec(s);
  return m ? `${m[1]}:${m[2]}:${m[3]}` : "";
}

/** "108.96", "108,96", "1.234,56", "-2.00" → cents, unsigned. null when not a number. */
export function parseEdiAmount(v: string | null): number | null {
  if (v === null) return null;
  let s = v.trim().replace(/^R\$\s*/, "").replace(/\s/g, "");
  if (!s) return null;
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Math.abs(Math.round(Number(s) * 100));
}

const intOf = (v: string | null) => (v !== null && /^\d+$/.test(v.trim()) ? Number(v.trim()) : null);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Our sale key for a `codigo_venda`: Revalida orders send their id as reference_id; a ClinAct key is matched as is. */
export function saleKeyFor(reference: string | null, known: Set<string>): string | null {
  if (!reference) return null;
  const ref = reference.trim();
  if (UUID.test(ref) && known.has(`revalida:${ref.toLowerCase()}`)) return `revalida:${ref.toLowerCase()}`;
  if (/^[A-Za-z0-9_-]{1,80}$/.test(ref) && known.has(`clinact:${ref}`)) return `clinact:${ref}`;
  return null;
}

function splitCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function recordsFromCsv(text: string): { recs: { line: number; rec: Rec }[] } | EdiParseFail {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const headerIdx = lines.findIndex((l) => l.trim() !== "");
  if (headerIdx < 0) return { ok: false, code: "pagbank_empty" };
  const header = lines[headerIdx];
  const sep = [";", "\t", ","].map((s) => ({ s, n: splitCsvLine(header, s).length })).sort((a, b) => b.n - a.n)[0].s;
  const cols = splitCsvLine(header, sep).map(norm);
  if (!cols.includes("codigotransacao") || !cols.includes("tipoevento")) return { ok: false, code: "pagbank_layout_unknown" };
  const recs: { line: number; rec: Rec }[] = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    if (lines[i].trim() === "") continue;
    const vals = splitCsvLine(lines[i], sep);
    const rec: Rec = new Map();
    cols.forEach((c, j) => {
      const v = (vals[j] ?? "").trim();
      if (v !== "") rec.set(c, v);
    });
    recs.push({ line: i + 1, rec });
  }
  return { recs };
}

function recordsFromJson(text: string): { recs: { line: number; rec: Rec }[]; simulated: boolean } | EdiParseFail {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return { ok: false, code: "pagbank_invalid_json" };
  }
  let rows: unknown[] | null = null;
  let simulated = false;
  if (Array.isArray(data)) rows = data;
  else if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    simulated = o.simulado === true;
    if (Array.isArray(o.detalhes)) rows = o.detalhes;
  }
  if (!rows) return { ok: false, code: "pagbank_layout_unknown" };
  const recs = rows.map((r, i) => ({ line: i + 1, rec: r && typeof r === "object" ? toRec(r as Record<string, unknown>) : new Map<string, string>() }));
  return { recs, simulated };
}

/**
 * Reads one EDI file. `forced` lets the administrator say which extract it is; otherwise it is recognized by its
 * fields (`data_movimentacao` exists only in the Financeiro). A Cashout file (tipo_registro 4) is refused: it carries
 * bank settlements, not movements of a sale.
 */
export function parseEdiFile(text: string, fileName: string, knownSaleKeys: Set<string>, forced?: EdiExtract | null): EdiParseResult | EdiParseFail {
  const isJson = /\.json$/i.test(fileName) || /^\s*[[{]/.test(text.replace(/^﻿/, ""));
  const parsed: { recs: { line: number; rec: Rec }[]; simulated?: boolean } | EdiParseFail = isJson ? recordsFromJson(text) : recordsFromCsv(text);
  if ("ok" in parsed) return parsed;
  const recs = parsed.recs;
  if (!recs.length) return { ok: false, code: "pagbank_empty" };
  if (recs.some((r) => get(r.rec, "tipo_registro") === "4")) return { ok: false, code: "pagbank_cashout" };
  const looksFinancial = recs.some((r) => get(r.rec, "data_movimentacao") !== null);
  const extract: EdiExtract = forced ?? (looksFinancial ? "financeiro" : "transacional");

  const movements: EdiMovement[] = [];
  const ignored: EdiIssue[] = [];
  for (const { line, rec } of recs) {
    const code = get(rec, "codigo_transacao");
    const evRaw = get(rec, "tipo_evento");
    if (!code || !evRaw || !/^\d{1,2}$/.test(evRaw)) {
      ignored.push({ line, code: "sem_identificacao" });
      continue;
    }
    const ev = evRaw.padStart(2, "0");
    if (!(ev in EVENT_SIGN)) {
      ignored.push({ line, code: "evento_desconhecido" });
      continue;
    }
    if (INFORMATIONAL.has(ev)) {
      ignored.push({ line, code: "evento_informativo" });
      continue;
    }
    const eventDate =
      extract === "financeiro"
        ? parseEdiDate(get(rec, "data_movimentacao")) ?? parseEdiDate(get(rec, "data_venda_ajuste"))
        : parseEdiDate(get(rec, "data_venda_ajuste")) ?? parseEdiDate(get(rec, "data_inicial_transacao"));
    const parcela = get(rec, "valor_parcela");
    const net = parseEdiAmount(parcela);
    if (!eventDate || net === null) {
      ignored.push({ line, code: !eventDate ? "data_invalida" : "valor_invalido" });
      continue;
    }
    const type = movementTypeOf(ev);
    const parcelaNo = intOf(get(rec, "parcela")) ?? 1;
    // A sale line is always an installment (≥ 1): one official Financeiro sample has "parcela" "0" on a sale.
    const installment = type === "venda" ? Math.max(1, parcelaNo) : parcelaNo;
    const plano = intOf(get(rec, "plano"));
    const prazo = get(rec, "pagamento_prazo");
    const qty = intOf(get(rec, "quantidade_parcelas", "quantidade_parcela"));
    const installmentsTotal = prazo === "M" ? (plano ?? qty) : 1;
    let gross = net;
    let fee = 0;
    if (type === "venda") {
      const total = parseEdiAmount(get(rec, "valor_total_transacao"));
      const liquido = parseEdiAmount(get(rec, "valor_liquido_transacao"));
      // Seller's fees of the whole transaction, put on the first installment only (the totals repeat on every line).
      if (total !== null && liquido !== null && installment <= 1 && total >= liquido) fee = total - liquido;
      gross = net + fee;
    } else if (type === "taxa") {
      fee = net;
      gross = 0;
    }
    const reference = get(rec, "codigo_venda");
    const method = METHOD[(get(rec, "meio_pagamento") ?? "").replace(/^0+/, "")] ?? (get(rec, "meio_pagamento") ? "outro" : null);
    const details: Record<string, string | number> = {};
    for (const [k, name] of [
      ["prazo", "pagamento_prazo"],
      ["plano", "plano"],
      ["status_pagamento", "status_pagamento"],
      ["arranjo_ur", "arranjo_ur"],
      ["codigo_ur", "codigo_ur"],
      ["codigo_cashout", "codigo_cashout"],
      ["cashout_debitado", "cashout_debitado"],
      ["data_prevista_pagamento", "data_prevista_pagamento"],
      ["data_venda_ajuste", "data_venda_ajuste"],
    ] as const) {
      const v = get(rec, name);
      if (v !== null) details[k] = v.slice(0, 80);
    }
    const transactionTotal = parseEdiAmount(get(rec, "valor_total_transacao"));
    if (transactionTotal !== null) details.valor_total_transacao_cents = transactionTotal;
    const original = parseEdiAmount(get(rec, "valor_original_transacao"));
    if (original !== null) details.valor_original_transacao_cents = original;

    movements.push({
      transaction_code: code.slice(0, 120),
      event_code: ev,
      movement_type: type,
      sign: EVENT_SIGN[ev],
      installment_no: installment,
      installments_total: installmentsTotal,
      event_date: eventDate,
      event_time: parseEdiTime(extract === "financeiro" ? get(rec, "hora_venda_ajuste") : get(rec, "hora_venda_ajuste", "hora_inicial_transacao")),
      release_date:
        extract === "financeiro" ? eventDate : parseEdiDate(get(rec, "data_prevista_pagamento")),
      payment_method: method,
      gross_cents: gross,
      fee_cents: fee,
      net_cents: net,
      reference: reference ? reference.slice(0, 120) : null,
      sale_key: saleKeyFor(reference, knownSaleKeys),
      api_code: (get(rec, "movimento_api_codigo") ?? "").slice(0, 64) || null,
      details,
    });
  }

  // Two lines with the same identity in one file: the last one wins (and the other is reported as repeated).
  const seen = new Map<string, number>();
  const unique: EdiMovement[] = [];
  for (const m of movements) {
    const k = [m.transaction_code, m.event_code, m.installment_no, m.event_date, m.event_time].join("|");
    if (seen.has(k)) {
      unique[seen.get(k)!] = m;
      ignored.push({ line: 0, code: "linha_repetida" });
    } else {
      seen.set(k, unique.length);
      unique.push(m);
    }
  }
  const days = unique.map((m) => m.event_date).sort();
  return {
    ok: true,
    layout: isJson ? "edi_json" : "edi_csv",
    extract,
    simulated: "simulated" in parsed && parsed.simulated === true,
    rowsRead: recs.length,
    movements: unique,
    ignored,
    firstDay: days[0] ?? null,
    lastDay: days[days.length - 1] ?? null,
  };
}

// ── Simulated files (test environment) ────────────────────────────────────────────────────────────────────────

export interface SimSale {
  key: string;
  chargedCents: number;
  paidDay: string;
  method: string | null;
  installments: number | null;
}

const hex32 = (seed: string) => {
  let h1 = 0x811c9dc5;
  let out = "";
  for (let round = 0; out.length < 32; round++) {
    for (const ch of seed + round) h1 = Math.imul(h1 ^ ch.charCodeAt(0), 0x01000193) >>> 0;
    out += h1.toString(16).padStart(8, "0");
  }
  return out.slice(0, 32).toUpperCase();
};

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const money = (c: number) => Math.round(c) / 100;

/**
 * A simulated EDI file (JSON, official field names) for the sales paid in [from, to], marked "simulado": true. Fees:
 * Pix 0.99 %, card 3.99 % + R$ 0,40 per sale; Pix settles the same day, card in 30 days (or monthly installments).
 * `extract` decides which lines: Transacional (the sales) or Financeiro (the settlements that fall in the period).
 */
export function buildSimulatedEdi(sales: SimSale[], from: string, to: string, extract: EdiExtract): string {
  const detalhes: Record<string, unknown>[] = [];
  for (const s of sales) {
    if (s.key.startsWith("revalida:") === false && !s.key.startsWith("clinact:")) continue;
    const ref = s.key.slice(s.key.indexOf(":") + 1);
    const pix = (s.method ?? "").toLowerCase().includes("pix");
    const n = pix ? 1 : Math.max(1, s.installments ?? 1);
    const fee = pix ? Math.round(s.chargedCents * 0.0099) : Math.round(s.chargedCents * 0.0399) + 40;
    const liquido = s.chargedCents - fee;
    const per = Math.floor(liquido / n);
    const code = hex32(s.key);
    for (let p = 1; p <= n; p++) {
      const valorParcela = p === n ? liquido - per * (n - 1) : per;
      const release = pix ? s.paidDay : addDays(s.paidDay, 30 * p);
      const base = {
        movimento_api_codigo: hex32(`${s.key}|${extract}|${p}`),
        tipo_registro: "1",
        estabelecimento: "000000000",
        data_inicial_transacao: s.paidDay,
        hora_inicial_transacao: "10:00:00",
        data_venda_ajuste: s.paidDay,
        hora_venda_ajuste: "10:00:05",
        tipo_evento: "1",
        tipo_transacao: "1",
        codigo_transacao: code,
        codigo_venda: ref,
        valor_total_transacao: money(s.chargedCents),
        valor_parcela: money(valorParcela),
        pagamento_prazo: n > 1 ? "M" : "U",
        plano: n > 1 ? String(n) : pix ? "0" : "30",
        parcela: String(p),
        quantidade_parcelas: pix ? "0" : String(n),
        data_prevista_pagamento: release,
        valor_original_transacao: money(s.chargedCents),
        taxa_intermediacao: money(fee - (pix ? 0 : 40)),
        tarifa_intermediacao: money(pix ? 0 : 40),
        valor_liquido_transacao: money(liquido),
        status_pagamento: "1",
        meio_pagamento: pix ? "11" : "3",
        instituicao_financeira: pix ? "BACEN" : "SIMULADO",
        canal_entrada: "W",
        meio_captura: "3",
      };
      if (extract === "transacional") {
        if (s.paidDay >= from && s.paidDay <= to) detalhes.push(base);
      } else if (release >= from && release <= to) {
        detalhes.push({ ...base, data_movimentacao: release, status_pagamento: "3" });
      }
    }
  }
  return JSON.stringify({ simulado: true, extrato: extract, periodo: { de: from, ate: to }, detalhes, pagination: { page: 1, totalPages: 1, totalElements: detalhes.length } }, null, 2);
}
