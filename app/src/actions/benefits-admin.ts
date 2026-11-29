"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  BENEFIT_SURFACES, draftProblems,
  type BenefitDraftLine, type BenefitProblem, type BenefitSurface,
} from "@/lib/catalog/benefits-shared";

// The benefit lists of the sales page and the store (sales_benefits — Revalida Plus, etapa 4,
// part 4). A list is edited as a DRAFT, previewed on /previa/*, then published whole.
// Conventions: only async functions exported; expected outcomes are RETURNED, never thrown;
// every change is audited. Texts, so the content roles may edit them as well as billing.

const ROLES = ["super_admin", "billing_admin", "content_admin"];

type Result = { ok: true; count: number } | { ok: false; error: "UNAUTHORIZED" | "INVALID" | "NO_DRAFT" | "FAILED"; problems?: BenefitProblem[] };

async function staff() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (!profile || !ROLES.includes(String(profile.role))) return null;
  return { userId: user.id, admin };
}

function refresh() {
  revalidatePath("/admin/produtos/beneficios");
  revalidatePath("/revalida");
  revalidatePath("/loja");
}

const isSurface = (s: unknown): s is BenefitSurface => BENEFIT_SURFACES.includes(s as BenefitSurface);

function clean(lines: unknown): BenefitDraftLine[] | null {
  if (!Array.isArray(lines)) return null;
  const out: BenefitDraftLine[] = [];
  for (const l of lines) {
    if (!l || typeof l !== "object") return null;
    const r = l as Record<string, unknown>;
    if (typeof r.text !== "string") return null;
    const kind = r.kind === "revalida" || r.kind === "revalida_plus" ? r.kind : null;
    const productId = typeof r.product_id === "number" && Number.isInteger(r.product_id) ? r.product_id : null;
    out.push({ text: r.text.trim(), visible: r.visible !== false, kind, product_id: productId });
  }
  return out;
}

/** Saves the working copy of one list. Nothing public changes. */
export async function saveBenefitsDraft(surface: string, lines: unknown): Promise<Result> {
  const me = await staff();
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  const rows = clean(lines);
  if (!isSurface(surface) || !rows) return { ok: false, error: "INVALID" };
  const problems = draftProblems(rows, surface);
  if (problems.length) return { ok: false, error: "INVALID", problems };
  const { data, error } = await me.admin.rpc("sales_benefits_save_draft", { p_surface: surface, p_rows: rows });
  if (error) {
    console.error("sales_benefits_save_draft failed", error);
    return { ok: false, error: "FAILED" };
  }
  const { error: auditErr } = await me.admin.from("admin_audit_log").insert({
    actor_user_id: me.userId, action: "benefits_draft_save", target_user_id: null, details: { surface, lines: rows.length },
  });
  if (auditErr) console.error("benefits_draft_save audit failed", auditErr);
  refresh();
  return { ok: true, count: Number(data ?? rows.length) };
}

/** The saved draft becomes the published list. */
export async function publishBenefits(surface: string): Promise<Result> {
  const me = await staff();
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  if (!isSurface(surface)) return { ok: false, error: "INVALID" };
  const { data: before } = await me.admin.from("sales_benefits").select("text, visible, kind, product_id, position")
    .eq("surface", surface).eq("stage", "published").order("position");
  const { data, error } = await me.admin.rpc("sales_benefits_publish", { p_surface: surface });
  if (error) {
    if (/BENEFITS_NO_DRAFT/.test(error.message ?? "")) return { ok: false, error: "NO_DRAFT" };
    console.error("sales_benefits_publish failed", error);
    return { ok: false, error: "FAILED" };
  }
  const { data: after } = await me.admin.from("sales_benefits").select("text, visible, kind, product_id, position")
    .eq("surface", surface).eq("stage", "published").order("position");
  const { error: auditErr } = await me.admin.from("admin_audit_log").insert({
    actor_user_id: me.userId, action: "benefits_publish", target_user_id: null, details: { surface, before: before ?? [], after: after ?? [] },
  });
  if (auditErr) console.error("benefits_publish audit failed", auditErr);
  refresh();
  return { ok: true, count: Number(data ?? 0) };
}

/** Throws the working copy away; the published list stays as it is. */
export async function discardBenefitsDraft(surface: string): Promise<Result> {
  const me = await staff();
  if (!me) return { ok: false, error: "UNAUTHORIZED" };
  if (!isSurface(surface)) return { ok: false, error: "INVALID" };
  const { data, error } = await me.admin.rpc("sales_benefits_discard_draft", { p_surface: surface });
  if (error) {
    console.error("sales_benefits_discard_draft failed", error);
    return { ok: false, error: "FAILED" };
  }
  const { error: auditErr } = await me.admin.from("admin_audit_log").insert({
    actor_user_id: me.userId, action: "benefits_draft_discard", target_user_id: null, details: { surface },
  });
  if (auditErr) console.error("benefits_draft_discard audit failed", auditErr);
  refresh();
  return { ok: true, count: Number(data ?? 0) };
}
