import { redirect } from "next/navigation";
import { getFinanceCtx } from "@/lib/financeiro/server";
import { loadExportHistory } from "@/lib/financeiro/queries-etapa4";
import { todayKeyBR } from "@/lib/br-date";
import { LoadError } from "../_components/ui";
import { ExportarClient } from "./exportar-client";

export const dynamic = "force-dynamic";

// Exportar para a contabilidade (plan v3 item 12, Etapa 4): choose the period and the groups, check the pending
// items, and assemble the ZIP in the browser, written straight to disk. The history lists every package generated.
export default async function FinanceiroExportarPage() {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");

  const history = await loadExportHistory().catch((e: unknown) => {
    console.error("[financeiro exportar] load", e instanceof Error ? e.message : e);
    return null;
  });
  if (!history) return <LoadError what="exports" />;
  return <ExportarClient history={history} today={todayKeyBR()} />;
}
