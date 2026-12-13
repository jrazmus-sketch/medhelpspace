// Importação I5 — a small, memory-friendly reader for a `.zip` (AudioCards audio, Karina 2026-12-13). A delivery can be
// hundreds of megabytes, so the archive is NOT loaded whole: only its central directory is read (the list of entries),
// and one entry at a time is sliced out of the file and inflated when it is needed. Works on any `Blob`/`File`
// (the browser and Node), has no server imports. Nothing in the archive is ever executed: the bytes of an entry are
// only returned.
//
// Supported: stored and deflated entries, zip64 sizes and offsets. Refused (reported, never guessed): encrypted entries,
// other compression methods, a file that is not a zip.

import { inflateSync } from "fflate";

export type ZipEntry = {
  /** The path as stored in the archive ("cardiologia/bradiarritmias_A.mp3"). */
  name: string;
  isDirectory: boolean;
  /** Uncompressed size. */
  size: number;
  compressedSize: number;
  method: number;
  crc32: number;
  /** Offset of the entry's local header in the archive. */
  offset: number;
  encrypted: boolean;
};

export type ZipReadErrorCode = "NOT_A_ZIP" | "ZIP_TRUNCATED" | "ENTRY_ENCRYPTED" | "ENTRY_METHOD" | "ENTRY_CORRUPT" | "ENTRY_TOO_LARGE";

export class ZipReadError extends Error {
  code: ZipReadErrorCode;
  constructor(code: ZipReadErrorCode, message?: string) {
    super(message ?? code);
    this.code = code;
  }
}

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64_LOCATOR = 0x07064b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
/** An entry larger than this is refused before it is read (memory): audio is limited to 100 MB anyway. */
export const MAX_ZIP_ENTRY_BYTES = 200 * 1024 * 1024;

async function bytesOf(blob: Blob, from: number, to: number): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(from, to).arrayBuffer());
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
/** A 64-bit value as a number (zip sizes beyond 2^53 are not realistic here). */
const u64 = (v: DataView, at: number) => Number(v.getBigUint64(at, true));

let crcTable: Uint32Array | null = null;
export function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function decodeName(raw: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag || raw.every((b) => b < 0x80)) return new TextDecoder("utf-8").decode(raw);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    return new TextDecoder("windows-1252").decode(raw);
  }
}

/** The entries of the archive, from its central directory (the end of the file). */
export async function listZip(file: Blob): Promise<ZipEntry[]> {
  const size = file.size;
  if (size < 22) throw new ZipReadError("NOT_A_ZIP");
  // The end-of-central-directory record is within the last 22 + 65535 bytes (its comment is at most 64 KB).
  const tailStart = Math.max(0, size - (22 + 65535));
  const tail = await bytesOf(file, tailStart, size);
  const tv = view(tail);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipReadError("NOT_A_ZIP");
  let entries = tv.getUint16(eocd + 10, true);
  let cdSize = tv.getUint32(eocd + 12, true);
  let cdOffset = tv.getUint32(eocd + 16, true);

  // zip64: the real numbers are in the zip64 end record, which the locator (just before the EOCD) points to.
  if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || tv.getUint32(loc, true) !== SIG_EOCD64_LOCATOR) throw new ZipReadError("ZIP_TRUNCATED");
    const rec = u64(tv, loc + 8);
    const head = await bytesOf(file, rec, rec + 56);
    const hv = view(head);
    if (head.length < 56 || hv.getUint32(0, true) !== SIG_EOCD64) throw new ZipReadError("ZIP_TRUNCATED");
    entries = u64(hv, 32);
    cdSize = u64(hv, 40);
    cdOffset = u64(hv, 48);
  }
  if (cdOffset + cdSize > size) throw new ZipReadError("ZIP_TRUNCATED");

  const cd = await bytesOf(file, cdOffset, cdOffset + cdSize);
  const cv = view(cd);
  const out: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < entries; n++) {
    if (p + 46 > cd.length || cv.getUint32(p, true) !== SIG_CENTRAL) throw new ZipReadError("ZIP_TRUNCATED");
    const flags = cv.getUint16(p + 8, true);
    const method = cv.getUint16(p + 10, true);
    const crc = cv.getUint32(p + 16, true);
    let compressed = cv.getUint32(p + 20, true);
    let uncompressed = cv.getUint32(p + 24, true);
    const nameLen = cv.getUint16(p + 28, true);
    const extraLen = cv.getUint16(p + 30, true);
    const commentLen = cv.getUint16(p + 32, true);
    let offset = cv.getUint32(p + 42, true);
    const rawName = cd.subarray(p + 46, p + 46 + nameLen);
    // the zip64 extra field carries, in this order, the fields that were 0xFFFFFFFF
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = cv.getUint16(e, true);
      const len = cv.getUint16(e + 2, true);
      if (id === 0x0001) {
        let q = e + 4;
        if (uncompressed === 0xffffffff && q + 8 <= e + 4 + len) { uncompressed = u64(cv, q); q += 8; }
        if (compressed === 0xffffffff && q + 8 <= e + 4 + len) { compressed = u64(cv, q); q += 8; }
        if (offset === 0xffffffff && q + 8 <= e + 4 + len) { offset = u64(cv, q); q += 8; }
      }
      e += 4 + len;
    }
    const name = decodeName(rawName, (flags & 0x800) !== 0);
    out.push({ name, isDirectory: name.endsWith("/"), size: uncompressed, compressedSize: compressed, method, crc32: crc, offset, encrypted: (flags & 1) !== 0 });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** The bytes of one entry (inflated), checked against the size and the CRC-32 the archive declares. */
export async function readZipEntry(file: Blob, entry: ZipEntry): Promise<Uint8Array> {
  if (entry.encrypted) throw new ZipReadError("ENTRY_ENCRYPTED");
  if (entry.method !== 0 && entry.method !== 8) throw new ZipReadError("ENTRY_METHOD");
  if (entry.size > MAX_ZIP_ENTRY_BYTES || entry.compressedSize > MAX_ZIP_ENTRY_BYTES) throw new ZipReadError("ENTRY_TOO_LARGE");
  const head = await bytesOf(file, entry.offset, entry.offset + 30);
  const hv = view(head);
  if (head.length < 30 || hv.getUint32(0, true) !== SIG_LOCAL) throw new ZipReadError("ENTRY_CORRUPT");
  const start = entry.offset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
  const raw = await bytesOf(file, start, start + entry.compressedSize);
  if (raw.length !== entry.compressedSize) throw new ZipReadError("ZIP_TRUNCATED");
  let data: Uint8Array;
  if (entry.method === 0) data = raw;
  else {
    try {
      data = inflateSync(raw, { out: new Uint8Array(entry.size) });
    } catch {
      throw new ZipReadError("ENTRY_CORRUPT");
    }
  }
  if (data.length !== entry.size || crc32(data) !== entry.crc32) throw new ZipReadError("ENTRY_CORRUPT");
  return data;
}
