// Protected images of official questions (importação I1 — Karina 2026-12-11/13). Pure helpers shared by the server
// storage layer (draft-question-images-server.ts), the importer and the tests. No server imports here, so the node test
// runner can load it.
//
// A question image that is not published yet lives in the PRIVATE bucket `questoes-rascunho`. The draft names it with a
// reference that is not an address anyone can open:
//
//     rascunho-imagem:questoes-rascunho/pagina-<pageId>/<time>-<uuid32hex>-<name>.<ext>
//
// used as the whole `media_url` of a draft question (the figure of the stem) and as the `src` of an <img> inside the
// question text, an alternative, a feedback or the explanation_html (a figure inside the comment). It never reaches a
// published question: the publication copies the file to the CDN under a NEW unguessable name and rewrites the draft to
// the public address first, and a database trigger (quiz_questions_refuse_draft_image_ref) refuses the reference in
// quiz_questions whatever writes it. The editor and the preview see the image through a signed address (one hour).

import type { DraftPayload, DraftQuestion } from "./shared";

/** The private Supabase Storage bucket that keeps a question image until its draft is published. */
export const QUESTION_IMAGE_BUCKET = "questoes-rascunho";
/** The scheme of a draft image reference. The schema patch's trigger looks for the same text (case-insensitive). */
export const DRAFT_IMAGE_REF_PREFIX = "rascunho-imagem:";
/** Same limit as the bucket (10 MB, like MemoreCards). */
export const MAX_QUESTION_IMAGE_BYTES = 10 * 1024 * 1024;
/** The formats the importer accepts (ALLOWED_IMAGE_TYPES in lib/import/questoes-oficiais.ts) and the bucket stores. */
export const ALLOWED_QUESTION_IMAGE_MIME = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type QuestionImageMime = (typeof ALLOWED_QUESTION_IMAGE_MIME)[number];
/** The folder of the public copies on the CDN: images/questoes/<page slug>/<uuid32hex>.<ext>. */
export const QUESTION_IMAGE_CDN_FOLDER = "images/questoes";

export type QuestionImageError = "no_file" | "empty_file" | "too_large" | "bad_mime" | "bad_page" | "upload_failed";

// ── files ───────────────────────────────────────────────────────────────────────────────────────────────────────

type Ext = "png" | "jpg" | "gif" | "webp";
const EXT_BY_MIME: Record<QuestionImageMime, Ext> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
export const QUESTION_IMAGE_CONTENT_TYPE_BY_EXT: Record<string, QuestionImageMime> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export function isAllowedQuestionImageMime(mime: string): mime is QuestionImageMime {
  return (ALLOWED_QUESTION_IMAGE_MIME as readonly string[]).includes(mime);
}

export function questionImageExtension(mime: QuestionImageMime): Ext {
  return EXT_BY_MIME[mime];
}

/** What the file really is, from its first bytes (the declared type is never trusted). */
export function sniffQuestionImageMime(bytes: Uint8Array): QuestionImageMime | null {
  const at = (i: number) => bytes[i];
  if (bytes.length >= 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47 && at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a) {
    return "image/png";
  }
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  const tag = (from: number, n: number) => String.fromCharCode(...Array.from(bytes.slice(from, from + n)));
  if (bytes.length >= 6 && (tag(0, 6) === "GIF87a" || tag(0, 6) === "GIF89a")) return "image/gif";
  if (bytes.length >= 12 && tag(0, 4) === "RIFF" && tag(8, 4) === "WEBP") return "image/webp";
  return null;
}

/** "Figura 1 (Final).PNG" → "figura-1-final" — the readable part of a stored file name (extension added by the caller). */
export function sanitizeQuestionImageStem(name: string): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return (
    stem
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/g, "") || "figura"
  );
}

/** The private bucket path of a new image: pagina-<page>/<time>-<uuid32hex>-<name>.<ext>. */
export function draftQuestionImagePath(pageId: number, filename: string, mime: QuestionImageMime, now: number, uuid: string): string {
  return `pagina-${pageId}/${now}-${uuid.replace(/-/g, "")}-${sanitizeQuestionImageStem(filename)}.${questionImageExtension(mime)}`;
}

// ── references ──────────────────────────────────────────────────────────────────────────────────────────────────

