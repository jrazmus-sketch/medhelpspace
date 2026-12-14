"use server";

// Importação — Etapa I7: revert a whole import (Karina's approved plan 2026-12-11; test environment, authorized
// 2026-12-13 item 5). Two steps, like every other change of content: (1) each page the import published, unchanged
// since, gets a DRAFT that is the page right before the import (the version history's own restore); (2) the admin
// previews and publishes them — pages that share a question together, through the same content_draft_publish as the
// editor. A page whose revert changes an answer key or an annulment is published from the page editor (Etapa 3
// confirmation). Students' records are never reverted. Every result is RETURNED, never thrown.

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { publishableRevertGroups, revertibleGroups, revertTarget, type RevertState } from "@/lib/import/reversao";
import { loadRevertRows } from "@/lib/import/reversao-server";

const CONTENT_ROLES = ["super_admin", "content_admin"];

async function requireContentEditor(): Promise<{ userId: string } | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !CONTENT_ROLES.includes(profile.role as string)) return null;
  return { userId: user.id };
}

export type RevertDraftPage = { pageId: number; result: "ok" | "SKIPPED" | "FAILED" | "DRAFT_EXISTS" | "NOT_RESTORABLE"; reason?: RevertState };
export type RevertDraftsResult = { ok: true; pages: RevertDraftPage[] } | { ok: false; error: "FORBIDDEN" | "NOT_FOUND" | "FAILED" };

