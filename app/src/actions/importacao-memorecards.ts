"use server";

// Importação I6 — MemoreCards (Karina 2026-12-13, test environment). The .zip is read in the browser; here the folders
// are matched to EXISTING Revalida Up themes (never created) and compared with the published cards. Writing reuses the
// MemoreCards draft flow of preview Etapa 7: each new image goes through uploadMemorecardDraftImage (protected bucket),
// the theme's list through saveMemorecardDraft (revision 0: refused when a draft already exists), and publication,
// preview and restoration stay in /admin/memorecards/[topicId]. Nothing published changes here.
// Every result is RETURNED, never thrown (thrown Server Action messages are redacted in production).

import { createHash } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { themeTitle } from "@/lib/memorecards-shared";
import { MAX_DRAFT_CARDS } from "@/lib/memorecards-drafts-shared";
import { matchTheme, planTheme, type PlannedCard, type ThemeOption, type ThemePlanStatus } from "@/lib/import/memorecards-zip";

const CONTENT_ROLES = ["super_admin", "content_admin"];
const MAX_FOLDERS = 300;

async function requireContentEditor(): Promise<{ userId: string } | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !CONTENT_ROLES.includes(profile.role as string)) return null;
  return { userId: user.id };
}

// The published cards are on the site's own public CDN; the configured zone (BUNNY_CDN_BASE) is the same in
// production and the fake zone in the test environment. Only these origins are fetched to compare bytes.
const PUBLIC_CDN_ORIGIN = "https://medhelpspace.b-cdn.net";
function isOwnCdn(url: string): boolean {
  try {
    const cdn = new URL((process.env.BUNNY_CDN_BASE || PUBLIC_CDN_ORIGIN).replace(/\/$/, ""));
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && (u.origin === cdn.origin || u.origin === PUBLIC_CDN_ORIGIN);
  } catch {
    return false;
  }
}

async function sha256Of(url: string): Promise<string | null> {
  if (!isOwnCdn(url)) return null;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    return createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex");
  } catch {
    return null;
  }
}

export type MemorecardsZipImage = { order: number; filename: string; sha256: string; width: number; height: number };
export type MemorecardsZipFolder = { name: string; images: MemorecardsZipImage[] };

export type MemorecardsFolderAnalysis =
  | { folder: string; state: "sem_tema" }
  | { folder: string; state: "ambiguo"; themes: ThemeOption[] }
  | { folder: string; state: "rascunho_em_andamento"; theme: ThemeOption; publishedCount: number }
  | {
      folder: string;
      state: ThemePlanStatus;
      theme: ThemeOption;
      themeStatus: string;
      publishedCount: number;
      cards: PlannedCard[];
      kept: number;
      added: number;
      removed: number;
    };

export type AnalyzeMemorecardsResult =
  | { ok: true; folders: MemorecardsFolderAnalysis[]; previousImports: { id: number; createdAt: string }[] }
  | { ok: false; error: "FORBIDDEN" | "INVALID_INPUT" | "FAILED" };

const isHex64 = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const isDim = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 32767;

function cleanFolders(raw: unknown): MemorecardsZipFolder[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_FOLDERS) return null;
  const out: MemorecardsZipFolder[] = [];
  for (const f of raw) {
    if (!f || typeof f.name !== "string" || !f.name.trim() || f.name.length > 200) return null;
    if (!Array.isArray(f.images) || f.images.length === 0 || f.images.length > MAX_DRAFT_CARDS) return null;
    const images: MemorecardsZipImage[] = [];
    for (const im of f.images) {
      if (!im || !Number.isInteger(im.order) || im.order < 0 || typeof im.filename !== "string" || im.filename.length > 200) return null;
      if (!isHex64(im.sha256) || !isDim(im.width) || !isDim(im.height)) return null;
      images.push({ order: im.order, filename: im.filename, sha256: im.sha256, width: im.width, height: im.height });
    }
    out.push({ name: f.name.trim(), images });
  }
  return out;
}

