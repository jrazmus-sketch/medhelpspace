import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { buildCsv } from "./xlsx";

// Financeiro v3 — Etapa 4, plan v3 item 12.1 (pacotes grandes). Runs in the administrator's browser:
//   • the ZIP is written to the disk as it is assembled (File System Access API), never held whole in memory;
//   • each original file gets its own private link at the moment of its download, and an expired link is renewed;
//   • each file is retried; a file that still fails is listed in the checklist and the package is finished anyway;
//   • a very large package is split into numbered volumes.
// fflate writes no ZIP64, so a volume stays under 4 GiB and 65 535 entries: the limits below keep a margin.
// Originals are stored byte for byte (no recompression) and checked against their SHA-256 before they enter.

export const GIB = 1024 ** 3;
export const MAX_VOLUME_BYTES = Math.floor(3.5 * GIB);
export const MAX_VOLUME_ENTRIES = 60_000;
/** Without direct disk writing (Safari, Firefox) a volume is kept in memory until it is saved: smaller volumes. */
export const MEMORY_VOLUME_BYTES = 1 * GIB;
export const CHECKLIST_NAME = "Lista de conferência.csv";
/** Local header + central directory record + data descriptor, with room for a long UTF-8 path. */
const ENTRY_OVERHEAD = 512;

export interface PackItem {
  path: string;
  size: number;
}

/**
 * Splits the items into volumes (in order) so that no volume passes `limitBytes` or the entry limit. An item larger
 * than the limit gets a volume of its own. Returns the indexes of the items of each volume; never an empty volume.
 */
