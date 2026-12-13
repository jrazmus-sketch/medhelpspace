// MemoreCards drafts (Karina 2026-12-12, preview Etapa 7). Pure types and helpers shared by the editor (client), the
// Server Actions and the preview route. No server imports here, so the node test runner can load it.
//
// A theme's draft is its WHOLE new list of images, in display order. An entry is either
//   · a NEW image  {path, width, height, filename} — a file in the private bucket `memorecards-rascunho`, or
//   · a KEPT image {image_url, width, height}      — a published image that stays as it is.
// The published rows (memorecard_items) are never written until "Publicar e substituir" (memorecard_draft_publish).

export const MEMORECARD_DRAFT_BUCKET = "memorecards-rascunho";
/** Public address prefix of an image copied to the CDN at publication (always a NEW unguessable file name). */
export const CDN_DRAFT_FOLDER = "images/memorecards/rascunho";
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_IMAGE_MIME = ["image/webp", "image/png", "image/jpeg"] as const;
export type ImageMime = (typeof ALLOWED_IMAGE_MIME)[number];
/** smallint columns: the intrinsic size of a card is 1..32767 pixels on each side. */
export const MAX_DIMENSION = 32767;
/** A theme has about a dozen cards; this only stops a runaway list (the database allows 500). */
export const MAX_DRAFT_CARDS = 100;
/** The student-side preview route of a theme: under /app/previa-conteudo, so the proxy marks every request on it. */
export function memorecardsPreviewRoute(topicId: number): string {
  return `/app/previa-conteudo/memorecards/${topicId}`;
}
/** Version number of the ORIGINAL set (before the first recorded publication). */
export const ORIGINAL_VERSION = 0;

export type DraftImageNew = { path: string; width: number; height: number; filename: string };
export type DraftImageKept = { image_url: string; width: number; height: number };
export type MemorecardDraftCard = DraftImageNew | DraftImageKept;
/** One published card, as memorecard_items stores it (and as a version snapshot keeps it). */
export type PublishedCard = { image_url: string; width: number; height: number };

export function isNewDraftCard(c: MemorecardDraftCard): c is DraftImageNew {
  return "path" in c;
}

/** A whole number of pixels, 1..32767. */
export function isValidDimension(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAX_DIMENSION;
}

// ── files ───────────────────────────────────────────────────────────────────────────────────────────────────────

const EXT_BY_MIME: Record<ImageMime, "webp" | "png" | "jpg"> = { "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg" };
export const CONTENT_TYPE_BY_EXT: Record<string, ImageMime> = { webp: "image/webp", png: "image/png", jpg: "image/jpeg" };

export function isAllowedImageMime(mime: string): mime is ImageMime {
  return (ALLOWED_IMAGE_MIME as readonly string[]).includes(mime);
}

export function imageExtensionFor(mime: ImageMime): "webp" | "png" | "jpg" {
  return EXT_BY_MIME[mime];
}

/** What the file really is, from its first bytes (the declared type is not trusted). */
export function sniffImageMime(bytes: Uint8Array): ImageMime | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const tag = (from: number) => String.fromCharCode(...Array.from(bytes.slice(from, from + 4)));
  if (bytes.length >= 12 && tag(0) === "RIFF" && tag(8) === "WEBP") return "image/webp";
  return null;
}

/** "Cartão 1 (Final).PNG" → "cartao-1-final" — the readable part of a stored file name (extension added by the caller). */
export function sanitizeImageStem(name: string): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return (
    stem
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "card"
  );
}

/** The private bucket path of a new image: theme-<topic>/<time>-<uuid32hex>-<name>.<ext>. */
export function draftImagePath(topicId: number, filename: string, mime: ImageMime, now: number, uuid: string): string {
  return `theme-${topicId}/${now}-${uuid.replace(/-/g, "")}-${sanitizeImageStem(filename)}.${imageExtensionFor(mime)}`;
}

/** Does this path belong to THIS theme and have the shape the upload creates? (No `..`, no other theme's file.) */
export function isValidDraftPath(topicId: number, path: unknown): path is string {
  if (typeof path !== "string") return false;
  const m = /^theme-(\d+)\/\d{10,16}-[0-9a-f]{32}-[a-z0-9-]{1,60}\.(webp|png|jpg)$/.exec(path);
  return !!m && Number(m[1]) === topicId;
}

/** A published image address: plain http(s), no spaces, never a protected reference. */
export function isPublicImageUrl(u: unknown): u is string {
  return typeof u === "string" && u.length <= 2000 && /^https?:\/\/[^\s]+$/i.test(u) && !/^rascunho/i.test(u);
}

/**
 * The cards of a save request, checked: every entry a new image of THIS theme or a kept public address, sizes in
 * 1..32767, a sensible count. Returns the clean list (only the known keys) or null when something is not acceptable.
 */
