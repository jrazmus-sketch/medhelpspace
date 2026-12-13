import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { bunnyConfig, deleteCdnCopy } from "@/lib/content-drafts/draft-audio-server";
import { sortThemes, themeTitle } from "@/lib/memorecards-shared";
import {
  CDN_DRAFT_FOLDER,
  CONTENT_TYPE_BY_EXT,
  MAX_IMAGE_BYTES,
  MEMORECARD_DRAFT_BUCKET,
  cdnTargetAllowed,
  draftImagePath,
  isAllowedImageMime,
  isNewDraftCard,
  sniffImageMime,
  toPublishedCards,
  type ImageMime,
  type AdminSpecialty,
  type AdminTheme,
  type MemorecardDraftCard,
  type PublishedCard,
  type UploadImageError,
  type VersionRow,
} from "@/lib/memorecards-drafts-shared";

// Protected storage and data for MemoreCards drafts (Karina 2026-12-12, preview Etapa 7).
//  - A new image is uploaded to the PRIVATE Supabase Storage bucket `memorecards-rascunho`: nobody can open it
//    without a signed address, which only content administrators get (the editor and the preview, for one hour).
//  - Only at publication is it copied to the CDN under a NEW unguessable name; a published file is never overwritten,
//    so the original (and every earlier set) stays live and recoverable from the version history.
// The storage zone is read from BUNNY_STORAGE_ENDPOINT / BUNNY_STORAGE_PASSWORD / BUNNY_CDN_BASE: the test
// environment points them at scripts/armazenamento-teste-audio.js, and a local database refuses a remote zone
// (cdnTargetAllowed), so a test never writes to the production zone.

const SIGNED_URL_SECONDS = 60 * 60;
type Admin = ReturnType<typeof createAdminClient>;

const uuid32 = () => globalThis.crypto.randomUUID().replace(/-/g, "");

// ── files ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type ImageUpload = { bytes: Buffer; mime: ImageMime; filename: string };

/** The uploaded file, checked: present, not empty, ≤ 10 MB and really a WebP / PNG / JPEG (by its first bytes). */
export async function readImageUpload(file: unknown): Promise<{ ok: true; upload: ImageUpload } | { ok: false; error: UploadImageError }> {
  if (!(file instanceof File)) return { ok: false, error: "no_file" };
  if (file.size === 0) return { ok: false, error: "empty_file" };
  if (file.size > MAX_IMAGE_BYTES) return { ok: false, error: "too_large" };
  const declared = (file.type || "").toLowerCase();
  if (declared && !isAllowedImageMime(declared)) return { ok: false, error: "bad_mime" };
  const bytes = Buffer.from(await file.arrayBuffer());
  const real = sniffImageMime(bytes);
  if (!real || (declared && declared !== real)) return { ok: false, error: "bad_mime" };
  return { ok: true, upload: { bytes, mime: real, filename: file.name || "card" } };
}

/** Stores a new image in the private bucket. Returns its path, never a public address. */
export async function storeDraftImage(topicId: number, upload: ImageUpload): Promise<{ path: string } | { error: "upload_failed" }> {
  const path = draftImagePath(topicId, upload.filename, upload.mime, Date.now(), globalThis.crypto.randomUUID());
  const { error } = await createAdminClient()
    .storage.from(MEMORECARD_DRAFT_BUCKET)
    .upload(path, upload.bytes, { contentType: upload.mime, upsert: false });
  if (error) {
    console.error("[storeDraftImage]", error.message);
    return { error: "upload_failed" };
  }
  return { path };
}

/** Signed addresses (one hour) for protected images — for content administrators only (checked by the caller). */
export async function signedDraftImageUrls(paths: string[]): Promise<Record<string, string>> {
  if (paths.length === 0) return {};
  const { data, error } = await createAdminClient().storage.from(MEMORECARD_DRAFT_BUCKET).createSignedUrls(paths, SIGNED_URL_SECONDS);
  if (error || !data) return {};
  const out: Record<string, string> = {};
  for (const r of data) if (r.path && r.signedUrl) out[r.path] = r.signedUrl;
  return out;
}

