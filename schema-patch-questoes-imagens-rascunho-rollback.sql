-- schema-patch-questoes-imagens-rascunho-rollback.sql — undoes schema-patch-questoes-imagens-rascunho.sql.
-- Refuses while something would be lost or left unguarded: a content draft that still names a protected question image
-- (`rascunho-imagem:`) — publish or discard it first, which also removes its private files. Roll the app code back
-- BEFORE this file: with the guard gone, code that still promotes draft images would no longer be stopped by the database.
-- The private bucket questoes-rascunho is kept (Supabase refuses direct deletes from storage tables); empty it and
-- delete it from the Storage dashboard if wanted. Apply with LF line endings.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
DECLARE
  n bigint := 0;
BEGIN
  IF to_regclass('public.content_drafts') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.content_drafts WHERE payload::text ILIKE ''%rascunho-imagem:%''' INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION 'rollback refused: % content draft(s) still name a protected question image (publish or discard them first)', n;
    END IF;
  END IF;
END $$;

DROP TRIGGER IF EXISTS quiz_questions_refuse_draft_image_ref ON public.quiz_questions;
DROP FUNCTION IF EXISTS public.quiz_questions_refuse_draft_image_ref();
COMMIT;
