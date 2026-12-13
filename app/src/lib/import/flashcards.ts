// Importação I5 — Flashcards, from a Word file (Karina 2026-12-13, items 5 and 6). Same pipeline as the other
// resources: the file is read in the browser, this parser turns it into plain JSON, the server validates that JSON
// again and BUILDS every card's HTML itself (`buildFcCard`), compares it with the published deck and writes a page
// DRAFT. Nothing here publishes.
//
// Template "MHS-FC" (version 1) is the layout Karina's real Flashcards documents already have (her 22/09/2026
// delivery: one .docx per topic, 195 files), which the parser reads as it is:
//
//   ===FILE: abscesso-pulmonar.md===                       (optional; one per topic when the files were joined)
//   specialty: pneumologia subject: Abscesso Pulmonar      (the specialty's slug or name, then the topic = the group)
//   Card 1
//   <the question: one paragraph>
//   <empty paragraph>
//   <the answer: one paragraph>
//   Card 2
//   ...
//
// A card may also use the labels "Pergunta:" / "Resposta:" (the old delivery) and "Dica:" (the card's tip); with
// labels a part may span several paragraphs. Several topics in one file = a batch; the template line
// "Modelo MHS-FC · versão 1" at the top is optional. Rules (Karina's list): text word for word; formatting kept when
// the platform can show it (bold, italic, underline, superscript, subscript), otherwise "precisa de conferência"
// naming the card; nothing unrecognised is dropped silently (it is listed); "Referências" and internal sections
// are ignored and listed; the identity of a card is topic -> group -> card by its question.

import type { DocxBlock, DocxDocument, DocxParagraph } from "./docx-reader";
import { SOFT_UNSUPPORTED_KINDS } from "./docx-reader";
import { esc, internalSectionKind, norm, richLines, segsHtml, snip, type ImportIssue, type Seg } from "./questoes-oficiais";

export type { ImportIssue, Seg } from "./questoes-oficiais";

export const FC_TEMPLATE_ID = "MHS-FC";
export const FC_TEMPLATE_VERSION = 1;
export const FC_SUPPORTED_TEMPLATE_VERSIONS: readonly number[] = [1];

/** A batch of the whole base fits (Karina's 22/09 delivery has 5,385 cards). */
export const MAX_FC_CARDS = 6000;
const MAX_FRONT = 1_000;
const MAX_BACK = 3_000;
const MAX_TIP = 1_000;
const MAX_SEGS = 200;
const MAX_NAME = 160;

export type ParsedFcCard = {
  /** Order of the card in the file, from 1. */
  seq: number;
  /** "===FILE: x===" the card came under (null when the file has none). */
  file: string | null;
  /** The specialty as written ("pneumologia" or "Pneumologia"). */
  specialty: string;
  /** The topic as written: the Flashcards group. */
  subject: string;
  /** The N of "Card N" (information only: the order is the order of the file). */
  number: number | null;
  front: Seg[];
  back: Seg[];
  tip: Seg[] | null;
  /** Index of the card's heading among the document's blocks (for the message). */
  blockIndex: number;
  issues: ImportIssue[];
};

export type FcFileTopic = { file: string | null; specialty: string; subject: string; cards: number };
export type FcIgnored = { index: number; kind: "referencias" | "interno" | "fora_de_card" | "titulo"; text: string };

export type FcParsedFile = {
  templateId: string | null;
  templateVersion: number | null;
  cards: ParsedFcCard[];
  topics: FcFileTopic[];
  ignored: FcIgnored[];
  fileIssues: ImportIssue[];
};

export type BuiltFc = { front: string; back: string; tip: string | null };

// ───────────────────────────── issue catalogue ─────────────────────────────

export type FcSeverity = "erro" | "conferencia" | "info";

