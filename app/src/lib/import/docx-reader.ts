/**
 * Word (.docx) reader for the content import (Etapa I1).
 *
 * Pure TypeScript and isomorphic: it runs in the browser (the admin reads the file locally, before anything is sent)
 * and in Node (the server re-checks, the tests and the fidelity script). No DOM, no Node API: the zip is opened with
 * `fflate`, the XML with the small tokenizer below, the hash with `crypto.subtle`.
 *
 * What it does and does not do:
 *  - It returns the body as a flat list of blocks (paragraphs and tables), in document order, with the text of each
 *    paragraph, the direct formatting of each run, the images and the list of things it could NOT read as text
 *    (text boxes, equations, charts, ...). It never drops one of those silently: they are listed in `unsupported`
 *    so the importer can turn each one into an issue on the question.
 *  - It never interprets the content (which paragraph is a stem, an option, ...): that is questoes-oficiais.ts.
 *  - Tracked changes (`w:ins`, `w:del`, `w:moveFrom`, `w:moveTo` and the formatting revisions) are COUNTED, so the
 *    importer can refuse a file with changes that were not accepted. Deleted text is never returned as text.
 *  - Bold, italic, underline, super/subscript are read from the DIRECT formatting of the run (the old build_import.py
 *    read only a direct `w:b`) and from the run's character style (`w:rStyle`), when that style sets them.
 *  - A bold that comes from the PARAGRAPH style (a body paragraph whose style, or the style it is based on, sets bold)
 *    is read too (Karina 2026-12-14: "the formatting of my documents is part of the pedagogical organisation"). It
 *    follows Word: the paragraph style and the character style are a toggle (both bold = not bold), direct formatting
 *    wins. Such a run carries `styleBold: true`, so an importer can tell that the bold is the paragraph's own look and
 *    drop it where the paragraph is structural (`withoutStyleBold`). Not read: Word's built-in heading, title,
 *    subtitle, caption and quote styles (their bold is the look of the style, never an emphasis: the importers turn
 *    those paragraphs into headings and labels) and the formatting of the paragraph MARK (`w:pPr/w:rPr`), which Word
 *    applies to the pilcrow only, not to the text. Re-importing a document that originated already-published content
 *    can therefore show a bold difference: that is correct, the diff is shown to the editor before anything is
 *    published.
 */

import { unzipSync } from "fflate";

// ───────────────────────────── public types ─────────────────────────────

export type DocxRun = {
  text: string;
  bold?: boolean;
  /** True when `bold` comes ONLY from the paragraph's style (nothing on the run itself): the paragraph's own look. */
  styleBold?: boolean;
  italic?: boolean;
  underline?: boolean;
  sup?: boolean;
  sub?: boolean;
  /** A line break (`w:br`, `w:cr`): `text` is "\n". */
  br?: boolean;
  /** Rich mode only (lesson import, I2/I3): the run's direct text colour, 6 hex digits in lower case, never "auto". */
  color?: string;
  /** Rich mode only: the run's highlight (marca-texto) name from `w:highlight`, never "none". */
  highlight?: string;
  /** Rich mode only: the external target of the hyperlink the run sits in. */
  href?: string;
};

export type DocxImage = {
  name: string;
  contentType: string;
  sha256: string;
  size: number;
  bytes: Uint8Array;
  /** Rich mode only: the picture's alternative text (`wp:docPr` descr, else title). */
  alt?: string;
};

export type DocxParagraph = {
  kind: "p";
  /** Position among the body's top-level blocks (0-based). Paragraphs inside a table carry the table's index. */
  index: number;
  /** Style NAME from styles.xml (`w:name`), e.g. "heading 1", "Title", "Corpo", "Área e tema"; "Normal" when none. */
  style: string;
  styleId: string | null;
  /** True when the paragraph is an automatic Word list item (`w:numPr`, direct or through its style). */
  numbered: boolean;
  /** The list format of an automatic list item (numbering.xml `w:numFmt` of its level): "bullet", "decimal", …; null
   *  when the paragraph is not a list item or its numbering is defined by its style (not resolved). */
  listFormat: string | null;
  /** Rich mode only: the list level (`w:ilvl`, 0 = first) of an automatic list item. */
  listLevel?: number;
  /** Rich mode only: the paragraph holds a horizontal rule (a drawn line between sections). */
  rule?: boolean;
  /** Rich mode only: the list's id (`w:numId`) and the first number of its level (an ordered list that restarts). */
  listId?: string;
  listStart?: number;
  runs: DocxRun[];
  /** The runs joined: `w:tab` is " ", `w:br` / `w:cr` is "\n". */
  text: string;
  images: DocxImage[];
  /** Kinds (see UNSUPPORTED_KINDS) of what is in the paragraph and was not read as text. */
  unsupported: string[];
};

export type DocxTable = {
  kind: "table";
  index: number;
  rows: { cells: { paragraphs: DocxParagraph[]; tables: DocxTable[] }[] }[];
};

export type DocxBlock = DocxParagraph | DocxTable;

/**
 * The runs without the bold that comes ONLY from the paragraph's style (`styleBold`): for the paragraphs an importer
 * treats as structure (a heading, a section title, a label, a quote block), where that bold is the look of the style
 * and not an emphasis. Bold set on the run itself (direct, or its character style) stays. Neighbours that end up
 * with the same formatting are merged again.
 */
export function withoutStyleBold(runs: DocxRun[]): DocxRun[] {
  if (!runs.some((r) => r.styleBold)) return runs;
  const out: DocxRun[] = [];
  for (const r of runs) {
    const { bold: _b, styleBold: _s, ...rest } = r;
    const next: DocxRun = r.styleBold ? rest : r;
    const last = out[out.length - 1];
    if (last && !last.br && !next.br && !!last.bold === !!next.bold && !!last.italic === !!next.italic && !!last.underline === !!next.underline && !!last.sup === !!next.sup && !!last.sub === !!next.sub && last.color === next.color && last.highlight === next.highlight && last.href === next.href && !!last.styleBold === !!next.styleBold) {
      out[out.length - 1] = { ...last, text: last.text + next.text };
    } else out.push(next);
  }
  return out;
}

