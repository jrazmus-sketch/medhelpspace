"use server";

// Protected audio (preview Etapa 4, Karina 2026-12-11/12). Every result is RETURNED, never thrown (thrown Server
// Action messages are redacted in production). Content administrators only.
//  - Draft pages (MedVoice and the other lesson pages): a new audio goes to the private bucket and the draft names it
//    `rascunho-audio:<path>`; the editor and the preview play it through a signed address; publishing the draft
//    copies it to the CDN (publishContentDraft).
//  - AudioCards (no draft: their text comes from the Flashcards): a new audio waits in lesson_audio_pending until
//    "Publicar áudio"; the earlier recordings stay on the CDN and can be restored (lesson_audio_history).

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { DRAFT_AUDIO_PREFIX, draftAudioPath, isDraftEligible, type PendingAudio } from "@/lib/content-drafts/shared";
import {
  deleteCdnCopy,
  promoteProtectedAudio,
  removeProtectedAudio,
  signedProtectedAudioUrl,
  storeProtectedAudio,
  validateAudioFile,
  type AudioUploadError,
} from "@/lib/content-drafts/draft-audio-server";

const CONTENT_ROLES = ["super_admin", "content_admin"];

async function requireContentEditor(): Promise<{ userId: string } | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !CONTENT_ROLES.includes(profile.role as string)) return null;
  return { userId: user.id };
}

type UploadResult = { ok: true; ref: string; filename: string } | { ok: false; error: AudioUploadError | "forbidden" | "not_found" };

/** A new audio for a lesson of a page edited through a draft: stored protected; the draft names it. */
export async function uploadDraftAudio(formData: FormData): Promise<UploadResult> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "forbidden" };
  const pageId = Number(formData.get("pageId"));
  if (!Number.isInteger(pageId) || pageId <= 0) return { ok: false, error: "not_found" };
  const { data: page } = await createAdminClient().from("pages").select("id, type, track_id, slug").eq("id", pageId).maybeSingle();
  if (!page || !isDraftEligible(page as { type: string; track_id: number | null; slug: string })) return { ok: false, error: "not_found" };
  const file = formData.get("file");
  const invalid = validateAudioFile(file);
  if (invalid) return { ok: false, error: invalid };
  const stored = await storeProtectedAudio(`pagina-${pageId}`, file as File);
  if ("error" in stored) return { ok: false, error: stored.error };
  return { ok: true, ref: `${DRAFT_AUDIO_PREFIX}${stored.path}`, filename: (file as File).name };
}

/** A signed address (one hour) to play a protected audio in the editor. */
export async function getDraftAudioUrl(ref: string): Promise<{ ok: true; url: string } | { ok: false }> {
  if (!(await requireContentEditor())) return { ok: false };
  const path = draftAudioPath(ref);
  if (!path) return { ok: false };
  const url = await signedProtectedAudioUrl(path);
  return url ? { ok: true, url } : { ok: false };
}

// ── AudioCards: pending audio ────────────────────────────────────────────────────────────────────────────────────

/** A new audio for a lesson without a draft (AudioCards): kept protected until "Publicar áudio". Replaces a pending one. */
export async function uploadPendingLessonAudio(formData: FormData): Promise<{ ok: true; pending: PendingAudio } | { ok: false; error: AudioUploadError | "forbidden" | "not_found" }> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "forbidden" };
  const lessonId = Number(formData.get("lessonId"));
  if (!Number.isInteger(lessonId) || lessonId <= 0) return { ok: false, error: "not_found" };
  const admin = createAdminClient();
  const { data: lesson } = await admin.from("lessons").select("id").eq("id", lessonId).maybeSingle();
  if (!lesson) return { ok: false, error: "not_found" };
  const file = formData.get("file");
  const invalid = validateAudioFile(file);
  if (invalid) return { ok: false, error: invalid };
  const f = file as File;
  const stored = await storeProtectedAudio(`aula-${lessonId}`, f);
  if ("error" in stored) return { ok: false, error: stored.error };

  const { data: before } = await admin.from("lesson_audio_pending").select("storage_path").eq("lesson_id", lessonId).maybeSingle();
  const uploadedAt = new Date().toISOString();
  const { error } = await admin.from("lesson_audio_pending").upsert({
    lesson_id: lessonId,
    storage_path: stored.path,
    filename: f.name.slice(0, 200),
    mime: (f.type || "").slice(0, 100) || null,
    size_bytes: f.size,
    uploaded_by: editor.userId,
    uploaded_at: uploadedAt,
  });
  if (error) {
    await removeProtectedAudio([stored.path]);
    return { ok: false, error: "upload_failed" };
  }
  if (before?.storage_path && before.storage_path !== stored.path) await removeProtectedAudio([before.storage_path as string]);
  await admin.from("admin_audit_log").insert({
    actor_user_id: editor.userId,
    action: "lesson_audio_pending_uploaded",
    target_user_id: null,
    details: { lesson_id: lessonId, filename: f.name.slice(0, 200), size_bytes: f.size },
  });
  return { ok: true, pending: { filename: f.name, uploadedAt, url: await signedProtectedAudioUrl(stored.path) } };
}

