"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchLeadDetail, type LeadDetail } from "@/lib/admin/lead-detail";
import type { BroadcastSpec, BroadcastRecipient } from "@/lib/email-render";
import {
  offerCheckoutUrl,
  resultUrl,
  unsubscribeUrl,
  FLASHCARDS_SOURCE,
} from "@/lib/magnet/links";
import { isValidTargetCohort } from "@/lib/magnet/cohort-rollover";
import { getCouponOfferPause } from "@/lib/cohort-promotions";
import { getDefaultCohortSlug, getFunnelConfig } from "@/lib/cohorts/funnel-config";
import { offeredCoupon } from "@/lib/cohort-promotions-shared";

// Server action backing the /admin/leads detail drawer. Leads carry PII + are
// commercial data, so this is gated to the SAME roles as the Leads page + OCI panel
// (billing tier). "use server" files export ONLY async functions.

const LEADS_ROLES = ["super_admin", "billing_admin"];

async function requireLeadsRole() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  const admin = createAdminClient();
  const { data: profile } = await admin
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  const role = (profile?.role as string) ?? "member";
  if (!LEADS_ROLES.includes(role)) throw new Error("Unauthorized");
  return { userId: user.id, role };
}

/** Full per-lead detail (attribution, quiz breakdown, email timeline, journey). */
export async function getLeadDetail(id: string): Promise<LeadDetail | null> {
  await requireLeadsRole();
  return fetchLeadDetail(id);
}

/** Bulk-update leads to mark them as test. Service-role operation gated by requireLeadsRole. */
export async function bulkMarkAsTest(leadIds: string[]): Promise<{ success: boolean; count: number }> {
  await requireLeadsRole();

  if (!leadIds || leadIds.length === 0) {
    throw new Error("No lead IDs provided");
  }

  const admin = createAdminClient();
  const { error, count } = await admin
    .from("leads")
    .update({ is_test: true })
    .in("id", leadIds);

  if (error) {
    console.error("Bulk mark as test error:", error);
    throw new Error("Failed to update leads");
  }

  return { success: true, count: count ?? 0 };
}

/** Bulk-update leads to assign target cohort. Service-role operation gated by requireLeadsRole. */
export async function bulkAssignCohort(
  leadIds: string[],
  cohort: string,
): Promise<{ success: boolean; count: number }> {
  await requireLeadsRole();

  if (!leadIds || leadIds.length === 0) {
    throw new Error("No lead IDs provided");
  }

  if (!cohort || typeof cohort !== "string") {
    throw new Error("Invalid cohort");
  }

  // Validated against the live `cohorts` table (plus the 'undecided' sentinel) —
  // the same rule the DB trigger enforces, so a turma added in the admin panel is
  // assignable immediately.
  if (!(await isValidTargetCohort(cohort))) {
    throw new Error("Invalid cohort");
  }

  const admin = createAdminClient();

  // Preserve each lead's ORIGINAL turma the first time a reassignment overwrites
  // it (previous_target_cohort), so /admin/leads keeps showing what the lead
  // actually chose ("2026.2 → 2027.1"). Only the first change is recorded — later
  // reassignments keep the original. Read-then-write because PostgREST updates
  // can't reference the row's own current value.
  const { data: current, error: readError } = await admin
    .from("leads")
    .select("id, target_cohort, previous_target_cohort")
    .in("id", leadIds);

  if (readError) {
    console.error("Bulk assign cohort read error:", readError);
    throw new Error("Failed to update leads");
  }

  // Batch by current turma: each group writes its own previous_target_cohort.
  const byPrev = new Map<string, string[]>();
  const plain: string[] = [];
  for (const r of current ?? []) {
    const cur = r.target_cohort as string | null;
    if (!r.previous_target_cohort && cur && cur !== cohort) {
      byPrev.set(cur, [...(byPrev.get(cur) ?? []), r.id as string]);
    } else {
      plain.push(r.id as string);
    }
  }

  let total = 0;
  for (const [prev, ids] of byPrev) {
    const { error } = await admin
      .from("leads")
      .update({ target_cohort: cohort, previous_target_cohort: prev })
      .in("id", ids);
    if (error) {
      console.error("Bulk assign cohort error:", error);
      throw new Error("Failed to update leads");
    }
    total += ids.length;
  }
  if (plain.length) {
    const { error } = await admin
      .from("leads")
      .update({ target_cohort: cohort })
      .in("id", plain);
    if (error) {
      console.error("Bulk assign cohort error:", error);
      throw new Error("Failed to update leads");
    }
    total += plain.length;
  }

  return { success: true, count: total };
}

