import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { DRAFT_AUDIO_BUCKET, DRAFT_AUDIO_PREFIX, draftAudioPath, isDraftAudioRef, type DraftPayload } from "./shared";

// Protected storage for audio not yet published (Karina 2026-12-11/12, preview Etapa 4).
//  - A new audio is uploaded to the PRIVATE Supabase Storage bucket `audio-rascunho`: nobody can open it without a
//    signed address, which only content administrators get (the editor and the preview, for one hour).
//  - Only at publication is it copied to the CDN (Bunny), under a new file name; the published file is never
//    overwritten, so the previous recording stays available (lesson_audio_history keeps its address).
// The Bunny zone is read from BUNNY_STORAGE_ENDPOINT / BUNNY_STORAGE_PASSWORD / BUNNY_CDN_BASE: the test environment
// points them at scripts/armazenamento-teste-audio.js, so a test never writes to the production zone.

export const MAX_AUDIO_BYTES = 100 * 1024 * 1024; // 100 MB — matches next.config bodySizeLimit
export const ALLOWED_AUDIO_MIME = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/x-m4a",
  "audio/aac",
  "audio/wav",
  "audio/x-wav",
  "audio/ogg",
  "audio/webm",
]);
const SIGNED_URL_SECONDS = 60 * 60;

export type AudioUploadError = "no_file" | "empty_file" | "too_large" | "bad_mime" | "upload_failed" | "bunny_not_configured";

export function sanitizeAudioFilename(name: string): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "mp3";
  const cleanStem =
    stem
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "audio";
  const cleanExt = ext.replace(/[^a-z0-9]/g, "").slice(0, 5) || "mp3";
  return `${cleanStem}.${cleanExt}`;
}

export function validateAudioFile(file: unknown): AudioUploadError | null {
  if (!(file instanceof File)) return "no_file";
  if (file.size === 0) return "empty_file";
  if (file.size > MAX_AUDIO_BYTES) return "too_large";
  const mime = (file.type || "").toLowerCase();
  if (mime && !ALLOWED_AUDIO_MIME.has(mime)) return "bad_mime";
  return null;
}

const uniqueName = (filename: string) =>
  `${Date.now()}-${globalThis.crypto.randomUUID().replace(/-/g, "")}-${sanitizeAudioFilename(filename)}`;

/** Stores a new audio in the private bucket. Returns its path (under `<folder>/`), never a public address. */
export async function storeProtectedAudio(folder: string, file: File): Promise<{ path: string } | { error: AudioUploadError }> {
  const path = `${folder.replace(/[^a-z0-9/-]/gi, "")}/${uniqueName(file.name || "audio.mp3")}`;
  const { error } = await createAdminClient()
    .storage.from(DRAFT_AUDIO_BUCKET)
    .upload(path, Buffer.from(await file.arrayBuffer()), {
      contentType: (file.type || "application/octet-stream").toLowerCase(),
      upsert: false,
    });
  if (error) {
    console.error("[storeProtectedAudio]", error.message);
    return { error: "upload_failed" };
  }
  return { path };
}

/** A signed address (one hour) for a protected audio — for content administrators only (checked by the caller). */
export async function signedProtectedAudioUrl(path: string): Promise<string | null> {
  const { data, error } = await createAdminClient().storage.from(DRAFT_AUDIO_BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS);
  if (error || !data) return null;
  return data.signedUrl;
}

export async function removeProtectedAudio(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const { error } = await createAdminClient().storage.from(DRAFT_AUDIO_BUCKET).remove(paths);
  if (error) console.error("[removeProtectedAudio]", error.message);
}

export function bunnyConfig() {
  const endpoint = process.env.BUNNY_STORAGE_ENDPOINT;
  const accessKey = process.env.BUNNY_STORAGE_PASSWORD || process.env.BUNNY_API_KEY;
  const cdn = (process.env.BUNNY_CDN_BASE || "https://medhelpspace.b-cdn.net").replace(/\/$/, "");
  return endpoint && accessKey ? { endpoint: endpoint.replace(/\/$/, ""), accessKey, cdn } : null;
}

/**
 * Copies a protected audio to the CDN under a NEW name (admin-audio/<page slug>/…) and returns its public address.
 * The protected file is left in place: the caller removes it once the publication has succeeded.
 */
