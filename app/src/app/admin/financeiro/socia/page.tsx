import { redirect } from "next/navigation";
import { getFinanceCtx } from "@/lib/financeiro/server";
import { loadCategories, loadExpenseRows, loadSupplierNames } from "@/lib/financeiro/queries";
import { loadPartnerBalance, loadPartnerMovements } from "@/lib/financeiro/queries-etapa23";
import { LoadError } from "../_components/ui";
import { SociaClient } from "./socia-client";

export const dynamic = "force-dynamic";

// Sócia (plan v3 item 8): the expenses paid with the partner's own money (Etapa 1) and, from Etapa 3, her movements —
// reimbursements linked to those expenses, contributions, loans and repayments, pró-labore and its charges, profit
// distribution, other withdrawals — with the reimbursement balance and the loan balance kept apart.
export default async function SociaPage() {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");

  const data = await loadAll().catch((e: unknown) => {
    console.error("[financeiro socia] load", e instanceof Error ? e.message : e);
    return null;
  });
  if (!data) return <LoadError what="partner" />;
  return <SociaClient {...data} />;
}

async function loadAll() {
  const [rows, categories, suppliers, balance] = await Promise.all([loadExpenseRows(), loadCategories(), loadSupplierNames(), loadPartnerBalance()]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const movements = await loadPartnerMovements((id) => {
    const e = byId.get(id);
    return e ? { code: e.code, description: e.description } : null;
  });
  // partner_state is set only for a confirmed expense funded by the partner; a forecast or a cancelled one has none.
  const partnerRows = rows.filter((r) => r.fundingSource === "socia" && r.partnerState != null);
  return { rows: partnerRows, categories, suppliers, movements, balance };
}
