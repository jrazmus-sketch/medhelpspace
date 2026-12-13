"use server";

// Importação I2 + I3 — Resumos, Revalida Up, Fórmula MedHelp, the text pages of the MedHelp 60D and MedVoice, one
// lesson or a batch (Karina 2026-12-13, message 1a27086a7d2154f7, item 5; TEST ENVIRONMENT until she approves).
// The Word file is read in the browser (lib/import/docx-reader + licoes/word-licoes); these actions receive the
// parsed lessons as a MODEL (never HTML), rebuild every body on the server, match the lessons with the registrations
// and write page DRAFTS. Nothing here publishes by itself: publication is the editor's own publishContentDraft, per
// page, after her confirmation. A new audio / picture waits in protected storage until publication.
// Every result is RETURNED, never thrown (thrown Server Action messages are redacted in production).

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { DRAFT_AUDIO_BUCKET, DRAFT_AUDIO_PREFIX, draftAudioPath, normalizePayload, type DraftPayload } from "@/lib/content-drafts/shared";
import { removeProtectedAudio, draftAudioPathsOf } from "@/lib/content-drafts/draft-audio-server";
import { removeDraftQuestionImages, storeDraftQuestionImage } from "@/lib/content-drafts/draft-question-images-server";
import { draftQuestionImagePathsOf, MAX_QUESTION_IMAGE_BYTES, sniffQuestionImageMime } from "@/lib/content-drafts/draft-question-images-shared";
import { publishContentDraft } from "@/actions/content-drafts";
import { analyzeFile, type AnalysisInput, type AnalyzedItem, type ImagePx, type Registry } from "@/lib/import/licoes/analise-licoes";
import { blocksToHtml, figuresOf, mapFigureSources, parseHtml } from "@/lib/import/licoes/modelo";
import { sanitizeLessonFile } from "@/lib/import/licoes/sanear";
import { buildLessonsPayload, type LessonEdit } from "@/lib/import/licoes/payload-licoes";
import { audioIdentical, chunks, imagePixels, loadLessons, loadRegistry, publishedImagePixels } from "@/lib/import/licoes/registro-server";
import { isLessonResource } from "@/lib/import/licoes/recursos";
import type {
  AnalyzeResult,
  CancelLessonsResult,
  ItemAnalysis,
  LessonChoice,
  LessonFileInput,
  LessonImageInput,
  PublishLessonResult,
  PublishLessonsResult,
  UploadedAudio,
  WritePageResult,
  WriteResult,
} from "@/lib/import/licoes/tipos";

const CONTENT_ROLES = ["super_admin", "content_admin"];
const MAX_IMAGES_TOTAL = 40 * 1024 * 1024;

type Admin = ReturnType<typeof createAdminClient>;

async function requireContentEditor(): Promise<{ userId: string } | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !CONTENT_ROLES.includes(profile.role as string)) return null;
  return { userId: user.id };
}

function decodeImages(images: LessonImageInput[] | undefined): Map<string, { bytes: Uint8Array; contentType: string; name: string }> | null {
  const out = new Map<string, { bytes: Uint8Array; contentType: string; name: string }>();
  let total = 0;
  for (const im of images ?? []) {
    if (!im || typeof im.data !== "string" || typeof im.sha256 !== "string") return null;
    const bytes = new Uint8Array(Buffer.from(im.data, "base64"));
    total += bytes.length;
    if (bytes.length === 0 || bytes.length > MAX_QUESTION_IMAGE_BYTES || total > MAX_IMAGES_TOTAL) return null;
    if (createHash("sha256").update(bytes).digest("hex") !== im.sha256) return null;
    out.set(im.sha256, { bytes, contentType: String(im.contentType ?? ""), name: String(im.name ?? "figura").slice(0, 200) });
  }
  return out;
}

// ───────────────────────────── the analysis pipeline ─────────────────────────────

type Pipeline = { items: AnalyzedItem[]; registry: Registry; input: AnalysisInput };