/** Parser and builder codes (the analysis adds its own in analise-flashcards.ts). */
export const FC_ISSUE_SEVERITY = {
  // file
  NO_CARDS: "erro",
  TRACKED_CHANGES: "erro",
  TEMPLATE_VERSION_UNKNOWN: "conferencia",
  TOO_MANY_CARDS: "erro",
  UNSUPPORTED_OBJECT: "conferencia",
  // topic
  TOPIC_MISSING: "erro",
  SUBJECT_MISSING: "erro",
  // card
  FRONT_EMPTY: "erro",
  BACK_EMPTY: "erro",
  CARD_TOO_FEW_PARAGRAPHS: "erro",
  CARD_TOO_MANY_PARAGRAPHS: "erro",
  CARD_TEXT_BEFORE_LABEL: "erro",
  TABLE_IN_CARD: "erro",
  HTML_LIKE_TEXT: "erro",
  TEXT_TOO_LONG: "erro",
  TEXT_INVALID: "erro",
  PLACEHOLDER_LEFT: "erro",
  IMAGE_NOT_IMPORTED: "conferencia",
  AUTO_LIST: "conferencia",
  DUPLICATE_IN_FILE: "erro",
  CARD_NUMBER_REPEATED: "info",
  WHOLE_BOLD_NOT_REPRODUCED: "info",
  MULTI_PARAGRAPH_JOINED: "info",
  LABEL_READ: "info",
} as const;
export type FcIssueCode = keyof typeof FC_ISSUE_SEVERITY;

// ───────────────────────────── patterns ─────────────────────────────

const TEMPLATE_LINE = /Modelo\s+(MHS-[A-Z0-9-]+)\s*[·|,\-–—]\s*vers[ãa]o\s+(\d+)/i;
const FILE_LINE = /^=+\s*FILE\s*:\s*(.+?)\s*=+$/i;
const SPECIALTY_KEY = "(?:specialty|especialidade)";
const SUBJECT_KEY = "(?:subject|tema|assunto|t[óo]pico)";
const TOPIC_LINE = new RegExp(`^${SPECIALTY_KEY}\\s*[:=]\\s*(.+?)\\s+${SUBJECT_KEY}\\s*[:=]\\s*(.+)$`, "i");
const SPECIALTY_ONLY = new RegExp(`^${SPECIALTY_KEY}\\s*[:=]\\s*(.+)$`, "i");
const SUBJECT_ONLY = new RegExp(`^${SUBJECT_KEY}\\s*[:=]\\s*(.+)$`, "i");
const CARD_LINE = /^(?:card|cart[ãa]o|flashcard)\s*(?:n[ºo°.]*\s*)?(\d{1,4})\s*[:.\-–—]?$/i;
const FRONT_LABEL = /^(?:pergunta|frente)\s*[:：]\s*/i;
const BACK_LABEL = /^(?:resposta|verso)\s*[:：]\s*/i;
const TIP_LABEL = /^dica(?:\s+de\s+memoriza[çc][ãa]o)?\s*[:：]\s*/i;
/** A paragraph that is only a "[text in brackets]": the blank model's placeholder, never real content. */
const PLACEHOLDER = /^\s*\[[^\]]*\]\s*$/;
const TAG_LIKE = /<\/?[a-z][a-z0-9]*[\s>/]|<!--|<\?/i;

/** Control characters other than newline are never part of a card. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const isBlank = (p: DocxParagraph) => p.text.trim() === "" && p.images.length === 0;

type PartKey = "front" | "back" | "tip";
type RawPart = { paragraphs: { p: DocxParagraph; from: number }[] };

function segsOf(p: DocxParagraph, from: number): Seg[] {
  const rest = p.text.slice(from).trim();
  const lines = richLines(p.runs, rest, from);
  if (!lines) return rest ? [{ t: rest }] : [];
  const out: Seg[] = [];
  lines.forEach((l, i) => {
    if (i > 0) out.push({ t: "\n" });
    out.push(...l);
  });
  return out;
}

/** True when every piece with text is bold: a Word style, not an emphasis (same rule as the simulados). */
function wholeBold(segs: Seg[]): boolean {
  const withText = segs.filter((s) => s.t.trim() !== "");
  return withText.length > 0 && withText.every((s) => s.b);
}
function unbold(segs: Seg[]): Seg[] {
  return segs.map((s) => {
    const { b: _b, ...rest } = s;
    return rest;
  });
}

