"use server";

import { isPreviewRequest } from "@/lib/content-drafts/preview-request";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isCardChangeKind, type CardChangeKind } from "@/lib/card-change-kind";
import { safe } from "@/lib/sanitize";
import { mirrorQuizQuestionToFunnel } from "@/lib/simulado/mirror";

// (table, field) pairs that EditableText is allowed to write to.
// Membership in this set is the single source of truth — adding a new
// editable field requires adding an entry here.
const SCALAR_ALLOWED = new Set<string>([
  "pages.title",
  "lessons.title",
  "lessons.body_html",
  "quiz_questions.question",
  "quiz_questions.explanation_html",
  "flashcard_items.text",
  "flashcard_items.answer",
  "nav_items.label",
  "specialties.name",
  "study_types.label",
  "study_types.description",
  "simulado_sections.label",
  "site_content.value",
  "editable_pages.title",
  "editable_pages.body_html",
]);

// Plain-text fields trim + reject empty; everything else is HTML and goes through safe().
const PLAIN_FIELDS = new Set<string>([
  "pages.title",
  "lessons.title",
  "nav_items.label",
  "specialties.name",
  "study_types.label",
  "study_types.description",
  "simulado_sections.label",
  "site_content.value",
  "editable_pages.title",
]);

async function requireAdmin() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Não autenticado");
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  // Inline edits rewrite course and landing content through the service-role
  // client — content tier only, like the rest of the content editors.
  if (!profile || !["super_admin", "content_admin"].includes(profile.role as string)) throw new Error("Sem permissão");
  return { user, role: profile.role as string };
}

async function writeAudit(actorId: string, details: Record<string, unknown>) {
  const admin = createAdminClient();
  await admin.from("admin_audit_log").insert({
    actor_user_id: actorId,
    action: "inline_edit",
    target_user_id: null,
    details,
  });
}

/**
 * Edição rápida never writes into a page that has an Editor-completo draft (Karina 2026-12-10, condition 2): the
 * published text would change under the draft and the draft would later overwrite it. Returned, not thrown, so the
 * message survives production's redaction of Server Action errors.
 */
export type InlineEditRefusal = { ok: false; error: "PAGE_HAS_DRAFT" };

async function pageHasDraft(table: string, id: number): Promise<boolean> {
  if (table !== "pages" && table !== "lessons") return false;
  const admin = createAdminClient();
  let pageId: number | null = table === "pages" ? id : null;
  if (table === "lessons") {
    const { data: lesson } = await admin.from("lessons").select("page_id").eq("id", id).maybeSingle();
    pageId = (lesson?.page_id as number | undefined) ?? null;
  }
  if (pageId == null) return false;
  const { data: draft, error } = await admin.from("content_drafts").select("page_id").eq("page_id", pageId).maybeSingle();
  // Database without the drafts table yet (before the patch): no draft can exist.
  if (error) return false;
  return !!draft;
}

