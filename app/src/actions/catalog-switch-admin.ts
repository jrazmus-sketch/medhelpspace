"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

// THE SWITCH of the store between the turmas and the product catalog (Revalida Plus, etapa 4,
// part 5 — schema-patch-catalogo-cutover.sql). The whole operation is ONE database function that
// checks itself and is undone if any turma on sale would not be on sale at the same price; this
// file only decides who may call it and refreshes the public pages. super_admin only.
// Only async functions are exported; outcomes are RETURNED (Server Action errors are redacted).

type Result =
  | { ok: true; source: "turmas" | "produtos"; campaigns: number }
  | { ok: false; error: "UNAUTHORIZED" | "BLOCKED" | "PRICE_MISMATCH" | "ALREADY" | "FAILED"; detail?: string };

function refresh() {
  for (const p of ["/admin/produtos", "/admin/cohorts", "/admin/coupons", "/", "/revalida", "/loja", "/questoes-revalida", "/checkout"]) revalidatePath(p);
}

export async function switchStoreSource(target: "turmas" | "produtos"): Promise<Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "UNAUTHORIZED" };
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (profile?.role !== "super_admin") return { ok: false, error: "UNAUTHORIZED" };
  if (target !== "turmas" && target !== "produtos") return { ok: false, error: "FAILED" };

  const { data, error } = await admin.rpc(target === "produtos" ? "catalog_switch_to_products" : "catalog_switch_to_turmas", { p_actor: user.id });
  if (error) {
    const m = error.message ?? "";
    if (/CUTOVER_PRICE_MISMATCH/.test(m)) return { ok: false, error: "PRICE_MISMATCH", detail: m.replace(/^.*CUTOVER_PRICE_MISMATCH\s*/, "") };
    if (/ALREADY_PRODUCTS|CUTOVER_ALREADY_TURMAS/.test(m)) return { ok: false, error: "ALREADY" };
    if (/CUTOVER_BLOCKED/.test(m)) return { ok: false, error: "BLOCKED", detail: m.replace(/^.*CUTOVER_BLOCKED\s*/, "") };
    console.error("switchStoreSource failed", target, error);
    return { ok: false, error: "FAILED" };
  }
  refresh();
  const r = (data ?? {}) as { source?: string; campaigns_migrated?: number; migrated_campaigns_ended?: number };
  return { ok: true, source: target, campaigns: Number(r.campaigns_migrated ?? r.migrated_campaigns_ended ?? 0) };
}