function joinParts(parts: Seg[][]): Seg[] {
  const out: Seg[] = [];
  parts.forEach((p, i) => {
    if (i > 0) out.push({ t: "\n" });
    out.push(...p);
  });
  return out;
}

/** The parsed file. Never throws on a strange file: it lists what it could not read. */
export function parseFlashcards(doc: DocxDocument): FcParsedFile {
  const fileIssues: ImportIssue[] = [];
  const ignored: FcIgnored[] = [];
  const topics: FcFileTopic[] = [];
  const cards: ParsedFcCard[] = [];
  let templateId: string | null = null;
  let templateVersion: number | null = null;

  if (doc.trackedChanges > 0) fileIssues.push({ code: "TRACKED_CHANGES", params: { count: doc.trackedChanges } });

  let file: string | null = null;
  let specialty: string | null = null;
  let subject: string | null = null;
  let pendingSpecialty: string | null = null;
  let topic: FcFileTopic | null = null;
  let internal = false;
  let cur: { seq: number; number: number; blockIndex: number; parts: { key: PartKey | null; paras: { p: DocxParagraph; from: number }[] }[]; tables: number; images: number; autoList: boolean; objects: string[] } | null = null;
  const numbersSeen = new Map<string, Set<number>>();

  const unsupportedByIndex = new Map<number, string[]>();
  for (const u of doc.unsupported) {
    if (SOFT_UNSUPPORTED_KINDS.includes(u.what)) continue;
    unsupportedByIndex.set(u.index, [...(unsupportedByIndex.get(u.index) ?? []), u.what]);
  }

  const finish = () => {
    if (!cur) return;
    const c = cur;
    cur = null;
    const issues: ImportIssue[] = [];
    const subj = subject;
    const spec = specialty;
    if (!spec || !subj) issues.push({ code: !spec ? "TOPIC_MISSING" : "SUBJECT_MISSING" });
    // 1. which paragraphs are the question, the answer, the tip
    const nonEmpty = c.parts.flatMap((x) => x.paras.map((q) => ({ key: x.key, ...q }))).filter((q) => q.p.text.trim() !== "" || q.p.images.length > 0);
    const labelled = c.parts.some((x) => x.key !== null);
    const raw: Record<PartKey, { p: DocxParagraph; from: number }[]> = { front: [], back: [], tip: [] };
    if (labelled) {
      // text before the first label has no place: the card needs the labels fixed
      if (c.parts.some((x) => x.key === null && x.paras.some((q) => q.p.text.trim() !== ""))) issues.push({ code: "CARD_TEXT_BEFORE_LABEL", params: { number: c.number } });
      for (const x of c.parts) if (x.key) raw[x.key].push(...x.paras);
      issues.push({ code: "LABEL_READ", params: { number: c.number } });
    } else {
      const texts = nonEmpty.filter((q) => q.p.text.trim() !== "");
      if (texts.length === 2) {
        raw.front = [texts[0]];
        raw.back = [texts[1]];
      } else {
        issues.push({ code: texts.length < 2 ? "CARD_TOO_FEW_PARAGRAPHS" : "CARD_TOO_MANY_PARAGRAPHS", params: { paragraphs: texts.length, number: c.number } });
        if (texts[0]) raw.front = [texts[0]];
        if (texts[1]) raw.back = texts.slice(1);
      }
    }
    const build = (key: PartKey): Seg[] => {
      const parts = raw[key].filter((q) => q.p.text.slice(q.from).trim() !== "").map((q) => segsOf(q.p, q.from));
      if (parts.length > 1) issues.push({ code: "MULTI_PARAGRAPH_JOINED", params: { where: key, count: parts.length, number: c.number } });
      let segs = joinParts(parts);
      if (wholeBold(segs)) {
        segs = unbold(segs);
        issues.push({ code: "WHOLE_BOLD_NOT_REPRODUCED", params: { where: key, number: c.number } });
      }
      return segs;
    };
    const front = build("front");
    const back = build("back");
    const tipSegs = build("tip");
    for (const [k, segs] of [["front", front], ["back", back], ["tip", tipSegs]] as [PartKey, Seg[]][]) {
      if (segs.length && PLACEHOLDER.test(segs.map((x) => x.t).join(""))) issues.push({ code: "PLACEHOLDER_LEFT", params: { where: k, number: c.number } });
    }
    if ((spec && /\[[^\]]*\]/.test(spec)) || (subj && /\[[^\]]*\]/.test(subj))) issues.push({ code: "PLACEHOLDER_LEFT", params: { where: "topic", number: c.number } });
    if (front.length === 0) issues.push({ code: "FRONT_EMPTY", params: { number: c.number } });
    if (back.length === 0) issues.push({ code: "BACK_EMPTY", params: { number: c.number } });
    if (c.tables > 0) issues.push({ code: "TABLE_IN_CARD", params: { number: c.number, count: c.tables } });
    if (c.images > 0) issues.push({ code: "IMAGE_NOT_IMPORTED", params: { number: c.number, count: c.images } });
    if (c.autoList) issues.push({ code: "AUTO_LIST", params: { number: c.number } });
    for (const o of c.objects) issues.push({ code: "UNSUPPORTED_OBJECT", params: { what: o, number: c.number } });
    const key = `${norm(spec ?? "")}|${norm(subj ?? "")}`;
    const set = numbersSeen.get(key) ?? new Set<number>();
    if (set.has(c.number)) issues.push({ code: "CARD_NUMBER_REPEATED", params: { number: c.number } });
    set.add(c.number);
    numbersSeen.set(key, set);
    if (topic) topic.cards += 1;
    cards.push({
      seq: c.seq,
      file,
      specialty: spec ?? "",
      subject: subj ?? "",
      number: c.number,
      front,
      back,
      tip: tipSegs.length ? tipSegs : null,
      blockIndex: c.blockIndex,
      issues,
    });
  };

  const openTopic = (spec: string, subj: string) => {
    finish();
    specialty = spec.trim();
    subject = subj.trim();
    pendingSpecialty = null;
    topic = { file, specialty, subject, cards: 0 };
    topics.push(topic);
    internal = false;
  };

  doc.blocks.forEach((b: DocxBlock, bi) => {
    if (b.kind === "table") {
      if (cur) cur.tables += 1;
      else ignored.push({ index: bi, kind: "fora_de_card", text: "table" });
      return;
    }
    const text = b.text.trim();
    if (!templateId) {
      const t = TEMPLATE_LINE.exec(text);
      if (t) {
        templateId = t[1].toUpperCase();
        templateVersion = Number(t[2]);
        return;
      }
    }
    if (text === "" && b.images.length === 0) {
      cur?.parts[cur.parts.length - 1].paras.push({ p: b, from: 0 });
      return;
    }
    const f = FILE_LINE.exec(text);
    if (f) {
      finish();
      file = f[1].trim().slice(0, MAX_NAME);
      specialty = null;
      subject = null;
      topic = null;
      pendingSpecialty = null;
      internal = false;
      return;
    }
    const tl = TOPIC_LINE.exec(text);
    if (tl) {
      openTopic(tl[1], tl[2]);
      return;
    }
    const so = SPECIALTY_ONLY.exec(text);
    if (so && !SUBJECT_ONLY.test(text)) {
      finish();
      pendingSpecialty = so[1].trim();
      internal = false;
      return;
    }
    const sj = SUBJECT_ONLY.exec(text);
    if (sj && (pendingSpecialty || (!cur && specialty))) {
      openTopic(pendingSpecialty ?? specialty ?? "", sj[1]);
      return;
    }
    const cm = CARD_LINE.exec(text);
    if (cm) {
      finish();
      internal = false;
      cur = { seq: cards.length + 1, number: Number(cm[1]), blockIndex: bi, parts: [{ key: null, paras: [] }], tables: 0, images: 0, autoList: false, objects: [] };
      return;
    }
    // an internal section ("Referências", "Observações internas"): ignored up to the next card / topic / file
    const sec = internalSectionKind(text);
    if (sec) {
      finish(); // the card ends here; what follows belongs to nobody until the next heading
      internal = true;
      ignored.push({ index: bi, kind: sec.kind, text: snip(text, 120) });
      return;
    }
    if (internal) {
      ignored.push({ index: bi, kind: "referencias", text: snip(text, 120) });
      return;
    }
    if (!cur) {
      // a title, an instruction, a note before the first card: ignored, listed
      ignored.push({ index: bi, kind: cards.length === 0 && !topic ? "titulo" : "fora_de_card", text: snip(text, 120) });
      return;
    }
    // text of the current card
    for (const w of unsupportedByIndex.get(b.index) ?? []) if (!cur.objects.includes(w)) cur.objects.push(w);
    if (b.images.length) cur.images += b.images.length;
    if (b.numbered) cur.autoList = true;
    let key: PartKey | null = null;
    let from = 0;
    for (const [re, k] of [[FRONT_LABEL, "front"], [BACK_LABEL, "back"], [TIP_LABEL, "tip"]] as [RegExp, PartKey][]) {
      const m = re.exec(b.text.trimStart());
      if (m) {
        key = k;
        from = b.text.length - b.text.trimStart().length + m[0].length;
        break;
      }
    }
    if (key) cur.parts.push({ key, paras: [{ p: b, from }] });
    else cur.parts[cur.parts.length - 1].paras.push({ p: b, from: 0 });
  });
  finish();

  if (cards.length === 0) fileIssues.push({ code: "NO_CARDS" });
  if (cards.length > MAX_FC_CARDS) fileIssues.push({ code: "TOO_MANY_CARDS", params: { count: cards.length, max: MAX_FC_CARDS } });
  if (templateId && templateId !== FC_TEMPLATE_ID) fileIssues.push({ code: "TEMPLATE_VERSION_UNKNOWN", params: { id: templateId, version: templateVersion ?? 0 } });
  else if (templateVersion != null && !FC_SUPPORTED_TEMPLATE_VERSIONS.includes(templateVersion)) fileIssues.push({ code: "TEMPLATE_VERSION_UNKNOWN", params: { id: templateId ?? FC_TEMPLATE_ID, version: templateVersion } });
  return { templateId, templateVersion, cards, topics, ignored, fileIssues };
}

