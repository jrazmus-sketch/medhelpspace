// Importação I5 — what the browser does with the zip of an AudioCards delivery before anything is sent: list its entries,
// leave out what an operating system adds, and read each audio entry once (one at a time, never the whole zip in memory)
// to hash it and check it is an MP3. Shared by the admin screen and the scripts that test it. No server imports.

import { listZip, readZipEntry, type ZipEntry } from "./zip-leitor";
import { MAX_AUDIO_FILES, MAX_AUDIO_FILE_BYTES, ignoredReason, looksLikeMp3, manifestText, parseAudioName, type AudioFileInput, type IgnoredEntry } from "./audiocards";

export type InspectedZip = {
  files: AudioFileInput[];
  ignored: IgnoredEntry[];
  /** seq → the entry, to read the bytes again when they are sent. */
  entries: Map<number, ZipEntry>;
  /** sha-256 of the zip's content list (names, sizes, CRC-32s). */
  manifestSha: string;
};

export class ZipTooManyError extends Error {
  count: number;
  constructor(count: number) {
    super("TOO_MANY");
    this.count = count;
  }
}

export class ZipEmptyError extends Error {
  constructor() {
    super("EMPTY");
  }
}

export async function sha256OfBytes(bytes: Uint8Array): Promise<string> {
  const d = await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Throws ZipReadError (not a zip, damaged), ZipEmptyError (no audio entry) or ZipTooManyError. */
export async function inspectAudioZip(zip: Blob, onProgress?: (done: number, total: number, current: string) => void): Promise<InspectedZip> {
  const all = await listZip(zip);
  const ignored: IgnoredEntry[] = [];
  const wanted: ZipEntry[] = [];
  for (const e of all) {
    const why = ignoredReason(e.name);
    if (why) ignored.push({ path: e.name, reason: why });
    else wanted.push(e);
  }
  if (wanted.length === 0) throw new ZipEmptyError();
  if (wanted.length > MAX_AUDIO_FILES) throw new ZipTooManyError(wanted.length);
  const files: AudioFileInput[] = [];
  const entries = new Map<number, ZipEntry>();
  for (let i = 0; i < wanted.length; i++) {
    const e = wanted[i];
    onProgress?.(i, wanted.length, parseAudioName(e.name).base);
    let sha256: string | null = null;
    let mp3 = false;
    let readable = true;
    if (e.size > MAX_AUDIO_FILE_BYTES) {
      mp3 = true; // not read: the analysis reports it as too large
    } else if (/\.mp3$/i.test(e.name) && e.size > 0) {
      try {
        const bytes = await readZipEntry(zip, e);
        sha256 = await sha256OfBytes(bytes);
        mp3 = looksLikeMp3(bytes);
      } catch {
        readable = false;
      }
    }
    files.push({ seq: i, path: e.name, size: e.size, sha256, mp3, readable });
    entries.set(i, e);
  }
  const manifestSha = await sha256OfBytes(new TextEncoder().encode(manifestText(wanted)));
  return { files, ignored, entries, manifestSha };
}
