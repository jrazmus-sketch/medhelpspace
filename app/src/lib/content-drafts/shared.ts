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

export type DraftAnswer = { text: string; correct: boolean; feedback: string };

/** A question of a Questões / Simulados page (Etapa 3). The key travels with each alternative (`correct`). */
export type DraftQuestion = {
  /** null = a question added in this draft (inserted at publication). */
  id: number | null;
  question: string;
  answers: DraftAnswer[];
  media_url: string | null;
  explanation_html: string | null;
};

export type DraftPayload = {
  page: DraftPageMeta;
  /** In display order: position = index + 1 at publication. */
  lessons: DraftLesson[];
  /** Question pages only (Etapa 3), in display order. Absent on lesson pages. */
  questions?: DraftQuestion[];
  /** Set when the draft came from "restore version N". */
  restored_from?: number;
};

/** content_page_snapshot(page) — the page as published, same shape as a payload. */
export type ContentSnapshot = DraftPayload;

const AUDIOCARDS_TRACK_ID = 2;
const FLASHCARDS_TRACK_ID = 3;

/**
 * Pages whose Editor completo works with draft + preview in Etapa 2: Resumos, Fórmula MedHelp, Revalida Up and the
 * other single-body pages (plain-content), and MedVoice / other text lessons (text-lesson, audio-lesson).
 * AudioCards (track 2) belong to Etapa 4 and quizzes / flashcards / hubs to later stages: they keep saving directly.
 */
export function isDraftEligible(page: { type: string; track_id: number | null; slug?: string | null }): boolean {
  if (page.type === "plain-content") return true;
  if (page.type === "text-lesson" || page.type === "audio-lesson") return page.track_id !== AUDIOCARDS_TRACK_ID;
  // Etapa 3 (Karina 2026-12-10): Questões, Pegada INEP, Mini Simulados and the MedHelp 60D Simulados 100Q. The
  // internal arquivo and retirados pages are never edited through a draft.
  if (page.type === "h5p-quiz") {
    if (page.track_id === FLASHCARDS_TRACK_ID) return false;
    const slug = page.slug ?? "";
    return slug !== "questoes-arquivadas" && !slug.startsWith("retirados-");
  }
  return false;
}

/** True when the page's draft carries questions (Etapa 3). */
export function isQuestionPage(page: { type: string; track_id: number | null }): boolean {
  return page.type === "h5p-quiz" && page.track_id !== FLASHCARDS_TRACK_ID;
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
    ...(p.questions
      ? {
          questions: p.questions.map((q) => ({
            id: q.id ?? null,
            question: q.question ?? "",
            answers: (q.answers ?? []).map((a) => ({ text: a.text ?? "", correct: !!a.correct, feedback: a.feedback ?? "" })),
            media_url: q.media_url ? q.media_url : null,
            explanation_html: q.explanation_html ? q.explanation_html : null,
          })),
        }
      : {}),
    ...(p.restored_from != null ? { restored_from: p.restored_from } : {}),
  };
}

export type SnapshotChange =
  | { kind: "page"; field: keyof DraftPageMeta; before: string; after: string }
  | { kind: "lesson"; field: "title" | "body_html" | "audio_url"; lessonId: number; lessonTitle: string; before: string; after: string }
  | { kind: "lesson-added"; lessonId: number; lessonTitle: string }
  | { kind: "lesson-removed"; lessonId: number; lessonTitle: string }
  | { kind: "question"; questionId: number; position: number; field: "question" | "answers" | "media_url" | "explanation_html"; before: string; after: string }
  | { kind: "question-added"; questionId: number; position: number }
  | { kind: "question-removed"; questionId: number; position: number }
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
  let reordered = orderBefore.join(",") !== orderAfter.join(",");
  if (before.questions || after.questions) {
    const bq = before.questions ?? [];
    const aq = after.questions ?? [];
    const bById = new Map(bq.filter((q) => q.id != null).map((q, i) => [q.id as number, { q, pos: i + 1 }]));
    const aById = new Map(aq.filter((q) => q.id != null).map((q, i) => [q.id as number, { q, pos: i + 1 }]));
    for (const [id, { q: a, pos }] of aById) {
      const b = bById.get(id)?.q;
      if (!b) {
        out.push({ kind: "question-added", questionId: id, position: pos });
        continue;
      }
      for (const f of ["question", "answers", "media_url", "explanation_html"] as const) {
        const bv = f === "answers" ? answersText(b.answers) : (b[f] ?? "");
        const av = f === "answers" ? answersText(a.answers) : (a[f] ?? "");
        if (bv !== av) out.push({ kind: "question", questionId: id, position: pos, field: f, before: bv, after: av });
      }
    }
    for (const [id, { pos }] of bById) {
      if (!aById.has(id)) out.push({ kind: "question-removed", questionId: id, position: pos });
    }
    const qb = bq.map((q) => q.id).filter((id) => id != null && aById.has(id as number));
    const qa = aq.map((q) => q.id).filter((id) => id != null && bById.has(id as number));
    if (qb.join(",") !== qa.join(",")) reordered = true;
  }
  if (reordered) out.push({ kind: "order" });
  return out;
}

function answersText(answers: DraftAnswer[]): string {
  return answers.map((a, i) => `${String.fromCharCode(65 + i)}${a.correct ? " ✓" : ""}: ${a.text}`).join("\n");
}

// ── Answer-key changes (Etapa 3, Karina 2026-12-10) ────────────────────────────────────────────────────────────

export type KeyAlternative = { letter: string; text: string };

/** One question whose answer key differs between the published page and the draft (content_draft_key_changes). */
export type KeyChange = {
  question_id: number;
  position: number;
  question: string;
  previous_key: KeyAlternative[];
  new_key: KeyAlternative[];
  answers_recorded: number;
  /** An official Revalida question: corrected in the same record only. */
  official: boolean;
};

export type KeyChangeKind = "correcao_cadastro" | "retificacao_inep";

/** The editor's confirmation for one answered question whose key changes. */
export type KeyDecision =
  | { mode: "same"; kind: KeyChangeKind; reason?: string }
  | { mode: "new"; reason?: string };

/** Ids for lessons that exist only in the draft, so the preview can address them (?s=) without a real row. */
export function previewLessonId(lesson: DraftLesson, index: number): number {
  return lesson.id ?? -(index + 1);
}

export type SaveDraftResult =
  | { ok: true; revision: number; savedAt: string }
  | { ok: false; error: "DRAFT_CHANGED" | "NOT_ELIGIBLE" | "NOT_FOUND" | "FAILED"; revision?: number };

export type PublishDraftResult =
  | { ok: true; version: number; retired: number[] }
  | { ok: false; error: "NO_DRAFT" | "DRAFT_CHANGED" | "SLUG_TAKEN" | "INVALID" | "INVALID_QUESTION" | "KEY_CHANGE_OFFICIAL_SAME_RECORD" | "FAILED"; revision?: number }
  | { ok: false; error: "KEY_CHANGE_UNCONFIRMED"; keyChanges: KeyChange[] }
  | { ok: false; error: "BASE_CHANGED"; changes: SnapshotChange[]; live: ContentSnapshot };

export type DiscardDraftResult = { ok: true } | { ok: false; error: "DRAFT_CHANGED" | "FAILED"; revision?: number };
