import { requireContentAdminPage } from "@/lib/clinact/admin-gate";
import { ModelosEInstrucoes } from "./modelos-e-instrucoes";

export const metadata = { title: "Modelos e instruções de importação" };
export const dynamic = "force-dynamic";

// Modelos e instruções de importação (Karina 2026-12-14, item 6): the templates, examples and guides of every resource
// the importer handles, the .zip structures, the naming rules and how to publish and revert. Same audience as
// /admin/importar: super_admin and content_admin only (redirects to /login or /admin otherwise).
export default async function ModelosEInstrucoesPage() {
  await requireContentAdminPage();
  return <ModelosEInstrucoes />;
}