// ───────────────────────────── server side: validate and build ─────────────────────────────

const FLAG_KEYS = ["b", "i", "u", "sup", "sub"] as const;

function cleanSegs(v: unknown, max: number): Seg[] | null {
  if (!Array.isArray(v) || v.length > MAX_SEGS) return null;
  const out: Seg[] = [];
  let len = 0;
  for (const s of v) {
    if (!s || typeof s !== "object" || typeof (s as Seg).t !== "string") return null;
    const t = (s as Seg).t;
    len += t.length;
    if (len > max * 2) return null;
    const seg: Seg = { t };
    for (const k of FLAG_KEYS) if ((s as Seg)[k] === true) seg[k] = true;
    out.push(seg);
  }
  return out;
}

export function segsText(segs: Seg[]): string {
  return segs.map((s) => s.t).join("");
}

/** Normalises what the browser sent; null when the shape is not one the parser produces. */
export function validateFcCard(input: unknown): { errors: ImportIssue[]; value: ParsedFcCard | null } {
  const errors: ImportIssue[] = [];
  const q = input as Partial<ParsedFcCard> | null;
  if (!q || typeof q !== "object") return { errors: [{ code: "TEXT_INVALID" }], value: null };
  if (!Number.isInteger(q.seq) || (q.seq as number) < 1) return { errors: [{ code: "TEXT_INVALID" }], value: null };
  const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max && !CONTROL.test(v) ? v.replace(/\s+/g, " ").trim() : null);
  const specialty = str(q.specialty, MAX_NAME);
  const subject = str(q.subject, MAX_NAME);
  const file = q.file == null ? null : str(q.file, MAX_NAME);
  if (specialty == null || subject == null || (q.file != null && file == null)) return { errors: [{ code: "TEXT_INVALID" }], value: null };
  const front = cleanSegs(q.front, MAX_FRONT);
  const back = cleanSegs(q.back, MAX_BACK);
  const tip = q.tip == null ? null : cleanSegs(q.tip, MAX_TIP);
  if (!front || !back || (q.tip != null && !tip)) return { errors: [{ code: "TEXT_INVALID" }], value: null };
  const issues: ImportIssue[] = [];
  if (Array.isArray(q.issues)) {
    for (const i of q.issues) {
      if (i && typeof i.code === "string" && i.code in FC_ISSUE_SEVERITY) {
        const params: Record<string, string | number> = {};
        for (const [k, v] of Object.entries(i.params ?? {})) if (typeof v === "string" || typeof v === "number") params[k] = typeof v === "string" ? v.slice(0, 200) : v;
        issues.push({ code: i.code, ...(Object.keys(params).length ? { params } : {}) });
      }
    }
  }
  return {
    errors,
    value: {
      seq: q.seq as number,
      file,
      specialty,
      subject,
      number: Number.isInteger(q.number) ? (q.number as number) : null,
      front,
      back,
      tip: tip && tip.length ? tip : null,
      blockIndex: Number.isInteger(q.blockIndex) ? (q.blockIndex as number) : 0,
      issues,
    },
  };
}

