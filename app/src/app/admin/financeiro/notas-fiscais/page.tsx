import { redirect } from "next/navigation";
import { getFinanceCtx } from "@/lib/financeiro/server";
import { loadSupplierNames } from "@/lib/financeiro/queries";
import { loadSaleViews, loadSubstitutions } from "@/lib/financeiro/queries-etapa23";
import { LoadError } from "../_components/ui";
import { NotasFiscaisClient } from "./notas-fiscais-client";

export const dynamic = "force-dynamic";

// Notas fiscais inside the Financeiro (plan v3 item 10): the Excel / CSV export, the substitutions between a cancelled
// NFS-e and the one that replaced it, and the NFS-e file of each sale. Issuing and cancelling stay on the existing
// /admin/notas-fiscais screen (untouched): this page only records and attaches.
export default async function FinanceiroNotasFiscaisPage() {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");

  const data = await Promise.all([loadSaleViews(), loadSubstitutions(), loadSupplierNames()]).catch((e: unknown) => {
    console.error("[financeiro notas-fiscais] load", e instanceof Error ? e.message : e);
    return null;
  });
  if (!data) return <LoadError what="invoices" />;
  const [sales, substitutions, suppliers] = data;
  return <NotasFiscaisClient sales={sales} substitutions={substitutions} suppliers={suppliers} />;
}
