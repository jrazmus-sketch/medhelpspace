// Importação I5 — the analysis of an AudioCards zip against the published AudioCards (pure: no database, no server
// imports; the server action loads the context). One item = one MP3 of the zip; it resolves to ONE AudioCard lesson
// (the `<specialty>-audiocards` page's lesson that a Flashcards group points to).
//
// Identity (Karina 2026-12-13): the TOPIC in the file name -> the AudioCard of that topic. A topic that is not found, or
// that more than one AudioCard answers to, is "precisa de conferência": she picks the AudioCard, or leaves the file out.
// AudioCards, groups and lessons are NEVER created. Only the audio changes: a new file waits in protected storage and
// goes live at publication, under a new address (the old recording stays in the history). The text of an AudioCard is
// generated from the Flashcards and is never written here. A lesson the zip does not mention is untouched (absence is
// never deletion), and no audio is ever suspended.

import { norm, type ImportIssue } from "./questoes-oficiais";
import { MAX_AUDIO_FILE_BYTES, parseAudioName, slugOf, type AudioFileInput } from "./audiocards";

export type AudioStatus = "novo" | "alterado" | "sem_alteracoes" | "conferencia" | "erro";

export type AudioLessonEntry = {
  lessonId: number;
  /** The Flashcards group's topic (also the lesson's title). */
  topic: string;
  slug: string;
  specialty: string;
  specialtySlug: string;
  /** The `<specialty>-audiocards` page. */
  pageId: number;
  pageSlug: string;
  pageTitle: string;
  audioUrl: string | null;
  /** A new audio already waiting for publication (the protected-audio upload of the page editor). */
  pending: { filename: string; uploadedAt: string } | null;
};

export type AudioContext = {
  lessons: AudioLessonEntry[];
  /** lesson id → how the published audio compares with the file: "same" (identical bytes), "different", "unknown" (not checked). */
  compare?: Map<number, "same" | "different" | "unknown">;
};

export type AudioLessonRef = { lessonId: number; topic: string; specialty: string };

export type AudioFileAnalysis = {
  seq: number;
  path: string;
  /** The file's last name segment, for the list. */
  name: string;
  size: number;
  topic: string;
  status: AudioStatus;
  issues: { severity: "erro" | "conferencia" | "info"; issue: ImportIssue }[];
  lesson: (AudioLessonRef & { pageId: number; pageTitle: string; pageSlug: string; audioUrl: string | null }) | null;
  /** What the admin has to pick before the file can be written. */
  needs: null | "lesson";
  candidates: AudioLessonRef[];
  pending: { filename: string; uploadedAt: string } | null;
};

export type AudioChoice = { seq: number; include: boolean; lessonId?: number | null };

export const AUDIO_ANALYSIS_ISSUES = {
  NOT_MP3_EXTENSION: "erro",
  NOT_MP3_CONTENT: "erro",
  WRONG_AUDIO_KIND: "erro",
  EMPTY_FILE: "erro",
  TOO_LARGE: "erro",
  UNREADABLE: "erro",
  TOPIC_EMPTY: "erro",
  DUPLICATE_IN_FILE: "erro",
  TOPIC_NOT_FOUND: "conferencia",
  AMBIGUOUS_TOPIC: "conferencia",
  SPECIALTY_MISMATCH: "conferencia",
  PENDING_EXISTS: "conferencia",
  SPECIALTY_PREFIX_UNKNOWN: "info",
  FOLDER_USED: "info",
  CHOSEN_LESSON: "info",
  COMPARE_UNAVAILABLE: "info",
} as const;
export type AudioIssueCode = keyof typeof AUDIO_ANALYSIS_ISSUES;

export function audioSeverity(code: string): "erro" | "conferencia" | "info" {
  return (AUDIO_ANALYSIS_ISSUES as Record<string, "erro" | "conferencia" | "info">)[code] ?? "conferencia";
}

/** A word without its Portuguese plural "s" ("hérnias" and "hérnia" are the same topic word). */
const stem = (w: string) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);
const words = (s: string) => new Set(norm(s).split(" ").filter(Boolean).map(stem));
/**
 * How alike two topic names are, 0..1: the Dice coefficient of their words (plurals ignored); a name that contains
 * the other whole ("trauma" in "trauma atendimento inicial") counts as at least 0.6.
 */
