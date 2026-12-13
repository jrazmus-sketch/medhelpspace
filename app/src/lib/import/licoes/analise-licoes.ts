/**
 * Lesson import (I2 + I3): the analysis. Pure: it takes the parsed file and a snapshot of the registrations (pages,
 * topics, links, the lessons of the candidate pages, what the server found about pictures and audio) and says, for
 * each lesson of the file, where it goes and what would change.
 *
 * Identification (Karina's plan): topic → the resource's page for the topic → lesson by title. Never by position in the
 * document. The strategies below name candidate pages independently (explicit slug, explicit "Página:", the topic of
 * the ficha, the title); one candidate agreed on by all of them is the destination, anything else is shown to the admin
 * to choose — a changed title is never a new item and an ambiguity is never decided by the program.
 */

import { classificationLine, normName, resolveTopic, type TopicRow } from "../analise-questoes";
import { MAX_QUESTION_IMAGE_BYTES } from "@/lib/content-drafts/draft-question-images-shared";
import { blocksText, canonicalKey, figuresOf, parseHtml, FIGURE_HINT, type Block } from "./modelo";
import { RESOURCES, decorate, stripStructure, type LessonResource } from "./recursos";
import { LESSON_RISK_CODES, severityOf } from "./tipos";
import type { AudioReview, Candidate, FigureReview, ImportIssue, ItemAnalysis, ItemStatus, LessonChoice, LessonFileInput, PageRef, ParsedLesson } from "./tipos";

// ───────────────────────────── registrations ─────────────────────────────

export type RegLesson = { id: number; title: string; bodyHtml: string; audioUrl: string | null; position: number };

export type RegPage = {
  id: number;
  slug: string;
  title: string;
  status: string;
  type: string;
  /** isDraftEligible and not an archive page. */
  eligible: boolean;
  hasDraft: boolean;
  /** The page also appears in the MedHelp 60D (module 60D, or an item of an edition). */
  in60d: boolean;
  specialty: string | null;
  area: string | null;
  lessons: RegLesson[];
  /** False when the lessons of the page were not read (a page only named as a candidate). */
  lessonsLoaded: boolean;
};

export type TopicLink = { pageId: number; lessonId: number | null };

export type Registry = {
  pages: RegPage[];
  topics: TopicRow[];
  /** topic id → the resource's pages (and lessons) linked to it (topic_content). */
  links: Map<number, TopicLink[]>;
};

export type ImagePx = { hash: string; width: number; height: number };

export type AnalysisInput = {
  file: LessonFileInput;
  registry: Registry;
  choices: Map<number, LessonChoice>;
  /** sha256 of a picture of the file → its decoded pixels (null = could not be read). */
  docImages: Map<string, ImagePx | null>;
  /** published figure address → its decoded pixels (null = could not be read). */
  publishedImages: Map<string, ImagePx | null>;
  /** `${lessonId}:${sha256 of the file's audio}` → true when the published audio is byte-identical; null = not checked. */
  audioSame: Map<string, boolean | null>;
};

// ───────────────────────────── helpers ─────────────────────────────

function issue(code: string, params?: Record<string, string | number>): ImportIssue {
  return params ? { code, params } : { code };
}

const INSTANCE_BLOCKING = new Set([
  ...LESSON_RISK_CODES,
  "AMBIGUOUS",
  "CHOOSE_DESTINATION",
  "PAGE_HAS_DRAFT",
  "AUDIO_MISSING_FILE",
  "AUDIO_NOT_MP3",
  "NEW_LESSON_NEEDS_AUDIO",
  "TITLE_NEEDED",
  "EMPTY_BODY",
  "PUBLISHED_HTML_LOSSY",
  "TITLE_AMBIGUOUS",
  "LESSON_TITLE_MISMATCH",
  "IMAGE_UNREADABLE",
  "IMAGE_TOO_LARGE",
  "IMAGE_TYPE",
  "CLASSIFICATION_PARTS",
]);

