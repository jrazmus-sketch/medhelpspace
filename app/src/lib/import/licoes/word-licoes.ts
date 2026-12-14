/**
 * Word → lesson model, for the five lesson resources (Etapas I2 + I3). Pure TypeScript, isomorphic (the browser reads
 * the file; the server never receives HTML, only this model, and rebuilds the HTML itself).
 *
 * The template ("Modelo MHS-LI · versão 1 · <recurso>") has one shape for every resource:
 *   Title            document title (not imported)
 *   Chamada          the version line the parser reads
 *   Pequeno          instructions (never imported)
 *   Heading 1        the lesson's title  → one lesson; a batch file is a sequence of lessons
 *   Categoria        the ficha: "Área · Especialidade · Tema"; "Página: …"; "Áudio: arquivo.mp3" (MedVoice)
 *   Heading 2 – 4    headings of the body (h2 – h4)
 *   Normal / Corpo   paragraphs; Shift+Enter is a line break inside the paragraph
 *   lists            Word automatic lists (bullets / numbers, with levels)
 *   Quote            a highlighted block (the "PADRÃO DE PROVA" block of Revalida Up)
 *   tables, pictures as they are; colours: the brand purple is the site's brand colour
 * "Referências" and internal sections are never imported; they are listed.
 * A document without the version line (the older plain files, the DPOC documents) is read by the same layout rules
 * and reported as such; it is never refused for that alone.
 */

import type { DocxBlock, DocxDocument, DocxParagraph, DocxRun, DocxTable } from "../docx-reader";
import { SOFT_UNSUPPORTED_KINDS, withoutStyleBold } from "../docx-reader";
import { normName } from "../analise-questoes";
import { BRAND_COLOR, BRAND_WORD_COLOR, isBr, type Block, type Inline, type ListBlock, type Mark } from "./modelo";
import { LESSON_TEMPLATE_ID, LESSON_TEMPLATE_VERSION, RESOURCES, padraoDeProva, resourceFromLabel, type LessonResource } from "./recursos";
import type { ImportIssue, ParsedLesson } from "./tipos";

export type IgnoredSection = { title: string; kind: "references" | "internal"; lesson: number | null };

export type ParsedLessonsDoc = {
  templateVersion: number | null;
  /** True when the file has no version line (the older layout). */
  legacy: boolean;
  lessons: ParsedLesson[];
  fileIssues: ImportIssue[];
  ignored: IgnoredSection[];
  /** The pictures of the file (hash, type, name, size), once each. */
  images: { sha256: string; contentType: string; name: string; size: number }[];
  /** The bytes of those pictures, by hash (kept in the browser; sent only for the items that are written). */
  imageBytes: Map<string, Uint8Array>;
};

const REFERENCE_NAMES = new Set(["referencias", "referencia", "bibliografia", "fontes", "referencias bibliograficas"]);
const INTERNAL_NAMES = new Set(["uso interno", "notas internas", "nota interna", "observacoes internas", "observacao interna", "comentarios internos", "anotacoes internas"]);

type StyleKind =
  | { k: "title" }
  | { k: "call" }
  | { k: "small" }
  | { k: "category" }
  | { k: "section" }
  | { k: "heading"; level: number }
  | { k: "quote" }
  | { k: "separator" }
  | { k: "normal" };

export function styleKind(style: string): StyleKind {
  const n = normName(style);
  const h = /^(?:heading|titulo) (\d)$/.exec(n);
  if (h) return { k: "heading", level: Number(h[1]) };
  if (n === "title" || n === "titulo") return { k: "title" };
  if (n === "chamada" || n === "subtitle" || n === "subtitulo") return { k: "call" };
  if (n === "pequeno") return { k: "small" };
  if (n === "categoria") return { k: "category" };
  if (n === "secao") return { k: "section" };
  if (n === "quote" || n === "intense quote" || n === "citacao" || n === "citacao intensa") return { k: "quote" };
  if (n === "separador" || n === "linha") return { k: "separator" };
  return { k: "normal" };
}

/** "avc-isquemico-medvoice.md.docx" → "avc isquemico" (the title a legacy MedVoice script has no line for). */
export function titleFromFileName(name: string | null): string | null {
  if (!name) return null;
  const base = (name.split(/[\\/]/).pop() ?? name).replace(/\.docx$/i, "").replace(/\.md$/i, "").replace(/[-_ ]medvoice$/i, "");
  const t = base.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  return t || null;
}