export function topicSimilarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 || y.size === 0) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both += 1;
  const dice = (2 * both) / (x.size + y.size);
  const contained = both === x.size || both === y.size;
  return contained ? Math.max(dice, 0.6) : dice;
}

const CANDIDATE_MIN = 0.4;
const MAX_CANDIDATES = 6;

const ref = (l: AudioLessonEntry): AudioLessonRef => ({ lessonId: l.lessonId, topic: l.topic, specialty: l.specialty });

/** The specialties of the lessons by every spelling a file may use for them. */
function specialtyKeys(lessons: AudioLessonEntry[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of lessons) {
    for (const k of [l.specialtySlug, slugOf(l.specialty), l.pageSlug.replace(/-audiocards$/, "")]) out.set(slugOf(k), l.specialtySlug);
  }
  return out;
}

export function isAudioWritable(a: AudioFileAnalysis): boolean {
  return (a.status === "novo" || a.status === "alterado") && a.lesson != null && a.pending == null;
}

export function audioSelectedByDefault(a: AudioFileAnalysis): boolean {
  return isAudioWritable(a);
}

type Work = {
  file: AudioFileInput;
  name: string;
  topic: string;
  issues: AudioFileAnalysis["issues"];
  lesson: AudioLessonEntry | null;
  needs: null | "lesson";
  candidates: AudioLessonRef[];
  fatal: boolean;
};

function push(w: Work, code: string, params?: Record<string, string | number>) {
  w.issues.push({ severity: audioSeverity(code), issue: params ? { code, params } : { code } });
  if (audioSeverity(code) === "erro") w.fatal = true;
}

