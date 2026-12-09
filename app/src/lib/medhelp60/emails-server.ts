// MedHelp 60D independente, Etapa 6: the server half of the 60D-only student's e-mails — the readers and the senders.
// The decisions (which e-mail, to whom, with which dates) are the PURE ones in lib/medhelp60/emails.ts; this file only
// reads the enrollment, hands the decision to the existing mechanisms and records what it told the student:
//   · templates   = email_templates (admin-editable), rendered by the shared renderEmail;
//   · dedupe      = email_log UNIQUE (user_id, kind, context_id), the same guard every other e-mail uses;
//   · the daily cron (api/cron/lifecycle-notifications) passes its OWN sender (reserve → send → roll back on failure),
//     so a 60D e-mail goes through exactly the path a regular one does;
//   · the payment finalizer and the admin "resend" use sendTemplateEmail, like the purchase e-mail they replace.
// No `import "server-only"` on purpose (the payment finalizer is also loaded by unit tests): everything here takes the
// service-role client as an argument, and the one module that sends (lib/email) is server-side already.

import { renderEmail, type EmailSettingsRow, type EmailTemplateRow } from "@/lib/email-render";
import { MEDHELP_60D_MODULE_ID } from "@/lib/access/content-scope";
import { todayKeyBR } from "@/lib/br-date";
import {
  MEDHELP60_EMAIL_KINDS,
  OPENING_BASELINE_KIND,
  OPENING_NOTICE_KINDS,
  accessEndContext,
  accessEndedDue,
  accessEndedVars,
  accessWarningDue,
  accessWarningVars,
  dayKey,
  enrollmentAccessEnd,
  firstNameOf,
  latestOpeningNotice,
  openingNoticeContext,
  openingNoticeDecision,
  purchaseEmail,
  releaseDue,
  releaseEmail,
  type Medhelp60Enrollment,
} from "@/lib/medhelp60/emails";

/* eslint-disable @typescript-eslint/no-explicit-any */

// ── readers ───────────────────────────────────────────────────────────────────

export type EnrollmentWithProfile = Medhelp60Enrollment & { email: string | null; displayName: string | null };

const CHUNK = 100; // ids per `.in()`: PostgREST puts them in the URL
const PAGE = 1000; // PostgREST's silent row cap