// ── Bulk Unsubscribe / Reactivate ─────────────────────────────────────────────

/**
 * Bulk drip-status change: 'unsubscribe' stops all funnel emails (mirrors the
 * one-click unsubscribe route's write: drip_status + unsubscribed_at stamp);
 * 'reactivate' re-enters unsubscribed/bounced leads into the drip (the manual
 * override for a webhook-suppressed bounce) and clears unsubscribed_at.
 *
 * 'converted' is terminal and never touched — a buyer must not be flipped back
 * into the drip (same .neq guard as the Resend webhook). last_emailed_at is
 * KEPT on both paths: the drip clock runs from verified_at, so clearing it buys
 * nothing and would only destroy send history.
 */
export async function bulkSetDripStatus(
  leadIds: string[],
  action: "unsubscribe" | "reactivate",
): Promise<{ success: boolean; count: number; skipped: number }> {
  await requireLeadsRole();

  if (!leadIds || leadIds.length === 0) {
    throw new Error("No lead IDs provided");
  }
  if (action !== "unsubscribe" && action !== "reactivate") {
    throw new Error("Invalid action");
  }

  const admin = createAdminClient();
  const query =
    action === "unsubscribe"
      ? admin
          .from("leads")
          .update({
            drip_status: "unsubscribed",
            unsubscribed_at: new Date().toISOString(),
          })
          .in("id", leadIds)
          .in("drip_status", ["active", "bounced"])
      : admin
          .from("leads")
          .update({ drip_status: "active", unsubscribed_at: null })
          .in("id", leadIds)
          .in("drip_status", ["unsubscribed", "bounced"]);

  const { data, error } = await query.select("id");

  if (error) {
    console.error("Bulk drip-status error:", error);
    throw new Error("Failed to update leads");
  }

  const count = data?.length ?? 0;
  // skipped = converted leads + leads already in the target state.
  return { success: true, count, skipped: leadIds.length - count };
}

// ── Bulk Archive / Unarchive ──────────────────────────────────────────────────

/**
 * Soft-archive (or restore) leads. Archived leads are hidden from /admin/leads
 * by default ("Mostrar arquivados" reveals them). Deliberately does NOT touch
 * drip_status — archiving is a list-hygiene action, not an email suppression;
 * admins who want both run bulk unsubscribe first.
 */