/** "Publicar áudio": copies the pending audio to the CDN (new name) and points the lesson at it; history kept. */
export async function publishPendingLessonAudio(lessonId: number): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "forbidden" };
  const admin = createAdminClient();
  const { data: pend } = await admin.from("lesson_audio_pending").select("storage_path").eq("lesson_id", lessonId).maybeSingle();
  if (!pend) return { ok: false, error: "NO_PENDING" };
  const { data: lesson } = await admin.from("lessons").select("id, page:pages(slug)").eq("id", lessonId).maybeSingle();
  const pageRel = (lesson as { page?: { slug: string } | { slug: string }[] | null } | null)?.page;
  const slug = (Array.isArray(pageRel) ? pageRel[0]?.slug : pageRel?.slug) ?? "audiocards";
  const copy = await promoteProtectedAudio(pend.storage_path as string, slug);
  if ("error" in copy) return { ok: false, error: copy.error };
  const { data, error } = await admin.rpc("lesson_audio_pending_publish", { p_lesson_id: lessonId, p_new_url: copy.url, p_user: editor.userId });
  const res = data as { ok: boolean; error?: string; storage_path?: string; previous_url?: string | null } | null;
  if (error || !res?.ok) {
    await deleteCdnCopy(copy.remotePath);
    return { ok: false, error: res?.error ?? "FAILED" };
  }
  await removeProtectedAudio([pend.storage_path as string]);
  await admin.from("admin_audit_log").insert({
    actor_user_id: editor.userId,
    action: "lesson_audio_published",
    target_user_id: null,
    details: { lesson_id: lessonId, new_url: copy.url, previous_url: res.previous_url ?? null },
  });
  revalidatePath("/admin/pages");
  return { ok: true, url: copy.url };
}

/** "Descartar": the pending audio goes; the published one never changed. */
export async function discardPendingLessonAudio(lessonId: number): Promise<{ ok: boolean }> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false };
  const admin = createAdminClient();
  const { data: pend } = await admin.from("lesson_audio_pending").delete().eq("lesson_id", lessonId).select("storage_path");
  const paths = (pend ?? []).map((p) => p.storage_path as string);
  await removeProtectedAudio(paths);
  if (paths.length) {
    await admin.from("admin_audit_log").insert({
      actor_user_id: editor.userId,
      action: "lesson_audio_pending_discarded",
      target_user_id: null,
      details: { lesson_id: lessonId },
    });
  }
  return { ok: true };
}

/** Back to an earlier recording of this lesson (only an address in its history). */
export async function restoreLessonAudio(lessonId: number, url: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "forbidden" };
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("lesson_audio_restore", { p_lesson_id: lessonId, p_url: url, p_user: editor.userId });
  const res = data as { ok: boolean; error?: string; previous_url?: string | null } | null;
  if (error || !res?.ok) return { ok: false, error: res?.error ?? "FAILED" };
  await admin.from("admin_audit_log").insert({
    actor_user_id: editor.userId,
    action: "lesson_audio_restored",
    target_user_id: null,
    details: { lesson_id: lessonId, url, previous_url: res.previous_url ?? null },
  });
  revalidatePath("/admin/pages");
  return { ok: true };
}