const PATH_SOURCE = "pagina-(\\d{1,12})\\/\\d{10,16}-[0-9a-f]{32}-[a-z0-9-]{1,60}\\.(?:png|jpg|gif|webp)";
const PATH_RE = new RegExp(`^${PATH_SOURCE}$`);
// A reference inside a text (HTML): exactly the shape the upload creates, not followed by more name characters.
const REF_SOURCE = `${DRAFT_IMAGE_REF_PREFIX}${QUESTION_IMAGE_BUCKET}\\/${PATH_SOURCE}(?![A-Za-z0-9_-])`;
// A signed address of one of our protected images (what the editor and the preview are given instead of a reference).
const SIGNED_SOURCE =
  `https?:\\/\\/[^\\s"'<>()]*\\/storage\\/v1\\/object\\/sign\\/${QUESTION_IMAGE_BUCKET}\\/(${PATH_SOURCE})` +
  "\\?token=[A-Za-z0-9._~%+=-]+(?:(?:&amp;|&)[A-Za-z0-9_.~%=-]+)*";

/** The reference a draft uses for a file stored at `path` of the private bucket. */
export function buildDraftImageRef(path: string): string {
  return `${DRAFT_IMAGE_REF_PREFIX}${QUESTION_IMAGE_BUCKET}/${path}`;
}

/** True when the value is (or starts like) a draft image reference — it is NOT an address anyone can open. */
export function isDraftImageRef(v: string | null | undefined): boolean {
  return !!v && v.toLowerCase().startsWith(DRAFT_IMAGE_REF_PREFIX);
}

/**
 * The bucket path a draft image reference names; null for anything else (another bucket, `..`, a stray suffix, an
 * ordinary address). Only the paths the upload creates are accepted.
 */
export function draftImageRefPath(ref: string | null | undefined): string | null {
  if (!ref || !ref.startsWith(`${DRAFT_IMAGE_REF_PREFIX}${QUESTION_IMAGE_BUCKET}/`)) return null;
  const path = ref.slice(DRAFT_IMAGE_REF_PREFIX.length + QUESTION_IMAGE_BUCKET.length + 1);
  return PATH_RE.test(path) ? path : null;
}

/** The page a draft image reference was stored for (its path starts with pagina-<id>/); null for an invalid reference. */
export function draftImageRefPageId(ref: string | null | undefined): number | null {
  const path = draftImageRefPath(ref);
  if (!path) return null;
  const m = PATH_RE.exec(path);
  return m ? Number(m[1]) : null;
}

/** Every well-formed draft image reference inside a text (an HTML string, or a media_url), in order, with repeats. */
export function draftImageRefsInText(text: string | null | undefined): string[] {
  if (!text) return [];
  return text.match(new RegExp(REF_SOURCE, "g")) ?? [];
}

/**
 * The text with each well-formed reference replaced by what `fn` returns for it. A null / undefined answer keeps the
 * reference as it is (never a wrong address, never a lost image).
 */
export function mapDraftImageRefsInText(text: string, fn: (ref: string) => string | null | undefined): string {
  return text.replace(new RegExp(REF_SOURCE, "g"), (ref) => fn(ref) ?? ref);
}

/** True when the text names a draft image in a way that is not a well-formed reference (it could never be promoted). */
export function hasStrayDraftImageRef(text: string | null | undefined): boolean {
  if (!text) return false;
  const rest = text.replace(new RegExp(REF_SOURCE, "g"), "");
  return rest.toLowerCase().includes(DRAFT_IMAGE_REF_PREFIX);
}

// ── a payload's questions ───────────────────────────────────────────────────────────────────────────────────────

/** The text fields of a draft question that may carry an image: the figure of the stem and every HTML field. */
function questionTexts(q: DraftQuestion): string[] {
  return [q.media_url ?? "", q.question ?? "", q.explanation_html ?? "", ...(q.answers ?? []).flatMap((a) => [a.text ?? "", a.feedback ?? ""])];
}

