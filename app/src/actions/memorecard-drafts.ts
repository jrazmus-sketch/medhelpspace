"use server";

// MemoreCards drafts (Karina 2026-12-12, preview Etapa 7). Content administrators only. Every result is RETURNED,
// never thrown (thrown Server Action messages are redacted in production).
//  - A new image goes to the private bucket `memorecards-rascunho`; the theme's draft names it; the published cards
//    never change until "Publicar e substituir" (memorecard_draft_publish: in place by position, version kept).
//  - Publishing copies every new image to the CDN under a NEW name first (the originals stay live and recoverable),
//    undoes the copies if the publication then fails, and removes the private files once it succeeded.
//  - "Restaurar" turns an earlier set of the version history into the theme's DRAFT (memorecard_version_restore_to_draft;
//    Karina 2026-12-13): nothing published changes and no version is recorded until the draft goes through "Publicar
//    e substituir". Its images are already on the CDN, so the draft keeps their public addresses; no file is touched,
//    and a publication never deletes or overwrites a file of an earlier version (new files get new names).

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { deleteCdnCopy } from "@/lib/content-drafts/draft-audio-server";
import {
  loadDraft,
  loadThemePage,
  promoteDraftImages,
  readImageUpload,
  removeDraftImages,
  signedDraftImageUrls,
  storeDraftImage,
} from "@/lib/memorecards-drafts-server";
import {
  draftPathsOf,
  isValidDimension,
  normalizeDraftCards,
  type DiscardMemorecardDraftResult,
  type MemorecardDraftCard,
  type PublishMemorecardError,
  type PublishMemorecardResult,
  type RestoreMemorecardError,
  type RestoreMemorecardResult,
  type SaveMemorecardDraftResult,
  type UploadMemorecardResult,
} from "@/lib/memorecards-drafts-shared";

const CONTENT_ROLES = ["super_admin", "content_admin"];

async function requireContentEditor(): Promise<{ userId: string } | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !CONTENT_ROLES.includes(profile.role as string)) return null;
  return { userId: user.id };
}

const isId = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;

/** A new image for a theme: stored protected; the editor adds it to the draft (saveMemorecardDraft). */
export async function uploadMemorecardDraftImage(formData: FormData): Promise<UploadMemorecardResult> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "forbidden" };
  const topicId = Number(formData.get("topicId"));
  if (!isId(topicId)) return { ok: false, error: "not_found" };
  // Measured in the browser from the loaded image; the server only checks they are whole numbers of pixels (1..32767).
  const width = Number(formData.get("width"));
  const height = Number(formData.get("height"));
  if (!isValidDimension(width) || !isValidDimension(height)) return { ok: false, error: "bad_size" };
  const admin = createAdminClient();
  if (!(await loadThemePage(admin, topicId))) return { ok: false, error: "not_found" };
  const read = await readImageUpload(formData.get("file"));
  if (!read.ok) return { ok: false, error: read.error };
  const stored = await storeDraftImage(topicId, read.upload);
  if ("error" in stored) return { ok: false, error: stored.error };
  const url = (await signedDraftImageUrls([stored.path]))[stored.path];
  if (!url) {
    await removeDraftImages([stored.path]);
    return { ok: false, error: "upload_failed" };
  }
  return { ok: true, card: { path: stored.path, width, height, filename: read.upload.filename.slice(0, 200) }, url };
}

/**
 * Autosave. `expectedRevision` is the revision this editor last saw (0 = it believes there is no draft yet). A
 * different stored revision means another tab or person saved in between: nothing is written and the editor stops
 * autosaving until it is reloaded (nothing is ever overwritten silently).
 */