export function stripSuffix(name: string, suffixes: string[]): string {
  let n = normName(name);
  for (const s of suffixes) {
    const ns = normName(s);
    if (n.endsWith(` ${ns}`)) {
      n = n.slice(0, -(ns.length + 1)).trim();
      break;
    }
  }
  return n;
}

function pageRef(p: RegPage): PageRef {
  return { id: p.id, title: p.title, slug: p.slug, status: p.status, eligible: p.eligible, hasDraft: p.hasDraft, in60d: p.in60d, where: [p.area, p.specialty].filter(Boolean).join(" · ") || null };
}

/** "avc-hemorragico_M.mp3" and ".../avc-hemorragico-m.mp3" → "avc-hemorragico". */
export function audioStem(nameOrUrl: string | null | undefined): string {
  if (!nameOrUrl) return "";
  const base = nameOrUrl.split(/[\\/]/).pop()!.split("?")[0].replace(/\.[a-z0-9]{2,4}$/i, "");
  return normName(base.replace(/[-_ ]m$/i, ""));
}

// ───────────────────────────── destination ─────────────────────────────

type Dest = {
  page: RegPage | null;
  /** undefined = not decided; null = a NEW lesson on the page. */
  lesson: RegLesson | null | undefined;
  matchedBy: string;
  candidates: Candidate[];
  issues: ImportIssue[];
};

function candidateOf(p: RegPage, reason: string, lesson?: RegLesson | null): Candidate {
  return { pageId: p.id, pageTitle: p.title, pageSlug: p.slug, lessonId: lesson?.id ?? null, lessonTitle: lesson?.title ?? null, where: [p.area, p.specialty].filter(Boolean).join(" · ") || null, reason };
}

function subjectsOf(item: ParsedLesson, suffixes: string[]): string[] {
  const out = new Set<string>();
  const add = (s: string | null | undefined) => {
    if (s && s.trim()) out.add(stripSuffix(s, suffixes));
  };
  add(item.classification?.topic);
  add(item.pageName);
  add(item.title);
  out.delete("");
  return [...out];
}

function findPageDestination(item: ParsedLesson, input: AnalysisInput, choice: LessonChoice | undefined): Dest {
  const { resource } = input.file;
  const info = RESOURCES[resource];
  const reg = input.registry;
  const byId = new Map(reg.pages.map((p) => [p.id, p]));
  const issues: ImportIssue[] = [];

  if (choice?.pageId && byId.has(choice.pageId)) {
    const page = byId.get(choice.pageId)!;
    return { page, lesson: undefined, matchedBy: "choice", candidates: [], issues };
  }

  const strategies = new Map<string, Map<number, string>>(); // strategy → pageId → reason
  const put = (strategy: string, p: RegPage) => {
    if (!strategies.has(strategy)) strategies.set(strategy, new Map());
    strategies.get(strategy)!.set(p.id, strategy);
  };

  if (item.slug) for (const p of reg.pages) if (p.slug.toLowerCase() === item.slug.toLowerCase()) put("slug", p);
  if (item.pageName) {
    const n = normName(item.pageName);
    const stem = stripSuffix(item.pageName, info.titleSuffixes);
    for (const p of reg.pages) if (normName(p.title) === n || (info.titleSuffixes.length && stripSuffix(p.title, info.titleSuffixes) === stem && normName(p.title) !== "")) put("page", p);
  }
  let topicsFound: TopicRow[] = [];
  if (item.classification?.topic) {
    topicsFound = resolveTopic(item.classification, reg.topics);
    for (const t of topicsFound) {
      for (const link of reg.links.get(t.id) ?? []) {
        const p = byId.get(link.pageId);
        if (p) put("topic", p);
      }
    }
    if (info.linkType === null && info.oneLessonPerPage && topicsFound.length) {
      // Fórmula has no topic links: its page is the one named "<Topic> Fórmula"
      const names = new Set(topicsFound.map((t) => normName(t.name)));
      for (const p of reg.pages) if (names.has(stripSuffix(p.title, info.titleSuffixes))) put("topic", p);
    }
  }
  if (!strategies.size) {
    // weakest: the lesson's own title
    const subjects = subjectsOf({ ...item, classification: null, pageName: null }, info.titleSuffixes);
    for (const p of reg.pages) {
      const pn = info.titleSuffixes.length ? stripSuffix(p.title, info.titleSuffixes) : normName(p.title);
      if (subjects.includes(pn) || normName(p.title) === normName(item.title)) put("title", p);
    }
  }

  const distinct = new Map<number, string[]>();
  for (const [strategy, m] of strategies) for (const id of m.keys()) distinct.set(id, [...(distinct.get(id) ?? []), strategy]);
  // the hints must agree: the pages every strategy names. A name shared by two pages ("Meningites Resumos") does not
  // contradict a slug or a topic that names one of them; two hints naming different pages are a real conflict.
  const common = [...distinct].filter(([, how]) => how.length === strategies.size);
  if (common.length >= 1 && common.length < distinct.size) {
    for (const id of [...distinct.keys()]) if (!common.some(([c]) => c === id)) distinct.delete(id);
  }

  if (distinct.size === 0) {
    if (item.classification?.topic && !topicsFound.length) issues.push(issue("TOPIC_NOT_FOUND", { topic: item.classification.line }));
    else if (item.slug || item.pageName) issues.push(issue("PAGE_NOT_FOUND", { name: item.slug ?? item.pageName ?? "" }));
    else if (item.classification?.topic) issues.push(issue("PAGE_NOT_FOUND", { name: item.classification.line }));
    else issues.push(issue("NOT_IDENTIFIED"));
    return { page: null, lesson: undefined, matchedBy: "none", candidates: [], issues };
  }
  if (distinct.size === 1) {
    const [[id, how]] = [...distinct];
    const page = byId.get(id)!;
    return { page, lesson: undefined, matchedBy: how.includes("slug") ? "slug" : how.includes("page") ? "page" : how.includes("topic") ? "topic" : "title", candidates: [], issues };
  }
  const candidates = [...distinct].map(([id, how]) => candidateOf(byId.get(id)!, how[0]));
  issues.push(issue("AMBIGUOUS", { count: candidates.length }));
  return { page: null, lesson: undefined, matchedBy: "none", candidates, issues };
}