const htmlOf = (segs: Seg[]) => segsHtml(segs);

/** The card as it is stored: every part's HTML, built on the server. Errors name what stops the card. */
export function buildFcCard(q: ParsedFcCard): { ok: true; built: BuiltFc } | { ok: false; errors: ImportIssue[] } {
  const errors: ImportIssue[] = [];
  const parts: [string, Seg[] | null, number][] = [
    ["front", q.front, MAX_FRONT],
    ["back", q.back, MAX_BACK],
    ["tip", q.tip, MAX_TIP],
  ];
  for (const [k, s, max] of parts) {
    if (!s) continue;
    const t = segsText(s);
    if (k !== "tip" && t.trim() === "") errors.push({ code: k === "front" ? "FRONT_EMPTY" : "BACK_EMPTY", params: { number: q.number ?? 0 } });
    if (t.length > max) errors.push({ code: "TEXT_TOO_LONG", params: { where: k, max, number: q.number ?? 0 } });
    if (t.trim() && PLACEHOLDER.test(t)) errors.push({ code: "PLACEHOLDER_LEFT", params: { where: k, number: q.number ?? 0 } });
    if (TAG_LIKE.test(t)) errors.push({ code: "HTML_LIKE_TEXT", params: { where: k, number: q.number ?? 0 } });
    if (CONTROL.test(t)) errors.push({ code: "TEXT_INVALID", params: { where: k } });
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, built: { front: htmlOf(q.front), back: htmlOf(q.back), tip: q.tip ? htmlOf(q.tip) : null } };
}

/** The plain text of a card's stored HTML, for comparison: a lone <p> wrapper, tags and entities out. */
export function fcPlain(html: string | null | undefined): string {
  let s = (html ?? "").trim();
  const wrapped = /^<p>([\s\S]*)<\/p>$/i.exec(s);
  if (wrapped && !/<\/?p[\s>]/i.test(wrapped[1])) s = wrapped[1];
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/?(?:strong|em|u|sup|sub|b|i)>/gi, "");
  s = s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;|&#34;|&#x22;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
  return s.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** Same published value: the plain text AND the formats (a lone <p> wrapper does not count as a difference). */
export function fcSame(live: string | null | undefined, built: string | null | undefined): boolean {
  if (fcPlain(live) !== fcPlain(built)) return false;
  return fmtSignature(live) === fmtSignature(built);
}

function fmtSignature(html: string | null | undefined): string {
  return ((html ?? "").match(/<\/?(?:strong|em|u|sup|sub|b|i|br)\s*\/?>/gi) ?? []).map((t) => t.toLowerCase().replace(/\s/g, "").replace("<b>", "<strong>").replace("</b>", "</strong>").replace("<i>", "<em>").replace("</i>", "</em>")).join("");
}

export { esc };
