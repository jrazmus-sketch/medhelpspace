"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { brasiliaInputToIso } from "@/lib/catalog/pricing";
import {
  canReactivate, launchProblems,
  type LaunchCondition, type LaunchForm, type LaunchInput, type LaunchProblem, type LaunchTurma,
} from "@/lib/catalog/launch-conditions";

// The launch condition (cohort_promotions) in the admin: Comercial → Produtos e campanhas →
// Condição de lançamento. Billing roles only (it decides what a buyer is sold). Only async
// functions are exported; expected outcomes are RETURNED; every change is audited.

const ROLES = ["super_admin", "billing_admin"];

type Admin = ReturnType<typeof createAdminClient>;
type Result = { ok: true } | { ok: false; error: "UNAUTHORIZED" | "INVALID" | "NOT_FOUND" | "IN_USE" | "OVERLAP" | "FAILED"; problems?: LaunchProblem[] };

async function billing() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (!profile || !ROLES.includes(String(profile.role))) return null;
  return { userId: user.id, admin };
}

async function audit(admin: Admin, actorId: string, action: string, details: Record<string, unknown>) {
  const { error } = await admin.from("admin_audit_log").insert({ actor_user_id: actorId, action, target_user_id: null, details });
  if (error) console.error(`${action} audit failed`, error);
}

function refresh() {
  revalidatePath("/admin/produtos/condicoes");
  revalidatePath("/");
  revalidatePath("/revalida");
  revalidatePath("/loja");
}

const COLUMNS = "id, cohort_id, rollover_to_cohort_id, starts_at, ends_at, blocks_coupons, active, notes";

async function load(admin: Admin) {
  const [{ data: rows, error }, { data: turmas, error: tErr }] = await Promise.all([
    admin.from("cohort_promotions").select(COLUMNS).order("starts_at", { ascending: false }),
    admin.from("cohorts").select("id, name, active, archived_at, test_date"),
  ]);
  if (error || tErr) throw error ?? tErr;
  return {
    rows: (rows ?? []).map((r) => ({ ...r, id: Number(r.id), cohort_id: Number(r.cohort_id), rollover_to_cohort_id: Number(r.rollover_to_cohort_id) })) as LaunchCondition[],
    turmas: (turmas ?? []).map((t) => ({ ...t, id: Number(t.id) })) as LaunchTurma[],
  };
}

/** True once an order or a membership carries the condition: somebody was sold it. */
async function isSold(admin: Admin, id: number): Promise<boolean> {
  const [o, m] = await Promise.all([
    admin.from("orders").select("id", { count: "exact", head: true }).eq("promotion_id", id),
    admin.from("user_cohort_memberships").select("user_id", { count: "exact", head: true }).eq("promotion_id", id),
  ]);
  if (o.error || m.error) return true; // unknown = treated as sold: never loosen a promise on a failed read
  return (o.count ?? 0) > 0 || (m.count ?? 0) > 0;
}

function toInput(f: LaunchForm): LaunchInput {
  return {
    cohort_id: Number(f.cohort_id),
    rollover_to_cohort_id: Number(f.rollover_to_cohort_id),
    starts_at: brasiliaInputToIso(String(f.starts_local ?? "")),
    ends_at: brasiliaInputToIso(String(f.ends_local ?? "")),
    blocks_coupons: f.blocks_coupons !== false,
    notes: String(f.notes ?? "").trim().slice(0, 500),
  };
}

/** Creates (id null) or changes a condition. */
export async function saveLaunchCondition(id: number | null, form: LaunchForm): Promise<Result> {
  const me = await billing();
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  if (!form || typeof form !== "object") return { ok: false, error: "INVALID" };
  try {
    const { rows, turmas } = await load(me.admin);
    const existing = id == null ? null : rows.find((r) => r.id === id) ?? null;
    if (id != null && !existing) return { ok: false, error: "NOT_FOUND" };
    const input = toInput(form);
    const sold = existing ? await isSold(me.admin, existing.id) : false;
    const problems = launchProblems(input, turmas, rows, existing, sold);
    if (problems.length) return { ok: false, error: "INVALID", problems };
    const values = {
      cohort_id: input.cohort_id, rollover_to_cohort_id: input.rollover_to_cohort_id,
      starts_at: input.starts_at!, ends_at: input.ends_at!, blocks_coupons: input.blocks_coupons, notes: input.notes || null,
    };
    if (existing) {
      const { error } = await me.admin.from("cohort_promotions").update(values).eq("id", existing.id);
      if (error) throw error;
      await audit(me.admin, me.userId, "launch_condition_update", { id: existing.id, before: existing, after: values });
    } else {
      const first = turmas.find((t) => t.id === input.cohort_id)!;
      const slug = `condicao-${first.id}-${input.rollover_to_cohort_id}-${Date.parse(input.starts_at!)}`;
      const { data, error } = await me.admin.from("cohort_promotions").insert({ ...values, slug, active: true }).select("id").single();
      if (error) throw error;
      await audit(me.admin, me.userId, "launch_condition_create", { id: data.id, ...values });
    }
    refresh();
    return { ok: true };
  } catch (e) {
    console.error("saveLaunchCondition failed", e);
    return { ok: false, error: "FAILED" };
  }
}

/** Ends a condition now (active = false) or switches an ended one back on. Buyers already sold it keep it. */
export async function setLaunchConditionActive(id: number, active: boolean): Promise<Result> {
  const me = await billing();
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  try {
    const { rows } = await load(me.admin);
    const row = rows.find((r) => r.id === id);
    if (!row) return { ok: false, error: "NOT_FOUND" };
    if (active && !canReactivate(row, rows)) return { ok: false, error: "OVERLAP" };
    const { error } = await me.admin.from("cohort_promotions").update({ active: !!active }).eq("id", id);
    if (error) throw error;
    await audit(me.admin, me.userId, active ? "launch_condition_reactivate" : "launch_condition_end", { id });
    refresh();
    return { ok: true };
  } catch (e) {
    console.error("setLaunchConditionActive failed", e);
    return { ok: false, error: "FAILED" };
  }
}

/** Deletes a condition nobody was sold. One that was sold stays on record: end it instead. */
export async function deleteLaunchCondition(id: number): Promise<Result> {
  const me = await billing();
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  try {
    const { rows } = await load(me.admin);
    const row = rows.find((r) => r.id === id);
    if (!row) return { ok: false, error: "NOT_FOUND" };
    if (await isSold(me.admin, id)) return { ok: false, error: "IN_USE" };
    const { error } = await me.admin.from("cohort_promotions").delete().eq("id", id);
    if (error) throw error;
    await audit(me.admin, me.userId, "launch_condition_delete", { id, row });
    refresh();
    return { ok: true };
  } catch (e) {
    console.error("deleteLaunchCondition failed", e);
    return { ok: false, error: "FAILED" };
  }
}
