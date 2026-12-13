/**
 * Lesson body model for the content import of the lesson resources (Etapas I2 and I3: Resumos, Revalida Up, Fórmula
 * MedHelp, the text pages of the MedHelp 60D, MedVoice).
 *
 * A lesson body is a short list of blocks. The SAME model is read from the published HTML (parseHtml) and from a
 * Word document (word-licoes.ts), so "is the file different from what is published?" is a comparison of two models
 * (canonical), never of two HTML strings: the published HTML carries accidents (CRLF, `<b>` next to `<strong>`,
 * `font-weight: 400` spans, `&nbsp;` spacer paragraphs, a `<br />` inside or outside a `<strong>`) that are not content.
 * What is content is compared exactly: the text, bold / italic / underline / sup / sub, the colour of a highlighted
 * passage, a link target, a list and its level, a figure, a table.
 *
 * Pure TypeScript, no DOM and no Node API: it runs in the browser (the admin reads the file locally), on the server
 * (the HTML of a draft is ALWAYS rebuilt here from the model, never taken from the browser), in tests and scripts.
 */

// ───────────────────────────── model ─────────────────────────────

/** `color` is "brand" (the site's brand colour: class prose-brand-color) or "#rrggbb" in lower case. */
export type Mark = { b?: true; i?: true; u?: true; sup?: true; sub?: true; color?: string; href?: string };
export type Inline = { t: string; m?: Mark } | { br: true };
export type ListItem = { c: Inline[]; sub?: ListBlock[] };
export type ListBlock = { k: "list"; ordered: boolean; start?: number; items: ListItem[] };
export type Block =
  | { k: "h"; level: number; c: Inline[] }
  | { k: "p"; c: Inline[] }
  | ListBlock
  | { k: "quote"; c: Block[] }
  | { k: "hr" }
  | { k: "fig"; src: string; alt: string; w?: number; h?: number; href?: string; cap?: string }
  | { k: "table"; rows: Inline[][][] }
  /** Published HTML the model cannot represent: kept as it is, compared as it is, never written to Word. */
  | { k: "raw"; html: string };

export const BRAND_COLOR = "brand";
/** The text colour of the brand in the Word templates (light-mode brand purple): a run in this colour is the brand mark. */
export const BRAND_WORD_COLOR = "7a1d91";
export const FIGURE_HINT = "↔ Arraste para ver o traçado · toque para ampliar";

export function isBr(i: Inline): i is { br: true } {
  return (i as { br?: true }).br === true;
}

// ───────────────────────────── HTML → tree ─────────────────────────────

type HNode = { tag: string; attrs: Record<string, string>; children: (HNode | string)[] };

const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "wbr", "col", "area", "base", "embed", "source", "track"]);
const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", laquo: "«", raquo: "»",
  ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", copy: "©", reg: "®", deg: "°", plusmn: "±", times: "×", divide: "÷",
  middot: "·", bull: "•", rarr: "→", larr: "←", uarr: "↑", darr: "↓", harr: "↔", ge: "≥", le: "≤", ne: "≠", asymp: "≈",
  micro: "µ", sup2: "²", sup3: "³", frac12: "½", acute: "´", ordm: "º", ordf: "ª", sect: "§", euro: "€",
};

export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, g: string) => {
    if (g[0] === "#") {
      const cp = g[1] === "x" || g[1] === "X" ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return m;
      return String.fromCodePoint(cp);
    }
    return NAMED[g] ?? m;
  });
}

export function escapeText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
export function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, "&quot;");
}

function parseAttrs(src: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  return attrs;
}

/** A tolerant HTML tokenizer: unknown / stray closing tags are ignored, unclosed elements close at the end. */
function parseTree(html: string): HNode[] {
  const root: HNode = { tag: "#root", attrs: {}, children: [] };
  const stack: HNode[] = [root];
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9]*)\s*>|<([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+|<)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[0].startsWith("<!--")) continue;
    if (m[1]) {
      const tag = m[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const node: HNode = { tag, attrs: parseAttrs(m[3] ?? ""), children: [] };
      top.children.push(node);
      if (!VOID.has(tag) && !m[4]) stack.push(node);
    } else if (m[5] !== undefined) {
      top.children.push(decodeEntities(m[5]));
    }
  }
  return root.children as HNode[];
}

// ───────────────────────────── tree → model ─────────────────────────────

