// Importação I5 — AudioCards audio (Karina 2026-12-13, item 6). The delivery is a `.zip` with only MP3s; the TOPIC comes
// from the file name, the way her deliveries have always been named:
//     bradiarritmias_A.mp3              topic "Bradiarritmias"
//     obstetricia__puerperio_A.mp3      specialty prefix (two underscores) + topic "Puerpério"
//     cirurgia-geral__apendicite-A.mp3  the audio letter may follow "-" or "_"
// Pure functions: no database, no server imports (the browser reads the zip and runs these; the server runs them again).
// The import never writes a transcript: AudioCard texts are generated from the Flashcards by the database trigger.

import { norm } from "./questoes-oficiais";

export const AUDIO_TEMPLATE_ID = "MHS-AC";
export const AUDIO_TEMPLATE_VERSION = 1;
export const MAX_AUDIO_FILES = 400;
export const MAX_AUDIO_FILE_BYTES = 100 * 1024 * 1024;

/** What the browser tells the server about one entry of the zip (the bytes are sent one by one, later). */
export type AudioFileInput = {
  seq: number;
  /** The path inside the zip. */
  path: string;
  size: number;
  /** sha-256 of the entry's bytes (lowercase hex); null when it could not be read. */
  sha256: string | null;
  /** The bytes look like an MP3 (ID3 tag or MPEG frame sync). */
  mp3: boolean;
  /** The entry was read and its CRC-32 matched. */
  readable: boolean;
};

/** An entry of the zip that is not an audio file and is left out, listed for the admin (never dropped silently). */
export type IgnoredEntry = { path: string; reason: "folder" | "system" | "not_mp3" };

/**
 * What is left out of the zip's list of audio, but always listed for the admin: folders, the files an operating system
 * adds to a zip, and anything that is not an MP3 (a delivery often travels with the Word files of the same topics).
 */
export function ignoredReason(path: string): IgnoredEntry["reason"] | null {
  if (path.endsWith("/")) return "folder";
  const parts = path.split("/").filter(Boolean);
  const base = parts[parts.length - 1] ?? "";
  if (parts[0] === "__MACOSX" || base.startsWith("._") || base === ".DS_Store" || /^thumbs\.db$/i.test(base) || /^desktop\.ini$/i.test(base)) return "system";
  if (!/\.mp3$/i.test(base)) return "not_mp3";
  return null;
}

/** The text as a slug: lower case, no accents, words joined by "-" (how the delivered files are named). */
export function slugOf(s: string): string {
  return norm(s).replace(/ /g, "-");
}

export type ParsedAudioName = {
  /** The last segment of the path. */
  base: string;
  /** The folder the file sits in (last folder only), or null. */
  folder: string | null;
  extension: string;
  /** The specialty written before "__", or null. */
  prefix: string | null;
  /** The audio letter at the end of the name ("A" for AudioCards, "M" for MedVoice), or null. */
  letter: string | null;
  /** The topic as written (spaces for - and _), without extension, audio letter or prefix. */
  topic: string;
  /** The slugs to look the topic up by: without the audio letter first, then as written (a topic may really end in "A"). */
  slugs: string[];
};

/** "cardiologia/bradiarritmias_A.mp3" → folder "cardiologia", topic "bradiarritmias", slugs ["bradiarritmias"]. */
export function parseAudioName(path: string): ParsedAudioName {
  const parts = path.split("/").filter(Boolean);
  const base = parts[parts.length - 1] ?? "";
  const folder = parts.length > 1 ? parts[parts.length - 2] : null;
  const dot = base.lastIndexOf(".");
  const extension = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
  let stem = dot > 0 ? base.slice(0, dot) : base;
  stem = stem.trim();
  let prefix: string | null = null;
  const dbl = stem.indexOf("__");
  if (dbl > 0) {
    prefix = stem.slice(0, dbl);
    stem = stem.slice(dbl + 2);
  }
  // The audio letter: a capital "A" after "_", "-" or "." at the very end (every delivery so far). A topic that really ends
  // in "A" (Hepatite A) is still found: the name as written is also looked up.
  const bare = stem.replace(/[-_. ]A$/, "");
  const letter = /[-_. ]A$/.test(stem) ? "A" : /[-_]M$/.test(stem) ? "M" : null;
  const asWritten = slugOf(stem);
  const withoutLetter = slugOf(bare);
  // nothing left once the audio letter is taken off ("_A.mp3"): there is no topic to look up
  const slugs = withoutLetter ? [...new Set([withoutLetter, asWritten])] : [];
  return { base, folder, extension, prefix, letter, topic: bare.replace(/[-_]+/g, " ").trim(), slugs };
}

/** An MP3 starts with an ID3 tag or an MPEG audio frame (11 bits of sync). */
export function looksLikeMp3(bytes: Uint8Array): boolean {
  if (bytes.length < 3) return false;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true; // "ID3"
  // skip leading zero padding some encoders write
  let i = 0;
  while (i < bytes.length - 2 && bytes[i] === 0) i += 1;
  // 11 bits of sync, a real MPEG version (not the reserved "01") and a real layer (not "00", which is AAC/ADTS)
  return bytes[i] === 0xff && (bytes[i + 1] & 0xe0) === 0xe0 && ((bytes[i + 1] >> 3) & 0x03) !== 1 && ((bytes[i + 1] >> 1) & 0x03) !== 0;
}

/** The fingerprint of a zip's CONTENT for the import log: sha-256 of the sorted "name TAB size TAB crc32" lines. */
export function manifestText(entries: { name: string; size: number; crc32: number }[]): string {
  return entries
    .map((e) => `${e.name}\t${e.size}\t${e.crc32.toString(16).padStart(8, "0")}`)
    .sort()
    .join("\n");
}

export function isAudioInput(f: unknown): f is AudioFileInput {
  const x = f as AudioFileInput;
  return (
    !!x &&
    Number.isInteger(x.seq) &&
    x.seq >= 0 &&
    typeof x.path === "string" &&
    x.path.length > 0 &&
    x.path.length <= 400 &&
    Number.isInteger(x.size) &&
    x.size >= 0 &&
    (x.sha256 === null || (typeof x.sha256 === "string" && /^[0-9a-f]{64}$/.test(x.sha256))) &&
    typeof x.mp3 === "boolean" &&
    typeof x.readable === "boolean"
  );
}
