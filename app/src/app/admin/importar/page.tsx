import { requireContentAdminPage } from "@/lib/clinact/admin-gate";
import { createAdminClient } from "@/lib/supabase/admin";
import { ImportarClient, type ImportListRow } from "./importar-client";
import { ModelosLink } from "./modelos-link";

export const metadata = { title: "Importar conteúdos" };
export const dynamic = "force-dynamic";

// Importação I1 (Karina 2026-12-11): Admin › Conteúdo › Importar. Only the official Revalida questions in I1; the
// other resources wait for her authorization of I2–I7.
export default async function ImportarPage() {
  await requireContentAdminPage();
  const admin = createAdminClient();
  const { data: imports } = await admin
    .from("content_imports")
    .select("id, created_at, file_name, mode, status, totals, resource, content_import_pages(page_id, status)")
    .order("created_at", { ascending: false })
    .limit(200); // every resource lists only its own imports
  const rows: ImportListRow[] = (imports ?? []).map((i) => {
    const pages = (i.content_import_pages ?? []) as { page_id: number; status: string }[];
    return {
      id: Number(i.id),
      createdAt: i.created_at as string,
      fileName: i.file_name as string,
      mode: i.mode as "individual" | "lote",
      status: i.status as string,
      pages: pages.length,
      published: pages.filter((p) => p.status === "publicada").length,
      drafts: pages.filter((p) => p.status === "rascunho").length,
      resource: String((i as { resource?: string }).resource ?? "questoes_oficiais"),
      themes: Number((i.totals as { temas?: number } | null)?.temas) || 0,
    };
  });
  // Karina 2026-12-14, item 6: the templates and instructions are one click away from the top of the importer
  return (
    <div className="space-y-6">
      <div className="mx-auto max-w-5xl">
        <ModelosLink />
      </div>
      <ImportarClient imports={rows} />
    </div>
  );
}
