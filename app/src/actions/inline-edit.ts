"use server";

import { isPreviewRequest } from "@/lib/content-drafts/preview-request";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isCardChangeKind, type CardChangeKind } from "@/lib/card-change-kind";
import { safe } from "@/lib/sanitize";
import { isDraftEligible } from "@/lib/content-drafts/shared";
import { isDraftField, type QuickEdit, type QuickEditError } from "@/lib/content-drafts/quick-edit";
import { saveQuickEditToDraft } from "@/lib/content-drafts/quick-edit-save";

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
 * The result of a confirmed quick edit. RETURNED, never thrown: thrown Server Action messages are redacted in
 * production.
 *
 * Etapa 5 (Karina 2026-12-10): on a page that takes a draft (Resumos, Fórmula, Revalida Up, MedVoice, Questões,
 * Simulados…) the quick edit of the fields the draft holds (page title, lesson title / text, question statement /
 * alternatives / comment) is saved INTO the page's draft — the same row the Editor completo works on — and the
 * published page does not change until "Salvar e publicar". The cards of a Flashcards deck too, always (Karina
 * 2026-12-13). Navigation names, site texts and legal pages keep their direct save.
 */
export type InlineEditResult =
  | { ok: true; draft: false }
  | { ok: true; draft: true; pageId: number; revision: number; changed: boolean }
  | { ok: false; error: InlineEditError; label?: string; position?: number; letters?: string[] };

export type InlineEditError =
  | QuickEditError
  /** A direct save was refused: the page (one that takes no draft in the app) has a draft anyway. */
  | "PAGE_HAS_DRAFT"
  | "EMPTY"
  /** An AudioCard whose title and transcript are generated from a Flashcards group (`label`). */
  | "GENERATED"
  | "FAILED";

type DraftTarget = { pageId: number; pageType: string };

/** The page a pages / lessons / quiz_questions row belongs to (null for any other table or a row that is gone). */
async function pageIdOf(table: string, id: number): Promise<number | null> {
  if (table !== "pages" && table !== "lessons" && table !== "quiz_questions" && table !== "flashcard_items") return null;
  if (table === "pages") return id;
  const { data: row } = await createAdminClient().from(table).select("page_id").eq("id", id).maybeSingle();
  return (row?.page_id as number | undefined) ?? null;
}

/** The draft-eligible page the row belongs to, or null (the row is then saved directly, as before). */
async function draftTarget(table: string, id: number): Promise<DraftTarget | null> {
  // Questions joined the drafts in Etapa 3 (Karina 2026-12-10).
  const pageId = await pageIdOf(table, id);
  if (pageId == null) return null;
  const { data: page } = await createAdminClient().from("pages").select("id, type, track_id, slug").eq("id", pageId).maybeSingle();
  if (!page || !isDraftEligible(page as { type: string; track_id: number | null; slug: string })) return null;
  return { pageId, pageType: page.type as string };
}

/**
 * Defense in depth for the DIRECT saves: a page the app never gives a draft (a hub, an AudioCards page…) cannot have
 * one, but if it does, the published text is not changed under it (Karina 2026-12-10, condition 2).
 */
async function pageHasDraft(table: string, id: number): Promise<boolean> {
  const pageId = await pageIdOf(table, id);
  if (pageId == null) return false;
  const { data: draft, error } = await createAdminClient().from("content_drafts").select("page_id").eq("page_id", pageId).maybeSingle();
  // Database without the drafts table yet (before the patch): no draft can exist.
  if (error) return false;
  return !!draft;
}

/** One confirmed quick edit into the page's draft (+ the audit entry, with the value the draft held before). */
async function saveToDraft(
  actorId: string,
  target: DraftTarget,
  edit: QuickEdit,
  audit: { table: string; id: number; field: string },
): Promise<InlineEditResult> {
  // The value the editor started from is required: without it nothing could tell a stale edit from a current one
  // (a tab opened before this release sends none → the edit is refused, never applied blindly).
  if (typeof edit.expectedBefore !== "string") return { ok: false, error: "FIELD_CHANGED" };
  const saved = await saveQuickEditToDraft(target.pageId, target.pageType, edit, actorId);
  if (!saved.ok) return { ok: false, error: saved.error, position: saved.position, letters: saved.letters };
  if (saved.changed) {
    await writeAudit(actorId, {
      ...audit,
      before: saved.before,
      after: saved.after,
      draft: true,
      page_id: target.pageId,
      revision: saved.revision,
    });
  }
  return { ok: true, draft: true, pageId: target.pageId, revision: saved.revision, changed: saved.changed };
}