export type ParseHtmlResult = { blocks: Block[]; lossy: string[] };

function normColor(raw: string): string | null {
  const v = raw.trim().toLowerCase();
  let m = /^#([0-9a-f]{6})$/.exec(v);
  if (m) return `#${m[1]}`;
  m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  if (m) return `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`;
  m = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(v);
  if (m) return "#" + [m[1], m[2], m[3]].map((x) => Math.min(255, Number(x)).toString(16).padStart(2, "0")).join("");
  if (v === "white") return "#ffffff";
  if (v === "black") return "#000000";
  return null;
}

function styleOf(style: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of style.split(";")) {
    const i = part.indexOf(":");
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim().toLowerCase();
  }
  return out;
}

const BLOCK_TAGS = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "hr", "figure", "table", "pre", "section", "article"]);

class Reader {
  lossy = new Set<string>();

  inlines(nodes: (HNode | string)[], mark: Mark, out: Inline[]): void {
    for (const n of nodes) {
      if (typeof n === "string") {
        if (n) out.push(Object.keys(mark).length ? { t: n, m: { ...mark } } : { t: n });
        continue;
      }
      switch (n.tag) {
        case "br":
          out.push({ br: true });
          break;
        case "strong":
        case "b":
          this.inlines(n.children, { ...mark, b: true }, out);
          break;
        case "em":
        case "i":
          this.inlines(n.children, { ...mark, i: true }, out);
          break;
        case "u":
        case "ins":
          this.inlines(n.children, { ...mark, u: true }, out);
          break;
        case "sup":
          this.inlines(n.children, { ...mark, sup: true }, out);
          break;
        case "sub":
          this.inlines(n.children, { ...mark, sub: true }, out);
          break;
        case "a": {
          const href = n.attrs.href;
          this.inlines(n.children, href ? { ...mark, href } : mark, out);
          for (const k of Object.keys(n.attrs)) if (k.startsWith("data-")) this.lossy.add(`a[${k}]`);
          break;
        }
        case "span": {
          const m: Mark = { ...mark };
          const st = styleOf(n.attrs.style ?? "");
          const cls = (n.attrs.class ?? "").split(/\s+/);
          if (cls.includes("prose-brand-color")) m.color = BRAND_COLOR;
          if (st.color) {
            const c = normColor(st.color);
            if (c) m.color = c;
            else this.lossy.add(`span color ${st.color}`);
          }
          const fw = st["font-weight"];
          if (fw && (fw === "bold" || fw === "bolder" || Number(fw) >= 600)) m.b = true;
          if (st["font-style"] === "italic") m.i = true;
          if ((st["text-decoration"] ?? "").includes("underline")) m.u = true;
          for (const k of Object.keys(st)) if (!["color", "font-weight", "font-style", "text-decoration"].includes(k)) this.lossy.add(`span style ${k}`);
          this.inlines(n.children, m, out);
          break;
        }
        case "img":
          this.lossy.add("inline img");
          break;
        default:
          if (BLOCK_TAGS.has(n.tag)) {
            // a block inside an inline run (e.g. a <p> inside a <li>): its text joins the line, after a break
            if (out.length && !isBr(out[out.length - 1])) out.push({ br: true });
            this.inlines(n.children, mark, out);
          } else {
            this.lossy.add(`<${n.tag}>`);
            this.inlines(n.children, mark, out);
          }
      }
    }
  }

  private listItems(list: HNode): ListBlock {
    const items: ListItem[] = [];
    for (const li of list.children) {
      if (typeof li === "string") continue;
      if (li.tag !== "li") {
        this.lossy.add(`<${li.tag}> in list`);
        continue;
      }
      const inl: Inline[] = [];
      const sub: ListBlock[] = [];
      const flow: (HNode | string)[] = [];
      for (const c of li.children) {
        if (typeof c !== "string" && (c.tag === "ul" || c.tag === "ol")) sub.push(this.listItems(c));
        else flow.push(c);
      }
      this.inlines(flow, {}, inl);
      items.push(sub.length ? { c: inl, sub } : { c: inl });
    }
    const start = list.tag === "ol" && list.attrs.start ? parseInt(list.attrs.start, 10) : undefined;
    return { k: "list", ordered: list.tag === "ol", ...(start && start !== 1 ? { start } : {}), items };
  }

