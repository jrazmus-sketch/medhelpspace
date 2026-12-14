// Importação I5 — the shapes the AudioCards import Server Actions exchange with the admin screen. Types only
// ("use server" files may export async functions only).

import type { ImportMode, PreviousImport } from "@/lib/import/tipos-importacao";
import type { ResourceError } from "@/lib/import/tipos-recursos";
import type { AudioFileInput, IgnoredEntry } from "@/lib/import/audiocards";
import type { AudioChoice, AudioDistributionRow, AudioFileAnalysis } from "@/lib/import/analise-audiocards";

export type { AudioChoice, AudioFileAnalysis, AudioFileInput, IgnoredEntry };

export type AudioImportInput = {
  /** The zip's name. */
  fileName: string;
  /** sha-256 of the zip's content list (names, sizes, CRC-32s): the zip itself is never loaded whole. */
  fileSha256: string;
  fileSize: number;
  mode: ImportMode;
  files: AudioFileInput[];
  ignored: IgnoredEntry[];
};

/** Every AudioCard, for the admin's pick when a topic is not found. */
export type AudioLessonOption = { lessonId: number; topic: string; specialty: string };

export type AudioAnalyzeResult =
  | { ok: true; items: AudioFileAnalysis[]; distribution: AudioDistributionRow[]; lessons: AudioLessonOption[]; previousImports: PreviousImport[] }
  | { ok: false; error: ResourceError; count?: number };

export type AudioQueueItem = { seq: number; path: string; lessonId: number; size: number };

export type AudioStartResult =
  | { ok: true; importId: number; queue: AudioQueueItem[]; skippedItems: number[] }
  | { ok: false; error: ResourceError | "NOTHING_SELECTED" };

export type AudioUploadResult =
  | { ok: true; lessonId: number }
  | { ok: false; error: "FORBIDDEN" | "NOT_FOUND" | "IMPORT_CLOSED" | "NOT_PLANNED" | "FILE_CHANGED" | "BAD_FILE" | "PENDING_EXISTS" | "UPLOAD_FAILED" | "FAILED" };

export type AudioFinishResult = { ok: true; stored: number; failed: number } | { ok: false; error: "FORBIDDEN" | "NOT_FOUND" | "FAILED" };

export type AudioPublishItemResult = { lessonId: number; result: "ok" | "NOT_STORED" | "PENDING_CHANGED" | "NO_PENDING" | "FAILED"; url?: string };
export type AudioPublishResult = { ok: true; items: AudioPublishItemResult[] } | { ok: false; error: "FORBIDDEN" | "NOT_FOUND" | "FAILED" };

export type AudioCancelResult =
  | { ok: true; discarded: number[]; kept: number[] }
  | { ok: false; error: "FORBIDDEN" | "NOT_FOUND" | "IMPORT_CLOSED" | "FAILED" };

/**
 * I7 — reverting an AudioCards import is a two-step operation (Karina 2026-12-14): "Reverter" only PREPARES the
 * restoration of each published audio (nothing changes for students), then each one — or all — is CONFIRMED, or the
 * preparation is cancelled. What a restoration does for one item:
 *  - previous: the AudioCard had an audio before the import and goes back to it;
 *  - no_audio: the AudioCard had NO audio before the import and goes back to no published audio (the imported file
 *    stays in the lesson's audio history and can be restored later; nothing is deleted).
 */
export type AudioRevertKind = "previous" | "no_audio";
export type AudioRevertItemResult = {
  lessonId: number;
  result:
    | "ok"
    | "CHANGED_AFTER"
    | "NOT_PUBLISHED"
    | "ALREADY_PREPARED"
    | "NOT_PREPARED"
    | "NOT_IN_HISTORY"
    | "ALREADY_CURRENT"
    | "NOT_FOUND"
    | "FAILED";
  /** On "ok" (prepare and confirm): what the restoration does (or did). */
  kind?: AudioRevertKind;
};
export type AudioRevertResult = { ok: true; items: AudioRevertItemResult[] } | { ok: false; error: "FORBIDDEN" | "NOT_FOUND" | "FAILED" };

export type AudioDiscardResult = { ok: true } | { ok: false; error: "FORBIDDEN" | "NOT_FOUND" | "NOT_STORED" | "PENDING_CHANGED" | "FAILED" };

/** One planned/stored/published file of an import, as the import log keeps it (content_import_pages.items). */
export type AudioImportItem = {
  seq: number;
  lesson_id: number;
  topic: string;
  file: string;
  size: number;
  sha256: string | null;
  change: "nova" | "atualizada";
  /** planejado: waiting for its upload · guardado: in protected storage, waiting for publication · publicado ·
   *  descartado: the pending audio was discarded · mantido: cancelled but the pending audio was changed since (left as it is) ·
   *  falhou: the upload did not finish · reversao_pendente: published, and its restoration is PREPARED, waiting for the
   *  editor's confirmation (nothing changed for students) · revertido: published, then restored (I7). */
  state: "planejado" | "guardado" | "publicado" | "descartado" | "mantido" | "falhou" | "reversao_pendente" | "revertido";
  storage_path: string | null;
  uploaded_at: string | null;
  previous_url: string | null;
  new_url: string | null;
  error: string | null;
  /** Set when the restoration was prepared (removed when the preparation is cancelled). */
  revert_prepared_at?: string;
  revert_prepared_by?: string | null;
  /** Set when the restoration was confirmed: when, by whom, and what it did. */
  reverted_at?: string;
  reverted_by?: string | null;
  revert_kind?: AudioRevertKind;
};
