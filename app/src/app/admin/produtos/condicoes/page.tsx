import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { LaunchCondition, LaunchTurma } from "@/lib/catalog/launch-conditions";
import { CondicoesClient } from "./condicoes-client";

// Comercial → Produtos e campanhas → Condição de lançamento (Revalida Plus, etapa 4, part 4).
export const dynamic = "force-dynamic";

export default async function CondicoesPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !["super_admin", "billing_admin"].includes(profile.role as string)) redirect("/admin");

  const [{ data: rows }, { data: turmas }, { data: orders }, { data: members }] = await Promise.all([
    admin.from("cohort_promotions").select("id, cohort_id, rollover_to_cohort_id, starts_at, ends_at, blocks_coupons, active, notes").order("starts_at", { ascending: false }),
    admin.from("cohorts").select("id, name, active, archived_at, test_date").order("test_date"),
    admin.from("orders").select("promotion_id, status").not("promotion_id", "is", null),
    admin.from("user_cohort_memberships").select("promotion_id").not("promotion_id", "is", null),
  ]);

  // How many paid purchases each condition has, and whether anything at all carries it (then it is on record for good).
  const paid = new Map<number, number>();
  const sold = new Set<number>();
  for (const o of orders ?? []) {
    const id = Number(o.promotion_id);
    sold.add(id);
    if (o.status === "paid") paid.set(id, (paid.get(id) ?? 0) + 1);
  }
  for (const m of members ?? []) sold.add(Number(m.promotion_id));

  const conditions = (rows ?? []).map((r) => ({
    ...(r as unknown as LaunchCondition),
    id: Number(r.id), cohort_id: Number(r.cohort_id), rollover_to_cohort_id: Number(r.rollover_to_cohort_id),
    paidOrders: paid.get(Number(r.id)) ?? 0,
    sold: sold.has(Number(r.id)),
  }));
  const list = (turmas ?? []).map((t) => ({ ...t, id: Number(t.id) })) as LaunchTurma[];

  return <CondicoesClient conditions={conditions} turmas={list} nowIso={new Date().toISOString()} />;
}