async function runPipeline(
  admin: Admin,
  file: LessonFileInput,
  choices: Map<number, LessonChoice>,
  images: Map<string, { bytes: Uint8Array; contentType: string; name: string }>,
): Promise<Pipeline> {
  const registry = await loadRegistry(admin, file.resource);
  const input: AnalysisInput = { file, registry, choices, docImages: new Map(), publishedImages: new Map(), audioSame: new Map() };

  // pass 1: which pages does the file point at? (MedVoice reads every MedVoice page: its lessons are the key)
  let items = analyzeFile(input);
  const pageIds = new Set<number>();
  if (file.resource === "medvoice") registry.pages.forEach((p) => pageIds.add(p.id));
  for (const it of items) {
    if (it.page) pageIds.add(it.page.id);
    for (const c of it.candidates) pageIds.add(c.pageId);
  }
  await loadLessons(admin, registry, [...pageIds]);
  for (const [sha, img] of images) {
    if (sniffQuestionImageMime(img.bytes)) input.docImages.set(sha, await imagePixels(img.bytes));
    else input.docImages.set(sha, null);
  }

  // pass 2: the lessons are known; read what the pictures and the audio of the file are compared with
  items = analyzeFile(input);
  const published = new Set<string>();
  const audioJobs: { lessonId: number; url: string; size: number; sha: string }[] = [];
  const pageById = new Map(registry.pages.map((p) => [p.id, p]));
  for (const it of items) {
    if (!it.page || !it.lesson) continue;
    const lesson = pageById.get(it.page.id)?.lessons.find((l) => l.id === it.lesson!.id);
    if (!lesson) continue;
    const src = file.lessons.find((l) => l.seq === it.seq);
    if (src && figuresOf(src.blocks).length) for (const f of figuresOf(parseHtml(lesson.bodyHtml).blocks)) published.add(f.src);
    if (it.audio.sha256 && lesson.audioUrl && it.audio.size) audioJobs.push({ lessonId: lesson.id, url: lesson.audioUrl, size: it.audio.size, sha: it.audio.sha256 });
  }
  for (const part of chunks([...published], 6)) {
    await Promise.all(part.map(async (url) => input.publishedImages.set(url, await publishedImagePixels(url))));
  }
  for (const part of chunks(audioJobs, 3)) {
    await Promise.all(part.map(async (j) => input.audioSame.set(`${j.lessonId}:${j.sha}`, await audioIdentical(j.url, j.size, j.sha))));
  }
  items = analyzeFile(input);
  return { items, registry, input };
}

function publicItem(a: AnalyzedItem): ItemAnalysis {
  const { _write, ...rest } = a;
  void _write;
  return rest;
}