export function normalizeDraftCards(topicId: number, raw: unknown): MemorecardDraftCard[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_DRAFT_CARDS) return null;
  const out: MemorecardDraftCard[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return null;
    const e = entry as Record<string, unknown>;
    if (!isValidDimension(e.width) || !isValidDimension(e.height)) return null;
    if ("path" in e) {
      if (!isValidDraftPath(topicId, e.path)) return null;
      const filename = typeof e.filename === "string" ? e.filename.slice(0, 200) : "";
      out.push({ path: e.path, width: e.width, height: e.height, filename });
    } else {
      if (!isPublicImageUrl(e.image_url)) return null;
      out.push({ image_url: e.image_url, width: e.width, height: e.height });
    }
  }
  return out;
}

export function sameDraftCards(a: MemorecardDraftCard[], b: MemorecardDraftCard[]): boolean {
  return a.length === b.length && a.every((c, i) => {
    const d = b[i];
    if (isNewDraftCard(c)) return isNewDraftCard(d) && c.path === d.path && c.width === d.width && c.height === d.height;
    return !isNewDraftCard(d) && c.image_url === d.image_url && c.width === d.width && c.height === d.height;
  });
}

/** The private files a list of draft cards points to. */
export function draftPathsOf(cards: MemorecardDraftCard[]): string[] {
  return cards.filter(isNewDraftCard).map((c) => c.path);
}

/** A theme with no draft opens in the editor as its published cards, every one kept. */
export function publishedAsDraft(published: PublishedCard[]): DraftImageKept[] {
  return published.map((c) => ({ image_url: c.image_url, width: c.width, height: c.height }));
}

export function sameAsPublished(draft: MemorecardDraftCard[], published: PublishedCard[]): boolean {
  return sameDraftCards(draft, publishedAsDraft(published));
}

/** Rows as a version snapshot keeps them: [{image_url, width, height}], nothing else. */
export function toPublishedCards(raw: unknown): PublishedCard[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
    .map((c) => ({ image_url: String(c.image_url ?? ""), width: Number(c.width), height: Number(c.height) }));
}

export function samePublished(a: PublishedCard[], b: PublishedCard[]): boolean {
  return a.length === b.length && a.every((c, i) => c.image_url === b[i].image_url && c.width === b[i].width && c.height === b[i].height);
}

// ── test environment safety ─────────────────────────────────────────────────────────────────────────────────────

function isLocalUrl(u: string | undefined): boolean {
  if (!u) return false;
  try {
    const host = new URL(u).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  } catch {
    return false;
  }
}

/**
 * A publication copies new images to the CDN storage zone. A LOCAL test database must never write to a remote zone
 * (the .env files of a work copy still carry the production zone): the copy is refused unless the zone is local too
 * (scripts/armazenamento-teste-audio.js). With a real (non-local) database nothing changes.
 */
export function cdnTargetAllowed(supabaseUrl: string | undefined, storageEndpoint: string | undefined): boolean {
  return !(isLocalUrl(supabaseUrl) && !isLocalUrl(storageEndpoint));
}

// ── results (returned, never thrown: thrown Server Action messages are redacted in production) ─────────────────────

export type UploadImageError =
  | "forbidden"
  | "not_found"
  | "no_file"
  | "empty_file"
  | "too_large"
  | "bad_mime"
  | "bad_size"
  | "upload_failed";
export type UploadMemorecardResult = { ok: true; card: DraftImageNew; url: string } | { ok: false; error: UploadImageError };

export type SaveMemorecardDraftResult =
  | { ok: true; revision: number; savedAt: string }
  | { ok: false; error: "FAILED" | "NOT_A_THEME" | "INVALID" | "NOT_FOUND" | "DRAFT_CHANGED"; revision?: number };

export type DiscardMemorecardDraftResult = { ok: true } | { ok: false; error: "FAILED" | "DRAFT_CHANGED"; revision?: number };

export type PublishMemorecardError =
  | "FAILED"
  | "NO_DRAFT"
  | "DRAFT_CHANGED"
  | "NOT_A_THEME"
  | "INVALID"
  | "NO_CHANGE"
  | "STORAGE_NOT_CONFIGURED"
  | "UPLOAD_FAILED";
export type PublishMemorecardResult =
  | { ok: true; version: number; count: number; replaced: number }
  | { ok: false; error: PublishMemorecardError; position?: number; revision?: number };

export type RestoreMemorecardError = "FAILED" | "DRAFT_EXISTS" | "NO_VERSION" | "SAME_AS_PUBLISHED" | "NOT_A_THEME" | "INVALID";
/** "Restaurar" only ever creates the theme's DRAFT (revision 1): nothing published changes and no version is recorded. */
export type RestoreMemorecardResult =
  | { ok: true; revision: number; count: number }
  | { ok: false; error: RestoreMemorecardError };

