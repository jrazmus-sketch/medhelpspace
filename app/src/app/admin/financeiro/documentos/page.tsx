import { redirect } from "next/navigation";
import { getFinanceCtx } from "@/lib/financeiro/server";
import { loadDocuments, loadExpenseRows, loadSupplierNames, toExpenseOptions } from "@/lib/financeiro/queries";
import { LoadError } from "../_components/ui";
import { DocumentosClient } from "./documentos-client";

export const dynamic = "force-dynamic";

// Central de documentos (plan v3 items 10-12, 18): every stored file with its versions and links, plus the
// confirmed expenses that still have no document.
export default async function DocumentosPage() {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");

  const data = await loadAll().catch((e: unknown) => {
    console.error("[financeiro documentos] load", e instanceof Error ? e.message : e);
    return null;
  });
  if (!data) return <LoadError what="documents" />;
  return <DocumentosClient documents={data.documents} expenses={data.expenses} pending={data.pending} suppliers={data.suppliers} />;
}

async function loadAll() {
  const [expenseRows, suppliers] = await Promise.all([loadExpenseRows(), loadSupplierNames()]);
  const expenses = toExpenseOptions(expenseRows);
  const documents = await loadDocuments(expenses);
  // A forecast has no document to expect yet, and a cancelled expense none at all: only confirmed ones are "pendentes".
  const pending = expenseRows.filter((r) => r.status === "confirmada" && r.documentState === "pendente");
  return { documents, expenses, pending, suppliers };
}
