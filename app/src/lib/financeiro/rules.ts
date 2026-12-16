// Financeiro v3 (Karina 2026-12-16, plan v3 of 10/12/2026) — pure rules shared by the server, the screens and the
// tests. Nothing here touches the database or the network.

export const FIN_ROLES = ["super_admin", "billing_admin"] as const;
export const isFinanceRole = (role: string | null | undefined): boolean =>
  !!role && (FIN_ROLES as readonly string[]).includes(role);

export const PAYMENT_METHODS = ["pix", "boleto", "cartao_empresa", "cartao_socia", "debito", "transferencia"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const FUNDING_SOURCES = ["empresa", "socia"] as const;
export type FundingSource = (typeof FUNDING_SOURCES)[number];
export const COST_CENTERS = ["revalida", "clinact", "medhelp_60d", "geral"] as const;
export type CostCenter = (typeof COST_CENTERS)[number];
export const FREQUENCIES = ["mensal", "anual"] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export const DOC_TYPES = [
  "nota_fiscal_fornecedor",
  "recibo",
  "comprovante_pagamento",
  "fatura_cartao",
  "boleto",
  "contrato",
  "guia_tributo",
  "declaracao",
  "nfse_pdf",
  "nfse_xml",
  "relatorio_pagbank",
  "extrato_bancario",
  // Etapa 2 — Simples Nacional and NFS-e documents
  "pgdas_d",
  "recibo_pgdas",
  "extrato_apuracao",
  "guia_das",
  "comprovante_das",
  "retificacao",
  "defis",
  "recibo_defis",
  "nfse_cancelamento",
  "outro",
] as const;
export type DocType = (typeof DOC_TYPES)[number];

export const LINK_ENTITY_TYPES = ["despesa", "tributo", "nfse", "socia", "pagbank", "fechamento", "receita", "tributo_anual"] as const;
export type LinkEntityType = (typeof LINK_ENTITY_TYPES)[number];

export const PAYMENT_STATES = ["paga", "paga_pela_socia", "a_pagar", "vence_7_dias", "vencida", "prevista", "cancelada"] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];
export const DOCUMENT_STATES = ["ok", "pendente", "nao_aplicavel", "cancelada"] as const;
export type DocumentState = (typeof DOCUMENT_STATES)[number];
// The last two are set by Etapa 3 once a reimbursement is linked to the expense (partly / in full).
export const PARTNER_STATES = ["aguardando_documentacao", "aguardando_confirmacao", "reembolsavel", "reembolsado_parcial", "reembolsado"] as const;
export type PartnerState = (typeof PARTNER_STATES)[number];

/** 25 MB per file (plan v3 item 18: maximum size per file); the bucket enforces the same limit. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const FIN_BUCKET = "financeiro-documentos";
/** Signed address for viewing / downloading a file (plan v3 item 18: e.g. 5 minutes). */
export const SIGNED_DOWNLOAD_SECONDS = 5 * 60;

export const ALLOWED_CONTENT_TYPES = ["application/pdf", "application/xml", "image/jpeg", "image/png"] as const;
export type AllowedContentType = (typeof ALLOWED_CONTENT_TYPES)[number];
const EXT_FOR_TYPE: Record<AllowedContentType, string> = {
  "application/pdf": "pdf",
  "application/xml": "xml",
  "image/jpeg": "jpg",
  "image/png": "png",
};
export const extensionFor = (t: AllowedContentType) => EXT_FOR_TYPE[t];

/**
 * The real type of a file, from its first bytes (plan v3 item 18: "conferidos pelo conteúdo real do arquivo"),
 * never from its name or the type the browser declared. Null = not an accepted file.
 */
export function detectContentType(head: Uint8Array): AllowedContentType | null {
  const b = head;
  if (b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) {
    return "application/pdf"; // %PDF-
  }
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    return "image/png";
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  // XML: optional UTF-8 BOM, optional whitespace, then "<?xml" or a root element "<x".
  let i = 0;
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3;
  while (i < b.length && (b[i] === 0x20 || b[i] === 0x09 || b[i] === 0x0a || b[i] === 0x0d)) i++;
  if (i < b.length - 1 && b[i] === 0x3c) {
    const next = b[i + 1];
    const isLetter = (next >= 0x41 && next <= 0x5a) || (next >= 0x61 && next <= 0x7a);
    if (next === 0x3f || isLetter) {
      // A binary file that happens to start with "<" is refused: the first 512 bytes must be text.
      const end = Math.min(b.length, 512);
      for (let j = i; j < end; j++) {
        const c = b[j];
        if (c === 0x00) return null;
      }
      return "application/xml";
    }
  }
  return null;
}

