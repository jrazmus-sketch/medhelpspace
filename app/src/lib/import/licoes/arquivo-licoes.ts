// Lesson import (I2 + I3): reads the file the admin chose, in the BROWSER (also used by the fidelity script, in Node).
// A Word document (.docx) for every resource; for MedVoice also a .zip with the Word script(s) and the .mp3 audios.
// It never sends the Word file or the audios anywhere: the server receives the parsed lessons (a model, never HTML), the
// pictures of the lessons it writes, and the audios that changed are uploaded one at a time by the page.
// Pure: no server-only imports, no DOM.

import { unzipSync } from "fflate";
import { DocxReadError, readDocx, type DocxReadErrorCode } from "../docx-reader";
import { parseLessonsDocument } from "./word-licoes";
import { audioStem } from "./analise-licoes";
import type { LessonResource } from "./recursos";
import type { FileAudio, ImportMode, LessonFileInput, ParsedLesson } from "./tipos";

export type ReadLessonsError = DocxReadErrorCode | "ZIP_EMPTY" | "ZIP_NO_DOCX" | "ZIP_NOT_ALLOWED" | "TOO_LARGE_FILE";

export type ReadLessonsResult =
  | {
      ok: true;
      input: LessonFileInput;
      /** The pictures of the file, by sha256 (sent to the server only for the items that are written). */
      imageBytes: Map<string, Uint8Array>;
      /** The audio files of a MedVoice .zip: name → how to get its bytes (extracted one at a time). */
      zip: { bytes: Uint8Array; audioNames: string[] } | null;
    }
  | { ok: false; error: ReadLessonsError };

export const MAX_ZIP_BYTES = 1024 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 100 * 1024 * 1024;

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const isIgnoredEntry = (name: string) => name.startsWith("__MACOSX/") || /(^|\/)(~\$|\.)/.test(name);

function baseName(name: string): string {
  return name.split(/[\\/]/).pop() ?? name;
}

/** "avc-isquemico-medvoice.md.docx" → "avc isquemico"; "avc-isquemico_M.mp3" → "avc isquemico". */
function pairKey(name: string): string {
  const n = baseName(name).replace(/\.docx$/i, "").replace(/\.md$/i, "").replace(/[-_ ]medvoice$/i, "");
  return audioStem(n);
}

/** Does the package look like a Word document (it has word/document.xml)? */
function isWordPackage(bytes: Uint8Array): boolean {
  try {
    return "word/document.xml" in unzipSync(bytes, { filter: (f) => f.name === "word/document.xml" });
  } catch {
    return false;
  }
}

function listZip(bytes: Uint8Array): { name: string; size: number }[] {
  const out: { name: string; size: number }[] = [];
  unzipSync(bytes, {
    filter: (f) => {
      out.push({ name: f.name, size: f.originalSize });
      return false;
    },
  });
  return out;
}

/** The bytes of one file of a .zip (the others are not inflated). */
export function extractZipEntry(zipBytes: Uint8Array, name: string): Uint8Array | null {
  const got = unzipSync(zipBytes, { filter: (f) => f.name === name });
  return got[name] ?? null;
}

export async function readLessonsFile(resource: LessonResource, mode: ImportMode, fileName: string, bytes: Uint8Array): Promise<ReadLessonsResult> {
  if (bytes.length > MAX_ZIP_BYTES) return { ok: false, error: "TOO_LARGE_FILE" };
  const fileSha256 = await sha256Hex(bytes);
  try {
    if (!(bytes[0] === 0x50 && bytes[1] === 0x4b) || isWordPackage(bytes)) return await fromDocx(resource, mode, fileName, bytes, fileSha256);
    if (resource !== "medvoice") return { ok: false, error: "ZIP_NOT_ALLOWED" };
    return await fromZip(mode, fileName, bytes, fileSha256);
  } catch (e) {
    if (e instanceof DocxReadError) return { ok: false, error: e.code };
    return { ok: false, error: "CORRUPT_ZIP" };
  }
}

