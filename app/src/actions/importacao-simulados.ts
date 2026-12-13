"use server";

// Importação I4 — Pegada INEP, Mini Simulados e Simulados 100Q (Karina 2026-12-13, items 5 and 6). Same rules as the
// official questions (actions/importacao.ts): the Word file is read in the browser; these actions receive the parsed
// questions, rebuild every HTML on the server, match them with the published pages and write page DRAFTS. Nothing
// here publishes: publication, cancel and restore are the import log's own actions (publishImportPages,
// cancelImport, restoreImportedQuestion in actions/importacao.ts), which already work page by page.
// Every result is RETURNED, never thrown (thrown Server Action messages are redacted in production).

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { IMPORT_IMAGE_SCHEME } from "@/lib/import/questoes-oficiais";
import { removeDraftQuestionImages, storeDraftQuestionImage } from "@/lib/content-drafts/draft-question-images-server";
import { isDraftEligible, normalizePayload, type DraftPayload, type DraftQuestion } from "@/lib/content-drafts/shared";
import { MAX_SIM_QUESTIONS, buildSimQuestion, isSimResource, type ParsedSim, type SimResource } from "@/lib/import/simulados";
import {
  analyzeSimItem,
  cleanSimBlocks,
  fileNumbersByPage,
  isSimWritable,
  normName,
  publishedFigureUrls,
  simDistribution,
  simPageKey,
  type SimContext,
  type SimItemAnalysis,
  type SimLiveQuestion,
  type SimPageEntry,
  type SimParsedItem,
} from "@/lib/import/analise-simulados";
import type { ImportImageInput, WritePageResult } from "@/lib/import/tipos-importacao";
import type { SimAnalyzeResult, SimImportFileInput, SimItemChoice, SimWriteResult } from "@/lib/import/tipos-recursos";
import { ARCHIVE_SLUGS, allRows, chunks, decodeImages, placeholdersOf, requireContentEditor, sha256Of, swapPlaceholders, type Admin } from "@/lib/import/server-comum";

