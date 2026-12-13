import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { USE_MOCK_DATA } from "@/lib/mock-data";
import { revalidaUpHeadingToShow } from "@/lib/revalida-up-heading";
import { RevalidaUpSlides } from "./revalida-up-slides";
import type { PreviewContent } from "@/lib/content-drafts/preview-content";
import { overlayLessons, overlayPageTitle } from "@/lib/content-drafts/quick-edit";
import type { DraftPayload } from "@/lib/content-drafts/shared";
import { splitCaiuNaProva } from "@/lib/revalida-up-split";

export type { CaiuSlide } from "@/lib/revalida-up-split";

// Drop the redundant " Revalida UP" suffix for the "Próximo tema" label.
function cleanTitle(title: string): string {
  return title.replace(/\s*revalida\s*up\s*$/i, "").trim();
}

export async function RevalidaUpRenderer({
  pageId,
  specialtySlug,
  sessionReturn = null,
  planVisit = false,
  preview,
  draftView,
}: {
  pageId: number;
  specialtySlug: string;
  /** Edição rápida ON (administrator): the draft's text and title over the published ones; everything else as published. */
  draftView?: DraftPayload;
  /** Content preview (Karina 2026-12-10): the draft's text and title; nothing of the viewer is read or recorded. */
  preview?: PreviewContent;
  /**
   * `?revisao=sessao-…` — opened from "Revisar o tema no Revalida Up" in a Revisão question session (Karina
   * 2026-12-06, item 4): `href` is the session to go back to. Null = every other way in: the page is as before.
   */
  sessionReturn?: { href: string } | null;
  /** `?plano=` — opened from Meu Plano (Karina 2026-12-09): "Concluir e voltar ao Meu Plano" once concluded. */
  planVisit?: boolean;
}) {
  const supabase = createAdminClient();

  const { data: publishedLessons } = preview
    ? { data: preview.lessons.slice(0, 1) }
    : await supabase
        .from("lessons")
        .select("id, title, body_html")
        .eq("page_id", pageId)
        .order("position")
        .limit(1);
  const lessons = publishedLessons && draftView ? overlayLessons(publishedLessons, draftView) : publishedLessons;

  const lesson = lessons?.[0];
  const body = lesson?.body_html ?? "";
  if (!lesson || !body) {
    return <p className="text-muted-foreground text-sm">Conteúdo em preparação.</p>;
  }

  const { data: livePage } = await supabase
    .from("pages")
    .select("specialty_id, title")
    .eq("id", pageId)
    .single();
  const page = livePage && preview
    ? { ...livePage, title: preview.title }
    : livePage && draftView
      ? { ...livePage, title: overlayPageTitle(livePage.title as string, draftView) }
      : livePage;

  // "Voltar" → the Revalida Up topic list (keeps the student inside the section).
  const specialtyHref = `/app/revalida-up/${specialtySlug}`;
  let specialtyName = "";
  let nextHref: string | null = null;
  let nextTitle: string | null = null;

  if (page?.specialty_id) {
    const [{ data: spec }, { data: topics }] = await Promise.all([
      supabase.from("specialties").select("name").eq("id", page.specialty_id).maybeSingle(),
      supabase
        .from("pages")
        .select("id, slug, title")
        .eq("view", "revalida-up")
        .eq("status", "publish")
        .eq("specialty_id", page.specialty_id)
        .order("title"),
    ]);
    specialtyName = spec?.name ?? "";
    const list = topics ?? [];
    const i = list.findIndex((t) => t.id === pageId);
    const nxt = i >= 0 ? list[i + 1] : undefined;
    if (nxt) {
      nextHref = `/app/${specialtySlug}/${nxt.slug}`;
      nextTitle = cleanTitle(nxt.title);
    }
  }

  let done = false;
  if (!USE_MOCK_DATA && !preview) {
    try {
      const userClient = await createClient();
      const {
        data: { user },
      } = await userClient.auth.getUser();
      if (user) {
        const { data: completion } = await userClient
          .from("lesson_completions")
          .select("lesson_id")
          .eq("user_id", user.id)
          .eq("lesson_id", lesson.id)
          .maybeSingle();
        done = !!completion;
      }
    } catch {
      // Non-critical — completion stays false; the write still records on finish.
    }
  }

  return (
    <RevalidaUpSlides
      slides={splitCaiuNaProva(body)}
      internalHeading={revalidaUpHeadingToShow(body, (page?.title as string | null | undefined) ?? null)}
      fullHtml={body}
      lessonId={lesson.id}
      pageId={pageId}
      initialDone={done}
      nextHref={nextHref}
      nextTitle={nextTitle}
      specialtyHref={specialtyHref}
      specialtyName={specialtyName}
      returnToReview={sessionReturn}
      planVisit={planVisit}
    />
  );
}