const VERSION_RE = /Modelo\s+MHS-LI\s*[·•\-–]\s*vers[aã]o\s*(\d+)(?:\s*[·•\-–]\s*(.+))?$/i;

function issue(code: string, params?: Record<string, string | number>): ImportIssue {
  return params ? { code, params } : { code };
}

function snippet(s: string): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > 70 ? `${t.slice(0, 67)}…` : t;
}

// ───────────────────────────── runs → inlines ─────────────────────────────

function markOfRun(r: DocxRun): Mark | undefined {
  const m: Mark = {};
  if (r.bold) m.b = true;
  if (r.italic) m.i = true;
  if (r.underline) m.u = true;
  if (r.sup) m.sup = true;
  if (r.sub) m.sub = true;
  if (r.color && r.color !== "000000") m.color = r.color === BRAND_WORD_COLOR ? BRAND_COLOR : `#${r.color}`;
  if (r.href) m.href = r.href;
  return Object.keys(m).length ? m : undefined;
}

/**
 * The runs of a paragraph as the lesson reads them. A body paragraph keeps every bold, the one that comes from its Word
 * style included (Karina 2026-12-14). A heading, a section title, a label or a quote block has the look of its own
 * style: the bold of that style is not content, so it is not added (the site draws those blocks itself).
 */
function runsOf(p: DocxParagraph): DocxRun[] {
  return styleKind(p.style).k === "normal" ? p.runs : withoutStyleBold(p.runs);
}

export function inlinesOfRuns(runs: DocxRun[], onHighlight?: (passage: string) => void): Inline[] {
  const out: Inline[] = [];
  for (const r of runs) {
    if (r.br) {
      out.push({ br: true });
      continue;
    }
    if (!r.text) continue;
    if (r.highlight && onHighlight) onHighlight(r.text);
    const m = markOfRun(r);
    out.push(m ? { t: r.text, m } : { t: r.text });
  }
  return out;
}

// ───────────────────────────── the reader ─────────────────────────────

type Builder = {
  lesson: ParsedLesson;
  stack: ListBlock[];
  /** Ordered items seen per list id and level, to number a list that continues after other content. */
  counters: Map<string, number>;
  highlightSeen: boolean;
};

class DocReader {
  lessons: ParsedLesson[] = [];
  fileIssues: ImportIssue[] = [];
  ignored: IgnoredSection[] = [];
  images = new Map<string, { sha256: string; contentType: string; name: string; size: number }>();
  imageBytes = new Map<string, Uint8Array>();
  templateVersion: number | null = null;
  templateLine = false;
  cur: Builder | null = null;
  /** While > 0 the content is an ignored section that ends at the next heading of this level or higher. */
  ignoreLevel = 0;
  legacy = false;
  private seq = 0;

  private resource: LessonResource;
  private sourceDoc: string | null;
  constructor(resource: LessonResource, sourceDoc: string | null) {
    this.resource = resource;
    this.sourceDoc = sourceDoc;
  }

  startLesson(title: string, extra: Partial<ParsedLesson> = {}): Builder {
    this.finish();
    const lesson: ParsedLesson = {
      seq: 0,
      title: title.trim(),
      classification: null,
      pageName: null,
      slug: null,
      audioFile: null,
      blocks: [],
      issues: [],
      sourceDoc: this.sourceDoc,
      ...extra,
    };
    this.cur = { lesson, stack: [], counters: new Map(), highlightSeen: false };
    this.ignoreLevel = 0;
    return this.cur;
  }

  finish() {
    if (!this.cur) return;
    const l = this.cur.lesson;
    this.seq += 1;
    l.seq = this.seq;
    this.lessons.push(l);
    this.cur = null;
  }

  private add(b: Block) {
    if (!this.cur) return;
    this.cur.stack = [];
    this.cur.lesson.blocks.push(b);
  }

  private report(code: string, params?: Record<string, string | number>) {
    const l = this.cur?.lesson;
    if (!l) return;
    if (!l.issues.some((i) => i.code === code && JSON.stringify(i.params ?? {}) === JSON.stringify(params ?? {}))) l.issues.push(issue(code, params));
  }

  private inlines(p: DocxParagraph): Inline[] {
    return inlinesOfRuns(runsOf(p), (passage) => {
      if (this.cur && !this.cur.highlightSeen) {
        this.cur.highlightSeen = true;
        this.report("HIGHLIGHT_NOT_REPRODUCED", { passage: snippet(passage) });
      }
    });
  }

