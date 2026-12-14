"use server";

// Importação I5 — AudioCards audio (Karina 2026-12-13, item 6). The zip is read in the browser: it lists the MP3s,
// hashes each one and sends, here, only their NAMES and hashes for the analysis. The audio then goes up one file at a time
// (a Server Action body is limited to 100 MB) into the PROTECTED draft-audio storage and waits as the lesson's pending
// audio (lesson_audio_pending) — exactly what "Enviar áudio" in the AudioCard editor does. The import log keeps, per
// AudioCards page, one item per file. NOTHING here changes a published audio: that happens only in publishAudioImport,
// which calls the same function as "Publicar áudio" (the file is copied to the CDN under a NEW name, the old address
// stays in the lesson's audio history). The import never writes a transcript (it is generated from the Flashcards by
// the database trigger), never creates a lesson, group or page, and never suspends an audio.
// Cancel discards only the pending audios this import stored and that nobody replaced since.
// Reverting the import (I7) is two steps (Karina 2026-12-14): prepareAudioImportRevert only PREPARES the restoration of
// each published audio — nothing changes for the students — and confirmAudioImportRevert is the only call that puts an
// audio back (cancelAudioImportRevert drops a preparation). The database functions compare the lesson's audio with the
// imported one inside the same transaction as the write.
// Every result is RETURNED, never thrown (thrown Server Action messages are redacted in production).

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { removeProtectedAudio, storeProtectedAudio, validateAudioFile } from "@/lib/content-drafts/draft-audio-server";
import { publishPendingLessonAudio } from "@/actions/draft-audio";
import { AUDIO_TEMPLATE_VERSION, MAX_AUDIO_FILES, isAudioInput, looksLikeMp3, slugOf, type AudioFileInput } from "@/lib/import/audiocards";
import {
  analyzeAudioFiles,
  audioDistribution,
  isAudioWritable,
  type AudioChoice,
  type AudioContext,
  type AudioFileAnalysis,
  type AudioLessonEntry,
} from "@/lib/import/analise-audiocards";
import type {
  AudioAnalyzeResult,
  AudioCancelResult,
  AudioDiscardResult,
  AudioFinishResult,
  AudioImportInput,
  AudioImportItem,
  AudioPublishItemResult,
  AudioPublishResult,
  AudioQueueItem,
  AudioRevertItemResult,
  AudioRevertResult,
  AudioStartResult,
  AudioUploadResult,
} from "@/lib/import/tipos-audiocards";
import { allRows, chunks, isOwnCdn, requireContentEditor, type Admin } from "@/lib/import/server-comum";
import { cleanLessonIds, pageStatusOf, revertResultOf } from "@/lib/import/reversao-audiocards";

function sanitize(input: AudioImportInput): AudioFileInput[] | null {
  if (
    !input ||
    typeof input.fileName !== "string" ||
    input.fileName.length === 0 ||
    input.fileName.length > 255 ||
    typeof input.fileSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(input.fileSha256) ||
    !Number.isInteger(input.fileSize) ||
    input.fileSize <= 0 ||
    (input.mode !== "individual" && input.mode !== "lote") ||
    !Array.isArray(input.files) ||
    input.files.length === 0 ||
    input.files.length > MAX_AUDIO_FILES ||
    (input.ignored !== undefined && !Array.isArray(input.ignored))
  )
    return null;
  const seqs = new Set<number>();
  const out: AudioFileInput[] = [];
  for (const f of input.files) {
    if (!isAudioInput(f) || seqs.has(f.seq)) return null;
    seqs.add(f.seq);
    out.push({ seq: f.seq, path: f.path, size: f.size, sha256: f.sha256, mp3: f.mp3, readable: f.readable });
  }
  return out;
}

type GroupRow = { id: number; label: string; page_id: number; audiocard_lesson_id: number };
type PageRow = { id: number; slug: string; title: string; status: string; specialty: { name: string; slug: string } | { name: string; slug: string }[] | null };
type LessonRow = { id: number; title: string; audio_url: string | null; page_id: number };