/** The lesson of a destination page for a one-lesson-per-page or a text page. */
function pickLesson(page: RegPage, item: ParsedLesson, choice: LessonChoice | undefined, dest: Dest): void {
  if (!page.lessonsLoaded) {
    dest.lesson = undefined;
    return;
  }
  if (choice && choice.pageId === page.id && choice.lessonId !== null) {
    dest.lesson = page.lessons.find((l) => l.id === choice.lessonId) ?? undefined;
    return;
  }
  if (page.lessons.length === 0) {
    dest.lesson = null; // a page with no lesson: the file's lesson is new
    return;
  }
  const n = normName(item.title);
  const byTitle = page.lessons.filter((l) => normName(l.title) === n);
  if (byTitle.length === 1) {
    dest.lesson = byTitle[0];
    return;
  }
  if (page.lessons.length === 1 && byTitle.length === 0) {
    dest.lesson = page.lessons[0]; // a single lesson: the title changed, it is not a new item
    return;
  }
  dest.candidates = page.lessons.map((l) => candidateOf(page, "lesson", l));
  dest.issues.push(issue("TITLE_AMBIGUOUS", { title: item.title }));
  dest.lesson = undefined;
}

function findMedvoiceDestination(item: ParsedLesson, input: AnalysisInput, choice: LessonChoice | undefined): Dest {
  const reg = input.registry;
  const issues: ImportIssue[] = [];
  const pageOf = new Map(reg.pages.map((p) => [p.id, p]));
  const allLessons: { page: RegPage; lesson: RegLesson }[] = reg.pages.flatMap((p) => p.lessons.map((lesson) => ({ page: p, lesson })));

  if (choice?.pageId && pageOf.has(choice.pageId)) {
    const page = pageOf.get(choice.pageId)!;
    const lesson = choice.lessonId === null ? null : (page.lessons.find((l) => l.id === choice.lessonId) ?? undefined);
    return { page, lesson, matchedBy: "choice", candidates: [], issues };
  }

  const found = new Map<string, { page: RegPage; lesson: RegLesson; why: string[] }>();
  const put = (page: RegPage, lesson: RegLesson, why: string) => {
    const k = `${page.id}:${lesson.id}`;
    const cur = found.get(k);
    if (cur) cur.why.push(why);
    else found.set(k, { page, lesson, why: [why] });
  };
  // 1. the published audio file's name ("avc-hemorragico-m.mp3") is the delivery's file name ("avc-hemorragico_M.mp3")
  const stem = audioStem(item.audioFile);
  if (stem) for (const x of allLessons) if (audioStem(x.lesson.audioUrl) === stem) put(x.page, x.lesson, "audio");
  // 2. the topic's MedVoice link (topic → page → lesson)
  let topicsFound: TopicRow[] = [];
  if (item.classification?.topic) {
    topicsFound = resolveTopic(item.classification, reg.topics);
    for (const t of topicsFound) {
      for (const link of reg.links.get(t.id) ?? []) {
        const page = pageOf.get(link.pageId);
        const lesson = page?.lessons.find((l) => l.id === link.lessonId);
        if (page && lesson) put(page, lesson, "topic");
      }
    }
  }
  // 3. the lesson's title, on the pages of the specialty when the ficha names one
  if (item.title) {
    const n = normName(item.title);
    const spec = item.classification?.specialty ? normName(item.classification.specialty) : null;
    for (const x of allLessons) {
      if (normName(x.lesson.title) !== n) continue;
      if (spec && normName(x.page.specialty) !== spec && normName(x.page.title) !== normName(`${item.classification!.specialty} MedVoice`)) continue;
      put(x.page, x.lesson, "title");
    }
  }
  if (found.size === 1) {
    const [only] = [...found.values()];
    return { page: only.page, lesson: only.lesson, matchedBy: only.why.includes("audio") ? "audio" : only.why.includes("topic") ? "topic" : "title", candidates: [], issues };
  }
  if (found.size > 1) {
    // an agreement of two strategies on one lesson settles it; otherwise the admin chooses
    const strong = [...found.values()].filter((x) => new Set(x.why).size >= 2);
    if (strong.length === 1) return { page: strong[0].page, lesson: strong[0].lesson, matchedBy: "audio", candidates: [], issues };
    issues.push(issue("AMBIGUOUS", { count: found.size }));
    return { page: null, lesson: undefined, matchedBy: "none", candidates: [...found.values()].map((x) => candidateOf(x.page, x.why[0], x.lesson)), issues };
  }
  // nothing found: a NEW lesson, only where the destination is unambiguous (the specialty's MedVoice page)
  const specName = item.classification?.specialty ?? null;
  if (specName) {
    const pages = reg.pages.filter((p) => normName(p.title) === normName(`${specName} MedVoice`) || (p.specialty && normName(p.specialty) === normName(specName)));
    if (pages.length === 1) {
      issues.push(issue("MEDVOICE_LINKS_NOT_CREATED"));
      return { page: pages[0], lesson: null, matchedBy: "specialty", candidates: [], issues };
    }
    if (pages.length > 1) {
      issues.push(issue("CHOOSE_DESTINATION"));
      return { page: null, lesson: undefined, matchedBy: "none", candidates: pages.map((p) => candidateOf(p, "specialty", null)), issues };
    }
  }
  if (item.classification?.topic && !topicsFound.length) issues.push(issue("TOPIC_NOT_FOUND", { topic: item.classification.line }));
  else if (!item.classification && !stem) issues.push(issue("NOT_IDENTIFIED"));
  else issues.push(issue("PAGE_NOT_FOUND", { name: item.classification?.line ?? item.audioFile ?? item.title }));
  return { page: null, lesson: undefined, matchedBy: "none", candidates: [], issues };
}

