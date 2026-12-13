import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { getViewerRole } from "@/lib/viewer";
import { themeTitle } from "@/lib/memorecards-shared";
import { loadDraft, loadPublishedCards, loadThemePage, loadVersionRows } from "@/lib/memorecards-drafts-server";
import { emptyRestoreAllowed, isNewDraftCard } from "@/lib/memorecards-drafts-shared";
import { MemorecardsPreviewFrame } from "./preview-frame-client";

export const metadata = { title: "Pré-visualização" };
export const dynamic = "force-dynamic";

const CONTENT_ROLES = ["super_admin", "content_admin"];

/**
 * Admin preview frame for MemoreCards (Karina 2026-12-12, Etapa 7): "Pré-visualização · Visível apenas ao
 * administrador", Computador / Tablet / Celular, Claro / Escuro, the student page in a frame of that width
 * (/app/previa-conteudo/memorecards/[topicId]), the note "O conteúdo original continua publicado…", "Voltar à edição"
 * and "Publicar e substituir".
 */
export default async function MemorecardsPreviewFramePage({ params }: { params: Promise<{ topicId: string }> }) {
  const role = await getViewerRole();
  if (!role || !CONTENT_ROLES.includes(role)) notFound();
  const { topicId: raw } = await params;
  const topicId = Number(raw);

  const admin = createAdminClient();
  const page = await loadThemePage(admin, topicId);
  if (!page) notFound();
  const [draft, published] = await Promise.all([loadDraft(admin, topicId), loadPublishedCards(admin, topicId)]);
  // A draft restored from a version with no cards may be published empty (the theme goes back to "Em breve").
  const emptyPublishOk = draft?.restoredFrom != null && emptyRestoreAllowed(draft.restoredFrom, (await loadVersionRows(admin, topicId)).rows);

  return (
    <MemorecardsPreviewFrame
      topicId={topicId}
      title={themeTitle(page.title)}
      revision={draft?.revision ?? null}
      publishedCount={published.length}
      draftCount={draft?.cards.length ?? 0}
      newCount={draft ? draft.cards.filter(isNewDraftCard).length : 0}
      emptyPublishOk={emptyPublishOk}
    />
  );
}
