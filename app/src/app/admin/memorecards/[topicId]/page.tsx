import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { getViewerRole } from "@/lib/viewer";
import { themeTitle } from "@/lib/memorecards-shared";
import {
  loadDraft,
  loadPublishedCards,
  loadThemePage,
  loadVersionRows,
  signedDraftImageUrls,
} from "@/lib/memorecards-drafts-server";
import { buildHistory, draftPathsOf, emptyRestoreAllowed, isNewDraftCard } from "@/lib/memorecards-drafts-shared";
import { MemorecardsEditorClient, type EditorDraftCard, type EditorNotice } from "./editor-client";

export const metadata = { title: "MemoreCards" };
export const dynamic = "force-dynamic";

const CONTENT_ROLES = ["super_admin", "content_admin"];
const NOTICES: Record<string, EditorNotice> = { publicado: "publicado", descartado: "descartado", restaurado: "restaurado" };

/**
 * One theme's MemoreCards (Karina 2026-12-12, preview Etapa 7): the cards published now, the draft (new images wait in
 * the private bucket and are shown through signed addresses), and the version history. Content administrators only.
 */
export default async function MemorecardsThemePage({
  params,
  searchParams,
}: {
  params: Promise<{ topicId: string }>;
  searchParams: Promise<{ ok?: string }>;
}) {
  const role = await getViewerRole();
  if (!role || !CONTENT_ROLES.includes(role)) notFound();
  const [{ topicId: raw }, { ok }] = await Promise.all([params, searchParams]);
  const topicId = Number(raw);

  const admin = createAdminClient();
  const page = await loadThemePage(admin, topicId);
  if (!page) notFound();

  const [published, draft, versions, spec] = await Promise.all([
    loadPublishedCards(admin, topicId),
    loadDraft(admin, topicId),
    loadVersionRows(admin, topicId),
    page.specialty_id
      ? admin.from("specialties").select("name").eq("id", page.specialty_id).maybeSingle().then((r) => (r.data?.name as string | undefined) ?? null)
      : Promise.resolve(null),
  ]);

  let draftProp: { revision: number; restoredFrom: number | null; cards: EditorDraftCard[] } | null = null;
  if (draft) {
    const urls = await signedDraftImageUrls(draftPathsOf(draft.cards));
    draftProp = {
      revision: draft.revision,
      restoredFrom: draft.restoredFrom,
      cards: draft.cards.map((card) => ({ card, src: isNewDraftCard(card) ? (urls[card.path] ?? "") : card.image_url })),
    };
  }

  return (
    <MemorecardsEditorClient
      topicId={topicId}
      title={themeTitle(page.title)}
      specialtyName={spec}
      themeStatus={page.status}
      published={published}
      draft={draftProp}
      emptyPublishOk={emptyRestoreAllowed(draft?.restoredFrom ?? null, versions.rows)}
      history={buildHistory(versions.rows, published)}
      authors={versions.authors}
      notice={(ok && NOTICES[ok]) || null}
    />
  );
}
