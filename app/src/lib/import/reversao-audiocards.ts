// Importação I7 — reverting an AudioCards import in two steps (Karina 2026-12-14, binding). Pure rules, shared by the
// Server Actions and the admin screen, and mirrored by the database functions that are the real authority
// (schema-patch-importacao-audio-reversao.sql): "Reverter" PREPARES the restoration of each published audio and changes
// nothing for the students; each item (or all of them) is then CONFIRMED, or the preparation is cancelled.
//   - an AudioCard that had an audio before the import goes back to it (kind "previous");
//   - an AudioCard that had NO audio before the import goes back to no published audio (kind "no_audio"); the imported
//     file stays in the AudioCard's audio history and can be restored later: nothing is deleted;
//   - an AudioCard whose audio is no longer the imported one (someone changed it after the import, or after the
//     preparation) is refused, at preparation and again at confirmation (CHANGED_AFTER).

import type { AudioImportItem, AudioRevertItemResult, AudioRevertKind } from "@/lib/import/tipos-audiocards";

type ItemFacts = Pick<AudioImportItem, "state" | "previous_url" | "new_url">;

/** Did the AudioCard have a published audio before the import? */
export function hasPreviousAudio(item: Pick<AudioImportItem, "previous_url">): boolean {
  return typeof item.previous_url === "string" && item.previous_url.trim() !== "";
}

/** What a restoration of this item does: back to the previous audio, or back to no audio. */
export function revertKindOf(item: Pick<AudioImportItem, "previous_url">): AudioRevertKind {
  return hasPreviousAudio(item) ? "previous" : "no_audio";
}

const sameAudio = (live: string | null, imported: string | null): boolean => !!imported && imported.trim() !== "" && live === imported;

export type RevertVerdict =
  | { ok: true; kind: AudioRevertKind }
  | { ok: false; reason: "NOT_PUBLISHED" | "ALREADY_PREPARED" | "NOT_PREPARED" | "CHANGED_AFTER" };

/** "Reverter" on one item: only a published audio that the lesson still plays can be prepared. */
export function prepareVerdict(item: ItemFacts, liveUrl: string | null): RevertVerdict {
  if (item.state === "reversao_pendente") return { ok: false, reason: "ALREADY_PREPARED" };
  if (item.state !== "publicado" || !item.new_url) return { ok: false, reason: "NOT_PUBLISHED" };
  if (!sameAudio(liveUrl, item.new_url)) return { ok: false, reason: "CHANGED_AFTER" };
  return { ok: true, kind: revertKindOf(item) };
}

/** "Confirmar" on one item: it must have been prepared, and the lesson must still play the imported audio. */
export function confirmVerdict(item: ItemFacts, liveUrl: string | null): RevertVerdict {
  if (item.state !== "reversao_pendente") return { ok: false, reason: "NOT_PREPARED" };
  if (!sameAudio(liveUrl, item.new_url)) return { ok: false, reason: "CHANGED_AFTER" };
  return { ok: true, kind: revertKindOf(item) };
}

export const isRevertPrepared = (item: Pick<AudioImportItem, "state">): boolean => item.state === "reversao_pendente";

/** The items "Reverter" can prepare now (published, and the lesson still plays the imported audio). */
export function preparableItems<T extends ItemFacts & { currentUrl: string | null }>(items: T[]): T[] {
  return items.filter((i) => i.state === "publicado" && prepareVerdict(i, i.currentUrl).ok);
}

/** What the screen shows for a prepared item: the audio playing now, the audio that will come back, and whether the
 *  confirmation would be refused (the audio changed since). */
export function preparedView(item: ItemFacts, liveUrl: string | null): { kind: AudioRevertKind; importedUrl: string | null; returnsToUrl: string | null; canConfirm: boolean } {
  const kind = revertKindOf(item);
  return {
    kind,
    importedUrl: item.new_url,
    returnsToUrl: kind === "previous" ? (item.previous_url as string) : null,
    canConfirm: confirmVerdict(item, liveUrl).ok,
  };
}

/** The import log's status of one page, from its items (revert states count as "published by the import"). */
export function pageStatusOf(items: Pick<AudioImportItem, "state">[]): "rascunho" | "publicada" | "cancelada" {
  return items.some((i) => i.state === "planejado" || i.state === "guardado")
    ? "rascunho"
    : items.some((i) => i.state === "publicado" || i.state === "reversao_pendente" || i.state === "revertido")
      ? "publicada"
      : "cancelada";
}

const RPC_ERRORS = new Set<AudioRevertItemResult["result"]>([
  "CHANGED_AFTER",
  "NOT_PUBLISHED",
  "ALREADY_PREPARED",
  "NOT_PREPARED",
  "NOT_IN_HISTORY",
  "ALREADY_CURRENT",
  "NOT_FOUND",
]);

/** The database function's answer, as the action returns it. An unknown answer or a database error is "FAILED":
 *  nothing is assumed to have changed. */
export function revertResultOf(lessonId: number, data: unknown, rpcFailed: boolean): AudioRevertItemResult {
  if (rpcFailed) return { lessonId, result: "FAILED" };
  const res = (data ?? {}) as { ok?: unknown; error?: unknown; kind?: unknown };
  if (res.ok === true) return { lessonId, result: "ok", ...(res.kind === "previous" || res.kind === "no_audio" ? { kind: res.kind } : {}) };
  const error = res.error as AudioRevertItemResult["result"];
  return { lessonId, result: typeof error === "string" && RPC_ERRORS.has(error) ? error : "FAILED" };
}

/** The lesson ids the browser sent: whole numbers only, no repeats, in a stable order. */
export function cleanLessonIds(ids: unknown): number[] | null {
  if (!Array.isArray(ids) || ids.length > 1000) return null;
  return [...new Set(ids.filter((n): n is number => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
}