  blocks(nodes: (HNode | string)[]): Block[] {
    const out: Block[] = [];
    let loose: Inline[] = [];
    const flush = () => {
      if (loose.length) out.push({ k: "p", c: loose });
      loose = [];
    };
    for (const n of nodes) {
      if (typeof n === "string") {
        loose.push({ t: n });
        continue;
      }
      if (!BLOCK_TAGS.has(n.tag)) {
        this.inlines([n], {}, loose);
        continue;
      }
      flush();
      switch (n.tag) {
        case "p": {
          const c: Inline[] = [];
          this.inlines(n.children, {}, c);
          out.push({ k: "p", c });
          break;
        }
        case "h1":
        case "h2":
        case "h3":
        case "h4":
        case "h5":
        case "h6": {
          const c: Inline[] = [];
          this.inlines(n.children, {}, c);
          out.push({ k: "h", level: Number(n.tag[1]), c });
          break;
        }
        case "ul":
        case "ol":
          out.push(this.listItems(n));
          break;
        case "li":
          // a stray <li> (outside a list): a one-item list
          out.push(this.listItems({ tag: "ul", attrs: {}, children: [n] }));
          break;
        case "blockquote":
          out.push({ k: "quote", c: this.blocks(n.children) });
          break;
        case "hr":
          out.push({ k: "hr" });
          break;
        case "div":
        case "section":
        case "article":
          out.push(...this.blocks(n.children));
          break;
        case "figure": {
          const fig = this.figure(n);
          if (fig) out.push(fig);
          else out.push({ k: "raw", html: serializeNode(n) });
          break;
        }
        case "table": {
          const t = this.table(n);
          out.push(t ?? { k: "raw", html: serializeNode(n) });
          break;
        }
        default:
          out.push({ k: "raw", html: serializeNode(n) });
      }
    }
    flush();
    return out;
  }

  private figure(n: HNode): Block | null {
    let img: HNode | null = null;
    let href: string | undefined;
    let cap: string | undefined;
    const walk = (nodes: (HNode | string)[], inA: string | undefined) => {
      for (const c of nodes) {
        if (typeof c === "string") continue;
        if (c.tag === "img") {
          img = c;
          href = inA;
        } else if (c.tag === "a") walk(c.children, c.attrs.href);
        else if (c.tag === "figcaption") {
          const t: Inline[] = [];
          this.inlines(c.children, {}, t);
          cap = t.map((i) => (isBr(i) ? " " : i.t)).join("").trim();
        } else walk(c.children, inA);
      }
    };
    walk(n.children, undefined);
    const im = img as HNode | null;
    if (!im || !im.attrs.src) return null;
    const w = im.attrs.width ? parseInt(im.attrs.width, 10) : undefined;
    const h = im.attrs.height ? parseInt(im.attrs.height, 10) : undefined;
    return { k: "fig", src: im.attrs.src, alt: im.attrs.alt ?? "", ...(w ? { w } : {}), ...(h ? { h } : {}), ...(href ? { href } : {}), ...(cap ? { cap } : {}) };
  }

  private table(n: HNode): Block | null {
    const rows: Inline[][][] = [];
    let ok = true;
    const walk = (nodes: (HNode | string)[]) => {
      for (const c of nodes) {
        if (typeof c === "string") continue;
        if (c.tag === "tr") {
          const cells: Inline[][] = [];
          for (const cell of c.children) {
            if (typeof cell === "string") continue;
            if (cell.tag !== "td" && cell.tag !== "th") {
              ok = false;
              continue;
            }
            if (cell.attrs.colspan || cell.attrs.rowspan) ok = false;
            const inl: Inline[] = [];
            this.inlines(cell.children, {}, inl);
            cells.push(inl);
          }
          rows.push(cells);
        } else if (["thead", "tbody", "tfoot"].includes(c.tag)) walk(c.children);
        else if (c.tag !== "caption" && c.tag !== "colgroup") ok = false;
      }
    };
    walk(n.children);
    return ok && rows.length ? { k: "table", rows } : null;
  }
}

function serializeNode(n: HNode | string): string {
  if (typeof n === "string") return escapeText(n);
  const attrs = Object.entries(n.attrs)
    .map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
    .join("");
  return VOID.has(n.tag) ? `<${n.tag}${attrs} />` : `<${n.tag}${attrs}>${n.children.map(serializeNode).join("")}</${n.tag}>`;
}

