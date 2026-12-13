"use server";

// Content drafts (Karina 2026-12-10, Etapas 1–2): the Editor completo autosaves here, never into the published rows.
// "Salvar e publicar" runs content_draft_publish (one transaction, in place by id, version kept, removed lessons to
// retirados-*). Every result is RETURNED, never thrown: thrown Server Action messages are redacted in production.

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { draftAudioPathsOf, promoteDraftAudio, removeProtectedAudio } from "@/lib/content-drafts/draft-audio-server";
import {
  FLASHCARD_CHANGE_KINDS,
  isDraftEligible,
  isFlashcardDeck,
  type AudiocardTextPreview,
  type FlashcardChangeKind,
  normalizePayload,
  snapshotChanges,
  type ContentSnapshot,
  type DiscardDraftResult,
  type DraftPayload,
  type KeyChange,
  type KeyCopyBlock,
  type KeyDecision,
  type PublishDraftResult,
  type SaveDraftResult,
} from "@/lib/content-drafts/shared";

const CONTENT_ROLES = ["super_admin", "content_admin"];

async function requireContentEditor(): Promise<{ userId: string } | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !CONTENT_ROLES.includes(profile.role as string)) return null;
  return { userId: user.id };
}

async function eligiblePage(pageId: number) {
  const { data: page } = await createAdminClient()
    .from("pages")
    .select("id, type, track_id, slug, specialty_id")
    .eq("id", pageId)
    .maybeSingle();
  if (!page || !isDraftEligible(page as { type: string; track_id: number | null; slug: string })) return null;
  return page as { id: number; type: string; track_id: number | null; slug: string; specialty_id: number | null };
}

/**
 * Autosave. `expectedRevision` is the revision this editor last saw (0 = it believes there is no draft yet).
 * A different stored revision means another tab or person saved in between: nothing is written and the editor
 * stops autosaving until it is reloaded (nothing is ever overwritten silently — condition 2).
 */
export async function saveContentDraft(
  pageId: number,
  payload: DraftPayload,
  expectedRevision: number,
): Promise<SaveDraftResult> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "FAILED" };
  const page = await eligiblePage(pageId);
  if (!page) return { ok: false, error: "NOT_ELIGIBLE" };

  const admin = createAdminClient();
  // "restored_from" marks a draft made by a version restore; only the database sets it
  // (content_version_to_draft) and it is kept from the stored row, never taken from the browser.
  const { restored_from: _ignored, ...clean } = normalizePayload(payload);
  const now = new Date().toISOString();

  if (expectedRevision === 0) {
    // First save: the base is the page as published NOW, read on the server (never sent by the browser).
    const { data: base, error: snapErr } = await admin.rpc("content_page_snapshot", { p_page_id: pageId });
    if (snapErr || !base) return { ok: false, error: "FAILED" };
    const { error } = await admin.from("content_drafts").insert({
      page_id: pageId,
      payload: clean,
      base,
      revision: 1,
      created_by: editor.userId,
      updated_by: editor.userId,
      updated_at: now,
    });
    if (error) {
      // 23505: a draft appeared meanwhile (another tab) — report, do not overwrite.
      if (error.code === "23505") {
        const { data: d } = await admin.from("content_drafts").select("revision").eq("page_id", pageId).maybeSingle();
        return { ok: false, error: "DRAFT_CHANGED", revision: (d?.revision as number | undefined) ?? undefined };
      }
      return { ok: false, error: "FAILED" };
    }
    return { ok: true, revision: 1, savedAt: now };
  }

  const { data: stored } = await admin.from("content_drafts").select("payload").eq("page_id", pageId).maybeSingle();
  const restoredFrom = (stored?.payload as DraftPayload | undefined)?.restored_from;
  const next: DraftPayload = restoredFrom != null ? { ...clean, restored_from: restoredFrom } : clean;

  // Compare-and-set on the revision: the UPDATE matches only the revision this editor saw.
  const { data: updated, error } = await admin
    .from("content_drafts")
    .update({ payload: next, revision: expectedRevision + 1, updated_by: editor.userId, updated_at: now })
    .eq("page_id", pageId)
    .eq("revision", expectedRevision)
    .select("revision");
  if (error) return { ok: false, error: "FAILED" };
  if (!updated || updated.length === 0) {
    const { data: d } = await admin.from("content_drafts").select("revision").eq("page_id", pageId).maybeSingle();
    return { ok: false, error: d ? "DRAFT_CHANGED" : "NOT_FOUND", revision: (d?.revision as number | undefined) ?? undefined };
  }
  return { ok: true, revision: expectedRevision + 1, savedAt: now };
}

