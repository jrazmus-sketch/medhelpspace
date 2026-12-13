-- Rollback of schema-patch-importacao-licoes.sql: drops the lesson-page write function and the image guard.
-- Refused while an import of a lesson resource has a draft still open (cancel it first: a draft written by this
-- function would no longer be recognised by the log's writer). The log itself is history and is never deleted.

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.content_imports i
              WHERE i.status = 'aberta' AND i.resource IN ('resumos', 'revalida_up', 'formula', 'paginas_60d', 'medvoice')) THEN
    RAISE EXCEPTION 'an import of a lesson resource is still open: cancel it before the rollback';
  END IF;
END $$;

DROP TRIGGER IF EXISTS lessons_refuse_draft_image_ref ON public.lessons;
DROP FUNCTION IF EXISTS public.lessons_refuse_draft_image_ref();
DROP FUNCTION IF EXISTS public.content_import_write_lessons_page(bigint, bigint, jsonb, jsonb, jsonb, uuid);

COMMIT;