export async function updateScalarField(
  table: string,
  id: number,
  field: string,
  rawValue: string,
  changeKind?: CardChangeKind,
): Promise<InlineEditRefusal | undefined> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) throw new Error("PREVIEW_READ_ONLY");
  const { user } = await requireAdmin();
  const key = `${table}.${field}`;
  if (!SCALAR_ALLOWED.has(key)) {
    throw new Error(`Campo não editável: ${key}`);
  }

  if (await pageHasDraft(table, id)) return { ok: false, error: "PAGE_HAS_DRAFT" };

  const isPlain = PLAIN_FIELDS.has(key);
  const cleanValue = isPlain ? rawValue.trim() : safe(rawValue);

  if (isPlain && cleanValue.length === 0) {
    throw new Error("O campo não pode ficar vazio");
  }

  const admin = createAdminClient();

  // Single source: an AudioCard linked to a Flashcards group has its title and transcript generated
  // from the cards. Edit the Flashcards instead (the database refuses the write anyway).
  if (table === "lessons" && (field === "body_html" || field === "title")) {
    const { data: linked } = await admin
      .from("flashcard_groups")
      .select("label")
      .eq("audiocard_lesson_id", id)
      .maybeSingle();
    if (linked) {
      throw new Error(`Este AudioCard é gerado a partir do grupo de Flashcards "${linked.label}". Edite os cartões em Flashcards.`);
    }
  }

  const { data: before, error: readErr } = await admin
    .from(table)
    .select(field)
    .eq("id", id)
    .single();
  if (readErr) throw new Error(readErr.message);
  const beforeValue = before
    ? (before as unknown as Record<string, unknown>)[field]
    : null;
  if (beforeValue === cleanValue) return undefined;

  // A card's text goes through edit_flashcard_card so the change log records who changed it, when, and
  // the type the editor chose. Not chosen = "não esclarecida": it waits for Karina, never assumed editorial.
  const isCard = table === "flashcard_items" && (field === "text" || field === "answer");
  const kind: CardChangeKind = isCardChangeKind(changeKind) ? changeKind : "nao_esclarecida";
  let error: { message: string; code?: string } | null = null;
  if (isCard) {
    ({ error } = await admin.rpc("edit_flashcard_card", {
      p_item_id: id, p_field: field, p_value: cleanValue, p_kind: kind, p_actor: user.id, p_source: "editor",
    }));
    // Database without the change-log patch: plain update, as before.
    if (error?.code === "PGRST202") ({ error } = await admin.from(table).update({ [field]: cleanValue }).eq("id", id));
  } else {
    ({ error } = await admin.from(table).update({ [field]: cleanValue }).eq("id", id));
  }
  if (error) throw new Error(error.message);

  await writeAudit(user.id, {
    table,
    id,
    field,
    before: beforeValue,
    after: cleanValue,
    ...(isCard ? { change_kind: kind } : {}),
  });

  // The free simulado keeps its own copy of these 100 questions and has no
  // editing surface of its own, so a member-side edit has to be pushed across or
  // leads keep reading the old text. No-op for every other quiz page.
  if (table === "quiz_questions") await mirrorEdited(id);

  revalidatePath("/app", "layout");
  // Site strings render on every public page via the root-layout provider; the
  // ISR'd marketing routes (home "/", the Revalida page "/revalida" and "/loja")
  // cache their output, so bust them so edits show immediately. Dynamic public
  // pages (auth) re-read on every request.
  if (table === "site_content") {
    revalidatePath("/");
    revalidatePath("/revalida");
    revalidatePath("/loja");
    revalidatePath("/medhelp-60d");
  }
  // Legal pages (privacidade/termos) are ISR too — bust both so edits show now.
  if (table === "editable_pages") {
    revalidatePath("/privacidade");
    revalidatePath("/termos");
  }
}

interface QuizAnswer {
  text: string;
  correct: boolean;
  feedback: string;
}

export async function updateQuizAnswerField(
  questionId: number,
  answerIdx: number,
  field: "text" | "feedback",
  rawValue: string,
): Promise<void> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) throw new Error("PREVIEW_READ_ONLY");
  const { user } = await requireAdmin();
  const admin = createAdminClient();

  const { data: row, error: readErr } = await admin
    .from("quiz_questions")
    .select("answers")
    .eq("id", questionId)
    .single();
  if (readErr || !row) throw new Error("Questão não encontrada");

  const answers = ((row.answers as QuizAnswer[]) ?? []).map((a) => ({ ...a }));
  if (answerIdx < 0 || answerIdx >= answers.length) {
    throw new Error("Índice de alternativa inválido");
  }

  const cleanValue = safe(rawValue);
  const beforeValue = answers[answerIdx][field];
  if (beforeValue === cleanValue) return undefined;

  answers[answerIdx] = { ...answers[answerIdx], [field]: cleanValue };

  const { error } = await admin
    .from("quiz_questions")
    .update({ answers })
    .eq("id", questionId);
  if (error) throw new Error(error.message);

  await writeAudit(user.id, {
    table: "quiz_questions",
    id: questionId,
    field: `answers[${answerIdx}].${field}`,
    before: beforeValue,
    after: cleanValue,
  });

  await mirrorEdited(questionId);

  revalidatePath("/app", "layout");
}

// Mirror a member-copy edit into the free funnel's twin row. Deliberately never
// throws: the member edit is already saved and correct, and failing the action
// here would tell an admin their save failed when it did not. A row the mirror
// can't convert is left stale rather than half-written — see lib/simulado/mirror.
async function mirrorEdited(questionId: number): Promise<void> {
  try {
    const { mirrored } = await mirrorQuizQuestionToFunnel(questionId);
    if (mirrored > 0) revalidatePath("/simulado-revalida");
  } catch (err) {
    console.error("[inline-edit] simulado funnel mirror failed", questionId, err);
  }
}
