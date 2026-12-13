-- schema-patch-previa-conteudo-etapa4-rollback.sql — undoes schema-patch-previa-conteudo-etapa4.sql.
-- Refuses while something would be lost: a deck draft (content_drafts with cards), a pending protected audio, or a
-- deck version (content_versions.retired_card_ids / snapshots with cards are history and are kept: the column stays).
-- content_page_snapshot goes back to the Etapa 3 definition. The private bucket is kept.
-- Apply with LF line endings.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM content_drafts WHERE payload ? 'cards') THEN
    RAISE EXCEPTION 'rollback refused: a Flashcards draft exists (publish or discard it first)';
  END IF;
  IF EXISTS (SELECT 1 FROM content_drafts WHERE payload::text LIKE '%rascunho-audio:%') THEN
    RAISE EXCEPTION 'rollback refused: a draft names a protected audio (publish or discard it first)';
  END IF;
  IF to_regclass('public.lesson_audio_pending') IS NOT NULL AND EXISTS (SELECT 1 FROM lesson_audio_pending) THEN
    RAISE EXCEPTION 'rollback refused: a pending protected audio exists (publish or discard it first)';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.content_flashcard_draft_audiocards(bigint);
DROP FUNCTION IF EXISTS public.content_flashcard_draft_publish(bigint, integer, uuid, jsonb, text);
DROP FUNCTION IF EXISTS public.content_flashcard_apply(bigint, jsonb, uuid, text);
DROP FUNCTION IF EXISTS public.lesson_audio_pending_publish(bigint, text, uuid);
DROP FUNCTION IF EXISTS public.lesson_audio_restore(bigint, text, uuid);
-- The guard stays useful only while drafts can name protected audio: it goes with the rest.
DROP TRIGGER IF EXISTS lessons_refuse_draft_audio_ref ON public.lessons;
DROP FUNCTION IF EXISTS public.lessons_refuse_draft_audio_ref();
DROP TABLE IF EXISTS public.lesson_audio_pending;
-- lesson_audio_history is history (published audio changes): kept.
-- The private bucket audio-rascunho is kept (Supabase refuses direct deletes from storage tables); empty it and
-- delete it from the Storage dashboard if wanted.

CREATE OR REPLACE FUNCTION public.content_page_snapshot(p_page_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'page', jsonb_build_object(
      'title', p.title, 'slug', p.slug, 'status', p.status, 'specialty_id', p.specialty_id,
      'track_id', p.track_id, 'view', p.view, 'content_module_id', p.content_module_id, 'notes', p.notes),
    'lessons', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', l.id, 'title', l.title, 'body_html', l.body_html, 'audio_url', l.audio_url)
             ORDER BY l.position, l.id)
        FROM lessons l WHERE l.page_id = p.id), '[]'::jsonb))
  || CASE WHEN p.type = 'h5p-quiz' AND p.track_id IS DISTINCT FROM 3 THEN
       jsonb_build_object('questions', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
                  'id', q.id, 'question', q.question, 'answers', q.answers,
                  'media_url', q.media_url, 'explanation_html', q.explanation_html)
                  -- official Revalida questions also carry their "Anulada pelo Inep" mark (Karina 2026-12-11)
                  || CASE WHEN e.id IS NOT NULL THEN jsonb_build_object('annulled', e.annulled) ELSE '{}'::jsonb END
                ORDER BY q.position, q.id)
           FROM quiz_questions q LEFT JOIN exam_questions e ON e.id = q.exam_question_id
          WHERE q.page_id = p.id), '[]'::jsonb))
     ELSE '{}'::jsonb END
  FROM pages p WHERE p.id = p_page_id
$$;
REVOKE ALL ON FUNCTION public.content_page_snapshot(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.content_page_snapshot(bigint) TO service_role;
COMMIT;
