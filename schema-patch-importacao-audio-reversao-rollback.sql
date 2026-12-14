-- schema-patch-importacao-audio-reversao-rollback.sql — undoes schema-patch-importacao-audio-reversao.sql.
-- TEST ENVIRONMENT ONLY. Apply with LF line endings.
--
-- REFUSES while a lesson_audio_history row with source 'reversao_sem_audio' exists: that row is the only record of an
-- AudioCard that went back to no audio, and the rule is that audio history is never deleted. (Export or keep it, then
-- decide; the rollback does not delete it and does not guess.)
-- A revert that was PREPARED but not confirmed changed nothing for the students: its items go back to 'publicado'.
-- Items already 'revertido' keep that state (they only carry extra fields the older code ignores).

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.lesson_audio_history WHERE source = 'reversao_sem_audio' OR new_url IS NULL) THEN
    RAISE EXCEPTION 'ROLLBACK_REFUSED: lesson_audio_history has rows of AudioCards taken back to no audio; history is never deleted';
  END IF;
END $$;

-- prepared, never confirmed: nothing reached the lessons, so the item simply goes back to "published"
UPDATE public.content_import_pages cip
   SET items = (SELECT coalesce(jsonb_agg(CASE WHEN e ->> 'state' = 'reversao_pendente'
                                               THEN (e - 'revert_prepared_at' - 'revert_prepared_by') || jsonb_build_object('state', 'publicado')
                                               ELSE e END ORDER BY ord), '[]'::jsonb)
                  FROM jsonb_array_elements(cip.items) WITH ORDINALITY AS t(e, ord))
 WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(cip.items) e WHERE e ->> 'state' = 'reversao_pendente');

DROP FUNCTION IF EXISTS public.content_import_audio_revert_confirm(bigint, bigint, uuid);
DROP FUNCTION IF EXISTS public.content_import_audio_revert_cancel(bigint, bigint, uuid);
DROP FUNCTION IF EXISTS public.content_import_audio_revert_prepare(bigint, bigint, uuid);
DROP FUNCTION IF EXISTS public.content_import_audio_item_index(jsonb, bigint);

ALTER TABLE public.lesson_audio_history DROP CONSTRAINT IF EXISTS lesson_audio_history_no_audio_check;
ALTER TABLE public.lesson_audio_history DROP CONSTRAINT IF EXISTS lesson_audio_history_source_check;
ALTER TABLE public.lesson_audio_history ADD CONSTRAINT lesson_audio_history_source_check
  CHECK (source IN ('audio_pendente', 'restauracao'));
ALTER TABLE public.lesson_audio_history ALTER COLUMN new_url SET NOT NULL;
COMMENT ON COLUMN public.lesson_audio_history.new_url IS NULL;

COMMIT;