export type DocxDocument = {
  blocks: DocxBlock[];
  /** Number of tracked changes found (insertions, deletions, moves, formatting revisions). 0 = clean file. */
  trackedChanges: number;
  /**
   * Table column-width revisions (`w:tblGridChange`) only: Word records them by itself when a table is resized and
   * they hold no text. Not counted in trackedChanges (2026.2 import, Karina 2026-12-12): reported, never refused.
   */
  tableLayoutRevisions: number;
  /** Number of review comments in the file (they are not content). */
  comments: number;
  /** Every unsupported object of the file, with the index of the top-level block that holds it. */
  unsupported: { index: number; what: string }[];
};

export type DocxReadErrorCode =
  | "NOT_A_ZIP"
  | "OLE_FORMAT"
  | "CORRUPT_ZIP"
  | "NOT_DOCX"
  | "CORRUPT_XML"
  | "TOO_LARGE"
  | "NO_CRYPTO";

export class DocxReadError extends Error {
  readonly code: DocxReadErrorCode;
  constructor(code: DocxReadErrorCode, message?: string) {
    super(message ?? code);
    this.name = "DocxReadError";
    this.code = code;
  }
}

/**
 * What the reader reports as `unsupported`. Stable, language-neutral keys: the UI translates them.
 * The "soft" ones keep their text in the paragraph and only lose something around it (the link target, the field
 * code, the cell merge): the importer reports them as warnings. All the others are content the reader could not read.
 */
export const UNSUPPORTED_KINDS = [
  "textbox",
  "equation",
  "chart",
  "smartart",
  "embedded_object",
  "shape",
  "drawing",
  "footnote",
  "endnote",
  "linked_image",
  "missing_image",
  "symbol",
  "hyperlink",
  "field",
  "merged_cells",
  "equation_text",
] as const;
export type UnsupportedKind = (typeof UNSUPPORTED_KINDS)[number];

export const SOFT_UNSUPPORTED_KINDS: readonly string[] = ["hyperlink", "field", "merged_cells", "equation_text"];

/** Readable names for the UI (admin pt-BR / en), to be copied to the locale files. */
export const UNSUPPORTED_LABELS: Record<UnsupportedKind, { "pt-BR": string; en: string }> = {
  textbox: { "pt-BR": "caixa de texto", en: "text box" },
  equation_text: { "pt-BR": "equação em linha (lida como texto)", en: "inline equation (read as text)" },
  equation: { "pt-BR": "equação", en: "equation" },
  chart: { "pt-BR": "gráfico", en: "chart" },
  smartart: { "pt-BR": "SmartArt", en: "SmartArt" },
  embedded_object: { "pt-BR": "objeto incorporado", en: "embedded object" },
  shape: { "pt-BR": "forma ou desenho", en: "shape or drawing" },
  drawing: { "pt-BR": "objeto de desenho", en: "drawing object" },
  footnote: { "pt-BR": "nota de rodapé", en: "footnote" },
  endnote: { "pt-BR": "nota de fim", en: "endnote" },
  linked_image: { "pt-BR": "imagem vinculada (não incorporada ao arquivo)", en: "linked image (not embedded in the file)" },
  missing_image: { "pt-BR": "imagem ausente do arquivo", en: "image missing from the file" },
  symbol: { "pt-BR": "símbolo especial", en: "special symbol" },
  hyperlink: { "pt-BR": "hiperlink", en: "hyperlink" },
  field: { "pt-BR": "campo do Word", en: "Word field" },
  merged_cells: { "pt-BR": "células mescladas", en: "merged cells" },
};

// ───────────────────────────── limits ─────────────────────────────

const MAX_XML_PART = 64 * 1024 * 1024; // one XML part, uncompressed
const MAX_MEDIA_PART = 32 * 1024 * 1024; // one image, uncompressed
const MAX_TOTAL = 256 * 1024 * 1024; // everything we inflate
const MAX_DEPTH = 1500; // XML nesting

// ───────────────────────────── XML tokenizer ─────────────────────────────

export type XNode = { name: string; attrs: Record<string, string>; children: (XNode | string)[] };

// Elements whose text must be kept even when it is only whitespace.
const TEXT_ELEMENTS = new Set(["w:t", "w:delText", "w:instrText", "w:delInstrText", "m:t", "a:t"]);

function decodeEntities(s: string): string {
  if (s.indexOf("&") === -1) return s;
  return s.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_m, g: string) => {
    switch (g) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
    }
    const cp = g.charAt(1) === "x" || g.charAt(1) === "X" ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
    if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return "�";
    return String.fromCodePoint(cp);
  });
}

function isWs(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13;
}

/**
 * Parses an XML string into a small tree. Strict enough to refuse a broken file (mismatched tags, unclosed
 * attributes, a DOCTYPE), lenient about everything Word writes. Namespace prefixes are kept literally ("w:p").
 * When `counts` is given, it receives how many times each element name was opened.
 */
