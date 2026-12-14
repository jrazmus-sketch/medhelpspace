/**
 * Lesson import (I2 + I3): exports the CURRENT content of the TEST database as the lesson model, to generate the filled
 * examples of the Word templates and the corpus of the fidelity test.
 *
 * Reads only. Takes the database URL explicitly and refuses anything that is not the test environment
 * (127.0.0.1:56322 = production copy, 127.0.0.1:55322 = local stack). Never touches production.
 *
 * Run from app/:
 *   node --import ./tests/helpers/alias-hook.mjs scripts/importacao/exportar-licoes.ts <db-url> <out-dir> [resource ...]
 *
 * Writes, per resource, to <out-dir>:
 *   corpus-<resource>.json     every lesson of the resource (model blocks, classification, page, audio file name)
 *   exemplos-<resource>.json   {resource, versao, data, individual, lote:[3]} for scripts/importacao/gerar-modelos-licoes.py
 *   img/<sha256>.png           the figures of those lessons (webp converted to png, pixels unchanged)
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import dns from "node:dns";
import path from "node:path";
import postgres from "postgres";
import { classificationLine, normName } from "@/lib/import/analise-questoes";
import { parseHtml, figuresOf, type Block } from "@/lib/import/licoes/modelo";
import { LESSON_RESOURCES, LESSON_TEMPLATE_VERSION, RESOURCES, stripStructure, type LessonResource } from "@/lib/import/licoes/recursos";
import { stripSuffix, audioStem } from "@/lib/import/licoes/analise-licoes";

dns.setDefaultResultOrder("ipv4first"); // Bunny is unreachable over IPv6 from this machine

const [, , url, outDir, ...only] = process.argv;
if (!url || !outDir || !/@127\.0\.0\.1:(56322|55322)\//.test(url)) {
  console.error("usage: exportar-licoes.ts <db-url (127.0.0.1:56322 or :55322 only)> <out-dir> [resource ...]");
  process.exit(2);
}
const wanted = (only.length ? only : [...LESSON_RESOURCES]) as LessonResource[];
for (const r of wanted) if (!(LESSON_RESOURCES as readonly string[]).includes(r)) throw new Error(`unknown resource ${r}`);

const sql = postgres(url, { max: 1, onnotice: () => {} });

type Lesson = {
  pageId: number;
  lessonId: number;
  pageTitle: string;
  pageSlug: string;
  specialty: string | null;
  title: string;
  classification: string | null;
  pageName: string | null;
  slug: string;
  audioFile: string | null;
  audioUrl: string | null;
  blocks: Block[];
  lossy: string[];
  hasRaw: boolean;
  images: Record<string, string>;
};

async function pagesOf(resource: LessonResource): Promise<{ id: number; slug: string; title: string; view: string | null; type: string; specialty: string | null; area: string | null }[]> {
  const info = RESOURCES[resource];
  const cols = sql`p.id, p.slug, p.title, p.view::text as view, p.type::text as type, s.name as specialty, s.group_label as area`;
  const from = sql`from pages p left join specialties s on s.id = p.specialty_id`;
  if (resource === "medvoice") return sql`select ${cols} ${from} where p.track_id = 1 and p.type in ('text-lesson','audio-lesson') order by p.id`;
  if (resource === "paginas_60d") {
    return sql`select ${cols} ${from} where p.content_module_id = (select id from content_modules where slug = 'medhelp-60d')
                 and p.type in ('plain-content','text-lesson') and not (p.view::text = 'formula' and p.type = 'plain-content') order by p.id`;
  }
  return sql`select ${cols} ${from} where p.view::text = ${info.view as string} and p.type = 'plain-content' order by p.id`;
}

async function main() {
  mkdirSync(path.join(outDir, "img"), { recursive: true });
  const topics = await sql<{ id: number; name: string; specialty: string | null; area: string | null }[]>`
    select t.id, t.name, s.name as specialty, s.group_label as area from topics t left join specialties s on s.id = t.specialty_id order by t.id`;
  const today = new Date().toISOString().slice(0, 10).split("-").reverse().join("/");

  for (const resource of wanted) {
    const info = RESOURCES[resource];
    const pages = await pagesOf(resource);
    const ids = pages.map((p) => p.id);
    type LessonRow = { id: number; page_id: number; title: string; body_html: string | null; audio_url: string | null; position: number };
    const lessons: LessonRow[] = ids.length
      ? [...(await sql<LessonRow[]>`select id, page_id, title, body_html, audio_url, position from lessons where page_id in ${sql(ids)} order by page_id, position, id`)]
      : [];
    const links = info.linkType
      ? await sql<{ topic_id: number; page_id: number; lesson_id: string | null }[]>`
          select topic_id, page_id, question_filter->>'lesson_id' as lesson_id from topic_content where resource_type = ${info.linkType} order by id`
      : [];
    const byPage = new Map<number, typeof lessons>();
    for (const l of lessons) byPage.set(Number(l.page_id), [...(byPage.get(Number(l.page_id)) ?? []), l]);

    const out: Lesson[] = [];
    for (const p of pages) {
      const ls = byPage.get(Number(p.id)) ?? [];
      for (const l of ls) {
        const { blocks: rawBlocks, lossy } = parseHtml(l.body_html ?? "");
        const blocks = stripStructure(rawBlocks, resource);
        // the topic of the lesson: its topic link (the link names the lesson, or the page when it has one lesson),
        // else, for Fórmula (no links), the one topic named like the page
        let topic = null as (typeof topics)[number] | null;
        const mine = links.filter((k) => Number(k.page_id) === Number(p.id) && (k.lesson_id ? Number(k.lesson_id) === Number(l.id) : ls.length === 1));
        if (mine.length) topic = topics.find((t) => Number(t.id) === Number(mine[0].topic_id)) ?? null;
        else if (info.linkType === null && info.titleSuffixes.length) {
          const stem = stripSuffix(p.title, info.titleSuffixes);
          const found = topics.filter((t) => normName(t.name) === stem);
          if (found.length === 1) topic = found[0];
        }
        const audioFile = l.audio_url ? `${audioStem(l.audio_url)}_M.mp3` : null;
        out.push({
          pageId: Number(p.id),
          lessonId: Number(l.id),
          pageTitle: p.title,
          pageSlug: p.slug,
          specialty: p.specialty,
          title: l.title,
          classification: topic ? classificationLine({ name: topic.name, specialty: topic.specialty, area: topic.area }) : null,
          pageName: topic ? null : p.title,
          slug: p.slug,
          audioFile: info.audio ? audioFile : null,
          audioUrl: l.audio_url,
          blocks,
          lossy,
          hasRaw: blocks.some((b) => b.k === "raw"),
          images: {},
        });
      }
    }

    // pictures (figures of the examples are written to disk, once each)
    const picture = async (src: string): Promise<string | null> => {
      const name = createHash("sha256").update(src).digest("hex").slice(0, 32) + ".png";
      const file = path.join(outDir, "img", name);
      try {
        const res = await fetch(src.startsWith("http") ? src : `https://medhelpspace.b-cdn.net${src}`);
        if (!res.ok) return null;
        const bytes = new Uint8Array(await res.arrayBuffer());
        const sharp = (await import("sharp")).default;
        writeFileSync(file, await sharp(bytes).png().toBuffer());
        return file.replace(/\\/g, "/");
      } catch {
        return null;
      }
    };
    const attachImages = async (l: Lesson) => {
      for (const f of figuresOf(l.blocks)) {
        if (l.images[f.src]) continue;
        const file = await picture(f.src);
        if (file) l.images[f.src] = file;
      }
    };

    // the examples: the richest lessons (kinds of blocks, figures), without HTML the model cannot represent
    const kinds = (bs: Block[]) => new Set(bs.map((b) => b.k)).size;
    const size = (bs: Block[]) => JSON.stringify(bs).length;
    const score = (l: Lesson) => kinds(l.blocks) * 10 + figuresOf(l.blocks).length * 40 + (l.blocks.length > 3 ? 3 : 0) - Math.floor(size(l.blocks) / 4000);
    const pagesByTitle = new Map<string, Set<number>>();
    for (const l of out) pagesByTitle.set(normName(l.pageTitle), (pagesByTitle.get(normName(l.pageTitle)) ?? new Set<number>()).add(l.pageId));
    const eligible = out.filter((l) => pagesByTitle.get(normName(l.pageTitle))!.size === 1).filter((l) => !l.lossy.length && !l.hasRaw && size(l.blocks) < (figuresOf(l.blocks).length ? 40000 : 24000) && l.blocks.length > 1);
    const ranked = [...eligible].sort((a, b) => score(b) - score(a) || a.lessonId - b.lessonId);
    const picks: Lesson[] = [];
    for (const l of ranked) {
      if (picks.length >= 3) break;
      if (picks.some((x) => x.specialty === l.specialty) && ranked.some((o) => o.specialty !== l.specialty && !picks.includes(o))) continue;
      picks.push(l);
    }
    for (const l of picks) await attachImages(l);
    // the corpus carries the pictures of the lessons that have them (the fidelity test needs them)
    for (const l of out) if (figuresOf(l.blocks).length) await attachImages(l);

    const keep = (l: Lesson) => ({ title: l.title, classification: l.classification, pageName: l.pageName, slug: undefined, audioFile: l.audioFile, blocks: l.blocks, images: l.images });
    writeFileSync(path.join(outDir, `corpus-${resource}.json`), JSON.stringify({ resource, lessons: out.map((l) => ({ ...keep(l), slug: l.slug, pageId: l.pageId, lessonId: l.lessonId, audioUrl: l.audioUrl, lossy: l.lossy, hasRaw: l.hasRaw })) }));
    writeFileSync(
      path.join(outDir, `exemplos-${resource}.json`),
      JSON.stringify({ resource, versao: LESSON_TEMPLATE_VERSION, data: today, individual: keep(picks[0]), lote: picks.map(keep) }),
    );
    console.log(`${resource}: ${pages.length} pages, ${out.length} lessons (${out.filter((l) => l.lossy.length || l.hasRaw).length} with HTML the model cannot represent); examples: ${picks.map((l) => `"${l.title}"`).join(", ")}`);
  }
  await sql.end();
}

main().catch(async (e) => {
  console.error(e);
  await sql.end({ timeout: 1 }).catch(() => {});
  process.exit(1);
});
