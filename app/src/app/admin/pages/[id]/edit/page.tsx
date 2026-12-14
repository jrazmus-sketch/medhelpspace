import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { PageEditClient } from "./edit-client";
import {
  isDraftEligible,
  normalizePayload,
  type AudioHistoryEntry,
  type DraftPayload,
  type PendingAudio,
} from "@/lib/content-drafts/shared";
import { signedProtectedAudioUrl } from "@/lib/content-drafts/draft-audio-server";
import { withSignedDraftQuestionImages } from "@/lib/content-drafts/draft-question-images-server";
import { getViewerRole } from "@/lib/viewer";

export const metadata = { title: "Editar página" };

const FLASHCARDS_TRACK_ID = 3;

export default async function PageEditPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const pageId = Number(id);
  if (isNaN(pageId)) notFound();

  const admin = createAdminClient();

  const { data: page } = await admin
    .from("pages")
    .select("id, slug, title, type, status, view, specialty_id, track_id, content_module_id, notes")
    .eq("id", pageId)
    .single();
  if (!page) notFound();

  const isQuiz = page.type === "h5p-quiz" && page.track_id !== FLASHCARDS_TRACK_ID;
  const isFlashcards = page.type === "h5p-quiz" && page.track_id === FLASHCARDS_TRACK_ID;
  const isHub = page.type === "blurb-nav-hub";

  const [
    { data: specialties },
    { data: tracks },
    { data: modules },
    lessonsRes,
    questionsRes,
    cardsRes,
    navItemsRes,
  ] = await Promise.all([
    admin.from("specialties").select("id, name, slug").order("display_order"),
    admin.from("tracks").select("id, name").order("id"),
    admin.from("content_modules").select("id, name").order("id"),
    admin
      .from("lessons")
      .select("id, position, title, body_html, audio_url")
      .eq("page_id", pageId)
      .order("position"),
    isQuiz
      ? admin
          .from("quiz_questions")
          .select("id, position, question, answers, media_url, explanation_html, exam_question_id, exam:exam_questions(annulled)")
          .eq("page_id", pageId)
          .order("position")
      : Promise.resolve({ data: [] }),
    isFlashcards
      ? admin
          .from("flashcard_items")
          .select("id, group_id, group_position, group_label, position, text, answer, image_url, tip")
          .eq("page_id", pageId)
          .order("group_position")
          .order("position")
      : Promise.resolve({ data: [] }),
    isHub
      ? admin
          .from("nav_items")
          .select(
            "id, position, label, target_page_id, group_label, icon, layout, target_page:pages!target_page_id(title, slug, type)",
          )
          .eq("source_page_id", pageId)
          .order("position")
      : Promise.resolve({ data: [] }),
  ]);

  // Flatten the target_page join so the client receives a plain shape.
  const navItems: NavItemRow[] = ((navItemsRes.data ?? []) as unknown as Array<{
    id: number;
    position: number;
    label: string | null;
    target_page_id: number | null;
    group_label: string | null;
    icon: string | null;
    layout: string | null;
    target_page: { title: string; slug: string; type: string } | null;
  }>).map((r) => ({
    id: r.id,
    position: r.position,
    label: r.label,
    target_page_id: r.target_page_id,
    group_label: r.group_label,
    icon: r.icon,
    layout: r.layout,
    target_title: r.target_page?.title ?? null,
    target_slug: r.target_page?.slug ?? null,
    target_type: r.target_page?.type ?? null,
  }));

  // AudioCards generated from a Flashcards group (single source): read-only here, edited in the deck.
  const lessonIds = ((lessonsRes.data ?? []) as LessonRow[]).map((l) => l.id);
  const { data: generatedRows } = lessonIds.length
    ? await admin.from("flashcard_groups").select("audiocard_lesson_id, label, page_id").in("audiocard_lesson_id", lessonIds)
    : { data: [] };
  const generatedLessons: Record<number, GeneratedLesson> = {};
  for (const g of (generatedRows ?? []) as { audiocard_lesson_id: number; label: string; page_id: number }[]) {
    generatedLessons[g.audiocard_lesson_id] = { label: g.label, deckPageId: g.page_id };
  }

  // A Flashcards deck (Etapa 4): its groups (ids address them in the draft) and which of its cards are in the free
  // deck (free_flashcard_deck keeps their ids — they cannot be removed, the editor says so before publishing).
  let deckGroups: DeckGroupRow[] = [];
  let freeCardIds: number[] = [];
  if (isFlashcards) {
    const cardIds = ((cardsRes.data ?? []) as FlashcardRow[]).map((c) => c.id);
    const [{ data: groupRows }, { data: freeRows }] = await Promise.all([
      admin.from("flashcard_groups").select("id, label, position").eq("page_id", pageId).order("position"),
      cardIds.length
        ? admin.from("free_flashcard_deck").select("flashcard_item_id").in("flashcard_item_id", cardIds)
        : Promise.resolve({ data: [] as { flashcard_item_id: number }[] }),
    ]);
    deckGroups = (groupRows ?? []) as DeckGroupRow[];
    freeCardIds = ((freeRows ?? []) as { flashcard_item_id: number }[]).map((r) => r.flashcard_item_id);
  }

  // Draft + preview (Karina 2026-12-10, Etapa 2; questions in Etapa 3): the editor of a lesson or question page opens
  // on its draft when there is one — it survives closing the browser, logging out, or coming back the next day.
  const draftEligible = isDraftEligible(page as { type: string; track_id: number | null; slug: string });
  let draft: EditorDraft | null = null;
  if (draftEligible) {
    const { data: d, error: draftErr } = await admin
      .from("content_drafts")
      .select("payload, revision, updated_at")
      .eq("page_id", pageId)
      .maybeSingle();
    if (!draftErr && d) {
      const clean = normalizePayload(d.payload as DraftPayload);
      // A question image not yet published (importação I1) is shown through a signed address (one hour) to content
      // administrators only, like a protected audio; the draft's write functions turn it back into its reference, so an
      // autosave never stores an address that expires. Any other administrator gets the references, which open nothing.
      const viewerRole = await getViewerRole();
      const mayOpenDraftImages = viewerRole === "super_admin" || viewerRole === "content_admin";
      draft = {
        payload: mayOpenDraftImages ? await withSignedDraftQuestionImages(clean) : clean,
        revision: d.revision as number,
        updatedAt: d.updated_at as string,
      };
    }
  }

  // Lessons of a page without a draft (AudioCards, Etapa 4): a new audio waits, protected, until "Publicar áudio";
  // earlier recordings can be restored (lesson_audio_history).
  const lessonAudio: Record<number, { pending: PendingAudio | null; history: AudioHistoryEntry[] }> = {};
  const isLessonPage = page.type === "text-lesson" || page.type === "audio-lesson";
  if (!draftEligible && isLessonPage && lessonIds.length) {
    const [{ data: pend }, { data: hist }] = await Promise.all([
      admin.from("lesson_audio_pending").select("lesson_id, storage_path, filename, uploaded_at").in("lesson_id", lessonIds),
      admin
        .from("lesson_audio_history")
        .select("id, lesson_id, previous_url, new_url, source, changed_at")
        .in("lesson_id", lessonIds)
        .order("changed_at", { ascending: false }),
    ]);
    for (const id of lessonIds) lessonAudio[id] = { pending: null, history: [] };
    for (const p of (pend ?? []) as { lesson_id: number; storage_path: string; filename: string; uploaded_at: string }[]) {
      lessonAudio[p.lesson_id].pending = { filename: p.filename, uploadedAt: p.uploaded_at, url: await signedProtectedAudioUrl(p.storage_path) };
    }
    for (const h of (hist ?? []) as { id: number; lesson_id: number; previous_url: string | null; new_url: string | null; source: AudioHistoryEntry["source"]; changed_at: string }[]) {
      lessonAudio[h.lesson_id].history.push({ id: h.id, previousUrl: h.previous_url, newUrl: h.new_url, source: h.source, changedAt: h.changed_at });
    }
  }

  return (
    <PageEditClient
      lessonAudio={lessonAudio}
      draftEligible={draftEligible}
      draft={draft}
      generatedLessons={generatedLessons}
      page={page as PageRow}
      specialties={(specialties ?? []) as SpecialtyOption[]}
      tracks={(tracks ?? []) as TrackOption[]}
      modules={(modules ?? []) as ModuleOption[]}
      lessons={(lessonsRes.data ?? []) as LessonRow[]}
      quizQuestions={((questionsRes.data ?? []) as unknown as (Omit<QuizQuestionRow, "exam"> & {
        exam?: { annulled: boolean } | { annulled: boolean }[] | null;
      })[]).map((q) => ({ ...q, exam: Array.isArray(q.exam) ? (q.exam[0] ?? null) : (q.exam ?? null) }))}
      flashcards={(cardsRes.data ?? []) as FlashcardRow[]}
      deckGroups={deckGroups}
      freeCardIds={freeCardIds}
      navItems={navItems}
      isQuiz={isQuiz}
      isFlashcards={isFlashcards}
      isHub={isHub}
    />
  );
}