/** The AudioCards of the published decks (retired ones are left out), with the pending audio each one has. */
async function loadLessons(admin: Admin): Promise<AudioLessonEntry[]> {
  const groups = await allRows<GroupRow>((a, b) =>
    admin.from("flashcard_groups").select("id, label, page_id, audiocard_lesson_id").not("audiocard_lesson_id", "is", null).order("id").range(a, b) as unknown as PromiseLike<{ data: GroupRow[] | null; error: unknown }>,
  );
  const deckIds = [...new Set(groups.map((g) => Number(g.page_id)))];
  const decks = new Map<number, PageRow>();
  for (const part of chunks(deckIds, 50)) {
    const { data } = await admin.from("pages").select("id, slug, title, status, specialty:specialties(name, slug)").in("id", part);
    for (const r of (data ?? []) as unknown as PageRow[]) decks.set(Number(r.id), r);
  }
  const lessonIds = [...new Set(groups.map((g) => Number(g.audiocard_lesson_id)))];
  const lessons = new Map<number, LessonRow>();
  const pending = new Map<number, { filename: string; uploadedAt: string }>();
  for (const part of chunks(lessonIds, 50)) {
    const { data } = await admin.from("lessons").select("id, title, audio_url, page_id").in("id", part);
    for (const r of (data ?? []) as unknown as LessonRow[]) lessons.set(Number(r.id), r);
    const { data: pend } = await admin.from("lesson_audio_pending").select("lesson_id, filename, uploaded_at").in("lesson_id", part);
    for (const p of pend ?? []) pending.set(Number(p.lesson_id), { filename: p.filename as string, uploadedAt: p.uploaded_at as string });
  }
  const pageIds = [...new Set([...lessons.values()].map((l) => Number(l.page_id)))];
  const pages = new Map<number, PageRow>();
  for (const part of chunks(pageIds, 50)) {
    const { data } = await admin.from("pages").select("id, slug, title, status, specialty:specialties(name, slug)").in("id", part);
    for (const r of (data ?? []) as unknown as PageRow[]) pages.set(Number(r.id), r);
  }
  const out: AudioLessonEntry[] = [];
  const seen = new Set<number>();
  for (const g of groups) {
    const deck = decks.get(Number(g.page_id));
    const lesson = lessons.get(Number(g.audiocard_lesson_id));
    const page = lesson ? pages.get(Number(lesson.page_id)) : undefined;
    if (!deck || !lesson || !page || seen.has(Number(lesson.id))) continue;
    if (deck.slug.startsWith("retirados-") || page.slug.startsWith("retirados-")) continue;
    const sp = Array.isArray(deck.specialty) ? deck.specialty[0] ?? null : deck.specialty;
    if (!sp) continue;
    seen.add(Number(lesson.id));
    out.push({
      lessonId: Number(lesson.id),
      topic: g.label,
      slug: slugOf(g.label),
      specialty: sp.name,
      specialtySlug: sp.slug,
      pageId: Number(page.id),
      pageSlug: page.slug,
      pageTitle: page.title,
      audioUrl: lesson.audio_url || null,
      pending: pending.get(Number(lesson.id)) ?? null,
    });
  }
  return out.sort((a, b) => a.specialty.localeCompare(b.specialty, "pt-BR") || a.topic.localeCompare(b.topic, "pt-BR"));
}

/**
 * Is the file identical to the published audio? Only the site's own CDN is read (a public file, as every student does).
 * The size comes first (one HEAD); the bytes are fetched and hashed only when the sizes are the same.
 */
async function compareWithPublished(url: string, size: number, sha256: string): Promise<"same" | "different" | "unknown"> {
  if (!isOwnCdn(url)) return "unknown";
  try {
    const head = await fetch(url, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (!head.ok) return "unknown";
    const len = Number(head.headers.get("content-length"));
    if (Number.isFinite(len) && len > 0 && len !== size) return "different";
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(60000) });
    if (!res.ok) return "unknown";
    return createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex") === sha256 ? "same" : "different";
  } catch {
    return "unknown";
  }
}

