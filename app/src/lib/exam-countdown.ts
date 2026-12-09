import { todayKeyBR, toDateKeyBR, diffDaysKey } from "@/lib/br-date";

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/**
 * The home page's "Até a prova" readout, counted in Brazilian calendar days (lib/br-date.ts), the same
 * way Meu Plano counts them. The old instant-based count showed one day fewer between 21h and 24h BRT,
 * and a date parsed as UTC midnight printed the day before on any server not running in UTC.
 * Nothing is shown until the exam date is confirmed (exam dates are an internal reference until then).
 */
export function examCountdown(
  testDate: string | null | undefined,
  dateConfirmed: boolean | null | undefined,
  now: Date = new Date(),
): { days: number; label: string } | null {
  if (!testDate || !dateConfirmed) return null;
  const key = toDateKeyBR(testDate);
  if (!key) return null;
  const [y, m, d] = key.split("-").map(Number);
  return { days: Math.max(0, diffDaysKey(todayKeyBR(now), key)), label: `${d} ${MONTHS[m - 1]} ${y}` };
}