/** Análise prévia: nothing is written. */
export async function analyzeMemorecardsZip(input: { fileSha256: string; folders: MemorecardsZipFolder[] }): Promise<AnalyzeMemorecardsResult> {
  try {
    if (!(await requireContentEditor())) return { ok: false, error: "FORBIDDEN" };
    const folders = cleanFolders(input?.folders);
    if (!folders || !isHex64(input?.fileSha256)) return { ok: false, error: "INVALID_INPUT" };
    const admin = createAdminClient();
    const [{ data: pages, error: pErr }, { data: drafts }] = await Promise.all([
      admin.from("pages").select("id, title, status").eq("view", "revalida-up"),
      admin.from("memorecard_drafts").select("topic_page_id"),
    ]);
    if (pErr) return { ok: false, error: "FAILED" };
    const themes: ThemeOption[] = (pages ?? []).map((p) => ({ id: p.id as number, title: themeTitle(p.title as string) }));
    const statusOf = new Map((pages ?? []).map((p) => [p.id as number, p.status as string]));
    const withDraft = new Set((drafts ?? []).map((d) => Number(d.topic_page_id)));

    const result: MemorecardsFolderAnalysis[] = [];
    for (const f of folders) {
      const m = matchTheme(f.name, themes);
      if (m.kind === "none") {
        result.push({ folder: f.name, state: "sem_tema" });
        continue;
      }
      if (m.kind === "ambiguous") {
        result.push({ folder: f.name, state: "ambiguo", themes: m.themes });
        continue;
      }
      const { data: items } = await admin
        .from("memorecard_items")
        .select("image_url, width, height")
        .eq("topic_page_id", m.theme.id)
        .order("position");
      const publishedRows = (items ?? []) as { image_url: string; width: number; height: number }[];
      if (withDraft.has(m.theme.id)) {
        result.push({ folder: f.name, state: "rascunho_em_andamento", theme: m.theme, publishedCount: publishedRows.length });
        continue;
      }
      const published = [];
      for (const p of publishedRows) published.push({ ...p, sha256: await sha256Of(p.image_url) });
      const plan = planTheme(f.images, published);
      result.push({
        folder: f.name,
        state: plan.status,
        theme: m.theme,
        themeStatus: statusOf.get(m.theme.id) ?? "",
        publishedCount: publishedRows.length,
        cards: plan.cards,
        kept: plan.kept,
        added: plan.added,
        removed: plan.removed,
      });
    }

    const { data: prev } = await admin
      .from("content_imports")
      .select("id, created_at")
      .eq("file_sha256", input.fileSha256)
      .eq("resource", "memorecards")
      .order("created_at", { ascending: false })
      .limit(10);
    return { ok: true, folders: result, previousImports: (prev ?? []).map((p) => ({ id: Number(p.id), createdAt: p.created_at as string })) };
  } catch (e) {
    console.error("[analyzeMemorecardsZip]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}

export type RecordMemorecardsImportResult = { ok: true; importId: number } | { ok: false; error: "FORBIDDEN" | "INVALID_INPUT" | "FAILED" };

/**
 * The import history entry (I7's log, resource 'memorecards'), written after the browser created the theme drafts:
 * which themes got a draft, from which folder, with how many kept / new / removed cards.
 */
export async function recordMemorecardsImport(input: {
  fileName: string;
  fileSha256: string;
  fileSize: number;
  themes: { topicId: number; folder: string; kept: number; added: number; removed: number }[];
  skipped: number;
}): Promise<RecordMemorecardsImportResult> {
  try {
    const editor = await requireContentEditor();
    if (!editor) return { ok: false, error: "FORBIDDEN" };
    const name = typeof input?.fileName === "string" ? input.fileName.slice(0, 255) : "";
    if (!name || !isHex64(input?.fileSha256) || !Number.isInteger(input?.fileSize) || input.fileSize <= 0) return { ok: false, error: "INVALID_INPUT" };
    if (!Array.isArray(input.themes) || input.themes.length === 0 || input.themes.length > MAX_FOLDERS) return { ok: false, error: "INVALID_INPUT" };
    const themes = input.themes.map((t) => ({
      topic_id: Number(t.topicId),
      folder: String(t.folder).slice(0, 200),
      kept: Number(t.kept) || 0,
      added: Number(t.added) || 0,
      removed: Number(t.removed) || 0,
    }));
    if (themes.some((t) => !Number.isInteger(t.topic_id) || t.topic_id <= 0)) return { ok: false, error: "INVALID_INPUT" };
    const { data, error } = await createAdminClient()
      .from("content_imports")
      .insert({
        resource: "memorecards",
        mode: "lote",
        file_name: name,
        file_sha256: input.fileSha256,
        file_size: input.fileSize,
        totals: { temas: themes.length, ignorados: Number(input.skipped) || 0, rascunhos: themes },
        created_by: editor.userId,
      })
      .select("id")
      .single();
    if (error || !data) {
      console.error("[recordMemorecardsImport]", error?.message);
      return { ok: false, error: "FAILED" };
    }
    return { ok: true, importId: Number(data.id) };
  } catch (e) {
    console.error("[recordMemorecardsImport]", e instanceof Error ? e.message : e);
    return { ok: false, error: "FAILED" };
  }
}
