"use server";

// Content preview — Etapa 6: restore a version (Karina's approved plan, test environment only).
// Restoring NEVER publishes: it turns the version into the page's draft (content_version_restore_to_draft), which is
// then previewed and published with the normal "Salvar e publicar" (content_draft_publish: in place by id, a version
// recorded with source 'restore', the answer-key confirmation applying as for any other draft). Every result is
// RETURNED, never thrown: thrown Server Action messages are redacted in production.

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isDraftEligible } from "@/lib/content-drafts/shared";
import { restoreErrorFrom, restoreReportFrom, type RestoreResult } from "@/lib/content-drafts/versions";

const CONTENT_ROLES = ["super_admin", "content_admin"];

async function requireContentEditor(): Promise<{ userId: string } | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !CONTENT_ROLES.includes(profile.role as string)) return null;
  return { userId: user.id };
}

/**
 * "Restaurar esta versão": version N (the page as published by that publication) or 0 (the original, before the first
 * recorded publication) becomes the page's draft. Refused when the page already has a draft, when the version is the
 * page as it is now, or when it cannot be restored safely (see the database function). Students see nothing change.
 */
export async function restoreContentVersion(pageId: number, version: number): Promise<RestoreResult> {
  const editor = await requireContentEditor();
  if (!editor) return { ok: false, error: "NOT_ALLOWED" };
  if (!Number.isInteger(pageId) || pageId <= 0 || !Number.isInteger(version) || version < 0) {
    return { ok: false, error: "NO_VERSION" };
  }

  const admin = createAdminClient();
  const { data: page } = await admin.from("pages").select("id, type, track_id, slug").eq("id", pageId).maybeSingle();
  if (!page || !isDraftEligible(page as { type: string; track_id: number | null; slug: string })) {
    return { ok: false, error: "NOT_ELIGIBLE" };
  }

  const { data, error } = await admin.rpc("content_version_restore_to_draft", {
    p_page_id: pageId,
    p_version: version,
    p_user: editor.userId,
    p_dry_run: false,
  });
  if (error || !data) {
    console.error("[restoreContentVersion]", pageId, version, error?.message);
    return { ok: false, error: "FAILED" };
  }
  const res = data as { ok: boolean; error?: string; revision?: number; questions_skipped?: unknown[] } & Parameters<typeof restoreReportFrom>[0];
  if (!res.ok) {
    const code = restoreErrorFrom(res.error);
    return code === "NOTHING_RESTORABLE"
      ? { ok: false, error: code, report: { questionsSkipped: restoreReportFrom(res).questionsSkipped } }
      : { ok: false, error: code };
  }

  const report = restoreReportFrom(res);
  await admin.from("admin_audit_log").insert({
    actor_user_id: editor.userId,
    action: "content_version_restored_to_draft",
    target_user_id: null,
    details: {
      page_id: pageId,
      restored_from: version,
      lessons_returning: report.lessonsReturning.map((l) => l.id),
      lessons_recreated: report.lessonsRecreated.length,
      questions_skipped: report.questionsSkipped.map((q) => q.id),
    },
  });
  revalidatePath("/admin/pages");
  revalidatePath(`/admin/pages/${pageId}/edit`);
  return { ok: true, revision: res.revision ?? 1, report };
}
