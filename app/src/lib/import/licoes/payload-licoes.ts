/**
 * The draft payload of a lesson page (I2 + I3). Pure: it starts from the page as published (content_page_snapshot) and
 * changes only what the file says — the body, the title, the audio of the lessons it names. Every other lesson of the
 * page is kept exactly as it is (absence is not deletion: the publication retires every lesson a payload leaves out, so
 * the payload always carries them all), and the page itself (title, slug, status, area, notes) is never touched.
 */

import type { DraftLesson, DraftPayload } from "@/lib/content-drafts/shared";

export type LessonEdit = {
  /** null = a new lesson (MedVoice). */
  lessonId: number | null;
  /** The new title, or null to keep the published one. */
  title: string | null;
  /** The new body HTML (server-built), or null to keep the published one (only the audio changes). */
  bodyHtml: string | null;
  /** The protected audio reference of a new / replaced audio, or null to keep the published one. */
  audioRef: string | null;
};

const collator = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });

/** True when the lessons' titles are already in alphabetical order (pt-BR). */
export function isAlphabetical(titles: string[]): boolean {
  for (let i = 1; i < titles.length; i++) if (collator.compare(titles[i - 1], titles[i]) > 0) return false;
  return true;
}

export type BuiltPayload = { payload: DraftPayload; placement: { title: string; where: "alphabetical" | "end" }[] };

export function buildLessonsPayload(live: DraftPayload, edits: LessonEdit[]): BuiltPayload {
  const lessons: DraftLesson[] = live.lessons.map((l) => ({ ...l }));
  const placement: BuiltPayload["placement"] = [];
  for (const e of edits.filter((x) => x.lessonId !== null)) {
    const l = lessons.find((x) => x.id === e.lessonId);
    if (!l) throw new Error(`lesson ${e.lessonId} is not on the page`);
    if (e.title !== null) l.title = e.title;
    if (e.bodyHtml !== null) l.body_html = e.bodyHtml;
    if (e.audioRef !== null) l.audio_url = e.audioRef;
  }
  for (const e of edits.filter((x) => x.lessonId === null)) {
    const fresh: DraftLesson = { id: null, title: e.title ?? "", body_html: e.bodyHtml ?? "", audio_url: e.audioRef };
    if (isAlphabetical(lessons.map((l) => l.title))) {
      let at = lessons.length;
      for (let i = 0; i < lessons.length; i++) {
        if (collator.compare(lessons[i].title, fresh.title) > 0) {
          at = i;
          break;
        }
      }
      lessons.splice(at, 0, fresh);
      placement.push({ title: fresh.title, where: "alphabetical" });
    } else {
      lessons.push(fresh);
      placement.push({ title: fresh.title, where: "end" });
    }
  }
  return { payload: { ...live, lessons }, placement };
}