export function parseXml(xml: string, counts?: Record<string, number>): XNode {
  const root: XNode = { name: "#document", attrs: {}, children: [] };
  const stack: XNode[] = [root];
  const n = xml.length;
  let i = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  const corrupt = (why: string): never => {
    throw new DocxReadError("CORRUPT_XML", `XML: ${why}`);
  };
  const pushText = (parent: XNode, raw: string) => {
    if (!raw) return;
    const text = decodeEntities(raw);
    if (TEXT_ELEMENTS.has(parent.name) || /\S/.test(text)) parent.children.push(text);
  };
  while (i < n) {
    const lt = xml.indexOf("<", i);
    const top = stack[stack.length - 1];
    if (lt === -1) {
      pushText(top, xml.slice(i));
      break;
    }
    if (lt > i) pushText(top, xml.slice(i, lt));
    const c1 = xml.charCodeAt(lt + 1);
    if (c1 === 33 /* ! */) {
      if (xml.startsWith("<!--", lt)) {
        const end = xml.indexOf("-->", lt + 4);
        if (end === -1) corrupt("unterminated comment");
        i = end + 3;
      } else if (xml.startsWith("<![CDATA[", lt)) {
        const end = xml.indexOf("]]>", lt + 9);
        if (end === -1) corrupt("unterminated CDATA");
        const raw = xml.slice(lt + 9, end);
        if (raw) top.children.push(raw);
        i = end + 3;
      } else {
        corrupt("DTD / DOCTYPE is not allowed");
      }
      continue;
    }
    if (c1 === 63 /* ? */) {
      const end = xml.indexOf("?>", lt + 2);
      if (end === -1) corrupt("unterminated processing instruction");
      i = end + 2;
      continue;
    }
    if (c1 === 47 /* / */) {
      const gt = xml.indexOf(">", lt + 2);
      if (gt === -1) corrupt("unterminated closing tag");
      const closeName = xml.slice(lt + 2, gt).trim();
      if (stack.length <= 1 || top.name !== closeName) corrupt(`closing tag </${closeName}> does not match`);
      stack.pop();
      i = gt + 1;
      continue;
    }
    // opening tag
    let j = lt + 1;
    const nameStart = j;
    while (j < n) {
      const c = xml.charCodeAt(j);
      if (isWs(c) || c === 47 || c === 62) break;
      j++;
    }
    const name = xml.slice(nameStart, j);
    if (!name) corrupt("empty tag name");
    const attrs: Record<string, string> = {};
    let selfClose = false;
    for (;;) {
      while (j < n && isWs(xml.charCodeAt(j))) j++;
      if (j >= n) corrupt("unterminated tag");
      const c = xml.charCodeAt(j);
      if (c === 62) {
        j++;
        break;
      }
      if (c === 47) {
        if (xml.charCodeAt(j + 1) !== 62) corrupt("stray '/' in tag");
        selfClose = true;
        j += 2;
        break;
      }
      const attrStart = j;
      while (j < n) {
        const cc = xml.charCodeAt(j);
        if (isWs(cc) || cc === 61 || cc === 47 || cc === 62) break;
        j++;
      }
      const attrName = xml.slice(attrStart, j);
      while (j < n && isWs(xml.charCodeAt(j))) j++;
      if (!attrName || xml.charCodeAt(j) !== 61) corrupt("attribute without '='");
      j++;
      while (j < n && isWs(xml.charCodeAt(j))) j++;
      const q = xml.charCodeAt(j);
      if (q !== 34 && q !== 39) corrupt("attribute value without quotes");
      const e = xml.indexOf(q === 34 ? '"' : "'", j + 1);
      if (e === -1) corrupt("unterminated attribute value");
      attrs[attrName] = decodeEntities(xml.slice(j + 1, e));
      j = e + 1;
    }
    const node: XNode = { name, attrs, children: [] };
    top.children.push(node);
    if (counts) counts[name] = (counts[name] ?? 0) + 1;
    if (!selfClose) {
      stack.push(node);
      if (stack.length > MAX_DEPTH) corrupt("nesting too deep");
    }
    i = j;
  }
  if (stack.length !== 1) corrupt("unclosed element");
  const first = root.children.find((c): c is XNode => typeof c !== "string");
  if (!first) corrupt("no root element");
  return first as XNode;
}

// ───────────────────────────── XML helpers ─────────────────────────────

function els(node: XNode): XNode[] {
  const out: XNode[] = [];
  for (const c of node.children) if (typeof c !== "string") out.push(c);
  return out;
}
function child(node: XNode | undefined | null, name: string): XNode | undefined {
  if (!node) return undefined;
  for (const c of node.children) if (typeof c !== "string" && c.name === name) return c;
  return undefined;
}
function textOf(node: XNode): string {
  let s = "";
  for (const c of node.children) if (typeof c === "string") s += c;
  return s;
}
/** ST_OnOff: an absent value means "on". */
function onOff(el: XNode | undefined): boolean | undefined {
  if (!el) return undefined;
  const v = el.attrs["w:val"];
  if (v === undefined) return true;
  const low = v.toLowerCase();
  return !(low === "0" || low === "false" || low === "off");
}
/** Depth-first walk; the callback returns false to skip the children of that element. */
function walk(node: XNode, cb: (el: XNode) => boolean | void) {
  for (const c of node.children) {
    if (typeof c === "string") continue;
    if (cb(c) === false) continue;
    walk(c, cb);
  }
}
function hasDescendant(node: XNode, names: string[]): boolean {
  let found = false;
  walk(node, (el) => {
    if (found) return false;
    if (names.includes(el.name)) {
      found = true;
      return false;
    }
  });
  return found;
}
/** `mc:AlternateContent` holds the same content twice (Choice + Fallback): read the first Choice only. */
function expandAlternate(node: XNode): XNode[] {
  const out: XNode[] = [];
  for (const c of els(node)) {
    if (c.name === "mc:AlternateContent") {
      const choice = child(c, "mc:Choice") ?? child(c, "mc:Fallback");
      if (choice) out.push(...expandAlternate(choice));
    } else out.push(c);
  }
  return out;
}

// ───────────────────────────── package parts ─────────────────────────────

type Rel = { id: string; type: string; target: string; external: boolean };

function parseRels(xml: string): Map<string, Rel> {
  const map = new Map<string, Rel>();
  const root = parseXml(xml);
  for (const r of els(root)) {
    if (r.name !== "Relationship") continue;
    const id = r.attrs["Id"];
    if (!id) continue;
    map.set(id, { id, type: r.attrs["Type"] ?? "", target: r.attrs["Target"] ?? "", external: r.attrs["TargetMode"] === "External" });
  }
  return map;
}

function resolveTarget(baseDir: string, target: string): string {
  let t = target;
  try {
    t = decodeURIComponent(target);
  } catch {
    /* keep as is */
  }
  const parts = (t.startsWith("/") ? t.slice(1) : baseDir + t).split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
}

function dirOf(part: string): string {
  const k = part.lastIndexOf("/");
  return k === -1 ? "" : part.slice(0, k + 1);
}

const IMAGE_TYPES_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jpe: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  emf: "image/x-emf",
  wmf: "image/x-wmf",
  svg: "image/svg+xml",
};

type ContentTypes = { defaults: Map<string, string>; overrides: Map<string, string> };