// ───────────────────────────── one item ─────────────────────────────

function worstStatus(issues: ImportIssue[], base: ItemStatus): ItemStatus {
  let s: ItemStatus = base;
  for (const i of issues) {
    const sev = severityOf(i.code);
    if (sev === "error") return "erro";
    if (sev === "warning") s = "conferencia";
  }
  return s;
}

function resolveFigures(blocks: Block[], published: Block[], input: AnalysisInput): { blocks: Block[]; figures: FigureReview[]; issues: ImportIssue[] } {
  const docFigs = figuresOf(blocks);
  if (!docFigs.length) return { blocks, figures: [], issues: [] };
  const pubFigs = figuresOf(published);
  const used = new Set<number>();
  const figures: FigureReview[] = [];
  const issues: ImportIssue[] = [];
  const resolved: Extract<Block, { k: "fig" }>[] = [];
  for (const f of docFigs) {
    const sha = f.src.replace(/^docx:/, "");
    const px = input.docImages.get(sha) ?? null;
    const meta = input.file.images.find((m) => m.sha256 === sha);
    if (meta && meta.size > MAX_QUESTION_IMAGE_BYTES) {
      figures.push({ alt: f.alt, state: "unreadable", sha256: sha, publishedSrc: null });
      issues.push(issue("IMAGE_TOO_LARGE", { name: f.alt || sha.slice(0, 8), mb: Math.round(MAX_QUESTION_IMAGE_BYTES / 1048576) }));
      resolved.push(f);
      continue;
    }
    if (!px) {
      figures.push({ alt: f.alt, state: "unreadable", sha256: sha, publishedSrc: null });
      issues.push(issue("IMAGE_UNREADABLE", { name: f.alt || sha.slice(0, 8) }));
      resolved.push(f);
      continue;
    }
    const idx = pubFigs.findIndex((pf, k) => {
      if (used.has(k)) return false;
      const ppx = input.publishedImages.get(pf.src) ?? null;
      return !!ppx && ppx.hash === px.hash && ppx.width === px.width && ppx.height === px.height;
    });
    if (idx >= 0) {
      used.add(idx);
      const pf = pubFigs[idx];
      figures.push({ alt: f.alt || pf.alt, state: "same", sha256: sha, publishedSrc: pf.src, width: px.width, height: px.height });
      resolved.push({ ...pf, alt: f.alt || pf.alt });
    } else {
      const replacing = pubFigs.some((_, k) => !used.has(k));
      figures.push({ alt: f.alt, state: replacing ? "changed" : "new", sha256: sha, publishedSrc: null, width: px.width, height: px.height });
      if (replacing) issues.push(issue("IMAGE_CHANGED", { name: f.alt || sha.slice(0, 8) }));
      resolved.push({ k: "fig", src: f.src, alt: f.alt, w: px.width, h: px.height, href: f.src, cap: FIGURE_HINT });
    }
  }
  let k = 0;
  return { blocks: remapFigures(blocks, () => resolved[k++] ?? null), figures, issues };
}