  private reportUnsupported(p: DocxParagraph) {
    for (const what of p.unsupported) {
      if (what === "hyperlink") {
        if (!p.runs.some((r) => r.href)) this.report("LINK_OR_FIELD_AS_TEXT", { what, passage: snippet(p.text) });
      } else if (what === "field" || what === "equation_text") {
        this.report("LINK_OR_FIELD_AS_TEXT", { what, passage: snippet(p.text) });
      } else if (what === "merged_cells") {
        this.report("TABLE_MERGED_CELLS", { passage: snippet(p.text) });
      } else if (!SOFT_UNSUPPORTED_KINDS.includes(what)) {
        this.report("UNSUPPORTED_OBJECT", { what, passage: snippet(p.text) });
      }
    }
  }

  private pictures(p: DocxParagraph) {
    for (const img of p.images) {
      if (!this.images.has(img.sha256)) {
        this.images.set(img.sha256, { sha256: img.sha256, contentType: img.contentType, name: img.name, size: img.size });
        this.imageBytes.set(img.sha256, img.bytes);
      }
      this.add({ k: "fig", src: `docx:${img.sha256}`, alt: (img.alt ?? "").trim() });
    }
  }

  private ficha(text: string) {
    const l = this.cur!.lesson;
    const lab = /^([^:]{1,30}):\s*(.*)$/.exec(text);
    if (lab) {
      const label = normName(lab[1]);
      if (label === "pagina") {
        l.pageName = lab[2].trim() || null;
        return;
      }
      if (label === "audio") {
        l.audioFile = lab[2].trim() || null;
        return;
      }
      if (label === "slug") {
        l.slug = lab[2].trim() || null;
        return;
      }
      if (!text.includes("·")) {
        this.report("FICHA_UNKNOWN", { line: snippet(text) });
        return;
      }
    }
    const parts = text.split(/\s*·\s*/).map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2 && !l.classification) {
      const [area, specialty, topic] = parts.length >= 3 ? [parts[0], parts[1], parts.slice(2).join(" · ")] : [null, parts[0], parts[1]];
      l.classification = { line: text, area, specialty, topic };
      if (parts.length > 3) this.report("CLASSIFICATION_PARTS", { line: snippet(text) });
      return;
    }
    if (parts.length === 1 && !l.classification) {
      // a single name: the topic itself
      l.classification = { line: text, area: null, specialty: null, topic: parts[0] };
      return;
    }
    this.report("FICHA_UNKNOWN", { line: snippet(text) });
  }

  private ignoreName(text: string): "references" | "internal" | null {
    const n = normName(text.replace(/:$/, ""));
    if (REFERENCE_NAMES.has(n)) return "references";
    if (INTERNAL_NAMES.has(n)) return "internal";
    return null;
  }

  private listItem(p: DocxParagraph) {
    const b = this.cur!;
    // the level: the list's own (w:ilvl), else the style's ("List Bullet 2" is the second level)
    const styleLevel = /(\d)$/.exec(p.style.trim());
    const level = Math.max(0, Math.min(p.listLevel ?? (styleLevel ? Number(styleLevel[1]) - 1 : 0), 5));
    const ordered = p.listFormat ? p.listFormat !== "bullet" : /number|decimal/i.test(p.style);
    const item = { c: this.inlines(p) };
    // Word numbers by the list's id: a list that continues after other content goes on from where it stopped, one that
    // restarts begins at its own first number. The count is per list id and level; a new item of a level clears the deeper ones.
    const key = (lv: number) => `${p.listId ?? ""}:${lv}`;
    let start: number | undefined;
    if (ordered && p.listId !== undefined) {
      const seen = b.counters.get(key(level)) ?? 0;
      const first = (p.listStart ?? 1) + seen;
      if (first > 1) start = first;
      b.counters.set(key(level), seen + 1);
    }
    for (const k of [...b.counters.keys()]) if (p.listId !== undefined && k.startsWith(`${p.listId}:`) && Number(k.split(":")[1]) > level) b.counters.delete(k);
    // keep the open list chain only while list paragraphs follow each other
    while (b.stack.length > level + 1) b.stack.pop();
    const open = b.stack[level];
    if (open && open.ordered === ordered) {
      open.items.push(item);
      return;
    }
    const list: ListBlock = { k: "list", ordered, ...(start ? { start } : {}), items: [item] };
    if (level === 0 || b.stack.length === 0) {
      b.lesson.blocks.push(list);
      b.stack = [list];
      return;
    }
    const parentList = b.stack[Math.min(level, b.stack.length) - 1];
    const parentItem = parentList.items[parentList.items.length - 1];
    parentItem.sub = [...(parentItem.sub ?? []), list];
    b.stack = [...b.stack.slice(0, Math.min(level, b.stack.length)), list];
  }

  private table(t: DocxTable) {
    if (!this.cur) return;
    const rows = t.rows.map((r) =>
      r.cells.map((c) => {
        const inl: Inline[] = [];
        for (const p of c.paragraphs) {
          const x = this.inlinesQuiet(p);
          if (!x.length) continue;
          if (inl.length) inl.push({ br: true });
          inl.push(...x);
          this.reportUnsupported(p);
        }
        return inl;
      }),
    );
    if (rows.length) this.add({ k: "table", rows });
  }

  private inlinesQuiet(p: DocxParagraph): Inline[] {
    return inlinesOfRuns(runsOf(p));
  }

  paragraph(p: DocxParagraph) {
    const sk = styleKind(p.style);
    const text = p.text.trim();

    if (sk.k === "title" || sk.k === "small") return;
    if (sk.k === "call") {
      const m = VERSION_RE.exec(text);
      if (m) {
        this.templateLine = true;
        this.templateVersion = Number(m[1]);
        const res = m[2] ? resourceFromLabel(m[2]) : null;
        if (m[2] && res && res !== this.resource) this.fileIssues.push(issue("TEMPLATE_RESOURCE_MISMATCH", { found: RESOURCES[res].label, expected: RESOURCES[this.resource].label }));
      }
      return;
    }
    // the version line may also be a plain paragraph
    if (!this.templateLine && VERSION_RE.test(text) && !this.cur) {
      this.paragraph({ ...p, style: "Chamada" });
      return;
    }

    // MedVoice scripts of the earlier deliveries: one of them carries the script's own header ("MedVoice – A Clínica
    // Fala / MedHelpSpace Revalida") in Heading 1. That line is the header, not the title: read it as a normal
    // paragraph, so the lesson is named by the file name like in its siblings (otherwise the title would "change")
    if (
      sk.k === "heading" &&
      sk.level === 1 &&
      !this.templateLine &&
      !this.cur &&
      this.resource === "medvoice" &&
      /^medvoice\s*[–—-]\s*a cl[ií]nica fala/i.test(text) &&
      titleFromFileName(this.sourceDoc)
    ) {
      this.paragraph({ ...p, style: "Normal" });
      return;
    }

    // a lesson starts
    if (sk.k === "heading" && sk.level === 1) {
      if (!text) return;
      this.startLesson(text);
      return;
    }
    // legacy front matter: "title: X slug: Y specialty: Z …" (the plain-text files of the earlier deliveries)
    if (!this.templateLine && /^title:\s+.+?(?:\s+slug:\s+\S+)/i.test(text)) {
      const fm = /^title:\s+(.+?)\s+slug:\s+(\S+)(?:\s+specialty:\s+(\S+))?/i.exec(text);
      if (fm) {
        this.legacy = true;
        this.startLesson(fm[1], { pageName: fm[1].trim(), slug: fm[2] });
        return;
      }
    }

    if (!this.cur) {
      // legacy: a document with no title style — its first filled paragraph names the lesson, the rest is the body
      if (!text && !p.images.length) return;
      if (this.templateLine) return; // template: what comes before the first title is not imported
      this.legacy = true;
      const fromFile = this.resource === "medvoice" ? titleFromFileName(this.sourceDoc) : null;
      if (fromFile) {
        // MedVoice scripts of the earlier deliveries: the first lines ("MedVoice – A Clínica Fala", "MedHelpSpace
        // Revalida") are the script's own header, not a title; the lesson is named by the document's file name
        this.startLesson(fromFile, { pageName: null }).lesson.issues.push(issue("TITLE_FROM_FILE_NAME"));
      } else {
        const m = /uma hist[óo]ria chamada\s+(.+?)\s*$/im.exec(text);
        const first = text.split("\n")[0];
        this.startLesson(m ? `${m[1].replace(/[.\s]+$/, "")} ${RESOURCES[this.resource].titleSuffixes[0] ? capitalize(RESOURCES[this.resource].titleSuffixes[0]) : ""}`.trim() : first, {
          pageName: null,
        });
        if (m) {
          // the title and subtitle lines are the document's heading, not body
          const rest = p.runs.length ? dropFirstLines(p, 2) : [];
          if (rest.length) this.add({ k: "p", c: rest });
          return;
        }
        if (text.split("\n").length === 1) return; // the title line itself
      }
    }

    // ── inside a lesson
    if (sk.k === "category") {
      if (text) this.ficha(text);
      return;
    }
    if (sk.k === "section" || (sk.k === "heading" && sk.level >= 2)) {
      const level = sk.k === "heading" ? sk.level : 2;
      const kind = this.ignoreName(text);
      if (this.ignoreLevel > 0 && !kind && level <= this.ignoreLevel) this.ignoreLevel = 0; // the ignored region ended
      if (kind) {
        this.ignoreLevel = level;
        this.ignored.push({ title: text, kind, lesson: this.seq + 1 });
        return;
      }
      if (this.ignoreLevel > 0 || !text) return;
      if (level > 4) this.report("HEADING_LEVEL", { level, passage: snippet(text) });
      this.add({ k: "h", level: Math.min(level, 4), c: this.inlines(p) });
      this.reportUnsupported(p);
      return;
    }
    if (this.ignoreLevel > 0) return;

    this.reportUnsupported(p);
    if (p.rule && !text && !p.images.length) {
      this.add({ k: "hr" }); // a drawn horizontal rule
      return;
    }
    if (!text && !p.images.length) return; // an empty paragraph is not content
    if (sk.k === "separator") {
      this.add({ k: "hr" });
      return;
    }
    if (p.numbered && text) {
      this.listItem(p);
      return;
    }
    if (p.images.length) {
      this.pictures(p);
      if (!text) return;
      this.report("FIGURE_HINT_ADDED"); // picture and text in one paragraph: the picture goes first, then the text
    }
    const inl = this.inlines(p);
    if (!inl.length) return;
    if (sk.k === "quote") {
      this.add({ k: "quote", c: [{ k: "p", c: inl }] });
      return;
    }
    this.add({ k: "p", c: inl });
  }

  block(b: DocxBlock) {
    if (b.kind === "table") this.table(b);
    else this.paragraph(b);
  }
}

