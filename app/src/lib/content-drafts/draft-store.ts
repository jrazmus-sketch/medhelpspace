// The two ways a page's draft row is written (Karina 2026-12-10, Etapas 1–5): the Editor completo's autosave
// (actions/content-drafts.ts saveContentDraft) and the Edição rápida (actions/inline-edit.ts) go through THESE
// functions, so both create the draft the same way and neither can overwrite the other:
//   - first save: INSERT, with the base = the page as published (read on the server, never sent by the browser);
//     a draft that appeared meanwhile (23505) is reported, never overwritten;
//   - later saves: UPDATE … WHERE revision = the revision the writer last saw (compare-and-set).
// Server only (service-role client); no "server-only" import so the Server Action modules stay loadable in the node
// test runner, like the rest of actions/.

import { createAdminClient } from "@/lib/supabase/admin";
import { unsignDraftQuestionImages } from "./draft-question-images-shared";
import type { DraftPayload, SaveDraftResult } from "./shared";

type Admin = ReturnType<typeof createAdminClient>;

/** First save of a page's draft. `base` is the published snapshot the payload was derived from. */
export async function insertDraft(
  admin: Admin,
  pageId: number,
  payload: DraftPayload,
  base: unknown,
  userId: string,
  now: string,
): Promise<SaveDraftResult> {
  const { error } = await admin.from("content_drafts").insert({
    page_id: pageId,
    // A question image shown to the editor through a signed address is stored as its reference, never as that address.
    payload: unsignDraftQuestionImages(payload),
    base,
    revision: 1,
    created_by: userId,
    updated_by: userId,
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

/** Compare-and-set on the revision: the UPDATE matches only the revision the writer saw. */
export async function updateDraft(
  admin: Admin,
  pageId: number,
  payload: DraftPayload,
  expectedRevision: number,
  userId: string,
  now: string,
): Promise<SaveDraftResult> {
  const { data: updated, error } = await admin
    .from("content_drafts")
    .update({ payload: unsignDraftQuestionImages(payload), revision: expectedRevision + 1, updated_by: userId, updated_at: now })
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