// ── Local types (server → client) ─────────────────────────────────────────────

export type EditorDraft = { payload: DraftPayload; revision: number; updatedAt: string };

export type PageRow = {
  id: number;
  slug: string;
  title: string;
  type: string;
  status: string;
  view: string | null;
  specialty_id: number | null;
  track_id: number | null;
  content_module_id: number | null;
  notes: string | null;
};

export type SpecialtyOption = { id: number; name: string; slug: string };
export type TrackOption = { id: number; name: string };
export type ModuleOption = { id: number; name: string };

export type GeneratedLesson = { label: string; deckPageId: number };

export type LessonRow = {
  id: number;
  position: number;
  title: string;
  body_html: string | null;
  audio_url: string | null;
};

export type QuizAnswerRow = { text: string; correct: boolean; feedback: string };

export type QuizQuestionRow = {
  id: number;
  position: number;
  question: string;
  answers: QuizAnswerRow[];
  media_url: string | null;
  explanation_html: string | null;
  /** Official Revalida questions (Etapa 3, Karina 2026-12-11): the Inep registration and its "Anulada" mark. */
  exam_question_id?: number | null;
  exam?: { annulled: boolean } | null;
};

export type DeckGroupRow = { id: number; label: string; position: number };

export type FlashcardRow = {
  id: number;
  group_id: number | null;
  group_position: number;
  group_label: string | null;
  position: number;
  text: string;
  answer: string;
  image_url: string | null;
  tip: string | null;
};

export type NavItemRow = {
  id: number;
  position: number;
  label: string | null;
  target_page_id: number | null;
  group_label: string | null;
  icon: string | null;
  layout: string | null;
  // Joined preview fields from pages table (null when target_page_id is null)
  target_title: string | null;
  target_slug: string | null;
  target_type: string | null;
};
