// Importação I4 / I5 — helpers the new resources' Server Actions share (the official-questions actions keep their own
// copies in actions/importacao.ts; they are not touched). Server only.

import { createHash } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { IMPORT_IMAGE_SCHEME } from "@/lib/import/questoes-oficiais";
import { MAX_QUESTION_IMAGE_BYTES } from "@/lib/content-drafts/draft-question-images-shared";
import type { ImportImageInput } from "@/lib/import/tipos-importacao";

export const CONTENT_ROLES = ["super_admin", "content_admin"];
/** Pages that hold copies but are never edited through a draft. */
export const ARCHIVE_SLUGS = new Set(["questoes-arquivadas", "questoes-copias-despublicadas"]);

export type Admin = ReturnType<typeof createAdminClient>;

export async function requireContentEditor(): Promise<{ userId: string } | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !CONTENT_ROLES.includes(profile.role as string)) return null;
  return { userId: user.id };
}

/** All rows of a query, past PostgREST's 1000-row cap. */
export async function allRows<T>(fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await fetchPage(from, from + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Only the site's own CDN is read (the addresses come from published HTML): anything else counts as unreadable. */
export function isOwnCdn(url: string): boolean {
  try {
    const cdn = new URL((process.env.BUNNY_CDN_BASE || "https://medhelpspace.b-cdn.net").replace(/\/$/, ""));
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && u.origin === cdn.origin;
  } catch {
    return false;
  }
}

export async function sha256Of(url: string): Promise<string | null> {
  if (!isOwnCdn(url)) return null;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    return createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex");
  } catch {
    return null;
  }
}

// ── figures of new or replaced content (stored protected per page, Etapa 4 model) ──

export const PLACEHOLDER_RE = new RegExp(`${IMPORT_IMAGE_SCHEME}([0-9a-f]{64})`, "g");
const MAX_IMPORT_IMAGES = 40;

export function placeholdersOf(c: { media_url: string | null; question: string; explanation_html: string | null }): string[] {
  const out = new Set<string>();
  for (const text of [c.media_url ?? "", c.question ?? "", c.explanation_html ?? ""]) for (const m of text.matchAll(PLACEHOLDER_RE)) out.add(m[1]);
  return [...out];
}

/** The figures the browser sent: decoded, and kept only when the bytes are the ones the file named (sha256). */
export function decodeImages(images: ImportImageInput[] | undefined): Map<string, { bytes: Uint8Array; contentType: string; name: string }> | null {
  const out = new Map<string, { bytes: Uint8Array; contentType: string; name: string }>();
  if (images === undefined) return out;
  if (!Array.isArray(images) || images.length > MAX_IMPORT_IMAGES) return null;
  for (const im of images) {
    if (!im || typeof im.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(im.sha256) || typeof im.data !== "string") return null;
    if (im.data.length > Math.ceil((MAX_QUESTION_IMAGE_BYTES * 4) / 3) + 4) return null;
    const bytes = new Uint8Array(Buffer.from(im.data, "base64"));
    if (createHash("sha256").update(bytes).digest("hex") !== im.sha256) return null;
    out.set(im.sha256, { bytes, contentType: typeof im.contentType === "string" ? im.contentType : "", name: typeof im.name === "string" ? im.name.slice(0, 120) : "figura" });
  }
  return out;
}

export const swapPlaceholders = (text: string | null, refs: Map<string, string>) =>
  text == null ? text : text.replace(PLACEHOLDER_RE, (all, h: string) => refs.get(h) ?? all);
