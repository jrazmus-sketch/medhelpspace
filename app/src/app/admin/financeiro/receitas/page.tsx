import { redirect } from "next/navigation";
import { getFinanceCtx } from "@/lib/financeiro/server";
import { loadSettings, loadSupplierNames } from "@/lib/financeiro/queries";
import { loadRefundEvents, loadSaleViews, loadTaxPeriods } from "@/lib/financeiro/queries-etapa23";
import { readCompetenceRule } from "@/lib/financeiro/view-types-etapa23";
import { LoadError } from "../_components/ui";
import { ReceitasClient, type ReceitasInitial } from "./receitas-client";

export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

function parseInitial(sp: Record<string, string | string[] | undefined>): ReceitasInitial {
  const competencia = first(sp.competencia);
  return {
    secao: first(sp.secao) === "estornos" ? "estornos" : "vendas",
    competencia: competencia === "informada" || competencia === "a-informar" ? competencia : "",
    q: first(sp.q).slice(0, 100),
  };
}

// Receitas (plan v3 items 4-6): every sale of Revalida (orders) and ClinAct (paid invoices) with its fiscal
// competence, and the refunds apart from the sale. Orders and invoices are only READ here.
export default async function ReceitasPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");

  const initial = parseInitial(await searchParams);
  const data = await loadAll().catch((e: unknown) => {
    console.error("[financeiro receitas] load", e instanceof Error ? e.message : e);
    return null;
  });
  if (!data) return <LoadError what="revenue" />;
  return <ReceitasClient {...data} initial={initial} />;
}

async function loadAll() {
  const [sales, settings, periods, suppliers] = await Promise.all([loadSaleViews(), loadSettings(), loadTaxPeriods(), loadSupplierNames()]);
  const events = await loadRefundEvents(periods);
  const ruleSetting = settings.find((s) => s.key === "regra_competencia");
  return {
    sales,
    events,
    periods,
    suppliers,
    rule: readCompetenceRule(ruleSetting?.value),
    ruleNote: ruleSetting?.note ?? null,
  };
}
