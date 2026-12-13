"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { updatePageMetadata, updateLessons, savePageBody } from "@/actions/admin";
import { saveContentDraft, discardContentDraft } from "@/actions/content-drafts";
import { PublishDialog, type PublishOutcome } from "@/components/admin/content-draft/publish-dialog";
import { EditorTabs } from "@/components/admin/content-draft/editor-tabs";
import { ORIGINAL_VERSION } from "@/lib/content-drafts/versions";
import { normalizePayload, samePayload, type DraftPayload, type DraftQuestion } from "@/lib/content-drafts/shared";
import type { PageRow, SpecialtyOption, TrackOption, ModuleOption, LessonRow, QuizQuestionRow, FlashcardRow, DeckGroupRow, EditorDraft } from "./page";
import type { SectionEditorHandle } from "./section-editor-handle";
import { RichTextEditor } from "@/components/admin/rich-text-editor";
import { headingLevelChanges, type HeadingLevelChange } from "@/lib/heading-level-changes";
import { AudioUploader } from "@/components/admin/audio-uploader";
import { LessonAudioPreview, PendingAudioPanel } from "@/components/admin/content-draft/protected-audio";
import type { AudioHistoryEntry, PendingAudio } from "@/lib/content-drafts/shared";
import { QuizEditor, toDraftQuestions } from "./quiz-editor";
import { FlashcardEditor, toDraftDeck, type DeckDraft } from "./flashcard-editor";
import { NavItemsEditor } from "./nav-items-editor";
import Link from "next/link";
import { Check, AlertCircle, ChevronDown, ChevronUp, ChevronRight, ArrowUp, ArrowDown, Trash2, Plus, ExternalLink, Eye } from "lucide-react";
import { cn } from "@/lib/utils";

// Must mirror the `page_view` Postgres enum exactly (schema.sql +
// schema-patch-revalida-up-view.sql). Offering a value the enum doesn't have
// (previously flashcards/audiocards/memorecards) makes the save throw an
// "invalid input value for enum" DB error; omitting real values (quiz,
// revalida-up) makes those pages' dropdown fall back to "— sem visualização".
const PAGE_VIEWS = [
  "hub", "quiz", "formula", "resumos", "simulados", "revalida-up",
] as const;

const TYPE_COLORS: Record<string, string> = {
  "plain-content":   "bg-sky-500/15 text-sky-700 dark:text-sky-400",
  "text-lesson":     "bg-violet-500/15 text-violet-700 dark:text-violet-400",
  "h5p-quiz":        "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  "blurb-nav-hub":   "bg-teal-500/15 text-teal-700 dark:text-teal-400",
  "audio-lesson":    "bg-pink-500/15 text-pink-700 dark:text-pink-400",
  default:           "bg-surface-2 text-muted-foreground",
};

const TYPE_LABELS: Record<string, string> = {
  "h5p-quiz": "quiz",
};

// Specialty-less pages that are reachable only through a dedicated static route
// under /app (not the [specialty] dynamic route). Keep in sync with the routes
// in src/app/app/.
const STATIC_ROUTE_SLUGS = new Set(["estudo-por-questoes", "medhelp-60d", "revalida-up"]);

// Resolves the page's real member-site URL, mirroring the routing in
// app/[specialty]/[slug] (any page WITH a specialty) and app/[specialty] (a
// specialty-less page only renders at /app/{slug} when it's a top-level hub —
// track, view, or blurb-nav-hub). Legacy specialty-less leaf pages have no
// public URL, so the editor disables the "Ver no site" link instead of pointing
// it at a guaranteed 404.
function memberUrlForPage(
  page: { slug: string; type: string; view: string | null; track_id: number | null },
  specialtySlug: string | null,
): string | null {
  if (specialtySlug) return `/app/${specialtySlug}/${page.slug}`;
  if (page.track_id != null || page.view != null || page.type === "blurb-nav-hub") {
    return `/app/${page.slug}`;
  }
  if (STATIC_ROUTE_SLUGS.has(page.slug)) return `/app/${page.slug}`;
  return null;
}