export async function removeDraftImages(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const { error } = await createAdminClient().storage.from(MEMORECARD_DRAFT_BUCKET).remove(paths);
  if (error) console.error("[removeDraftImages]", error.message);
}

// ── promotion to the CDN ────────────────────────────────────────────────────────────────────────────────────────

export type PromotedCards =
  | { ok: true; cards: PublishedCard[]; copies: string[] }
  | { ok: false; error: "STORAGE_NOT_CONFIGURED" | "UPLOAD_FAILED" };

/**
 * Before a draft is published: every new image is copied from the private bucket to the CDN under a NEW name
 * (images/memorecards/rascunho/<theme>/<time>-<uuid>-<n>.<ext>) and the list the database must write is returned
 * (kept images keep their address). `copies` are the CDN paths made here: the caller deletes them if the publication
 * then fails (they were never linked from a published card). The private files are left in place until it succeeds.
 */
export async function promoteDraftImages(topicId: number, draft: MemorecardDraftCard[]): Promise<PromotedCards> {
  const copies: { remotePath: string }[] = [];
  const dropCopies = async () => {
    for (const c of copies) await deleteCdnCopy(c.remotePath);
  };
  // Only a NEW image needs the storage zone: a publication that just reorders or removes kept images needs none.
  const cfg = draft.some(isNewDraftCard) ? bunnyConfig() : null;
  if (draft.some(isNewDraftCard) && (!cfg || !cdnTargetAllowed(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.BUNNY_STORAGE_ENDPOINT))) {
    return { ok: false, error: "STORAGE_NOT_CONFIGURED" };
  }
  const admin = createAdminClient();
  const cards: PublishedCard[] = [];
  for (const [i, c] of draft.entries()) {
    if (!isNewDraftCard(c)) {
      cards.push({ image_url: c.image_url, width: c.width, height: c.height });
      continue;
    }
    const { data, error } = await admin.storage.from(MEMORECARD_DRAFT_BUCKET).download(c.path);
    if (error || !data) {
      console.error("[promoteDraftImages] download", c.path, error?.message);
      await dropCopies();
      return { ok: false, error: "UPLOAD_FAILED" };
    }
    const ext = c.path.slice(c.path.lastIndexOf(".") + 1);
    const remotePath = `${CDN_DRAFT_FOLDER}/${topicId}/${Date.now()}-${uuid32()}-${i + 1}.${ext}`;
    const res = await fetch(`${cfg!.endpoint}/${remotePath}`, {
      method: "PUT",
      headers: { AccessKey: cfg!.accessKey, "Content-Type": CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream" },
      body: Buffer.from(await data.arrayBuffer()),
    }).catch(() => null);
    if (!res || !res.ok) {
      console.error(`[promoteDraftImages] CDN PUT ${res?.status ?? "network error"}`);
      await dropCopies();
      return { ok: false, error: "UPLOAD_FAILED" };
    }
    copies.push({ remotePath });
    cards.push({ image_url: `${cfg!.cdn}/${remotePath}`, width: c.width, height: c.height });
  }
  return { ok: true, cards, copies: copies.map((c) => c.remotePath) };
}

// ── reading ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type ThemePage = { id: number; title: string; slug: string; status: string; specialty_id: number | null };

/** The Revalida Up page of a theme, or null when the id is not one. */
export async function loadThemePage(admin: Admin, topicId: number): Promise<ThemePage | null> {
  if (!Number.isInteger(topicId) || topicId <= 0) return null;
  const { data } = await admin
    .from("pages")
    .select("id, title, slug, status, specialty_id, view")
    .eq("id", topicId)
    .maybeSingle();
  if (!data || data.view !== "revalida-up") return null;
  return { id: data.id as number, title: data.title as string, slug: data.slug as string, status: data.status as string, specialty_id: (data.specialty_id as number | null) ?? null };
}

export async function loadPublishedCards(admin: Admin, topicId: number): Promise<PublishedCard[]> {
  const { data } = await admin
    .from("memorecard_items")
    .select("image_url, width, height")
    .eq("topic_page_id", topicId)
    .order("position");
  return toPublishedCards(data ?? []);
}

/** `restoredFrom` = the version a restoration started this draft from (null: an ordinary draft). */
export type StoredDraft = { cards: MemorecardDraftCard[]; revision: number; updatedAt: string; restoredFrom: number | null };

export async function loadDraft(admin: Admin, topicId: number): Promise<StoredDraft | null> {
  const { data } = await admin
    .from("memorecard_drafts")
    .select("cards, revision, updated_at, restored_from")
    .eq("topic_page_id", topicId)
    .maybeSingle();
  if (!data) return null;
  return {
    cards: (data.cards ?? []) as MemorecardDraftCard[],
    revision: data.revision as number,
    updatedAt: data.updated_at as string,
    restoredFrom: (data.restored_from as number | null) ?? null,
  };
}

/** The version rows of a theme (a snapshot of every publication and restoration), with the author's name. */
export async function loadVersionRows(admin: Admin, topicId: number): Promise<{ rows: VersionRow[]; authors: Record<string, string> }> {
  const { data } = await admin
    .from("memorecard_versions")
    .select("version, before_cards, after_cards, source, restored_from, published_by, published_at")
    .eq("topic_page_id", topicId)
    .order("version", { ascending: false });
  const rows: VersionRow[] = (data ?? []).map((r) => ({
    version: r.version as number,
    before_cards: toPublishedCards(r.before_cards),
    after_cards: toPublishedCards(r.after_cards),
    source: r.source as VersionRow["source"],
    restored_from: (r.restored_from as number | null) ?? null,
    published_by: (r.published_by as string | null) ?? null,
    published_at: r.published_at as string,
  }));
  const ids = [...new Set(rows.map((r) => r.published_by).filter((x): x is string => !!x))];
  const authors: Record<string, string> = {};
  if (ids.length) {
    const { data: profiles } = await admin.from("profiles").select("id, display_name, email").in("id", ids);
    for (const p of profiles ?? []) authors[p.id as string] = ((p.display_name as string) || (p.email as string) || "").trim();
  }
  return { rows, authors };
}

// ── the admin list ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Every Revalida Up theme by specialty (the structure MemoreCards follow), with how many cards it has and whether a
 * draft is open. One row per CARD is paged: the full set passes PostgREST's silent 1,000-row cap.
 */
export async function listMemorecardThemes(): Promise<AdminSpecialty[]> {
  const admin = createAdminClient();
  const counts = new Map<number, number>();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin.from("memorecard_items").select("topic_page_id").order("id").range(from, from + PAGE - 1);
    if (error) throw error;
    for (const r of data ?? []) counts.set(Number(r.topic_page_id), (counts.get(Number(r.topic_page_id)) ?? 0) + 1);
    if (!data || data.length < PAGE) break;
  }
  const [{ data: specialties }, { data: topics }, { data: drafts }] = await Promise.all([
    admin.from("specialties").select("id, name, display_order").order("display_order"),
    admin.from("pages").select("id, title, status, specialty_id").eq("view", "revalida-up"),
    admin.from("memorecard_drafts").select("topic_page_id"),
  ]);
  const draftIds = new Set((drafts ?? []).map((d) => Number(d.topic_page_id)));
  const bySpec = new Map<number | null, AdminTheme[]>();
  for (const t of topics ?? []) {
    const key = (t.specialty_id as number | null) ?? null;
    if (!bySpec.has(key)) bySpec.set(key, []);
    bySpec.get(key)!.push({
      id: t.id as number,
      title: themeTitle(t.title as string),
      status: t.status as string,
      cardCount: counts.get(Number(t.id)) ?? 0,
      hasDraft: draftIds.has(Number(t.id)),
    });
  }
  const out: AdminSpecialty[] = [];
  for (const s of specialties ?? []) {
    const themes = bySpec.get(s.id as number);
    if (themes) out.push({ id: s.id as number, name: s.name as string, themes: sortThemes(themes) });
  }
  const orphans = bySpec.get(null);
  if (orphans) out.push({ id: null, name: null, themes: sortThemes(orphans) });
  return out;
}
