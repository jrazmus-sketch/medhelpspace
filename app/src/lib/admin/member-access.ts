// The access level of an enrollment, as the admin Members view shows it (MedHelp 60D independente, Etapa 2).
// Pure (no server-only, no database): the members page, the drawer, the server action and the tests all load it.
//
// The rule it mirrors is the database's (schema-patch-60d-etapa1-acesso.sql):
//   · 'completo'     preparação completa — the turma's window decides, exactly as before
//   · 'medhelp_60d'  MedHelp 60D independente — open through GREATEST(cohort.test_date, access_extended_until)
//                    (medhelp60_membership_is_open: br_today() <= that date)
//   · no level       no access — highlighted so nobody is left without one by mistake

import { addDaysKey, endOfDayBRIso } from "@/lib/br-date";

/** What the Members view shows for an enrollment. `none` = the row exists but holds no access level. */
export type EnrollmentAccessKind = "completo" | "medhelp_60d" | "none";

export function enrollmentAccessKind(level: unknown): EnrollmentAccessKind {
  if (level === "completo") return "completo";
  if (level === "medhelp_60d") return "medhelp_60d";
  return "none";
}

const dateKey = (v: unknown): string | null => {
  if (v == null || v === "") return null;
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};

/**
 * The last day a MedHelp 60D independente enrollment is open: the later of the turma's exam date and the extension an
 * admin set. null when neither exists (the database then treats the enrollment as closed).
 */
export function medhelp60EndKey(testDate: unknown, extendedUntil: unknown): string | null {
  const a = dateKey(testDate);
  const b = dateKey(extendedUntil);
  if (a && b) return a >= b ? a : b;
  return a ?? b;
}

/** The last instant of the last open day (23:59:59, Brazil time), so the status pill and the "days left" read the same
 *  way as for a turma window and the date shown is the right calendar day. */
export function medhelp60EndsAtIso(testDate: unknown, extendedUntil: unknown): string | null {
  const key = medhelp60EndKey(testDate, extendedUntil);
  return key ? new Date(Date.parse(endOfDayBRIso(key)) - 1000).toISOString() : null;
}

/**
 * Picks the enrollment that speaks for the student when a person has more than one row (normally one: "one student,
 * one enrollment"): the broadest right wins (completo > medhelp_60d > no level); among equals, the later row.
 */
export function pickEnrollment<T extends { level: unknown }>(rows: T[]): T | null {
  const rank = (r: T) => {
    const k = enrollmentAccessKind(r.level);
    return k === "completo" ? 2 : k === "medhelp_60d" ? 1 : 0;
  };
  let best: T | null = null;
  for (const r of rows) if (best === null || rank(r) >= rank(best)) best = r;
  return best;
}

export type ExtensionCheck = { ok: true; value: string | null } | { ok: false };

/**
 * Validates the date an admin types for "Acesso prorrogado até": empty/null clears it; otherwise a real calendar date
 * in YYYY-MM-DD, not earlier than today (Brazil). `todayKey` comes from lib/br-date.ts todayKeyBR().
 */
export function checkExtensionDate(input: unknown, todayKey: string): ExtensionCheck {
  if (input == null || input === "") return { ok: true, value: null };
  if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return { ok: false };
  // A real calendar day (rejects 2026-02-30 and 2026-13-45): the key survives a round trip through the calendar.
  try {
    if (addDaysKey(input, 0) !== input) return { ok: false };
  } catch {
    return { ok: false };
  }
  if (input < todayKey) return { ok: false };
  return { ok: true, value: input };
}