// A pick re-runs the analysis of the whole zip: what was already compared is remembered for a few minutes.
const COMPARE_TTL_MS = 5 * 60 * 1000;
const compareCache = new Map<string, { at: number; value: "same" | "different" | "unknown" }>();

async function compareCached(url: string, size: number, sha256: string) {
  const key = `${url}|${size}|${sha256}`;
  const hit = compareCache.get(key);
  if (hit && Date.now() - hit.at < COMPARE_TTL_MS) return hit.value;
  const value = await compareWithPublished(url, size, sha256);
  if (value !== "unknown") {
    if (compareCache.size > 600) compareCache.clear();
    compareCache.set(key, { at: Date.now(), value });
  }
  return value;
}

async function buildContext(admin: Admin, files: AudioFileInput[], choices: Map<number, AudioChoice>): Promise<AudioContext> {
  const lessons = await loadLessons(admin);
  const ctx: AudioContext = { lessons, compare: new Map() };
  // The files are matched once to find which published audios have to be compared, then analysed again with the results.
  const first = analyzeAudioFiles(files, ctx, choices);
  const todo = first.filter((a) => a.lesson?.audioUrl && !a.pending && (a.status === "alterado" || a.status === "sem_alteracoes"));
  const bySeq = new Map(files.map((f) => [f.seq, f]));
  const seenLessons = new Set<number>();
  const jobs = todo.filter((a) => (seenLessons.has(a.lesson!.lessonId) ? false : (seenLessons.add(a.lesson!.lessonId), true)));
  for (const part of chunks(jobs, 6)) {
    await Promise.all(
      part.map(async (a) => {
        const f = bySeq.get(a.seq);
        if (!f?.sha256) return;
        ctx.compare!.set(a.lesson!.lessonId, await compareCached(a.lesson!.audioUrl!, f.size, f.sha256));
      }),
    );
  }
  return ctx;
}

const choiceMap = (choices: AudioChoice[] | undefined) =>
  new Map((choices ?? []).filter((c) => c && Number.isInteger(c.seq)).map((c) => [c.seq, { seq: c.seq, include: !!c.include, lessonId: Number.isInteger(c.lessonId) ? (c.lessonId as number) : null }]));

