import "server-only";

// Lesson import (I2 + I3), server side: reads the registrations the analysis needs (pages of the resource, topics,
// topic links, the lessons of the candidate pages) and compares pictures and audio with what is published.
// Reads only; nothing here writes.

import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { isDraftEligible } from "@/lib/content-drafts/shared";
import type { TopicRow } from "../analise-questoes";
import type { ImagePx, RegPage, Registry, TopicLink } from "./analise-licoes";
import { RESOURCES, type LessonResource } from "./recursos";

type Admin = ReturnType<typeof createAdminClient>;

const ARCHIVE_SLUGS = new Set(["questoes-arquivadas", "questoes-copias-despublicadas"]);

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

type Sp = { name: string; group_label: string | null };
const one = <T,>(x: T | T[] | null): T | null => (Array.isArray(x) ? (x[0] ?? null) : x);

/** The pages of a resource (without their lessons), the topics and the topic links. */
export async function loadRegistry(admin: Admin, resource: LessonResource): Promise<Registry> {
  const info = RESOURCES[resource];
  const { data: mod } = await admin.from("content_modules").select("id").eq("slug", "medhelp-60d").maybeSingle();
  const moduleId = mod ? Number(mod.id) : null;
  const { data: ed } = await admin.from("medhelp60_edition_items").select("item_keys").limit(1).maybeSingle();
  const formulaIn60d = new Set<number>();
  for (const k of (Array.isArray(ed?.item_keys) ? ed.item_keys : []) as unknown[]) {
    const m = typeof k === "string" ? /^formula:(\d+)$/.exec(k) : null;
    if (m) formulaIn60d.add(Number(m[1]));
  }

  const cols = "id, slug, title, status, type, track_id, specialty_id, content_module_id, view, specialty:specialties(name, group_label)";
  type PageRow = { id: number; slug: string; title: string; status: string; type: string; track_id: number | null; content_module_id: number | null; view: string | null; specialty: Sp | Sp[] | null };
  const rows = await allRows<PageRow>((a, b) => {
    let q = admin.from("pages").select(cols).order("id").range(a, b);
    if (resource === "medvoice") q = q.eq("track_id", 1).in("type", ["text-lesson", "audio-lesson"]);
    else if (resource === "paginas_60d") q = moduleId === null ? q.eq("id", -1) : q.eq("content_module_id", moduleId).in("type", ["plain-content", "text-lesson"]);
    else q = q.eq("view", info.view as string).eq("type", "plain-content");
    return q as unknown as PromiseLike<{ data: PageRow[] | null; error: unknown }>;
  });
  const pageRows = resource === "paginas_60d" ? rows.filter((p) => !(p.view === "formula" && p.type === "plain-content")) : rows;

  const ids = pageRows.map((p) => Number(p.id));
  const withDraft = new Set<number>();
  for (const part of chunks(ids, 200)) {
    const { data: ds } = await admin.from("content_drafts").select("page_id").in("page_id", part);
    for (const d of ds ?? []) withDraft.add(Number(d.page_id));
  }
  const pages: RegPage[] = pageRows.map((p) => {
    const sp = one(p.specialty);
    const id = Number(p.id);
    return {
      id,
      slug: p.slug,
      title: p.title,
      status: p.status,
      type: p.type,
      eligible: isDraftEligible({ type: p.type, track_id: p.track_id ?? null, slug: p.slug }) && !ARCHIVE_SLUGS.has(p.slug) && !p.slug.startsWith("retirados-"),
      hasDraft: withDraft.has(id),
      in60d: (moduleId !== null && p.content_module_id === moduleId) || (p.view === "formula" && formulaIn60d.has(id)),
      specialty: sp?.name ?? null,
      area: sp?.group_label ?? null,
      lessons: [],
      lessonsLoaded: false,
    };
  });

  const topicRows = await allRows<{ id: number; name: string; source_page_id: number | null; specialty: Sp | Sp[] | null }>((a, b) =>
    admin.from("topics").select("id, name, source_page_id, specialty:specialties(name, group_label)").order("id").range(a, b),
  );
  const topics: TopicRow[] = topicRows.map((t) => {
    const sp = one(t.specialty);
    return { id: Number(t.id), name: t.name, specialty: sp?.name ?? null, area: sp?.group_label ?? null, sourcePageId: t.source_page_id != null ? Number(t.source_page_id) : null };
  });

  const links = new Map<number, TopicLink[]>();
  if (info.linkType) {
    const linkRows = await allRows<{ topic_id: number; page_id: number; question_filter: { lesson_id?: number | string } | null }>((a, b) =>
      admin.from("topic_content").select("topic_id, page_id, question_filter").eq("resource_type", info.linkType as string).order("id").range(a, b),
    );
    for (const l of linkRows) {
      const lid = l.question_filter?.lesson_id;
      const entry: TopicLink = { pageId: Number(l.page_id), lessonId: lid != null ? Number(lid) : null };
      links.set(Number(l.topic_id), [...(links.get(Number(l.topic_id)) ?? []), entry]);
    }
  }
  return { pages, topics, links };
}