/** The analysis of every MP3 of the zip (the files of one zip share the lessons, so it is done together). */
export function analyzeAudioFiles(files: AudioFileInput[], ctx: AudioContext, choices: Map<number, AudioChoice> = new Map()): AudioFileAnalysis[] {
  const bySlug = new Map<string, AudioLessonEntry[]>();
  for (const l of ctx.lessons) bySlug.set(l.slug, [...(bySlug.get(l.slug) ?? []), l]);
  const byId = new Map(ctx.lessons.map((l) => [l.lessonId, l]));
  const specs = specialtyKeys(ctx.lessons);

  const works: Work[] = files.map((file) => {
    const p = parseAudioName(file.path);
    const w: Work = { file, name: p.base, topic: p.topic, issues: [], lesson: null, needs: null, candidates: [], fatal: false };

    // 1. the file itself
    if (p.extension !== "mp3") push(w, "NOT_MP3_EXTENSION", { ext: p.extension || "—" });
    else if (p.letter === "M") push(w, "WRONG_AUDIO_KIND"); // "..._M.mp3" is a MedVoice recording, not an AudioCard
    else if (!file.readable) push(w, "UNREADABLE");
    else if (file.size === 0) push(w, "EMPTY_FILE");
    else if (file.size > MAX_AUDIO_FILE_BYTES) push(w, "TOO_LARGE", { mb: Math.round(file.size / 1048576) });
    else if (!file.mp3) push(w, "NOT_MP3_CONTENT");
    if (w.fatal) return w;
    if (p.slugs.length === 0) {
      push(w, "TOPIC_EMPTY");
      return w;
    }

    // 2. the lesson: chosen by the admin, else found by the topic in the name
    const chosen = choices.get(file.seq)?.lessonId;
    if (chosen != null) {
      const l = byId.get(chosen);
      if (l) {
        w.lesson = l;
        push(w, "CHOSEN_LESSON", { topic: l.topic, specialty: l.specialty });
        return w;
      }
    }
    const prefixSpec = p.prefix ? specs.get(slugOf(p.prefix)) ?? null : null;
    const folderSpec = p.folder ? specs.get(slugOf(p.folder)) ?? null : null;
    if (p.prefix && !prefixSpec) push(w, "SPECIALTY_PREFIX_UNKNOWN", { prefix: p.prefix });

    let found: AudioLessonEntry[] = [];
    for (const s of p.slugs) found = [...found, ...(bySlug.get(s) ?? [])];
    found = [...new Map(found.map((l) => [l.lessonId, l])).values()];

    if (found.length > 0 && prefixSpec) {
      const narrowed = found.filter((l) => l.specialtySlug === prefixSpec);
      if (narrowed.length === 0) {
        // the prefix names a specialty that does not have this topic: do not guess
        w.needs = "lesson";
        w.candidates = found.map(ref);
        push(w, "SPECIALTY_MISMATCH", { topic: found[0].topic, specialty: found.map((l) => l.specialty).join(", ") });
        return w;
      }
      found = narrowed;
    }
    if (found.length > 1 && folderSpec) {
      const narrowed = found.filter((l) => l.specialtySlug === folderSpec);
      if (narrowed.length === 1) {
        found = narrowed;
        push(w, "FOLDER_USED", { folder: p.folder ?? "" });
      }
    }

    if (found.length === 1) {
      w.lesson = found[0];
    } else if (found.length > 1) {
      w.needs = "lesson";
      w.candidates = found.map(ref);
      push(w, "AMBIGUOUS_TOPIC", { count: found.length });
    } else {
      w.needs = "lesson";
      w.candidates = ctx.lessons
        .map((l) => ({ l, s: topicSimilarity(p.topic, l.topic) }))
        .filter((x) => x.s >= CANDIDATE_MIN)
        .sort((a, b) => b.s - a.s || a.l.lessonId - b.l.lessonId)
        .slice(0, MAX_CANDIDATES)
        .map((x) => ref(x.l));
      push(w, "TOPIC_NOT_FOUND", { topic: p.topic });
    }
    return w;
  });

  // 3. two files for one AudioCard: neither is written until the zip is corrected
  const perLesson = new Map<number, Work[]>();
  for (const w of works) if (w.lesson && !w.fatal) perLesson.set(w.lesson.lessonId, [...(perLesson.get(w.lesson.lessonId) ?? []), w]);
  for (const list of perLesson.values()) {
    if (list.length < 2) continue;
    for (const w of list) push(w, "DUPLICATE_IN_FILE", { other: list.filter((x) => x !== w).map((x) => x.name).join(", ") });
  }

  // 4. the status
  return works.map((w): AudioFileAnalysis => {
    const l = w.lesson;
    let status: AudioStatus;
    if (w.fatal) status = "erro";
    else if (!l) status = "conferencia";
    else if (l.pending) {
      push(w, "PENDING_EXISTS", { topic: l.topic, filename: l.pending.filename });
      status = "conferencia";
    } else {
      const cmp = ctx.compare?.get(l.lessonId);
      if (!l.audioUrl) {
        status = "novo";
      } else if (cmp === "same" && w.file.sha256) {
        status = "sem_alteracoes";
      } else {
        status = "alterado";
        if (cmp === "unknown") push(w, "COMPARE_UNAVAILABLE");
      }
    }
    return {
      seq: w.file.seq,
      path: w.file.path,
      name: w.name,
      size: w.file.size,
      topic: w.topic,
      status,
      issues: w.issues,
      lesson: l ? { ...ref(l), pageId: l.pageId, pageTitle: l.pageTitle, pageSlug: l.pageSlug, audioUrl: l.audioUrl } : null,
      needs: w.needs,
      candidates: w.candidates,
      pending: l?.pending ?? null,
    };
  });
}

export type AudioDistributionRow = { specialty: string; counts: Record<AudioStatus, number> };

/** The files by specialty and status, for the summary above the list. */
export function audioDistribution(items: AudioFileAnalysis[]): AudioDistributionRow[] {
  const rows = new Map<string, AudioDistributionRow>();
  const empty = (): Record<AudioStatus, number> => ({ novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0 });
  for (const a of items) {
    const sp = a.lesson?.specialty ?? "—";
    const row = rows.get(sp) ?? { specialty: sp, counts: empty() };
    row.counts[a.status] += 1;
    rows.set(sp, row);
  }
  return [...rows.values()].sort((x, y) => x.specialty.localeCompare(y.specialty, "pt-BR"));
}