export async function updateScalarField(
  table: string,
  id: number,
  field: string,
  rawValue: string,
  changeKind?: CardChangeKind,
  /** The value the editor started from (what the screen showed). Required for the fields that go to a draft. */
  expectedBefore?: string,
): Promise<InlineEditResult> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) throw new Error("PREVIEW_READ_ONLY");
  const { user } = await requireAdmin();
  const key = `${table}.${field}`;
  if (!SCALAR_ALLOWED.has(key)) {
    throw new Error(`Campo não editável: ${key}`);
  }

  const isPlain = PLAIN_FIELDS.has(key);
  const cleanValue = isPlain ? rawValue.trim() : safe(rawValue);

  if (isPlain && cleanValue.length === 0) return { ok: false, error: "EMPTY" };

  const admin = createAdminClient();

  // Single source: an AudioCard linked to a Flashcards group has its title and transcript generated
  // from the cards. Edit the Flashcards instead (the database refuses the write anyway).
  if (table === "lessons" && (field === "body_html" || field === "title")) {
    const { data: linked } = await admin
      .from("flashcard_groups")
      .select("label")
      .eq("audiocard_lesson_id", id)
      .maybeSingle();
    if (linked) return { ok: false, error: "GENERATED", label: linked.label as string };
  }

  // Etapa 5: the fields a page's draft holds go INTO the draft; the published page does not change until the editor
  // publishes (the same "Salvar e publicar" as the Editor completo). Navigation names, site texts and
  // every other field — and the same fields of pages that take no draft — are saved directly, as before.
  if (isDraftField(table, field)) {
    const target = await draftTarget(table, id);
    if (target) {
      const edit: QuickEdit =
        table === "pages"
          ? { kind: "page-title", value: cleanValue, expectedBefore: expectedBefore as string }
          : table === "lessons"
            ? { kind: "lesson", lessonId: id, field: field as "title" | "body_html", value: cleanValue, expectedBefore: expectedBefore as string }
            : { kind: "question", questionId: id, field: field as "question" | "explanation_html", value: cleanValue, expectedBefore: expectedBefore as string };
      return saveToDraft(user.id, target, edit, { table, id, field });
    }
  }

  // A Flashcards card of a deck that takes drafts (Etapa 4): the edit ALWAYS goes into the deck's draft, card by id —
  // into the open draft (the Editor completo's unpublished changes are never overwritten, Karina's condition 2), or into
  // a new draft started from the deck as published when there is none (Karina 2026-12-13, Parte 2 answer 3: "Se não
  // existir um rascunho, o sistema deverá criar um automaticamente … nenhuma alteração deverá ser publicada sem minha
  // confirmação explícita"). Students keep the published card until "Salvar e publicar", where the change type
  // (Editorial / Clínica / Não informado) is chosen, as for any deck publication.
  if (table === "flashcard_items" && (field === "text" || field === "answer")) {
    const target = await draftTarget(table, id);
    if (target) {
      const edit: QuickEdit = { kind: "card", cardId: id, field: field as "text" | "answer", value: cleanValue, expectedBefore: expectedBefore as string };
      return saveToDraft(user.id, target, edit, { table, id, field });
    }
  }

  if (await pageHasDraft(table, id)) return { ok: false, error: "PAGE_HAS_DRAFT" };

  const { data: before, error: readErr } = await admin
    .from(table)
    .select(field)
    .eq("id", id)
    .single();
  if (readErr) throw new Error(readErr.message);
  const beforeValue = before
    ? (before as unknown as Record<string, unknown>)[field]
    : null;
  if (beforeValue === cleanValue) return { ok: true, draft: false };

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
  return { ok: true, draft: false };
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
  /** The value the editor started from (what the screen showed). Required: the alternatives go to the draft. */
  expectedBefore?: string,
): Promise<InlineEditResult> {
  // Content preview (Karina 2026-12-10): nothing a student does is recorded there — refused on the server.
  if (await isPreviewRequest()) throw new Error("PREVIEW_READ_ONLY");
  const { user } = await requireAdmin();
  const admin = createAdminClient();
  const cleanValue = safe(rawValue);

  // Etapa 5: the alternatives of a question of a page that takes a draft are saved into the draft. A quick edit never
  // adds, removes or moves an alternative nor touches the key; the letter written in the text must stay the letter
  // shown (the rule the publication enforces) — official Revalida questions included.
  const target = await draftTarget("quiz_questions", questionId);
  if (target) {
    return saveToDraft(
      user.id,
      target,
      { kind: "answer", questionId, answerIdx, field, value: cleanValue, expectedBefore: expectedBefore as string },
      { table: "quiz_questions", id: questionId, field: `answers[${answerIdx}].${field}` },
    );
  }

  if (await pageHasDraft("quiz_questions", questionId)) return { ok: false, error: "PAGE_HAS_DRAFT" };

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

  const beforeValue = answers[answerIdx][field];
  if (beforeValue === cleanValue) return { ok: true, draft: false };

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

  revalidatePath("/app", "layout");
  return { ok: true, draft: false };
}