function slugify(text: string) {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

type LessonDraft = {
  id: number | null;
  title: string;
  body_html: string;
  audio_url: string;
  position: number;
  open: boolean;
};

type Props = {
  page: PageRow;
  specialties: SpecialtyOption[];
  tracks: TrackOption[];
  modules: ModuleOption[];
  lessons: LessonRow[];
  quizQuestions: QuizQuestionRow[];
  flashcards: FlashcardRow[];
  /** A Flashcards deck (Etapa 4): its groups and the ids of its cards that are in the free deck. */
  deckGroups?: DeckGroupRow[];
  freeCardIds?: number[];
  /** Lessons of a page without a draft (AudioCards, Etapa 4): the pending protected audio and the audio history. */
  lessonAudio?: Record<number, { pending: PendingAudio | null; history: AudioHistoryEntry[] }>;
  generatedLessons?: Record<number, import("./page").GeneratedLesson>;
  navItems: import("./page").NavItemRow[];
  isQuiz: boolean;
  isFlashcards: boolean;
  isHub: boolean;
  /** Resumos, Fórmula, Revalida Up, MedVoice and other lesson pages: draft + preview (Karina 2026-12-10, Etapa 2). */
  draftEligible?: boolean;
  /** The page's saved draft, when there is one: the editor opens on it. */
  draft?: EditorDraft | null;
};

type SaveState = "idle" | "saving" | "saved" | "error" | "conflict";

export function PageEditClient({ page, specialties, tracks, modules, lessons, quizQuestions, flashcards, navItems, isQuiz, isFlashcards, isHub, generatedLessons = {}, draftEligible = false, draft = null, deckGroups = [], freeCardIds = [], lessonAudio = {} }: Props) {
  const { t } = useTranslation();
  const router = useRouter();
  // The draft's state, when the page has one; otherwise the published values below.
  const init = draftEligible ? draft?.payload ?? null : null;

  const [title, setTitle] = useState(init?.page.title ?? page.title);
  // The slug is seeded from the stored value and stays stable across saves.
  // Editing an existing page must NOT silently rewrite its slug just because the
  // title no longer re-slugifies to the same value — many pages carry a
  // disambiguated slug (e.g. "…-revalida-up") that slugify(title) would drop,
  // which either collides with another page (save fails) or breaks the page's
  // public URL. Retitling no longer touches the slug; the "auto-generate"
  // affordance next to the field opts in when the admin actually wants it.
  const [slug, setSlug] = useState(init?.page.slug ?? page.slug);
  const suggestedSlug = slugify(title);
  const originalStatus: "publish" | "draft" = page.status === "publish" ? "publish" : "draft";
  const [status, setStatus] = useState<"publish" | "draft">(init?.page.status ?? originalStatus);
  const [specialtyId, setSpecialtyId] = useState<number | "">(init ? init.page.specialty_id ?? "" : page.specialty_id ?? "");
  const [trackId, setTrackId] = useState<number | "">(init ? init.page.track_id ?? "" : page.track_id ?? "");
  const [view, setView] = useState<string>(init ? init.page.view ?? "" : page.view ?? "");
  const [moduleId, setModuleId] = useState<number | "">(init ? init.page.content_module_id ?? "" : page.content_module_id ?? "");
  const [notes, setNotes] = useState(init ? init.page.notes ?? "" : page.notes ?? "");
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Headings whose level changed in this edit (see lib/heading-level-changes.ts) — confirmed before saving.
  const [headingChanges, setHeadingChanges] = useState<HeadingLevelChange[] | null>(null);

  // The active content section (quiz / flashcards / nav items) registers an
  // imperative save() here so the single page-level Save commits it alongside
  // the metadata and lessons — one button instead of one per section.
  const contentRef = useRef<SectionEditorHandle>(null);

  const [lessonDrafts, setLessonDrafts] = useState<LessonDraft[]>(() =>
    init && (page.type === "text-lesson" || page.type === "audio-lesson")
      ? init.lessons.map((l, i) => ({
          id: l.id,
          title: l.title,
          body_html: l.body_html,
          audio_url: l.audio_url ?? "",
          position: i + 1,
          open: false,
        }))
      : lessons.map((l) => ({
          id: l.id,
          title: l.title,
          body_html: l.body_html ?? "",
          audio_url: l.audio_url ?? "",
          position: l.position,
          open: false,
        }))
  );

  // Plain-content pages have one body, stored in the page's first lessons row
  // (what PlainContentRenderer reads). We edit it through a single rich-text
  // field rather than the multi-section lesson UI.
  const [bodyHtml, setBodyHtml] = useState<string>(
    init && page.type === "plain-content" ? init.lessons[0]?.body_html ?? "" : lessons[0]?.body_html ?? "",
  );

  // Questões / Simulados pages with a draft (Karina 2026-12-10, Etapa 3): the questions are part of the draft.
  const questionDraft = isQuiz && draftEligible;
  const publishedQuestions = useMemo<DraftQuestion[]>(
    () =>
      toDraftQuestions(
        quizQuestions.map((q) => ({
          id: q.id,
          question: q.question,
          answers: q.answers ?? [],
          media_url: q.media_url ?? "",
          explanation_html: q.explanation_html ?? "",
          annulled: q.exam_question_id != null ? !!q.exam?.annulled : null,
        })),
      ),
    [quizQuestions],
  );
  const [questionState, setQuestionState] = useState<DraftQuestion[]>(() => init?.questions ?? publishedQuestions);

  // Flashcards decks with a draft (Karina 2026-12-12, Etapa 4): the groups and cards are part of the draft.
  const deckDraft = isFlashcards && draftEligible;
  const publishedDeck = useMemo<DeckDraft>(() => toDraftDeck(flashcards, deckGroups), [flashcards, deckGroups]);
  const [deckState, setDeckState] = useState<DeckDraft>(() =>
    init?.cards && init.groups ? { groups: init.groups, cards: init.cards } : publishedDeck,
  );

  // Saves everything on the page in one shot: metadata, then lessons (if this
  // is a lesson page), then the active content section. Stops at the first
  // failure so the error points at the right place.
  async function handleSaveAll() {
    setError(null);
    setSaved(false);
    setSaving(true);
    try {
      // 1) Page metadata. updatePageMetadata returns { ok: false, error } for the
      // expected "slug taken" case (a thrown message would be redacted in prod);
      // genuine failures still throw and land in the generic catch below.
      try {
        const res = await updatePageMetadata(page.id, {
          title,
          slug,
          status,
          specialty_id: specialtyId === "" ? null : Number(specialtyId),
          track_id: trackId === "" ? null : Number(trackId),
          view: view === "" ? null : view,
          content_module_id: moduleId === "" ? null : Number(moduleId),
          notes: notes || null,
        });
        if (res && !res.ok) {
          setError(res.error === "SLUG_TAKEN" ? t("pageEdit.slugTaken") : t("errors.generic"));
          return;
        }
      } catch {
        setError(t("errors.generic"));
        return;
      }

      // 2) Lessons (text-lesson / audio-lesson pages)
      if (showLessons) {
        try {
          await updateLessons(
            page.id,
            lessonDrafts.map((l, i) => ({
              id: l.id,
              title: l.title,
              body_html: l.body_html,
              audio_url: l.audio_url || null,
              position: i + 1,
            })),
          );
        } catch (err: unknown) {
          setError(err instanceof Error ? err.message : t("errors.generic"));
          return;
        }
      }

      // 2b) Plain-content body (single lessons row, mirrors the public renderer)
      if (showBody) {
        try {
          await savePageBody(page.id, bodyHtml, title.trim() || page.title);
        } catch (err: unknown) {
          setError(err instanceof Error ? err.message : t("errors.generic"));
          return;
        }
      }

      // 3) Active content section (quiz / flashcards / nav items). It surfaces
      // its own inline error next to the offending row on failure.
      if (contentRef.current) {
        const ok = await contentRef.current.save();
        if (!ok) {
          setError(t("pageEdit.sectionSaveError"));
          return;
        }
      }

      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } finally {
      setSaving(false);
    }
  }

  // A status change (publish ↔ draft) flips member visibility, so confirm it
  // before saving. Any other edit saves straight away.
  // A heading command run while the cursor still sits at the start of the text silently
  // changes the FIRST heading's level (Karina 2026-11-13: five saves turned it into an H4).
  function pendingHeadingChanges(): HeadingLevelChange[] {
    const changes: HeadingLevelChange[] = [];
    if (showBody) changes.push(...headingLevelChanges(lessons[0]?.body_html ?? "", bodyHtml));
    if (showLessons) {
      for (const d of lessonDrafts) {
        const original = lessons.find((l) => l.id === d.id);
        if (original) changes.push(...headingLevelChanges(original.body_html ?? "", d.body_html));
      }
    }
    return changes;
  }

  function handleSaveClick() {
    const changes = pendingHeadingChanges();
    if (changes.length > 0) {
      setHeadingChanges(changes);
      return;
    }
    continueAfterHeadingCheck();
  }

  function continueAfterHeadingCheck() {
    setHeadingChanges(null);
    // Draft pages: the publication dialog also states a status change (the existing publish / unpublish control).
    if (draftEligible) {
      void startPublish();
      return;
    }
    if (status !== originalStatus) {
      setConfirmOpen(true);
      return;
    }
    handleSaveAll();
  }

  function confirmAndSave() {
    setConfirmOpen(false);
    handleSaveAll();
  }

  function addLesson() {
    const maxPos = lessonDrafts.reduce((m, l) => Math.max(m, l.position), 0);
    setLessonDrafts((prev) => [
      ...prev,
      { id: null, title: "", body_html: "", audio_url: "", position: maxPos + 1, open: true },
    ]);
  }

  function removeLesson(idx: number) {
    setLessonDrafts((prev) => prev.filter((_, i) => i !== idx));
  }

  function moveLesson(idx: number, dir: "up" | "down") {
    setLessonDrafts((prev) => {
      const next = [...prev];
      const swap = dir === "up" ? idx - 1 : idx + 1;
      if (swap < 0 || swap >= next.length) return prev;
      [next[idx], next[swap]] = [next[swap], next[idx]];
      return next.map((l, i) => ({ ...l, position: i + 1 }));
    });
  }

  function patchLesson(idx: number, patch: Partial<LessonDraft>) {
    setLessonDrafts((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  }

  const showLessons = page.type === "text-lesson" || page.type === "audio-lesson";
  const showBody = page.type === "plain-content";

  // ── Draft + autosave (Karina 2026-12-10, Etapa 2) ──────────────────────────────────────────────────────────
  // Lesson pages never write the published rows while editing: every change is autosaved to the page's draft
  // (content_drafts). "Salvar e publicar" publishes it in one transaction; "Cancelar alterações" discards it.
  const editorPayload = useCallback(
    (): DraftPayload =>
      normalizePayload({
        page: {
          title,
          slug,
          status,
          specialty_id: specialtyId === "" ? null : Number(specialtyId),
          track_id: trackId === "" ? null : Number(trackId),
          view: view === "" ? null : view,
          content_module_id: moduleId === "" ? null : Number(moduleId),
          notes: notes.trim() ? notes : null,
        },
        lessons: showBody
          ? [
              // The single body lives in the first lessons row (savePageBody's rule: its title follows the page's).
              {
                id: lessons[0]?.id ?? null,
                title: title.trim() || page.title,
                body_html: bodyHtml,
                audio_url: lessons[0]?.audio_url ?? null,
              },
              ...lessons.slice(1).map((l) => ({ id: l.id, title: l.title, body_html: l.body_html ?? "", audio_url: l.audio_url })),
            ]
          : lessonDrafts.map((l) => ({ id: l.id, title: l.title, body_html: l.body_html, audio_url: l.audio_url || null })),
        ...(questionDraft ? { questions: questionState } : {}),
        ...(deckDraft ? { groups: deckState.groups, cards: deckState.cards } : {}),
      }),
    [title, slug, status, specialtyId, trackId, view, moduleId, notes, showBody, lessons, page.title, bodyHtml, lessonDrafts, questionDraft, questionState, deckDraft, deckState],
  );
  const currentPayload = useMemo(() => editorPayload(), [editorPayload]);
  // The published page in the same shape: a draft starts only when something differs from it.
  const publishedPayload = useMemo(
    () =>
      normalizePayload({
        page: {
          title: page.title,
          slug: page.slug,
          status: originalStatus,
          specialty_id: page.specialty_id,
          track_id: page.track_id,
          view: page.view,
          content_module_id: page.content_module_id,
          notes: page.notes,
        },
        // Same rule as the editor's payload: on a single-body page the body's title follows the page's. Comparing
        // with the stored lesson title instead made a draft appear just by opening a page whose two titles differ
        // (e.g. "Bradiarritmias Formula" / "Bradiarritmias Fórmula"), and come back after "Cancelar alterações".
        lessons:
          showBody && lessons.length === 0
            ? [{ id: null, title: page.title.trim() || page.title, body_html: "", audio_url: null }]
            : lessons.map((l, i) => ({
                id: l.id,
                title: showBody && i === 0 ? page.title.trim() || page.title : l.title,
                body_html: l.body_html ?? "",
                audio_url: l.audio_url,
              })),
        ...(questionDraft ? { questions: publishedQuestions } : {}),
        ...(deckDraft ? { groups: publishedDeck.groups, cards: publishedDeck.cards } : {}),
      }),
    [page, originalStatus, lessons, showBody, questionDraft, publishedQuestions, deckDraft, publishedDeck],
  );

  const [hasDraft, setHasDraft] = useState(draftEligible && draft != null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [discardOpen, setDiscardOpen] = useState(false);
  // The draft revision being published (null = dialog closed).
  const [publishRevision, setPublishRevision] = useState<number | null>(null);
  const [publishedBanner, setPublishedBanner] = useState(false);
  const [noDraftNote, setNoDraftNote] = useState(false);
  const revisionRef = useRef(draft?.revision ?? 0);
  // A restored draft carries "restored_from" (kept by the server); the editor compares content only.
  const initialSaved = useMemo<DraftPayload>(() => {
    if (!draft) return publishedPayload;
    const { restored_from: _mark, ...content } = draft.payload;
    return content;
  }, [draft, publishedPayload]);
  const lastSavedRef = useRef<DraftPayload>(initialSaved);
  const [lastSaved, setLastSaved] = useState<DraftPayload>(initialSaved);
  const latestRef = useRef<DraftPayload>(currentPayload);
  const inFlightRef = useRef<Promise<boolean> | null>(null);
  const leavingRef = useRef(false);
  // The pending autosave timer, and the switch "Cancelar alterações" turns on: once the editor is discarding, no
  // save may start, so a discarded draft is never written back (Karina 2026-12-10, final checks item 3).
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const discardingRef = useRef(false);
  useEffect(() => {
    latestRef.current = currentPayload;
  }, [currentPayload]);
  const dirty = draftEligible && !samePayload(currentPayload, lastSaved);

  // One save at a time; always the latest state. Returns whether the draft now holds what is on screen.
  const runSave = useCallback(async (): Promise<boolean> => {
    while (inFlightRef.current) await inFlightRef.current;
    if (discardingRef.current) return false;
    const payload = latestRef.current;
    if (samePayload(payload, lastSavedRef.current)) return true;
    setSaveState("saving");
    const job = (async () => {
      try {
        const r = await saveContentDraft(page.id, payload, revisionRef.current);
        if (r.ok) {
          revisionRef.current = r.revision;
          lastSavedRef.current = payload;
          setLastSaved(payload);
          setHasDraft(true);
          setSaveState("saved");
          return true;
        }
        // Another tab or person saved, published or discarded this draft: stop, never overwrite.
        setSaveState(r.error === "DRAFT_CHANGED" || r.error === "NOT_FOUND" ? "conflict" : "error");
        return false;
      } catch {
        setSaveState("error");
        return false;
      }
    })();
    inFlightRef.current = job;
    try {
      return await job;
    } finally {
      inFlightRef.current = null;
    }
  }, [page.id, setSaveState]);

  // Autosave ~1 s after the last change. Paused after an error (the retry button resumes) and after a conflict.
  useEffect(() => {
    if (!draftEligible || saveState === "conflict" || saveState === "error") return;
    if (samePayload(currentPayload, lastSavedRef.current)) return;
    const timer = setTimeout(() => {
      autosaveTimerRef.current = null;
      void runSave();
    }, 1000);
    autosaveTimerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (autosaveTimerRef.current === timer) autosaveTimerRef.current = null;
    };
  }, [draftEligible, currentPayload, saveState, runSave]);

  // "Pré-visualizar" and "Salvar e publicar" right after an edit: the pending autosave is cancelled and the state on
  // screen is saved now (waiting for any save in progress), so the preview and the publication always use the latest
  // changes; a failed save stops both (the editor shows the error).
  const saveNow = useCallback(async (): Promise<boolean> => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    latestRef.current = currentPayload;
    return runSave();
  }, [currentPayload, runSave]);

  // Closing the tab with a change not yet in the draft: the browser asks first.
  useEffect(() => {
    if (!draftEligible) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (leavingRef.current) return;
      if (inFlightRef.current || !samePayload(latestRef.current, lastSavedRef.current)) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [draftEligible]);

  // After a publication the page reloads with ?publicado=1: a short confirmation, then the URL is cleaned.
  useEffect(() => {
    if (!draftEligible || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("publicado") === "1") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPublishedBanner(true);
      url.searchParams.delete("publicado");
      window.history.replaceState(null, "", url.pathname + url.search);
      const timer = setTimeout(() => setPublishedBanner(false), 4000);
      return () => clearTimeout(timer);
    }
  }, [draftEligible]);

  function reloadEditor(query = "") {
    leavingRef.current = true;
    window.location.assign(`/admin/pages/${page.id}/edit${query}`);
  }

  async function openPreview() {
    const ok = await saveNow();
    if (!ok) return;
    leavingRef.current = true;
    router.push(`/admin/pages/${page.id}/previa`);
  }

  // "Histórico de versões" (Etapa 6): what is on screen is saved to the draft first, like "Pré-visualizar".
  async function openHistory() {
    const ok = await saveNow();
    if (!ok) return;
    leavingRef.current = true;
    router.push(`/admin/pages/${page.id}/historico`);
  }

  async function confirmDiscard() {
    // No save may start from here on: the pending autosave is cancelled and a save already running is awaited.
    discardingRef.current = true;
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    while (inFlightRef.current) await inFlightRef.current;
    if (revisionRef.current === 0) {
      // Nothing was ever saved as a draft: back to the published page.
      setDiscardOpen(false);
      reloadEditor();
      return;
    }
    const r = await discardContentDraft(page.id, revisionRef.current);
    setDiscardOpen(false);
    if (r.ok) reloadEditor();
    else {
      discardingRef.current = false;
      setSaveState(r.error === "DRAFT_CHANGED" ? "conflict" : "error");
    }
  }

  async function startPublish() {
    setNoDraftNote(false);
    const ok = await saveNow();
    if (!ok) return;
    if (revisionRef.current === 0) {
      setNoDraftNote(true);
      return;
    }
    setPublishRevision(revisionRef.current);
  }

  function onPublishDone(outcome: PublishOutcome) {
    if (outcome === "published") {
      setPublishRevision(null);
      reloadEditor("?publicado=1");
    } else {
      setSaveState("conflict");
    }
  }

  const removedTitles = draftEligible
    ? lessons
        .filter((l) => !currentPayload.lessons.some((d) => d.id === l.id))
        .filter((l) => !(l.id in generatedLessons))
        .map((l) => l.title)
    : [];

  // Questions the draft removes: answered ones go to the arquivo with their answers at publication.
  const removedQuestions = questionDraft
    ? quizQuestions.filter((q) => !questionState.some((d) => d.id === q.id)).length
    : 0;
  // Cards the draft removes from the deck: they move to the retirados deck at publication (never deleted).
  const retiredCards = deckDraft ? flashcards.filter((c) => !deckState.cards.some((d) => d.id === c.id)).length : 0;

  // The draft was made by "Restaurar esta versão" (Etapa 6): the editor says so until it is published or discarded.
  const restoredFrom = draftEligible && hasDraft ? draft?.payload.restored_from ?? null : null;

  const typeColor = TYPE_COLORS[page.type] ?? TYPE_COLORS.default;

  // Breadcrumb wayfinding: hubs get "Hubs › Specialty › Title"; others "Pages › Title".
  const specialtyForCrumb = specialties.find((s) => s.id === page.specialty_id) ?? null;
  // "Ver no site" resolves the page's real member URL (or null if it has none).
  const liveUrl = memberUrlForPage(page, specialtyForCrumb?.slug ?? null);

  return (
    <div className="mx-auto max-w-2xl space-y-6">

      {/* Wayfinding header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <nav
          aria-label="Breadcrumb"
          className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground"
        >
          {isHub ? (
            <>
              <Link href="/admin/hubs" className="hover:text-foreground">
                {t("pageEdit.crumbHubs")}
              </Link>
              <ChevronRight className="h-3.5 w-3.5 opacity-50" />
              <span>{specialtyForCrumb?.name ?? t("pageEdit.noSpecialty")}</span>
              <ChevronRight className="h-3.5 w-3.5 opacity-50" />
              <span className="truncate font-medium text-foreground" aria-current="page">
                {page.title}
              </span>
            </>
          ) : (
            <>
              <Link href="/admin/pages" className="hover:text-foreground">
                {t("pageEdit.crumbPages")}
              </Link>
              <ChevronRight className="h-3.5 w-3.5 opacity-50" />
              <span className="truncate font-medium text-foreground" aria-current="page">
                {page.title}
              </span>
            </>
          )}
        </nav>
        <div className="flex shrink-0 items-center gap-2 self-start sm:self-auto">
          <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", typeColor)}>
            {TYPE_LABELS[page.type] ?? page.type}
          </span>
          {liveUrl ? (
            <a
              href={liveUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border bg-surface-1 px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-brand/40 hover:text-foreground"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t("pageEdit.viewOnSite")}
            </a>
          ) : (
            <span
              title={t("pageEdit.viewOnSiteUnavailable")}
              aria-disabled="true"
              className="inline-flex min-h-9 cursor-not-allowed items-center gap-1.5 rounded-md border border-border bg-surface-1 px-3 py-1.5 text-xs font-medium text-muted-foreground/40"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t("pageEdit.viewOnSite")}
            </span>
          )}
        </div>
      </div>

      {draftEligible && (
        <EditorTabs
          pageId={page.id}
          active="edit"
          onHistoryClick={(e) => {
            e.preventDefault();
            void openHistory();
          }}
        />
      )}

      {restoredFrom != null && (
        <div role="status" className="rounded-xl border border-brand/40 bg-brand/5 p-4 text-sm" data-testid="restored-banner">
          {restoredFrom === ORIGINAL_VERSION
            ? t("pageEdit.history.restoredBannerOriginal")
            : t("pageEdit.history.restoredBanner", { n: restoredFrom })}
        </div>
      )}

      {/* Card */}
      <div className="rounded-xl border border-border bg-surface-1 divide-y divide-border">

        {/* Title + Slug */}
        <section className="space-y-4 p-5">
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {t("pageEdit.sectionIdentity")}
          </h2>

          <div className="space-y-1.5">
            <label className="text-sm font-medium">{t("pageEdit.titleLabel")}</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand/60 focus:ring-1 focus:ring-brand/30"
            />
          </div>

          <div className="space-y-1.5">
            <label className="flex items-center gap-2 text-sm font-medium">
              {t("pageEdit.slugLabel")}
              {slug !== suggestedSlug && (
                <button
                  type="button"
                  onClick={() => setSlug(suggestedSlug)}
                  className="text-xs text-brand hover:underline"
                >
                  {t("pageEdit.slugReset")}
                </button>
              )}
            </label>
            <input
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm outline-none focus:border-brand/60 focus:ring-1 focus:ring-brand/30"
            />
          </div>
        </section>

        {/* Status */}
        <section className="space-y-3 p-5">
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {t("pageEdit.sectionStatus")}
          </h2>
          <div className="flex gap-2">
            {(["draft", "publish"] as const).map((s) => (
              <button
                key={s}
                onClick={() => setStatus(s)}
                className={cn(
                  "rounded-lg border px-4 py-1.5 text-sm font-medium transition-colors",
                  status === s
                    ? s === "publish"
                      ? "border-green-500 bg-green-500/10 text-green-700 dark:text-green-400"
                      : "border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                    : "border-border text-muted-foreground hover:border-foreground/30",
                )}
              >
                {s === "draft" ? t("pages.draft") : t("pages.published")}
              </button>
            ))}
          </div>
        </section>

        {/* Taxonomy */}
        <section className="space-y-4 p-5">
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {t("pageEdit.sectionTaxonomy")}
          </h2>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">{t("pageEdit.specialtyLabel")}</label>
              <select
                value={specialtyId}
                onChange={(e) => setSpecialtyId(e.target.value === "" ? "" : Number(e.target.value))}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand/60"
              >
                <option value="">{t("pageEdit.noSpecialty")}</option>
                {specialties.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">{t("pageEdit.viewLabel")}</label>
              <select
                value={view}
                onChange={(e) => setView(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand/60"
              >
                <option value="">{t("pageEdit.noView")}</option>
                {PAGE_VIEWS.map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Advanced: Track + Module */}
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
              aria-expanded={advancedOpen}
            >
              {advancedOpen ? (
                <ChevronDown className="h-4 w-4" />
              ) : (
                <ChevronRight className="h-4 w-4" />
              )}
              {t("pageEdit.advanced")}
            </button>

            {advancedOpen && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">{t("pageEdit.trackLabel")}</label>
                  <select
                    value={trackId}
                    onChange={(e) => setTrackId(e.target.value === "" ? "" : Number(e.target.value))}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand/60"
                  >
                    <option value="">{t("pageEdit.noTrack")}</option>
                    {tracks.map((tr) => (
                      <option key={tr.id} value={tr.id}>{tr.name}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">{t("pageEdit.moduleLabel")}</label>
                  <select
                    value={moduleId}
                    onChange={(e) => setModuleId(e.target.value === "" ? "" : Number(e.target.value))}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand/60"
                  >
                    <option value="">{t("pageEdit.noModule")}</option>
                    {modules.map((m) => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Notes */}
        <section className="space-y-3 p-5">
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {t("pageEdit.sectionNotes")}
          </h2>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            placeholder={t("pageEdit.notesPlaceholder")}
            className="w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand/60 focus:ring-1 focus:ring-brand/30"
          />
        </section>
      </div>

      {/* ── Plain-content body ───────────────────────────────────────────── */}
      {showBody && (
        <div className="rounded-xl border border-border bg-surface-1">
          <div className="flex items-center justify-between border-b border-border px-5 py-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              {t("pageEdit.sectionContent")}
            </h2>
            {draftEligible && hasDraft && (
              <span className="text-xs text-muted-foreground">{t("pageEdit.draft.statusUnpublished")}</span>
            )}
          </div>
          <div className="p-5">
            <RichTextEditor
              content={bodyHtml}
              onChange={setBodyHtml}
              placeholder={t("pageEdit.contentBody")}
              minHeight="320px"
            />
          </div>
        </div>
      )}

      {/* ── Lessons section ──────────────────────────────────────────────── */}
      {showLessons && (
        <div className="divide-y divide-border rounded-xl border border-border bg-surface-1">

          {/* Section header */}
          <div className="flex items-center justify-between px-5 py-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              {t("pageEdit.sectionLessons")}
            </h2>
            <span className="flex items-center gap-3 text-xs text-muted-foreground">
              {draftEligible && hasDraft && <span>{t("pageEdit.draft.statusUnpublished")}</span>}
              <span>{lessonDrafts.length}</span>
            </span>
          </div>

          {/* Empty state */}
          {lessonDrafts.length === 0 && (
            <div className="px-5 py-6 text-center text-sm text-muted-foreground">
              {t("pageEdit.noLessons")}
            </div>
          )}

          {/* Lesson rows */}
          {lessonDrafts.map((lesson, idx) => (
            <div key={idx} className="space-y-3 px-5 py-4">

              {/* Row: position + title + controls */}
              <div className="flex items-center gap-2">
                <span className="w-5 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                  {idx + 1}
                </span>
                <input
                  type="text"
                  value={lesson.title}
                  readOnly={lesson.id !== null && lesson.id in generatedLessons}
                  onChange={(e) => patchLesson(idx, { title: e.target.value })}
                  placeholder={t("pageEdit.lessonTitle")}
                  className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm outline-none focus:border-brand/60 focus:ring-1 focus:ring-brand/30"
                />
                <button
                  type="button"
                  onClick={() => patchLesson(idx, { open: !lesson.open })}
                  title={lesson.open ? "Recolher" : "Expandir"}
                  className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  {lesson.open
                    ? <ChevronUp className="h-3.5 w-3.5" />
                    : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => moveLesson(idx, "up")}
                  disabled={idx === 0 || (lesson.id !== null && lesson.id in generatedLessons)}
                  title={t("pageEdit.moveUp")}
                  className={cn(
                    "rounded p-1.5 transition-colors",
                    idx === 0 || (lesson.id !== null && lesson.id in generatedLessons)
                      ? "pointer-events-none opacity-25"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => moveLesson(idx, "down")}
                  disabled={idx === lessonDrafts.length - 1 || (lesson.id !== null && lesson.id in generatedLessons)}
                  title={t("pageEdit.moveDown")}
                  className={cn(
                    "rounded p-1.5 transition-colors",
                    idx === lessonDrafts.length - 1 || (lesson.id !== null && lesson.id in generatedLessons)
                      ? "pointer-events-none opacity-25"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                {!(lesson.id !== null && lesson.id in generatedLessons) && <button
                  type="button"
                  onClick={() => removeLesson(idx)}
                  title={t("pageEdit.deleteLesson")}
                  className="rounded p-1.5 text-destructive transition-colors hover:bg-destructive/10"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>}
              </div>

              {/* Expanded: body editor + audio URL */}
              {lesson.open && (
                <div className="space-y-3 pl-7">
                  {lesson.id !== null && lesson.id in generatedLessons ? (
                    <div className="rounded-lg border border-border bg-surface-1 px-4 py-3 text-sm">
                      <p className="text-muted-foreground">
                        {t("pageEdit.generatedTranscript", { label: generatedLessons[lesson.id].label })}
                      </p>
                      <Link
                        href={`/admin/pages/${generatedLessons[lesson.id].deckPageId}/edit`}
                        className="mt-2 inline-block font-medium text-brand-text underline-offset-4 hover:underline"
                      >
                        {t("pageEdit.generatedTranscriptLink")}
                      </Link>
                    </div>
                  ) : (
                    <RichTextEditor
                      content={lesson.body_html}
                      onChange={(html) => patchLesson(idx, { body_html: html })}
                      placeholder={t("pageEdit.lessonBody")}
                      minHeight="200px"
                    />
                  )}
                  <div className="space-y-2">
                    <label className="text-sm font-medium">{t("pageEdit.lessonAudioUrl")}</label>
                    {!draftEligible && lesson.id !== null && lessonAudio[lesson.id] ? (
                      // AudioCards (no draft, Etapa 4): a new audio waits protected until "Publicar áudio".
                      <PendingAudioPanel
                        lessonId={lesson.id}
                        currentUrl={lessons.find((l) => l.id === lesson.id)?.audio_url ?? null}
                        initialPending={lessonAudio[lesson.id].pending}
                        history={lessonAudio[lesson.id].history}
                        onAudioChanged={(url) => patchLesson(idx, { audio_url: url })}
                      />
                    ) : (
                      <>
                        <AudioUploader
                          pageSlug={page.slug}
                          draftPageId={draftEligible ? page.id : undefined}
                          onUploaded={(url) => patchLesson(idx, { audio_url: url })}
                        />
                        <input
                          type="text"
                          value={lesson.audio_url}
                          onChange={(e) => patchLesson(idx, { audio_url: e.target.value })}
                          placeholder="https://medhelpspace.b-cdn.net/…"
                          className="w-full rounded-lg border border-border bg-background px-3 py-1.5 font-mono text-sm outline-none focus:border-brand/60 focus:ring-1 focus:ring-brand/30"
                        />
                        {lesson.audio_url && <LessonAudioPreview url={lesson.audio_url} />}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}

          {/* Add lesson */}
          <div className="px-5 py-4">
            <button
              type="button"
              onClick={addLesson}
              className="flex items-center gap-1.5 rounded-lg border border-dashed border-border px-4 py-2 text-sm text-muted-foreground transition-colors hover:border-brand/50 hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
              {t("pageEdit.addLesson")}
            </button>
          </div>

        </div>
      )}

      {/* Quiz questions editor */}
      {isQuiz &&
        (questionDraft ? (
          <QuizEditor
            pageId={page.id}
            initial={quizQuestions}
            initialDraft={init?.questions ?? null}
            onChange={setQuestionState}
          />
        ) : (
          <QuizEditor ref={contentRef} pageId={page.id} initial={quizQuestions} />
        ))}

      {/* Flashcards editor */}
      {isFlashcards && (
        <FlashcardEditor
          initial={flashcards}
          groups={deckGroups}
          freeCardIds={freeCardIds}
          initialDraft={deckDraft && init?.cards && init.groups ? { groups: init.groups, cards: init.cards } : null}
          onChange={deckDraft ? setDeckState : undefined}
          readOnly={!deckDraft}
        />
      )}

      {/* Nav items editor (hub pages only) */}
      {isHub && (
        <NavItemsEditor
          ref={contentRef}
          pageId={page.id}
          initial={navItems}
          specialties={specialties}
          hubSpecialtyId={page.specialty_id}
          hubView={page.view}
        />
      )}

      {/* ── Draft pages: Cancelar alterações / Pré-visualizar / Salvar e publicar (Karina's print, 2026-12-10) ── */}
      {draftEligible && (
        <div className="sticky bottom-4 z-10 space-y-3 rounded-xl border border-border bg-surface-1/95 px-4 py-3 shadow-lg backdrop-blur supports-[backdrop-filter]:bg-surface-1/80">
          <div className="flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 text-xs" aria-live="polite">
            {saveState === "saving" && <span className="text-muted-foreground">{t("pageEdit.draft.statusSaving")}</span>}
            {saveState === "saved" && !dirty && (
              <span className="flex items-center gap-1 text-muted-foreground">
                <Check className="h-3.5 w-3.5" />
                {t("pageEdit.draft.statusSaved")}
              </span>
            )}
            {saveState !== "saving" && saveState !== "saved" && saveState !== "error" && saveState !== "conflict" && hasDraft && (
              <span className="text-muted-foreground">{t("pageEdit.draft.statusUnpublished")}</span>
            )}
            {saveState === "error" && (
              <span className="flex items-start gap-2 text-destructive">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  {t("pageEdit.draft.statusError")}{" "}
                  <button type="button" onClick={() => { setSaveState("idle"); void runSave(); }} className="font-medium underline underline-offset-2">
                    {t("pageEdit.draft.retry")}
                  </button>
                </span>
              </span>
            )}
            {saveState === "conflict" && (
              <span className="flex items-start gap-2 text-destructive">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  {t("pageEdit.draft.statusConflict")}{" "}
                  <button type="button" onClick={() => reloadEditor()} className="font-medium underline underline-offset-2">
                    {t("pageEdit.draft.reload")}
                  </button>
                </span>
              </span>
            )}
            {publishedBanner && (
              <span className="flex items-center gap-1 text-green-700 dark:text-green-400">
                <Check className="h-3.5 w-3.5" />
                {t("pageEdit.draft.published")}
              </span>
            )}
            {noDraftNote && <span className="text-muted-foreground">{t("pageEdit.draft.noDraft")}</span>}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
            <button
              type="button"
              onClick={() => setDiscardOpen(true)}
              disabled={!hasDraft && !dirty}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-foreground transition-colors hover:border-foreground/30 disabled:opacity-50"
            >
              {t("pageEdit.draft.cancel")}
            </button>
            <div className="grid grid-cols-2 gap-2 sm:ml-auto sm:flex sm:flex-row">
              <button
                type="button"
                onClick={() => void openPreview()}
                disabled={saveState === "conflict"}
                className="inline-flex min-h-11 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-brand px-2 text-sm sm:gap-1.5 sm:px-4 font-medium text-brand-text transition-colors hover:bg-brand/5 disabled:opacity-50"
              >
                <Eye className="h-4 w-4" />
                {t("pageEdit.draft.preview")}
              </button>
              <button
                type="button"
                onClick={handleSaveClick}
                disabled={saveState === "conflict" || saveState === "saving"}
                className="inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-lg bg-brand px-2 text-sm sm:px-5 font-semibold text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                {t("pageEdit.draft.publish")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Single page-level Save (sticky) ───────────────────────────────── */}
      {!draftEligible && <div className="sticky bottom-4 z-10 flex items-center gap-3 rounded-xl border border-border bg-surface-1/95 px-4 py-3 shadow-lg backdrop-blur supports-[backdrop-filter]:bg-surface-1/80">
        {error && (
          <span className="flex items-center gap-1.5 text-sm text-destructive">
            <AlertCircle className="h-4 w-4" />
            {error}
          </span>
        )}
        {saved && (
          <span className="flex items-center gap-1.5 text-sm text-green-600 dark:text-green-400">
            <Check className="h-4 w-4" />
            {t("common.success")}
          </span>
        )}
        <button
          onClick={handleSaveClick}
          disabled={saving}
          className="ml-auto rounded-lg bg-brand px-5 py-2 text-sm font-semibold text-brand-fg transition-opacity disabled:opacity-60 hover:opacity-90"
        >
          {saving ? t("common.loading") : t("pageEdit.saveAll")}
        </button>
      </div>}

      {/* Draft pages: "Cancelar alterações" confirmation */}
      {discardOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setDiscardOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-xl border border-border bg-surface-1 p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold">{t("pageEdit.draft.cancelTitle")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{t("pageEdit.draft.cancelBody")}</p>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setDiscardOpen(false)}
                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {t("pageEdit.draft.cancelKeep")}
              </button>
              <button
                type="button"
                onClick={() => void confirmDiscard()}
                className="inline-flex min-h-11 items-center justify-center rounded-lg bg-destructive px-4 text-sm font-semibold text-white transition-opacity hover:opacity-90"
              >
                {t("pageEdit.draft.cancelAction")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Draft pages: "Salvar e publicar" confirmation (+ the published-page-changed comparison) */}
      {publishRevision != null && (
        <PublishDialog
          pageId={page.id}
          revision={publishRevision}
          statusChange={status !== originalStatus ? status : null}
          removedTitles={removedTitles}
          questionPage={questionDraft}
          removedQuestions={removedQuestions}
          deckPage={deckDraft}
          retiredCards={retiredCards}
          onClose={() => setPublishRevision(null)}
          onDone={onPublishDone}
        />
      )}

      {/* Heading-level change confirmation — names every heading whose level this edit changed */}
      {headingChanges && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setHeadingChanges(null)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-border bg-surface-1 p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold">{t("pageEdit.headingChangeTitle")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{t("pageEdit.headingChangeBody")}</p>
            <ul className="mt-3 max-h-60 space-y-1 overflow-y-auto text-sm">
              {headingChanges.map((c, i) => (
                <li key={i} className="break-words">
                  {t("pageEdit.headingChangeItem", { text: c.text, from: c.from, to: c.to })}
                </li>
              ))}
            </ul>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                onClick={() => setHeadingChanges(null)}
                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {t("pageEdit.headingChangeBack")}
              </button>
              <button
                onClick={continueAfterHeadingCheck}
                className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand px-4 text-sm font-semibold text-brand-fg transition-opacity hover:opacity-90"
              >
                {t("pageEdit.headingChangeAction")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Publish / unpublish confirmation — status changes flip member visibility */}
      {confirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setConfirmOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-xl border border-border bg-surface-1 p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold">
              {status === "publish"
                ? t("pageEdit.confirmPublishTitle")
                : t("pageEdit.confirmUnpublishTitle")}
            </h3>
            <p className="mt-2 text-sm text-muted-foreground">
              {status === "publish"
                ? t("pageEdit.confirmPublishBody")
                : t("pageEdit.confirmUnpublishBody")}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setConfirmOpen(false)}
                className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {t("common.cancel")}
              </button>
              <button
                onClick={confirmAndSave}
                className={cn(
                  "inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-semibold text-white transition-opacity hover:opacity-90",
                  status === "publish" ? "bg-green-600" : "bg-amber-600",
                )}
              >
                {status === "publish"
                  ? t("pageEdit.confirmPublishAction")
                  : t("pageEdit.confirmUnpublishAction")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
