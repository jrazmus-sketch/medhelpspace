// Edição rápida → the page's draft (Etapa 5, Karina 2026-12-10). Server only (service-role client); no "server-only"
// import so actions/inline-edit.ts stays loadable in the node test runner, like the rest of actions/.
//
// One quick edit = one read-modify-write of the draft row, field by field, never a silent overwrite:
//   1. read the draft (or, when there is none, the published page — the same snapshot the Editor completo's first save
//      takes as its base);
//   2. apply the ONE field, refusing when the draft holds something other than what the editor started from
//      (`expectedBefore`: the Editor completo or another tab changed that field meanwhile → FIELD_CHANGED, the UI shows
//      it); fields nobody else touched are kept as they are, so a change to ANOTHER field made meanwhile is never lost;
//   3. write with compare-and-set on the revision (insert for a first save): when someone saved between the read and
//      the write, start again from the fresh draft — the field check above is repeated on what they saved.
//
// The loop talks to the database through `DraftIO`, so the SAME code runs in the app (Supabase, below), in the unit tests
// (in memory) and in scripts/previa-etapa5-cenarios.js (a rolled-back transaction on the local database).

import { createAdminClient } from "@/lib/supabase/admin";
import { insertDraft, updateDraft } from "./draft-store";
import { applyQuickEdit, startPayload, type QuickEdit, type QuickEditError } from "./quick-edit";
import { unsignDraftImageText } from "./draft-question-images-shared";
import { normalizePayload, samePayload, type DraftPayload, type SaveDraftResult } from "./shared";

export type QuickEditSaved =
  | { ok: true; changed: boolean; revision: number; before: string; after: string }
  | { ok: false; error: QuickEditError | "FAILED"; position?: number; letters?: string[] };

/** What the loop needs from the database. */
export interface DraftIO {
  /** The page's draft row, null when there is none; throws when it cannot be read. */
  readDraft(pageId: number): Promise<{ payload: DraftPayload; revision: number } | null>;
  /** content_page_snapshot(page): the page as published now; null when the page is gone. */
  readSnapshot(pageId: number): Promise<DraftPayload | null>;
  /** First save (INSERT, revision 1): a draft that appeared meanwhile answers DRAFT_CHANGED. */
  insert(pageId: number, payload: DraftPayload, base: unknown, userId: string, now: string): Promise<SaveDraftResult>;
  /** Compare-and-set on the revision (UPDATE … WHERE revision = expected). */
  update(pageId: number, payload: DraftPayload, expectedRevision: number, userId: string, now: string): Promise<SaveDraftResult>;
}

/** The app's own IO: the service-role client, through the same two write functions as the Editor completo's autosave. */
export function supabaseDraftIO(): DraftIO {
  const admin = createAdminClient();
  return {
    async readDraft(pageId) {
      const { data, error } = await admin.from("content_drafts").select("payload, revision").eq("page_id", pageId).maybeSingle();
      if (error) throw new Error(error.message);
      return data ? { payload: data.payload as DraftPayload, revision: data.revision as number } : null;
    },
    async readSnapshot(pageId) {
      const { data, error } = await admin.rpc("content_page_snapshot", { p_page_id: pageId });
      if (error || !data) return null;
      return data as DraftPayload;
    },
    insert: (pageId, payload, base, userId, now) => insertDraft(admin, pageId, payload, base, userId, now),
    update: (pageId, payload, expectedRevision, userId, now) => updateDraft(admin, pageId, payload, expectedRevision, userId, now),
  };
}

/** Enough for several people saving the same page at once; each round re-reads the draft. */
const ATTEMPTS = 5;

export async function saveQuickEditToDraft(
  pageId: number,
  pageType: string,
  rawEdit: QuickEdit,
  userId: string,
  io: DraftIO = supabaseDraftIO(),
): Promise<QuickEditSaved> {
  // The page showed a question image not yet published through a signed address (one hour); the draft holds its
  // reference. Both the value the editor started from and the one it sends are read in the draft's own terms.
  const edit: QuickEdit = { ...rawEdit, value: unsignDraftImageText(rawEdit.value), expectedBefore: unsignDraftImageText(rawEdit.expectedBefore) };
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    let stored: { payload: DraftPayload; revision: number } | null;
    try {
      stored = await io.readDraft(pageId);
    } catch {
      return { ok: false, error: "FAILED" };
    }

    let current: DraftPayload;
    let revision = 0;
    let base: unknown = null;
    if (stored) {
      // The stored payload keeps "restored_from" (normalizePayload carries it): only the database sets it.
      current = normalizePayload(stored.payload);
      revision = stored.revision;
    } else {
      // No draft yet: it starts from the page as published NOW, read on the server, in the Editor completo's own shape.
      const snap = await io.readSnapshot(pageId);
      if (!snap) return { ok: false, error: "FAILED" };
      base = snap;
      current = startPayload(snap, pageType);
    }

    const applied = applyQuickEdit(current, edit, pageType);
    if (!applied.ok) return applied;
    // Nothing differs (the same text saved again): no draft is created and no revision is spent.
    if (samePayload(applied.payload, current)) {
      return { ok: true, changed: false, revision, before: applied.before, after: applied.after };
    }

    const now = new Date().toISOString();
    const saved = stored
      ? await io.update(pageId, applied.payload, revision, userId, now)
      : await io.insert(pageId, applied.payload, base, userId, now);
    if (saved.ok) return { ok: true, changed: true, revision: saved.revision, before: applied.before, after: applied.after };
    // Someone saved (or discarded) the draft between our read and our write: look again.
    if (saved.error === "DRAFT_CHANGED" || saved.error === "NOT_FOUND") continue;
    return { ok: false, error: "FAILED" };
  }
  return { ok: false, error: "FAILED" };
}
