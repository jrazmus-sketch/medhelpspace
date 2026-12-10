import { previewLessonId, type DraftPayload } from "./shared";

/**
 * What a student renderer needs to show a draft instead of the published rows (content preview, Karina
 * 2026-12-10). Lessons added in the draft carry a negative id (they have no row yet), so `?s=` can still address
 * them inside the preview; no write ever uses these ids (the preview records nothing).
 */
export type PreviewLesson = { id: number; position: number; title: string; body_html: string; audio_url: string | null };
export type PreviewContent = { title: string; lessons: PreviewLesson[] };

export function previewContentFrom(payload: DraftPayload): PreviewContent {
  return {
    title: payload.page.title,
    lessons: payload.lessons.map((l, i) => ({
      id: previewLessonId(l, i),
      position: i + 1,
      title: l.title,
      body_html: l.body_html,
      audio_url: l.audio_url || null,
    })),
  };
}
