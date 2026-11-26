"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { FUNNEL_SETTING_KEYS } from "@/lib/cohorts/funnel-config-shared";

// Turmas — the settings that used to live in code and the permanent deletion
// (Revalida Plus, etapa 1 — Karina 2026-11-25). Schema: schema-patch-cohort-admin-autonomy.sql.
//
// Same two conventions as actions/ambassadors.ts: only async functions are exported, and expected
// outcomes are RETURNED (Next.js redacts thrown Server Action messages in production).
//
// Deleting a turma is super_admin only and is decided by the database: admin_delete_cohort()
// re-checks every dependency inside the same transaction as the delete, so this file can never
// delete a turma that something depends on — whatever the screen showed a moment before.

const BILLING_ROLES = ["super_admin", "billing_admin"];

async function requireRole(roles: string[]) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !roles.includes(profile.role as string)) throw new Error("Unauthorized");
  return { userId: user.id, admin };
}

async function audit(actorId: string, action: string, details: Record<string, unknown>) {
  const { error } = await createAdminClient()
    .from("admin_audit_log")
    .insert({ actor_user_id: actorId, action, target_user_id: null, details });
  if (error) console.error(`${action} audit failed`, error);
}

function revalidateEverywhereTurmasShow() {
  revalidatePath("/admin/cohorts");
  revalidatePath("/");
  revalidatePath("/revalida");
  revalidatePath("/loja");
  revalidatePath("/questoes-revalida");
  revalidatePath("/flashcards-revalida");
  revalidatePath("/simulado-revalida");
}

type Blocker = { reason: string; n: number };

/** Why this turma cannot be deleted (empty = it can). Read-only. */
export async function getCohortDeleteCheck(
  cohortId: number,
): Promise<{ ok: true; blockers: Blocker[] } | { ok: false; error: "GENERIC" }> {
  const { admin } = await requireRole(["super_admin"]);
  const { data, error } = await admin.rpc("cohort_delete_blockers", { p_cohort_id: cohortId });
  if (error) {
    console.error("cohort_delete_blockers failed", error);
    return { ok: false, error: "GENERIC" };
  }
  return {
    ok: true,
    blockers: ((data ?? []) as { reason: string; n: number | string }[]).map((b) => ({
      reason: b.reason,
      n: Number(b.n),
    })),
  };
}

/** Permanently deletes a turma that nothing depends on. Refused (with the reasons) otherwise. */
export async function deleteCohortPermanently(
  cohortId: number,
): Promise<
  | { ok: true }
  | { ok: false; error: "HAS_DEPENDENCIES"; blockers: Blocker[] }
  | { ok: false; error: "NOT_FOUND" | "GENERIC" }
> {
  const { userId, admin } = await requireRole(["super_admin"]);
  const { data, error } = await admin.rpc("admin_delete_cohort", { p_cohort_id: cohortId });
  if (error) {
    if (error.message.includes("COHORT_HAS_DEPENDENCIES")) {
      const check = await getCohortDeleteCheck(cohortId);
      return { ok: false, error: "HAS_DEPENDENCIES", blockers: check.ok ? check.blockers : [] };
    }
    if (error.message.includes("COHORT_NOT_FOUND")) return { ok: false, error: "NOT_FOUND" };
    console.error("admin_delete_cohort failed", error);
    return { ok: false, error: "GENERIC" };
  }
  // The whole row goes into the audit log: it is the only record left of the turma.
  await audit(userId, "cohort_delete", { cohort_id: cohortId, deleted: data });
  revalidateEverywhereTurmasShow();
  return { ok: true };
}

/** The "quando" text the free funnels show for this turma. Empty = derived from the exam date. */
export async function updateCohortFunnelLabel(
  cohortId: number,
  label: string,
): Promise<{ ok: true } | { ok: false; error: "TOO_LONG" | "GENERIC" }> {
  const { userId, admin } = await requireRole(BILLING_ROLES);
  const value = label.trim();
  if (value.length > 60) return { ok: false, error: "TOO_LONG" };
  const { data: before } = await admin
    .from("cohorts")
    .select("slug, funnel_when_label")
    .eq("id", cohortId)
    .maybeSingle();
  const { error } = await admin
    .from("cohorts")
    .update({ funnel_when_label: value || null })
    .eq("id", cohortId);
  if (error) {
    console.error("updateCohortFunnelLabel failed", error);
    return { ok: false, error: "GENERIC" };
  }
  if ((before?.funnel_when_label ?? "") !== value) {
    await audit(userId, "cohort_update", {
      cohort_id: cohortId,
      slug: before?.slug ?? null,
      changes: { funnel_when_label: { before: before?.funnel_when_label ?? null, after: value || null } },
    });
  }
  revalidateEverywhereTurmasShow();
  return { ok: true };
}