/** The model of a published (or imported) HTML body. `lossy` lists what the model dropped (never silently). */
export function parseHtml(html: string): ParseHtmlResult {
  const r = new Reader();
  const blocks = r.blocks(parseTree(html ?? ""));
  return { blocks, lossy: [...r.lossy] };
}

// ───────────────────────────── model → HTML ─────────────────────────────

function markOpen(m: Mark): { open: string; close: string } {
  let open = "";
  let close = "";
  const wrap = (o: string, c: string) => {
    open += o;
    close = c + close;
  };
  if (m.href) wrap(`<a href="${escapeAttr(m.href)}">`, "</a>");
  if (m.color === BRAND_COLOR) wrap(`<span class="prose-brand-color">`, "</span>");
  else if (m.color) wrap(`<span style="color: ${m.color};">`, "</span>");
  if (m.b) wrap("<strong>", "</strong>");
  if (m.i) wrap("<em>", "</em>");
  if (m.u) wrap("<u>", "</u>");
  if (m.sup) wrap("<sup>", "</sup>");
  if (m.sub) wrap("<sub>", "</sub>");
  return { open, close };
}

export function inlinesToHtml(inl: Inline[]): string {
  let out = "";
  for (const i of inl) {
    if (isBr(i)) out += "<br />";
    else if (i.t) {
      const { open, close } = i.m ? markOpen(i.m) : { open: "", close: "" };
      out += open + escapeText(i.t) + close;
    }
  }
  return out;
}

function listToHtml(l: ListBlock): string {
  const tag = l.ordered ? "ol" : "ul";
  const start = l.ordered && l.start && l.start !== 1 ? ` start="${l.start}"` : "";
  return `<${tag}${start}>${l.items.map((it) => `<li>${inlinesToHtml(it.c)}${(it.sub ?? []).map(listToHtml).join("")}</li>`).join("")}</${tag}>`;
}

export function blocksToHtml(blocks: Block[]): string {
  return blocks
    .map((b): string => {
      switch (b.k) {
        case "h":
          return `<h${b.level}>${inlinesToHtml(b.c)}</h${b.level}>`;
        case "p":
          return `<p>${inlinesToHtml(b.c)}</p>`;
        case "list":
          return listToHtml(b);
        case "quote":
          return `<blockquote>${blocksToHtml(b.c)}</blockquote>`;
        case "hr":
          return "<hr />";
        case "fig": {
          const img = `<img src="${escapeAttr(b.src)}" alt="${escapeAttr(b.alt)}"${b.w ? ` width="${b.w}"` : ""}${b.h ? ` height="${b.h}"` : ""} loading="lazy" />`;
          const link = b.href ? `<a href="${escapeAttr(b.href)}" target="_blank" rel="noopener">${img}</a>` : img;
          return `<figure class="resumo-figure">${link}${b.cap ? `<figcaption class="resumo-figure-hint">${escapeText(b.cap)}</figcaption>` : ""}</figure>`;
        }
        case "table": {
          const row = (cells: Inline[][], tag: "th" | "td") => `<tr>${cells.map((c) => `<${tag}>${inlinesToHtml(c)}</${tag}>`).join("")}</tr>`;
          const [head, ...body] = b.rows;
          return `<table><thead>${row(head, "th")}</thead>${body.length ? `<tbody>${body.map((r) => row(r, "td")).join("")}</tbody>` : ""}</table>`;
        }
        case "raw":
          return b.html;
      }
    })
    .join("");
}

// ───────────────────────────── canonical form ─────────────────────────────

const WS = /[\s  ​﻿]+/g;
const WS_ONLY = /^[\s  ​﻿]*$/;

function sameMark(a: Mark | undefined, b: Mark | undefined): boolean {
  const x = a ?? {};
  const y = b ?? {};
  return !!x.b === !!y.b && !!x.i === !!y.i && !!x.u === !!y.u && !!x.sup === !!y.sup && !!x.sub === !!y.sub && x.color === y.color && x.href === y.href;
}

function cleanMark(m: Mark | undefined): Mark | undefined {
  if (!m) return undefined;
  const out: Mark = {};
  if (m.b) out.b = true;
  if (m.i) out.i = true;
  if (m.u) out.u = true;
  if (m.sup) out.sup = true;
  if (m.sub) out.sub = true;
  if (m.color) out.color = m.color;
  if (m.href) out.href = m.href;
  return Object.keys(out).length ? out : undefined;
}

