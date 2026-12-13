"use server";

// Importação I1 — Questões oficiais do Revalida, individual e em lote (Karina 2026-12-11, message 1a263313234b1369).
// The Word file is read in the browser (lib/import/docx-reader + questoes-oficiais); these actions receive the
// parsed questions, rebuild every HTML on the server (never trusting the browser's HTML), match them with the
// registrations and write page DRAFTS. Nothing here publishes on its own: publication is the preview's
// content_draft_publish, per page, after her confirmation, with every Etapa 3 rule (a page with an answer-key change
// or an annulment is published from the page editor, where the reason is asked).
// Every result is RETURNED, never thrown (thrown Server Action messages are redacted in production).

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildOfficialQuestion, IMPORT_IMAGE_SCHEME, withInternalLetter, type ParsedQuestion } from "@/lib/import/questoes-oficiais";
import { promoteDraftQuestionImages, removeDraftQuestionImages, storeDraftQuestionImage } from "@/lib/content-drafts/draft-question-images-server";
import { draftQuestionImagePathsOf, MAX_QUESTION_IMAGE_BYTES } from "@/lib/content-drafts/draft-question-images-shared";
import { todayKeyBR } from "@/lib/br-date";
import {
  ALL_BLOCKS,
  analyzeItem,
  classificationLine,
  distribution,
  duplicateKeys,
  isWritable,
  liveStemText,
  stemWords,
  type AnalysisContext,
  type BlockSelection,
  type ExamRow,
  type ImportOption,
  type ItemAnalysis,
  type PageInfo,
  type RegisteredEdition,
  type ParsedItem,
  type TopicRow,
  publishedFigureUrls,
} from "@/lib/import/analise-questoes";
import { isDraftEligible, normalizePayload, type DraftPayload, type DraftQuestion } from "@/lib/content-drafts/shared";
import type {
  AnalyzeResult,
  CancelResult,
  ImportFileInput,
  ImportImageInput,
  ItemChoice,
  PageSummary,
  PublishPageResult,
  PublishResult,
  RestoreResult,
  WithdrawResult,
  WritePageResult,
  WriteResult,
} from "@/lib/import/tipos-importacao";

const CONTENT_ROLES = ["super_admin", "content_admin"];
const MAX_QUESTIONS = 300;
/** Pages that hold copies but are never edited through a draft. */
const ARCHIVE_SLUGS = new Set(["questoes-arquivadas", "questoes-copias-despublicadas"]);

type Admin = ReturnType<typeof createAdminClient>;

async function requireContentEditor(): Promise<{ userId: string } | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !CONTENT_ROLES.includes(profile.role as string)) return null;
  return { userId: user.id };
}

function validInput(input: ImportFileInput): boolean {
  return (
    !!input &&
    typeof input.fileName === "string" &&
    input.fileName.length > 0 &&
    input.fileName.length <= 255 &&
    typeof input.fileSha256 === "string" &&
    /^[0-9a-f]{64}$/.test(input.fileSha256) &&
    Number.isInteger(input.fileSize) &&
    input.fileSize > 0 &&
    (input.mode === "individual" || input.mode === "lote") &&
    Array.isArray(input.questions)
  );
}

function cleanBlocks(b: Partial<BlockSelection> | null | undefined): BlockSelection {
  if (!b || typeof b !== "object") return { ...ALL_BLOCKS };
  return {
    enunciado: b.enunciado !== false,
    alternativas: b.alternativas !== false,
    comentario: b.comentario !== false,
    analise: b.analise !== false,
    pega: b.pega !== false,
    resumo: b.resumo !== false,
  };
}

