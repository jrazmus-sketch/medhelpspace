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

/** I7: one published audio of the import put back to the audio the AudioCard had before it. */
export type AudioRevertItemResult = { lessonId: number; result: "ok" | "CHANGED_AFTER" | "NO_PREVIOUS" | "NOT_PUBLISHED" | "FAILED" };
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
   *  falhou: the upload did not finish · revertido: published, then put back to the previous audio (I7). */
  state: "planejado" | "guardado" | "publicado" | "descartado" | "mantido" | "falhou" | "revertido";
  storage_path: string | null;
  uploaded_at: string | null;
  previous_url: string | null;
  new_url: string | null;
  error: string | null;
};
