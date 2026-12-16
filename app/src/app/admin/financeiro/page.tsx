import { redirect } from "next/navigation";
import { ensureRecurrenceForecasts, getFinanceCtx } from "@/lib/financeiro/server";
import { loadBackupView, loadExpenseMetrics } from "@/lib/financeiro/queries";
import { OverviewClient } from "./overview-client";

export const dynamic = "force-dynamic";

// Visão geral (Etapa 1): the pending work of the stage — overdue and upcoming expenses, forecasts to confirm,
// documents missing, the partner's expenses, and the state of the documents' backup. The full indicator panel
// arrives in Etapa 5. A card that cannot be computed shows "—" with the reason, never zero.
export default async function FinanceiroOverviewPage() {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");

  // Same idempotent step as the Despesas page, so the "previstas" count is current even if that page is never opened.
  try {
    await ensureRecurrenceForecasts(ctx);
  } catch (e) {
    console.error("[financeiro overview] forecasts", e instanceof Error ? e.message : e);
  }

  const [metrics, backup] = await Promise.all([
    loadExpenseMetrics().catch((e: unknown) => {
      console.error("[financeiro overview] metrics", e instanceof Error ? e.message : e);
      return null;
    }),
    loadBackupView().catch((e: unknown) => {
      console.error("[financeiro overview] backup", e instanceof Error ? e.message : e);
      return null;
    }),
  ]);

  return <OverviewClient metrics={metrics} backup={backup} />;
}
