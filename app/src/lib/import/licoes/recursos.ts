/**
 * The five lesson resources of the import (I2 + I3): what each one is called, which published pages it covers, the
 * rules of its published HTML that are structure rather than content (the Revalida Up separators, the Fórmula spacer
 * paragraph), and how to read its Word template version line.
 */

import { BRAND_COLOR, normBlocks, type Block, type Inline } from "./modelo";

export const LESSON_RESOURCES = ["resumos", "revalida_up", "formula", "paginas_60d", "medvoice"] as const;
export type LessonResource = (typeof LESSON_RESOURCES)[number];

export function isLessonResource(v: unknown): v is LessonResource {
  return typeof v === "string" && (LESSON_RESOURCES as readonly string[]).includes(v);
}

/** Word template: "Modelo MHS-LI · versão 1 · Resumos". The parser reads this line (like MHS-QO of the questions). */
export const LESSON_TEMPLATE_ID = "MHS-LI";
export const LESSON_TEMPLATE_VERSION = 1;

export type ResourceInfo = {
  key: LessonResource;
  /** The name in the Word template line and in the admin ("Resumos"). */
  label: string;
  /** pages.view of the resource's lesson pages; null = not selected by view. */
  view: "resumos" | "revalida-up" | "formula" | null;
  /** topic_content.resource_type linking a topic to the resource's page; null = no links (Fórmula, 60D). */
  linkType: "resumo" | "revalida_up" | "medvoice" | null;
  /** A page of this resource holds exactly ONE lesson (title "<Topic> <suffix>"); MedVoice pages hold one per topic. */
  oneLessonPerPage: boolean;
  /** Suffixes of the page / lesson title that name the resource, removed to get the subject ("Asma Resumos" → "Asma"). */
  titleSuffixes: string[];
  /** Pages of this resource also appear in the MedHelp 60D (complete and independent). */
  appearsIn60d: boolean;
  /** Takes an audio file per lesson. */
  audio: boolean;
  /** Takes figures (a lesson of this resource may carry pictures). */
  figures: boolean;
  /** File name stems of the downloadable templates. */
  fileStem: string;
};

export const RESOURCES: Record<LessonResource, ResourceInfo> = {
  resumos: {
    key: "resumos",
    label: "Resumos",
    view: "resumos",
    linkType: "resumo",
    oneLessonPerPage: true,
    titleSuffixes: ["resumos", "resumo"],
    appearsIn60d: false,
    audio: false,
    figures: true,
    fileStem: "resumos",
  },
  revalida_up: {
    key: "revalida_up",
    label: "Revalida Up",
    view: "revalida-up",
    linkType: "revalida_up",
    oneLessonPerPage: true,
    titleSuffixes: ["revalida up", "revalida-up"],
    appearsIn60d: false,
    audio: false,
    figures: false,
    fileStem: "revalida-up",
  },
  formula: {
    key: "formula",
    label: "Fórmula MedHelp",
    view: "formula",
    linkType: null,
    oneLessonPerPage: true,
    titleSuffixes: ["formula medhelp", "formula"],
    appearsIn60d: true,
    audio: false,
    figures: false,
    fileStem: "formula-medhelp",
  },
  paginas_60d: {
    key: "paginas_60d",
    label: "Páginas de texto do MedHelp 60D",
    view: null,
    linkType: null,
    oneLessonPerPage: false,
    titleSuffixes: [],
    appearsIn60d: true,
    audio: false,
    figures: false,
    fileStem: "paginas-60d",
  },
  medvoice: {
    key: "medvoice",
    label: "MedVoice",
    view: null,
    linkType: "medvoice",
    oneLessonPerPage: false,
    titleSuffixes: ["medvoice"],
    appearsIn60d: false,
    audio: true,
    figures: false,
    fileStem: "medvoice",
  },
};

export function resourceFromLabel(raw: string): LessonResource | null {
  const n = raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (n === "resumos") return "resumos";
  if (n === "revalida up") return "revalida_up";
  if (n === "formula medhelp" || n === "formula") return "formula";
  if (n.startsWith("paginas") && n.includes("60d")) return "paginas_60d";
  if (n === "medvoice") return "medvoice";
  return null;
}

// ───────────────────────────── structure that is not content ─────────────────────────────

function blockText(b: Block): string {
  if (b.k === "p" || b.k === "h") return b.c.map((i) => ("t" in i ? i.t : " ")).join("");
  return "";
}

/**
 * Revalida Up: the horizontal rules between the insights are derived (one before every ③-style heading but the first),
 * not typed by the author: they are dropped to compare and written back when the HTML is built.
 */
export function stripStructure(blocks: Block[], resource: LessonResource): Block[] {
  if (resource === "revalida_up") return blocks.filter((b) => b.k !== "hr");
  return blocks;
}

/** The HTML structure the site renders for the resource (separators, spacer paragraph), added to a new body. */
export function decorate(blocks: Block[], resource: LessonResource): Block[] {
  const clean = normBlocks(stripStructure(blocks, resource));
  if (resource === "revalida_up") {
    const out: Block[] = [];
    let seenH3 = false;
    for (const b of clean) {
      if (b.k === "h" && b.level === 3) {
        if (seenH3) out.push({ k: "hr" });
        seenH3 = true;
      }
      out.push(b);
    }
    return out;
  }
  if (resource === "formula") {
    // <h2>Tema</h2> <p>TÍTULO<br />Fórmula MedHelp – Decisão Treinada | …</p> <p>&nbsp;</p> …
    const [first, second, ...rest] = clean;
    if (first?.k === "h" && first.level === 2 && second?.k === "p" && /f[óo]rmula medhelp/i.test(blockText(second))) {
      return [first, second, { k: "p", c: [{ t: " " }] }, ...rest];
    }
  }
  return clean;
}

/** "PADRÃO DE PROVA" paragraph → the blockquote the site renders (label in bold). */
export function padraoDeProva(inl: Inline[]): Block | null {
  const text = inl.map((i) => ("t" in i ? i.t : " ")).join("");
  const m = /^\s*(PADR[ÃA]O DE PROVA)\s*:?\s*/i.exec(text);
  if (!m) return null;
  // the label (and its colon) bold; the rest as the author formatted it
  const label = { t: "PADRÃO DE PROVA:", m: { b: true as const } };
  const out: Inline[] = [label, { t: " " }];
  let skip = m[0].length;
  for (const i of inl) {
    if (!("t" in i)) {
      if (skip <= 0) out.push(i);
      continue;
    }
    if (skip >= i.t.length) {
      skip -= i.t.length;
      continue;
    }
    out.push(skip > 0 ? { ...i, t: i.t.slice(skip) } : i);
    skip = 0;
  }
  return { k: "quote", c: [{ k: "p", c: out }] };
}

export { BRAND_COLOR };