/** Análise prévia: nothing is written. */
export async function analyzeAudioImport(input: AudioImportInput, choices: AudioChoice[] = []): Promise<AudioAnalyzeResult> {
  try {
    if (!(await requireContentEditor())) return { ok: false, error: "FORBIDDEN" };
    if (Array.isArray(input?.files) && input.files.length > MAX_AUDIO_FILES) return { ok: false, error: "TOO_MANY", count: input.files.length };
    const files = sanitize(input);
    if (!files) return { ok: false, error: "INVALID_INPUT" };
    if (input.mode === "individual" && files.length !== 1) return { ok: false, error: "MODE_MISMATCH", count: files.length };
    const admin = createAdminClient();
    const ctx = await buildContext(admin, files, choiceMap(choices));
    const items = analyzeAudioFiles(files, ctx, choiceMap(choices));
    const { data: prev } = await admin.from("content_imports").select("id, created_at, file_name, status").eq("file_sha256", input.fileSha256).order("created_at", { ascending: false }).limit(10);
    return {
      ok: true,
      items,
      distribution: audioDistribution(items),
      lessons: ctx.lessons.map((l) => ({ lessonId: l.lessonId, topic: l.topic, specialty: l.specialty })),
      previousImports: (prev ?? []).map((p) => ({ id: Number(p.id), createdAt: p.created_at as string, fileName: p.file_name as string, status: p.status as string })),
    };
  } catch (e) {
    console.error("[analyzeAudioImport]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

const emptyItem = (a: AudioFileAnalysis, f: AudioFileInput): AudioImportItem => ({
  seq: a.seq,
  lesson_id: a.lesson!.lessonId,
  topic: a.lesson!.topic,
  file: a.name,
  size: f.size,
  sha256: f.sha256,
  change: a.lesson!.audioUrl ? "atualizada" : "nova",
  state: "planejado",
  storage_path: null,
  uploaded_at: null,
  previous_url: a.lesson!.audioUrl,
  new_url: null,
  error: null,
});

/**
 * "Importar para os áudios pendentes", step 1: the selected files are analysed again on the server and the import is
 * opened in the log with one PLANNED item per file. The browser then sends the files one by one (uploadAudioImportFile).
 */
export async function startAudioImport(input: AudioImportInput, choices: AudioChoice[]): Promise<AudioStartResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const files = sanitize(input);
    if (!files) return { ok: false, error: input?.files?.length > MAX_AUDIO_FILES ? "TOO_MANY" : "INVALID_INPUT" };
    if (input.mode === "individual" && files.length !== 1) return { ok: false, error: "MODE_MISMATCH" };
    const chosen = choiceMap(choices);
    const admin = createAdminClient();
    // The analysis is redone here, on the server, from the file list: what is written never comes from the browser's view of it.
    const ctx = await buildContext(admin, files, chosen);
    const analyses = analyzeAudioFiles(files, ctx, chosen);
    const selected = analyses.filter((a) => !!chosen.get(a.seq)?.include && isAudioWritable(a));
    if (selected.length === 0) return { ok: false, error: "NOTHING_SELECTED" };
    const skippedItems = [...chosen.values()].filter((c) => c.include && !selected.some((a) => a.seq === c.seq)).map((c) => c.seq);
    const bySeq = new Map(files.map((f) => [f.seq, f]));

    const totals: Record<string, number> = { novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0, selecionados: selected.length };
    for (const a of analyses) totals[a.status] += 1;
    const { data: imp, error: impErr } = await admin
      .from("content_imports")
      .insert({ resource: "audiocards", mode: input.mode, file_name: input.fileName, file_sha256: input.fileSha256, file_size: input.fileSize, template_version: AUDIO_TEMPLATE_VERSION, totals, created_by: editor.userId })
      .select("id, created_at")
      .single();
    if (impErr || !imp) return { ok: false, error: "FAILED" };
    const importId = Number(imp.id);

    const byPage = new Map<number, AudioFileAnalysis[]>();
    for (const a of selected) byPage.set(a.lesson!.pageId, [...(byPage.get(a.lesson!.pageId) ?? []), a]);
    const queue: AudioQueueItem[] = [];
    for (const [pageId, list] of [...byPage].sort((x, y) => x[0] - y[0])) {
      const items = list.map((a) => emptyItem(a, bySeq.get(a.seq)!));
      const { error } = await admin.from("content_import_pages").insert({ import_id: importId, page_id: pageId, draft_created_at: imp.created_at, draft_revision: 0, items, status: "rascunho" });
      if (error) {
        console.error("[startAudioImport] page", pageId, error.message);
        return { ok: false, error: "FAILED" };
      }
      for (const a of list) queue.push({ seq: a.seq, path: a.path, lessonId: a.lesson!.lessonId, size: bySeq.get(a.seq)!.size });
    }
    await admin.from("admin_audit_log").insert({
      actor_user_id: editor.userId,
      action: "content_import_audio_started",
      target_user_id: null,
      details: { import_id: importId, resource: "audiocards", file_name: input.fileName, files: queue.length },
    });
    revalidatePath("/admin/importar");
    return { ok: true, importId, queue, skippedItems };
  } catch (e) {
    console.error("[startAudioImport]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

type PageItems = { pageId: number; items: AudioImportItem[]; updatedAt: string; status: string };

async function loadPages(admin: Admin, importId: number): Promise<PageItems[]> {
  const { data } = await admin.from("content_import_pages").select("page_id, items, updated_at, status").eq("import_id", importId).order("page_id");
  return (data ?? []).map((r) => ({ pageId: Number(r.page_id), items: (r.items ?? []) as AudioImportItem[], updatedAt: r.updated_at as string, status: r.status as string }));
}

/** Changes one page's items with an optimistic check, so two calls never overwrite each other's change. */
async function updateItems(admin: Admin, importId: number, pageId: number, mutate: (items: AudioImportItem[]) => AudioImportItem[]): Promise<boolean> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { data: row } = await admin.from("content_import_pages").select("items, updated_at").eq("import_id", importId).eq("page_id", pageId).maybeSingle();
    if (!row) return false;
    const next = mutate((row.items ?? []) as AudioImportItem[]);
    const { data: upd } = await admin
      .from("content_import_pages")
      .update({ items: next, status: pageStatusOf(next), updated_at: new Date().toISOString() })
      .eq("import_id", importId)
      .eq("page_id", pageId)
      .eq("updated_at", row.updated_at as string)
      .select("page_id");
    if (upd && upd.length > 0) return true;
  }
  return false;
}

async function openAudioImport(admin: Admin, importId: number): Promise<{ status: string } | null> {
  if (!Number.isInteger(importId)) return null;
  const { data: imp } = await admin.from("content_imports").select("id, resource, status").eq("id", importId).maybeSingle();
  if (!imp || imp.resource !== "audiocards") return null;
  return { status: imp.status as string };
}

/**
 * Step 2, once per file: the MP3 goes to the protected storage and becomes the lesson's pending audio. The file must be
 * the one the analysis saw (same size, same hash), and the lesson must still have no pending audio of its own.
 */
export async function uploadAudioImportFile(formData: FormData): Promise<AudioUploadResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const importId = Number(formData.get("importId"));
    const seq = Number(formData.get("seq"));
    const file = formData.get("file");
    const admin = createAdminClient();
    const imp = await openAudioImport(admin, importId);
    if (!imp || !Number.isInteger(seq)) return { ok: false, error: "NOT_FOUND" };
    if (imp.status !== "aberta") return { ok: false, error: "IMPORT_CLOSED" };
    const pages = await loadPages(admin, importId);
    const page = pages.find((p) => p.items.some((i) => i.seq === seq));
    const item = page?.items.find((i) => i.seq === seq);
    if (!page || !item || (item.state !== "planejado" && item.state !== "falhou")) return { ok: false, error: "NOT_PLANNED" };
    const fail = async (error: Extract<AudioUploadResult, { ok: false }>["error"]): Promise<AudioUploadResult> => {
      await updateItems(admin, importId, page.pageId, (items) => items.map((i) => (i.seq === seq ? { ...i, state: "falhou", error } : i)));
      return { ok: false, error };
    };
    if (validateAudioFile(file) || !(file instanceof File)) return fail("BAD_FILE");
    if (file.size !== item.size) return fail("FILE_CHANGED");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!looksLikeMp3(bytes)) return fail("BAD_FILE");
    if (item.sha256 && createHash("sha256").update(bytes).digest("hex") !== item.sha256) return fail("FILE_CHANGED");

    const { data: existing } = await admin.from("lesson_audio_pending").select("lesson_id").eq("lesson_id", item.lesson_id).maybeSingle();
    if (existing) return fail("PENDING_EXISTS");
    const stored = await storeProtectedAudio(`aula-${item.lesson_id}`, file);
    if ("error" in stored) return fail("UPLOAD_FAILED");
    const uploadedAt = new Date().toISOString();
    const { error } = await admin.from("lesson_audio_pending").insert({
      lesson_id: item.lesson_id,
      storage_path: stored.path,
      filename: item.file.slice(0, 200),
      mime: (file.type || "").slice(0, 100) || "audio/mpeg",
      size_bytes: file.size,
      uploaded_by: editor.userId,
      uploaded_at: uploadedAt,
    });
    if (error) {
      await removeProtectedAudio([stored.path]);
      return fail(error.code === "23505" ? "PENDING_EXISTS" : "UPLOAD_FAILED");
    }
    const ok = await updateItems(admin, importId, page.pageId, (items) =>
      items.map((i) => (i.seq === seq ? { ...i, state: "guardado", storage_path: stored.path, uploaded_at: uploadedAt, error: null } : i)),
    );
    if (!ok) {
      // the log could not record it: undo, so no pending audio exists that the import does not know about
      await admin.from("lesson_audio_pending").delete().eq("lesson_id", item.lesson_id).eq("storage_path", stored.path);
      await removeProtectedAudio([stored.path]);
      return { ok: false, error: "FAILED" };
    }
    await admin.from("admin_audit_log").insert({
      actor_user_id: editor.userId,
      action: "lesson_audio_pending_uploaded",
      target_user_id: null,
      details: { lesson_id: item.lesson_id, filename: item.file, size_bytes: file.size, import_id: importId },
    });
    return { ok: true, lessonId: item.lesson_id };
  } catch (e) {
    console.error("[uploadAudioImportFile]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

/** Step 3: the import's totals once every file has been sent. */
export async function finishAudioImport(importId: number): Promise<AudioFinishResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const admin = createAdminClient();
    if (!(await openAudioImport(admin, importId))) return { ok: false, error: "NOT_FOUND" };
    const items = (await loadPages(admin, importId)).flatMap((p) => p.items);
    const stored = items.filter((i) => i.state === "guardado").length;
    const failed = items.filter((i) => i.state === "falhou" || i.state === "planejado").length;
    await admin.from("admin_audit_log").insert({
      actor_user_id: editor.userId,
      action: "content_import_audio_written",
      target_user_id: null,
      details: { import_id: importId, resource: "audiocards", stored, failed },
    });
    revalidatePath("/admin/importar");
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, stored, failed };
  } catch (e) {
    console.error("[finishAudioImport]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

async function pendingStillTheImports(admin: Admin, item: AudioImportItem): Promise<"yes" | "no_pending" | "changed"> {
  const { data } = await admin.from("lesson_audio_pending").select("storage_path").eq("lesson_id", item.lesson_id).maybeSingle();
  if (!data) return "no_pending";
  return data.storage_path === item.storage_path ? "yes" : "changed";
}

/**
 * Publishes the audios asked for, one lesson at a time, through publishPendingLessonAudio (the function behind
 * "Publicar áudio"): the file is copied to the CDN under a new name, the lesson points at it, the previous address goes to
 * the lesson's audio history. Only the audio THIS import stored is published: when someone replaced the pending audio
 * since, that lesson is left alone.
 */
export async function publishAudioImport(importId: number, lessonIds: number[]): Promise<AudioPublishResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    if (!Array.isArray(lessonIds)) return { ok: false, error: "NOT_FOUND" };
    const admin = createAdminClient();
    if (!(await openAudioImport(admin, importId))) return { ok: false, error: "NOT_FOUND" };
    const pages = await loadPages(admin, importId);
    const out: AudioPublishItemResult[] = [];
    for (const lessonId of [...new Set(lessonIds.filter((n) => Number.isInteger(n)))].sort((a, b) => a - b)) {
      const page = pages.find((p) => p.items.some((i) => i.lesson_id === lessonId));
      const item = page?.items.find((i) => i.lesson_id === lessonId);
      if (!page || !item || item.state !== "guardado") {
        out.push({ lessonId, result: "NOT_STORED" });
        continue;
      }
      const same = await pendingStillTheImports(admin, item);
      if (same !== "yes") {
        out.push({ lessonId, result: same === "no_pending" ? "NO_PENDING" : "PENDING_CHANGED" });
        continue;
      }
      const { data: before } = await admin.from("lessons").select("audio_url").eq("id", lessonId).maybeSingle();
      const res = await publishPendingLessonAudio(lessonId);
      if (!res.ok) {
        out.push({ lessonId, result: "FAILED" });
        continue;
      }
      await updateItems(admin, importId, page.pageId, (items) =>
        items.map((i) => (i.lesson_id === lessonId ? { ...i, state: "publicado", new_url: res.url, previous_url: (before?.audio_url as string | null) ?? i.previous_url } : i)),
      );
      out.push({ lessonId, result: "ok", url: res.url });
    }
    revalidatePath("/admin/importar");
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, items: out };
  } catch (e) {
    console.error("[publishAudioImport]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

/** Takes one stored audio back out (the pending audio goes; the published one never changed). */
async function discardStored(admin: Admin, item: AudioImportItem): Promise<"discarded" | "kept"> {
  const same = await pendingStillTheImports(admin, item);
  if (same === "changed") return "kept";
  if (same === "yes") {
    await admin.from("lesson_audio_pending").delete().eq("lesson_id", item.lesson_id).eq("storage_path", item.storage_path as string);
    await removeProtectedAudio([item.storage_path as string]);
  }
  return "discarded";
}

/** Cancels the import: every pending audio it stored (and nobody replaced) is discarded; nothing published is touched. */
export async function cancelAudioImport(importId: number): Promise<AudioCancelResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const admin = createAdminClient();
    const imp = await openAudioImport(admin, importId);
    if (!imp) return { ok: false, error: "NOT_FOUND" };
    if (imp.status !== "aberta") return { ok: false, error: "IMPORT_CLOSED" };
    const discarded: number[] = [];
    const kept: number[] = [];
    for (const page of await loadPages(admin, importId)) {
      const results = new Map<number, "discarded" | "kept">();
      for (const item of page.items) {
        if (item.state === "guardado") {
          const r = await discardStored(admin, item);
          results.set(item.lesson_id, r);
          (r === "discarded" ? discarded : kept).push(item.lesson_id);
        }
      }
      await updateItems(admin, importId, page.pageId, (items) =>
        items.map((i) =>
          i.state === "guardado" ? { ...i, state: results.get(i.lesson_id) === "kept" ? "mantido" : "descartado" } : i.state === "planejado" || i.state === "falhou" ? { ...i, state: "descartado" } : i,
        ),
      );
    }
    await admin.from("content_imports").update({ status: "cancelada", closed_by: editor.userId, closed_at: new Date().toISOString() }).eq("id", importId).eq("status", "aberta");
    await admin.from("admin_audit_log").insert({
      actor_user_id: editor.userId,
      action: "content_import_cancelled",
      target_user_id: null,
      details: { import_id: importId, resource: "audiocards", discarded, kept },
    });
    revalidatePath("/admin/importar");
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, discarded, kept };
  } catch (e) {
    console.error("[cancelAudioImport]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

/** Withdraws ONE lesson's stored audio from the import (the others stay). */
export async function discardAudioImportItem(importId: number, lessonId: number): Promise<AudioDiscardResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const admin = createAdminClient();
    if (!(await openAudioImport(admin, importId))) return { ok: false, error: "NOT_FOUND" };
    const page = (await loadPages(admin, importId)).find((p) => p.items.some((i) => i.lesson_id === lessonId));
    const item = page?.items.find((i) => i.lesson_id === lessonId);
    if (!page || !item) return { ok: false, error: "NOT_FOUND" };
    if (item.state !== "guardado") return { ok: false, error: "NOT_STORED" };
    const r = await discardStored(admin, item);
    if (r === "kept") return { ok: false, error: "PENDING_CHANGED" };
    await updateItems(admin, importId, page.pageId, (items) => items.map((i) => (i.lesson_id === lessonId ? { ...i, state: "descartado" } : i)));
    await admin.from("admin_audit_log").insert({
      actor_user_id: editor.userId,
      action: "lesson_audio_pending_discarded",
      target_user_id: null,
      details: { lesson_id: lessonId, import_id: importId },
    });
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true };
  } catch (e) {
    console.error("[discardAudioImportItem]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

/**
 * I7 — reverting the import, step 1 (Karina 2026-12-14): PREPARES the restoration of every audio this import published
 * (item state "reversao_pendente"). Nothing changes for the students: lessons.audio_url is not written. For each
 * AudioCard the database says what the restoration will do — back to the previous audio, or back to NO audio when the
 * AudioCard had none before the import — and refuses (CHANGED_AFTER) an AudioCard whose audio is no longer the imported
 * one. Works on a closed import too.
 */
export async function prepareAudioImportRevert(importId: number): Promise<AudioRevertResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const admin = createAdminClient();
    if (!(await openAudioImport(admin, importId))) return { ok: false, error: "NOT_FOUND" };
    const out: AudioRevertItemResult[] = [];
    for (const page of await loadPages(admin, importId)) {
      for (const item of page.items) {
        if (item.state !== "publicado") continue;
        out.push(await callRevert(admin, "content_import_audio_revert_prepare", importId, item.lesson_id, editor.userId));
      }
    }
    revalidatePath("/admin/importar");
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, items: out };
  } catch (e) {
    console.error("[prepareAudioImportRevert]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

/** One database call of the revert (prepare, cancel or confirm); its answer is returned as a result, never thrown. */
async function callRevert(
  admin: Admin,
  fn: "content_import_audio_revert_prepare" | "content_import_audio_revert_cancel" | "content_import_audio_revert_confirm",
  importId: number,
  lessonId: number,
  userId: string,
): Promise<AudioRevertItemResult> {
  const { data, error } = await admin.rpc(fn, { p_import_id: importId, p_lesson_id: lessonId, p_user: userId });
  if (error) console.error(`[${fn}]`, lessonId, error.message);
  return revertResultOf(lessonId, data, !!error);
}

/**
 * I7 step 2: the editor CONFIRMS the restoration of the lessons named (the ones she listened to). This is the only
 * call that changes what students hear. Each lesson is its own transaction in the database: the lesson's audio is
 * compared with the imported one under a row lock (CHANGED_AFTER when someone changed it since — that lesson is left as
 * it is and the preparation is dropped); then lessons.audio_url, the audio history row, the import log and the audit
 * log are written together. With a previous audio the AudioCard goes back to it; without one it goes back to NO
 * published audio, and the imported file stays in the audio history (nothing is deleted) so it can be restored later.
 */
export async function confirmAudioImportRevert(importId: number, lessonIds: number[]): Promise<AudioRevertResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const ids = cleanLessonIds(lessonIds);
    if (!ids) return { ok: false, error: "NOT_FOUND" };
    const admin = createAdminClient();
    if (!(await openAudioImport(admin, importId))) return { ok: false, error: "NOT_FOUND" };
    const out: AudioRevertItemResult[] = [];
    for (const lessonId of ids) out.push(await callRevert(admin, "content_import_audio_revert_confirm", importId, lessonId, editor.userId));
    if (out.some((r) => r.result === "ok")) {
      revalidatePath("/admin/pages");
      revalidatePath("/admin/flashcards");
    }
    revalidatePath("/admin/importar");
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, items: out };
  } catch (e) {
    console.error("[confirmAudioImportRevert]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

/** I7: drops the preparation of the lessons named. The AudioCards keep the audio they have; nothing else changes. */
export async function cancelAudioImportRevert(importId: number, lessonIds: number[]): Promise<AudioRevertResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const ids = cleanLessonIds(lessonIds);
    if (!ids) return { ok: false, error: "NOT_FOUND" };
    const admin = createAdminClient();
    if (!(await openAudioImport(admin, importId))) return { ok: false, error: "NOT_FOUND" };
    const out: AudioRevertItemResult[] = [];
    for (const lessonId of ids) out.push(await callRevert(admin, "content_import_audio_revert_cancel", importId, lessonId, editor.userId));
    revalidatePath("/admin/importar");
    revalidatePath(`/admin/importar/${importId}`);
    return { ok: true, items: out };
  } catch (e) {
    console.error("[cancelAudioImportRevert]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}
