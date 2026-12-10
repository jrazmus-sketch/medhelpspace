import { createAdminClient } from "@/lib/supabase/admin";
import { requirePageAccess, mayPreviewDrafts } from "@/lib/membership-gate";
import { getAccessScope } from "@/lib/access/viewer-access";
import { medhelp60Href } from "@/lib/access/content-scope";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { VoltarButton } from "@/components/layout/voltar-button";
import { PlainContentRenderer } from "@/components/content/plain-content-renderer";
import { RevalidaUpRenderer } from "@/components/content/revalida-up-renderer";
import { TextLessonRenderer } from "@/components/content/text-lesson-renderer";
import { QuizRenderer } from "@/components/content/quiz-renderer";
import { FlashcardRenderer } from "@/components/content/flashcard-renderer";
import { BlurbNavHubRenderer } from "@/components/content/blurb-nav-hub-renderer";
import { PageTracker } from "@/components/content/page-tracker";
import { Coachmark } from "@/components/onboarding/coachmark";
import { isSimulado100Page } from "@/lib/review/revisao-escolha";
import type { CoachKey } from "@/lib/onboarding/tips";
import { SpecialtyIcon } from "@/components/content/specialty-icon";
import { TypeChip } from "@/components/content/type-chip";
import { EditableText } from "@/components/admin/editable-text";
import { buildCrumbsForPage, findAreaHub, findSpecialtyHub, type Crumb } from "@/lib/breadcrumbs";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { legacyMemorecardsHref } from "@/lib/memorecards-shared";
import { isReviewParam } from "@/lib/review/review-mode";
import { sessionReturnTarget } from "@/lib/review/session-resume";
import { geralCollectionOf } from "@/lib/simulado-collections-server";
import { parsePlanParam } from "@/lib/study-plan/plan-context";