function capitalize(s: string): string {
  return s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}

/** The paragraph's inlines without the first `n` lines (line breaks), for a title + subtitle in one paragraph. */
function dropFirstLines(p: DocxParagraph, n: number): Inline[] {
  const inl = inlinesOfRuns(runsOf(p));
  let breaks = 0;
  const out: Inline[] = [];
  for (const i of inl) {
    if (breaks >= n) out.push(i);
    else if (isBr(i)) breaks += 1;
    else if (/\n/.test(i.t)) {
      // a text run that carries line feeds: split it
      const lines = i.t.split("\n");
      for (let k = 0; k < lines.length; k++) {
        if (breaks >= n) out.push({ ...i, t: lines[k] });
        if (k < lines.length - 1) {
          if (breaks >= n) out.push({ br: true });
          breaks += 1;
        }
      }
    }
  }
  return out;
}

// ───────────────────────────── resource rules ─────────────────────────────

function textOf(b: Block): string {
  if (b.k === "p" || b.k === "h") return b.c.map((i) => (isBr(i) ? "\n" : i.t)).join("");
  return "";
}

/** MedVoice: the header paragraph and the block titles as the site renders them. Idempotent. */
function medvoiceRules(blocks: Block[]): Block[] {
  const out = [...blocks];
  const t0 = normName(textOf(out[0] ?? { k: "hr" }));
  const t1 = normName(textOf(out[1] ?? { k: "hr" }));
  if (out[0]?.k === "p" && out[1]?.k === "p" && t0 === "medvoice a clinica fala" && t1 === "medhelpspace revalida") {
    out.splice(0, 2, {
      k: "p",
      c: [{ t: textOf(out[0]).trim(), m: { b: true } }, { br: true }, { t: textOf(out[1]).trim(), m: { i: true } }],
    });
  }
  // the same header in ONE paragraph (the line break inside it): the site shows line 1 bold and line 2 italic
  if (out[0]?.k === "p") {
    const lines = textOf(out[0]).split("\n").map((x) => x.trim()).filter(Boolean);
    if (lines.length === 2 && normName(lines[0]) === "medvoice a clinica fala" && normName(lines[1]) === "medhelpspace revalida") {
      out[0] = { k: "p", c: [{ t: lines[0], m: { b: true } }, { br: true }, { t: lines[1], m: { i: true } }] };
    }
  }
  return out.map((b) => {
    // a block title typed in Heading 2 (two scripts of the earlier deliveries) is the same block title: the site
    // shows every "Bloco N – …" line of a MedVoice script as a bold paragraph in the brand colour, never as a heading
    if (b.k !== "p" && !(b.k === "h" && b.level === 2)) return b;
    const t = textOf(b).trim();
    if (/^Bloco \d+\s*[–-]\s*\S/.test(t) && !t.includes("\n") && t.length < 160) {
      return { k: "p", c: [{ t, m: { b: true, color: BRAND_COLOR } }] };
    }
    return b;
  });
}

