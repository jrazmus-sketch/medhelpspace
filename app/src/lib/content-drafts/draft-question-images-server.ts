import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { bunnyConfig, deleteCdnCopy } from "./draft-audio-server";
import { cdnTargetAllowed } from "@/lib/memorecards-drafts-shared";
import type { DraftPayload } from "./shared";
import {
  MAX_QUESTION_IMAGE_BYTES,
  QUESTION_IMAGE_BUCKET,
  QUESTION_IMAGE_CONTENT_TYPE_BY_EXT,
  buildDraftImageRef,
  draftImageRefPageId,
  draftImageRefPath,
  draftQuestionImagePath,
  draftQuestionImagePathsOf,
  draftQuestionImageRefsOf,
  isAllowedQuestionImageMime,
  mapDraftQuestionImageRefs,
  payloadHasStrayDraftImageRef,
  publishedQuestionImagePath,
  questionImageExtension,
  sniffQuestionImageMime,
  type QuestionImageError,
  type QuestionImageMime,
} from "./draft-question-images-shared";

// Protected storage for the images of official questions not yet published (importação I1 — Karina 2026-12-11/13).
// Same model as the protected audio (draft-audio-server.ts) and the MemoreCards images (memorecards-drafts-server.ts):
//  - A new image (the figure of the stem, or a figure inside the comment) is uploaded to the PRIVATE Supabase Storage
//    bucket `questoes-rascunho`: nobody can open it without a signed address, which only content administrators get
//    (the editor and the preview, for one hour). The draft names it `rascunho-imagem:questoes-rascunho/<path>`.
//  - Only at publication is it copied to the CDN (Bunny) under a NEW unguessable name (images/questoes/<slug>/<uuid>.<ext>),
//    checked byte for byte, and the draft is rewritten to the public address; a published file is never overwritten.
//  - A database trigger (quiz_questions_refuse_draft_image_ref) refuses the reference in quiz_questions whatever writes it,
//    so a student page can never be handed a draft reference.
// The storage zone is read from BUNNY_STORAGE_ENDPOINT / BUNNY_STORAGE_PASSWORD / BUNNY_CDN_BASE: the test environment
// points them at scripts/armazenamento-teste-audio.js, and a local database refuses a remote zone (cdnTargetAllowed),
// so a test never writes to the production zone.

const SIGNED_URL_SECONDS = 60 * 60;
const uuid32 = () => globalThis.crypto.randomUUID().replace(/-/g, "");

// ── a new image ─────────────────────────────────────────────────────────────────────────────────────────────────

export type QuestionImageUpload = {
  bytes: Uint8Array;
  /** The type the source declared (a docx part's content type, a File's type). May be empty; "image/jpg" is read as JPEG. */
  mime?: string | null;
  filename: string;
};

export type StoredQuestionImage =
  | { ok: true; ref: string; path: string; mime: QuestionImageMime; size: number }
  | { ok: false; error: QuestionImageError };

/**
 * Stores a new image in the private bucket and returns the reference the draft must carry (never a public address).
 * The real type is read from the first bytes: a declared type that disagrees, an unknown format, an empty file or one
 * over 10 MB is refused and nothing is stored. Files are always new (a name with time + uuid): nothing is overwritten.
 */
export async function storeDraftQuestionImage(pageId: number, upload: QuestionImageUpload): Promise<StoredQuestionImage> {
  if (!Number.isInteger(pageId) || pageId <= 0) return { ok: false, error: "bad_page" };
  if (!upload.bytes || upload.bytes.length === 0) return { ok: false, error: "empty_file" };
  if (upload.bytes.length > MAX_QUESTION_IMAGE_BYTES) return { ok: false, error: "too_large" };
  const real = sniffQuestionImageMime(upload.bytes);
  if (!real) return { ok: false, error: "bad_mime" };
  const declared = (upload.mime ?? "").toLowerCase().trim().replace(/^image\/jpg$/, "image/jpeg");
  if (declared && (!isAllowedQuestionImageMime(declared) || declared !== real)) return { ok: false, error: "bad_mime" };

  const path = draftQuestionImagePath(pageId, upload.filename || "figura", real, Date.now(), globalThis.crypto.randomUUID());
  const { error } = await createAdminClient()
    .storage.from(QUESTION_IMAGE_BUCKET)
    .upload(path, Buffer.from(upload.bytes), { contentType: real, upsert: false });
  if (error) {
    console.error("[storeDraftQuestionImage]", error.message);
    return { ok: false, error: "upload_failed" };
  }
  return { ok: true, ref: buildDraftImageRef(path), path, mime: real, size: upload.bytes.length };
}