export async function promoteProtectedAudio(
  path: string,
  pageSlug: string,
): Promise<{ url: string; remotePath: string } | { error: AudioUploadError }> {
  const cfg = bunnyConfig();
  if (!cfg) return { error: "bunny_not_configured" };
  const { data, error } = await createAdminClient().storage.from(DRAFT_AUDIO_BUCKET).download(path);
  if (error || !data) {
    console.error("[promoteProtectedAudio] download", path, error?.message);
    return { error: "upload_failed" };
  }
  const slug = pageSlug.toLowerCase().replace(/[^a-z0-9-]/g, "") || "pagina";
  const original = path.split("/").pop() ?? "audio.mp3";
  // The stored name is "<time>-<uuid>-<name>": keep the readable part, give it a fresh unguessable prefix.
  const readable = original.replace(/^\d+-[0-9a-f]{32}-/, "");
  const remotePath = `admin-audio/${slug}/${uniqueName(readable)}`;
  const res = await fetch(`${cfg.endpoint}/${remotePath}`, {
    method: "PUT",
    headers: { AccessKey: cfg.accessKey, "Content-Type": data.type || "application/octet-stream" },
    body: Buffer.from(await data.arrayBuffer()),
  });
  if (!res.ok) {
    console.error(`[promoteProtectedAudio] Bunny PUT ${res.status}`);
    return { error: "upload_failed" };
  }
  return { url: `${cfg.cdn}/${remotePath}`, remotePath };
}

/** Removes a CDN copy made for a publication that then failed (it was never linked from a published page). */
export async function deleteCdnCopy(remotePath: string): Promise<void> {
  const cfg = bunnyConfig();
  if (!cfg) return;
  await fetch(`${cfg.endpoint}/${remotePath}`, { method: "DELETE", headers: { AccessKey: cfg.accessKey } }).catch(() => undefined);
}

/** The draft audio paths a payload's lessons point to. */
export function draftAudioPathsOf(lessons: { audio_url: string | null }[]): string[] {
  return lessons.map((l) => draftAudioPath(l.audio_url)).filter((p): p is string => p != null);
}

/** The draft's lessons with every protected audio replaced by a signed address — for the preview only. */
export async function withSignedDraftAudio(payload: DraftPayload): Promise<DraftPayload> {
  if (!payload.lessons.some((l) => isDraftAudioRef(l.audio_url))) return payload;
  const lessons = await Promise.all(
    payload.lessons.map(async (l) => {
      if (!isDraftAudioRef(l.audio_url)) return l;
      const path = draftAudioPath(l.audio_url);
      return { ...l, audio_url: path ? await signedProtectedAudioUrl(path) : null };
    }),
  );
  return { ...payload, lessons };
}

export type DraftAudioPromotion =
  | { ok: true; revert: () => Promise<void>; cleanup: () => Promise<void> }
  | { ok: false; error: "DRAFT_CHANGED" | "NO_DRAFT" | "FAILED" };

/**
 * Before a draft page is published: every protected audio its lessons name is copied to the CDN and the draft is
 * rewritten (same revision) to point at the copies, so the publication writes public addresses only. If the
 * publication then fails, `revert` puts the draft back and deletes the copies; once it succeeds, `cleanup` removes
 * the private files.
 */
export async function promoteDraftAudio(pageId: number, pageSlug: string, revision: number): Promise<DraftAudioPromotion> {
  const admin = createAdminClient();
  const { data: d } = await admin.from("content_drafts").select("payload, revision").eq("page_id", pageId).maybeSingle();
  if (!d) return { ok: false, error: "NO_DRAFT" };
  if ((d.revision as number) !== revision) return { ok: false, error: "DRAFT_CHANGED" };
  const original = d.payload as DraftPayload;
  const refs = (original.lessons ?? []).filter((l) => isDraftAudioRef(l.audio_url));
  const noop = async () => undefined;
  if (refs.length === 0) return { ok: true, revert: noop, cleanup: noop };

  const copies = new Map<string, { url: string; remotePath: string }>();
  const dropCopies = async () => {
    for (const c of copies.values()) await deleteCdnCopy(c.remotePath);
  };
  for (const l of refs) {
    const path = draftAudioPath(l.audio_url);
    if (!path) {
      await dropCopies();
      return { ok: false, error: "FAILED" };
    }
    if (copies.has(path)) continue;
    const copy = await promoteProtectedAudio(path, pageSlug);
    if ("error" in copy) {
      await dropCopies();
      return { ok: false, error: "FAILED" };
    }
    copies.set(path, copy);
  }
  const rewritten: DraftPayload = {
    ...original,
    lessons: original.lessons.map((l) => {
      const path = draftAudioPath(l.audio_url);
      return path ? { ...l, audio_url: copies.get(path)!.url } : l;
    }),
  };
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
    revert: async () => {
      await admin.from("content_drafts").update({ payload: original }).eq("page_id", pageId).eq("revision", revision);
      await dropCopies();
    },
    cleanup: async () => removeProtectedAudio([...copies.keys()]),
  };
}

export { DRAFT_AUDIO_PREFIX };