function remapFigures(blocks: Block[], next: () => Extract<Block, { k: "fig" }> | null): Block[] {
  return blocks.map((b) => {
    if (b.k === "fig") return next() ?? b;
    if (b.k === "quote") return { ...b, c: remapFigures(b.c, next) };
    return b;
  });
}

export function publishedModel(html: string, resource: LessonResource) {
  const { blocks, lossy } = parseHtml(html);
  return { blocks: stripStructure(blocks, resource), lossy, hasRaw: blocks.some((b) => b.k === "raw") };
}

/** The body the draft will carry for a lesson (figures resolved, structure added). */
export function afterBlocks(item: ParsedLesson, published: Block[] | null, input: AnalysisInput) {
  const resolved = resolveFigures(item.blocks, published ?? [], input);
  return { blocks: decorate(resolved.blocks, input.file.resource), figures: resolved.figures, issues: resolved.issues };
}

export type AnalyzedItem = ItemAnalysis & {
  /** For the writer: the destination and the body the draft will carry (model, never browser HTML). */
  _write: { pageId: number; lessonId: number | null; title: string | null; blocks: Block[]; audioFile: string | null } | null;
};

export function analyzeItem(item: ParsedLesson, input: AnalysisInput): AnalyzedItem {
  const { resource } = input.file;
  const info = RESOURCES[resource];
  const choice = input.choices.get(item.seq);
  const issues: ImportIssue[] = [...item.issues];
  if (!item.title.trim()) issues.push(issue("TITLE_MISSING"));

  const dest = resource === "medvoice" ? findMedvoiceDestination(item, input, choice) : findPageDestination(item, input, choice);
  const page = dest.page;
  if (page && resource !== "medvoice") pickLesson(page, item, choice, dest);
  issues.push(...dest.issues);

  const blank: AnalyzedItem = {
    seq: item.seq,
    title: item.title,
    status: "erro",
    issues,
    page: page ? pageRef(page) : null,
    lesson: null,
    matchedBy: dest.matchedBy,
    candidates: dest.candidates,
    titleChanged: false,
    bodyChanged: false,
    audioChanged: false,
    before: [],
    after: blocksText(item.blocks),
    figures: [],
    audio: { state: "none", fileName: item.audioFile, size: null, sha256: null, publishedUrl: null },
    writable: false,
    keptLessons: 0,
    _write: null,
  };

  if (!page) {
    blank.status = dest.candidates.length ? "conferencia" : "erro";
    blank.issues = dedupe(issues);
    return blank;
  }
  if (page.status !== "publish") issues.push(issue("PAGE_UNPUBLISHED"));
  if (!page.eligible) issues.push(issue("PAGE_NOT_ELIGIBLE"));
  if (page.hasDraft) issues.push(issue("PAGE_HAS_DRAFT"));
  if (page.in60d) issues.push(issue("IN_60D"));
  if (dest.lesson === undefined) {
    // several lessons and none chosen (or the lessons of the page were not read)
    blank.status = worstStatus(issues, "conferencia");
    if (blank.status === "erro") blank.status = "conferencia";
    if (!dest.candidates.length && page.lessonsLoaded) blank.candidates = page.lessons.map((l) => candidateOf(page, "lesson", l));
    blank.issues = dedupe(issues);
    return blank;
  }

  const lesson = dest.lesson;
  const pub = lesson ? publishedModel(lesson.bodyHtml, resource) : { blocks: [] as Block[], lossy: [] as string[], hasRaw: false };
  const after = afterBlocks(item, pub.blocks, input);
  issues.push(...after.issues);
  if (!after.blocks.length) issues.push(issue("EMPTY_BODY"));

  const bodyChanged = canonicalKey(stripStructure(after.blocks, resource)) !== canonicalKey(pub.blocks);
  if (lesson && bodyChanged && (pub.lossy.length || pub.hasRaw)) issues.push(issue("PUBLISHED_HTML_LOSSY", { what: [...pub.lossy, ...(pub.hasRaw ? ["HTML"] : [])].slice(0, 3).join(", ") }));

  // title: a changed title is a change of the lesson, never a new item
  let titleChanged = false;
  let newTitle: string | null = null;
  const titleFromFile = item.issues.some((i) => i.code === "TITLE_FROM_FILE_NAME");
  if (!lesson && titleFromFile) issues.push(issue("TITLE_NEEDED"));
  if (lesson && item.title.trim() && !titleFromFile) {
    const bare = (t: string) => stripSuffix(t, info.titleSuffixes);
    const same = normName(item.title) === normName(lesson.title) || (info.titleSuffixes.length > 0 && bare(item.title) === bare(lesson.title));
    if (!same) {
      titleChanged = true;
      newTitle = item.title.trim();
      issues.push(issue("TITLE_CHANGED", { from: lesson.title, to: newTitle }));
    }
  }

  // audio (MedVoice)
  const audio: AudioReview = { state: "none", fileName: item.audioFile, size: null, sha256: null, publishedUrl: lesson?.audioUrl ?? null };
  if (resource === "medvoice") {
    const file = item.audioFile ? findAudio(item.audioFile, input.file) : null;
    // a Word file sent alone (no audio at all) that names the lesson's own published audio is not an error: the
    // audio simply was not sent, the published one stays. Any other name is an audio that should have come.
    const wordOnly = input.file.audios.length === 0 && !!lesson?.audioUrl && !!item.audioFile && audioStem(item.audioFile) === audioStem(lesson.audioUrl);
    if (item.audioFile && !file && wordOnly) {
      issues.push(issue("AUDIO_NOT_IN_FILE", { name: item.audioFile }));
    } else if (item.audioFile && !file) {
      audio.state = "missing_file";
      issues.push(issue("AUDIO_MISSING_FILE", { name: item.audioFile }));
    } else if (file) {
      audio.fileName = file.name;
      audio.size = file.size;
      audio.sha256 = file.sha256;
      if (!/\.mp3$/i.test(file.name)) issues.push(issue("AUDIO_NOT_MP3", { name: file.name }));
      if (!lesson?.audioUrl) {
        audio.state = "new";
        issues.push(issue("AUDIO_NEW"));
      } else {
        const same = input.audioSame.get(`${lesson.id}:${file.sha256}`);
        if (same === true) {
          audio.state = "same";
          issues.push(issue("AUDIO_SAME"));
        } else if (same === false) {
          audio.state = "replaced";
          issues.push(issue("AUDIO_REPLACED"));
        } else {
          audio.state = "unchecked";
          issues.push(issue("AUDIO_UNCHECKED"));
        }
      }
    } else if (!lesson) {
      issues.push(issue("NEW_LESSON_NEEDS_AUDIO"));
    }
    if (!lesson) issues.push(issue("NEW_LESSON_APPENDED"));
    else issues.push(issue("LESSONS_KEPT", { count: page.lessons.length - 1 }));
  }
  const audioChanged = audio.state === "new" || audio.state === "replaced" || audio.state === "unchecked";

  const changed = !lesson || bodyChanged || titleChanged || audioChanged;
  const final = dedupe(issues);
  const hasError = final.some((i) => severityOf(i.code) === "error");
  const blocking = final.some((i) => INSTANCE_BLOCKING.has(i.code));
  const status = worstStatus(final, !lesson ? "novo" : changed ? "alterado" : "sem_alteracoes");
  const writable = !hasError && !blocking && changed;

  const result: AnalyzedItem = {
    ...blank,
    status,
    issues: final,
    page: pageRef(page),
    lesson: lesson ? { id: lesson.id, title: lesson.title } : null,
    titleChanged,
    bodyChanged,
    audioChanged,
    before: blocksText(pub.blocks),
    after: blocksText(after.blocks),
    figures: after.figures,
    audio,
    writable,
    keptLessons: Math.max(0, page.lessons.length - (lesson ? 1 : 0)),
    _write: null,
  };
  if (writable) {
    result._write = { pageId: page.id, lessonId: lesson?.id ?? null, title: lesson ? newTitle : item.title.trim(), blocks: after.blocks, audioFile: audioChanged ? audio.fileName : null };
  }
  return result;
}