function validInput(input: SimImportFileInput): boolean {
  return (
    !!input &&
    isSimResource(input.resource) &&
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

function sanitize(input: SimImportFileInput): ParsedSim[] | null {
  if (!validInput(input)) return null;
  if (input.questions.length > MAX_SIM_QUESTIONS * 4) return null;
  const seqs = new Set<number>();
  for (const q of input.questions) {
    if (!q || typeof q !== "object" || !Number.isInteger(q.seq) || seqs.has(q.seq)) return null;
    seqs.add(q.seq);
    // the resource is the one chosen on the screen, whatever the file says
    (q as { resource: SimResource }).resource = input.resource;
  }
  return input.questions;
}

/** The pages of the file's simulados, their questions in order, their drafts and the published figures' hashes. */
async function loadContext(admin: Admin, resource: SimResource, items: SimParsedItem[]): Promise<SimContext> {
  const sims = [...new Set(items.map((i) => i.parsed.simulado).filter((n): n is number => n != null))];
  type PageRow = { id: number; slug: string; title: string; status: string; type: string; track_id: number | null; content_module_id: number | null; specialty: { name: string } | { name: string }[] | null };
  let rows: PageRow[] = [];
  const select = "id, slug, title, status, type, track_id, content_module_id, specialty:specialties(name)";
  if (resource === "pegada_inep" || resource === "simulados_100q") {
    const prefix = resource === "pegada_inep" ? "pegada-inep-" : "simulado-100q-";
    if (sims.length) rows = ((await admin.from("pages").select(select).in("slug", sims.map((n) => `${prefix}${n}`))).data ?? []) as unknown as PageRow[];
  } else {
    rows = (await allRows<PageRow>((a, b) => admin.from("pages").select(select).like("slug", "%-simulado-%").not("specialty_id", "is", null).order("id").range(a, b) as unknown as PromiseLike<{ data: PageRow[] | null; error: unknown }>)).filter((r) => /-simulado-\d+$/.test(r.slug));
  }
  const pages = new Map<string, SimPageEntry>();
  const specialties = new Map<string, string>();
  const spOf = (r: PageRow) => (Array.isArray(r.specialty) ? r.specialty[0] ?? null : r.specialty);
  const keyOfRow = (r: PageRow): string | null => {
    const n = /(\d+)$/.exec(r.slug);
    const sp = spOf(r);
    return n && (resource !== "mini_simulados" || sp) ? simPageKey(resource, Number(n[1]), sp?.name ?? null) : null;
  };
  // only the pages the file reaches are read in full (the Mini Simulados have 105 pages and 2,625 questions)
  const wanted = new Set(items.filter((i) => i.parsed.simulado != null).map((i) => simPageKey(resource, i.parsed.simulado as number, i.parsed.specialty)));
  const relevant = rows.filter((r) => {
    const k = keyOfRow(r);
    return k != null && wanted.has(k);
  });
  const pageIds = relevant.map((r) => Number(r.id));
  const withDraft = new Set<number>();
  for (const part of chunks(pageIds, 200)) {
    const { data: ds } = await admin.from("content_drafts").select("page_id").in("page_id", part);
    for (const d of ds ?? []) withDraft.add(Number(d.page_id));
  }
  const questionsBy = new Map<number, SimLiveQuestion[]>();
  for (const part of chunks(pageIds, 60)) {
    const qs = await allRows<{ id: number; page_id: number; position: number; question: string; answers: { text: string; correct: boolean; feedback: string }[]; media_url: string | null; explanation_html: string | null }>((a, b) =>
      admin.from("quiz_questions").select("id, page_id, position, question, answers, media_url, explanation_html").in("page_id", part).is("archived_at", null).order("page_id").order("position").order("id").range(a, b),
    );
    for (const q of qs) {
      const list = questionsBy.get(Number(q.page_id)) ?? [];
      list.push({
        questionId: Number(q.id),
        position: Number(q.position),
        content: {
          question: q.question ?? "",
          answers: (q.answers ?? []).map((a) => ({ text: a.text ?? "", correct: !!a.correct, feedback: a.feedback ?? "" })),
          media_url: q.media_url || null,
          explanation_html: q.explanation_html || null,
        },
      });
      questionsBy.set(Number(q.page_id), list);
    }
  }
  for (const r of rows) {
    const sp = spOf(r);
    if (sp) specialties.set(normName(sp.name), sp.name);
  }
  for (const r of relevant) {
    const n = /(\d+)$/.exec(r.slug);
    if (!n) continue;
    const sp = spOf(r);
    const eligible = isDraftEligible({ type: r.type, track_id: r.track_id ?? null, slug: r.slug }) && !ARCHIVE_SLUGS.has(r.slug);
    pages.set(simPageKey(resource, Number(n[1]), sp?.name ?? null), {
      id: Number(r.id),
      slug: r.slug,
      title: r.title,
      status: r.status,
      specialty: sp?.name ?? null,
      eligible,
      hasDraft: withDraft.has(Number(r.id)),
      inModule60d: r.content_module_id != null,
      questions: questionsBy.get(Number(r.id)) ?? [],
    });
  }

  // Published figures of the questions whose file carries a figure: compared by SHA-256 (identical = kept at its
  // published address; new or different = protected storage until publication).
  const imageHashes = new Map<string, string | null>();
  const urls = new Set<string>();
  for (const it of items) {
    if (!it.built || it.built.stemImages.length === 0 || it.parsed.simulado == null) continue;
    const page = pages.get(simPageKey(resource, it.parsed.simulado, it.parsed.specialty));
    for (const lq of page?.questions ?? []) for (const u of publishedFigureUrls(lq.content)) urls.add(u);
  }
  for (const part of chunks([...urls], 6)) {
    const hashes = await Promise.all(part.map(sha256Of));
    part.forEach((u, i) => imageHashes.set(u, hashes[i]));
  }
  return { pages, specialties, imageHashes, answersRecorded: new Map() };
}

function parsedItems(questions: ParsedSim[]): SimParsedItem[] {
  return questions.map((parsed) => {
    const r = buildSimQuestion(parsed);
    return r.ok ? { parsed, built: r.built, buildErrors: [] } : { parsed, built: null, buildErrors: r.errors };
  });
}

async function analyzeAll(admin: Admin, resource: SimResource, questions: ParsedSim[], choices: Map<number, SimItemChoice>): Promise<{ analyses: SimItemAnalysis[]; ctx: SimContext }> {
  const items = parsedItems(questions);
  const ctx = await loadContext(admin, resource, items);
  const fileNumbers = fileNumbersByPage(items);
  const run = () =>
    items.map((it) => {
      const c = choices.get(it.parsed.seq);
      return analyzeSimItem(it, ctx, { blocks: c ? cleanSimBlocks(c.blocks) : undefined, fileNumbers });
    });
  let analyses = run();
  // Answers already recorded, only where the answer key changes (shown with the Etapa 3 rule).
  const needs = [...new Set(analyses.filter((a) => a.target?.keyChange && a.target.questionId != null).map((a) => a.target!.questionId as number))];
  if (needs.length) {
    for (const id of needs) {
      const { count } = await admin.from("quiz_attempts").select("id", { count: "exact", head: true }).eq("question_id", id);
      ctx.answersRecorded.set(id, count ?? 0);
    }
    analyses = run();
  }
  return { analyses, ctx };
}

/** Análise prévia: nothing is written. */
export async function analyzeSimulados(input: SimImportFileInput, choices: SimItemChoice[] = []): Promise<SimAnalyzeResult> {
  try {
    if (!(await requireContentEditor())) return { ok: false, error: "FORBIDDEN" };
    if (Array.isArray(input?.questions) && input.questions.length > MAX_SIM_QUESTIONS * 4) return { ok: false, error: "TOO_MANY", count: input.questions.length };
    const questions = sanitize(input);
    if (!questions) return { ok: false, error: "INVALID_INPUT" };
    if (input.mode === "individual" && questions.length !== 1) return { ok: false, error: "MODE_MISMATCH", count: questions.length };
    const admin = createAdminClient();
    const { analyses } = await analyzeAll(admin, input.resource, questions, new Map(choices.map((c) => [c.seq, c])));
    const { data: prev } = await admin
      .from("content_imports")
      .select("id, created_at, file_name, status")
      .eq("file_sha256", input.fileSha256)
      .order("created_at", { ascending: false })
      .limit(10);
    return {
      ok: true,
      items: analyses,
      distribution: simDistribution(analyses),
      previousImports: (prev ?? []).map((p) => ({ id: Number(p.id), createdAt: p.created_at as string, fileName: p.file_name as string, status: p.status as string })),
    };
  } catch (e) {
    console.error("[analyzeSimulados]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

/** One page's draft: the published page with the imported questions replaced in place (same ids) or appended. */
function buildPagePayload(live: DraftPayload, entries: SimItemAnalysis[]): DraftPayload {
  const questions: DraftQuestion[] = (live.questions ?? []).map((q) => ({ ...q }));
  const appended: { number: number; q: DraftQuestion }[] = [];
  for (const a of entries) {
    const t = a.target!;
    const x = t.after;
    const fields = { question: x.question, answers: x.answers.map((y) => ({ text: y.text, correct: y.correct, feedback: y.feedback ?? "" })), media_url: x.media_url, explanation_html: x.explanation_html };
    if (t.questionId != null) {
      const i = questions.findIndex((q) => q.id === t.questionId);
      if (i < 0) throw new Error(`question ${t.questionId} not on page ${t.pageId}`);
      questions[i] = { ...questions[i], ...fields };
    } else appended.push({ number: a.number as number, q: { id: null, ...fields } });
  }
  // a Simulados 100Q question only continues the page's sequence: appended in number order, nothing else moves
  appended.sort((x, y) => x.number - y.number);
  const base = questions.length;
  appended.forEach((x, i) => {
    if (x.number !== base + i + 1) throw new Error(`question ${x.number} does not continue the sequence of page ${live.page.slug}`);
    questions.push(x.q);
  });
  return normalizePayload({ ...live, questions });
}

/** "Importar para os rascunhos": the selected items go to the drafts of their pages, one page at a time. */
export async function writeSimuladoDrafts(input: SimImportFileInput, choices: SimItemChoice[], images?: ImportImageInput[]): Promise<SimWriteResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const questions = sanitize(input);
    if (!questions) return { ok: false, error: input?.questions?.length > MAX_SIM_QUESTIONS * 4 ? "TOO_MANY" : "INVALID_INPUT" };
    if (input.mode === "individual" && questions.length !== 1) return { ok: false, error: "MODE_MISMATCH" };
    const chosen = new Map(choices.filter((c) => c && Number.isInteger(c.seq)).map((c) => [c.seq, c]));
    const imageBytes = decodeImages(images);
    if (!imageBytes) return { ok: false, error: "INVALID_INPUT" };
    const admin = createAdminClient();
    // The analysis is redone here, on the server, from the file's questions: what is written never comes from the
    // browser's view of it.
    const { analyses } = await analyzeAll(admin, input.resource, questions, chosen);

    const selected = analyses.filter((a) => {
      const c = chosen.get(a.seq);
      return !!c?.include && isSimWritable(a, cleanSimBlocks(c.blocks));
    });
    if (selected.length === 0) return { ok: false, error: "NOTHING_SELECTED" };
    const skippedItems = [...chosen.values()].filter((c) => c.include && !selected.some((a) => a.seq === c.seq)).map((c) => c.seq);

    const totals: Record<string, number> = { novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0, selecionados: selected.length };
    for (const a of analyses) totals[a.status] += 1;
    const { data: imp, error: impErr } = await admin
      .from("content_imports")
      .insert({
        resource: input.resource,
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

    const byPage = new Map<number, SimItemAnalysis[]>();
    for (const a of selected) {
      const t = a.target;
      if (!t || t.skipped || t.changed.length === 0) continue;
      byPage.set(t.pageId, [...(byPage.get(t.pageId) ?? []), a]);
    }

    const results: WritePageResult[] = [];
    for (const [pageId, entries] of [...byPage].sort((x, y) => x[0] - y[0])) {
      const { data: live, error: snapErr } = await admin.rpc("content_page_snapshot", { p_page_id: pageId });
      if (snapErr || !live) {
        results.push({ pageId, items: entries.length, result: "FAILED" });
        continue;
      }
      // the figures of this page's new or replaced content: stored once each, protected, under this page
      const needed = [...new Set(entries.flatMap((a) => placeholdersOf(a.target!.after)))];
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
          console.error("[writeSimuladoDrafts] image", pageId, r.error);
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
      const swapped = needed.length
        ? entries.map((a) => ({ ...a, target: { ...a.target!, after: { ...a.target!.after, media_url: swapPlaceholders(a.target!.after.media_url, refs), question: swapPlaceholders(a.target!.after.question, refs) ?? a.target!.after.question, explanation_html: swapPlaceholders(a.target!.after.explanation_html, refs) } } }))
        : entries;
      let payload: DraftPayload;
      try {
        payload = buildPagePayload(live as DraftPayload, swapped);
        if (JSON.stringify(payload).includes(IMPORT_IMAGE_SCHEME)) throw new Error("an image placeholder was left in the payload");
      } catch (e) {
        console.error("[writeSimuladoDrafts] payload", pageId, e instanceof Error ? e.message : e);
        await removeDraftQuestionImages(storedPaths);
        results.push({ pageId, items: entries.length, result: "BASE_CHANGED" });
        continue;
      }
      const slug = (live as DraftPayload).page.slug;
      // `edition` carries the page slug here (the import log's page-centric screen keys items by edition + number)
      const itemsLog = entries.map((a) => ({
        edition: slug,
        number: a.number,
        question_id: a.target!.questionId,
        change: a.target!.questionId == null ? "nova" : "atualizada",
        blocks: a.target!.changed,
        key_change: a.target!.keyChange,
        annul_change: false,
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
        if (wErr) console.error("[writeSimuladoDrafts] write", pageId, wErr.message);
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
      details: { import_id: importId, resource: input.resource, file_name: input.fileName, pages_ok: results.filter((r) => r.result === "ok").map((r) => r.pageId), pages_skipped: results.filter((r) => r.result !== "ok") },
    });
    revalidatePath("/admin/importar");
    return { ok: true, importId, pages: results, skippedItems };
  } catch (e) {
    console.error("[writeSimuladoDrafts]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}
