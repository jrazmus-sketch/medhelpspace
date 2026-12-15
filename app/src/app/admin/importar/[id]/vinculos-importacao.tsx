import { createAdminClient } from "@/lib/supabase/admin";
import { loadImportLinkStatus } from "@/lib/vinculos-materiais-server";
import { VinculosImportacaoClient } from "./vinculos-importacao-client";

// "Vínculos com o Meu Plano" on the detail of a Resumos, Revalida Up, MedVoice, Flashcards or AudioCards import
// (Karina 2026-12-14): the materials on the pages this import published that no Meu Plano topic opens yet. Read only,
// content administrators only (the page that renders it is gated). A missing link never blocks the publication and the
// import never creates one.
export async function VinculosImportacao({ importId, resource }: { importId: number; resource: string }) {
  const status = await loadImportLinkStatus(createAdminClient(), importId, resource);
  if (!status) return null;
  return <VinculosImportacaoClient importId={importId} status={status} />;
}
