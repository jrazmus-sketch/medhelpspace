// MedHelp 60D independente, Etapa 6 (Karina 2026-12-08): the PURE half of the e-mails a 60D-only student receives.
// No server imports on purpose: the payment finalizer, the daily cron, the admin "resend", the template previews and the
// tests all read this one file, so WHICH e-mail goes out, to WHOM and WITH WHAT WORDS about dates is written once.
//
// The moments (her section 5):
//   · bought during the pre-sale      → enrollment confirmation with "acesso programado" (never "available now");
//   · the opening arrives             → ONE "conteúdos disponíveis" e-mail per release;
//   · bought after the opening        → enrollment confirmation + immediate-access guidance;
//   · the exam date / opening changes → a student still WAITING is told the new situation; a student who already
//                                       received access is told NOTHING (no "blocked", no "new release");
//   · the end of access               → follows the official exam date in force, the exam day INCLUSIVE, an
//                                       administrative extension, and the real validity of the enrollment.
//
// The access rule these decisions mirror is the database's (schema-patch-60d-etapa1-acesso.sql, as changed by
// schema-patch-60d-etapa8-decisoes.sql — Karina 2026-12-09, decision 1):
//   open   = cohorts.date_confirmed is NOT true (no official date: no end yet)
//            OR br_today() <= GREATEST(cohorts.test_date, user_cohort_memberships.access_extended_until)
//   module = a recorded release (module_access_releases)
//            OR (cohorts.date_confirmed AND cohort_module_access.unlock_date <= br_today())
// Exam dates are an internal reference until the board confirms them (CLAUDE.md): a date is printed only when
// cohorts.date_confirmed is true (the end of access, extension included, exists only with an official date).

import { accessEndStatement, longDateBR, INTENSIVO_NAME } from "@/lib/access/intensivo";
import { medhelp60OpeningMs } from "@/lib/catalog/medhelp60-moment";
import { diffDaysKey } from "@/lib/br-date";

// ── kinds ──────────────────────────────────────────────────────────────────────

/** The e-mail templates of the 60D-only student (email_templates.kind; editable in the admin e-mail editor). */
export const MEDHELP60_EMAIL_KINDS = {
  /** Bought during the pre-sale and the opening date is official. */
  presale: "60d-ind-presale",
  /** Bought during the pre-sale and the exam date is not confirmed yet ("60 dias antes da prova"). */
  presaleTbc: "60d-ind-presale-tbc",
  /** Bought after the opening: immediate access. */
  open: "60d-ind-open",
  /** The opening arrived for a student who was waiting. */
  release: "60d-ind-release",
  /** A student still waiting: the opening has a new OFFICIAL date. */
  openingUpdate: "60d-ind-opening-update",
  /** A student still waiting: the opening went back to "to be confirmed". */
  openingTbc: "60d-ind-opening-tbc",
  /** The access ends in 7 days. */
  accessWarning: "60d-ind-access-warning",
  /** The access has ended. */
  accessEnded: "60d-ind-access-ended",
} as const;

export type Medhelp60EmailKind = (typeof MEDHELP60_EMAIL_KINDS)[keyof typeof MEDHELP60_EMAIL_KINDS];

export const MEDHELP60_EMAIL_KIND_LIST: readonly Medhelp60EmailKind[] = Object.values(MEDHELP60_EMAIL_KINDS);

/** The silent record of the opening a waiting student was last told (no e-mail went with it). */
export const OPENING_BASELINE_KIND = "60d-ind-opening-baseline";

/**
 * The email_log kinds whose row carries "the opening this student was last told": the two pre-sale confirmations, the two
 * update e-mails and the silent baseline. Context = `<cohortId>:<seq>:<state>` (see openingNoticeContext).
 */
export const OPENING_NOTICE_KINDS: readonly string[] = [
  MEDHELP60_EMAIL_KINDS.presale,
  MEDHELP60_EMAIL_KINDS.presaleTbc,
  MEDHELP60_EMAIL_KINDS.openingUpdate,
  MEDHELP60_EMAIL_KINDS.openingTbc,
  OPENING_BASELINE_KIND,
];

export const MEDHELP60_PRODUCT_FALLBACK_NAME = INTENSIVO_NAME;

/** Days before the last day of access that the warning goes out (the regular expiry e-mail uses the same 7). */
export const ACCESS_WARNING_DAYS = 7;
/** An "access ended" notice is still sent up to this many days after the end if the cron missed the first day. */
export const ACCESS_ENDED_CATCH_UP_DAYS = 3;

// ── dates ──────────────────────────────────────────────────────────────────────