/** All rows of a query, past PostgREST's 1000-row cap. */
async function allRows<T>(fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await fetchPage(from, from + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Only the site's own CDN is read (the addresses come from published HTML): anything else counts as unreadable,
 *  so the document's figure is treated as new and goes through the protected storage. */
function isOwnCdn(url: string): boolean {
  try {
    const cdn = new URL((process.env.BUNNY_CDN_BASE || "https://medhelpspace.b-cdn.net").replace(/\/$/, ""));
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && u.origin === cdn.origin;
  } catch {
    return false;
  }
}

async function sha256Of(url: string): Promise<string | null> {
  if (!isOwnCdn(url)) return null;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    return createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex");
  } catch {
    return null;
  }
}

type LoadedContext = AnalysisContext & { pageSummaries: Map<number, PageSummary> };

/** The registrations, copies, pages, drafts, topics and image hashes the file's questions need. */
async function loadContext(admin: Admin, items: ParsedItem[]): Promise<LoadedContext> {
  const keys = new Set(items.filter((i) => i.parsed.edition && i.parsed.number).map((i) => `${i.parsed.edition}#${i.parsed.number}`));
  const editions = [...new Set(items.map((i) => i.parsed.edition).filter((e): e is string => !!e))];

  const examRows = editions.length
    ? await allRows<{ id: number; edition: string; number: number; booklet: string | null; annulled: boolean; topic_id: number | null }>((a, b) =>
        admin.from("exam_questions").select("id, edition, number, booklet, annulled, topic_id").in("edition", editions).order("id").range(a, b),
      )
    : [];
  const wanted = examRows.filter((e) => keys.has(`${e.edition}#${e.number}`));
  const ids = wanted.map((e) => Number(e.id));

  const secondary: { exam_question_id: number; topic_id: number }[] = [];
  const copies: { id: number; page_id: number; question: string; answers: { text: string; correct: boolean; feedback: string }[]; media_url: string | null; explanation_html: string | null; exam_question_id: number }[] = [];
  for (const part of chunks(ids, 200)) {
    const { data: s } = await admin.from("exam_question_secondary_topics").select("exam_question_id, topic_id").in("exam_question_id", part);
    secondary.push(...((s ?? []) as typeof secondary));
    const c = await allRows<(typeof copies)[number]>((a, b) =>
      admin.from("quiz_questions").select("id, page_id, question, answers, media_url, explanation_html, exam_question_id").in("exam_question_id", part).order("id").range(a, b),
    );
    copies.push(...c);
  }

  type Sp = { name: string; group_label: string | null };
  const topicRows = await allRows<{ id: number; name: string; source_page_id: number | null; specialty: Sp | Sp[] | null }>((a, b) =>
    admin.from("topics").select("id, name, source_page_id, specialty:specialties(name, group_label)").order("id").range(a, b),
  );
  const topics: TopicRow[] = topicRows.map((t) => {
    // many-to-one embed: one object at runtime (the generated type says array)
    const sp = Array.isArray(t.specialty) ? t.specialty[0] ?? null : t.specialty;
    return {
      id: Number(t.id),
      name: t.name,
      specialty: sp?.name ?? null,
      area: sp?.group_label ?? null,
      sourcePageId: t.source_page_id != null ? Number(t.source_page_id) : null,
    };
  });

  const pageIds = [...new Set([...copies.map((c) => Number(c.page_id)), ...topics.map((t) => t.sourcePageId).filter((x): x is number => x != null)])];
  const pages = new Map<number, PageInfo>();
  const pageSummaries = new Map<number, PageSummary>();
  for (const part of chunks(pageIds, 200)) {
    const { data: ps } = await admin.from("pages").select("id, slug, title, status, type, track_id").in("id", part);
    const { data: ds } = await admin.from("content_drafts").select("page_id").in("page_id", part);
    const withDraft = new Set((ds ?? []).map((d) => Number(d.page_id)));
    for (const p of ps ?? []) {
      const id = Number(p.id);
      const eligible = isDraftEligible({ type: p.type as string, track_id: (p.track_id as number | null) ?? null, slug: p.slug as string }) && !ARCHIVE_SLUGS.has(p.slug as string);
      pages.set(id, { id, slug: p.slug as string, title: p.title as string, status: p.status as string, eligible, hasDraft: withDraft.has(id) });
      pageSummaries.set(id, { id, slug: p.slug as string, title: p.title as string, status: p.status as string });
    }
  }

  const exams = new Map<string, ExamRow>();
  for (const e of wanted) {
    const id = Number(e.id);
    exams.set(`${e.edition}#${e.number}`, {
      id,
      edition: e.edition,
      number: Number(e.number),
      booklet: e.booklet,
      annulled: !!e.annulled,
      topicId: e.topic_id != null ? Number(e.topic_id) : null,
      secondary: secondary.filter((s) => Number(s.exam_question_id) === id).map((s) => Number(s.topic_id)),
      copies: copies
        .filter((c) => Number(c.exam_question_id) === id)
        .map((c) => ({
          questionId: Number(c.id),
          pageId: Number(c.page_id),
          content: {
            question: c.question ?? "",
            answers: (c.answers ?? []).map((a) => ({ text: a.text ?? "", correct: !!a.correct, feedback: a.feedback ?? "" })),
            media_url: c.media_url || null,
            explanation_html: c.explanation_html || null,
            annulled: !!e.annulled,
          },
        })),
    });
  }

  // Published figures (stem and comment) of the questions whose document carries a figure: compared by SHA-256
  // (identical = kept at its published address; new or different = protected storage until publication).
  const imageHashes = new Map<string, string | null>();
  const urls = new Set<string>();
  for (const it of items) {
    if (!it.built || !(it.built.stemImages.length + it.built.commentImages.length) || !it.parsed.edition || !it.parsed.number) continue;
    for (const c of exams.get(`${it.parsed.edition}#${it.parsed.number}`)?.copies ?? []) for (const u of publishedFigureUrls(c.content)) urls.add(u);
  }
  for (const part of chunks([...urls], 6)) {
    const hashes = await Promise.all(part.map(sha256Of));
    part.forEach((u, i) => imageHashes.set(u, hashes[i]));
  }

  // Every registered edition (identification: the number must exist in its edition; a new edition comes after the
  // last one) and the statements the correspondence check compares with (point 6).
  const allExams = await allRows<{ id: number; edition: string; number: number; booklet: string | null }>((a, b) =>
    admin.from("exam_questions").select("id, edition, number, booklet").order("id").range(a, b),
  );
  const editionMap = new Map<string, RegisteredEdition>();
  for (const e of allExams) {
    const r = editionMap.get(e.edition);
    if (!r) editionMap.set(e.edition, { max: Number(e.number), booklet: e.booklet, count: 1 });
    else {
      r.max = Math.max(r.max, Number(e.number));
      r.count = (r.count ?? 0) + 1;
    }
  }
  const hasNew = items.some((i) => !!i.parsed.edition && !!i.parsed.number && !exams.has(`${i.parsed.edition}#${i.parsed.number}`));
  // statements: the doc's registered editions; every edition when the file has a question not registered yet
  const stemEditions = new Set(hasNew ? [...editionMap.keys()] : editions.filter((e) => editionMap.has(e)));
  const stemExamIds = allExams.filter((e) => stemEditions.has(e.edition));
  const byExamId = new Map(stemExamIds.map((e) => [Number(e.id), e]));
  const editionStems = new Map<string, Map<number, string[]>>();
  for (const part of chunks([...byExamId.keys()], 300)) {
    const rows = await allRows<{ exam_question_id: number; question: string }>((a, b) =>
      admin.from("quiz_questions").select("exam_question_id, question").in("exam_question_id", part).order("id").range(a, b),
    );
    for (const r of rows) {
      const e = byExamId.get(Number(r.exam_question_id));
      if (!e) continue;
      const m = editionStems.get(e.edition) ?? new Map<number, string[]>();
      if (!m.has(Number(e.number))) m.set(Number(e.number), stemWords(liveStemText(r.question ?? "")));
      editionStems.set(e.edition, m);
    }
  }

  // Official Inep rectifications already recorded on these copies (an old document never undoes them, point 7).
  const officialKeyChanged = new Set<number>();
  const copyIds = copies.map((c) => Number(c.id));
  for (const part of chunks(copyIds, 300)) {
    const { data: kc } = await admin.from("quiz_answer_key_changes").select("question_id").eq("kind", "retificacao_inep").in("question_id", part);
    for (const k of kc ?? []) officialKeyChanged.add(Number(k.question_id));
  }

  return {
    exams,
    topics,
    pages,
    imageHashes,
    answersRecorded: new Map(),
    pageSummaries,
    editions: editionMap,
    editionStems,
    officialKeyChanged,
    today: todayKeyBR(),
  };
}

function parsedItems(questions: ParsedQuestion[], choices?: Map<number, ItemChoice>): ParsedItem[] {
  return questions.map((original) => {
    const letter = choices?.get(original.seq)?.internalLetter;
    const parsed = withInternalLetter(original, typeof letter === "string" && /^[A-E]$/.test(letter) ? letter : null);
    const r = buildOfficialQuestion(parsed);
    return r.ok ? { parsed, built: r.built, buildErrors: [] } : { parsed, built: null, buildErrors: r.errors };
  });
}

async function analyzeAll(
  admin: Admin,
  questions: ParsedQuestion[],
  choices: Map<number, ItemChoice>,
): Promise<{ items: ParsedItem[]; analyses: ItemAnalysis[]; ctx: LoadedContext }> {
  const items = parsedItems(questions, choices);
  const ctx = await loadContext(admin, items);
  const dups = duplicateKeys(questions);
  const run = () =>
    items.map((it) => {
      const c = choices.get(it.parsed.seq);
      return analyzeItem(it, ctx, {
        duplicateKeys: dups,
        blocks: c ? cleanBlocks(c.blocks) : undefined,
        topicOverride: c?.topicOverride ?? null,
        distinctFrom: typeof c?.distinctFrom === "string" && /^20\d{2}(\.[12])?#\d{1,3}$/.test(c.distinctFrom) ? c.distinctFrom : null,
      });
    });
  let analyses = run();
  // Answers already recorded, only where the key or the annulment changes (shown with the Etapa 3 rule).
  const needs = [...new Set(analyses.flatMap((a) => a.targets.filter((t) => t.questionId != null && (t.keyChange || t.annulChange)).map((t) => t.questionId as number)))];
  if (needs.length) {
    for (const id of needs) {
      const { count } = await admin.from("quiz_attempts").select("id", { count: "exact", head: true }).eq("question_id", id);
      ctx.answersRecorded.set(id, count ?? 0);
    }
    analyses = run();
  }
  return { items, analyses, ctx };
}

function sanitizeQuestions(input: ImportFileInput): ParsedQuestion[] | null {
  if (!validInput(input)) return null;
  if (input.questions.length > MAX_QUESTIONS) return null;
  // seq is the item's identity on the screen: it must be 1..n, unique.
  const seqs = new Set<number>();
  for (const q of input.questions) {
    if (!q || typeof q !== "object" || !Number.isInteger(q.seq) || seqs.has(q.seq)) return null;
    seqs.add(q.seq);
  }
  return input.questions;
}

/** Análise prévia: nothing is written. */
export async function analyzeImport(input: ImportFileInput, choices: ItemChoice[] = []): Promise<AnalyzeResult> {
  try {
    if (!(await requireContentEditor())) return { ok: false, error: "FORBIDDEN" };
    if (Array.isArray(input?.questions) && input.questions.length > MAX_QUESTIONS) return { ok: false, error: "TOO_MANY", count: input.questions.length };
    const questions = sanitizeQuestions(input);
    if (!questions) return { ok: false, error: "INVALID_INPUT" };
    if (input.mode === "individual" && questions.length !== 1) return { ok: false, error: "MODE_MISMATCH", count: questions.length };
    const admin = createAdminClient();
    const { analyses, ctx } = await analyzeAll(admin, questions, new Map(choices.map((c) => [c.seq, c])));

    const { data: prev } = await admin
      .from("content_imports")
      .select("id, created_at, file_name, status")
      .eq("file_sha256", input.fileSha256)
      .order("created_at", { ascending: false })
      .limit(10);
    const pageIds = new Set(analyses.flatMap((a) => a.targets.map((t) => t.pageId)));
    const pages: Record<number, PageSummary> = {};
    for (const id of pageIds) {
      const p = ctx.pageSummaries.get(id);
      if (p) pages[id] = p;
    }
    return {
      ok: true,
      items: analyses,
      distribution: distribution(analyses),
      previousImports: (prev ?? []).map((p) => ({ id: Number(p.id), createdAt: p.created_at as string, fileName: p.file_name as string, status: p.status as string })),
      topics: ctx.topics
        .filter((t) => t.sourcePageId != null)
        .map((t) => ({ id: t.id, label: classificationLine(t), pageId: t.sourcePageId }))
        .sort((a, b) => a.label.localeCompare(b.label, "pt-BR")),
      pages,
    };
  } catch (e) {
    console.error("[analyzeImport]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

/** One page's draft: the published page with the imported questions replaced in place (same ids) or added. */
function buildPagePayload(live: DraftPayload, entries: { analysis: ItemAnalysis; target: ItemAnalysis["targets"][number] }[]): DraftPayload {
  const questions: DraftQuestion[] = (live.questions ?? []).map((q) => ({ ...q }));
  for (const { analysis, target } of entries) {
    const a = target.after;
    if (target.questionId != null) {
      const i = questions.findIndex((q) => q.id === target.questionId);
      if (i < 0) throw new Error(`question ${target.questionId} not on page ${target.pageId}`);
      questions[i] = {
        ...questions[i],
        question: a.question,
        answers: a.answers.map((x) => ({ text: x.text, correct: x.correct, feedback: x.feedback ?? "" })),
        media_url: a.media_url,
        explanation_html: a.explanation_html,
        annulled: a.annulled,
      };
    } else {
      questions.push({
        id: null,
        question: a.question,
        answers: a.answers.map((x) => ({ text: x.text, correct: x.correct, feedback: x.feedback ?? "" })),
        media_url: a.media_url,
        explanation_html: a.explanation_html,
        annulled: a.annulled,
        exam_new: {
          edition: analysis.edition as string,
          number: analysis.number as number,
          booklet: analysis.booklet,
          topic_id: analysis.newTopicId as number,
          secondary_topic_ids: analysis.newSecondaryIds,
        },
      });
    }
  }
  return normalizePayload({ ...live, questions });
}

// ── figures of new questions (stored protected per page, Etapa 4 model) ──

const PLACEHOLDER_RE = new RegExp(`${IMPORT_IMAGE_SCHEME}([0-9a-f]{64})`, "g");
const MAX_IMPORT_IMAGES = 40;

function placeholdersOf(c: { media_url: string | null; question: string; explanation_html: string | null }): string[] {
  const out = new Set<string>();
  for (const text of [c.media_url ?? "", c.question ?? "", c.explanation_html ?? ""]) for (const m of text.matchAll(PLACEHOLDER_RE)) out.add(m[1]);
  return [...out];
}

/** The figures the browser sent: decoded, and kept only when the bytes are the ones the file named (sha256). */
function decodeImages(images: ImportImageInput[] | undefined): Map<string, { bytes: Uint8Array; contentType: string; name: string }> | null {
  const out = new Map<string, { bytes: Uint8Array; contentType: string; name: string }>();
  if (images === undefined) return out;
  if (!Array.isArray(images) || images.length > MAX_IMPORT_IMAGES) return null;
  for (const im of images) {
    if (!im || typeof im.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(im.sha256) || typeof im.data !== "string") return null;
    if (im.data.length > Math.ceil((MAX_QUESTION_IMAGE_BYTES * 4) / 3) + 4) return null;
    const bytes = new Uint8Array(Buffer.from(im.data, "base64"));
    if (createHash("sha256").update(bytes).digest("hex") !== im.sha256) return null;
    out.set(im.sha256, { bytes, contentType: typeof im.contentType === "string" ? im.contentType : "", name: typeof im.name === "string" ? im.name.slice(0, 120) : "figura" });
  }
  return out;
}

const swapPlaceholders = (text: string | null, refs: Map<string, string>) =>
  text == null ? text : text.replace(PLACEHOLDER_RE, (all, h: string) => refs.get(h) ?? all);

/** "Importar para os rascunhos": the selected items go to the drafts of their pages, one page at a time. */
export async function writeImportDrafts(input: ImportFileInput, choices: ItemChoice[], option: ImportOption, images?: ImportImageInput[]): Promise<WriteResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const questions = sanitizeQuestions(input);
    if (!questions) return { ok: false, error: input?.questions?.length > MAX_QUESTIONS ? "TOO_MANY" : "INVALID_INPUT" };
    if (input.mode === "individual" && questions.length !== 1) return { ok: false, error: "MODE_MISMATCH" };
    if (!["ambos", "somente_novos", "somente_existentes"].includes(option)) return { ok: false, error: "INVALID_INPUT" };
    const chosen = new Map(choices.filter((c) => c && Number.isInteger(c.seq)).map((c) => [c.seq, c]));
    const imageBytes = decodeImages(images);
    if (!imageBytes) return { ok: false, error: "INVALID_INPUT" };
    const admin = createAdminClient();
    // The analysis is redone here, on the server, from the file's questions: what is written never comes from
    // the browser's view of it.
    const { analyses } = await analyzeAll(admin, questions, chosen);

    const selected = analyses.filter((a) => {
      const c = chosen.get(a.seq);
      return !!c?.include && isWritable(a, option, cleanBlocks(c.blocks));
    });
    if (selected.length === 0) return { ok: false, error: "NOTHING_SELECTED" };
    const skippedItems = [...chosen.values()].filter((c) => c.include && !selected.some((a) => a.seq === c.seq)).map((c) => c.seq);

    const totals: Record<string, number> = { novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0, selecionados: selected.length };
    for (const a of analyses) totals[a.status] += 1;
    const { data: imp, error: impErr } = await admin
      .from("content_imports")
      .insert({
        resource: "questoes_oficiais",
        mode: input.mode,
        file_name: input.fileName,
        file_sha256: input.fileSha256,
        file_size: input.fileSize,
        template_version: input.templateVersion,
        totals,
        created_by: editor.userId,
      })
      .select("id")
      .single();
    if (impErr || !imp) return { ok: false, error: "FAILED" };
    const importId = Number(imp.id);

    // group by page
    const byPage = new Map<number, { analysis: ItemAnalysis; target: ItemAnalysis["targets"][number] }[]>();
    for (const a of selected) {
      for (const t of a.targets) {
        if (t.skipped || t.changed.length === 0) continue;
        const list = byPage.get(t.pageId) ?? [];
        list.push({ analysis: a, target: t });
        byPage.set(t.pageId, list);
      }
    }

    const results: WritePageResult[] = [];
    for (const [pageId, entries] of [...byPage].sort((x, y) => x[0] - y[0])) {
      const { data: live, error: snapErr } = await admin.rpc("content_page_snapshot", { p_page_id: pageId });
      if (snapErr || !live) {
        results.push({ pageId, items: entries.length, result: "FAILED" });
        continue;
      }
      // the figures of the new questions of this page: stored once each, protected, under this page
      const needed = [...new Set(entries.flatMap(({ target }) => placeholdersOf(target.after)))];
      if (needed.some((h) => !imageBytes.has(h))) {
        results.push({ pageId, items: entries.length, result: "IMAGE_MISSING" });
        continue;
      }
      const refs = new Map<string, string>();
      const storedPaths: string[] = [];
      let storeFailed = false;
      for (const h of needed) {
        const img = imageBytes.get(h)!;
        const r = await storeDraftQuestionImage(pageId, { bytes: img.bytes, mime: img.contentType, filename: img.name });
        if (!r.ok) {
          console.error("[writeImportDrafts] image", pageId, r.error);
          storeFailed = true;
          break;
        }
        refs.set(h, r.ref);
        storedPaths.push(r.path);
      }
      if (storeFailed) {
        await removeDraftQuestionImages(storedPaths);
        results.push({ pageId, items: entries.length, result: "FAILED" });
        continue;
      }
      const pageEntries = needed.length
        ? entries.map((e) => ({ ...e, target: { ...e.target, after: { ...e.target.after, media_url: swapPlaceholders(e.target.after.media_url, refs), question: swapPlaceholders(e.target.after.question, refs) ?? e.target.after.question, explanation_html: swapPlaceholders(e.target.after.explanation_html, refs) } } }))
        : entries;
      let payload: DraftPayload;
      try {
        payload = buildPagePayload(live as DraftPayload, pageEntries);
        if (JSON.stringify(payload).includes(IMPORT_IMAGE_SCHEME)) throw new Error("an image placeholder was left in the payload");
      } catch (e) {
        console.error("[writeImportDrafts] payload", pageId, e instanceof Error ? e.message : e);
        await removeDraftQuestionImages(storedPaths);
        results.push({ pageId, items: entries.length, result: "BASE_CHANGED" });
        continue;
      }
      const itemsLog = entries.map(({ analysis, target }) => ({
        edition: analysis.edition,
        number: analysis.number,
        question_id: target.questionId,
        change: target.questionId == null ? "nova" : "atualizada",
        blocks: target.changed,
        key_change: target.keyChange,
        annul_change: target.annulChange,
      }));
      const { data: w, error: wErr } = await admin.rpc("content_import_write_page", {
        p_import_id: importId,
        p_page_id: pageId,
        p_payload: payload,
        p_base: live,
        p_items: itemsLog,
        p_user: editor.userId,
      });
      const res = (w ?? {}) as { ok?: boolean; error?: string };
      if (wErr || !res.ok) {
        const code = res.error === "PAGE_HAS_DRAFT" || res.error === "BASE_CHANGED" || res.error === "NOT_ELIGIBLE" ? res.error : "FAILED";
        if (wErr) console.error("[writeImportDrafts] write", pageId, wErr.message);
        await removeDraftQuestionImages(storedPaths);
        results.push({ pageId, items: entries.length, result: code });
        continue;
      }
      results.push({ pageId, items: entries.length, result: "ok" });
    }

    await admin.from("admin_audit_log").insert({
      actor_user_id: editor.userId,
      action: "content_import_drafts_written",
      target_user_id: null,
      details: { import_id: importId, file_name: input.fileName, pages_ok: results.filter((r) => r.result === "ok").map((r) => r.pageId), pages_skipped: results.filter((r) => r.result !== "ok") },
    });
    revalidatePath("/admin/importar");
    return { ok: true, importId, pages: results, skippedItems };
  } catch (e) {
    console.error("[writeImportDrafts]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

type ImportPageRow = { page_id: number; draft_created_at: string; draft_revision: number; status: string; items: { edition: string | null; number: number | null; withdrawn?: boolean }[] };

/** Pages of an import that share a question (still in the drafts) form one group, published together (point 7). */
function publishGroups(rows: ImportPageRow[]): number[][] {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const open = rows.filter((r) => r.status === "rascunho");
  for (const r of open) parent.set(Number(r.page_id), Number(r.page_id));
  const firstPageOf = new Map<string, number>();
  for (const r of open) {
    for (const it of r.items ?? []) {
      if (it.withdrawn || it.edition == null || it.number == null) continue;
      const k = `${it.edition}#${it.number}`;
      const other = firstPageOf.get(k);
      if (other == null) firstPageOf.set(k, Number(r.page_id));
      else parent.set(find(Number(r.page_id)), find(other));
    }
  }
  const groups = new Map<number, number[]>();
  for (const r of open) {
    const root = find(Number(r.page_id));
    groups.set(root, [...(groups.get(root) ?? []), Number(r.page_id)].sort((x, y) => x - y));
  }
  return [...groups.values()];
}

const PUBLISH_KNOWN = ["BASE_CHANGED", "INVALID_QUESTION", "LETTER_MISMATCH", "OFFICIAL_EXISTS", "OFFICIAL_TOPIC"] as const;
function publishCode(error: string | undefined): PublishPageResult["result"] {
  return PUBLISH_KNOWN.find((k) => k === error) ?? (error === "KEY_CHANGE_UNCONFIRMED" ? "KEY_CHANGES" : error === "DRAFT_CHANGED" ? "DRAFT_EDITED" : "FAILED");
}

/**
 * Publish pages of an import (one, the selected ones or every validated one). Each page goes through the same
 * content_draft_publish as the page editor. Pages that share a question are one group, published together in one
 * transaction, or not at all (every copy of a question changes at the same time; Karina 2026-12-11, point 7). A page
 * whose draft changes an answer key or an annulment is NOT published here: the reason and the kind are asked in the
 * page editor (Etapa 3 rule).
 */
export async function publishImportPages(importId: number, pageIds: number[]): Promise<PublishResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    if (!Number.isInteger(importId) || !Array.isArray(pageIds)) return { ok: false, error: "NOT_FOUND" };
    const admin = createAdminClient();
    const { data: rowsData } = await admin
      .from("content_import_pages")
      .select("page_id, draft_created_at, draft_revision, status, items")
      .eq("import_id", importId);
    if (!rowsData) return { ok: false, error: "NOT_FOUND" };
    const rows = rowsData as unknown as ImportPageRow[];
    const requested = new Set(pageIds.filter((p) => Number.isInteger(p)));
    const out: PublishPageResult[] = [];
    for (const id of requested) {
      const r = rows.find((x) => Number(x.page_id) === id);
      if (!r || r.status !== "rascunho") out.push({ pageId: id, result: "NO_DRAFT" });
    }
    for (const group of publishGroups(rows)) {
      if (!group.some((p) => requested.has(p))) continue;
      if (!group.every((p) => requested.has(p))) {
        for (const p of group) if (requested.has(p)) out.push({ pageId: p, result: "GROUP_INCOMPLETE", group });
        continue;
      }
      // every page of the group is checked before any is published
      const revisions: number[] = [];
      let refused: PublishPageResult | null = null;
      for (const pageId of group) {
        const row = rows.find((x) => Number(x.page_id) === pageId)!;
        const { data: d } = await admin.from("content_drafts").select("revision, created_at").eq("page_id", pageId).maybeSingle();
        if (!d || new Date(d.created_at as string).getTime() !== new Date(row.draft_created_at).getTime()) {
          refused = { pageId, result: "NO_DRAFT" };
          break;
        }
        const { data: kc, error: kcErr } = await admin.rpc("content_draft_key_changes", { p_page_id: pageId });
        if (kcErr) {
          refused = { pageId, result: "FAILED" };
          break;
        }
        if (Array.isArray(kc) && kc.length > 0) {
          refused = { pageId, result: "KEY_CHANGES" };
          break;
        }
        revisions.push(Number(d.revision));
      }
      // the protected figures of new questions reach the CDN (new names, checked byte for byte) before the
      // publication; any failure publishes nothing and puts the drafts back as they were
      const promoted: { revert: () => Promise<void>; cleanup: () => Promise<void> }[] = [];
      if (!refused) {
        const { data: slugs } = await admin.from("pages").select("id, slug").in("id", group);
        const slugOf = new Map((slugs ?? []).map((r) => [Number(r.id), String(r.slug)]));
        for (let i = 0; i < group.length; i++) {
          const pr = await promoteDraftQuestionImages(group[i], slugOf.get(group[i]) ?? `pagina-${group[i]}`, revisions[i]);
          if (!pr.ok) {
            console.error("[publishImportPages] images", group[i], pr.error);
            refused = { pageId: group[i], result: pr.error === "DRAFT_CHANGED" ? "DRAFT_EDITED" : "FAILED" };
            break;
          }
          promoted.push(pr);
        }
        if (refused) for (const pr of promoted.reverse()) await pr.revert();
      }
      if (!refused) {
        const { data, error } = await admin.rpc("content_import_publish_group", { p_page_ids: group, p_revisions: revisions, p_user: editor.userId });
        const res = (data ?? {}) as { ok?: boolean; error?: string; page_id?: number; pages?: { page_id: number; version: number }[] };
        if (error || !res.ok) {
          if (error) console.error("[publishImportPages] group", group, error.message);
          for (const pr of [...promoted].reverse()) await pr.revert();
          refused = { pageId: Number(res.page_id ?? group[0]), result: publishCode(res.error) };
        } else {
          for (const pr of promoted) await pr.cleanup();
          for (const pg of res.pages ?? []) {
            await admin.from("admin_audit_log").insert({
              actor_user_id: editor.userId,
              action: "content_draft_published",
              target_user_id: null,
              details: { page_id: Number(pg.page_id), version: pg.version, import_id: importId, group },
            });
            out.push({ pageId: Number(pg.page_id), result: "ok", version: Number(pg.version) });
          }
          continue;
        }
      }
      for (const p of group) out.push(p === refused.pageId ? { ...refused, group: group.length > 1 ? group : undefined } : { pageId: p, result: "GROUP_REFUSED", group });
    }
    revalidatePath("/admin/importar");
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, pages: out };
  } catch (e) {
    console.error("[publishImportPages]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

/**
 * "Retirar do rascunho" (Karina 2026-12-11, point 8): one imported question leaves the drafts of an open import, on
 * every page with a copy of it; the other questions stay. The question keeps its published content and its import
 * stays in the log, so the same file can import it again later. Refused when one of those drafts was edited after
 * the import.
 */
export async function withdrawImportedQuestion(importId: number, edition: string, number: number): Promise<WithdrawResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    if (!Number.isInteger(importId) || typeof edition !== "string" || !/^20\d{2}(\.[12])?$/.test(edition) || !Number.isInteger(number)) return { ok: false, error: "NOT_FOUND" };
    const admin = createAdminClient();
    const { data: pagesOf } = await admin.from("content_import_pages").select("page_id").eq("import_id", importId);
    const imagesBefore = await draftImagePaths(admin, (pagesOf ?? []).map((r) => Number(r.page_id)));
    const { data, error } = await admin.rpc("content_import_withdraw_question", { p_import_id: importId, p_edition: edition, p_number: number, p_user: editor.userId });
    const res = (data ?? {}) as { ok?: boolean; error?: string; page_id?: number; pages?: number[]; discarded?: number[] };
    if (error || !res.ok) {
      if (error) console.error("[withdrawImportedQuestion]", error.message);
      const code = res.error === "DRAFT_EDITED" || res.error === "IMPORT_CLOSED" || res.error === "NOT_FOUND" ? res.error : "FAILED";
      return { ok: false, error: code, pageId: res.page_id != null ? Number(res.page_id) : undefined };
    }
    await dropUnusedDraftImages(admin, imagesBefore);
    await admin.from("admin_audit_log").insert({
      actor_user_id: editor.userId,
      action: "content_import_question_withdrawn",
      target_user_id: null,
      details: { import_id: importId, edition, number, pages: res.pages ?? [], discarded: res.discarded ?? [] },
    });
    revalidatePath("/admin/importar");
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, pages: (res.pages ?? []).map(Number), discarded: (res.discarded ?? []).map(Number) };
  } catch (e) {
    console.error("[withdrawImportedQuestion]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

/** "Cancelar a importação": its drafts nobody edited since are discarded; published content is never touched. */
/** The protected figures named by the drafts of these pages (page id → storage paths). */
async function draftImagePaths(admin: Admin, pageIds: number[]): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  if (pageIds.length === 0) return out;
  const { data } = await admin.from("content_drafts").select("page_id, payload").in("page_id", pageIds);
  for (const r of data ?? []) out.set(Number(r.page_id), draftQuestionImagePathsOf(r.payload as DraftPayload));
  return out;
}

/** After drafts were discarded or trimmed: the figures no draft names any more leave the private bucket. */
async function dropUnusedDraftImages(admin: Admin, before: Map<number, string[]>): Promise<void> {
  if (![...before.values()].some((l) => l.length)) return;
  const after = await draftImagePaths(admin, [...before.keys()]);
  const gone: string[] = [];
  for (const [pageId, paths] of before) {
    const still = new Set(after.get(pageId) ?? []);
    for (const p of paths) if (!still.has(p)) gone.push(p);
  }
  await removeDraftQuestionImages(gone);
}

export async function cancelImport(importId: number): Promise<CancelResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const admin = createAdminClient();
    const { data: pagesOf } = await admin.from("content_import_pages").select("page_id").eq("import_id", importId);
    const imagesBefore = await draftImagePaths(admin, (pagesOf ?? []).map((r) => Number(r.page_id)));
    const { data, error } = await admin.rpc("content_import_cancel", { p_import_id: importId, p_user: editor.userId });
    const res = (data ?? {}) as { ok?: boolean; error?: string; discarded?: number[]; kept?: number[] };
    if (error || !res.ok) return { ok: false, error: res.error === "IMPORT_CLOSED" ? "IMPORT_CLOSED" : res.error === "NOT_FOUND" ? "NOT_FOUND" : "FAILED" };
    await dropUnusedDraftImages(admin, imagesBefore);
    await admin.from("admin_audit_log").insert({
      actor_user_id: editor.userId,
      action: "content_import_cancelled",
      target_user_id: null,
      details: { import_id: importId, discarded: res.discarded ?? [], kept: res.kept ?? [] },
    });
    revalidatePath("/admin/importar");
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, discarded: (res.discarded ?? []).map(Number), kept: (res.kept ?? []).map(Number) };
  } catch (e) {
    console.error("[cancelImport]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

/**
 * Restore ONE imported question to its content before the import (Karina 2026-12-11, point 8: an individual
 * restore never undoes changes to other items of the page). A draft is created with only that question back to its
 * earlier content (a question the import added is removed — answered ones go to the arquivo at publication); it
 * then goes through preview and publication like any draft. Refused when the question changed after the import's
 * publication (that later change is never undone automatically) or when the page already has a draft.
 */
export async function restoreImportedQuestion(importId: number, pageId: number, questionId: number): Promise<RestoreResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const admin = createAdminClient();
    const { data: row } = await admin
      .from("content_import_pages")
      .select("status, published_version, items")
      .eq("import_id", importId)
      .eq("page_id", pageId)
      .maybeSingle();
    if (!row) return { ok: false, error: "NOT_FOUND" };
    if (row.status !== "publicada" || row.published_version == null) return { ok: false, error: "NOT_PUBLISHED" };
    // A question withdrawn from the drafts was never published by this import: nothing to restore.
    const item = ((row.items ?? []) as { question_id?: number | null; withdrawn?: boolean }[]).find((i) => i.question_id === questionId);
    if (item?.withdrawn) return { ok: false, error: "NOT_FOUND" };
    const { data: ver } = await admin
      .from("content_versions")
      .select("before_snapshot, after_snapshot")
      .eq("page_id", pageId)
      .eq("version", row.published_version)
      .maybeSingle();
    if (!ver) return { ok: false, error: "NOT_FOUND" };
    const before = ver.before_snapshot as DraftPayload;
    const after = ver.after_snapshot as DraftPayload;
    const { data: live } = await admin.rpc("content_page_snapshot", { p_page_id: pageId });
    if (!live) return { ok: false, error: "FAILED" };
    const liveP = live as DraftPayload;
    const inAfter = (after.questions ?? []).find((q) => q.id === questionId);
    const inLive = (liveP.questions ?? []).find((q) => q.id === questionId);
    if (!inAfter || !inLive) return { ok: false, error: "NOT_FOUND" };
    const strip = (q: DraftQuestion) => JSON.stringify({ q: q.question, a: q.answers, m: q.media_url, e: q.explanation_html, n: q.annulled ?? null });
    if (strip(inAfter) !== strip(inLive)) return { ok: false, error: "CHANGED_SINCE" };
    const inBefore = (before.questions ?? []).find((q) => q.id === questionId);
    const questions = inBefore
      ? (liveP.questions ?? []).map((q) =>
          q.id === questionId
            ? { ...q, question: inBefore.question, answers: inBefore.answers, media_url: inBefore.media_url, explanation_html: inBefore.explanation_html, ...(typeof inBefore.annulled === "boolean" ? { annulled: inBefore.annulled } : {}) }
            : q,
        )
      : (liveP.questions ?? []).filter((q) => q.id !== questionId);
    const payload = normalizePayload({ ...liveP, questions });
    const { error } = await admin.from("content_drafts").insert({
      page_id: pageId,
      payload,
      base: live,
      revision: 1,
      created_by: editor.userId,
      updated_by: editor.userId,
    });
    if (error) return { ok: false, error: error.code === "23505" ? "PAGE_HAS_DRAFT" : "FAILED" };
    await admin.from("admin_audit_log").insert({
      actor_user_id: editor.userId,
      action: "content_import_question_restore_draft",
      target_user_id: null,
      details: { import_id: importId, page_id: pageId, question_id: questionId, from_version: row.published_version },
    });
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, pageId };
  } catch (e) {
    console.error("[restoreImportedQuestion]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}