export async function saveMemorecardDraft(
  topicId: number,
  cards: MemorecardDraftCard[],
  expectedRevision: number,
): Promise<SaveMemorecardDraftResult> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "FAILED" };
  if (!isId(topicId) || !Number.isInteger(expectedRevision) || expectedRevision < 0) return { ok: false, error: "INVALID" };
  const admin = createAdminClient();
  if (!(await loadThemePage(admin, topicId))) return { ok: false, error: "NOT_A_THEME" };
  const clean = normalizeDraftCards(topicId, cards);
  if (!clean) return { ok: false, error: "INVALID" };
  const now = new Date().toISOString();

  if (expectedRevision === 0) {
    const { error } = await admin.from("memorecard_drafts").insert({
      topic_page_id: topicId,
      cards: clean,
      revision: 1,
      created_by: editor.userId,
      updated_by: editor.userId,
      updated_at: now,
    });
    if (error) {
      // 23505: a draft appeared meanwhile (another tab) — report, do not overwrite.
      if (error.code === "23505") {
        const d = await loadDraft(admin, topicId);
        return { ok: false, error: "DRAFT_CHANGED", revision: d?.revision };
      }
      console.error("[saveMemorecardDraft] insert", error.message);
      return { ok: false, error: "FAILED" };
    }
    return { ok: true, revision: 1, savedAt: now };
  }

  const stored = await loadDraft(admin, topicId);
  // Compare-and-set on the revision: the UPDATE matches only the revision this editor saw.
  const { data: updated, error } = await admin
    .from("memorecard_drafts")
    .update({ cards: clean, revision: expectedRevision + 1, updated_by: editor.userId, updated_at: now })
    .eq("topic_page_id", topicId)
    .eq("revision", expectedRevision)
    .select("revision");
  if (error) {
    console.error("[saveMemorecardDraft] update", error.message);
    return { ok: false, error: "FAILED" };
  }
  if (!updated || updated.length === 0) {
    const d = await loadDraft(admin, topicId);
    return { ok: false, error: d ? "DRAFT_CHANGED" : "NOT_FOUND", revision: d?.revision };
  }
  // A new image the editor took out of the list was never published: its private file goes (best effort).
  if (stored && stored.revision === expectedRevision) {
    const keep = new Set(draftPathsOf(clean));
    await removeDraftImages(draftPathsOf(stored.cards).filter((p) => !keep.has(p)));
  }
  return { ok: true, revision: expectedRevision + 1, savedAt: now };
}

/** "Descartar rascunho" (after the editor's confirmation): the draft and its private files go; the published cards never changed. */
export async function discardMemorecardDraft(topicId: number, expectedRevision: number): Promise<DiscardMemorecardDraftResult> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "FAILED" };
  if (!isId(topicId) || !Number.isInteger(expectedRevision) || expectedRevision < 1) return { ok: false, error: "FAILED" };
  const admin = createAdminClient();
  const { data: deleted, error } = await admin
    .from("memorecard_drafts")
    .delete()
    .eq("topic_page_id", topicId)
    .eq("revision", expectedRevision)
    .select("cards");
  if (error) {
    console.error("[discardMemorecardDraft]", error.message);
    return { ok: false, error: "FAILED" };
  }
  if (!deleted || deleted.length === 0) {
    const d = await loadDraft(admin, topicId);
    if (d) return { ok: false, error: "DRAFT_CHANGED", revision: d.revision };
    return { ok: true }; // already gone
  }
  await removeDraftImages(draftPathsOf((deleted[0].cards ?? []) as MemorecardDraftCard[]));
  await admin.from("admin_audit_log").insert({
    actor_user_id: editor.userId,
    action: "memorecard_draft_discarded",
    target_user_id: null,
    details: { topic_page_id: topicId, revision: expectedRevision },
  });
  revalidatePath("/admin/memorecards");
  return { ok: true };
}

const KNOWN_PUBLISH_ERRORS = new Set<PublishMemorecardError>(["NO_DRAFT", "DRAFT_CHANGED", "NOT_A_THEME", "INVALID", "NO_CHANGE"]);
const KNOWN_RESTORE_ERRORS = new Set<RestoreMemorecardError>(["DRAFT_EXISTS", "NO_VERSION", "SAME_AS_PUBLISHED", "NOT_A_THEME", "INVALID"]);