/** Loads the lessons (with bodies) of the given pages into the registry. */
export async function loadLessons(admin: Admin, registry: Registry, pageIds: number[]): Promise<void> {
  const want = new Set(pageIds);
  const targets = registry.pages.filter((p) => want.has(p.id) && !p.lessonsLoaded);
  for (const part of chunks(targets.map((p) => p.id), 50)) {
    const rows = await allRows<{ id: number; page_id: number; title: string; body_html: string | null; audio_url: string | null; position: number }>((a, b) =>
      admin.from("lessons").select("id, page_id, title, body_html, audio_url, position").in("page_id", part).order("page_id").order("position").order("id").range(a, b),
    );
    for (const p of registry.pages) {
      if (!part.includes(p.id)) continue;
      p.lessons = rows.filter((r) => Number(r.page_id) === p.id).map((r) => ({ id: Number(r.id), title: r.title, bodyHtml: r.body_html ?? "", audioUrl: r.audio_url, position: Number(r.position) }));
      p.lessonsLoaded = true;
    }
  }
}

// ───────────────────────────── pictures ─────────────────────────────

/** Only the site's own CDN is read (the addresses come from published HTML). */
export function isOwnCdn(url: string): boolean {
  try {
    const cdn = new URL((process.env.BUNNY_CDN_BASE || "https://medhelpspace.b-cdn.net").replace(/\/$/, ""));
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && u.origin === cdn.origin;
  } catch {
    return false;
  }
}

/** The decoded pixels of an image (so a WebP and a PNG of the same picture compare equal); null = not readable. */
export async function imagePixels(bytes: Uint8Array): Promise<ImagePx | null> {
  try {
    const sharp = (await import("sharp")).default;
    const { data, info } = await sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { hash: createHash("sha256").update(data).digest("hex"), width: info.width, height: info.height };
  } catch {
    return null;
  }
}

export async function publishedImagePixels(url: string): Promise<ImagePx | null> {
  if (!isOwnCdn(url)) return null;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    return await imagePixels(new Uint8Array(await res.arrayBuffer()));
  } catch {
    return null;
  }
}

// ───────────────────────────── audio ─────────────────────────────

/**
 * Is the published audio byte-identical to the file? The size is read first (HEAD); only equal sizes are downloaded
 * and hashed. null = the published file could not be read (the audio is then treated as to be checked).
 */
export async function audioIdentical(url: string, size: number, sha256: string): Promise<boolean | null> {
  if (!isOwnCdn(url)) return null;
  try {
    const head = await fetch(url, { method: "HEAD", cache: "no-store" });
    if (!head.ok) return null;
    const len = Number(head.headers.get("content-length"));
    if (Number.isFinite(len) && len > 0 && len !== size) return false;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    return createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex") === sha256;
  } catch {
    return null;
  }
}
