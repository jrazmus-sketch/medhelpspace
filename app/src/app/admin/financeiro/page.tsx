import { redirect } from "next/navigation";
import { ensureRecurrenceForecasts, getFinanceCtx } from "@/lib/financeiro/server";
import { loadBackupView, loadExpenseMetrics } from "@/lib/financeiro/queries";
import { loadDashboard } from "@/lib/financeiro/queries-etapa5";
import { isMonthKey } from "@/lib/financeiro/rules";
import { todayKeyBR } from "@/lib/br-date";
import { OverviewClient } from "./overview-client";

export const dynamic = "force-dynamic";

// Visão geral: the indicator panel and the cash flow (Etapa 5, plan v3 items 13 and 15) for a month or a year
// (?periodo=mes&ref=YYYY-MM · ?periodo=ano&ref=YYYY), then the pending work — overdue and upcoming expenses, forecasts
// to confirm, documents missing, the partner's expenses — and the state of the documents' backup. A figure that cannot
// be computed shows "—" with the reason, never zero.
export default async function FinanceiroOverviewPage({ searchParams }: { searchParams: Promise<{ periodo?: string; ref?: string }> }) {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");

  // Same idempotent step as the Despesas page, so the "previstas" count is current even if that page is never opened.
  try {
    await ensureRecurrenceForecasts(ctx);
  } catch (e) {
    console.error("[financeiro overview] forecasts", e instanceof Error ? e.message : e);
  }

  const sp = await searchParams;
  const today = todayKeyBR();
  const currentMonth = today.slice(0, 7);
  const kind: "mes" | "ano" = sp.periodo === "ano" ? "ano" : "mes";
  const refKey =
    kind === "ano"
      ? typeof sp.ref === "string" && /^\d{4}$/.test(sp.ref) && sp.ref >= "2025" && sp.ref <= today.slice(0, 4) ? sp.ref : today.slice(0, 4)
      : typeof sp.ref === "string" && isMonthKey(sp.ref) && sp.ref >= "2025-01" && sp.ref <= currentMonth ? sp.ref : currentMonth;
  const years: string[] = [];
  for (let y = Number(today.slice(0, 4)); y >= 2025; y--) years.push(String(y));

  const [metrics, backup, dashboard] = await Promise.all([
    loadExpenseMetrics().catch((e: unknown) => {
      console.error("[financeiro overview] metrics", e instanceof Error ? e.message : e);
      return null;
    }),
    loadBackupView().catch((e: unknown) => {
      console.error("[financeiro overview] backup", e instanceof Error ? e.message : e);
      return null;
    }),
    loadDashboard(kind === "ano" ? `${refKey}-01` : refKey, kind === "ano" ? `${refKey}-12` : refKey, today).catch((e: unknown) => {
      console.error("[financeiro overview] dashboard", e instanceof Error ? e.message : e);
      return null;
    }),
  ]);

  return <OverviewClient metrics={metrics} backup={backup} dashboard={{ d: dashboard, kind, refKey, years, currentMonth }} />;
}
