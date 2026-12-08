// Shared types for the admin Members view + detail drawer.
//
// This file holds ONLY types (no runtime exports), so it is safe to import from
// both the "use server" actions module (app/src/actions/admin.ts) and the
// "use client" drawer component. Keeping these out of admin.ts avoids the
// "use server only exports async functions" footgun — a value/type re-export
// from a Server Actions module compiles to a runtime re-export and crashes /app.

// Membership lifecycle derived from the user's cohort window (computed server-side
// in the members page, so the table can colour the Status pill without per-row work).
export type MembershipStatus =
  | "active" // inside the membership window
  | "expiring" // active, but ends within EXPIRING_SOON_DAYS
  | "expired" // window has passed
  | "scheduled" // window hasn't started yet
  | "none"; // no cohort assigned

// Active/expiring memberships are flagged "expiring" when they end this soon.
export const EXPIRING_SOON_DAYS = 14;

// One row of the members list, built server-side in the members page and passed
// to the client table/cards and (as the drawer header) to the detail drawer.
export type MemberListRow = {
  id: string;
  email: string;
  display_name: string | null;
  role: string;
  created_at: string;
  cohort_id: number | null;
  cohortName: string | null;
  membershipStartsAt: string | null;
  membershipEndsAt: string | null;
  status: MembershipStatus;
  lastActiveAt: string | null;
  lifetimePaidCents: number;
  /** Revalida Plus: the product and the edition the membership will pass to (null once it passed). */
  plus: { productName: string; nextCohortName: string | null } | null;
  /** Plus products this single-edition membership can be upgraded to (its turma is their first edition). */
  plusUpgradeOptions: { id: number; name: string }[];
  /**
   * The access level of the enrollment (MedHelp 60D independente, Etapa 2): 'completo' = preparação completa,
   * 'medhelp_60d' = MedHelp 60D independente, 'none' = an enrollment WITHOUT a level (no access — highlighted),
   * null = the person has no enrollment at all.
   */
  accessKind: "completo" | "medhelp_60d" | "none" | null;
  /** MedHelp 60D independente only: the extension an admin set ("Acesso prorrogado até"), as YYYY-MM-DD. */
  accessExtendedUntil: string | null;
};

export type MemberOrder = {
  id: string;
  amountCents: number;
  status: string;
  paymentMethod: string;
  ccBrand: string | null;
  ccInstallments: number | null;
  createdAt: string;
  cohortName: string;
};

export type MemberEmail = {
  id: number;
  kind: string;
  sentAt: string;
};

export type MemberCompletion = {
  lessonsTotal: number;
  lessonsDone: number;
  quizTotal: number;
  quizDone: number;
  flashTotal: number;
  flashDone: number;
};

export type MemberFiscal = {
  firstName: string | null;
  lastName: string | null;
  cpf: string | null;
  phone: string | null;
  city: string | null;
  state: string | null;
};

// Input for updateMemberFiscal — the six editable billing/fiscal columns as
// plain strings (empty = clear the column). Lives here, not in the "use server"
// actions module, so the client drawer can import it as a pure type without
// tripping the "use server only exports async functions" footgun.
export type MemberFiscalInput = {
  firstName: string;
  lastName: string;
  cpf: string;
  phone: string;
  city: string;
  state: string;
};

// Returned by the getMemberDetail server action and lazy-loaded when the drawer
// opens. Billing-sensitive sections (orders, lifetime paid, fiscal identity) are
// only populated when the calling admin holds a billing/super role.
export type MemberDetail = {
  userId: string;
  canSeeBilling: boolean;
  // Viewer holds a member-access role (super/support/billing) and can run the
  // member-management actions in the drawer (e.g. resend the welcome email).
  // content_admin opens the drawer read-only.
  canManageAccess: boolean;
  completion: MemberCompletion | null;
  reviews: { total: number; due: number } | null;
  lifetimePaidCents: number;
  orders: MemberOrder[];
  emails: MemberEmail[];
  fiscal: MemberFiscal | null;
};
