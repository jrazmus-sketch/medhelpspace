import { redirect } from "next/navigation";
import { getFinanceCtx } from "@/lib/financeiro/server";
import { loadCategories, loadExpenseRows, loadSupplierNames } from "@/lib/financeiro/queries";
import { LoadError } from "../_components/ui";
import { SociaClient } from "./socia-client";

export const dynamic = "force-dynamic";

// Sócia (plan v3 item 8, Etapa 1): the expenses paid with the partner's own money, by what each one is waiting for.
// Reimbursements, contributions, loans, pro-labore and profit distribution arrive in Etapa 3.
export default async function SociaPage() {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");

  const data = await Promise.all([loadExpenseRows(), loadCategories(), loadSupplierNames()]).catch((e: unknown) => {
    console.error("[financeiro socia] load", e instanceof Error ? e.message : e);
    return null;
  });
  if (!data) return <LoadError what="partner" />;
  const [rows, categories, suppliers] = data;
  // partner_state is set only for a confirmed expense funded by the partner; a forecast or a cancelled one has none.
  const partnerRows = rows.filter((r) => r.fundingSource === "socia" && r.partnerState != null);
  return <SociaClient rows={partnerRows} categories={categories} suppliers={suppliers} />;
}
