import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadBenefitRows } from "@/lib/catalog/benefits";
import { getCatalogSource } from "@/lib/catalog/storefront";
import { BeneficiosClient } from "./beneficios-client";

// Comercial → Produtos e campanhas → Listas de benefícios (Revalida Plus, etapa 4, part 4).
export const dynamic = "force-dynamic";

export default async function BeneficiosPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !["super_admin", "billing_admin", "content_admin"].includes(profile.role as string)) redirect("/admin");

  const [rows, source, { data: products }] = await Promise.all([
    loadBenefitRows(),
    getCatalogSource(),
    admin
      .from("revalida_products")
      .select("id, name, kind, status, first:cohorts!revalida_products_first_cohort_id_fkey ( archived_at, active )")
      .order("display_order")
      .order("id"),
  ]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const options = ((products ?? []) as any[])
    .filter((p) => {
      // Products of a live turma only: an inactive or archived turma sells nothing.
      const first = Array.isArray(p.first) ? p.first[0] : p.first;
      return first?.archived_at == null && first?.active === true && p.status !== "closed";
    })
    .map((p) => ({ id: Number(p.id), name: String(p.name), kind: p.kind === "revalida_plus" ? ("revalida_plus" as const) : ("revalida" as const) }));

  return <BeneficiosClient rows={rows} products={options} source={source} />;
}
