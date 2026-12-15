"use server";

/**
 * Conferência dos vínculos dos materiais (Karina 2026-12-14, section 6) — the admin's writes. Each one calls ONE
 * database function of schema-patch-conferencia-vinculos-2026-12-15 (service role; the function records who, when and
 * why in material_link_history) and nothing else: no action writes topic_content or the exception table itself, and
 * none picks a topic — the topic always comes from the person's choice, never from a material's name.
 *
 * Content roles only (super_admin, content_admin), re-checked inside every action. Every result is RETURNED, never
 * thrown: Server Action errors are redacted in production, so a thrown message would reach the screen as a generic failure.
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { cleanText, isExceptionStatus, isId, isIndicationScope, isLinkResource, rpcErrorCode, type VinculoErrorKey } from "@/lib/vinculos-materiais";

const CONTENT_ROLES = ["super_admin", "content_admin"];

export type VinculoResult = { ok: true } | { ok: false; error: VinculoErrorKey };

/** The signed-in content administrator's id, or null (signed out, or any other role). */
async function requireContentEditor(): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !CONTENT_ROLES.includes(profile.role as string)) return null;
  return user.id;
}

const invalid: VinculoResult = { ok: false, error: "invalid" };
const forbidden: VinculoResult = { ok: false, error: "forbidden" };

/** The outcome of a database call: success refreshes the screens that show the links; a failure is the function's own code. */
function finish(error: unknown): VinculoResult {
  if (error) return { ok: false, error: rpcErrorCode(error) ?? "failed" };
  revalidatePath("/admin/vinculos");
  revalidatePath("/admin");
  revalidatePath("/app", "layout"); // Meu Plano reads these links
  return { ok: true };
}

/** Links a published material to the topic the person chose. AudioCards are linked through their Flashcards group. */
export async function createMaterialLink(input: {
  resourceType: string;
  materialId: number;
  topicId: number;
  reason?: string | null;
}): Promise<VinculoResult> {
  const actor = await requireContentEditor();
  if (!actor) return forbidden;
  const reason = cleanText(input?.reason ?? "");
  if (!isLinkResource(input?.resourceType) || !isId(input?.materialId) || !isId(input?.topicId) || reason == null) return invalid;
  try {
    const { error } = await createAdminClient().rpc("material_link_create", {
      p_actor: actor,
      p_resource_type: input.resourceType,
      p_material_id: input.materialId,
      p_topic_id: input.topicId,
      p_reason: reason || null,
    });
    return finish(error);
  } catch {
    return { ok: false, error: "failed" };
  }
}

/** Moves one existing link to another topic (the material is the same). */
export async function moveMaterialLink(input: { linkId: number; topicId: number; reason?: string | null }): Promise<VinculoResult> {
  const actor = await requireContentEditor();
  if (!actor) return forbidden;
  const reason = cleanText(input?.reason ?? "");
  if (!isId(input?.linkId) || !isId(input?.topicId) || reason == null) return invalid;
  try {
    const { error } = await createAdminClient().rpc("material_link_move", {
      p_actor: actor,
      p_link_id: input.linkId,
      p_topic_id: input.topicId,
      p_reason: reason || null,
    });
    return finish(error);
  } catch {
    return { ok: false, error: "failed" };
  }
}

/** Removes one link. The reason is required (and recorded in the history). */
export async function removeMaterialLink(input: { linkId: number; reason: string }): Promise<VinculoResult> {
  const actor = await requireContentEditor();
  if (!actor) return forbidden;
  const reason = cleanText(input?.reason);
  if (!isId(input?.linkId) || reason == null) return invalid;
  if (!reason) return { ok: false, error: "MOTIVO_OBRIGATORIO" };
  try {
    const { error } = await createAdminClient().rpc("material_link_delete", {
      p_actor: actor,
      p_link_id: input.linkId,
      p_reason: reason,
    });
    return finish(error);
  } catch {
    return { ok: false, error: "failed" };
  }
}

/** Registers (or edits) the exception of a material kept without a link: its situation and a written justification. */
export async function setMaterialException(input: {
  resourceType: string;
  materialId: number;
  status: string;
  justification: string;
}): Promise<VinculoResult> {
  const actor = await requireContentEditor();
  if (!actor) return forbidden;
  const justification = cleanText(input?.justification);
  if (!isLinkResource(input?.resourceType) || !isId(input?.materialId) || !isExceptionStatus(input?.status) || justification == null) return invalid;
  if (!justification) return { ok: false, error: "JUSTIFICATIVA_OBRIGATORIA" };
  try {
    const { error } = await createAdminClient().rpc("material_exception_set", {
      p_actor: actor,
      p_resource_type: input.resourceType,
      p_material_id: input.materialId,
      p_status: input.status,
      p_justification: justification,
    });
    return finish(error);
  } catch {
    return { ok: false, error: "failed" };
  }
}

/** Removes the exception of a material (it goes back to "aguardando vinculação" unless it is linked). The reason is required. */
export async function clearMaterialException(input: { resourceType: string; materialId: number; reason: string }): Promise<VinculoResult> {
  const actor = await requireContentEditor();
  if (!actor) return forbidden;
  const reason = cleanText(input?.reason);
  if (!isLinkResource(input?.resourceType) || !isId(input?.materialId) || reason == null) return invalid;
  if (!reason) return { ok: false, error: "MOTIVO_OBRIGATORIO" };
  try {
    const { error } = await createAdminClient().rpc("material_exception_clear", {
      p_actor: actor,
      p_resource_type: input.resourceType,
      p_material_id: input.materialId,
      p_reason: reason,
    });
    return finish(error);
  } catch {
    return { ok: false, error: "failed" };
  }
}

/**
 * Sets (or changes) the Resumo indicated in Revisão — for a topic (one of the topic's own Resumos) or for an exam
 * question (any published Resumo) — chosen for pedagogical relevance (Karina 2026-12-15). A justification is required.
 */
export async function setReviewIndication(input: {
  scope: string;
  targetId: number;
  pageId: number;
  justification: string;
}): Promise<VinculoResult> {
  const actor = await requireContentEditor();
  if (!actor) return forbidden;
  const justification = cleanText(input?.justification);
  if (!isIndicationScope(input?.scope) || !isId(input?.targetId) || !isId(input?.pageId) || justification == null) return invalid;
  if (!justification) return { ok: false, error: "JUSTIFICATIVA_OBRIGATORIA" };
  try {
    const { error } = await createAdminClient().rpc("review_indication_set", {
      p_actor: actor,
      p_scope: input.scope,
      p_target_id: input.targetId,
      p_page_id: input.pageId,
      p_justification: justification,
    });
    return finish(error);
  } catch {
    return { ok: false, error: "failed" };
  }
}

/** Removes an indication (Revisão goes back to the default rules for it). The reason is required. */
export async function clearReviewIndication(input: { scope: string; targetId: number; reason: string }): Promise<VinculoResult> {
  const actor = await requireContentEditor();
  if (!actor) return forbidden;
  const reason = cleanText(input?.reason);
  if (!isIndicationScope(input?.scope) || !isId(input?.targetId) || reason == null) return invalid;
  if (!reason) return { ok: false, error: "MOTIVO_OBRIGATORIO" };
  try {
    const { error } = await createAdminClient().rpc("review_indication_clear", {
      p_actor: actor,
      p_scope: input.scope,
      p_target_id: input.targetId,
      p_reason: reason,
    });
    return finish(error);
  } catch {
    return { ok: false, error: "failed" };
  }
}
