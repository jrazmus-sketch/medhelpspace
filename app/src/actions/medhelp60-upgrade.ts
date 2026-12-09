"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  MEDHELP60_UPGRADE_ROLES,
  isUuid,
  normalizeReason,
  undoErrorIn,
  upgradeErrorIn,
  type UndoError,
  type UpgradeError,
} from "@/lib/medhelp60/upgrade";

// MedHelp 60D independente — Etapa 7, administrative upgrade to the full preparation of the same edition
// (Karina 2026-12-08, test environment only). Schema: schema-patch-60d-etapa7-upgrade.sql.
//
// super_admin only, checked HERE and again by the database (p_actor). Every refusal comes from the database, inside the
// same transaction as the change; the record and the admin_audit_log line are written there too, so an upgrade can
// never happen without its history. No price, no discount, no order is written: the optional order id only LINKS an
// order the student already paid. Only async functions are exported and outcomes are RETURNED (production redacts
// thrown Server Action messages).

type Actor = { ok: true; userId: string } | { ok: false };

async function superAdmin(): Promise<Actor> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { ok: false };
    const { data: profile } = await createAdminClient().from("profiles").select("role").eq("id", user.id).single();
    if (!profile || !(MEDHELP60_UPGRADE_ROLES as readonly string[]).includes(profile.role as string)) return { ok: false };
    return { ok: true, userId: user.id };
  } catch {
    return { ok: false };
  }
}

function revalidateUpgradeScreens() {
  revalidatePath("/admin/upgrade-60d");
  revalidatePath("/admin/members");
}

/** Turns the student's MedHelp 60D independente enrollment of `cohortId` into the full preparation of that edition. */
export async function upgradeMedhelp60ToCompleto(input: {
  userId: string;
  cohortId: number;
  reason: string;
  upgradeOrderId?: string | null;
}): Promise<{ ok: true; upgradeId: number } | { ok: false; error: UpgradeError }> {
  const actor = await superAdmin();
  if (!actor.ok) return { ok: false, error: "FORBIDDEN" };
  if (!isUuid(input?.userId) || !Number.isInteger(input?.cohortId) || input.cohortId <= 0) {
    return { ok: false, error: "NOT_FOUND" };
  }
  const reason = normalizeReason(input.reason);
  if (!reason.ok) return { ok: false, error: "REASON_REQUIRED" };
  const upgradeOrderId = input.upgradeOrderId ? input.upgradeOrderId : null;
  if (upgradeOrderId !== null && !isUuid(upgradeOrderId)) return { ok: false, error: "UPGRADE_ORDER_INVALID" };

  const { data, error } = await createAdminClient().rpc("admin_upgrade_medhelp60_to_completo", {
    p_user_id: input.userId,
    p_cohort_id: input.cohortId,
    p_actor: actor.userId,
    p_reason: reason.value,
    p_upgrade_order_id: upgradeOrderId,
  });
  if (error) {
    const code = upgradeErrorIn(error.message);
    if (code === "GENERIC") console.error("admin_upgrade_medhelp60_to_completo failed", input.cohortId, error.code);
    return { ok: false, error: code };
  }
  revalidateUpgradeScreens();
  return { ok: true, upgradeId: Number((data as { upgrade_id?: number } | null)?.upgrade_id ?? 0) };
}

/** Takes an active upgrade back: the same enrollment returns to the MedHelp 60D independente, every record kept. */
export async function undoMedhelp60Upgrade(input: {
  userId: string;
  cohortId: number;
  reason: string;
}): Promise<{ ok: true } | { ok: false; error: UndoError }> {
  const actor = await superAdmin();
  if (!actor.ok) return { ok: false, error: "FORBIDDEN" };
  if (!isUuid(input?.userId) || !Number.isInteger(input?.cohortId) || input.cohortId <= 0) {
    return { ok: false, error: "NO_ACTIVE_UPGRADE" };
  }
  const reason = normalizeReason(input.reason);
  if (!reason.ok) return { ok: false, error: "REASON_REQUIRED" };

  const { error } = await createAdminClient().rpc("admin_undo_medhelp60_upgrade", {
    p_user_id: input.userId,
    p_cohort_id: input.cohortId,
    p_actor: actor.userId,
    p_reason: reason.value,
  });
  if (error) {
    const code = undoErrorIn(error.message);
    if (code === "GENERIC") console.error("admin_undo_medhelp60_upgrade failed", input.cohortId, error.code);
    return { ok: false, error: code };
  }
  revalidateUpgradeScreens();
  return { ok: true };
}
