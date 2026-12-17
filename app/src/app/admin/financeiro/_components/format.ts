import { parseBRLToCents } from "@/lib/financeiro/rules";

// Display helpers for the Financeiro screens. Dates are calendar keys ("YYYY-MM-DD") and months are "YYYY-MM":
// they are re-ordered as text, never turned into a Date (a Date would shift them by the browser's timezone).

export const EM_DASH = "—";

/** "2027-01-15" → "15/01/2027". */
export function fmtDate(key: string | null | undefined): string {
  if (!key || !/^\d{4}-\d{2}-\d{2}/.test(key)) return EM_DASH;
  return key.slice(0, 10).split("-").reverse().join("/");
}

/** "2027-01" → "01/2027". */
export function fmtMonth(key: string | null | undefined): string {
  if (!key || !/^\d{4}-\d{2}/.test(key)) return EM_DASH;
  return `${key.slice(5, 7)}/${key.slice(0, 4)}`;
}

/** 123456 → "1234,56": the text a person edits in the amount field. */
export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

/**
 * Like parseBRLToCents but allows zero and a leading minus — an initial balance can be R$ 0,00 or negative.
 * Null = not an amount.
 */
export function parseSignedBRLToCents(input: string): number | null {
  const s = (input ?? "").trim();
  if (!s) return null;
  const negative = /^-/.test(s) || /^R\$\s*-/.test(s);
  const unsigned = s.replace(/-/g, "");
  if (/^(R\$)?\s*0+([.,]0{1,2})?$/.test(unsigned.trim())) return 0;
  const cents = parseBRLToCents(unsigned);
  if (cents == null) return null;
  return negative ? -cents : cents;
}

/** "6,5" / "6.5" / "6,50%" → 6.5 (two decimals); null when not a number. */
export function parsePercent(input: string): number | null {
  const s = (input ?? "").replace(/%|\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Math.round(Number(s) * 100) / 100;
  return Number.isFinite(n) ? n : null;
}

export function fmtPercent(n: number): string {
  return `${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`;
  return `${(n / (1024 * 1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} GB`;
}

/** The first 12 hex characters of a fingerprint; the full value goes in the title attribute. */
export const shortHash = (h: string) => (h ? `${h.slice(0, 12)}…` : EM_DASH);

/** Lower-case, accent-free text for searching ("Fatura" matches "fatura" and "FATURA"). */
export function searchKey(s: string | null | undefined): string {
  return (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}