/** "Cancelar alterações" (after the editor's confirmation): the draft goes; the published page never changed. */
export async function discardContentDraft(pageId: number, expectedRevision: number): Promise<DiscardDraftResult> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "FAILED" };
  const admin = createAdminClient();
  const { data: before } = await admin.from("content_drafts").select("payload, revision").eq("page_id", pageId).maybeSingle();
  const { data: deleted, error } = await admin
    .from("content_drafts")
    .delete()
    .eq("page_id", pageId)
    .eq("revision", expectedRevision)
    .select("page_id");
  if (error) return { ok: false, error: "FAILED" };
  if (!deleted || deleted.length === 0) {
    const { data: d } = await admin.from("content_drafts").select("revision").eq("page_id", pageId).maybeSingle();
    if (d) return { ok: false, error: "DRAFT_CHANGED", revision: d.revision as number };
  }
  // The protected audio the discarded draft named goes with it (it was never published).
  if (deleted && deleted.length > 0 && before && (before.revision as number) === expectedRevision) {
    await removeProtectedAudio(draftAudioPathsOf((before.payload as DraftPayload).lessons ?? []));
  }
  await admin.from("admin_audit_log").insert({
    actor_user_id: editor.userId,
    action: "content_draft_discarded",
    target_user_id: null,
    details: { page_id: pageId, revision: expectedRevision },
  });
  revalidatePath(`/admin/pages/${pageId}/edit`);
  return { ok: true };
}

/**
 * "Salvar e publicar" (after the editor's confirmation). `acceptLive` = the published snapshot the editor was shown
 * when the published page had changed after the draft began, and chose to publish over. Only that exact state is
 * accepted; a later change stops the publication again (nothing is overwritten without being seen).
 */
/**
 * The answer-key changes the draft would publish (Etapa 3): previous and new key, answers already recorded and
 * whether the question is an official Revalida one. The publication enforces the same list again in the database.
 */
export async function getDraftKeyChanges(pageId: number): Promise<{ ok: true; changes: KeyChange[] } | { ok: false }> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false };
  if (!(await eligiblePage(pageId))) return { ok: false };
  const { data, error } = await createAdminClient().rpc("content_draft_key_changes", { p_page_id: pageId });
  if (error) {
    console.error("[getDraftKeyChanges]", pageId, error.message);
    return { ok: false };
  }
  return {
    ok: true,
    changes: ((data ?? []) as KeyChange[]).map((c) => ({
      ...c,
      question_id: Number(c.question_id),
      ...(c.copies ? { copies: c.copies.map((x) => ({ ...x, question_id: Number(x.question_id), page_id: Number(x.page_id) })) } : {}),
    })),
  };
}

/**
 * The AudioCard texts a Flashcards deck draft would produce (Etapa 4, Karina 2026-12-12): the database applies the
 * draft and reads the texts the trigger generates, then undoes everything — nothing is kept.
 */
export async function getDraftAudiocardPreview(
  pageId: number,
): Promise<{ ok: true; audiocards: AudiocardTextPreview[] } | { ok: false; error: string; position?: number }> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "FAILED" };
  const page = await eligiblePage(pageId);
  if (!page || !isFlashcardDeck(page)) return { ok: false, error: "FAILED" };
  const { data, error } = await createAdminClient().rpc("content_flashcard_draft_audiocards", { p_page_id: pageId });
  if (error || !data) {
    console.error("[getDraftAudiocardPreview]", pageId, error?.message);
    return { ok: false, error: "FAILED" };
  }
  const res = data as { ok: boolean; error?: string; position?: number; audiocards?: AudiocardTextPreview[] };
  if (!res.ok) return { ok: false, error: res.error ?? "FAILED", ...(res.position != null ? { position: Number(res.position) } : {}) };
  return {
    ok: true,
    audiocards: (res.audiocards ?? []).map((a) => ({ ...a, group_id: Number(a.group_id), lesson_id: Number(a.lesson_id) })),
  };
}