const DAY = /^\d{4}-\d{2}-\d{2}/;
/** "YYYY-MM-DD" from a date column or an ISO string; null when it is not a day. */
export function dayKey(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).slice(0, 10);
  return DAY.test(s) ? s : null;
}

/** The opening has arrived: the unlock date is today or earlier (a Brasília day, like br_today()). */
export function openingReached(unlockDate: unknown, todayKey: string): boolean {
  const u = dayKey(unlockDate);
  return u != null && u <= todayKey;
}

// ── the opening the student is told about ─────────────────────────────────────

export type OpeningState = {
  /** True only when the exam date is OFFICIAL (cohorts.date_confirmed) and the opening date is known. */
  official: boolean;
  /** The opening day, set only when official. */
  unlockDate: string | null;
  /** Compared with the state the student was last told: `<day>|official` or `tbc`. */
  key: string;
};

/**
 * What can be said about the opening. An unconfirmed exam date means the opening is only a forecast: it is never printed
 * (the sales page and the checkout say "60 dias antes da prova" too), and a change of the forecast is not news.
 */
export function openingState(unlockDate: unknown, examConfirmed: boolean): OpeningState {
  const day = dayKey(unlockDate);
  if (examConfirmed && day) return { official: true, unlockDate: day, key: `${day}|official` };
  return { official: false, unlockDate: null, key: "tbc" };
}

/** The context of an opening-notice row: `<cohortId>:<seq>:<state key>`; seq grows by one per communicated change. */
export function openingNoticeContext(cohortId: number, seq: number, stateKey: string): string {
  return `${cohortId}:${seq}:${stateKey}`;
}

/** Reads a context written by openingNoticeContext; null for anything else. */
export function parseOpeningNoticeContext(context: string): { cohortId: number; seq: number; stateKey: string } | null {
  const m = /^(\d+):(\d+):(.+)$/.exec(context);
  return m ? { cohortId: Number(m[1]), seq: Number(m[2]), stateKey: m[3] } : null;
}

/** The latest (highest seq) opening notice of a student for one edition, from their opening-notice email_log rows. */
export function latestOpeningNotice(
  rows: ReadonlyArray<{ kind: string; context_id: string }>,
  cohortId: number,
): { seq: number; stateKey: string } | null {
  let best: { seq: number; stateKey: string } | null = null;
  for (const r of rows) {
    if (!OPENING_NOTICE_KINDS.includes(r.kind)) continue;
    const p = parseOpeningNoticeContext(r.context_id);
    if (!p || p.cohortId !== cohortId) continue;
    if (!best || p.seq > best.seq) best = { seq: p.seq, stateKey: p.stateKey };
  }
  return best;
}

// ── access end ─────────────────────────────────────────────────────────────────

export type AccessEnd = {
  /**
   * The last day of access (inclusive): the later of the official exam day and the administrative extension. Null while
   * the exam date is not official (decision 1, Karina 2026-12-09: an exam postponed with no new date does not end the
   * access on the old day; the end follows the new official date once it is set, extension included).
   */
  endsOn: string | null;
  /** The day may be printed and relied on (an end exists only with an official exam date). */
  firm: boolean;
  /** The extension is what sets the end. */
  extended: boolean;
  /** No official exam date: the access has no end yet (medhelp60_membership_is_open answers open). */
  noOfficialDate: boolean;
};

export function accessEnd(args: { testDate: unknown; examConfirmed: boolean; extendedUntil: unknown }): AccessEnd {
  if (!args.examConfirmed) return { endsOn: null, firm: false, extended: false, noOfficialDate: true };
  const exam = dayKey(args.testDate);
  const ext = dayKey(args.extendedUntil);
  const extended = ext != null && (exam == null || ext > exam);
  const endsOn = extended ? ext : exam;
  return { endsOn, firm: endsOn != null, extended, noOfficialDate: false };
}

/** The enrollment is open today: the database's medhelp60_membership_is_open (the exam day inclusive). */
export function enrollmentOpen(end: AccessEnd, todayKey: string): boolean {
  if (end.noOfficialDate) return true;
  return end.endsOn != null && todayKey <= end.endsOn;
}

// ── the enrollment, as the e-mail rules need it ───────────────────────────────

export type Medhelp60Enrollment = {
  userId: string;
  cohortId: number;
  cohortName: string;
  productName: string | null;
  /** The enrollment's start (user_cohort_memberships.joined_at, ISO). */
  joinedAt: string | null;
  testDate: string | null;
  examConfirmed: boolean;
  extendedUntil: string | null;
  /** cohort_module_access.unlock_date of the MedHelp 60D module (null = none configured). */
  unlockDate: string | null;
  /** A recorded release (module_access_releases): the module stays open although the unlock date moved. */
  released: boolean;
};