/**
 * "Publicar e substituir": copies every new image to the CDN (new names), then the database replaces the theme's
 * rows in place and keeps the version. If anything fails the copies are deleted and nothing changed for students.
 */
export async function publishMemorecardDraft(topicId: number, expectedRevision: number): Promise<PublishMemorecardResult> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "FAILED" };
  if (!isId(topicId) || !Number.isInteger(expectedRevision) || expectedRevision < 1) return { ok: false, error: "FAILED" };
  const admin = createAdminClient();
  const draft = await loadDraft(admin, topicId);
  if (!draft) return { ok: false, error: "NO_DRAFT" };
  if (draft.revision !== expectedRevision) return { ok: false, error: "DRAFT_CHANGED", revision: draft.revision };

  const promoted = await promoteDraftImages(topicId, draft.cards);
  if (!promoted.ok) return { ok: false, error: promoted.error };
  const dropCopies = async () => {
    for (const remotePath of promoted.copies) await deleteCdnCopy(remotePath);
  };

  const { data, error } = await admin.rpc("memorecard_draft_publish", {
    p_topic: topicId,
    p_revision: expectedRevision,
    p_user: editor.userId,
    p_cards: promoted.cards,
  });
  const res = data as { ok: boolean; error?: string; position?: number; revision?: number; version?: number; replaced?: number } | null;
  if (error || !res?.ok) {
    await dropCopies();
    if (error) console.error("[publishMemorecardDraft]", error.message);
    const code = res?.error as PublishMemorecardError | undefined;
    if (code && KNOWN_PUBLISH_ERRORS.has(code)) return { ok: false, error: code, position: res?.position, revision: res?.revision };
    return { ok: false, error: "FAILED" };
  }
  await removeDraftImages(draftPathsOf(draft.cards));
  await admin.from("admin_audit_log").insert({
    actor_user_id: editor.userId,
    action: "memorecard_draft_published",
    target_user_id: null,
    details: { topic_page_id: topicId, version: res.version, cards: promoted.cards.length, replaced: res.replaced ?? null },
  });
  revalidatePath("/admin/memorecards");
  revalidatePath(`/admin/memorecards/${topicId}`);
  return { ok: true, version: res.version ?? 0, count: promoted.cards.length, replaced: res.replaced ?? 0 };
}

/**
 * "Restaurar": version N (the set as published by that publication) or 0 (the original, before the first recorded
 * publication) becomes the theme's DRAFT. NOTHING is published and no version is recorded: students keep seeing the
 * current cards, and the editor previews, adjusts and publishes (or discards) the draft like any other. Refused, never
 * overwriting anything, while the theme already has a draft (publish or discard it first).
 */
export async function restoreMemorecardVersion(topicId: number, version: number): Promise<RestoreMemorecardResult> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "FAILED" };
  if (!isId(topicId) || !Number.isInteger(version) || version < 0) return { ok: false, error: "NO_VERSION" };
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("memorecard_version_restore_to_draft", { p_topic: topicId, p_version: version, p_user: editor.userId });
  const res = data as { ok: boolean; error?: string; revision?: number; count?: number; replaced?: number } | null;
  if (error || !res?.ok) {
    if (error) console.error("[restoreMemorecardVersion]", error.message);
    const code = res?.error as RestoreMemorecardError | undefined;
    return { ok: false, error: code && KNOWN_RESTORE_ERRORS.has(code) ? code : "FAILED" };
  }
  await admin.from("admin_audit_log").insert({
    actor_user_id: editor.userId,
    action: "memorecard_version_restored_to_draft",
    target_user_id: null,
    details: { topic_page_id: topicId, restored_from: version, cards: res.count ?? null },
  });
  revalidatePath("/admin/memorecards");
  revalidatePath(`/admin/memorecards/${topicId}`);
  return { ok: true, revision: res.revision ?? 1, count: res.count ?? 0 };
}