async function fromDocx(resource: LessonResource, mode: ImportMode, fileName: string, bytes: Uint8Array, fileSha256: string): Promise<ReadLessonsResult> {
  const doc = await readDocx(bytes, { rich: true });
  const parsed = parseLessonsDocument(doc, resource, { sourceDoc: resource === "medvoice" ? baseName(fileName) : null });
  return {
    ok: true,
    input: {
      resource,
      mode,
      fileName,
      fileSha256,
      fileSize: bytes.length,
      templateVersion: parsed.templateVersion,
      lessons: parsed.lessons,
      fileIssues: parsed.fileIssues,
      ignored: parsed.ignored,
      audios: [],
      images: parsed.images,
    },
    imageBytes: parsed.imageBytes,
    zip: null,
  };
}

async function fromZip(mode: ImportMode, fileName: string, bytes: Uint8Array, fileSha256: string): Promise<ReadLessonsResult> {
  const entries = listZip(bytes).filter((e) => !isIgnoredEntry(e.name));
  if (!entries.length) return { ok: false, error: "ZIP_EMPTY" };
  const docs = entries.filter((e) => /\.docx$/i.test(e.name));
  const mp3s = entries.filter((e) => /\.mp3$/i.test(e.name));
  if (!docs.length) return { ok: false, error: "ZIP_NO_DOCX" };

  // the audios: name, size and sha256 (each file is inflated, hashed and dropped, one at a time)
  const audios: FileAudio[] = [];
  for (const m of mp3s) {
    if (m.size > MAX_AUDIO_BYTES) {
      audios.push({ name: baseName(m.name), size: m.size, sha256: "" });
      continue;
    }
    const data = extractZipEntry(bytes, m.name);
    if (data) audios.push({ name: baseName(m.name), size: data.length, sha256: await sha256Hex(data) });
  }

  const lessons: ParsedLesson[] = [];
  const fileIssues: LessonFileInput["fileIssues"] = [];
  const ignored: LessonFileInput["ignored"] = [];
  const images = new Map<string, LessonFileInput["images"][number]>();
  const imageBytes = new Map<string, Uint8Array>();
  let templateVersion: number | null = null;
  const audioByKey = new Map<string, string>();
  for (const a of audios) if (!audioByKey.has(pairKey(a.name))) audioByKey.set(pairKey(a.name), a.name);

  for (const d of docs) {
    const data = extractZipEntry(bytes, d.name);
    if (!data) continue;
    const doc = await readDocx(data, { rich: true });
    const parsed = parseLessonsDocument(doc, "medvoice", { sourceDoc: baseName(d.name) });
    const offset = lessons.length;
    // one lesson and no "Áudio:" line: the audio is the one with the document's name
    const pair = audioByKey.get(pairKey(d.name)) ?? null;
    for (const l of parsed.lessons) {
      const seq = offset + l.seq;
      lessons.push({ ...l, seq, audioFile: l.audioFile ?? (parsed.lessons.length === 1 ? pair : null) });
    }
    for (const i of parsed.fileIssues) fileIssues.push(docs.length > 1 ? { ...i, params: { ...(i.params ?? {}), file: baseName(d.name) } } : i);
    for (const g of parsed.ignored) ignored.push({ ...g, lesson: g.lesson === null ? null : offset + g.lesson });
    for (const im of parsed.images) images.set(im.sha256, im);
    for (const [k, v] of parsed.imageBytes) imageBytes.set(k, v);
    if (templateVersion === null) templateVersion = parsed.templateVersion;
  }
  return {
    ok: true,
    input: {
      resource: "medvoice",
      mode,
      fileName,
      fileSha256,
      fileSize: bytes.length,
      templateVersion,
      lessons,
      fileIssues,
      ignored,
      audios,
      images: [...images.values()],
    },
    imageBytes,
    zip: { bytes, audioNames: mp3s.map((m) => m.name) },
  };
}