/**
 * The inlines of one line of content in their canonical form: whitespace collapsed, whitespace at the edge of a marked
 * run moved outside it and left unmarked, adjacent runs with the same marks merged, the spaces around a line break and
 * at the ends dropped, trailing breaks dropped.
 */
export function normInlines(inline: Inline[]): Inline[] {
  // 0. runs with the same marks are one run (Word and HTML split text into runs for reasons that show nothing)
  const inl: Inline[] = [];
  for (const i of inline) {
    const prev = inl[inl.length - 1];
    if (!isBr(i) && prev && !isBr(prev) && sameMark(prev.m, i.m)) inl[inl.length - 1] = { t: prev.t + i.t, ...(prev.m ? { m: prev.m } : {}) };
    else inl.push(i);
  }
  // 1. split edge whitespace out of marked runs
  const parts: Inline[] = [];
  for (const i of inl) {
    if (isBr(i)) {
      parts.push({ br: true });
      continue;
    }
    const text = i.t.replace(/\r\n?/g, "\n").replace(WS, " ");
    if (!text) continue;
    if (WS_ONLY.test(text)) {
      parts.push({ t: " " });
      continue;
    }
    const lead = /^ /.test(text);
    const trail = / $/.test(text);
    const core = text.trim();
    const m = cleanMark(i.m);
    if (lead) parts.push({ t: " " });
    parts.push(m ? { t: core, m } : { t: core });
    if (trail) parts.push({ t: " " });
  }
  // 2. merge neighbours with the same marks, collapse spaces
  const merged: Inline[] = [];
  for (const p of parts) {
    const last = merged[merged.length - 1];
    if (!isBr(p) && last && !isBr(last) && sameMark(last.m, p.m)) last.t += p.t;
    else merged.push(isBr(p) ? p : { ...p, ...(p.m ? { m: { ...p.m } } : {}) });
  }
  for (const m of merged) if (!isBr(m)) m.t = m.t.replace(/ {2,}/g, " ");
  // 3. drop the spaces beside a break and at the ends; drop empties
  const out: Inline[] = [];
  for (let k = 0; k < merged.length; k++) {
    const cur = merged[k];
    if (isBr(cur)) {
      const prev = out[out.length - 1];
      if (prev && !isBr(prev) && !prev.m) prev.t = prev.t.replace(/ +$/, "");
      out.push(cur);
      continue;
    }
    let t = cur.t;
    const prev = out[out.length - 1];
    if (!prev || isBr(prev)) t = t.replace(/^ +/, "");
    if (!t) continue;
    out.push({ ...cur, t });
  }
  // trailing breaks / spaces, and re-merge after removals
  while (out.length && (isBr(out[out.length - 1]) || (!isBr(out[out.length - 1]) && (out[out.length - 1] as { t: string }).t.trim() === ""))) out.pop();
  const last = out[out.length - 1];
  if (last && !isBr(last) && !last.m) last.t = last.t.replace(/ +$/, "");
  const final: Inline[] = [];
  for (const p of out) {
    const l = final[final.length - 1];
    if (!isBr(p) && l && !isBr(l) && sameMark(l.m, p.m)) l.t += p.t;
    else final.push(p);
  }
  return final;
}

export function inlinesAreEmpty(inl: Inline[]): boolean {
  return normInlines(inl).length === 0;
}

function normList(l: ListBlock): ListBlock | null {
  const items: ListItem[] = [];
  for (const it of l.items) {
    const c = normInlines(it.c);
    const sub = (it.sub ?? []).map(normList).filter((x): x is ListBlock => !!x);
    if (!c.length && !sub.length) continue;
    items.push(sub.length ? { c, sub } : { c });
  }
  if (!items.length) return null;
  return { k: "list", ordered: l.ordered, ...(l.ordered && l.start && l.start !== 1 ? { start: l.start } : {}), items };
}

