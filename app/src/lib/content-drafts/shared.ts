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
  /** Official Revalida questions only: the "Anulada pelo Inep" mark (Karina 2026-12-11). Absent on the others. */
  annulled?: boolean;
  /**
   * A NEW official Revalida question brought by the Word import (importação I1, Karina 2026-12-11): its
   * registration (edition + number + booklet, main and secondary topics) is created at publication, in the same
   * transaction, only when that edition + number does not exist yet. Only on questions with id = null.
   */
  exam_new?: ExamNew;
};

export type ExamNew = {
  edition: string;
  number: number;
  booklet: string | null;
  topic_id: number;
  secondary_topic_ids: number[];
};

/** The exam_new of a draft question, only when well formed (anything else is dropped, never guessed). */
export function cleanExamNew(v: unknown): ExamNew | null {
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  const edition = typeof e.edition === "string" && /^20\d{2}(\.[12])?$/.test(e.edition) ? e.edition : null;
  const number = Number.isInteger(e.number) && (e.number as number) >= 1 && (e.number as number) <= 150 ? (e.number as number) : null;
  const topic = Number.isInteger(e.topic_id) && (e.topic_id as number) > 0 ? (e.topic_id as number) : null;
  if (!edition || !number || !topic) return null;
  const secondary = Array.isArray(e.secondary_topic_ids)
    ? [...new Set(e.secondary_topic_ids.filter((x): x is number => Number.isInteger(x) && (x as number) > 0 && x !== topic))]
    : [];
  const booklet = typeof e.booklet === "string" && e.booklet.trim() ? e.booklet.trim().slice(0, 40) : null;
  return { edition, number, booklet, topic_id: topic, secondary_topic_ids: secondary };
}

/**
 * A group (topic) of a Flashcards deck (Etapa 4, Karina 2026-12-12). `key` addresses it from the cards: the group id
 * as text for an existing group, a new key ("n1", …) for a group added in the draft. The name of an existing group
 * is not edited here (navigation names follow topics.name).
 */
export type DraftGroup = { id: number | null; key: string; label: string };

/** A card of a Flashcards deck (Etapa 4). Kept in display order; position = order inside its group. */
export type DraftCard = {
  /** null = a card added in this draft (inserted at publication). */
  id: number | null;
  group_key: string;
  text: string;
  answer: string;
  image_url: string | null;
  tip: string | null;
};

export type DraftPayload = {
  page: DraftPageMeta;
  /** In display order: position = index + 1 at publication. */
  lessons: DraftLesson[];
  /** Question pages only (Etapa 3), in display order. Absent on lesson pages. */
  questions?: DraftQuestion[];
  /** Flashcards decks only (Etapa 4), in display order. Absent on the other pages. */
  groups?: DraftGroup[];
  cards?: DraftCard[];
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
  // Etapa 4 (Karina 2026-12-12): the Flashcards decks too, never their retirados-* decks.
  if (page.type === "h5p-quiz") {
    const slug = page.slug ?? "";
    return slug !== "questoes-arquivadas" && !slug.startsWith("retirados-");
  }
  return false;
}

