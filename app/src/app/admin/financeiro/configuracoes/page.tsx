import { redirect } from "next/navigation";
import { getFinanceCtx } from "@/lib/financeiro/server";
import { loadSettings } from "@/lib/financeiro/queries";
import { LoadError } from "../_components/ui";
import { ConfiguracoesClient } from "./configuracoes-client";

export const dynamic = "force-dynamic";

// Configurações: three values an administrator types in. A value that was never typed is "pendente" — nothing is
// presumed (Karina 2026-12-16).
export default async function ConfiguracoesPage() {
  const ctx = await getFinanceCtx();
  if (!ctx) redirect("/admin");

  const settings = await loadSettings().catch((e: unknown) => {
    console.error("[financeiro configuracoes] load", e instanceof Error ? e.message : e);
    return null;
  });
  if (!settings) return <LoadError what="settings" />;
  return <ConfiguracoesClient settings={settings} />;
}