/** A Flashcards deck draft (Etapa 4): content_flashcard_draft_publish — cards in place by id, removed ones retired. */
async function publishDeckDraft(
  pageId: number,
  userId: string,
  expectedRevision: number,
  acceptLive: ContentSnapshot | null,
  changeKind: FlashcardChangeKind | null,
): Promise<PublishDraftResult> {
  const admin = createAdminClient();
  const kind = changeKind && FLASHCARD_CHANGE_KINDS.includes(changeKind) ? changeKind : null;
  const { data, error } = await admin.rpc("content_flashcard_draft_publish", {
    p_page_id: pageId,
    p_revision: expectedRevision,
    p_user: userId,
    p_accept_live: acceptLive,
    p_kind: kind,
  });
  if (error || !data) {
    console.error("[publishDeckDraft]", pageId, error?.message);
    return { ok: false, error: "FAILED" };
  }
  const res = data as {
    ok: boolean;
    error?: string;
    revision?: number;
    position?: number;
    free_positions?: number[];
    live?: ContentSnapshot;
    base?: ContentSnapshot;
    version?: number;
    retired_cards?: number[];
    retired_page_id?: number | null;
    new_groups?: number[];
  };
  if (!res.ok) {
    if (res.error === "BASE_CHANGED" && res.live && res.base) {
      return { ok: false, error: "BASE_CHANGED", changes: snapshotChanges(res.base, res.live), live: res.live };
    }
    if (res.error === "FREE_DECK_CARD") return { ok: false, error: "FREE_DECK_CARD", freePositions: (res.free_positions ?? []).map(Number) };
    if (res.error === "INVALID_GROUP" || res.error === "INVALID_CARD") {
      return { ok: false, error: res.error, position: Number(res.position ?? 0) };
    }
    if (res.error === "GROUP_REMOVED") return { ok: false, error: "GROUP_REMOVED" };
    const known = ["NO_DRAFT", "DRAFT_CHANGED", "SLUG_TAKEN", "INVALID"] as const;
    const code = known.find((k) => k === res.error) ?? "FAILED";
    return { ok: false, error: code, revision: res.revision };
  }
  const retiredCards = (res.retired_cards ?? []).map(Number);
  await admin.from("admin_audit_log").insert({
    actor_user_id: userId,
    action: "content_draft_published",
    target_user_id: null,
    details: {
      page_id: pageId,
      version: res.version,
      retired_card_ids: retiredCards,
      retired_page_id: res.retired_page_id ?? null,
      new_group_ids: res.new_groups ?? [],
      change_kind: kind ?? "nao_esclarecida",
      over_newer_publication: acceptLive != null,
    },
  });
  revalidatePath("/admin/pages");
  revalidatePath(`/admin/pages/${pageId}/edit`);
  return { ok: true, version: res.version ?? 0, retired: [], retiredCards };
}

export async function publishContentDraft(
  pageId: number,
  expectedRevision: number,
  acceptLive: ContentSnapshot | null = null,
  keyDecisions: Record<string, KeyDecision> | null = null,
  changeKind: FlashcardChangeKind | null = null,
): Promise<PublishDraftResult> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "FAILED" };
  const page = await eligiblePage(pageId);
  if (!page) return { ok: false, error: "FAILED" };
  if (isFlashcardDeck(page)) return publishDeckDraft(pageId, editor.userId, expectedRevision, acceptLive, changeKind);

  // Protected audio (Etapa 4): copied to the CDN first, so the publication writes public addresses only.
  const audio = await promoteDraftAudio(pageId, page.slug, expectedRevision);
  if (!audio.ok) return { ok: false, error: audio.error };
  const result = await publishLessonDraft(pageId, editor.userId, expectedRevision, acceptLive, keyDecisions);
  if (result.ok) await audio.cleanup();
  else await audio.revert();
  return result;
}