function parseContentTypes(xml: string | null): ContentTypes {
  const ct: ContentTypes = { defaults: new Map(), overrides: new Map() };
  if (!xml) return ct;
  try {
    const root = parseXml(xml);
    for (const e of els(root)) {
      if (e.name === "Default" && e.attrs["Extension"] && e.attrs["ContentType"]) ct.defaults.set(e.attrs["Extension"].toLowerCase(), e.attrs["ContentType"]);
      if (e.name === "Override" && e.attrs["PartName"] && e.attrs["ContentType"]) ct.overrides.set(e.attrs["PartName"].replace(/^\//, ""), e.attrs["ContentType"]);
    }
  } catch {
    /* a broken [Content_Types].xml: fall back to the extensions */
  }
  return ct;
}

function contentTypeOf(part: string, ct: ContentTypes): string {
  const ext = (part.split(".").pop() ?? "").toLowerCase();
  const fromExt = IMAGE_TYPES_BY_EXT[ext];
  const declared = ct.overrides.get(part) ?? ct.defaults.get(ext);
  if (declared && declared !== "application/octet-stream") return declared;
  return fromExt ?? declared ?? "application/octet-stream";
}

// ───────────────────────────── styles ─────────────────────────────

type StyleInfo = {
  id: string;
  type: string;
  name: string;
  basedOn: string | null;
  isDefault: boolean;
  numbered: boolean | null; // null = the style says nothing about numbering
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  sup?: boolean;
  sub?: boolean;
};

/**
 * numId → (ilvl → numFmt) from numbering.xml, and numId → (ilvl → first number: the level's `w:start`, or the list's
 * own `w:startOverride`); a broken or absent part gives empty maps (formats then unknown).
 */
function parseNumbering(xml: string | null): { formats: Map<string, Map<string, string>>; starts: Map<string, Map<string, number>> } {
  const out = new Map<string, Map<string, string>>();
  const starts = new Map<string, Map<string, number>>();
  if (!xml) return { formats: out, starts };
  let root: XNode;
  try {
    root = parseXml(xml);
  } catch {
    return { formats: out, starts };
  }
  const abstracts = new Map<string, Map<string, string>>();
  const abstractStarts = new Map<string, Map<string, number>>();
  for (const a of els(root)) {
    if (a.name !== "w:abstractNum") continue;
    const levels = new Map<string, string>();
    const first = new Map<string, number>();
    for (const l of els(a)) {
      if (l.name !== "w:lvl") continue;
      const fmt = child(l, "w:numFmt")?.attrs["w:val"];
      if (fmt) levels.set(l.attrs["w:ilvl"] ?? "0", fmt);
      const st = Number(child(l, "w:start")?.attrs["w:val"]);
      if (Number.isInteger(st)) first.set(l.attrs["w:ilvl"] ?? "0", st);
    }
    abstracts.set(a.attrs["w:abstractNumId"] ?? "", levels);
    abstractStarts.set(a.attrs["w:abstractNumId"] ?? "", first);
  }
  for (const n of els(root)) {
    if (n.name !== "w:num") continue;
    const abstractId = child(n, "w:abstractNumId")?.attrs["w:val"] ?? "";
    const levels = abstracts.get(abstractId);
    if (!levels) continue;
    const numId = n.attrs["w:numId"] ?? "";
    out.set(numId, levels);
    const first = new Map(abstractStarts.get(abstractId) ?? []);
    for (const o of els(n)) {
      if (o.name !== "w:lvlOverride") continue;
      const so = Number(child(o, "w:startOverride")?.attrs["w:val"]);
      if (Number.isInteger(so)) first.set(o.attrs["w:ilvl"] ?? "0", so);
    }
    starts.set(numId, first);
  }
  return { formats: out, starts };
}

function parseStyles(xml: string | null): Map<string, StyleInfo> {
  const map = new Map<string, StyleInfo>();
  if (!xml) return map;
  const root = parseXml(xml);
  for (const s of els(root)) {
    if (s.name !== "w:style") continue;
    const id = s.attrs["w:styleId"];
    if (!id) continue;
    const pPr = child(s, "w:pPr");
    const numPr = child(pPr, "w:numPr");
    let numbered: boolean | null = null;
    if (numPr) {
      const numId = child(numPr, "w:numId");
      numbered = numId ? numId.attrs["w:val"] !== "0" : true;
    }
    const rPr = child(s, "w:rPr");
    const u = child(rPr, "w:u");
    const va = child(rPr, "w:vertAlign")?.attrs["w:val"];
    map.set(id, {
      id,
      type: s.attrs["w:type"] ?? "paragraph",
      name: child(s, "w:name")?.attrs["w:val"] ?? id,
      basedOn: child(s, "w:basedOn")?.attrs["w:val"] ?? null,
      isDefault: s.attrs["w:default"] === "1" || s.attrs["w:default"] === "true",
      numbered,
      bold: onOff(child(rPr, "w:b")) ?? onOff(child(rPr, "w:bCs")),
      italic: onOff(child(rPr, "w:i")) ?? onOff(child(rPr, "w:iCs")),
      underline: u ? u.attrs["w:val"] !== "none" : undefined,
      sup: va ? va === "superscript" : undefined,
      sub: va ? va === "subscript" : undefined,
    });
  }
  return map;
}

/** First value found walking up the basedOn chain. */
function styleLookup<T>(styles: Map<string, StyleInfo>, id: string | null, pick: (s: StyleInfo) => T | null | undefined): T | undefined {
  let cur = id ? styles.get(id) : undefined;
  for (let depth = 0; cur && depth < 20; depth++) {
    const v = pick(cur);
    if (v !== null && v !== undefined) return v;
    cur = cur.basedOn ? styles.get(cur.basedOn) : undefined;
  }
  return undefined;
}

// ───────────────────────────── body reader ─────────────────────────────

type Ctx = {
  styles: Map<string, StyleInfo>;
  /** numId → level → numFmt, from numbering.xml. */
  numbering: Map<string, Map<string, string>>;
  /** numId → level → first number (rich mode: the numbering of a list that continues after other content). */
  numStarts: Map<string, Map<string, number>>;
  defaultParaStyleName: string;
  defaultParaStyleId: string | null;
  rels: Map<string, Rel>;
  mainDir: string;
  media: Map<string, Uint8Array>;
  contentTypes: ContentTypes;
  images: DocxImage[]; // every image object created, to hash afterwards
  unsupported: { index: number; what: string }[];
  /** Rich mode (lesson import): colours, highlights, hyperlink targets and list levels are read as well. */
  rich: boolean;
};

type ParaState = {
  /** The paragraph's style makes its text bold (a body style; never a heading-like one). */
  paraBold: boolean;
  runs: DocxRun[];
  images: DocxImage[];
  unsupported: Set<string>;
  fields: { instr: string; inResult: boolean }[];
  /** Rich mode: the target of the hyperlink being read. */
  href?: string;
  /** Rich mode: the paragraph holds a horizontal rule (`v:rect o:hr="t"`, what Word makes from "---"). */
  rule?: boolean;
};

type Fmt = { bold?: true; styleBold?: true; italic?: true; underline?: true; sup?: true; sub?: true; color?: string; highlight?: string; href?: string };

function readFormatting(r: XNode, ctx: Ctx, paraBold: boolean): Fmt {
  const rPr = child(r, "w:rPr");
  let rStyle = child(rPr, "w:rStyle")?.attrs["w:val"] ?? null;
  // Rich mode: Word's own "Hyperlink" character style (blue, underlined) is how a link looks, not the author's formatting
  if (ctx.rich && rStyle && ctx.styles.get(rStyle)?.name.toLowerCase() === "hyperlink") rStyle = null;
  const fromStyle = (pick: (s: StyleInfo) => boolean | undefined) => styleLookup(ctx.styles, rStyle, pick);
  const direct = {
    b: onOff(child(rPr, "w:b")) ?? onOff(child(rPr, "w:bCs")),
    i: onOff(child(rPr, "w:i")) ?? onOff(child(rPr, "w:iCs")),
    u: (() => {
      const u = child(rPr, "w:u");
      return u ? u.attrs["w:val"] !== "none" : undefined;
    })(),
    va: child(rPr, "w:vertAlign")?.attrs["w:val"],
  };
  const out: Fmt = {};
  // bold: the run's own (direct) setting wins; otherwise the paragraph style and the character style TOGGLE (Word: a
  // bold character style inside a bold paragraph style is not bold), so a bold run style alone, or a bold paragraph
  // style alone, gives bold
  const charBold = fromStyle((s) => s.bold) === true;
  if (direct.b !== undefined) {
    if (direct.b) out.bold = true;
  } else if (charBold !== paraBold) {
    out.bold = true;
    if (paraBold) out.styleBold = true;
  }
  if (direct.i ?? fromStyle((s) => s.italic)) out.italic = true;
  if (direct.u ?? fromStyle((s) => s.underline)) out.underline = true;
  if (direct.va !== undefined ? direct.va === "superscript" : fromStyle((s) => s.sup)) out.sup = true;
  if (direct.va !== undefined ? direct.va === "subscript" : fromStyle((s) => s.sub)) out.sub = true;
  if (ctx.rich) {
    const color = child(rPr, "w:color")?.attrs["w:val"];
    if (color && /^[0-9a-fA-F]{6}$/.test(color)) out.color = color.toLowerCase();
    const hl = child(rPr, "w:highlight")?.attrs["w:val"];
    if (hl && hl !== "none") out.highlight = hl;
  }
  return out;
}

function sameFmt(a: DocxRun, f: Fmt): boolean {
  return (
    !!a.bold === !!f.bold &&
    !!a.styleBold === !!f.styleBold &&
    !!a.italic === !!f.italic &&
    !!a.underline === !!f.underline &&
    !!a.sup === !!f.sup &&
    !!a.sub === !!f.sub &&
    a.color === f.color &&
    a.highlight === f.highlight &&
    a.href === f.href
  );
}

function addText(st: ParaState, text: string, f: Fmt) {
  if (!text) return;
  const last = st.runs[st.runs.length - 1];
  if (last && !last.br && sameFmt(last, f)) {
    last.text += text;
    return;
  }
  st.runs.push({ text, ...f });
}
function addBreak(st: ParaState, f: Fmt) {
  st.runs.push({ text: "\n", br: true, ...f });
}

function addImageByRel(relId: string, st: ParaState, ctx: Ctx) {
  const rel = ctx.rels.get(relId);
  if (!rel) {
    st.unsupported.add("missing_image");
    return;
  }
  if (rel.external) {
    st.unsupported.add("linked_image");
    return;
  }
  const part = resolveTarget(ctx.mainDir, rel.target);
  const bytes = ctx.media.get(part);
  if (!bytes) {
    st.unsupported.add("missing_image");
    return;
  }
  const img: DocxImage = {
    name: part.split("/").pop() ?? part,
    contentType: contentTypeOf(part, ctx.contentTypes),
    sha256: "",
    size: bytes.length,
    bytes,
  };
  st.images.push(img);
  ctx.images.push(img);
}

/** A `w:drawing`, `w:pict` or `w:object`: find the images and flag everything else that is not text. */
function scanGraphic(node: XNode, st: ParaState, ctx: Ctx) {
  if (node.name === "w:object") {
    st.unsupported.add("embedded_object");
    return;
  }
  let recognized = false;
  const imagesBefore = st.images.length;
  const flag = (kind: UnsupportedKind) => {
    st.unsupported.add(kind);
    recognized = true;
  };
  let alt: string | undefined;
  walk(node, (el) => {
    switch (el.name) {
      case "mc:Fallback":
        return false;
      case "wp:docPr":
        if (ctx.rich && alt === undefined) alt = el.attrs["descr"] ?? el.attrs["title"] ?? "";
        return;
      case "a:blip": {
        const embed = el.attrs["r:embed"];
        recognized = true;
        if (embed) addImageByRel(embed, st, ctx);
        else if (el.attrs["r:link"]) st.unsupported.add("linked_image");
        return;
      }
      case "v:imagedata": {
        const id = el.attrs["r:id"] ?? el.attrs["r:embed"];
        recognized = true;
        if (id) addImageByRel(id, st, ctx);
        else if (el.attrs["r:href"] || el.attrs["src"]) st.unsupported.add("linked_image");
        return;
      }
      case "w:txbxContent":
        flag("textbox");
        return false; // its text is not read; do not go inside
      case "c:chart":
      case "cx:chart":
        flag("chart");
        return;
      case "dgm:relIds":
        flag("smartart");
        return;
      case "wps:wsp":
        if (!hasDescendant(el, ["w:txbxContent"])) flag("shape");
        return;
      case "v:rect":
        if (ctx.rich && el.attrs["o:hr"] === "t") {
          st.rule = true; // a horizontal rule is a separator, not a drawing we cannot read
          recognized = true;
          return;
        }
        if (!hasDescendant(el, ["v:imagedata", "w:txbxContent"])) flag("shape");
        return;
      case "v:shape":
      case "v:roundrect":
      case "v:oval":
      case "v:line":
      case "v:polyline":
      case "v:curve":
        if (!hasDescendant(el, ["v:imagedata", "w:txbxContent"])) flag("shape");
        return;
      case "wpc:wpc":
        flag("shape");
        return;
      case "w:object":
      case "o:OLEObject":
        flag("embedded_object");
        return false;
    }
  });
  if (ctx.rich && alt) for (let k = imagesBefore; k < st.images.length; k++) st.images[k].alt = alt;
  // A drawing that gave neither an image nor a known flag: say so instead of losing it.
  if (!recognized && node.name === "w:drawing") st.unsupported.add("drawing");
}

function readRun(r: XNode, st: ParaState, ctx: Ctx) {
  const f = readFormatting(r, ctx, st.paraBold);
  if (ctx.rich && st.href) f.href = st.href;
  for (const c of expandAlternate(r)) {
    switch (c.name) {
      case "w:t":
        addText(st, textOf(c), f);
        break;
      case "w:tab":
      case "w:ptab":
        addText(st, " ", f);
        break;
      case "w:br":
      case "w:cr":
        addBreak(st, f);
        break;
      case "w:noBreakHyphen":
        // Word shows a plain hyphen (the author typed Ctrl+Shift+-): keep what the author sees.
        addText(st, "-", f);
        break;
      case "w:softHyphen":
        break;
      case "w:sym":
        st.unsupported.add("symbol");
        break;
      case "w:instrText": {
        const field = st.fields[st.fields.length - 1];
        if (field) field.instr += textOf(c);
        break;
      }
      case "w:fldChar": {
        const type = c.attrs["w:fldCharType"];
        if (type === "begin") st.fields.push({ instr: "", inResult: false });
        else if (type === "separate") {
          const field = st.fields[st.fields.length - 1];
          if (field) field.inResult = true;
        } else if (type === "end") {
          const field = st.fields.pop();
          if (field) st.unsupported.add(/^\s*HYPERLINK\b/i.test(field.instr) ? "hyperlink" : "field");
        }
        break;
      }
      case "w:footnoteReference":
        st.unsupported.add("footnote");
        break;
      case "w:endnoteReference":
        st.unsupported.add("endnote");
        break;
      case "w:drawing":
      case "w:pict":
      case "w:object":
        scanGraphic(c, st, ctx);
        break;
      default:
        break; // rPr, lastRenderedPageBreak, delText, separators, comment references...
    }
  }
}

// Elements a purely linear equation may contain: the math run and its text, and run / paragraph properties.
const LINEAR_MATH = new Set(["m:oMathPara", "m:oMath", "m:oMathParaPr", "m:jc", "m:r", "m:t", "m:rPr", "m:sty", "m:nor", "m:scr", "m:lit", "m:ctrlPr"]);

/** The text of an equation made only of runs (no structure), or null. */
function linearMathText(node: XNode): string | null {
  let out = "";
  let ok = true;
  const walk = (n: XNode) => {
    if (!ok) return;
    if (n.name.startsWith("w:")) return; // run properties (font, size, italic…) of the math runs
    if (!LINEAR_MATH.has(n.name)) {
      ok = false;
      return;
    }
    if (n.name === "m:t") {
      out += textOf(n);
      return;
    }
    for (const c of n.children) if (typeof c !== "string") walk(c);
  };
  walk(node);
  return ok && out.trim() ? out : null;
}

/** Children of a paragraph (or of a hyperlink, smartTag, content control...) that carry runs. */
function readInline(node: XNode, st: ParaState, ctx: Ctx) {
  for (const c of expandAlternate(node)) {
    switch (c.name) {
      case "w:r":
        readRun(c, st, ctx);
        break;
      case "w:hyperlink": {
        st.unsupported.add("hyperlink");
        const rel = ctx.rich && c.attrs["r:id"] ? ctx.rels.get(c.attrs["r:id"]) : undefined;
        const before = st.href;
        if (rel && rel.external) st.href = rel.target;
        readInline(c, st, ctx);
        st.href = before;
        break;
      }
      case "w:fldSimple":
        st.unsupported.add(/^\s*HYPERLINK\b/i.test(c.attrs["w:instr"] ?? "") ? "hyperlink" : "field");
        readInline(c, st, ctx);
        break;
      case "w:smartTag":
      case "w:customXml":
      case "w:dir":
      case "w:bdo":
      case "w:ins": // inserted text is text (the file is refused anyway when it has changes)
      case "w:moveTo":
        readInline(c, st, ctx);
        break;
      case "w:sdt": {
        const content = child(c, "w:sdtContent");
        if (content) readInline(content, st, ctx);
        break;
      }
      case "w:del":
      case "w:moveFrom":
        break; // deleted text is not text
      case "m:oMath":
      case "m:oMathPara": {
        // An equation that is only a line of text ("P ≈ I × D": runs, no fraction, script, radical…) is read as that
        // text, exactly; it only loses the math typeface, so it is reported softly ("equation_text"). Anything with
        // a structure (fraction, power, matrix…) cannot be written as text without changing it: unsupported.
        const linear = linearMathText(c);
        if (linear !== null) {
          addText(st, linear, {});
          st.unsupported.add("equation_text");
        } else st.unsupported.add("equation");
        break;
      }
      default:
        break; // pPr, bookmarks, proofErr, comment ranges...
    }
  }
}

// Word's own heading-like styles: their bold is the look of the style, not an emphasis (the importers turn these
// paragraphs into headings, titles, captions and quote blocks). Compared by name, ignoring accents and case.
const OWN_LOOK_STYLE = /^(?:heading|titulo|title|subtitle|subtitulo|caption|legenda|quote|intense quote|citacao|citacao intensa|toc heading|book title)\s*\d*$/;
const plainName = (n: string) => n.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/** True when the paragraph style (or one it is based on) is one of Word's heading-like styles. */
function isOwnLookStyle(styles: Map<string, StyleInfo>, id: string | null): boolean {
  let cur = id ? styles.get(id) : undefined;
  for (let depth = 0; cur && depth < 20; depth++) {
    if (OWN_LOOK_STYLE.test(plainName(cur.name)) || OWN_LOOK_STYLE.test(plainName(cur.id))) return true;
    cur = cur.basedOn ? styles.get(cur.basedOn) : undefined;
  }
  return false;
}

/** True when the paragraph's style makes its text bold (the style it names, else the document's default one). */
function paragraphStyleBold(styleId: string | null, ctx: Ctx): boolean {
  const id = styleId ?? ctx.defaultParaStyleId;
  if (!id || isOwnLookStyle(ctx.styles, id)) return false;
  return styleLookup(ctx.styles, id, (s) => s.bold) === true;
}

function readParagraph(p: XNode, index: number, ctx: Ctx): DocxParagraph {
  const pPr = child(p, "w:pPr");
  const styleId = child(pPr, "w:pStyle")?.attrs["w:val"] ?? null;
  const info = styleId ? ctx.styles.get(styleId) : undefined;
  const style = styleId ? (info?.name ?? styleId) : ctx.defaultParaStyleName;
  const numPr = child(pPr, "w:numPr");
  let numbered: boolean;
  let listFormat: string | null = null;
  let listLevel: number | undefined;
  let listId: string | undefined;
  let listStart: number | undefined;
  if (numPr) {
    const numId = child(numPr, "w:numId");
    numbered = numId ? numId.attrs["w:val"] !== "0" : true;
    if (numbered && numId) listFormat = ctx.numbering.get(numId.attrs["w:val"] ?? "")?.get(child(numPr, "w:ilvl")?.attrs["w:val"] ?? "0") ?? null;
    if (numbered && ctx.rich) {
      const ilvl = child(numPr, "w:ilvl")?.attrs["w:val"] ?? "0";
      listLevel = Number(ilvl) || 0;
      listId = numId?.attrs["w:val"];
      listStart = ctx.numStarts.get(listId ?? "")?.get(ilvl);
    }
  } else {
    numbered = styleLookup(ctx.styles, styleId, (s) => s.numbered) ?? false;
  }
  const st: ParaState = { paraBold: paragraphStyleBold(styleId, ctx), runs: [], images: [], unsupported: new Set(), fields: [] };
  readInline(p, st, ctx);
  const unsupported = [...st.unsupported];
  for (const what of unsupported) ctx.unsupported.push({ index, what });
  return {
    kind: "p",
    index,
    style,
    styleId,
    numbered,
    listFormat,
    ...(listLevel !== undefined ? { listLevel } : {}),
    ...(st.rule ? { rule: true } : {}),
    ...(listId !== undefined ? { listId } : {}),
    ...(listStart !== undefined ? { listStart } : {}),
    runs: st.runs,
    text: st.runs.map((r) => r.text).join(""),
    images: st.images,
    unsupported,
  };
}

function readTable(tbl: XNode, index: number, ctx: Ctx): DocxTable {
  const table: DocxTable = { kind: "table", index, rows: [] };
  let merged = false;
  const rowsOf = (node: XNode): XNode[] => {
    const out: XNode[] = [];
    for (const c of els(node)) {
      if (c.name === "w:tr") out.push(c);
      else if (c.name === "w:sdt") {
        const content = child(c, "w:sdtContent");
        if (content) out.push(...rowsOf(content));
      }
    }
    return out;
  };
  for (const tr of rowsOf(tbl)) {
    const cells: DocxTable["rows"][number]["cells"] = [];
    const cellsOf = (node: XNode): XNode[] => {
      const out: XNode[] = [];
      for (const c of els(node)) {
        if (c.name === "w:tc") out.push(c);
        else if (c.name === "w:sdt") {
          const content = child(c, "w:sdtContent");
          if (content) out.push(...cellsOf(content));
        }
      }
      return out;
    };
    for (const tc of cellsOf(tr)) {
      const tcPr = child(tc, "w:tcPr");
      const span = child(tcPr, "w:gridSpan")?.attrs["w:val"];
      if ((span && Number(span) > 1) || child(tcPr, "w:vMerge") || child(tcPr, "w:hMerge")) merged = true;
      const cell = { paragraphs: [] as DocxParagraph[], tables: [] as DocxTable[] };
      const fill = (node: XNode) => {
        for (const c of expandAlternate(node)) {
          if (c.name === "w:p") cell.paragraphs.push(readParagraph(c, index, ctx));
          else if (c.name === "w:tbl") cell.tables.push(readTable(c, index, ctx));
          else if (c.name === "w:sdt") {
            const content = child(c, "w:sdtContent");
            if (content) fill(content);
          }
        }
      };
      fill(tc);
      cells.push(cell);
    }
    table.rows.push({ cells });
  }
  if (merged) ctx.unsupported.push({ index, what: "merged_cells" });
  return table;
}

// ───────────────────────────── entry point ─────────────────────────────

const TRACKED_NAMES = [
  "w:ins",
  "w:del",
  "w:moveFrom",
  "w:moveTo",
  "w:rPrChange",
  "w:pPrChange",
  "w:sectPrChange",
  "w:tblPrChange",
  "w:tblPrExChange",
  "w:trPrChange",
  "w:tcPrChange",
  "w:numberingChange",
  "w:cellIns",
  "w:cellDel",
  "w:cellMerge",
];

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (!subtle) throw new DocxReadError("NO_CRYPTO", "crypto.subtle is not available");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = new Uint8Array(await subtle.digest("SHA-256", copy));
  let hex = "";
  for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, "0");
  return hex;
}