export function planVolumes(items: PackItem[], limitBytes: number, maxEntries = MAX_VOLUME_ENTRIES): number[][] {
  const limit = Math.max(1, Math.min(limitBytes, MAX_VOLUME_BYTES));
  const volumes: number[][] = [];
  let cur: number[] = [];
  let bytes = 0;
  items.forEach((it, i) => {
    const cost = Math.max(0, it.size) + ENTRY_OVERHEAD + it.path.length * 3;
    if (cur.length && (bytes + cost > limit || cur.length >= maxEntries)) {
      volumes.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(i);
    bytes += cost;
  });
  if (cur.length || !volumes.length) volumes.push(cur);
  return volumes;
}

/** "MedHelpSpace_Contabilidade_2027-01_v2.zip" → "…_v2_parte1-de-3.zip" when there is more than one volume. */
export function volumeFileName(fileName: string, index: number, total: number): string {
  if (total <= 1) return fileName;
  return fileName.replace(/\.zip$/i, "") + `_parte${index + 1}-de-${total}.zip`;
}

export interface Sink {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

/** One ZIP volume being written: entries go in one at a time and reach the sink before the next one starts. */
export class VolumeWriter {
  private zip: Zip;
  private chain: Promise<void> = Promise.resolve();
  private failure: unknown = null;
  private finished!: Promise<void>;
  private sink: Sink;
  bytes = 0;
  entries = 0;

  constructor(sink: Sink) {
    this.sink = sink;
    let resolve!: () => void;
    this.finished = new Promise<void>((r) => (resolve = r));
    this.zip = new Zip((err, chunk, final) => {
      if (err) {
        this.failure = err;
        resolve();
        return;
      }
      this.bytes += chunk.length;
      const copy = chunk.slice();
      this.chain = this.chain.then(() => this.sink.write(copy));
      if (final) resolve();
    });
  }

  /** Adds one file. CSV is compressed; everything else (PDF, XML, images, .xlsx) is stored exactly as it is. */
  async add(path: string, data: Uint8Array): Promise<void> {
    if (this.failure) throw this.failure;
    const entry = /\.(csv|txt)$/i.test(path) ? new ZipDeflate(path, { level: 6 }) : new ZipPassThrough(path);
    this.zip.add(entry);
    entry.push(data, true);
    this.entries++;
    await this.chain;
    if (this.failure) throw this.failure;
  }

  async finish(): Promise<void> {
    this.zip.end();
    await this.finished;
    await this.chain;
    if (this.failure) throw this.failure;
    await this.sink.close();
  }

  async abort(): Promise<void> {
    try {
      this.zip.terminate();
    } catch {
      /* already ended */
    }
    await this.chain.catch(() => undefined);
    await this.sink.abort().catch(() => undefined);
  }
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export type FetchFailure = "link" | "download" | "hash" | "cancelled";

export interface FetchVerifiedDeps {
  /** A fresh private link for the file, or null when the server refuses it. */
  getUrl: () => Promise<string | null>;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  attempts?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Downloads one original file and checks its SHA-256. A new link is asked for on every attempt (a 5-minute link may
 * have expired between attempts, and a 400/401/403 from the storage means exactly that); a network error waits
 * 1 s, 2 s, 4 s… before the next attempt. Returns the bytes, or the reason of the last failure.
 */
export async function fetchVerified(
  expectedSha256: string,
  deps: FetchVerifiedDeps,
): Promise<{ ok: true; data: Uint8Array } | { ok: false; reason: FetchFailure }> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const attempts = deps.attempts ?? 4;
  let reason: FetchFailure = "download";
  for (let a = 0; a < attempts; a++) {
    if (deps.signal?.aborted) return { ok: false, reason: "cancelled" };
    if (a > 0) await sleep(1000 * 2 ** (a - 1));
    let url: string | null;
    try {
      url = await deps.getUrl();
    } catch {
      url = null;
    }
    if (!url) {
      reason = "link";
      continue;
    }
    try {
      const res = await fetchFn(url, { signal: deps.signal, cache: "no-store" });
      if (!res.ok) {
        reason = res.status === 400 || res.status === 401 || res.status === 403 ? "link" : "download";
        continue;
      }
      const data = new Uint8Array(await res.arrayBuffer());
      if ((await sha256Hex(data)) !== expectedSha256) {
        reason = "hash";
        continue;
      }
      return { ok: true, data };
    } catch {
      if (deps.signal?.aborted) return { ok: false, reason: "cancelled" };
      reason = "download";
    }
  }
  return { ok: false, reason };
}

export interface ChecklistRow {
  path: string;
  volume: string;
  record: string;
  sha256: string;
  size: number | null;
  status: string;
}

/** The checklist that goes inside the package (plan v3 item 12: identification and fingerprint of each file). */
export function buildChecklist(rows: ChecklistRow[]): Uint8Array {
  const csv = buildCsv({
    name: "Lista de conferência",
    header: ["Arquivo", "Volume", "Identificação", "Impressão digital (SHA-256)", "Tamanho (bytes)", "Situação"],
    rows: rows.map((r) => [r.path, r.volume, r.record, r.sha256, r.size, r.status]),
  });
  return new TextEncoder().encode(csv);
}

export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ── Where the volumes are written ──────────────────────────────────────────────────────────────────────────

interface DirHandle {
  getFileHandle(name: string, opts: { create: boolean }): Promise<{ createWritable(): Promise<WritableLike> }>;
}
interface WritableLike {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export function canWriteToDisk(): boolean {
  return typeof window !== "undefined" && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";
}

/** Asks for the folder once (must run inside the click); every volume is then created in it. */
export async function pickFolder(): Promise<DirHandle> {
  const w = window as unknown as { showDirectoryPicker: (o: { mode: "readwrite"; id?: string }) => Promise<DirHandle> };
  return w.showDirectoryPicker({ mode: "readwrite", id: "mhs-contabilidade" });
}

export async function diskSink(dir: DirHandle, name: string): Promise<Sink> {
  const handle = await dir.getFileHandle(name, { create: true });
  const w = await handle.createWritable();
  return { write: (c) => w.write(c), close: () => w.close(), abort: () => w.abort() };
}

/** Fallback without disk access: the volume is kept as a Blob and saved through the browser's download. */
export function memorySink(name: string): Sink {
  let parts: BlobPart[] = [];
  return {
    write: async (c) => {
      parts.push(c as unknown as BlobPart);
    },
    close: async () => {
      const url = URL.createObjectURL(new Blob(parts, { type: "application/zip" }));
      parts = [];
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    abort: async () => {
      parts = [];
    },
  };
}