export function enrollmentAccessEnd(e: Medhelp60Enrollment): AccessEnd {
  return accessEnd({ testDate: e.testDate, examConfirmed: e.examConfirmed, extendedUntil: e.extendedUntil });
}

/**
 * The MedHelp 60D is open for this enrollment: released for good, or the exam date is official and its opening day has
 * arrived (the database's medhelp60_module_open). A student still waiting is never opened on a forecast (decision 1).
 */
export function moduleOpen(e: Medhelp60Enrollment, todayKey: string): boolean {
  return e.released || (e.examConfirmed && openingReached(e.unlockDate, todayKey));
}

export const productNameOf = (e: { productName: string | null }): string =>
  (e.productName ?? "").trim() || MEDHELP60_PRODUCT_FALLBACK_NAME;

// ── variables (what the templates are filled with) ───────────────────────────

export type EmailVars = Record<string, string>;

const base = (e: Medhelp60Enrollment, displayName: string): EmailVars => ({
  displayName,
  productName: productNameOf(e),
  cohortName: e.cohortName,
});

/** The access-end sentence of the open / release e-mails — the same words the intensivo home shows (Etapa 4). */
export function accessEndLineFor(e: Medhelp60Enrollment): string {
  const end = enrollmentAccessEnd(e);
  return accessEndStatement(end.endsOn, end.firm);
}

// ── 1 + 3: the purchase confirmation ──────────────────────────────────────────

export type PurchaseEmail = {
  kind: Medhelp60EmailKind;
  vars: EmailVars;
  /** The buyer still waits for the opening: this e-mail told them the opening, so it is recorded (opening notice). */
  waiting: boolean;
  state: OpeningState;
};

/**
 * Which confirmation a buyer gets, from the SAME opening the content gate uses. A buyer whose module is open (the unlock
 * date is today or earlier) gets the immediate-access confirmation; every other buyer — before the opening, after a
 * postponement, or with no opening configured — gets "acesso programado". Never "available now" to someone who waits.
 */
export function purchaseEmail(e: Medhelp60Enrollment, displayName: string, todayKey: string): PurchaseEmail {
  const state = openingState(e.unlockDate, e.examConfirmed);
  if (moduleOpen(e, todayKey)) {
    return {
      kind: MEDHELP60_EMAIL_KINDS.open,
      vars: { ...base(e, displayName), accessEndLine: accessEndLineFor(e) },
      waiting: false,
      state,
    };
  }
  if (state.official) {
    return {
      kind: MEDHELP60_EMAIL_KINDS.presale,
      vars: { ...base(e, displayName), openingDate: longDateBR(state.unlockDate) },
      waiting: true,
      state,
    };
  }
  return { kind: MEDHELP60_EMAIL_KINDS.presaleTbc, vars: base(e, displayName), waiting: true, state };
}

// ── 2: the release ─────────────────────────────────────────────────────────────

/**
 * The opening arrived for a student who was WAITING and has not been told yet. Once per edition per student: the caller
 * dedupes on (user, "60d-ind-release", cohortId). Never for a student who was released before a postponement (a recorded
 * release): their access never closed, so a postponement is not a new release. Never for a student who bought after the
 * opening (their confirmation already said "disponível").
 */
export function releaseDue(
  e: Medhelp60Enrollment,
  facts: { todayKey: string; alreadySent: boolean; hasOpeningNotice: boolean },
): boolean {
  if (facts.alreadySent) return false;
  if (e.released) return false;
  if (!enrollmentOpen(enrollmentAccessEnd(e), facts.todayKey)) return false;
  if (!moduleOpen(e, facts.todayKey)) return false;
  // Was waiting: told the opening while it was in the future (an opening notice exists), or enrolled before the opening day.
  const openingMs = medhelp60OpeningMs(e.unlockDate);
  const joinedMs = e.joinedAt ? Date.parse(e.joinedAt) : NaN;
  const boughtBeforeOpening = openingMs != null && Number.isFinite(joinedMs) && joinedMs < openingMs;
  return facts.hasOpeningNotice || boughtBeforeOpening;
}

export function releaseEmail(e: Medhelp60Enrollment, displayName: string): { kind: Medhelp60EmailKind; vars: EmailVars } {
  return { kind: MEDHELP60_EMAIL_KINDS.release, vars: { ...base(e, displayName), accessEndLine: accessEndLineFor(e) } };
}

// ── 4: a change of the date while the student waits ──────────────────────────