const CPF_RE = /\d{3}[.\s_-]?\d{3}[.\s_-]?\d{3}[.\s_-]?\d{2}/g;

/** The original file name kept for display, without anything shaped like a CPF (plan v3 item 18: "Nomes sem CPF"). */
export function safeOriginalFilename(name: string): string {
  const base = (name || "arquivo").split(/[\\/]/).pop() ?? "arquivo";
  const cleaned = base.replace(CPF_RE, "[cpf]").replace(/[\u0000-\u001f]/g, "").trim();
  return (cleaned || "arquivo").slice(0, 180);
}

/** "1.234,56", "1234,56", "1234.56", "R$ 1.234,56" → 123456 cents; null when not a positive amount. */
export function parseBRLToCents(input: string): number | null {
  const s = (input ?? "").replace(/R\$|\s/g, "");
  if (!s) return null;
  let normalized: string;
  if (s.includes(",")) normalized = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) normalized = s.replace(/\./g, "");
  else normalized = s;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const cents = Math.round(Number(normalized) * 100);
  return Number.isFinite(cents) && cents > 0 ? cents : null;
}

export const isDateKey = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));
export const isMonthKey = (s: unknown): s is string => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

/** "2027-01-15" → "2027-01" ; competence month stored as the first day ("2027-01-01"). */
export const monthOfDate = (dateKey: string) => dateKey.slice(0, 7);
export const monthToDate = (monthKey: string) => `${monthKey}-01`;
export const dateToMonth = (firstDay: string) => firstDay.slice(0, 7);

export function addMonths(monthKey: string, n: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return `${ny}-${String(nm).padStart(2, "0")}`;
}

export function monthsBetween(fromMonth: string, toMonth: string): string[] {
  const out: string[] = [];
  for (let m = fromMonth; m <= toMonth && out.length < 600; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** The day of a month for a due day (31 → last day of a shorter month). */
export function dueDateFor(monthKey: string, dueDay: number | null): string | null {
  if (!dueDay) return null;
  const [y, m] = monthKey.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${monthKey}-${String(Math.min(dueDay, last)).padStart(2, "0")}`;
}

export interface RecurrenceShape {
  frequency: Frequency;
  start_month: string; // YYYY-MM-01
  end_month: string | null;
  active: boolean;
}

/**
 * The months a recurrence should have an occurrence for, up to (and including) `untilMonth` — the month after the
 * current one, so the next bill appears as "prevista" before it is due. Annual = the start month each year.
 * Capped, so a recurrence typed with a very old start never floods the list in one go.
 */
export function recurrenceMonths(r: RecurrenceShape, untilMonth: string, cap = 36): string[] {
  if (!r.active) return [];
  const start = dateToMonth(r.start_month);
  const end = r.end_month ? dateToMonth(r.end_month) : untilMonth;
  const last = end < untilMonth ? end : untilMonth;
  if (last < start) return [];
  const all = monthsBetween(start, last);
  const months = r.frequency === "anual" ? all.filter((m) => m.slice(5, 7) === start.slice(5, 7)) : all;
  return months.slice(-cap);
}

export interface DuplicateCandidate {
  id: number;
  code: string;
  supplier_id: number | null;
  amount_cents: number;
  expense_date: string;
  status: string;
}

/**
 * Possible duplicates (plan v3 item 7: a warning, never a block): same supplier, same amount and a date within
 * `windowDays` days, among expenses that are not cancelled.
 */
export function possibleDuplicates(
  candidate: { id?: number | null; supplier_id: number | null; amount_cents: number; expense_date: string },
  existing: DuplicateCandidate[],
  windowDays = 7,
): DuplicateCandidate[] {
  if (!candidate.supplier_id) return [];
  const t = Date.parse(`${candidate.expense_date}T12:00:00Z`);
  return existing.filter(
    (e) =>
      e.id !== candidate.id &&
      e.status !== "cancelada" &&
      e.supplier_id === candidate.supplier_id &&
      e.amount_cents === candidate.amount_cents &&
      Math.abs(Date.parse(`${e.expense_date}T12:00:00Z`) - t) <= windowDays * 86_400_000,
  );
}

export const formatCents = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