/** The admin string (memorecardsAdmin.*) that explains a refusal. */
export const PUBLISH_ERROR_KEY: Record<PublishMemorecardError, string> = {
  FAILED: "errorFailed",
  NO_DRAFT: "errorNoDraft",
  DRAFT_CHANGED: "errorDraftChanged",
  NOT_A_THEME: "errorNotATheme",
  INVALID: "errorInvalid",
  NO_CHANGE: "errorNoChange",
  STORAGE_NOT_CONFIGURED: "errorStorage",
  UPLOAD_FAILED: "errorUploadCdn",
};
export const RESTORE_ERROR_KEY: Record<RestoreMemorecardError, string> = {
  FAILED: "errorFailed",
  DRAFT_EXISTS: "restoreErrorDraftExists",
  NO_VERSION: "restoreErrorNoVersion",
  SAME_AS_PUBLISHED: "restoreErrorSame",
  NOT_A_THEME: "errorNotATheme",
  INVALID: "errorInvalid",
};
export const UPLOAD_ERROR_KEY: Record<UploadImageError, string> = {
  forbidden: "errorFailed",
  not_found: "errorNotATheme",
  no_file: "uploadErrorNoFile",
  empty_file: "uploadErrorEmpty",
  too_large: "uploadErrorTooLarge",
  bad_mime: "uploadErrorBadType",
  bad_size: "uploadErrorBadSize",
  upload_failed: "uploadErrorFailed",
};

// ── the admin list ──────────────────────────────────────────────────────────────────────────────────────────────

export type AdminTheme = { id: number; title: string; status: string; cardCount: number; hasDraft: boolean };
/** A specialty with its Revalida Up themes; `id` null = themes with no specialty. */
export type AdminSpecialty = { id: number | null; name: string | null; themes: AdminTheme[] };

// ── version history ─────────────────────────────────────────────────────────────────────────────────────────────

export type VersionRow = {
  version: number;
  before_cards: PublishedCard[];
  after_cards: PublishedCard[];
  source: "importacao" | "restauracao";
  restored_from: number | null;
  published_by: string | null;
  published_at: string;
};

export type HistoryEntry = {
  /** 0 = the ORIGINAL (the set before the first recorded publication); N = the set as published by publication N. */
  version: number;
  kind: "original" | "importacao" | "restauracao";
  cards: PublishedCard[];
  restoredFrom: number | null;
  publishedBy: string | null;
  publishedAt: string | null;
  /** The newest entry whose set is the one published now. */
  isCurrent: boolean;
  /** Its set equals the published one (so "Restaurar" would change nothing). */
  sameAsCurrent: boolean;
};

/** The set a version holds: N = the set publication N published, 0 = the ORIGINAL; null = there is no such version. */
export function restoredSetOf(rows: VersionRow[], version: number): PublishedCard[] | null {
  const sorted = [...rows].sort((a, b) => a.version - b.version);
  if (version === ORIGINAL_VERSION) return sorted[0]?.before_cards ?? null;
  return sorted.find((r) => r.version === version)?.after_cards ?? null;
}

/**
 * An empty list can be published only as the exact restoration of a version that was empty (the theme goes back to
 * "Em breve"); any other draft needs at least one card. Mirrors memorecard_draft_publish.
 */
export function emptyRestoreAllowed(restoredFrom: number | null, rows: VersionRow[]): boolean {
  return restoredFrom != null && restoredSetOf(rows, restoredFrom)?.length === 0;
}

/** Newest first, the original last. Version N is the after-set of publication N; the original is the first one's before-set. */
export function buildHistory(rows: VersionRow[], current: PublishedCard[]): HistoryEntry[] {
  const sorted = [...rows].sort((a, b) => b.version - a.version);
  const entries: HistoryEntry[] = sorted.map((r) => ({
    version: r.version,
    kind: r.source,
    cards: r.after_cards,
    restoredFrom: r.restored_from,
    publishedBy: r.published_by,
    publishedAt: r.published_at,
    isCurrent: false,
    sameAsCurrent: samePublished(r.after_cards, current),
  }));
  const first = sorted[sorted.length - 1];
  if (first) {
    entries.push({
      version: ORIGINAL_VERSION,
      kind: "original",
      cards: first.before_cards,
      restoredFrom: null,
      publishedBy: null,
      publishedAt: null,
      isCurrent: false,
      sameAsCurrent: samePublished(first.before_cards, current),
    });
  }
  const newest = entries.find((e) => e.sameAsCurrent);
  if (newest) newest.isCurrent = true;
  return entries;
}
