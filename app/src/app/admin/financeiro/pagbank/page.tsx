import { redirect } from "next/navigation";
import { getFinanceCtx } from "@/lib/financeiro/server";
import { loadPagbankView } from "@/lib/financeiro/queries-etapa5";
import { todayKeyBR } from "@/lib/br-date";
import { LoadError } from "../_components/ui";
import { PagbankClient } from "./pagbank-client";

export const dynamic = "force-dynamic";

// PagBank (plan v3 item 14, Etapa 5): import of the official EDI extracts, months covered, and the reconciliation
// with the platform's sales — divergences listed for a person to check. Nothing here changes orders or access.
export default async function FinanceiroPagbankPage() {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");
  const view = await loadPagbankView(todayKeyBR()).catch((e: unknown) => {
    console.error("[financeiro pagbank] load", e instanceof Error ? e.message : e);
    return null;
  });
  if (!view) return <LoadError what="pagbank" />;
  return <PagbankClient view={view} today={todayKeyBR()} />;
}