/** A block in canonical form, or null when it is empty (a spacer paragraph, an empty list...). */
export function normBlock(b: Block): Block | null {
  switch (b.k) {
    case "h": {
      const c = normInlines(b.c);
      return c.length ? { k: "h", level: b.level, c } : null;
    }
    case "p": {
      const c = normInlines(b.c);
      return c.length ? { k: "p", c } : null;
    }
    case "list":
      return normList(b);
    case "quote": {
      const c = normBlocks(b.c);
      return c.length ? { k: "quote", c } : null;
    }
    case "hr":
      return b;
    case "fig":
      return { k: "fig", src: b.src, alt: b.alt.trim(), ...(b.href ? { href: b.href } : {}), ...(b.cap ? { cap: b.cap.replace(WS, " ").trim() } : {}) };
    case "table": {
      const rows = b.rows.map((r) => r.map((cell) => normInlines(cell)));
      return rows.some((r) => r.some((cell) => cell.length)) ? { k: "table", rows } : null;
    }
    case "raw":
      return { k: "raw", html: b.html.replace(/\r\n?/g, "\n").replace(/>\s+</g, "><").trim() };
  }
}

export function normBlocks(blocks: Block[]): Block[] {
  return blocks.map(normBlock).filter((x): x is Block => !!x);
}

/** A string that is equal for two bodies with the same content, and only then. */
export function canonicalKey(blocks: Block[]): string {
  return JSON.stringify(normBlocks(blocks));
}

// ───────────────────────────── text ─────────────────────────────

export function inlinesText(inl: Inline[]): string {
  return inl.map((i) => (isBr(i) ? "\n" : i.t)).join("");
}

function listText(l: ListBlock, depth: number): string[] {
  const out: string[] = [];
  l.items.forEach((it, n) => {
    const bullet = l.ordered ? `${(l.start ?? 1) + n}.` : "•";
    out.push(`${"  ".repeat(depth)}${bullet} ${inlinesText(it.c).replace(/\n/g, " ")}`);
    for (const s of it.sub ?? []) out.push(...listText(s, depth + 1));
  });
  return out;
}

/** Plain text lines of a body, for the before/after comparison and the review. */
export function blocksText(blocks: Block[]): string[] {
  const out: string[] = [];
  for (const b of normBlocks(blocks)) {
    switch (b.k) {
      case "h":
        out.push(`${"#".repeat(Math.min(6, b.level))} ${inlinesText(b.c).replace(/\n/g, " ")}`);
        break;
      case "p":
        out.push(...inlinesText(b.c).split("\n"));
        break;
      case "list":
        out.push(...listText(b, 0));
        break;
      case "quote":
        out.push(...blocksText(b.c).map((l) => `> ${l}`));
        break;
      case "hr":
        out.push("───");
        break;
      case "fig":
        out.push(`[figura: ${b.alt || b.src.split("/").pop()}]`);
        break;
      case "table":
        for (const r of b.rows) out.push(`| ${r.map((c) => inlinesText(c).replace(/\n/g, " ")).join(" | ")} |`);
        break;
      case "raw":
        out.push(`[HTML: ${b.html.slice(0, 80)}]`);
        break;
    }
  }
  return out;
}

/** Every figure of the body, in order. */
export function figuresOf(blocks: Block[]): Extract<Block, { k: "fig" }>[] {
  const out: Extract<Block, { k: "fig" }>[] = [];
  for (const b of blocks) {
    if (b.k === "fig") out.push(b);
    else if (b.k === "quote") out.push(...figuresOf(b.c));
  }
  return out;
}

/** Every link target of the body. */
export function linksOf(blocks: Block[]): string[] {
  const out = new Set<string>();
  const inl = (xs: Inline[]) => xs.forEach((i) => !isBr(i) && i.m?.href && out.add(i.m.href));
  const list = (l: ListBlock) => l.items.forEach((it) => (inl(it.c), (it.sub ?? []).forEach(list)));
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.k === "h" || b.k === "p") inl(b.c);
      else if (b.k === "list") list(b);
      else if (b.k === "quote") walk(b.c);
      else if (b.k === "table") b.rows.forEach((r) => r.forEach(inl));
    }
  };
  walk(blocks);
  return [...out];
}

/** The body with every figure source replaced (never mutating the input). */
export function mapFigureSources(blocks: Block[], fn: (fig: Extract<Block, { k: "fig" }>) => Partial<Pick<Extract<Block, { k: "fig" }>, "src" | "href">>): Block[] {
  return blocks.map((b): Block => {
    if (b.k === "fig") return { ...b, ...fn(b) };
    if (b.k === "quote") return { ...b, c: mapFigureSources(b.c, fn) };
    return b;
  });
}