export default async function ContentPage({
  params,
  searchParams,
}: {
  params: Promise<{ specialty: string; slug: string }>;
  searchParams: Promise<{ s?: string; grupo?: string; tema?: string; estudo?: string; revisao?: string; plano?: string }>;
}) {
  const { slug, specialty } = await params;
  const { s, grupo, tema, estudo, revisao, plano } = await searchParams;
  const admin = createAdminClient();

  const { data: page } = await admin
    .from("pages")
    .select("id, title, type, slug, view, track_id, specialty_id, content_module_id, status, parent_id")
    .eq("slug", slug)
    .single();

  if (!page) notFound();

  // Drafts are admin-only. The query above uses the service-role client (RLS
  // bypassed), so members would otherwise see a draft via its direct URL even
  // though it never appears in any navigation. Treat it as not-found for them.
  if (page.status !== "publish" && !(await mayPreviewDrafts())) notFound();

  // The legacy MemoreCards pages (the hub + 18 per-specialty decks, H5P shells
  // and plain-content alike) were replaced by MemoreCards v2. Old links, bookmarks
  // and Revisão entries land on the new section, which does its own 60D check.
  const legacyMemorecards = legacyMemorecardsHref(page.slug, page.content_module_id);
  if (legacyMemorecards) redirect(legacyMemorecards);

  // Full viewers: requireActiveMembership(page.content_module_id), unchanged. A 60D-only student: only a page their
  // scope names (decided from the PAGE ROW, never from the URL's specialty/slug), and only once their MedHelp 60D is open.
  await requirePageAccess(page);
  const only60d = (await getAccessScope()) === "medhelp60";

  // Specialty lookup — use the URL slug (matches what the user is navigating).
  const { data: specRow } = await admin
    .from("specialties")
    .select("slug, name")
    .eq("slug", specialty)
    .maybeSingle();
  const specialtyForCrumbs = specRow ?? null;

  // Area level inside the specialty's hub (Resumos → Outros → Oftalmologia):
  // null for every other page, which keeps the usual two-level breadcrumb.
  // A Geral simulado's collection plays the same role (Simulados → Questões Pegada INEP).
  const [area, collection, nestedTrack] = await Promise.all([findAreaHub(page), geralCollectionOf(page), isNestedTrackPage(page)]);

  // The current page IS the per-specialty hub for its type when it's either a
  // blurb-nav-hub (with a view) or a track page (track_id set) under a specialty.
  // An area hub is not: it sits one level below that hub.
  const isSpecialtyTypeHub =
    page.specialty_id != null &&
    !(area && area.area == null) &&
    ((page.type === "blurb-nav-hub" && page.view != null) || (page.track_id != null && !nestedTrack));

  // Otherwise — for a leaf topic — look up the matching (specialty, type) hub
  // so the breadcrumb's specialty crumb deep-links into the right view.
  let specialtyHubSlug: string | null = null;
  if (!isSpecialtyTypeHub && page.specialty_id != null) {
    if (area) {
      specialtyHubSlug = area.topHubSlug;
    } else if (page.view != null) {
      const hub = await findSpecialtyHub({
        specialty_id: page.specialty_id,
        view: page.view,
      });
      specialtyHubSlug = hub?.slug ?? null;
    } else if (page.track_id != null) {
      const hub = await findSpecialtyHub({
        specialty_id: page.specialty_id,
        track_id: page.track_id,
      });
      specialtyHubSlug = hub?.slug ?? null;
    }
  }

  const builtCrumbs: Crumb[] = buildCrumbsForPage({
    page,
    specialty: specialtyForCrumbs,
    specialtyHubSlug: isSpecialtyTypeHub ? null : specialtyHubSlug,
    areaHub: area?.area ?? null,
    collection: collection ? { label: collection.title, href: collection.href } : null,
  });
  // A 60D-only student never gets a crumb that leads to a hub their scope refuses (e.g. a specialty's all-content hub).
  const crumbs: Crumb[] = only60d ? builtCrumbs.map((c) => ({ ...c, href: medhelp60Href(c.href) })) : builtCrumbs;

  // Fallback target for the "Voltar" button on cold loads — the IA parent.
  const voltarFallback = crumbs.length >= 2 ? crumbs[crumbs.length - 2].href ?? "/app" : "/app";

  const selectedLessonId = s ? parseInt(s, 10) : undefined;

  // On mobile, audio-lesson pages on MedVoice / Audiocards tracks render the
  // player as the entire page (no surrounding chrome). The player carries its
  // own back button + page identity.
  const isMobileFullScreenAudio = isAudioLessonPage(page);
  const chromeClass = isMobileFullScreenAudio ? "hidden md:block" : "";
  const outerPadClass = isMobileFullScreenAudio
    ? "pt-2 pb-2 md:py-8"
    : "py-8";

  return (
    <div className={`mx-auto max-w-4xl px-4 sm:px-6 ${outerPadClass}`}>
      <PageTracker pageId={page.id} />

      <div className={`mb-2 flex items-center justify-between gap-3 ${chromeClass}`}>
        <VoltarButton fallbackHref={voltarFallback} />
      </div>
      <div className={chromeClass}>
        <Breadcrumbs className="mb-6" crumbs={crumbs} />
      </div>

      <header className={`mb-8 ${chromeClass}`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <SpecialtyIcon specialtySlug={specialty} size={38} />
          <h1 className="text-3xl font-bold leading-tight">
            <EditableText
              variant="plain"
              table="pages"
              id={page.id}
              field="title"
              value={page.title}
            />
          </h1>
          <TypeChip page={page} />
        </div>
        {!only60d && specialtyForCrumbs && !isSpecialtyAllContentTarget(page, specialtyForCrumbs.slug) && (
          <div className="mt-3">
            <Link
              href={`/app/${specialtyForCrumbs.slug}`}
              className="text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              Ver toda {specialtyForCrumbs.name} →
            </Link>
          </div>
        )}
        {isSimulado(page) && (
          <p className="mt-4 text-sm italic text-muted-foreground">
            {/* Questões Pegada INEP come from other institutions' exams — never "inéditas". */}
            {collection?.tagline ?? "Questões inéditas no padrão da banca"}
          </p>
        )}
      </header>

      {(() => {
        const coachKey = coachmarkKeyForPage(page);
        return coachKey ? (
          <div className={chromeClass}>
            {/* A Simulado 100Q answer does not enter the Revisão by itself (Karina 2026-11-19): the simulados
                tip's "cada questão respondida entra na Revisão" line is left out there. */}
            <Coachmark coachKey={coachKey} hideReviewNote={isSimulado100Page(page)} />
          </div>
        ) : null;
      })()}

      <PageBody
        page={page as { id: number; title: string; type: string; view: string | null; track_id: number | null; content_module_id: number | null }}
        selectedLessonId={selectedLessonId}
        specialtySlug={specialty}
        pageSlug={slug}
        grupo={grupo}
        // `?tema=` pulls questions from ANY page of a Meu Plano topic, and `?estudo=` belongs to Meu Plano: both are
        // ignored for a 60D-only student, whose questions are the ones of the Simulado 100Q they opened.
        tema={only60d ? undefined : tema}
        estudo={only60d ? undefined : estudo}
        reviewMode={isReviewParam(revisao)}
        sessionReturn={sessionReturnTarget(revisao)}
        backHref={voltarFallback}
        planUnits={parsePlanParam(plano)}
      />
    </div>
  );
}

// A track page nested inside the same specialty's track page (MedVoice › Outros → Ortopedia, Karina 2026-12-09) is a
// leaf of that page, not the specialty's hub: its breadcrumb goes MedVoice › Outros › Ortopedia MedVoice.
async function isNestedTrackPage(page: { track_id: number | null; specialty_id: number | null; parent_id: number | null }) {
  if (page.track_id == null || page.specialty_id == null || page.parent_id == null) return false;
  const { data: parent } = await createAdminClient()
    .from("pages")
    .select("track_id, specialty_id")
    .eq("id", page.parent_id)
    .maybeSingle();
  return parent != null && parent.track_id === page.track_id && parent.specialty_id === page.specialty_id;
}

function isAudioLessonPage(page: { type: string; track_id: number | null }) {
  const isTextOrAudio = page.type === "text-lesson" || page.type === "audio-lesson";
  const isAudioTrack = page.track_id === MEDVOICE_TRACK_ID || page.track_id === AUDIOCARDS_TRACK_ID;
  return isTextOrAudio && isAudioTrack;
}

const FLASHCARDS_TRACK_ID = 3;
const MEDVOICE_TRACK_ID = 1;
const AUDIOCARDS_TRACK_ID = 2;

function isSimulado(page: { view: string | null; type: string }) {
  return page.type === "h5p-quiz" && page.view === "simulados";
}

// Suppress the "Ver toda X" link on the few pages where it would be redundant —
// in practice we'd hide it on the all-content specialty hub itself, but that
// page is served by [specialty]/page.tsx, not here. Kept for future-proofing.
function isSpecialtyAllContentTarget(page: { slug: string }, specialtySlug: string) {
  return page.slug === specialtySlug;
}

// Pick the onboarding tip for a content leaf, mirroring PageBody's renderer
// dispatch so the hint matches what's actually on screen. Returns null for hub
// pages (whose copy doesn't fit a single content modality).
function coachmarkKeyForPage(page: {
  type: string;
  view: string | null;
  track_id: number | null;
  content_module_id: number | null;
}): CoachKey | null {
  if (page.view === "revalida-up") return "revalida-up";
  switch (page.type) {
    case "text-lesson":
    case "audio-lesson":
      if (page.track_id === MEDVOICE_TRACK_ID) return "audio";
      if (page.track_id === AUDIOCARDS_TRACK_ID) return "audiocards";
      return "lesson";
    case "h5p-quiz":
      if (page.track_id === FLASHCARDS_TRACK_ID) return "flashcards";
      if (page.view === "simulados") return "simulados";
      return "quiz";
    case "plain-content":
      // A Fórmula MedHelp page has its own tip ("formula"), drawn by PlainContentRenderer because only it knows
      // whether the page is in review mode (no tip then). The Resumos tip says "Resumos não entram na Revisão" —
      // not true for a Fórmula page (Karina 2026-12-06).
      if (page.view === "formula") return null;
      return "lesson";
    default:
      return null;
  }
}

function PageBody({
  page,
  selectedLessonId,
  specialtySlug,
  pageSlug,
  grupo,
  tema,
  estudo,
  reviewMode,
  sessionReturn,
  backHref,
  planUnits,
}: {
  page: { id: number; title: string; type: string; view: string | null; track_id: number | null; content_module_id: number | null };
  selectedLessonId?: number;
  specialtySlug: string;
  pageSlug: string;
  grupo?: string;
  tema?: string;
  estudo?: string;
  /** Opened from the Revisão page (`?revisao=1`) — only the Fórmula MedHelp re-read uses it (review-mode.ts). */
  reviewMode: boolean;
  /** `?revisao=sessao-…` — a Resumo or a Revalida Up opened from a question in a Revisão session (session-resume.ts). */
  sessionReturn: { href: string } | null;
  backHref: string;
  /** `?plano=N` — opened from Meu Plano (Karina 2026-12-09); null = any other way in, page as before. */
  planUnits: number | null;
}) {
  switch (page.type) {
    case "plain-content":
      // Revalida UP / CaiuNaProva pages render as an active-recall slide deck
      // (one insight per slide, tap-to-reveal PADRÃO) with a "Ver tudo" fallback.
      if (page.view === "revalida-up")
        return (
          <RevalidaUpRenderer
            pageId={page.id}
            specialtySlug={specialtySlug}
            sessionReturn={sessionReturn}
            planVisit={planUnits != null && sessionReturn == null}
          />
        );
      return (
        <PlainContentRenderer
          pageId={page.id}
          view={page.view}
          reviewMode={reviewMode}
          sessionReturn={sessionReturn}
        />
      );
    case "text-lesson":
    case "audio-lesson": {
      const isTranscript =
        page.track_id === MEDVOICE_TRACK_ID || page.track_id === AUDIOCARDS_TRACK_ID;
      return (
        <TextLessonRenderer
          pageId={page.id}
          selectedLessonId={selectedLessonId}
          isTranscript={isTranscript}
          pageTitle={page.title}
          specialtySlug={specialtySlug}
          backHref={backHref}
          audioLabel={page.track_id === AUDIOCARDS_TRACK_ID ? "AudioCards · Áudio" : "MedVoice · Áudio"}
          planVisit={planUnits != null && page.track_id === MEDVOICE_TRACK_ID}
        />
      );
    }
    case "h5p-quiz":
      if (page.track_id === FLASHCARDS_TRACK_ID)
        return (
          <FlashcardRenderer
            pageId={page.id}
            specialtySlug={specialtySlug}
            pageSlug={pageSlug}
            grupo={grupo}
            planUnits={planUnits}
          />
        );
      return (
        <QuizRenderer
          pageId={page.id}
          tema={tema}
          estudo={estudo}
          sectionHref={`/app/${specialtySlug}/${pageSlug}`}
          planUnits={planUnits}
        />
      );
    case "blurb-nav-hub":
      return <BlurbNavHubRenderer pageId={page.id} />;
    default:
      return <p className="text-muted-foreground">Conteúdo em preparação.</p>;
  }
}