/** Revalida Up: a "PADRÃO DE PROVA" paragraph is the highlighted block; in a plain file the paragraphs of an insight
 *  are its bullets. */
function revalidaUpRules(blocks: Block[], legacy: boolean): Block[] {
  const out: Block[] = [];
  let inInsight = false;
  for (const b of blocks) {
    if (b.k === "h") {
      inInsight = b.level === 3;
      out.push(b);
      continue;
    }
    if (b.k === "p") {
      const q = padraoDeProva(b.c);
      if (q) {
        out.push(q);
        continue;
      }
      if (legacy && inInsight) {
        const last = out[out.length - 1];
        const item = { c: b.c };
        if (last?.k === "list" && !last.ordered) last.items.push(item);
        else out.push({ k: "list", ordered: false, items: [item] });
        continue;
      }
    }
    out.push(b);
  }
  return out;
}

export function applyResourceRules(blocks: Block[], resource: LessonResource, legacy: boolean): Block[] {
  if (resource === "medvoice") return medvoiceRules(blocks);
  if (resource === "revalida_up") return revalidaUpRules(blocks, legacy);
  return blocks;
}

// ───────────────────────────── entry point ─────────────────────────────

export type ParseOptions = {
  /** MedVoice zip: the .docx file name inside the zip (its stem is the lesson's fallback title and audio pair). */
  sourceDoc?: string | null;
};

