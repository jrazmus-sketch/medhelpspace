import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { getViewerRole } from "@/lib/viewer";
import { isDraftEligible, isFlashcardDeck, isQuestionPage, normalizePayload, type DraftPayload } from "@/lib/content-drafts/shared";
import { parseVersionParam } from "@/lib/content-drafts/versions";
import { loadRestorePlan, loadVersionSnapshot } from "@/lib/content-drafts/versions-server";
import { getAuthUser } from "@/lib/viewer";
import { PreviewFrameClient } from "./preview-frame-client";

export const metadata = { title: "Pré-visualização" };
export const dynamic = "force-dynamic";

const CONTENT_ROLES = ["super_admin", "content_admin"];

/**
 * Admin preview frame (Karina 2026-12-10, her print): "Pré-visualização · Visível apenas ao administrador",
 * Computador / Tablet / Celular, Claro / Escuro, the student page in a frame of that width
 * (/app/previa-conteudo/[id]), the note "O conteúdo original continua publicado…", "Voltar à edição" and
 * "Salvar e publicar".
 *
 * Etapa 6: ?versao=N frames a PAST version of the page instead (0 = the original, before the first recorded
 * publication) through the same student view. The frame says it is a past version, that nothing is recorded and that
 * the published page is unchanged, and offers "Restaurar esta versão" (which makes it the page's draft) and "Voltar".
 */
export default async function PreviewFramePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ versao?: string }>;
}) {
  const role = await getViewerRole();
  if (!role || !CONTENT_ROLES.includes(role)) notFound();
  const { id } = await params;
  const pageId = Number(id);
  if (!Number.isInteger(pageId) || pageId <= 0) notFound();

  const admin = createAdminClient();
  const { data: page } = await admin
    .from("pages")
    .select("id, title, type, track_id, status, slug")
    .eq("id", pageId)
    .maybeSingle();
  if (!page || !isDraftEligible(page)) notFound();

  const { versao } = await searchParams;
  const versionNumber = parseVersionParam(versao);
  if (versao != null && versionNumber == null) notFound();
  if (versionNumber != null) {
    const user = await getAuthUser();
    const [past, plan] = await Promise.all([
      loadVersionSnapshot(admin, pageId, versionNumber),
      loadRestorePlan(admin, pageId, versionNumber, user?.id ?? null),
    ]);
    if (!past) notFound();
    return (
      <PreviewFrameClient
        pageId={pageId}
        title={past.payload.page.title}
        revision={null}
        statusChange={null}
        removedTitles={[]}
        version={{ number: versionNumber, entry: past.entry, plan }}
      />
    );
  }

  const [{ data: draft }, { data: lessons }, { data: generated }] = await Promise.all([
    admin.from("content_drafts").select("payload, revision").eq("page_id", pageId).maybeSingle(),
    admin.from("lessons").select("id, title").eq("page_id", pageId).order("position"),
    admin.from("flashcard_groups").select("audiocard_lesson_id").not("audiocard_lesson_id", "is", null),
  ]);
  const payload = draft ? normalizePayload(draft.payload as DraftPayload) : null;
  const generatedIds = new Set((generated ?? []).map((g) => g.audiocard_lesson_id as number));
  const removedTitles = payload
    ? (lessons ?? [])
        .filter((l) => !generatedIds.has(l.id as number) && !payload.lessons.some((d) => d.id === l.id))
        .map((l) => l.title as string)
    : [];
  // A Flashcards deck (Etapa 4): the cards the draft removes go to the retirados deck at publication.
  const deckPage = isFlashcardDeck(page);
  let retiredCards = 0;
  if (deckPage && payload?.cards) {
    const { data: live } = await admin.from("flashcard_items").select("id").eq("page_id", pageId);
    const kept = new Set(payload.cards.map((c) => c.id).filter((id) => id != null));
    retiredCards = (live ?? []).filter((c) => !kept.has(c.id as number)).length;
  }
  const statusChange =
    payload && payload.page.status !== (page.status === "publish" ? "publish" : "draft") ? payload.page.status : null;

  return (
    <PreviewFrameClient
      pageId={pageId}
      title={payload?.page.title ?? (page.title as string)}
      revision={(draft?.revision as number | undefined) ?? null}
      statusChange={statusChange}
      removedTitles={removedTitles}
      questionPage={isQuestionPage(page)}
      deckPage={deckPage}
      retiredCards={retiredCards}
    />
  );
}
