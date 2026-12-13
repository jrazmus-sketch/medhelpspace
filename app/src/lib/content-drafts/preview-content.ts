import { previewLessonId, type DraftCard, type DraftGroup, type DraftPayload } from "./shared";

/**
 * What a student renderer needs to show a draft instead of the published rows (content preview, Karina
 * 2026-12-10). Lessons added in the draft carry a negative id (they have no row yet), so `?s=` can still address
 * them inside the preview; no write ever uses these ids (the preview records nothing).
 */
export type PreviewLesson = { id: number; position: number; title: string; body_html: string; audio_url: string | null };
/** A question of the draft (Etapa 3). Questions added in the draft carry a negative id, like lessons. */
export type PreviewQuestion = {
  id: number;
  position: number;
  question: string;
  answers: { text: string; correct: boolean; feedback: string }[];
  media_url: string | null;
  explanation_html: string | null;
  /** An official question annulled by Inep (exam_questions.annulled): shown as annulled, with no verdict, as on the
   *  student page. */
  annulled?: boolean | null;
};
/** A Flashcards deck draft (Etapa 4): its groups and cards in display order. */
export type PreviewDeck = { groups: DraftGroup[]; cards: DraftCard[] };
export type PreviewContent = { title: string; lessons: PreviewLesson[]; questions?: PreviewQuestion[]; deck?: PreviewDeck };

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
    ...(payload.questions
      ? {
          questions: payload.questions.map((q, i) => ({
            id: q.id ?? -(i + 1),
            position: i + 1,
            question: q.question,
            answers: q.answers,
            media_url: q.media_url,
            explanation_html: q.explanation_html,
            ...(typeof q.annulled === "boolean" ? { annulled: q.annulled } : {}),
          })),
        }
      : {}),
    ...(payload.groups && payload.cards ? { deck: { groups: payload.groups, cards: payload.cards } } : {}),
  };
}
