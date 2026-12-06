/**
 * "Quero adiantar mais 30 min" (Karina 2026-12-02): the extra time belongs to the DAY it was asked for.
 * The link carries that day (`?adiantar=30&dia=2026-12-05`); a saved link, a bookmark or a reload on a
 * later day carries no extra time. A reload on the same day keeps the same total (the value is the
 * day's total extra, never added again). Nothing is stored — the student's preferences never change.
 * Pure: the caller passes today's Brasília key (lib/br-date.ts todayKeyBR).
 */
export const EXTRA_STEPS = [30, 60, 90, 120] as const;

export function extraMinutesFor(adiantar: string | undefined, dia: string | undefined, todayKey: string): number {
  const n = Number(adiantar);
  if (!(EXTRA_STEPS as readonly number[]).includes(n)) return 0;
  return dia === todayKey ? n : 0;
}

export function nextExtraStep(extraMinutes: number): number | null {
  return EXTRA_STEPS.find((m) => m > extraMinutes) ?? null;
}

export function adiantarHref(nextExtraMinutes: number, todayKey: string): string {
  return `/app/plano?adiantar=${nextExtraMinutes}&dia=${todayKey}`;
}