function decodeXml(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  return new TextDecoder("utf-8").decode(bytes);
}

/**
 * Reads a .docx. Throws DocxReadError (code) when the bytes are not a readable Word file. It never throws for
 * content it does not understand: that is reported in the result.
 */
export async function readDocx(bytes: Uint8Array, opts: { rich?: boolean } = {}): Promise<DocxDocument> {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) throw new DocxReadError("NOT_A_ZIP", "empty or invalid input");
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new DocxReadError("OLE_FORMAT", "old binary .doc or password-protected file");
  }
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new DocxReadError("NOT_A_ZIP", "not a zip file");

  // Pass 1 lists the entries (and sizes) and inflates only the package map; later passes inflate what we need.
  const sizes = new Map<string, number>();
  let tooLarge = false;
  let inflated = 0;
  const load = (wanted: (name: string) => boolean, maxPart: number): Record<string, Uint8Array> => {
    try {
      return unzipSync(bytes, {
        filter: (f) => {
          sizes.set(f.name, f.originalSize);
          if (!wanted(f.name)) return false;
          if (f.originalSize > maxPart) {
            tooLarge = true;
            return false;
          }
          inflated += f.originalSize;
          if (inflated > MAX_TOTAL) {
            tooLarge = true;
            return false;
          }
          return true;
        },
      });
    } catch {
      throw new DocxReadError("CORRUPT_ZIP", "cannot unzip");
    }
  };
  const text = (parts: Record<string, Uint8Array>, name: string): string | null => (parts[name] ? decodeXml(parts[name]) : null);

  const pass1 = load((n) => n === "[Content_Types].xml" || n === "_rels/.rels", MAX_XML_PART);
  if (sizes.size === 0) throw new DocxReadError("CORRUPT_ZIP", "empty zip");

  let mainPart = "word/document.xml";
  const rootRelsXml = text(pass1, "_rels/.rels");
  if (rootRelsXml) {
    try {
      for (const rel of parseRels(rootRelsXml).values()) {
        if (/\/officeDocument$/.test(rel.type) && !rel.external) mainPart = resolveTarget("", rel.target.startsWith("/") ? rel.target : "/" + rel.target);
      }
    } catch (e) {
      if (e instanceof DocxReadError) throw e;
    }
  }
  if (!sizes.has(mainPart)) throw new DocxReadError("NOT_DOCX", "no word/document.xml");
  const mainDir = dirOf(mainPart);
  const mainRelsPart = `${mainDir}_rels/${mainPart.slice(mainDir.length)}.rels`;

  const wantedXml = new Set([mainPart, mainRelsPart, `${mainDir}styles.xml`, `${mainDir}comments.xml`, `${mainDir}numbering.xml`]);
  const pass2 = load((n) => wantedXml.has(n), MAX_XML_PART);
  if (tooLarge) throw new DocxReadError("TOO_LARGE", "the file is too large");
  const mainXml = text(pass2, mainPart);
  if (mainXml === null) throw new DocxReadError("NOT_DOCX", "no main document part");

  const rels = (() => {
    const x = text(pass2, mainRelsPart);
    return x ? parseRels(x) : new Map<string, Rel>();
  })();
  let stylesPart = `${mainDir}styles.xml`;
  for (const rel of rels.values()) if (/\/styles$/.test(rel.type) && !rel.external) stylesPart = resolveTarget(mainDir, rel.target);
  let stylesXml = text(pass2, stylesPart);
  if (stylesXml === null && stylesPart !== `${mainDir}styles.xml`) {
    const extra = load((n) => n === stylesPart, MAX_XML_PART);
    stylesXml = text(extra, stylesPart);
  }
  const styles = parseStyles(stylesXml);
  let defaultParaStyleName = "Normal";
  let defaultParaStyleId: string | null = null;
  for (const s of styles.values()) {
    if (s.type === "paragraph" && s.isDefault) {
      defaultParaStyleName = s.name;
      defaultParaStyleId = s.id;
    }
  }

  const counts: Record<string, number> = {};
  const root = parseXml(mainXml, counts);
  if (root.name !== "w:document") throw new DocxReadError("NOT_DOCX", "the main part is not a Word document");
  const body = child(root, "w:body");
  if (!body) throw new DocxReadError("NOT_DOCX", "no w:body");

  // Media: only the image parts the document relates to.
  const imageParts = new Set<string>();
  for (const rel of rels.values()) if (/\/image$/.test(rel.type) && !rel.external) imageParts.add(resolveTarget(mainDir, rel.target));
  const mediaRaw = imageParts.size ? load((n) => imageParts.has(n), MAX_MEDIA_PART) : {};
  if (tooLarge) throw new DocxReadError("TOO_LARGE", "an image in the file is too large");
  const media = new Map<string, Uint8Array>(Object.entries(mediaRaw));

  const ctx: Ctx = {
    styles,
    ...(() => {
      const n = parseNumbering(text(pass2, `${mainDir}numbering.xml`));
      return { numbering: n.formats, numStarts: n.starts };
    })(),
    defaultParaStyleName,
    defaultParaStyleId,
    rels,
    mainDir,
    media,
    contentTypes: parseContentTypes(text(pass1, "[Content_Types].xml")),
    images: [],
    unsupported: [],
    rich: opts.rich === true,
  };

  const blocks: DocxBlock[] = [];
  const readBlocks = (container: XNode) => {
    for (const c of expandAlternate(container)) {
      switch (c.name) {
        case "w:p":
          blocks.push(readParagraph(c, blocks.length, ctx));
          break;
        case "w:tbl":
          blocks.push(readTable(c, blocks.length, ctx));
          break;
        case "w:sdt": {
          const content = child(c, "w:sdtContent");
          if (content) readBlocks(content);
          break;
        }
        case "w:customXml":
        case "w:ins":
        case "w:moveTo":
          readBlocks(c);
          break;
        default:
          break; // sectPr, bookmarks, deleted blocks...
      }
    }
  };
  readBlocks(body);

  // Hash every image once per part.
  const hashes = new Map<Uint8Array, Promise<string>>();
  for (const img of ctx.images) if (!hashes.has(img.bytes)) hashes.set(img.bytes, sha256Hex(img.bytes));
  for (const img of ctx.images) img.sha256 = await (hashes.get(img.bytes) as Promise<string>);

  let trackedChanges = 0;
  for (const name of TRACKED_NAMES) trackedChanges += counts[name] ?? 0;

  let comments = 0;
  const commentsXml = text(pass2, `${mainDir}comments.xml`);
  if (commentsXml) {
    try {
      const c: Record<string, number> = {};
      parseXml(commentsXml, c);
      comments = c["w:comment"] ?? 0;
    } catch {
      comments = counts["w:commentReference"] ?? 0;
    }
  } else comments = counts["w:commentReference"] ?? 0;

  const tableLayoutRevisions = counts["w:tblGridChange"] ?? 0;
  return { blocks, trackedChanges, tableLayoutRevisions, comments, unsupported: ctx.unsupported };
}
