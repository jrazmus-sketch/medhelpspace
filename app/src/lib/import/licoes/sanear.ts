// Lesson import (I2 + I3): the file the browser sends is checked, never trusted. Every field is validated and every
// body arrives as a MODEL (blocks), never HTML; "raw" blocks, figure addresses other than the file's own pictures,
// colours and link targets outside the allowed forms are refused. Pure (no server API), so tests can reach it.

import type { Block, Inline, ListBlock, ListItem, Mark } from "./modelo";
import { isLessonResource } from "./recursos";
import type { ImportIssue, LessonFileInput, ParsedLesson } from "./tipos";

export const MAX_LESSONS = 250;
const MAX_BLOCKS = 4000;
const MAX_TEXT = 1_500_000;

const COLOR_RE = /^(brand|#[0-9a-f]{6})$/;
// a link target: http(s) or mailto, or a link inside the site (no scheme: "cardiologia-formula", "/app/...", "#topo");
// (a site link may hold spaces: "Neurologia Memorecards"), never javascript:, data: or any other scheme, never "//host"
const HREF_RE = /^(?:(?:https?:\/\/|mailto:)[^\s\u0000-\u001f]{1,1900}|(?![a-z][a-z0-9+.-]*:)(?!\/\/)[^\u0000-\u001f<>"'`]{1,1900})$/i;

type Budget = { text: number; blocks: number };

function str(v: unknown, max: number, b: Budget): string | null {
  if (typeof v !== "string" || v.length > max) return null;
  b.text += v.length;
  return v.replace(/\u0000/g, "");
}

function cleanMark(m: unknown): Mark | undefined | null {
  if (m == null) return undefined;
  if (typeof m !== "object") return null;
  const o = m as Record<string, unknown>;
  const out: Mark = {};
  for (const k of ["b", "i", "u", "sup", "sub"] as const) if (o[k] === true) out[k] = true;
  if (o.color !== undefined) {
    if (typeof o.color !== "string" || !COLOR_RE.test(o.color)) return null;
    out.color = o.color;
  }
  if (o.href !== undefined) {
    if (typeof o.href !== "string" || !HREF_RE.test(o.href)) return null;
    out.href = o.href;
  }
  return Object.keys(out).length ? out : undefined;
}

function cleanInlines(v: unknown, b: Budget): Inline[] | null {
  if (!Array.isArray(v) || v.length > 20000) return null;
  const out: Inline[] = [];
  for (const i of v) {
    if (!i || typeof i !== "object") return null;
    const o = i as Record<string, unknown>;
    if (o.br === true) {
      out.push({ br: true });
      continue;
    }
    const t = str(o.t, 200000, b);
    if (t === null) return null;
    const m = cleanMark(o.m);
    if (m === null) return null;
    out.push(m ? { t, m } : { t });
  }
  return out;
}

function cleanList(v: unknown, b: Budget, depth: number): ListBlock | null {
  if (!v || typeof v !== "object" || depth > 6) return null;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.items) || o.items.length > 2000) return null;
  const items: ListItem[] = [];
  for (const it of o.items) {
    if (!it || typeof it !== "object") return null;
    const x = it as Record<string, unknown>;
    const c = cleanInlines(x.c, b);
    if (!c) return null;
    let sub: ListBlock[] | undefined;
    if (x.sub !== undefined) {
      if (!Array.isArray(x.sub) || x.sub.length > 20) return null;
      sub = [];
      for (const s of x.sub) {
        const l = cleanList(s, b, depth + 1);
        if (!l) return null;
        sub.push(l);
      }
    }
    items.push(sub?.length ? { c, sub } : { c });
  }
  const start = typeof o.start === "number" && Number.isInteger(o.start) && o.start > 1 && o.start < 100000 ? o.start : undefined;
  return { k: "list", ordered: o.ordered === true, ...(o.ordered === true && start ? { start } : {}), items };
}

function cleanBlocks(v: unknown, b: Budget, depth: number): Block[] | null {
  if (!Array.isArray(v) || v.length > MAX_BLOCKS || depth > 2) return null;
  const out: Block[] = [];
  for (const x of v) {
    if (!x || typeof x !== "object") return null;
    const o = x as Record<string, unknown>;
    b.blocks += 1;
    if (b.blocks > MAX_BLOCKS) return null;
    switch (o.k) {
      case "h": {
        const c = cleanInlines(o.c, b);
        if (!c || typeof o.level !== "number") return null;
        out.push({ k: "h", level: Math.max(2, Math.min(4, Math.trunc(o.level))), c });
        break;
      }
      case "p": {
        const c = cleanInlines(o.c, b);
        if (!c) return null;
        out.push({ k: "p", c });
        break;
      }
      case "list": {
        const l = cleanList(o, b, 0);
        if (!l) return null;
        out.push(l);
        break;
      }
      case "quote": {
        const c = cleanBlocks(o.c, b, depth + 1);
        if (!c) return null;
        out.push({ k: "quote", c });
        break;
      }
      case "hr":
        out.push({ k: "hr" });
        break;
      case "fig": {
        // a figure of the file only: its address is a placeholder for the picture the browser sends with the write
        if (typeof o.src !== "string" || !/^docx:[0-9a-f]{64}$/.test(o.src)) return null;
        const alt = str(o.alt ?? "", 500, b);
        if (alt === null) return null;
        out.push({ k: "fig", src: o.src, alt });
        break;
      }
      case "table": {
        if (!Array.isArray(o.rows) || o.rows.length > 300) return null;
        const rows: Inline[][][] = [];
        for (const r of o.rows) {
          if (!Array.isArray(r) || r.length > 40) return null;
          const cells: Inline[][] = [];
          for (const cell of r) {
            const c = cleanInlines(cell, b);
            if (!c) return null;
            cells.push(c);
          }
          rows.push(cells);
        }
        out.push({ k: "table", rows });
        break;
      }
      default:
        return null; // "raw" and anything else never comes from the browser
    }
  }
  return out;
}

function cleanIssues(v: unknown): ImportIssue[] {
  if (!Array.isArray(v)) return [];
  const out: ImportIssue[] = [];
  for (const i of v.slice(0, 50)) {
    if (!i || typeof i !== "object" || typeof (i as ImportIssue).code !== "string") continue;
    const params: Record<string, string | number> = {};
    for (const [k, val] of Object.entries((i as ImportIssue).params ?? {})) if (typeof val === "string" || typeof val === "number") params[k.slice(0, 40)] = typeof val === "string" ? val.slice(0, 300) : val;
    out.push(Object.keys(params).length ? { code: (i as ImportIssue).code.slice(0, 60), params } : { code: (i as ImportIssue).code.slice(0, 60) });
  }
  return out;
}

/** The file as the server will trust it: every field checked, every body rebuilt from the model. */
export function sanitizeLessonFile(input: LessonFileInput): LessonFileInput | "TOO_MANY" | null {
  if (!input || typeof input !== "object" || !isLessonResource(input.resource)) return null;
  if (typeof input.fileName !== "string" || !input.fileName || input.fileName.length > 255) return null;
  if (typeof input.fileSha256 !== "string" || !/^[0-9a-f]{64}$/.test(input.fileSha256)) return null;
  if (!Number.isInteger(input.fileSize) || input.fileSize <= 0) return null;
  if (input.mode !== "individual" && input.mode !== "lote") return null;
  if (!Array.isArray(input.lessons)) return null;
  if (input.lessons.length > MAX_LESSONS) return "TOO_MANY";
  const budget: Budget = { text: 0, blocks: 0 };
  const lessons: ParsedLesson[] = [];
  const seen = new Set<number>();
  for (const l of input.lessons) {
    if (!l || typeof l !== "object" || !Number.isInteger(l.seq) || l.seq < 1 || seen.has(l.seq)) return null;
    seen.add(l.seq);
    budget.blocks = 0; // the block limit is per lesson; the text limit is for the whole file
    const title = str(l.title ?? "", 300, budget);
    if (title === null) return null;
    const blocks = cleanBlocks(l.blocks, budget, 0);
    if (!blocks) return null;
    const opt = (v: unknown, max: number) => (v == null ? null : str(v, max, budget));
    const pageName = opt(l.pageName, 300);
    const slug = opt(l.slug, 200);
    const audioFile = opt(l.audioFile, 300);
    const sourceDoc = opt(l.sourceDoc, 300);
    if ([pageName, slug, audioFile, sourceDoc].some((x) => x === undefined)) return null;
    let classification: ParsedLesson["classification"] = null;
    if (l.classification) {
      const c = l.classification;
      const line = str(c.line, 400, budget);
      if (line === null) return null;
      classification = { line, area: opt(c.area, 200), specialty: opt(c.specialty, 200), topic: opt(c.topic, 300) };
    }
    lessons.push({ seq: l.seq, title, classification, pageName, slug, audioFile, blocks, issues: cleanIssues(l.issues), sourceDoc });
  }
  if (budget.text > MAX_TEXT * 4) return "TOO_MANY";
  const audios = (Array.isArray(input.audios) ? input.audios : [])
    .slice(0, 500)
    .filter((a) => a && typeof a.name === "string" && Number.isInteger(a.size) && a.size > 0 && typeof a.sha256 === "string" && /^[0-9a-f]{64}$/.test(a.sha256))
    .map((a) => ({ name: a.name.slice(0, 300), size: a.size, sha256: a.sha256 }));
  const images = (Array.isArray(input.images) ? input.images : [])
    .slice(0, 200)
    .filter((a) => a && typeof a.sha256 === "string" && /^[0-9a-f]{64}$/.test(a.sha256))
    .map((a) => ({ sha256: a.sha256, contentType: String(a.contentType ?? "").slice(0, 60), name: String(a.name ?? "").slice(0, 200), size: Number(a.size) || 0 }));
  const ignored = (Array.isArray(input.ignored) ? input.ignored : []).slice(0, 200).map((x) => ({ title: String(x?.title ?? "").slice(0, 200), kind: x?.kind === "internal" ? ("internal" as const) : ("references" as const), lesson: Number.isInteger(x?.lesson) ? (x.lesson as number) : null }));
  return {
    resource: input.resource,
    mode: input.mode,
    fileName: input.fileName,
    fileSha256: input.fileSha256,
    fileSize: input.fileSize,
    templateVersion: Number.isInteger(input.templateVersion) ? input.templateVersion : null,
    lessons,
    fileIssues: cleanIssues(input.fileIssues),
    ignored,
    audios,
    images,
  };
}