/** Step 1: the revert drafts of every group of pages that can still be reverted. Nothing is published. */
export async function createImportRevertDrafts(importId: number): Promise<RevertDraftsResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    if (!Number.isInteger(importId)) return { ok: false, error: "NOT_FOUND" };
    const admin = createAdminClient();
    const rows = await loadRevertRows(admin, importId);
    if (rows.length === 0) return { ok: false, error: "NOT_FOUND" };
    const { ready, blocked } = revertibleGroups(rows);
    const out: RevertDraftPage[] = [];
    for (const b of blocked) for (const p of b.group) out.push({ pageId: p, result: "SKIPPED", reason: b.reason });
    for (const group of ready) {
      const made: { pageId: number; revision: number }[] = [];
      let failed: RevertDraftPage | null = null;
      for (const pageId of group) {
        const row = rows.find((r) => r.pageId === pageId)!;
        const { data, error } = await admin.rpc("content_version_restore_to_draft", {
          p_page_id: pageId,
          p_version: revertTarget(row.publishedVersion),
          p_user: editor.userId,
          p_dry_run: false,
        });
        const res = (data ?? {}) as { ok?: boolean; error?: string; revision?: number };
        if (error || !res.ok) {
          if (error) console.error("[createImportRevertDrafts]", pageId, error.message);
          failed = { pageId, result: res.error === "DRAFT_EXISTS" ? "DRAFT_EXISTS" : res.error === "VERSION_NOT_RESTORABLE" || res.error === "NOTHING_RESTORABLE" ? "NOT_RESTORABLE" : "FAILED" };
          break;
        }
        made.push({ pageId, revision: Number(res.revision ?? 1) });
      }
      if (failed) {
        // all or nothing per group: the drafts already made for this group are discarded (they were just created)
        for (const m of made) await admin.from("content_drafts").delete().eq("page_id", m.pageId).eq("revision", m.revision);
        for (const p of group) out.push(p === failed.pageId ? failed : { pageId: p, result: "SKIPPED" });
        continue;
      }
      for (const p of group) out.push({ pageId: p, result: "ok" });
    }
    await admin.from("admin_audit_log").insert({
      actor_user_id: editor.userId,
      action: "content_import_revert_drafts",
      target_user_id: null,
      details: { import_id: importId, pages: out },
    });
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, pages: out.sort((a, b) => a.pageId - b.pageId) };
  } catch (e) {
    console.error("[createImportRevertDrafts]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

export type RevertPublishPage = { pageId: number; result: "ok" | "KEY_CHANGES" | "FAILED" | "GROUP_REFUSED" | "NOT_READY"; version?: number };
export type RevertPublishResult = { ok: true; pages: RevertPublishPage[] } | { ok: false; error: "FORBIDDEN" | "NOT_FOUND" | "FAILED" };

/** Step 2: publish the revert drafts, every group in one transaction (content_import_publish_group). */
export async function publishImportRevert(importId: number): Promise<RevertPublishResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    if (!Number.isInteger(importId)) return { ok: false, error: "NOT_FOUND" };
    const admin = createAdminClient();
    const { data: imp } = await admin.from("content_imports").select("resource").eq("id", importId).maybeSingle();
    if (!imp) return { ok: false, error: "NOT_FOUND" };
    const rows = await loadRevertRows(admin, importId);
    // A Flashcards deck goes back through the deck's own publication (content_flashcard_draft_publish), the same one as
    // the deck editor: a card the import added returns to the retirados deck with its students' records, a card it
    // changed gets its earlier text back by id. Decks share no question, so each deck is its own group.
    if (imp.resource === "flashcards") return { ok: true, pages: await publishDeckReverts(admin, importId, rows, editor.userId) };
    const groups = publishableRevertGroups(rows);
    const inGroups = new Set(groups.flat());
    const out: RevertPublishPage[] = rows
      .filter((r) => r.state === "rascunho_reversao" && !inGroups.has(r.pageId))
      .map((r) => ({ pageId: r.pageId, result: "NOT_READY" }));
    for (const group of groups) {
      const keyPage = group.find((p) => (rows.find((r) => r.pageId === p)?.keyChanges ?? 0) > 0);
      if (keyPage != null) {
        for (const p of group) out.push({ pageId: p, result: p === keyPage ? "KEY_CHANGES" : "GROUP_REFUSED" });
        continue;
      }
      const revisions: number[] = [];
      for (const p of group) {
        const { data: d } = await admin.from("content_drafts").select("revision").eq("page_id", p).maybeSingle();
        revisions.push(Number(d?.revision ?? 0));
      }
      const { data, error } = await admin.rpc("content_import_publish_group", { p_page_ids: group, p_revisions: revisions, p_user: editor.userId });
      const res = (data ?? {}) as { ok?: boolean; error?: string; page_id?: number; pages?: { page_id: number; version: number }[] };
      if (error || !res.ok) {
        if (error) console.error("[publishImportRevert]", group, error.message);
        const bad = Number(res.page_id ?? group[0]);
        for (const p of group) out.push({ pageId: p, result: p === bad ? (res.error === "KEY_CHANGE_UNCONFIRMED" ? "KEY_CHANGES" : "FAILED") : "GROUP_REFUSED" });
        continue;
      }
      for (const pg of res.pages ?? []) {
        await admin.from("admin_audit_log").insert({
          actor_user_id: editor.userId,
          action: "content_draft_published",
          target_user_id: null,
          details: { page_id: Number(pg.page_id), version: pg.version, import_id: importId, import_revert: true, group },
        });
        out.push({ pageId: Number(pg.page_id), result: "ok", version: Number(pg.version) });
      }
    }
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, pages: out.sort((a, b) => a.pageId - b.pageId) };
  } catch (e) {
    console.error("[publishImportRevert]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

type AdminClient = ReturnType<typeof createAdminClient>;

async function publishDeckReverts(
  admin: AdminClient,
  importId: number,
  rows: Awaited<ReturnType<typeof loadRevertRows>>,
  userId: string,
): Promise<RevertPublishPage[]> {
  const out: RevertPublishPage[] = [];
  for (const r of rows.filter((x) => x.state === "rascunho_reversao")) {
    const { data: d } = await admin.from("content_drafts").select("revision").eq("page_id", r.pageId).maybeSingle();
    if (!d) {
      out.push({ pageId: r.pageId, result: "NOT_READY" });
      continue;
    }
    const { data, error } = await admin.rpc("content_flashcard_draft_publish", {
      p_page_id: r.pageId,
      p_revision: Number(d.revision),
      p_user: userId,
      p_accept_live: null,
      p_kind: "nao_esclarecida",
    });
    const res = (data ?? {}) as { ok?: boolean; version?: number };
    if (error || !res.ok) {
      if (error) console.error("[publishImportRevert:deck]", r.pageId, error.message);
      out.push({ pageId: r.pageId, result: "FAILED" });
      continue;
    }
    await admin.from("admin_audit_log").insert({
      actor_user_id: userId,
      action: "content_draft_published",
      target_user_id: null,
      details: { page_id: r.pageId, version: res.version, import_id: importId, import_revert: true, resource: "flashcards", change_kind: "nao_esclarecida" },
    });
    out.push({ pageId: r.pageId, result: "ok", version: Number(res.version ?? 0) });
  }
  revalidatePath(`/admin/importar/${importId}`);
  return out.sort((a, b) => a.pageId - b.pageId);
}