function dedupe(issues: ImportIssue[]): ImportIssue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = i.code + JSON.stringify(i.params ?? {});
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function findAudio(name: string, file: LessonFileInput) {
  const n = name.split(/[\\/]/).pop()!.toLowerCase();
  return file.audios.find((a) => a.name.split(/[\\/]/).pop()!.toLowerCase() === n) ?? file.audios.find((a) => audioStem(a.name) === audioStem(name)) ?? null;
}

// ───────────────────────────── the file ─────────────────────────────

export function analyzeFile(input: AnalysisInput): AnalyzedItem[] {
  const items = input.file.lessons.map((l) => analyzeItem(l, input));
  // the same lesson twice in the file: neither is written
  const seen = new Map<string, AnalyzedItem[]>();
  for (const it of items) {
    if (!it.page) continue;
    const k = `${it.page.id}:${it.lesson?.id ?? `new-${it.seq}`}`;
    seen.set(k, [...(seen.get(k) ?? []), it]);
  }
  for (const group of seen.values()) {
    if (group.length < 2) continue;
    for (const it of group) {
      it.issues.push(issue("SAME_LESSON_TWICE", { seqs: group.map((g) => g.seq).join(", ") }));
      it.status = "erro";
      it.writable = false;
      it._write = null;
    }
  }
  return items;
}

export { classificationLine };