/** True when the page's draft carries groups and cards (Etapa 4): a Flashcards deck that is not a retirados deck. */
export function isFlashcardDeck(page: { type: string; track_id: number | null; slug?: string | null }): boolean {
  return page.type === "h5p-quiz" && page.track_id === FLASHCARDS_TRACK_ID && !(page.slug ?? "").startsWith("retirados-");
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
            ...(typeof q.annulled === "boolean" ? { annulled: q.annulled } : {}),
            ...(q.id == null && cleanExamNew(q.exam_new) ? { exam_new: cleanExamNew(q.exam_new) as ExamNew } : {}),
          })),
        }
      : {}),
    ...(p.groups ? { groups: p.groups.map((g) => ({ id: g.id ?? null, key: String(g.key ?? g.id ?? ""), label: g.label ?? "" })) } : {}),
    ...(p.cards
      ? {
          cards: p.cards.map((c) => ({
            id: c.id ?? null,
            group_key: String(c.group_key ?? ""),
            text: c.text ?? "",
            answer: c.answer ?? "",
            image_url: c.image_url ? c.image_url : null,
            tip: c.tip ? c.tip : null,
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
  | { kind: "question"; questionId: number; position: number; field: "question" | "answers" | "media_url" | "explanation_html" | "annulled"; before: string; after: string }
  | { kind: "question-added"; questionId: number; position: number }
  | { kind: "question-removed"; questionId: number; position: number }
  | { kind: "card"; cardId: number; groupLabel: string; field: "text" | "answer" | "image_url" | "tip" | "group"; before: string; after: string }
  | { kind: "card-added"; cardId: number; groupLabel: string }
  | { kind: "card-removed"; cardId: number; groupLabel: string }
  | { kind: "group-added"; groupId: number; label: string }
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
      if (typeof b.annulled === "boolean" && typeof a.annulled === "boolean" && b.annulled !== a.annulled) {
        out.push({ kind: "question", questionId: id, position: pos, field: "annulled", before: String(b.annulled), after: String(a.annulled) });
      }
    }
    for (const [id, { pos }] of bById) {
      if (!aById.has(id)) out.push({ kind: "question-removed", questionId: id, position: pos });
    }
    const qb = bq.map((q) => q.id).filter((id) => id != null && aById.has(id as number));
    const qa = aq.map((q) => q.id).filter((id) => id != null && bById.has(id as number));
    if (qb.join(",") !== qa.join(",")) reordered = true;
  }
  if (before.cards || after.cards) {
    const labelOf = (s: ContentSnapshot) => new Map((s.groups ?? []).map((g) => [g.key, g.label]));
    const bl = labelOf(before);
    const al = labelOf(after);
    for (const g of after.groups ?? []) {
      if (g.id != null && !(before.groups ?? []).some((x) => x.id === g.id)) out.push({ kind: "group-added", groupId: g.id, label: g.label });
    }
    const bc = new Map((before.cards ?? []).filter((c) => c.id != null).map((c) => [c.id as number, c]));
    const ac = new Map((after.cards ?? []).filter((c) => c.id != null).map((c) => [c.id as number, c]));
    for (const [id, a] of ac) {
      const b = bc.get(id);
      const groupLabel = al.get(a.group_key) ?? "";
      if (!b) {
        out.push({ kind: "card-added", cardId: id, groupLabel });
        continue;
      }
      for (const f of ["text", "answer", "image_url", "tip"] as const) {
        if ((b[f] ?? "") !== (a[f] ?? "")) out.push({ kind: "card", cardId: id, groupLabel, field: f, before: b[f] ?? "", after: a[f] ?? "" });
      }
      if (b.group_key !== a.group_key) {
        out.push({ kind: "card", cardId: id, groupLabel, field: "group", before: bl.get(b.group_key) ?? "", after: groupLabel });
      }
    }
    for (const [id, b] of bc) {
      if (!ac.has(id)) out.push({ kind: "card-removed", cardId: id, groupLabel: bl.get(b.group_key) ?? "" });
    }
    const cb = (before.cards ?? []).map((c) => c.id).filter((id) => id != null && ac.has(id as number));
    const ca = (after.cards ?? []).map((c) => c.id).filter((id) => id != null && bc.has(id as number));
    if (cb.join(",") !== ca.join(",")) reordered = true;
  }
  if (reordered) out.push({ kind: "order" });
  return out;
}

/** The kind of change recorded in the Flashcards change log (flashcard_item_changes) at a deck publication. */
export const FLASHCARD_CHANGE_KINDS = ["nao_esclarecida", "editorial", "clinica"] as const;
export type FlashcardChangeKind = (typeof FLASHCARD_CHANGE_KINDS)[number];

/** An AudioCard whose text a deck draft changes (content_flashcard_draft_audiocards): the text today and after. */
export type AudiocardTextPreview = {
  group_id: number;
  label: string;
  lesson_id: number;
  html: string;
  draft_html: string;
  changed: boolean;
};

function answersText(answers: DraftAnswer[]): string {
  return answers.map((a, i) => `${String.fromCharCode(65 + i)}${a.correct ? " ✓" : ""}: ${a.text}`).join("\n");
}

// ── Answer-key changes (Etapa 3, Karina 2026-12-10) ────────────────────────────────────────────────────────────

export type KeyAlternative = { letter: string; text: string };

/**
 * One question whose answer key differs between the published page and the draft (content_draft_key_changes), or
 * (change = "annulment") an official question whose "Anulada pelo Inep" mark changes.
 */
export type KeyChange = {
  change: "key" | "annulment";
  /** change = "annulment": the mark the draft publishes. */
  annulled?: boolean;
  question_id: number;
  position: number;
  question: string;
  previous_key: KeyAlternative[];
  new_key: KeyAlternative[];
  /** Answers already recorded — for an official question, on all its copies (Karina 2026-12-11). */
  answers_recorded: number;
  /** Answers recorded on this record only (key changes). */
  answers_recorded_here?: number;
  /** An official Revalida question: corrected in the same record only. */
  official: boolean;
  /** The other copies of an official question: a key correction reaches all of them in the same publication. */
  copies?: KeyCopy[];
};

/** Why a key correction cannot reach a copy now (the publication is refused, nothing is written). */
export type KeyCopyBlock = "draft" | "same_page" | "alternatives";

/** Another copy of an official question (same exam_question_id) whose key a correction also updates. */
export type KeyCopy = {
  question_id: number;
  page_id: number;
  page_title: string;
  page_status: string;
  answers_recorded: number;
  /** Already has the new key: nothing to apply. */
  aligned: boolean;
  blocked: KeyCopyBlock | null;
};

export type KeyChangeKind = "correcao_cadastro" | "retificacao_inep";

/**
 * The editor's confirmation for one key change or annulment. The reason is required for every one (Karina
 * 2026-12-11); the mode/kind matter only for an answered key change. Sent keyed by `keyDecisionKey`.
 */
export type KeyDecision =
  | { mode: "same"; kind?: KeyChangeKind; reason: string }
  | { mode: "new"; reason: string };

/** content_draft_publish reads a key change's decision under the question id and an annulment's under "a<id>". */
export function keyDecisionKey(c: Pick<KeyChange, "change" | "question_id">): string {
  return c.change === "annulment" ? `a${c.question_id}` : String(c.question_id);
}

/**
 * The positions (letters) whose letter written in the alternative's text ("(B) …") is not the letter shown — the
 * same rule as quiz_answer_letter_mismatches, which refuses the publication (Karina 2026-12-11).
 */
export function letterMismatches(answers: { text: string }[]): string[] {
  const out: string[] = [];
  answers.forEach((a, i) => {
    const plain = (a.text ?? "").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/^\s+/, "");
    const m = plain.match(/^\(([A-J])\)/);
    const shown = String.fromCharCode(65 + i);
    if (m && m[1] !== shown) out.push(shown);
  });
  return out;
}

// ── Protected audio (Etapa 4, Karina 2026-12-11/12) ───────────────────────────────────────────────────────────

/** The private Supabase Storage bucket that keeps an audio until it is published. */
export const DRAFT_AUDIO_BUCKET = "audio-rascunho";
/**
 * A draft lesson's audio_url that names a protected file instead of a public address. It never reaches a published
 * lesson: the publication copies the file to the CDN first, and a database trigger refuses the value in lessons.
 */
export const DRAFT_AUDIO_PREFIX = "rascunho-audio:";

export function isDraftAudioRef(url: string | null | undefined): boolean {
  return !!url && url.startsWith(DRAFT_AUDIO_PREFIX);
}

/** The bucket path a draft audio reference names (null for any other address). */
export function draftAudioPath(url: string | null | undefined): string | null {
  if (!isDraftAudioRef(url)) return null;
  const path = (url as string).slice(DRAFT_AUDIO_PREFIX.length);
  // Only the paths the upload creates: "<folder>/<time>-<uuid>-<name>", no "..", no leading slash.
  return /^[a-z0-9-]+(\/[a-z0-9-]+)*\/\d+-[0-9a-f]{32}-[a-z0-9-]+\.[a-z0-9]{1,5}$/.test(path) ? path : null;
}

/** An AudioCard's new audio waiting for "Publicar áudio" (signed address to listen to it, one hour). */
export type PendingAudio = { filename: string; uploadedAt: string; url: string | null };
/** A change of a lesson's published audio (lesson_audio_history). `newUrl` is null only for "reversao_sem_audio": the
 *  AudioCard went back to no published audio when an import was reverted; `previousUrl` is then the audio taken away,
 *  still on the CDN and restorable. */
export type AudioHistoryEntry = {
  id: number;
  previousUrl: string | null;
  newUrl: string | null;
  source: "audio_pendente" | "restauracao" | "reversao_sem_audio";
  changedAt: string;
};

/** The addresses a lesson had before (its audio history, newest first), without the one in use now. A row without a
 *  new address ("reversao_sem_audio") only contributes the audio it took away — which stays restorable. */
export function earlierAddresses(history: AudioHistoryEntry[], currentUrl: string | null): string[] {
  return [...new Set(history.flatMap((h) => [h.previousUrl, h.newUrl]).filter((u): u is string => !!u && u !== currentUrl))];
}

/** Ids for lessons that exist only in the draft, so the preview can address them (?s=) without a real row. */
export function previewLessonId(lesson: DraftLesson, index: number): number {
  return lesson.id ?? -(index + 1);
}

export type SaveDraftResult =
  | { ok: true; revision: number; savedAt: string }
  | { ok: false; error: "DRAFT_CHANGED" | "NOT_ELIGIBLE" | "NOT_FOUND" | "FAILED"; revision?: number };

export type PublishDraftResult =
  | { ok: true; version: number; retired: number[]; retiredCards?: number[] }
  | { ok: false; error: "NO_DRAFT" | "DRAFT_CHANGED" | "SLUG_TAKEN" | "INVALID" | "INVALID_QUESTION" | "KEY_CHANGE_OFFICIAL_SAME_RECORD" | "FAILED"; revision?: number; position?: number }
  | { ok: false; error: "LETTER_MISMATCH"; position: number; letters: string[] }
  | { ok: false; error: "OFFICIAL_ALTERNATIVES"; position: number }
  | { ok: false; error: "KEY_CHANGE_UNCONFIRMED"; keyChanges: KeyChange[] }
  | { ok: false; error: "KEY_COPIES_BLOCKED"; blocked: { question_id: number; page_id: number; page_title: string; reason: KeyCopyBlock }[] }
  | { ok: false; error: "BASE_CHANGED"; changes: SnapshotChange[]; live: ContentSnapshot }
  // Flashcards decks (Etapa 4)
  | { ok: false; error: "FREE_DECK_CARD"; freePositions: number[] }
  | { ok: false; error: "INVALID_GROUP" | "INVALID_CARD"; position: number }
  | { ok: false; error: "GROUP_REMOVED" };

export type DiscardDraftResult = { ok: true } | { ok: false; error: "DRAFT_CHANGED" | "FAILED"; revision?: number };
