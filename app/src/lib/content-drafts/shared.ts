// Content drafts + preview (Karina 2026-12-10, Etapas 1–2). Pure types and helpers shared by the editor (client),
// the Server Actions and the preview route. No server imports here.
//
// A page's draft holds the WHOLE editable state of the page (metadata + lessons) as the editor left it. The
// published rows are never written until "Salvar e publicar" (content_draft_publish, one transaction).

export const PREVIEW_HEADER = "x-mhs-previa";
/** The student-side preview route. The proxy marks every request under it (page loads AND Server Action posts). */
export const PREVIEW_ROUTE_PREFIX = "/app/previa-conteudo";

export function previewRouteFor(pageId: number): string {
  return `${PREVIEW_ROUTE_PREFIX}/${pageId}`;
}

export function isPreviewPath(pathname: string | null | undefined): boolean {
  return !!pathname && (pathname === PREVIEW_ROUTE_PREFIX || pathname.startsWith(`${PREVIEW_ROUTE_PREFIX}/`));
}

export type DraftPageMeta = {
  title: string;
  slug: string;
  status: "publish" | "draft";
  specialty_id: number | null;
  track_id: number | null;
  view: string | null;
  content_module_id: number | null;
  notes: string | null;
};

export type DraftLesson = {
  /** null = a lesson added in this draft (inserted at publication). */
  id: number | null;
  title: string;
  body_html: string;
  audio_url: string | null;
};

export type DraftPayload = {
  page: DraftPageMeta;
  /** In display order: position = index + 1 at publication. */
  lessons: DraftLesson[];
  /** Set when the draft came from "restore version N". */
  restored_from?: number;
};

/** content_page_snapshot(page) — the page as published, same shape as a payload. */
export type ContentSnapshot = DraftPayload;

const AUDIOCARDS_TRACK_ID = 2;

/**
 * Pages whose Editor completo works with draft + preview in Etapa 2: Resumos, Fórmula MedHelp, Revalida Up and the
 * other single-body pages (plain-content), and MedVoice / other text lessons (text-lesson, audio-lesson).
 * AudioCards (track 2) belong to Etapa 4 and quizzes / flashcards / hubs to later stages: they keep saving directly.
 */
export function isDraftEligible(page: { type: string; track_id: number | null }): boolean {
  if (page.type === "plain-content") return true;
  if (page.type === "text-lesson" || page.type === "audio-lesson") return page.track_id !== AUDIOCARDS_TRACK_ID;
  return false;
}

/** Stable comparison of two payloads (key order independent). */
export function samePayload(a: DraftPayload | null | undefined, b: DraftPayload | null | undefined): boolean {
  return canonical(a) === canonical(b);
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))
      : v,
  );
}

/** The editor's normalised form: what is compared and stored. */
export function normalizePayload(p: DraftPayload): DraftPayload {
  return {
    page: {
      title: p.page.title,
      slug: p.page.slug,
      status: p.page.status === "publish" ? "publish" : "draft",
      specialty_id: p.page.specialty_id ?? null,
      track_id: p.page.track_id ?? null,
      view: p.page.view || null,
      content_module_id: p.page.content_module_id ?? null,
      notes: p.page.notes ?? null,
    },
    lessons: p.lessons.map((l) => ({
      id: l.id ?? null,
      title: l.title ?? "",
      body_html: l.body_html ?? "",
      audio_url: l.audio_url ? l.audio_url : null,
    })),
    ...(p.restored_from != null ? { restored_from: p.restored_from } : {}),
  };
}

export type SnapshotChange =
  | { kind: "page"; field: keyof DraftPageMeta; before: string; after: string }
  | { kind: "lesson"; field: "title" | "body_html" | "audio_url"; lessonId: number; lessonTitle: string; before: string; after: string }
  | { kind: "lesson-added"; lessonId: number; lessonTitle: string }
  | { kind: "lesson-removed"; lessonId: number; lessonTitle: string }
  | { kind: "order" };

/**
 * What changed in the PUBLISHED page between `before` (the base the draft started from) and `after` (what is
 * published now). Shown side by side when a publication stops because someone published the page meanwhile.
 */
export function snapshotChanges(before: ContentSnapshot, after: ContentSnapshot): SnapshotChange[] {
  const out: SnapshotChange[] = [];
  const fields: (keyof DraftPageMeta)[] = ["title", "slug", "status", "specialty_id", "track_id", "view", "content_module_id", "notes"];
  for (const f of fields) {
    const b = before.page[f] ?? null;
    const a = after.page[f] ?? null;
    if (b !== a) out.push({ kind: "page", field: f, before: String(b ?? ""), after: String(a ?? "") });
  }
  const beforeById = new Map(before.lessons.filter((l) => l.id != null).map((l) => [l.id as number, l]));
  const afterById = new Map(after.lessons.filter((l) => l.id != null).map((l) => [l.id as number, l]));
  for (const [id, a] of afterById) {
    const b = beforeById.get(id);
    if (!b) {
      out.push({ kind: "lesson-added", lessonId: id, lessonTitle: a.title });
      continue;
    }
    for (const f of ["title", "body_html", "audio_url"] as const) {
      if ((b[f] ?? "") !== (a[f] ?? "")) {
        out.push({ kind: "lesson", field: f, lessonId: id, lessonTitle: a.title, before: b[f] ?? "", after: a[f] ?? "" });
      }
    }
  }
  for (const [id, b] of beforeById) {
    if (!afterById.has(id)) out.push({ kind: "lesson-removed", lessonId: id, lessonTitle: b.title });
  }
  const orderBefore = before.lessons.map((l) => l.id).filter((id) => id != null && afterById.has(id as number));
  const orderAfter = after.lessons.map((l) => l.id).filter((id) => id != null && beforeById.has(id as number));
  if (orderBefore.join(",") !== orderAfter.join(",")) out.push({ kind: "order" });
  return out;
}

/** Ids for lessons that exist only in the draft, so the preview can address them (?s=) without a real row. */
export function previewLessonId(lesson: DraftLesson, index: number): number {
  return lesson.id ?? -(index + 1);
}

export type SaveDraftResult =
  | { ok: true; revision: number; savedAt: string }
  | { ok: false; error: "DRAFT_CHANGED" | "NOT_ELIGIBLE" | "NOT_FOUND" | "FAILED"; revision?: number };

export type PublishDraftResult =
  | { ok: true; version: number; retired: number[] }
  | { ok: false; error: "NO_DRAFT" | "DRAFT_CHANGED" | "SLUG_TAKEN" | "INVALID" | "FAILED"; revision?: number }
  | { ok: false; error: "BASE_CHANGED"; changes: SnapshotChange[]; live: ContentSnapshot };

export type DiscardDraftResult = { ok: true } | { ok: false; error: "DRAFT_CHANGED" | "FAILED"; revision?: number };