function chunks<T>(xs: T[], n = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Every row of a paged read (PostgREST caps one answer at 1000 rows and truncates silently). */
async function readAll(make: (from: number, to: number) => PromiseLike<{ data: any; error: any }>): Promise<any[]> {
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await make(from, from + PAGE - 1);
    if (error) throw new Error(error.message ?? String(error));
    const page = (data ?? []) as any[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

/**
 * The 60D-only enrollments (access_level 'medhelp_60d') with everything the rules need. `only` narrows to one student
 * (purchase confirmation, admin resend). A failed read throws: the callers send nothing on an unknown.
 */
export async function loadMedhelp60Enrollments(
  db: any,
  only?: { userId: string; cohortId?: number },
): Promise<EnrollmentWithProfile[]> {
  const memberships = await readAll((from, to) => {
    let q = db
      .from("user_cohort_memberships")
      .select("user_id, cohort_id, joined_at, access_extended_until, product_id")
      .eq("access_level", "medhelp_60d");
    if (only) {
      q = q.eq("user_id", only.userId);
      if (only.cohortId != null) q = q.eq("cohort_id", only.cohortId);
    }
    return q.order("user_id").order("cohort_id").range(from, to);
  });
  if (memberships.length === 0) return [];

  const cohortIds = [...new Set(memberships.map((m) => Number(m.cohort_id)))];
  const userIds = [...new Set(memberships.map((m) => String(m.user_id)))];
  const productIds = [...new Set(memberships.map((m) => m.product_id).filter((x) => x != null).map(Number))];

  const [cohorts, access, releases, products, profiles] = await Promise.all([
    inRead(db, "cohorts", "id, name, test_date, date_confirmed", "id", cohortIds),
    inRead(db, "cohort_module_access", "cohort_id, unlock_date", "cohort_id", cohortIds, (q) =>
      q.eq("content_module_id", MEDHELP_60D_MODULE_ID),
    ),
    inRead(db, "module_access_releases", "user_id, cohort_id", "cohort_id", cohortIds, (q) =>
      q.eq("content_module_id", MEDHELP_60D_MODULE_ID),
    ),
    productIds.length ? inRead(db, "revalida_products", "id, name", "id", productIds) : Promise.resolve([]),
    inRead(db, "profiles", "id, email, display_name", "id", userIds),
  ]);

  const cohortBy = new Map(cohorts.map((c) => [Number(c.id), c]));
  const unlockBy = new Map(access.map((a) => [Number(a.cohort_id), dayKey(a.unlock_date)]));
  const releasedSet = new Set(releases.map((r) => `${r.user_id}:${Number(r.cohort_id)}`));
  const productBy = new Map(products.map((p) => [Number(p.id), (p.name as string | null) ?? null]));
  const profileBy = new Map(profiles.map((p) => [String(p.id), p]));

  const out: EnrollmentWithProfile[] = [];
  for (const m of memberships) {
    const cohort = cohortBy.get(Number(m.cohort_id));
    if (!cohort) continue; // an enrollment whose edition cannot be read is never written to
    const profile = profileBy.get(String(m.user_id));
    out.push({
      userId: String(m.user_id),
      cohortId: Number(m.cohort_id),
      cohortName: String(cohort.name ?? ""),
      productName: m.product_id != null ? (productBy.get(Number(m.product_id)) ?? null) : null,
      joinedAt: m.joined_at ? String(m.joined_at) : null,
      testDate: dayKey(cohort.test_date),
      examConfirmed: cohort.date_confirmed === true,
      extendedUntil: dayKey(m.access_extended_until),
      unlockDate: unlockBy.get(Number(m.cohort_id)) ?? null,
      released: releasedSet.has(`${m.user_id}:${Number(m.cohort_id)}`),
      email: (profile?.email as string | null) ?? null,
      displayName: (profile?.display_name as string | null) ?? null,
    });
  }
  return out;
}

async function inRead(
  db: any,
  table: string,
  select: string,
  col: string,
  ids: unknown[],
  extra?: (q: any) => any,
): Promise<any[]> {
  const out: any[] = [];
  for (const part of chunks(ids)) {
    const rows = await readAll((from, to) => {
      let q = db.from(table).select(select).in(col, part);
      if (extra) q = extra(q);
      return q.range(from, to);
    });
    out.push(...rows);
  }
  return out;
}

// ── purchase confirmation (payment finalizer, admin resend) ──────────────────

export type TemplateSender = (o: { kind: string; to: string; vars: Record<string, string> }) => Promise<{ ok: boolean; reason?: string }>;

/**
 * The confirmation of a 60D-only purchase: "acesso programado" before the opening, "acesso liberado" after it, chosen from
 * the SAME opening the content gate uses. Awaited by the caller (serverless). `recordOpening` writes the opening notice
 * (what this e-mail told a waiting buyer) so a later change of the date can be told; the admin resend does not.
 */
export async function sendMedhelp60Confirmation(
  db: any,
  args: {
    userId: string;
    cohortId: number;
    to: string;
    name: string | null;
    recordOpening: boolean;
    todayKey?: string;
    /** Test seam: the sender. Production passes nothing and gets lib/email's sendTemplateEmail (DB template, Resend). */
    send?: TemplateSender;
  },
): Promise<{ ok: boolean; reason?: string; kind?: string }> {
  const sendTemplate: TemplateSender = args.send ?? (await import("@/lib/email")).sendTemplateEmail;
  let enrollment: EnrollmentWithProfile | undefined;
  try {
    enrollment = (await loadMedhelp60Enrollments(db, { userId: args.userId, cohortId: args.cohortId }))[0];
  } catch (e) {
    console.error("60D confirmation: enrollment read failed", args.userId, args.cohortId, e);
    return { ok: false, reason: "enrollment_unreadable" };
  }
  if (!enrollment) return { ok: false, reason: "not_a_60d_enrollment" };

  const mail = purchaseEmail(enrollment, firstNameOf(args.name, args.to), args.todayKey ?? todayKeyBR());
  const res = await sendTemplate({ kind: mail.kind, to: args.to, vars: mail.vars });
  if (res.ok && mail.waiting && args.recordOpening) {
    // What this buyer was told about the opening: the baseline a later change is compared with. Best-effort, never
    // blocks the confirmation; a repeat is a no-op on the UNIQUE guard.
    const { error } = await db.from("email_log").insert({
      user_id: args.userId,
      kind: mail.kind,
      context_id: openingNoticeContext(args.cohortId, 1, mail.state.key),
    });
    if (error && error.code !== "23505") console.error("60D confirmation: opening notice not recorded", args.userId, error);
  }
  return { ok: res.ok, reason: res.reason, kind: mail.kind };
}

// ── the daily cron ─────────────────────────────────────────────────────────────

export type LifecycleSend = (o: {
  to: string;
  subject: string;
  html: string;
  userId: string;
  kind: string;
  contextId: string;
}) => Promise<void>;

export type LifecycleNotify = (o: {
  userId: string;
  kind: string;
  title: string;
  body: string;
  href: string | null;
  icon: string | null;
  contextId: string;
}) => Promise<void>;

export type LifecycleDeps = {
  /** The service-role client. */
  db: any;
  todayKey: string;
  settings: EmailSettingsRow;
  templates: Record<string, EmailTemplateRow>;
  /** The cron's own sender: reserves the email_log slot, sends, rolls the slot back on a failure. */
  send: LifecycleSend;
  notify: LifecycleNotify;
  log: (line: string) => void;
  /**
   * Does ANOTHER enrollment keep the MedHelp 60D of THIS edition open after the 60D-only enrollment ends (decision 3,
   * Karina 2026-12-09)? An enrollment of another edition never does. Unknown must answer true (never say "ended" on a doubt).
   */
  hasOtherOpenEnrollment: (userId: string, cohortId: number) => Promise<boolean>;
};

const LOG_KINDS = [
  MEDHELP60_EMAIL_KINDS.release,
  MEDHELP60_EMAIL_KINDS.accessWarning,
  MEDHELP60_EMAIL_KINDS.accessEnded,
  ...OPENING_NOTICE_KINDS,
];

/**
 * The default for `hasOtherOpenEnrollment` (decision 3, Karina 2026-12-09): only an enrollment OF THE SAME EDITION that is
 * not the 60D-only one can keep that edition's MedHelp 60D open, judged by the database's own rule. An open enrollment of
 * another edition (a regular turma, a Revalida Plus) no longer suppresses the warnings: it does not hold this edition's
 * MedHelp 60D. The database keeps one enrollment per student and edition (primary key user_id + cohort_id, and an upgrade
 * changes that same row), so in practice no other row qualifies and the warnings go out.
 */
export function otherOpenEnrollmentChecker(db: any) {
  return async (userId: string, cohortId: number): Promise<boolean> => {
    const { data, error } = await db
      .from("user_cohort_memberships")
      .select("cohort_id, access_level, rollover_to_cohort_id, product_id, access_extended_until")
      .eq("user_id", userId)
      .eq("cohort_id", cohortId)
      .neq("access_level", "medhelp_60d");
    if (error) return true;
    for (const r of (data ?? []) as any[]) {
      const { data: open, error: rpcErr } = await db.rpc("membership_level_is_open", {
        p_access_level: r.access_level,
        p_cohort_id: r.cohort_id,
        p_rollover_to_cohort_id: r.rollover_to_cohort_id,
        p_product_id: r.product_id,
        p_extended_until: r.access_extended_until,
      });
      if (rpcErr || open === true) return true;
    }
    return false;
  };
}

/**
 * The 60D-only part of the daily cron: the release e-mail, a change of the opening for a student still waiting, the
 * 7-day warning and the end of access. Runs for the `medhelp_60d` enrollments ONLY — a regular or Revalida Plus student
 * is not read here, so nothing about them can change. One student's failure never stops the others.
 */
export async function runMedhelp60Lifecycle(d: LifecycleDeps): Promise<{ sent: number; baselines: number; errors: number }> {
  const stats = { sent: 0, baselines: 0, errors: 0 };
  let enrollments: EnrollmentWithProfile[];
  try {
    enrollments = await loadMedhelp60Enrollments(d.db);
  } catch (e) {
    d.log(`  ERROR [60d-independente] enrollment read failed — ${e instanceof Error ? e.message : String(e)}`);
    stats.errors++;
    return stats;
  }
  d.log(`  ${enrollments.length} MedHelp 60D enrollments`);
  if (enrollments.length === 0) return stats;

  // What each student has already been told, in one pass.
  const logsByUser = new Map<string, { kind: string; context_id: string }[]>();
  try {
    const userIds = [...new Set(enrollments.map((e) => e.userId))];
    for (const part of chunks(userIds)) {
      const rows = await readAll((from, to) =>
        d.db.from("email_log").select("user_id, kind, context_id").in("user_id", part).in("kind", LOG_KINDS).range(from, to),
      );
      for (const r of rows) {
        const list = logsByUser.get(String(r.user_id)) ?? [];
        list.push({ kind: String(r.kind), context_id: String(r.context_id) });
        logsByUser.set(String(r.user_id), list);
      }
    }
  } catch (e) {
    d.log(`  ERROR [60d-independente] email_log read failed — ${e instanceof Error ? e.message : String(e)}`);
    stats.errors++;
    return stats; // never decide "not told yet" on an unreadable log
  }

  const mail = async (e: EnrollmentWithProfile, kind: string, vars: Record<string, string>, contextId: string) => {
    const tpl = d.templates[kind];
    const { subject, html } = renderEmail(tpl, d.settings, vars);
    await d.send({ to: e.email as string, subject, html, userId: e.userId, kind, contextId });
    stats.sent++;
  };

  for (const e of enrollments) {
    if (!e.email) continue;
    const name = firstNameOf(e.displayName, e.email);
    const logs = logsByUser.get(e.userId) ?? [];
    const told = (kind: string, ctx: string) => logs.some((l) => l.kind === kind && l.context_id === ctx);
    try {
      // 2. The opening arrived for a student who was waiting: ONE "conteúdos disponíveis" per edition.
      const notice = latestOpeningNotice(logs, e.cohortId);
      if (
        releaseDue(e, {
          todayKey: d.todayKey,
          alreadySent: told(MEDHELP60_EMAIL_KINDS.release, String(e.cohortId)),
          hasOpeningNotice: notice != null,
        })
      ) {
        const r = releaseEmail(e, name);
        await mail(e, r.kind, r.vars, String(e.cohortId));
        await d.notify({
          userId: e.userId,
          kind: "60d-ind-release",
          title: "MedHelp 60D liberado",
          body: "Seus conteúdos já estão disponíveis.",
          href: "/app/medhelp-60d",
          icon: "lock",
          contextId: String(e.cohortId),
        });
        continue;
      }

      // 4. A student still waiting is told when the OFFICIAL opening changes (never anyone who already has access).
      const decision = openingNoticeDecision(e, name, { todayKey: d.todayKey, last: notice });
      if (decision.action === "baseline") {
        const { error } = await d.db.from("email_log").insert({
          user_id: e.userId,
          kind: OPENING_BASELINE_KIND,
          context_id: openingNoticeContext(e.cohortId, decision.seq, decision.state.key),
        });
        if (error && error.code !== "23505") throw new Error(error.message ?? String(error));
        stats.baselines++;
        continue;
      }
      if (decision.action === "send") {
        const ctx = openingNoticeContext(e.cohortId, decision.seq, decision.state.key);
        await mail(e, decision.kind, decision.vars, ctx);
        await d.notify({
          userId: e.userId,
          kind: "60d-ind-opening",
          title: "Atualização sobre a abertura do MedHelp 60D",
          body: "A data de abertura do seu MedHelp 60D foi atualizada. Veja os detalhes no seu e-mail e na página inicial.",
          href: "/app",
          icon: "calendar",
          contextId: ctx,
        });
        continue;
      }

      // 5. The end of access: the official date in force, the exam day inclusive, the extension, the real validity.
      const end = enrollmentAccessEnd(e);
      if (!end.endsOn) continue;
      const ctx = accessEndContext(e.cohortId, end.endsOn);
      const warn = accessWarningDue(e, {
        todayKey: d.todayKey,
        alreadySent: told(MEDHELP60_EMAIL_KINDS.accessWarning, ctx),
        hasOtherOpenEnrollment: false,
      });
      if (warn && !(await d.hasOtherOpenEnrollment(e.userId, e.cohortId))) {
        await mail(e, MEDHELP60_EMAIL_KINDS.accessWarning, accessWarningVars(e, name, warn.endsOn), ctx);
        await d.notify({
          userId: e.userId,
          kind: "60d-ind-access-warning",
          title: "Seu acesso ao MedHelp 60D termina em 7 dias",
          body: "Aproveite os últimos dias para concluir o cronograma e a Revisão.",
          href: "/app/medhelp-60d",
          icon: "alert",
          contextId: ctx,
        });
        continue;
      }
      const ended = accessEndedDue(e, {
        todayKey: d.todayKey,
        alreadySent: told(MEDHELP60_EMAIL_KINDS.accessEnded, ctx),
        hasOtherOpenEnrollment: false,
      });
      if (ended && !(await d.hasOtherOpenEnrollment(e.userId, e.cohortId))) {
        await mail(e, MEDHELP60_EMAIL_KINDS.accessEnded, accessEndedVars(e, name), ctx);
        await d.notify({
          userId: e.userId,
          kind: "60d-ind-access-ended",
          title: "Acesso ao MedHelp 60D encerrado",
          body: "O período do seu acesso terminou.",
          href: "/app/acesso-encerrado",
          icon: "alert",
          contextId: ctx,
        });
      }
    } catch (err) {
      stats.errors++;
      d.log(`    ERROR [60d-independente → ${e.email}] — ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return stats;
}