export type OpeningNoticeDecision =
  | { action: "none" }
  /** No record of what the student was told: note the current state without writing to them. */
  | { action: "baseline"; seq: number; state: OpeningState }
  | { action: "send"; seq: number; state: OpeningState; kind: Medhelp60EmailKind; vars: EmailVars };

/**
 * A student who is still waiting (open enrollment, module not open, never released) is told when the OFFICIAL opening
 * changes: a new official date (the exam date was confirmed, or the exam moved) or the date went back to "to be
 * confirmed". A change of a forecast is not news (the forecast is never printed). A student whose module is open — or
 * released before a postponement — is never told anything here: a postponement must not read as a block or a new release.
 */
export function openingNoticeDecision(
  e: Medhelp60Enrollment,
  displayName: string,
  facts: { todayKey: string; last: { seq: number; stateKey: string } | null },
): OpeningNoticeDecision {
  if (!enrollmentOpen(enrollmentAccessEnd(e), facts.todayKey)) return { action: "none" };
  if (moduleOpen(e, facts.todayKey)) return { action: "none" };
  const state = openingState(e.unlockDate, e.examConfirmed);
  if (!facts.last) return { action: "baseline", seq: 1, state };
  if (facts.last.stateKey === state.key) return { action: "none" };
  const seq = facts.last.seq + 1;
  if (state.official) {
    return {
      action: "send",
      seq,
      state,
      kind: MEDHELP60_EMAIL_KINDS.openingUpdate,
      vars: { ...base(e, displayName), openingDate: longDateBR(state.unlockDate) },
    };
  }
  return { action: "send", seq, state, kind: MEDHELP60_EMAIL_KINDS.openingTbc, vars: base(e, displayName) };
}

// ── 5: the end of access ───────────────────────────────────────────────────────

/** Context of the two end-of-access e-mails: one per enrollment and per end day (an extension or a new official date is a new end). */
export const accessEndContext = (cohortId: number, endsOn: string): string => `${cohortId}:${endsOn}`;

/**
 * "Termina em 7 dias": exactly ACCESS_WARNING_DAYS before the last day of access, only for a day the student may rely on
 * (the official exam date, or an administrative extension after it — never a day that stopped being valid: without an
 * official date there is no end), only while the module is open for them, and not when ANOTHER enrollment keeps the
 * MedHelp 60D of this same edition open after this one ends (decision 3, Karina 2026-12-09).
 */
export function accessWarningDue(
  e: Medhelp60Enrollment,
  facts: { todayKey: string; alreadySent: boolean; hasOtherOpenEnrollment: boolean },
): { endsOn: string } | null {
  if (facts.alreadySent || facts.hasOtherOpenEnrollment) return null;
  const end = enrollmentAccessEnd(e);
  if (!end.endsOn || !end.firm) return null;
  if (!moduleOpen(e, facts.todayKey)) return null;
  if (diffDaysKey(facts.todayKey, end.endsOn) !== ACCESS_WARNING_DAYS) return null;
  return { endsOn: end.endsOn };
}

export function accessWarningVars(e: Medhelp60Enrollment, displayName: string, endsOn: string): EmailVars {
  return { ...base(e, displayName), endsAt: longDateBR(endsOn) };
}

/**
 * "Acesso encerrado": only when the access really ended by the database's rule (today is AFTER the last day, the exam day
 * inclusive and any extension included) — never while the access is valid — within a short catch-up window, once per end
 * day, and not when ANOTHER enrollment keeps the MedHelp 60D of this same edition open (decision 3).
 */
export function accessEndedDue(
  e: Medhelp60Enrollment,
  facts: { todayKey: string; alreadySent: boolean; hasOtherOpenEnrollment: boolean },
): { endsOn: string } | null {
  if (facts.alreadySent || facts.hasOtherOpenEnrollment) return null;
  const end = enrollmentAccessEnd(e);
  if (!end.endsOn) return null;
  if (enrollmentOpen(end, facts.todayKey)) return null;
  const since = diffDaysKey(end.endsOn, facts.todayKey);
  if (since < 1 || since > ACCESS_ENDED_CATCH_UP_DAYS) return null;
  return { endsOn: end.endsOn };
}

export function accessEndedVars(e: Medhelp60Enrollment, displayName: string): EmailVars {
  return base(e, displayName);
}

// ── presentation helpers shared by the cron and the previews ─────────────────

/** The first name the other cron e-mails use: display name, else the part of the address before "@". */
export function firstNameOf(displayName: string | null | undefined, email: string): string {
  return ((displayName ?? "").trim() || email.split("@")[0]).split(" ")[0];
}
