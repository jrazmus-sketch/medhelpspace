import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { createAdminClient } from "@/lib/supabase/admin";
import { getViewerRole } from "@/lib/viewer";
import { ContentPageView, type ContentPageSearch } from "@/components/content/content-page-view";
import { PreviewGuard } from "@/components/content/preview-guard";
import { PreviewModeProvider } from "@/providers/preview-mode-provider";
import { EditModeProvider } from "@/providers/edit-mode-provider";
import { isDraftEligible, normalizePayload, type DraftPayload } from "@/lib/content-drafts/shared";
import { previewContentFrom } from "@/lib/content-drafts/preview-content";
import { withSignedDraftAudio } from "@/lib/content-drafts/draft-audio-server";
import { withSignedDraftQuestionImages } from "@/lib/content-drafts/draft-question-images-server";
import { parseVersionParam } from "@/lib/content-drafts/versions";
import { loadVersionSnapshot } from "@/lib/content-drafts/versions-server";
import type { PageView } from "@/types/supabase";

export const dynamic = "force-dynamic";
// No title: a member who opens this address sees only the 404 page, with nothing naming the route.
export const metadata: Metadata = { robots: { index: false, follow: false } };

const CONTENT_ROLES = ["super_admin", "content_admin"];

/**
 * Content preview (Karina 2026-12-10, Etapas 1–2): the student page of one content page, built by the SAME view and
 * renderers as /app/[specialty]/[slug], fed by the Editor-completo draft (published rows where there is no draft).
 *  - Content administrators only: anyone else — a student with the direct link included — gets a 404. The draft is
 *    read with the service-role client only after that check.
 *  - Nothing is recorded: no visit tracking; every student-record Server Action refuses requests on this path (the
 *    proxy marks them, lib/content-drafts/preview-request.ts); the client components skip their writes
 *    (PreviewModeProvider) and PreviewGuard stops /api posts and links that leave the page.
 *  - Shown inside the admin frame (/admin/pages/[id]/previa), which carries the "Visível apenas ao administrador"
 *    banner, the device widths and the light / dark choice (?tema=claro|escuro, applied without saving it).
 *  - Etapa 6 (version history): ?versao=N renders the page as it was published by version N (0 = the original, before
 *    the first recorded publication) — read from content_versions, through this same view; it reads only, so the
 *    preview still records nothing, and the frame offers "Restaurar esta versão" / "Voltar".
 */
export default async function ConteudoPreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ pageId: string }>;
  searchParams: Promise<ContentPageSearch & { tema?: string; versao?: string }>;
}) {
  const role = await getViewerRole();
  if (!role || !CONTENT_ROLES.includes(role)) notFound();

  const { pageId: raw } = await params;
  const pageId = Number(raw);
  if (!Number.isInteger(pageId) || pageId <= 0) notFound();
  const search = await searchParams;

  const admin = createAdminClient();
  const { data: page } = await admin
    .from("pages")
    .select("id, title, type, slug, view, track_id, specialty_id, content_module_id, status, parent_id")
    .eq("id", pageId)
    .maybeSingle();
  if (!page || !isDraftEligible(page)) notFound();

  // A past version (?versao=N): the page as that publication published it, instead of the draft or the published rows.
  const versionNumber = parseVersionParam(search.versao);
  if (search.versao != null && versionNumber == null) notFound();
  const past = versionNumber != null ? await loadVersionSnapshot(admin, pageId, versionNumber) : null;
  if (versionNumber != null && !past) notFound();

  const { data: draft } = past
    ? { data: null }
    : await admin.from("content_drafts").select("payload").eq("page_id", pageId).maybeSingle();
  let payload: DraftPayload;
  if (past) {
    payload = past.payload;
  } else if (draft?.payload) {
    // A protected audio (Etapa 4) plays through a signed address valid for one hour; it is never made public here.
    payload = await withSignedDraftAudio(normalizePayload(draft.payload as DraftPayload));
    // The same for a question image not yet published (importação I1): a signed address, valid for one hour.
    payload = await withSignedDraftQuestionImages(payload);
  } else {
    const { data: live } = await admin.rpc("content_page_snapshot", { p_page_id: pageId });
    if (!live) notFound();
    payload = normalizePayload(live as DraftPayload);
  }

  // The draft's metadata (title, specialty, view…) as the page will be once published; type and hierarchy stay.
  const meta = payload.page;
  const { data: spec } = meta.specialty_id
    ? await admin.from("specialties").select("slug").eq("id", meta.specialty_id).maybeSingle()
    : { data: null };
  const row = {
    ...page,
    title: meta.title,
    slug: page.slug,
    view: meta.view as PageView | null,
    track_id: meta.track_id,
    specialty_id: meta.specialty_id,
    content_module_id: meta.content_module_id,
  };

  return (
    <PreviewModeProvider>
      <EditModeProvider initialEnabled={false}>
        <PreviewGuard />
        <ContentPageView
          page={row}
          specialty={(spec?.slug as string | undefined) ?? ""}
          // `grupo` opens one group of a Flashcards deck draft (Etapa 4) inside the preview.
          search={{ s: search.s, grupo: search.grupo }}
          only60d={false}
          preview={previewContentFrom(payload)}
        />
      </EditModeProvider>
    </PreviewModeProvider>
  );
}