/** Removes protected images by bucket path (a discarded draft, or a publication that succeeded). */
export async function removeDraftQuestionImages(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const { error } = await createAdminClient().storage.from(QUESTION_IMAGE_BUCKET).remove(paths);
  if (error) console.error("[removeDraftQuestionImages]", error.message);
}

// ── signed addresses (administrators only) ──────────────────────────────────────────────────────────────────────

/** Signed addresses (one hour) by bucket path — for content administrators only (checked by the caller). */
export async function signedDraftQuestionImageUrls(paths: string[]): Promise<Record<string, string>> {
  if (paths.length === 0) return {};
  const { data, error } = await createAdminClient().storage.from(QUESTION_IMAGE_BUCKET).createSignedUrls(paths, SIGNED_URL_SECONDS);
  if (error || !data) {
    console.error("[signedDraftQuestionImageUrls]", error?.message);
    return {};
  }
  const out: Record<string, string> = {};
  for (const r of data) if (r.path && r.signedUrl) out[r.path] = r.signedUrl;
  return out;
}

/**
 * The payload with every protected image reference in its questions replaced by a signed address valid for one hour —
 * for the admin preview, the Editor completo and the quick-edit overlay ONLY (the caller has checked the role). A
 * reference that cannot be signed stays a reference (never a wrong address, never a lost image). The result is never
 * saved back as it is: the draft's write functions turn signed addresses back into references (unsignDraftQuestionImages).
 */
export async function withSignedDraftQuestionImages(payload: DraftPayload): Promise<DraftPayload> {
  const paths = draftQuestionImagePathsOf(payload);
  if (paths.length === 0) return payload;
  const signed = await signedDraftQuestionImageUrls(paths);
  return mapDraftQuestionImageRefs(payload, (ref) => {
    const path = draftImageRefPath(ref);
    return path ? (signed[path] ?? null) : null;
  });
}

// ── publication ─────────────────────────────────────────────────────────────────────────────────────────────────

/** One image copied to the CDN at publication. */
export type PromotedQuestionImage = {
  /** The draft reference it replaced. */
  ref: string;
  /** Its path in the private bucket. */
  path: string;
  /** The public address now written in the draft. */
  url: string;
  /** Its path on the storage zone / CDN. */
  remotePath: string;
  bytes: number;
};

export type DraftQuestionImagePromotion =
  | { ok: true; promoted: PromotedQuestionImage[]; revert: () => Promise<void>; cleanup: () => Promise<void> }
  | { ok: false; error: "DRAFT_CHANGED" | "NO_DRAFT" | "FAILED" };

async function sameBytesOnZone(cfg: NonNullable<ReturnType<typeof bunnyConfig>>, remotePath: string, expected: Buffer): Promise<boolean> {
  // The storage API itself (with the access key), not the CDN: no cache, no propagation delay, the file just written.
  const res = await fetch(`${cfg.endpoint}/${remotePath}`, { headers: { AccessKey: cfg.accessKey } }).catch(() => null);
  if (!res || !res.ok) return false;
  return expected.equals(Buffer.from(await res.arrayBuffer()));
}

/**
 * Before a draft page is published: every protected image its questions name is copied to the CDN under a NEW name
 * (images/questoes/<page slug>/<uuid>.<ext>), checked byte for byte, and the draft is rewritten (same revision) to
 * point at the copies, so the publication writes public addresses only. If the publication then fails, `revert` puts
 * the draft back and deletes the copies; once it succeeds, `cleanup` removes the private files. When it fails here,
 * nothing is published and every copy already made is deleted.
 *
 * Refused (FAILED, nothing copied): a reference to a file of ANOTHER page (its private file would be deleted from under
 * that page's draft), a malformed reference, a storage zone that is not configured, or a local database pointed at a
 * remote zone. A draft without protected images passes through untouched and needs no storage zone.
 */