export function parseLessonsDocument(doc: DocxDocument, resource: LessonResource, opts: ParseOptions = {}): ParsedLessonsDoc {
  const r = new DocReader(resource, opts.sourceDoc ?? null);
  for (const b of doc.blocks) r.block(b);
  r.finish();

  const fileIssues = [...r.fileIssues];
  if (doc.trackedChanges > 0) fileIssues.push(issue("TRACKED_CHANGES", { count: doc.trackedChanges }));
  if (doc.comments > 0) fileIssues.push(issue("COMMENTS_IGNORED", { count: doc.comments }));
  if (doc.tableLayoutRevisions > 0) fileIssues.push(issue("TABLE_LAYOUT_REVISIONS", { count: doc.tableLayoutRevisions }));
  if (!r.templateLine) fileIssues.push(issue("TEMPLATE_MISSING"));
  else if (r.templateVersion !== null && r.templateVersion !== LESSON_TEMPLATE_VERSION) {
    fileIssues.push(issue(r.templateVersion < LESSON_TEMPLATE_VERSION ? "TEMPLATE_VERSION_PREVIOUS" : "TEMPLATE_VERSION_DIFFERENT", { found: r.templateVersion, current: LESSON_TEMPLATE_VERSION }));
  }
  const legacy = !r.templateLine;
  for (const l of r.lessons) {
    l.blocks = applyResourceRules(l.blocks, resource, legacy);
    if (!l.blocks.length) l.issues.push(issue("EMPTY_BODY"));
    if (legacy) l.issues.push(issue("LEGACY_LAYOUT"));
  }
  if (!r.lessons.length) fileIssues.push(issue("NO_LESSONS"));
  return {
    templateVersion: r.templateLine ? r.templateVersion : null,
    legacy,
    lessons: r.lessons,
    fileIssues,
    ignored: r.ignored,
    images: [...r.images.values()],
    imageBytes: r.imageBytes,
  };
}

export { LESSON_TEMPLATE_ID, LESSON_TEMPLATE_VERSION };