export async function analyzeLessons(file: LessonFileInput, choices: LessonChoice[] = [], images?: LessonImageInput[]): Promise<AnalyzeResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const clean = sanitizeLessonFile(file);
    if (clean === "TOO_MANY") return { ok: false, error: "TOO_MANY", count: file?.lessons?.length };
    if (!clean) return { ok: false, error: "INVALID_INPUT" };
    if (clean.mode === "individual" && clean.lessons.length !== 1) return { ok: false, error: "MODE_MISMATCH" };
    const imgs = decodeImages(images);
    if (!imgs) return { ok: false, error: "INVALID_INPUT" };
    const admin = createAdminClient();
    const chosen = new Map((choices ?? []).filter((c) => c && Number.isInteger(c.seq)).map((c) => [c.seq, c]));
    const { items } = await runPipeline(admin, clean, chosen, imgs);
    const { data: prev } = await admin.from("content_imports").select("id, created_at, file_name, status").eq("file_sha256", clean.fileSha256).order("created_at", { ascending: false }).limit(5);
    return {
      ok: true,
      items: items.map(publicItem),
      previousImports: (prev ?? []).map((p) => ({ id: Number(p.id), createdAt: p.created_at as string, fileName: p.file_name as string, status: p.status as string })),
    };
  } catch (e) {
    console.error("[analyzeLessons]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

// ───────────────────────────── writing the drafts ─────────────────────────────

async function protectedAudioExists(admin: Admin, path: string): Promise<boolean> {
  const slash = path.lastIndexOf("/");
  const dir = slash > 0 ? path.slice(0, slash) : "";
  const name = path.slice(slash + 1);
  const { data, error } = await admin.storage.from(DRAFT_AUDIO_BUCKET).list(dir, { search: name, limit: 5 });
  return !error && !!data && data.some((f) => f.name === name);
}

/** Protected audio the browser uploaded for this import that will not be used (any failure): removed, never kept. */
async function dropUploaded(refs: string[]): Promise<void> {
  const paths = refs.map((r) => draftAudioPath(r)).filter((p): p is string => !!p && /^pagina-\d+\//.test(p));
  if (paths.length) await removeProtectedAudio(paths);
}

function validUploaded(uploaded: UploadedAudio[] | undefined): Map<number, UploadedAudio> | null {
  const out = new Map<number, UploadedAudio>();
  for (const u of uploaded ?? []) {
    if (!u || !Number.isInteger(u.seq) || typeof u.ref !== "string" || !u.ref.startsWith(DRAFT_AUDIO_PREFIX)) return null;
    if (!/^pagina-\d+\/[^\s]{1,300}$/.test(u.ref.slice(DRAFT_AUDIO_PREFIX.length))) return null;
    out.set(u.seq, u);
  }
  return out;
}

export async function writeLessonDrafts(file: LessonFileInput, choices: LessonChoice[], images?: LessonImageInput[], uploaded?: UploadedAudio[]): Promise<WriteResult> {
  const uploadedRefs = (uploaded ?? []).map((u) => (typeof u?.ref === "string" ? u.ref : "")).filter(Boolean);
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const clean = sanitizeLessonFile(file);
    if (clean === "TOO_MANY") {
      await dropUploaded(uploadedRefs);
      return { ok: false, error: "TOO_MANY" };
    }
    const imgs = decodeImages(images);
    const audioBySeq = validUploaded(uploaded);
    if (!clean || !imgs || !audioBySeq) {
      await dropUploaded(uploadedRefs);
      return { ok: false, error: "INVALID_INPUT" };
    }
    if (clean.mode === "individual" && clean.lessons.length !== 1) {
      await dropUploaded(uploadedRefs);
      return { ok: false, error: "MODE_MISMATCH" };
    }
    const chosen = new Map((choices ?? []).filter((c) => c && Number.isInteger(c.seq)).map((c) => [c.seq, c]));
    const admin = createAdminClient();
    // The analysis is redone here, on the server, from the file's lessons: what is written never comes from the
    // browser's view of it.
    const { items } = await runPipeline(admin, clean, chosen, imgs);
    const selected = items.filter((a) => chosen.get(a.seq)?.include && a.writable && a._write);
    if (selected.length === 0) {
      await dropUploaded(uploadedRefs);
      return { ok: false, error: "NOTHING_SELECTED" };
    }
    const skippedItems = [...chosen.values()].filter((c) => c.include && !selected.some((a) => a.seq === c.seq)).map((c) => c.seq);

    const totals: Record<string, number> = { novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0, selecionados: selected.length };
    for (const a of items) totals[a.status] += 1;
    const { data: imp, error: impErr } = await admin
      .from("content_imports")
      .insert({
        resource: clean.resource,
        mode: clean.mode,
        file_name: clean.fileName,
        file_sha256: clean.fileSha256,
        file_size: clean.fileSize,
        template_version: clean.templateVersion,
        totals,
        created_by: editor.userId,
      })
      .select("id")
      .single();
    if (impErr || !imp) {
      await dropUploaded(uploadedRefs);
      return { ok: false, error: "FAILED" };
    }
    const importId = Number(imp.id);

    const byPage = new Map<number, AnalyzedItem[]>();
    for (const a of selected) byPage.set(a._write!.pageId, [...(byPage.get(a._write!.pageId) ?? []), a]);

    const results: WritePageResult[] = [];
    const usedRefs = new Set<string>();
    for (const [pageId, entries] of [...byPage].sort((x, y) => x[0] - y[0])) {
      const fail = async (result: WritePageResult["result"], stored: string[]) => {
        await removeDraftQuestionImages(stored);
        // the audio the browser uploaded for this page's lessons will not be used
        await dropUploaded(entries.map((e) => audioBySeq.get(e.seq)?.ref).filter((r): r is string => !!r));
        results.push({ pageId, items: entries.length, result });
      };
      const { data: live, error: snapErr } = await admin.rpc("content_page_snapshot", { p_page_id: pageId });
      if (snapErr || !live) {
        await fail("FAILED", []);
        continue;
      }

      // pictures of the lessons of this page: stored once each, protected, under this page
      const storedPaths: string[] = [];
      const refBySha = new Map<string, string>();
      let imageProblem: WritePageResult["result"] | null = null;
      for (const e of entries) {
        for (const f of figuresOf(e._write!.blocks)) {
          if (!f.src.startsWith("docx:")) continue;
          const sha = f.src.slice(5);
          if (refBySha.has(sha)) continue;
          const img = imgs.get(sha);
          if (!img) {
            imageProblem = "IMAGE_MISSING";
            break;
          }
          const r = await storeDraftQuestionImage(pageId, { bytes: img.bytes, mime: img.contentType, filename: img.name });
          if (!r.ok) {
            console.error("[writeLessonDrafts] image", pageId, r.error);
            imageProblem = "FAILED";
            break;
          }
          refBySha.set(sha, r.ref);
          storedPaths.push(r.path);
        }
        if (imageProblem) break;
      }
      if (imageProblem) {
        await fail(imageProblem, storedPaths);
        continue;
      }

      // the audio each item names was uploaded to this page's protected folder and is there
      const edits: LessonEdit[] = [];
      let audioProblem = false;
      for (const e of entries) {
        const w = e._write!;
        let audioRef: string | null = null;
        if (w.audioFile) {
          const up = audioBySeq.get(e.seq);
          const path = up ? draftAudioPath(up.ref) : null;
          if (!up || !path || !path.startsWith(`pagina-${pageId}/`) || !(await protectedAudioExists(admin, path))) {
            audioProblem = true;
            break;
          }
          audioRef = up.ref;
        }
        const body = refBySha.size ? mapFigureSources(w.blocks, (f) => (f.src.startsWith("docx:") ? { src: refBySha.get(f.src.slice(5)) ?? f.src, href: refBySha.get(f.src.slice(5)) ?? f.src } : {})) : w.blocks;
        edits.push({
          lessonId: w.lessonId,
          title: w.title,
          // only the audio changed: the published body stays exactly as it is
          bodyHtml: e.bodyChanged || w.lessonId === null ? blocksToHtml(body) : null,
          audioRef,
        });
      }
      if (audioProblem) {
        await fail("AUDIO_MISSING", storedPaths);
        continue;
      }

      let payload: DraftPayload;
      try {
        payload = normalizePayload(buildLessonsPayload(live as DraftPayload, edits).payload);
        if (JSON.stringify(payload).includes("docx:")) throw new Error("a picture placeholder was left in the payload");
      } catch (err) {
        console.error("[writeLessonDrafts] payload", pageId, err instanceof Error ? err.message : err);
        await fail("BASE_CHANGED", storedPaths);
        continue;
      }
      const itemsLog = entries.map((e) => ({
        seq: e.seq,
        title: e._write!.title ?? e.lesson?.title ?? e.title,
        lesson_id: e._write!.lessonId,
        change: e._write!.lessonId === null ? "nova" : "atualizada",
        blocks: [...(e.bodyChanged || e._write!.lessonId === null ? ["texto"] : []), ...(e.titleChanged ? ["titulo"] : []), ...(e.audioChanged ? ["audio"] : [])],
        audio_file: e._write!.audioFile,
        matched_by: e.matchedBy,
        in_60d: e.page?.in60d ?? false,
      }));
      const { data: w, error: wErr } = await admin.rpc("content_import_write_lessons_page", {
        p_import_id: importId,
        p_page_id: pageId,
        p_payload: payload,
        p_base: live,
        p_items: itemsLog,
        p_user: editor.userId,
      });
      const res = (w ?? {}) as { ok?: boolean; error?: string };
      if (wErr || !res.ok) {
        const known = ["PAGE_HAS_DRAFT", "BASE_CHANGED", "NOT_ELIGIBLE", "PAGE_CHANGED", "LESSON_DROPPED"] as const;
        const code = known.find((k) => k === res.error) ?? "FAILED";
        if (wErr) console.error("[writeLessonDrafts] write", pageId, wErr.message);
        await fail(code, storedPaths);
        continue;
      }
      for (const e of entries) {
        const r = audioBySeq.get(e.seq)?.ref;
        if (r) usedRefs.add(r);
      }
      results.push({ pageId, items: entries.length, result: "ok" });
    }
    // uploads that no written page uses (the item was not selected or not writable): removed
    await dropUploaded(uploadedRefs.filter((r) => !usedRefs.has(r)));

    await admin.from("admin_audit_log").insert({
      actor_user_id: editor.userId,
      action: "content_import_drafts_written",
      target_user_id: null,
      details: { import_id: importId, resource: clean.resource, file_name: clean.fileName, pages_ok: results.filter((r) => r.result === "ok").map((r) => r.pageId), pages_skipped: results.filter((r) => r.result !== "ok") },
    });
    revalidatePath("/admin/importar");
    return { ok: true, importId, pages: results, skippedItems };
  } catch (e) {
    console.error("[writeLessonDrafts]", e instanceof Error ? e.message : e);
    await dropUploaded(uploadedRefs).catch(() => undefined);
    return { ok: false, error: "FAILED" };
  }
}

// ───────────────────────────── publication and cancel ─────────────────────────────

type ImportPageRow = { page_id: number; draft_created_at: string; draft_revision: number; status: string };

/**
 * Publishes the drafts of an import, one page at a time, through the page editor's own publication (audio and
 * pictures copied to the CDN under new names, every Etapa 3 rule). A page that fails is reported and left as a draft;
 * the others are not held back.
 */
export async function publishLessonImportPages(importId: number, pageIds: number[]): Promise<PublishLessonsResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    if (!Number.isInteger(importId) || !Array.isArray(pageIds)) return { ok: false, error: "NOT_FOUND" };
    const admin = createAdminClient();
    const { data: imp } = await admin.from("content_imports").select("id, status, resource").eq("id", importId).maybeSingle();
    if (!imp || !isLessonResource(imp.resource)) return { ok: false, error: "NOT_FOUND" };
    const { data: rowsData } = await admin.from("content_import_pages").select("page_id, draft_created_at, draft_revision, status").eq("import_id", importId);
    const rows = (rowsData ?? []) as unknown as ImportPageRow[];
    const out: PublishLessonResult[] = [];
    for (const id of new Set(pageIds.filter((p) => Number.isInteger(p)))) {
      const row = rows.find((r) => Number(r.page_id) === id);
      if (!row || row.status !== "rascunho" || imp.status !== "aberta") {
        out.push({ pageId: id, result: "NO_DRAFT" });
        continue;
      }
      const { data: d } = await admin.from("content_drafts").select("revision, created_at").eq("page_id", id).maybeSingle();
      if (!d || new Date(d.created_at as string).getTime() !== new Date(row.draft_created_at).getTime()) {
        out.push({ pageId: id, result: "NO_DRAFT" });
        continue;
      }
      const res = await publishContentDraft(id, Number(d.revision));
      if (res.ok) {
        out.push({ pageId: id, result: "ok", version: res.version });
        await admin.from("admin_audit_log").insert({ actor_user_id: editor.userId, action: "content_import_page_published", target_user_id: null, details: { import_id: importId, page_id: id, version: res.version } });
      } else {
        const map: Record<string, PublishLessonResult["result"]> = { NO_DRAFT: "NO_DRAFT", DRAFT_CHANGED: "DRAFT_EDITED", BASE_CHANGED: "BASE_CHANGED", SLUG_TAKEN: "SLUG_TAKEN", INVALID: "INVALID" };
        out.push({ pageId: id, result: map[res.error] ?? "FAILED" });
      }
    }
    revalidatePath("/admin/importar");
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, pages: out };
  } catch (e) {
    console.error("[publishLessonImportPages]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

/** The protected files (audio and pictures) the drafts of these pages name. */
async function draftFiles(admin: Admin, pageIds: number[]): Promise<{ audio: Map<number, string[]>; images: Map<number, string[]> }> {
  const audio = new Map<number, string[]>();
  const images = new Map<number, string[]>();
  if (pageIds.length === 0) return { audio, images };
  const { data } = await admin.from("content_drafts").select("page_id, payload").in("page_id", pageIds);
  for (const r of data ?? []) {
    const payload = r.payload as DraftPayload;
    audio.set(Number(r.page_id), draftAudioPathsOf(payload.lessons ?? []));
    images.set(Number(r.page_id), draftQuestionImagePathsOf(payload));
  }
  return { audio, images };
}

/** "Cancelar a importação": the drafts nobody edited since are discarded with their protected files; published content is never touched. */
export async function cancelLessonImport(importId: number): Promise<CancelLessonsResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const admin = createAdminClient();
    const { data: imp } = await admin.from("content_imports").select("resource").eq("id", importId).maybeSingle();
    if (!imp || !isLessonResource(imp.resource)) return { ok: false, error: "NOT_FOUND" };
    const { data: pagesOf } = await admin.from("content_import_pages").select("page_id").eq("import_id", importId).eq("status", "rascunho");
    const before = await draftFiles(admin, (pagesOf ?? []).map((r) => Number(r.page_id)));
    const { data, error } = await admin.rpc("content_import_cancel", { p_import_id: importId, p_user: editor.userId });
    const res = (data ?? {}) as { ok?: boolean; error?: string; discarded?: number[]; kept?: number[] };
    if (error || !res.ok) return { ok: false, error: res.error === "IMPORT_CLOSED" ? "IMPORT_CLOSED" : res.error === "NOT_FOUND" ? "NOT_FOUND" : "FAILED" };
    // the protected files no draft names any more leave the private buckets
    const after = await draftFiles(admin, [...before.audio.keys()]);
    const goneAudio: string[] = [];
    const goneImages: string[] = [];
    for (const [pageId, paths] of before.audio) for (const p of paths) if (!(after.audio.get(pageId) ?? []).includes(p)) goneAudio.push(p);
    for (const [pageId, paths] of before.images) for (const p of paths) if (!(after.images.get(pageId) ?? []).includes(p)) goneImages.push(p);
    if (goneAudio.length) await removeProtectedAudio(goneAudio);
    await removeDraftQuestionImages(goneImages);
    await admin.from("admin_audit_log").insert({ actor_user_id: editor.userId, action: "content_import_cancelled", target_user_id: null, details: { import_id: importId, discarded: res.discarded ?? [], kept: res.kept ?? [] } });
    revalidatePath("/admin/importar");
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, discarded: (res.discarded ?? []).map(Number), kept: (res.kept ?? []).map(Number) };
  } catch (e) {
    console.error("[cancelLessonImport]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}
