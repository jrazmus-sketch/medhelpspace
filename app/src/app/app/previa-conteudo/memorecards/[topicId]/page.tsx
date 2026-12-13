import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { createAdminClient } from "@/lib/supabase/admin";
import { getViewerRole } from "@/lib/viewer";
import { getSpecialtyMemorecards } from "@/lib/memorecards";
import { sortThemes, themeSlug, themeTitle, type MemorecardCard, type MemorecardTheme } from "@/lib/memorecards-shared";
import { loadDraft, loadPublishedCards, loadThemePage, signedDraftImageUrls } from "@/lib/memorecards-drafts-server";
import { draftPathsOf, isNewDraftCard } from "@/lib/memorecards-drafts-shared";
import { MemorecardsViewer } from "@/components/content/memorecards-viewer";
import { PreviewGuard } from "@/components/content/preview-guard";
import { SpecialtyIcon } from "@/components/content/specialty-icon";
import { PreviewModeProvider } from "@/providers/preview-mode-provider";

export const dynamic = "force-dynamic";
// No title: a member who opens this address sees only the 404 page, with nothing naming the route.
export const metadata: Metadata = { robots: { index: false, follow: false } };

const CONTENT_ROLES = ["super_admin", "content_admin"];

/**
 * MemoreCards preview (Karina 2026-12-12, Etapa 7): the student page of one specialty, built by the SAME viewer as
 * /app/memorecards/[specialty], with ONE theme's cards taken from its draft (signed addresses, valid for one hour —
 * an unpublished image is never public). The theme has no draft → its published cards.
 *  - Content administrators only: anyone else — a student with the direct link included — gets a 404.
 *  - Nothing is recorded: the address is under /app/previa-conteudo, so the proxy marks every request on it and the
 *    Server Actions refuse student records (enrolling the theme in Revisão, concluding a review); the viewer is never
 *    given a `review`, skips its re-read enrolment and its ?tema= address rewrite inside PreviewModeProvider, and
 *    PreviewGuard stops /api posts and links that leave the page.
 *  - Shown inside the admin frame (/admin/memorecards/[topicId]/previa): "Visível apenas ao administrador", the device
 *    widths and the light / dark choice (?tema=claro|escuro, applied without saving it).
 */
export default async function MemorecardsPreviewPage({ params }: { params: Promise<{ topicId: string }> }) {
  const role = await getViewerRole();
  if (!role || !CONTENT_ROLES.includes(role)) notFound();

  const { topicId: raw } = await params;
  const topicId = Number(raw);
  const admin = createAdminClient();
  const page = await loadThemePage(admin, topicId);
  if (!page || page.specialty_id == null) notFound();
  const { data: spec } = await admin.from("specialties").select("id, slug, name").eq("id", page.specialty_id).maybeSingle();
  if (!spec) notFound();

  const draft = await loadDraft(admin, topicId);
  let cards: MemorecardCard[];
  if (draft) {
    const urls = await signedDraftImageUrls(draftPathsOf(draft.cards));
    cards = draft.cards.flatMap((c): MemorecardCard[] => {
      if (!isNewDraftCard(c)) return [{ url: c.image_url, width: c.width, height: c.height }];
      return urls[c.path] ? [{ url: urls[c.path], width: c.width, height: c.height }] : [];
    });
  } else {
    cards = (await loadPublishedCards(admin, topicId)).map((c) => ({ url: c.image_url, width: c.width, height: c.height }));
  }

  const theme: MemorecardTheme = { pageId: topicId, slug: themeSlug(page.slug), title: themeTitle(page.title), cards };
  // The whole specialty, as a student sees it, with this theme's cards swapped for the draft's.
  const siblings = (await getSpecialtyMemorecards(spec.slug as string))?.themes ?? [];
  const themes = siblings.some((t) => t.pageId === topicId)
    ? siblings.map((t) => (t.pageId === topicId ? theme : t))
    : sortThemes([...siblings, theme]);
  const specialty = { id: spec.id as number, slug: spec.slug as string, name: spec.name as string };

  return (
    <PreviewModeProvider>
      <PreviewGuard />
      <div className="mx-auto max-w-6xl px-4 pt-6 pb-16 sm:px-6 md:pt-7">
        <header className="mb-5 md:mb-7">
          <div className="flex items-center gap-3">
            <SpecialtyIcon specialtySlug={specialty.slug} size={34} />
            <div className="min-w-0">
              <h1 className="break-words text-xl font-bold leading-tight md:text-3xl">{specialty.name} MemoreCards</h1>
              <p className="mt-1 hidden max-w-prose text-sm text-muted-foreground md:block">
                Revise os pontos-chave visualmente. Avance pelos cards no seu ritmo e continue pelos temas da especialidade em uma sequência contínua.
              </p>
            </div>
          </div>
        </header>

        {cards.length > 0 ? (
          <MemorecardsViewer specialty={specialty} themes={themes} initialSlug={theme.slug} />
        ) : (
          <div className="rounded-[var(--radius)] bg-surface-1 px-5 py-8 ring-1 ring-[var(--surface-2)] sm:px-8">
            <h2 className="text-lg font-semibold text-foreground">{theme.title}</h2>
            <p className="mt-1.5 max-w-prose text-sm text-muted-foreground">
              Este tema não tem cards no rascunho: os alunos o veem como “Em breve”.
            </p>
          </div>
        )}
      </div>
    </PreviewModeProvider>
  );
}