/**
 * Default turma + the coupons the funnels offer. Every value is checked against the database:
 * the default must be an ACTIVE turma, a coupon must exist (empty = the funnels offer no code).
 */
export async function updateFunnelSettings(input: {
  defaultCohort: string;
  welcomeCoupon: string;
  recoveryCoupon: string;
  undecidedCoupon: string;
}): Promise<
  { ok: true } | { ok: false; error: "INVALID_COHORT" | "INVALID_COUPON" | "UNDECIDED_COUPON_SCOPED" | "GENERIC" }
> {
  const { userId, admin } = await requireRole(BILLING_ROLES);

  const slug = input.defaultCohort.trim();
  const { data: cohort } = await admin
    .from("cohorts")
    .select("slug")
    .eq("slug", slug)
    .eq("active", true)
    .maybeSingle();
  if (!cohort) return { ok: false, error: "INVALID_COHORT" };

  const codes = {
    [FUNNEL_SETTING_KEYS.welcomeCoupon]: input.welcomeCoupon.trim().toUpperCase(),
    [FUNNEL_SETTING_KEYS.recoveryCoupon]: input.recoveryCoupon.trim().toUpperCase(),
    [FUNNEL_SETTING_KEYS.undecidedCoupon]: input.undecidedCoupon.trim().toUpperCase(),
  };
  const wanted = [...new Set(Object.values(codes).filter(Boolean))];
  if (wanted.length > 0) {
    const { data: found, error } = await admin
      .from("coupons")
      .select("code, applies_to_cohort_slugs")
      .in("code", wanted);
    if (error) {
      console.error("updateFunnelSettings: coupons read failed", error);
      return { ok: false, error: "GENERIC" };
    }
    const byCode = new Map((found ?? []).map((c) => [(c.code as string).toUpperCase(), c]));
    if (wanted.some((c) => !byCode.has(c))) return { ok: false, error: "INVALID_COUPON" };
    // An undecided lead picks the turma at checkout: only an all-turma coupon works there.
    const und = codes[FUNNEL_SETTING_KEYS.undecidedCoupon];
    if (und && byCode.get(und)?.applies_to_cohort_slugs != null) {
      return { ok: false, error: "UNDECIDED_COUPON_SCOPED" };
    }
  }

  const next: Record<string, string> = { [FUNNEL_SETTING_KEYS.defaultCohort]: slug, ...codes };
  const keys = Object.keys(next);
  const { data: beforeRows } = await admin.from("site_settings").select("key, value").in("key", keys);
  const before = Object.fromEntries((beforeRows ?? []).map((r) => [r.key as string, (r.value as string | null) ?? ""]));

  const { error } = await admin
    .from("site_settings")
    .upsert(keys.map((key) => ({ key, value: next[key], updated_at: new Date().toISOString() })));
  if (error) {
    console.error("updateFunnelSettings failed", error);
    return { ok: false, error: "GENERIC" };
  }

  const changes: Record<string, { before: string; after: string }> = {};
  for (const key of keys) {
    if ((before[key] ?? "") !== next[key]) changes[key] = { before: before[key] ?? "", after: next[key] };
  }
  if (Object.keys(changes).length > 0) await audit(userId, "funnel_settings_update", { changes });

  revalidateEverywhereTurmasShow();
  return { ok: true };
}

/**
 * Turns a student's single-edition membership into a Revalida Plus: the SAME row gets the Plus
 * product and the pending passage to the second edition. No charge, no order, no second
 * membership. Every refusal comes from the database (admin_upgrade_membership_to_plus).
 */
export async function upgradeMemberToPlus(
  userId: string,
  plusProductId: number,
): Promise<
  | { ok: true }
  | {
      ok: false;
      error: "NOT_A_PLUS_PRODUCT" | "NOT_IN_FIRST_EDITION" | "ALREADY_HAS_PASSAGE" | "ALREADY_IN_SECOND_EDITION" | "GENERIC";
    }
> {
  const { userId: actorId, admin } = await requireRole(BILLING_ROLES);
  const { data, error } = await admin.rpc("admin_upgrade_membership_to_plus", {
    p_user_id: userId,
    p_plus_product_id: plusProductId,
  });
  if (error) {
    for (const code of ["NOT_A_PLUS_PRODUCT", "NOT_IN_FIRST_EDITION", "ALREADY_HAS_PASSAGE", "ALREADY_IN_SECOND_EDITION"] as const) {
      if (error.message.includes(code)) return { ok: false, error: code };
    }
    console.error("admin_upgrade_membership_to_plus failed", error);
    return { ok: false, error: "GENERIC" };
  }
  const { error: auditErr } = await createAdminClient()
    .from("admin_audit_log")
    .insert({ actor_user_id: actorId, action: "membership_upgrade_plus", target_user_id: userId, details: data ?? {} });
  if (auditErr) console.error("membership_upgrade_plus audit failed", auditErr);
  revalidatePath("/admin/members");
  return { ok: true };
}