export async function bulkSetArchived(
  leadIds: string[],
  archived: boolean,
): Promise<{ success: boolean; count: number }> {
  await requireLeadsRole();

  if (!leadIds || leadIds.length === 0) {
    throw new Error("No lead IDs provided");
  }
  if (typeof archived !== "boolean") {
    throw new Error("Invalid archived flag");
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("leads")
    .update({ is_archived: archived })
    .in("id", leadIds)
    .select("id");

  if (error) {
    console.error("Bulk archive error:", error);
    throw new Error("Failed to update leads");
  }

  return { success: true, count: data?.length ?? 0 };
}

// ── Bulk Resend Drip Email ────────────────────────────────────────────────────

// Manual send/resend template map, aligned with the lead-drip cron's STEPS
// (step = the value drip_step holds AFTER that email went out):
//   0 → lead-d0 (welcome/delivery — normally sent at verification, actions/magnet.ts)
//   1 → lead-d1 · 2 → lead-d2 (turma coupon) · 3 → lead-d4 · 4 → lead-d7
// Step 5 (lead-final, the retired deep-discount push) is deliberately ABSENT —
// listing it here would resurrect an email the team retired on 2026-07-02.
// Keep in sync with app/api/cron/lead-drip/route.ts. (The pre-2026-07-06 version
// of this map was off by one vs. the cron — it sent lead-d0 as "step 1", so a
// manual resend made the cron skip a step afterwards.)
const STEP_TO_KIND: Record<number, string> = {
  0: "lead-d0",
  1: "lead-d1",
  2: "lead-d2",
  3: "lead-d4",
  4: "lead-d7",
};
const MAX_MANUAL_STEP = 4;

type LeadForDrip = {
  id: string;
  email: string;
  dripStep: number;
  dripStatus: string;
  firstName: string | null;
  score: number | null;
  weakSpecialties: number[];
  targetCohort: string | null;
  resultToken: string | null;
  unsubscribeToken: string | null;
  source: string;
};

async function fetchLeadsForDrip(leadIds: string[]): Promise<LeadForDrip[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("leads")
    .select(
      "id, email, drip_step, drip_status, first_name, score, weak_specialty_ids, target_cohort, result_token, unsubscribe_token, source",
    )
    .in("id", leadIds);

  if (error) {
    console.error("Error fetching leads:", error);
    throw new Error("Failed to fetch leads");
  }

  return (data ?? []).map((row) => ({
    id: row.id as string,
    email: row.email as string,
    dripStep: (row.drip_step as number) ?? 0,
    dripStatus: (row.drip_status as string) ?? "active",
    firstName: (row.first_name as string | null) ?? null,
    score: (row.score as number | null) ?? null,
    weakSpecialties: (row.weak_specialty_ids as number[]) ?? [],
    targetCohort: (row.target_cohort as string | null) ?? null,
    resultToken: (row.result_token as string | null) ?? null,
    unsubscribeToken: (row.unsubscribe_token as string | null) ?? null,
    source: (row.source as string | null) ?? "simulado-honesto",
  }));
}

async function specialtyNames(ids: number[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const admin = createAdminClient();
  const { data } = await admin
    .from("specialties")
    .select("id, name")
    .in("id", ids);
  const nameMap = new Map<number, string>(
    (data ?? []).map((s) => [s.id as number, s.name as string]),
  );
  return ids.map((id) => nameMap.get(id) ?? "").filter(Boolean);
}

// Mirrors the var set the cron sends (greeting / score / weakSpecialties /
// examLabel / resultUrl / checkoutUrl / unsubscribeUrl) so a manual send renders
// identically to an automated one. The coupon lands ONLY on the D2 step (the
// turma's WELCOME coupon), exactly like the cron. examLabel comes from the
// cohort's real test_date (fallback: "a sua prova").
async function buildDripVars(
  lead: LeadForDrip,
  kind: string,
  step: number,
  pausedCoupons: Set<string>,
): Promise<Record<string, string>> {
  const firstName = (lead.firstName ?? "").trim();
  const weakSpecs = await specialtyNames(lead.weakSpecialties ?? []);
  const funnel = await getFunnelConfig();
  const cohort = lead.targetCohort ?? funnel.defaultCohort;

  let examLabel = "a sua prova";
  if (lead.targetCohort) {
    const admin = createAdminClient();
    const { data: cohortRow } = await admin
      .from("cohorts")
      .select("test_date")
      .eq("slug", lead.targetCohort)
      .maybeSingle();
    if (cohortRow?.test_date) {
      const testDate = new Date(cohortRow.test_date + "T12:00:00");
      examLabel = testDate.toLocaleDateString("pt-BR", {
        day: "numeric",
        month: "long",
      });
    }
  }

  // Withheld while the turma's launch condition closes coupons (lib/cohort-promotions).
  const coupon = step === 2 ? (offeredCoupon(funnel.welcome, cohort, pausedCoupons)?.code ?? null) : null;

  return {
    greeting: firstName ? `Oi, ${firstName}! ` : "Oi! ",
    score: lead.score != null ? String(lead.score) : "—",
    weakSpecialties: weakSpecs.join(", ") || "suas matérias mais difíceis",
    examLabel,
    resultUrl: resultUrl(lead.resultToken ?? ""),
    checkoutUrl: offerCheckoutUrl({
      email: lead.email.toLowerCase(),
      coupon,
      cohort,
      utmCampaign: kind,
    }),
    // Token-based — the unsubscribe route auths by unsubscribe_token (?t=), not
    // by email; the previous email-based URL here produced dead links.
    unsubscribeUrl: unsubscribeUrl(lead.unsubscribeToken ?? ""),
  };
}

/**
 * Manually send a funnel email to the selected leads.
 *
 * `step` picks the template (0=D0 welcome … 4=D7, see STEP_TO_KIND). Omitted /
 * null = each lead's own next step (dripStep + 1), i.e. "advance the sequence".
 *
 * drip_step is written as max(current, step): resending an EARLIER email never
 * rewinds the sequence (the cron would re-send everything after it), while
 * sending a future step advances it so the cron continues from there.
 */
export async function bulkResendDripEmail(
  leadIds: string[],
  step?: number | null,
): Promise<{
  success: boolean;
  sent: number;
  failed: { id: string; email: string; reason: string }[];
}> {
  await requireLeadsRole();

  if (!leadIds || leadIds.length === 0) {
    throw new Error("No lead IDs provided");
  }
  if (step != null && (!Number.isInteger(step) || step < 0 || step > MAX_MANUAL_STEP)) {
    throw new Error("Invalid drip step");
  }

  // Fetch all leads with their drip state
  const leads = await fetchLeadsForDrip(leadIds);

  // Validate: all must be active status
  const inactiveLeads = leads.filter((l) => l.dripStatus !== "active");
  if (inactiveLeads.length > 0) {
    throw new Error(
      `Cannot send to unsubscribed/bounced leads: ${inactiveLeads.map((l) => l.email).join(", ")}`,
    );
  }

  // Validate: the flashcards funnel has its OWN sequence (lead-fc-*, sent by
  // /api/cron/flashcards-drip) — the quiz templates would be wrong for them.
  const fcLeads = leads.filter((l) => l.source === FLASHCARDS_SOURCE);
  if (fcLeads.length > 0) {
    throw new Error(
      `Flashcards-funnel leads have their own email sequence: ${fcLeads.map((l) => l.email).join(", ")}`,
    );
  }

  // "Next step" mode: nobody may already be past the last manual step.
  if (step == null) {
    const maxedLeads = leads.filter((l) => l.dripStep >= MAX_MANUAL_STEP);
    if (maxedLeads.length > 0) {
      throw new Error(
        `Leads already finished the sequence: ${maxedLeads.map((l) => l.email).join(", ")}`,
      );
    }
  }

  // Send emails and track results
  const { sendTemplateEmail } = await import("@/lib/email");
  const { FUNNEL_SENDER_NAME } = await import("@/lib/email-render");
  const failed: { id: string; email: string; reason: string }[] = [];
  let sent = 0;

  const admin = createAdminClient();
  const couponPause = await getCouponOfferPause();
  const defaultCohort = await getDefaultCohortSlug();

  for (const lead of leads) {
    const targetStep = step ?? lead.dripStep + 1;
    const kind = STEP_TO_KIND[targetStep];

    if (!kind) {
      failed.push({
        id: lead.id,
        email: lead.email,
        reason: "No template for step",
      });
      continue;
    }

    // Same rule as the crons: never hand-send copy that shows a coupon the
    // checkout would refuse while the turma's launch condition is open.
    const cohortForCoupon = lead.targetCohort ?? defaultCohort;
    if (couponPause.paused.has(cohortForCoupon) && (await couponPause.templateShowsCoupon(kind))) {
      failed.push({
        id: lead.id,
        email: lead.email,
        reason: "Coupon paused during the launch condition (condição especial)",
      });
      continue;
    }

    try {
      const vars = await buildDripVars(lead, kind, targetStep, couponPause.paused);

      const result = await sendTemplateEmail({
        kind,
        to: lead.email,
        vars,
        fromName: FUNNEL_SENDER_NAME,
      });

      if (!result.ok) {
        failed.push({
          id: lead.id,
          email: lead.email,
          reason: result.reason ?? "Unknown error",
        });
        continue;
      }

      // Never rewind: a resend of an old step keeps drip_step where it was.
      const { error } = await admin
        .from("leads")
        .update({
          drip_step: Math.max(lead.dripStep, targetStep),
          last_emailed_at: new Date().toISOString(),
        })
        .eq("id", lead.id);

      if (error) {
        console.error(`Failed to update lead ${lead.id}:`, error);
        failed.push({
          id: lead.id,
          email: lead.email,
          reason: "Failed to update database",
        });
        continue;
      }

      sent++;
    } catch (e) {
      const reason = e instanceof Error ? e.message : "Unknown error";
      failed.push({ id: lead.id, email: lead.email, reason });
    }
  }

  return { success: failed.length === 0, sent, failed };
}

// ── Custom broadcast (compose + send a one-off email to leads) ────────────────────

// Wall-clock/rate-limit backstop: a single broadcast fans out to at most this many
// recipients. At concurrency 2 (~250ms/send) 300 finishes in ~40s — inside the
// leads page's maxDuration=60. Over the cap we REFUSE (never silently truncate) and
// tell the admin to narrow the audience with the page filters.
const BROADCAST_MAX = 300;

// Which audience bucket a lead falls in. Unsubscribed/bounced ALWAYS win (a hard
// compliance skip — someone who opted out or whose address bounces is never emailed,
// no matter what the admin picked). Otherwise a buyer (converted_at, the same signal
// the "customer" tier pill uses) is `converted`; the rest split on whether they ever
// confirmed their inbox. `active` (verified, not converted) is the core list.
type AudienceBucket = "active" | "unverified" | "converted" | "unsubscribed" | "bounced";
function audienceBucket(
  dripStatus: string,
  verifiedAt: string | null,
  convertedAt: string | null,
): AudienceBucket {
  if (dripStatus === "unsubscribed") return "unsubscribed";
  if (dripStatus === "bounced") return "bounced";
  if (convertedAt || dripStatus === "converted") return "converted";
  return verifiedAt ? "active" : "unverified";
}

// Discriminated result (NOT exported — "use server" files may only export async
// functions; the client reads the inferred return type). `ok:false` carries the
// expected failure so nothing relies on a thrown message reaching the UI (Vercel
// redacts Server Action errors in prod).
type BroadcastResult =
  | { ok: true; sent: number; skipped: number; failed: { email: string; reason: string }[] }
  | { ok: false; error: "empty" | "no_recipients" | "too_many"; cap?: number; requested?: number };

function normalizeSpec(spec: BroadcastSpec): BroadcastSpec {
  const clean = (s: string | undefined) => (s ?? "").trim() || undefined;
  return {
    subject: (spec?.subject ?? "").trim(),
    bodyText: (spec?.bodyText ?? "").trim(),
    headline: clean(spec?.headline),
    ctaLabel: clean(spec?.ctaLabel),
    ctaHref: clean(spec?.ctaHref),
    withGreeting: spec?.withGreeting !== false,
  };
}

/**
 * Send an admin-composed custom email to the given leads (the selected rows, or the
 * whole filtered view — the client resolves the scope to an id list). The admin picks
 * the audience per send via `audience`: converted customers and unverified leads are
 * opt-out (default IN, uncheck to exclude); unsubscribed/bounced are ALWAYS skipped
 * (compliance, not a choice — the Resend webhook is what marks a hard bounce, so that
 * suppression is automatic). Everything not sent is counted in `skipped`. Renders
 * through the branded shell + list-mail footer and stamps last_emailed_at on the
 * successes so "Última atividade" stays honest. Does NOT touch drip_step — a
 * broadcast is not a step in the automated sequence.
 *
 * The CTA may be the {{accessUrl}} tag (BROADCAST_ACCESS_HREF), which resolves to
 * each recipient's own simulado magic link. That link is a credential for THEIR exam
 * session, which is why it is built per-recipient here and never composed by hand.
 */
export async function broadcastToLeads(
  leadIds: string[],
  spec: BroadcastSpec,
  audience?: { includeConverted?: boolean; includeUnverified?: boolean },
): Promise<BroadcastResult> {
  await requireLeadsRole();

  if (!leadIds || leadIds.length === 0) return { ok: false, error: "no_recipients" };
  const clean = normalizeSpec(spec);
  if (!clean.subject || !clean.bodyText) return { ok: false, error: "empty" };

  // Default IN for both optional groups (omitted → include): a caller that doesn't
  // specify gets everyone eligible, matching "what you selected is what you send".
  const includeConverted = audience?.includeConverted !== false;
  const includeUnverified = audience?.includeUnverified !== false;

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("leads")
    .select(
      "id, email, first_name, drip_status, verified_at, converted_at, unsubscribe_token, result_token",
    )
    .in("id", leadIds);
  if (error) {
    console.error("broadcastToLeads fetch error:", error);
    throw new Error("Failed to fetch leads");
  }

  const recipients: BroadcastRecipient[] = [];
  let skipped = 0;
  for (const row of data ?? []) {
    const bucket = audienceBucket(
      (row.drip_status as string) ?? "active",
      (row.verified_at as string | null) ?? null,
      (row.converted_at as string | null) ?? null,
    );
    const included =
      bucket === "active" ||
      (bucket === "converted" && includeConverted) ||
      (bucket === "unverified" && includeUnverified);
    // unsubscribed/bounced fall through here → always skipped.
    if (!included) {
      skipped++;
      continue;
    }
    recipients.push({
      id: row.id as string,
      email: row.email as string,
      firstName: (row.first_name as string | null) ?? null,
      unsubscribeToken: (row.unsubscribe_token as string | null) ?? null,
      // Resolves {{accessUrl}} — every lead row has one (NOT NULL DEFAULT
      // gen_random_uuid()), including addresses captured by another funnel that
      // have never seen the simulado gate.
      resultToken: (row.result_token as string | null) ?? null,
    });
  }

  if (recipients.length === 0) return { ok: false, error: "no_recipients" };
  if (recipients.length > BROADCAST_MAX) {
    return { ok: false, error: "too_many", cap: BROADCAST_MAX, requested: recipients.length };
  }

  const { sendCustomBroadcast } = await import("@/lib/email");
  const results = await sendCustomBroadcast(recipients, clean);

  const okIds = results.filter((r) => r.ok).map((r) => r.id);
  const failed = results
    .filter((r) => !r.ok)
    .map((r) => ({ email: r.email, reason: r.reason ?? "unknown" }));

  if (okIds.length > 0) {
    const { error: upErr } = await admin
      .from("leads")
      .update({ last_emailed_at: new Date().toISOString() })
      .in("id", okIds);
    if (upErr) console.error("broadcastToLeads last_emailed_at update failed:", upErr);
  }

  return { ok: true, sent: okIds.length, skipped, failed };
}

/**
 * Send the composed email to the acting admin's own inbox — the "send a test to
 * myself" safety check before a real blast. Never logged (kept out of the engagement
 * feed) and never carries a real unsubscribe token.
 */
export async function sendBroadcastTestToSelf(
  spec: BroadcastSpec,
): Promise<{ ok: boolean; email: string | null; reason?: string }> {
  await requireLeadsRole();

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const email = user?.email ?? null;
  if (!email) return { ok: false, email: null, reason: "no_email" };

  const clean = normalizeSpec(spec);
  if (!clean.subject || !clean.bodyText) return { ok: false, email, reason: "empty" };

  const { sendCustomBroadcast } = await import("@/lib/email");
  const results = await sendCustomBroadcast(
    // No result_token: a test must never carry a real lead's exam credential, and
    // the acting admin usually has no lead row at all. {{accessUrl}} degrades to
    // the public /simulado-revalida landing page for this send only.
    [{ id: "test", email, firstName: null, unsubscribeToken: null, resultToken: null }],
    clean,
    { log: false },
  );
  const r = results[0];
  return { ok: Boolean(r?.ok), email, reason: r?.ok ? undefined : r?.reason ?? "send_failed" };
}

// ── WhatsApp opt-in: revocation (Karina 2026-09-28) ───────────────────────────
// "SAIR" (or any clear request to stop) arrives on WhatsApp Business by hand, so
// the admin records it here. Sets or clears whatsapp_revoked_at only — the number
// and the original opt-in stay as history, which is the whole point of the status.
export async function setLeadWhatsappRevoked(
  leadId: string,
  revoked: boolean,
): Promise<{ ok: boolean; revokedAt: string | null }> {
  await requireLeadsRole();
  if (typeof leadId !== "string" || !leadId || typeof revoked !== "boolean") {
    throw new Error("Invalid input");
  }
  const admin = createAdminClient();
  const revokedAt = revoked ? new Date().toISOString() : null;
  const { data, error } = await admin
    .from("leads")
    .update({ whatsapp_revoked_at: revokedAt })
    .eq("id", leadId)
    .select("id")
    .maybeSingle();
  if (error || !data) throw new Error("Failed to update lead");
  const { error: evErr } = await admin.from("lead_events").insert({
    lead_id: leadId,
    event_type: revoked ? "whatsapp_revoked" : "whatsapp_revocation_undone",
    metadata: {},
  });
  if (evErr) console.error("whatsapp revoke event failed", evErr);
  return { ok: true, revokedAt };
}

// ── Permanent delete (Karina 2026-09-28) ──────────────────────────────────────
// Archive hides; this removes. The row, its event log (FK cascade) and the
// delivery events keyed by its address all go, so nothing of the lead is left
// in the panel. Deliberately NOT undoable — that is what "arquivar" is for — and
// the confirmation lives in the UI. One audit row keeps who/when/how many, with
// the addresses masked so the audit log itself does not become a copy.
function maskAddress(email: string): string {
  const [user, domain] = email.split("@");
  if (!domain) return "***";
  return `${user.slice(0, 1)}***@${domain}`;
}

export async function bulkDeleteLeads(leadIds: string[]): Promise<{ success: boolean; count: number }> {
  const who = await requireLeadsRole();
  if (!Array.isArray(leadIds) || leadIds.length === 0) throw new Error("No lead IDs provided");
  if (leadIds.length > 200) throw new Error("Too many leads in one delete");

  const admin = createAdminClient();
  const { data: targets, error: readError } = await admin
    .from("leads")
    .select("id, email")
    .in("id", leadIds);
  if (readError) throw new Error("Failed to read leads");
  const rows = (targets ?? []) as { id: string; email: string }[];
  if (rows.length === 0) return { success: true, count: 0 };

  // Delivery/engagement events are keyed by address, not by lead id, so the
  // cascade does not reach them. Remove them first; if the lead delete then
  // fails, the lead simply keeps living without its email history.
  const { error: eventsError } = await admin
    .from("lead_email_events")
    .delete()
    .in("email", rows.map((r) => r.email));
  if (eventsError) console.error("lead_email_events cleanup failed", eventsError);

  const { data: deleted, error } = await admin
    .from("leads")
    .delete()
    .in("id", rows.map((r) => r.id))
    .select("id");
  if (error) {
    console.error("Bulk delete error:", error);
    throw new Error("Failed to delete leads");
  }

  const { error: auditError } = await admin.from("admin_audit_log").insert({
    actor_user_id: who.userId,
    action: "lead_delete",
    details: {
      count: deleted?.length ?? 0,
      leads: rows.map((r) => ({ id: r.id, email: maskAddress(r.email) })),
    },
  });
  if (auditError) console.error("lead_delete audit failed", auditError);

  return { success: true, count: deleted?.length ?? 0 };
}
