import { redirect } from "next/navigation";
import { ensureRecurrenceForecasts, getFinanceCtx } from "@/lib/financeiro/server";
import { loadCategories, loadExpenseRows, loadRecurrences, loadSupplierNames } from "@/lib/financeiro/queries";
import { PAYMENT_STATES } from "@/lib/financeiro/rules";
import { LoadError } from "../_components/ui";
import { DespesasClient, type Aba, type DespesasInitial } from "./despesas-client";

export const dynamic = "force-dynamic";

const ABAS: Aba[] = ["todas", "a-pagar", "previstas", "pagas", "canceladas"];
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

function parseInitial(sp: Record<string, string | string[] | undefined>): DespesasInitial {
  const aba = first(sp.aba) as Aba;
  const situacao = first(sp.situacao);
  const documento = first(sp.documento);
  const mes = first(sp.mes);
  return {
    view: first(sp.secao) === "recorrencias" ? "recorrencias" : "despesas",
    aba: ABAS.includes(aba) ? aba : "todas",
    situacao: (PAYMENT_STATES as readonly string[]).includes(situacao) ? situacao : "",
    documento: ["ok", "pendente", "nao_aplicavel"].includes(documento) ? documento : "",
    mes: /^\d{4}-\d{2}$/.test(mes) ? mes : "",
    q: first(sp.q).slice(0, 100),
  };
}

// Despesas (plan v3 item 7). Opening the page creates the "prevista" occurrences of the active recurrences that are
// still missing (idempotent: one per recurrence and month).
export default async function DespesasPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");

  try {
    await ensureRecurrenceForecasts(ctx);
  } catch (e) {
    console.error("[financeiro despesas] forecasts", e instanceof Error ? e.message : e);
  }

  const initial = parseInitial(await searchParams);
  const data = await Promise.all([loadExpenseRows(), loadRecurrences(), loadCategories(), loadSupplierNames()]).catch((e: unknown) => {
    console.error("[financeiro despesas] load", e instanceof Error ? e.message : e);
    return null;
  });
  if (!data) return <LoadError what="expenses" />;
  const [rows, recurrences, categories, suppliers] = data;
  return <DespesasClient rows={rows} recurrences={recurrences} categories={categories} suppliers={suppliers} initial={initial} />;
}
