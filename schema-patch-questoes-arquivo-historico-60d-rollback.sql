-- schema-patch-questoes-arquivo-historico-60d-rollback.sql
-- Undoes schema-patch-questoes-arquivo-historico-60d.sql. Run with the code that calls the two
-- functions reverted first. Archived questions go back to the page they came from (when it still
-- exists) with their answers; the frozen results are kept in a backup table before the drop.
-- No answer and no question is deleted.

DROP TRIGGER IF EXISTS quiz_questions_refuse_answered_delete ON public.quiz_questions;
DROP FUNCTION IF EXISTS public.quiz_questions_refuse_answered_delete();
DROP TRIGGER IF EXISTS pages_refuse_answered_delete ON public.pages;
DROP FUNCTION IF EXISTS public.pages_refuse_answered_delete();
DROP FUNCTION IF EXISTS public.archive_or_delete_quiz_questions(bigint[]);
DROP FUNCTION IF EXISTS public.medhelp60_record_simulado_result(uuid, smallint, timestamptz, bigint);

DO $$
DECLARE r record; v_pos int;
BEGIN
  FOR r IN
    SELECT q.id, q.archived_from_page_id AS page_id
      FROM quiz_questions q
      JOIN pages p ON p.id = q.archived_from_page_id
     WHERE q.archived_from_page_id IS NOT NULL
     ORDER BY q.id
  LOOP
    SELECT COALESCE(max(position), 0) + 1 INTO v_pos FROM quiz_questions WHERE page_id = r.page_id;
    UPDATE quiz_questions SET page_id = r.page_id, position = v_pos, archived_from_page_id = NULL, archived_at = NULL WHERE id = r.id;
    UPDATE quiz_attempts SET page_id = r.page_id WHERE question_id = r.id;
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS public.medhelp60_simulado_results_bk AS
  SELECT * FROM public.medhelp60_simulado_results;
ALTER TABLE public.medhelp60_simulado_results_bk ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.medhelp60_simulado_results_bk FROM PUBLIC, anon, authenticated;
DROP TABLE IF EXISTS public.medhelp60_simulado_results;

-- The archive page and the two columns stay while any archived question could not be returned
-- (its page is gone); otherwise they are removed.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM quiz_questions WHERE archived_from_page_id IS NOT NULL) THEN
    DELETE FROM pages p WHERE p.slug = 'questoes-arquivadas'
      AND NOT EXISTS (SELECT 1 FROM quiz_questions q WHERE q.page_id = p.id);
    ALTER TABLE public.quiz_questions DROP COLUMN IF EXISTS archived_from_page_id, DROP COLUMN IF EXISTS archived_at;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