function mapQuestion(q: DraftQuestion, fn: (text: string) => string): DraftQuestion {
  const media = q.media_url == null ? q.media_url : fn(q.media_url);
  const question = q.question == null ? q.question : fn(q.question);
  const explanation = q.explanation_html == null ? q.explanation_html : fn(q.explanation_html);
  const answers = (q.answers ?? []).map((a) => {
    const text = a.text == null ? a.text : fn(a.text);
    const feedback = a.feedback == null ? a.feedback : fn(a.feedback);
    return text === a.text && feedback === a.feedback ? a : { ...a, text, feedback };
  });
  const sameAnswers = answers.every((a, i) => a === (q.answers ?? [])[i]);
  if (media === q.media_url && question === q.question && explanation === q.explanation_html && sameAnswers) return q;
  return { ...q, media_url: media, question, explanation_html: explanation, answers: sameAnswers ? q.answers : answers };
}

function mapQuestionTexts(payload: DraftPayload, fn: (text: string) => string): DraftPayload {
  let out = payload;
  if (payload.questions) {
    const questions = payload.questions.map((q) => mapQuestion(q, fn));
    if (!questions.every((q, i) => q === payload.questions![i])) out = { ...out, questions };
  }
  // Lesson pages (importação I2, Resumos' figures): the body of a lesson may carry protected images too.
  if (payload.lessons?.some((l) => l.body_html && l.body_html.includes(DRAFT_IMAGE_REF_PREFIX) || (l.body_html && l.body_html.includes("/object/sign/")))) {
    const lessons = payload.lessons.map((l) => {
      const body = l.body_html == null ? l.body_html : fn(l.body_html);
      return body === l.body_html ? l : { ...l, body_html: body };
    });
    out = { ...out, lessons };
  }
  return out;
}

/** The distinct protected-image references a payload's questions name, in order of first appearance. */
export function draftQuestionImageRefsOf(payload: DraftPayload): string[] {
  const seen = new Set<string>();
  for (const q of payload.questions ?? []) for (const t of questionTexts(q)) for (const r of draftImageRefsInText(t)) seen.add(r);
  for (const l of payload.lessons ?? []) for (const r of draftImageRefsInText(l.body_html)) seen.add(r);
  return [...seen];
}

/** The private bucket paths a payload's questions point to (the files a discard or a publication must deal with). */
export function draftQuestionImagePathsOf(payload: DraftPayload): string[] {
  return draftQuestionImageRefsOf(payload).map((r) => draftImageRefPath(r)).filter((p): p is string => p != null);
}

/** True when some question names a draft image that is not a well-formed reference. */
export function payloadHasStrayDraftImageRef(payload: DraftPayload): boolean {
  return (payload.questions ?? []).some((q) => questionTexts(q).some(hasStrayDraftImageRef)) || (payload.lessons ?? []).some((l) => hasStrayDraftImageRef(l.body_html));
}

/**
 * A copy of the payload with every well-formed reference in its questions replaced by what `fn` returns (a null answer
 * keeps that reference). The payload is returned as it is when nothing changes.
 */
export function mapDraftQuestionImageRefs(payload: DraftPayload, fn: (ref: string) => string | null | undefined): DraftPayload {
  return mapQuestionTexts(payload, (t) => (t.includes(DRAFT_IMAGE_REF_PREFIX) ? mapDraftImageRefsInText(t, fn) : t));
}

/** A text with every signed address of a protected image turned back into its reference. */
export function unsignDraftImageText<T extends string | null | undefined>(text: T): T {
  if (!text || !text.includes("/object/sign/")) return text;
  return text.replace(new RegExp(SIGNED_SOURCE, "g"), (_m, path: string) => buildDraftImageRef(path)) as T;
}

/**
 * The reverse of signing: every signed address of a protected image (what the editor was shown) goes back to its
 * reference, so a draft SAVED from the editor or the quick edit never stores an address that expires in an hour.
 */
export function unsignDraftQuestionImages(payload: DraftPayload): DraftPayload {
  return mapQuestionTexts(payload, (t) => unsignDraftImageText(t));
}

// ── publication ─────────────────────────────────────────────────────────────────────────────────────────────────

/** "Questões — 2025.1 (Inep)" slugs: lower case letters, digits and dashes only, at most 60 characters. */
export function questionImageFolderFor(pageSlug: string): string {
  return pageSlug.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 60) || "pagina";
}

/** The CDN path of a promoted image: always a NEW unguessable name, never a path a published file already uses. */
export function publishedQuestionImagePath(pageSlug: string, uuid: string, ext: string, folder: string = QUESTION_IMAGE_CDN_FOLDER): string {
  return `${folder}/${questionImageFolderFor(pageSlug)}/${uuid.replace(/-/g, "")}.${ext}`;
}