export async function promoteDraftQuestionImages(pageId: number, pageSlug: string, revision: number): Promise<DraftQuestionImagePromotion> {
  const admin = createAdminClient();
  const { data: d } = await admin.from("content_drafts").select("payload, revision").eq("page_id", pageId).maybeSingle();
  if (!d) return { ok: false, error: "NO_DRAFT" };
  if ((d.revision as number) !== revision) return { ok: false, error: "DRAFT_CHANGED" };
  const original = d.payload as DraftPayload;
  const noop = async () => undefined;

  // A reference that is not well formed could never be promoted, and the database refuses it in a published question.
  if (payloadHasStrayDraftImageRef(original)) {
    console.error("[promoteDraftQuestionImages] malformed draft image reference in page", pageId);
    return { ok: false, error: "FAILED" };
  }
  const refs = draftQuestionImageRefsOf(original);
  if (refs.length === 0) return { ok: true, promoted: [], revert: noop, cleanup: noop };

  if (refs.some((r) => draftImageRefPageId(r) !== pageId)) {
    console.error("[promoteDraftQuestionImages] a reference names an image of another page, page", pageId);
    return { ok: false, error: "FAILED" };
  }
  const cfg = bunnyConfig();
  if (!cfg || !cdnTargetAllowed(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.BUNNY_STORAGE_ENDPOINT)) {
    console.error("[promoteDraftQuestionImages] storage zone not configured or not allowed for this database");
    return { ok: false, error: "FAILED" };
  }

  const copies = new Map<string, PromotedQuestionImage>();
  const dropCopies = async () => {
    for (const c of copies.values()) await deleteCdnCopy(c.remotePath);
  };
  for (const ref of refs) {
    const path = draftImageRefPath(ref) as string;
    const { data, error } = await admin.storage.from(QUESTION_IMAGE_BUCKET).download(path);
    if (error || !data) {
      console.error("[promoteDraftQuestionImages] download", path, error?.message);
      await dropCopies();
      return { ok: false, error: "FAILED" };
    }
    const bytes = Buffer.from(await data.arrayBuffer());
    // The file is checked again here: whatever is in the bucket, only a real image of an allowed type reaches the CDN.
    const mime = sniffQuestionImageMime(bytes);
    if (!mime || bytes.length === 0 || bytes.length > MAX_QUESTION_IMAGE_BYTES) {
      console.error("[promoteDraftQuestionImages] not an acceptable image", path);
      await dropCopies();
      return { ok: false, error: "FAILED" };
    }
    const ext = questionImageExtension(mime);
    const remotePath = publishedQuestionImagePath(pageSlug, uuid32(), ext, original.questions ? undefined : "images/resumos/importacao");
    const res = await fetch(`${cfg.endpoint}/${remotePath}`, {
      method: "PUT",
      headers: { AccessKey: cfg.accessKey, "Content-Type": QUESTION_IMAGE_CONTENT_TYPE_BY_EXT[ext] },
      body: bytes,
    }).catch(() => null);
    if (!res || !res.ok) {
      console.error(`[promoteDraftQuestionImages] CDN PUT ${res?.status ?? "network error"}`);
      // a failed PUT may still have left a partial file: remove it too
      await deleteCdnCopy(remotePath);
      await dropCopies();
      return { ok: false, error: "FAILED" };
    }
    copies.set(ref, { ref, path, url: `${cfg.cdn}/${remotePath}`, remotePath, bytes: bytes.length });
    if (!(await sameBytesOnZone(cfg, remotePath, bytes))) {
      console.error("[promoteDraftQuestionImages] the copy on the zone does not match the file", remotePath);
      await dropCopies();
      return { ok: false, error: "FAILED" };
    }
  }

  const rewritten = mapDraftQuestionImageRefs(original, (ref) => copies.get(ref)?.url ?? null);
  const { data: upd } = await admin
    .from("content_drafts")
    .update({ payload: rewritten })
    .eq("page_id", pageId)
    .eq("revision", revision)
    .select("page_id");
  if (!upd || upd.length === 0) {
    await dropCopies();
    return { ok: false, error: "DRAFT_CHANGED" };
  }
  return {
    ok: true,
    promoted: [...copies.values()],
    revert: async () => {
      const { error } = await admin.from("content_drafts").update({ payload: original }).eq("page_id", pageId).eq("revision", revision);
      // When the draft could not be put back it still names the copies: keep them (a dangling address is worse).
      if (error) {
        console.error("[promoteDraftQuestionImages] revert failed, copies kept", error.message);
        return;
      }
      await dropCopies();
    },
    cleanup: async () => removeDraftQuestionImages([...copies.values()].map((c) => c.path)),
  };
}
