// MedHelp 60D independente — Etapa 7, arquitetura do upgrade (Karina 2026-12-08, test environment only).
//
// The administrative upgrade of a MedHelp 60D independente enrollment to the full preparation (completo) of the SAME
// edition. The database decides everything (schema-patch-60d-etapa7-upgrade.sql: admin_upgrade_medhelp60_to_completo,
// admin_undo_medhelp60_upgrade); this module only names the outcomes, checks the reason the admin types and mirrors
// the phase rule so the screen can explain it. NO financial rule lives here or anywhere in the upgrade: no price,
// discount, credit of the amount paid or charge (Karina: "não estão autorizadas regras financeiras automáticas").
//
// Pure and client-safe: no imports.

/** Who may run it. Default: super_admin only (billing_admin is not allowed until Karina says otherwise). */
export const MEDHELP60_UPGRADE_ROLES = ["super_admin"] as const;

/** Every refusal the database can give an upgrade, in the order it checks them. */
export const UPGRADE_ERRORS = [
  "FORBIDDEN",
  "REASON_REQUIRED",
  "NOT_FOUND",
  "ALREADY_UPGRADED",
  "NOT_A_MEDHELP60_ENROLLMENT",
  "HAS_PASSAGE",
  "ORIGIN_ORDER_NOT_PAID",
  "MEDHELP60_ENROLLMENT_ENDED",
  "EDITION_ENDED",
  "OTHER_ENROLLMENT_IN_FORCE",
  "UPGRADE_ORDER_INVALID",
  // Decision 4 (Karina 2026-12-09): the payment of an upgrade must be identified as the full preparation of the edition.
  "UPGRADE_ORDER_PLUS",
  "UPGRADE_ORDER_UNIDENTIFIED",
  "UPGRADE_ORDER_IN_USE",
] as const;
export type UpgradeError = (typeof UPGRADE_ERRORS)[number] | "GENERIC";

/** Every refusal the database can give an undo. */
export const UNDO_ERRORS = ["FORBIDDEN", "REASON_REQUIRED", "NO_ACTIVE_UPGRADE", "ORIGIN_ORDER_NOT_PAID"] as const;
export type UndoError = (typeof UNDO_ERRORS)[number] | "GENERIC";

/** The code inside a database error message (whole code only: NOT_FOUND never matches inside another code). */
function codeIn<T extends string>(codes: readonly T[], message: string | null | undefined): T | null {
  if (!message) return null;
  for (const code of codes) {
    if (new RegExp(`(^|[^A-Z0-9_])${code}([^A-Z0-9_]|$)`).test(message)) return code;
  }
  return null;
}
export const upgradeErrorIn = (message: string | null | undefined): UpgradeError =>
  codeIn(UPGRADE_ERRORS, message) ?? "GENERIC";
export const undoErrorIn = (message: string | null | undefined): UndoError => codeIn(UNDO_ERRORS, message) ?? "GENERIC";

/** The reason is required (3–500 characters, trimmed) — the same bounds as the database CHECK. */
export const REASON_MIN = 3;
export const REASON_MAX = 500;
export function normalizeReason(raw: unknown): { ok: true; value: string } | { ok: false } {
  if (typeof raw !== "string") return { ok: false };
  const value = raw.trim();
  if (value.length < REASON_MIN || value.length > REASON_MAX) return { ok: false };
  return { ok: true, value };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/**
 * Where a MedHelp 60D enrollment stands — the mirror of medhelp60_enrollment_phase() (Brasília days, "YYYY-MM-DD"),
 * schema-patch-60d-etapa8-decisoes.sql (Karina 2026-12-09, decision 1):
 *   ended          the exam date is official and today is past the later of the exam day and the administrative
 *                  extension (neither known = not open, as medhelp60_membership_is_open answers: GREATEST of two NULLs);
 *                  without an official date the enrollment has no end yet;
 *   during_access  the MedHelp 60D was released and never re-locked, or the exam date is official and its opening day
 *                  has arrived;
 *   before_opening otherwise (a forecast opening day never opens it).
 */
export type EnrollmentPhase = "before_opening" | "during_access" | "ended";
export function enrollmentPhase(input: {
  todayKey: string;
  examDate: string | null;
  /** cohorts.date_confirmed: the exam date is official. */
  examConfirmed: boolean;
  extendedUntil: string | null;
  unlockDate: string | null;
  released: boolean;
}): EnrollmentPhase {
  if (input.examConfirmed) {
    const exam = input.examDate ? input.examDate.slice(0, 10) : null;
    const ext = input.extendedUntil ? input.extendedUntil.slice(0, 10) : null;
    const end = exam && ext ? (ext > exam ? ext : exam) : (exam ?? ext);
    if (end == null || input.todayKey > end) return "ended";
  }
  if (input.released) return "during_access";
  const unlock = input.unlockDate ? input.unlockDate.slice(0, 10) : null;
  if (input.examConfirmed && unlock != null && unlock <= input.todayKey) return "during_access";
  return "before_opening";
}

export type UpgradeStatus = "active" | "undone" | "revoked";
export type UpgradeClosedReason = "admin_undo" | "origin_order_revoked" | "upgrade_order_revoked" | "membership_removed";

/**
 * What the screen offers for a MedHelp 60D enrollment. Advisory only — the database re-checks everything in the same
 * transaction as the upgrade, so a stale screen can never upgrade what it should not.
 */
export function upgradeBlocker(row: {
  phase: EnrollmentPhase;
  originOrderPaid: boolean;
  hasPassage: boolean;
  editionEnded: boolean;
  otherEnrollmentInForce: boolean;
}): Exclude<UpgradeError, "GENERIC" | "FORBIDDEN" | "REASON_REQUIRED" | "NOT_FOUND" | "ALREADY_UPGRADED" | "NOT_A_MEDHELP60_ENROLLMENT" | "UPGRADE_ORDER_INVALID" | "UPGRADE_ORDER_IN_USE"> | null {
  if (row.hasPassage) return "HAS_PASSAGE";
  if (!row.originOrderPaid) return "ORIGIN_ORDER_NOT_PAID";
  if (row.phase === "ended") return "MEDHELP60_ENROLLMENT_ENDED";
  if (row.editionEnded) return "EDITION_ENDED";
  if (row.otherEnrollmentInForce) return "OTHER_ENROLLMENT_IN_FORCE";
  return null;
}
