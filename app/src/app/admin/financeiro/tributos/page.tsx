import { redirect } from "next/navigation";
import { getFinanceCtx } from "@/lib/financeiro/server";
import { loadSupplierNames } from "@/lib/financeiro/queries";
import { loadTaxPeriods, loadTaxYears } from "@/lib/financeiro/queries-etapa23";
import { TAX_SITUATIONS } from "@/lib/financeiro/view-types-etapa23";
import { LoadError } from "../_components/ui";
import { TributosClient, type TributosInitial } from "./tributos-client";

export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

function parseInitial(sp: Record<string, string | string[] | undefined>): TributosInitial {
  const situacao = first(sp.situacao);
  const ano = first(sp.ano);
  return {
    situacao: situacao === "pendencia" || (TAX_SITUATIONS as readonly string[]).includes(situacao) ? situacao : "",
    ano: /^\d{4}$/.test(ano) ? ano : "",
  };
}

// Tributos (plan v3 items 9-10): the Simples Nacional month by month and the annual declaration. The official values
// are typed in from the PGDAS-D / DAS: the platform calculates no tax.
export default async function TributosPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");

  const initial = parseInitial(await searchParams);
  const data = await Promise.all([loadTaxPeriods(), loadTaxYears(), loadSupplierNames()]).catch((e: unknown) => {
    console.error("[financeiro tributos] load", e instanceof Error ? e.message : e);
    return null;
  });
  if (!data) return <LoadError what="taxes" />;
  const [periods, years, suppliers] = data;
  return <TributosClient periods={periods} years={years} suppliers={suppliers} initial={initial} />;
}