async function publishLessonDraft(
  pageId: number,
  userId: string,
  expectedRevision: number,
  acceptLive: ContentSnapshot | null,
  keyDecisions: Record<string, KeyDecision> | null,
): Promise<PublishDraftResult> {
  const editor = { userId };
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("content_draft_publish", {
    p_page_id: pageId,
    p_revision: expectedRevision,
    p_user: editor.userId,
    p_accept_live: acceptLive,
    p_key_decisions: keyDecisions,
  });
  // A key correction of an official question reaches every copy (Karina 2026-12-11); when a copy cannot receive it
  // (a draft open on its page, …) the database refuses the whole publication and names the copies.
  if (error?.message === "KEY_COPIES_BLOCKED") {
    let blocked: { question_id: number; page_id: number; page_title: string; reason: KeyCopyBlock }[] = [];
    try {
      blocked = (JSON.parse(error.details ?? "[]") as typeof blocked).map((b) => ({
        ...b,
        question_id: Number(b.question_id),
        page_id: Number(b.page_id),
      }));
    } catch {
      /* the names are a courtesy: the refusal stands without them */
    }
    return { ok: false, error: "KEY_COPIES_BLOCKED", blocked };
  }
  if (error || !data) {
    console.error("[publishContentDraft]", pageId, error?.message);
    return { ok: false, error: "FAILED" };
  }
  const res = data as {
    ok: boolean;
    error?: string;
    version?: number;
    retired?: number[];
    revision?: number;
    live?: ContentSnapshot;
    base?: ContentSnapshot;
    changes?: KeyChange[];
    key_changes?: number;
    position?: number;
    letters?: string[];
    questions_archived?: number[];
    questions_removed?: number[];
  };
  if (!res.ok) {
    if (res.error === "BASE_CHANGED" && res.live && res.base) {
      return { ok: false, error: "BASE_CHANGED", changes: snapshotChanges(res.base, res.live), live: res.live };
    }
    if (res.error === "KEY_CHANGE_UNCONFIRMED") {
      return { ok: false, error: "KEY_CHANGE_UNCONFIRMED", keyChanges: (res.changes ?? []).map((c) => ({ ...c, question_id: Number(c.question_id) })) };
    }
    if (res.error === "LETTER_MISMATCH") {
      return { ok: false, error: "LETTER_MISMATCH", position: Number(res.position), letters: res.letters ?? [] };
    }
    if (res.error === "OFFICIAL_ALTERNATIVES") return { ok: false, error: "OFFICIAL_ALTERNATIVES", position: Number(res.position) };
    const known = ["NO_DRAFT", "DRAFT_CHANGED", "SLUG_TAKEN", "INVALID", "INVALID_QUESTION", "KEY_CHANGE_OFFICIAL_SAME_RECORD"] as const;
    const code = known.find((k) => k === res.error) ?? "FAILED";
    return { ok: false, error: code, revision: res.revision, ...(res.position != null ? { position: Number(res.position) } : {}) };
  }

  await admin.from("admin_audit_log").insert({
    actor_user_id: editor.userId,
    action: "content_draft_published",
    target_user_id: null,
    details: {
      page_id: pageId,
      version: res.version,
      retired_lesson_ids: res.retired ?? [],
      over_newer_publication: acceptLive != null,
      ...(res.key_changes != null ? { answer_key_changes: res.key_changes } : {}),
      ...(res.questions_archived?.length ? { questions_archived: res.questions_archived } : {}),
      ...(res.questions_removed?.length ? { questions_removed: res.questions_removed } : {}),
    },
  });

  revalidatePath("/admin/pages");
  revalidatePath(`/admin/pages/${pageId}/edit`);
  return { ok: true, version: res.version ?? 0, retired: res.retired ?? [] };
}
