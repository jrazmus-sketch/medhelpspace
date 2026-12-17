import { redirect } from "next/navigation";
import { getFinanceCtx } from "@/lib/financeiro/server";
import { loadClosingList, loadMonthClosing, loadYearClosing } from "@/lib/financeiro/queries-etapa5";
import { isMonthKey } from "@/lib/financeiro/rules";
import { todayKeyBR } from "@/lib/br-date";
import { LoadError } from "../_components/ui";
import { FechamentoClient } from "./fechamento-client";

export const dynamic = "force-dynamic";

// Fechamento mensal e anual (plan v3 item 16, Etapa 5): the list of months and years, and the 12-step checklist of
// the month chosen (?mes=YYYY-MM) or the annual closing (?ano=YYYY).
export default async function FinanceiroFechamentoPage({ searchParams }: { searchParams: Promise<{ mes?: string; ano?: string }> }) {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");
  const sp = await searchParams;
  const today = todayKeyBR();
  const mes = typeof sp.mes === "string" && isMonthKey(sp.mes) ? sp.mes : null;
  const ano = typeof sp.ano === "string" && /^\d{4}$/.test(sp.ano) ? Number(sp.ano) : null;

  const data = await Promise.all([
    loadClosingList(today),
    mes ? loadMonthClosing(mes, today) : Promise.resolve(null),
    ano ? loadYearClosing(ano, today) : Promise.resolve(null),
  ]).catch((e: unknown) => {
    console.error("[financeiro fechamento] load", e instanceof Error ? e.message : e);
    return null;
  });
  if (!data) return <LoadError what="closing" />;
  const [list, month, year] = data;
  return <FechamentoClient list={list} month={month} year={year} />;
}
