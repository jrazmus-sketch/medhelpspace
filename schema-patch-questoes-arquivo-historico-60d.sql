-- schema-patch-questoes-arquivo-historico-60d.sql
-- Karina 2026-11-27 (answer to the etapa 3 report): she will update the MedHelp 60D between the
-- two editions of a Revalida Plus student — edit, add, remove or wholly replace Simulados 100Q —
-- and the history of the first cycle must not change or disappear.
--
-- Two things did not hold before this patch:
--   (a) removing a question (admin editor, or any delete) CASCADE-deleted every student's answers
--       to it (quiz_attempts.question_id ON DELETE CASCADE);
--   (b) the "Registro do MedHelp 60D anterior" was recalculated from today's questions, so its
--       totals followed later edits.
--
-- 1. A question that has answers is never deleted: it is ARCHIVED — moved, with its answers, to the
--    draft page `questoes-arquivadas` (same ids), remembering where it came from. A question nobody
--    answered is simply deleted. One function decides: archive_or_delete_quiz_questions(ids).
--    A trigger refuses any other delete of an answered question.
-- 2. medhelp60_simulado_results: the student's result in each Simulado 100Q, per CYCLE, written at
--    the moment of each answer and never recalculated afterwards. When a simulado is wholly
--    replaced, the open results of the old version are closed (frozen_at) and the new version
--    starts a new row.
--
-- Rollback: schema-patch-questoes-arquivo-historico-60d-rollback.sql.

-- ── 1. Archive ───────────────────────────────────────────────────────────────

ALTER TABLE public.quiz_questions
  ADD COLUMN IF NOT EXISTS archived_from_page_id bigint,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

COMMENT ON COLUMN public.quiz_questions.archived_from_page_id IS
  'Set when the question was removed from its page but kept because students had answered it: the page it came from (plain bigint, the page may go). The question now lives on the draft page questoes-arquivadas.';

INSERT INTO public.pages (id, slug, title, type, status, view, notes)
SELECT (SELECT max(id) + 1 FROM public.pages), 'questoes-arquivadas',
       'Questões arquivadas (não publicadas)', 'h5p-quiz', 'draft', 'quiz',
       'Karina 27/11/2026: questões retiradas de uma página que já tinham respostas de alunos. Ficam aqui, com as respostas, para o histórico. Não publicar; não apagar.'
WHERE NOT EXISTS (SELECT 1 FROM public.pages WHERE slug = 'questoes-arquivadas');

CREATE TABLE IF NOT EXISTS public.medhelp60_simulado_results (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  cycle_cohort_id  smallint NOT NULL DEFAULT 0,
  page_id          bigint NOT NULL,
  simulado_number  integer,
  title            text NOT NULL,
  total_questions  integer NOT NULL,
  answered         integer NOT NULL,
  correct          integer NOT NULL,
  first_answer_at  timestamptz NOT NULL,
  last_answer_at   timestamptz NOT NULL,
  frozen_at        timestamptz
);

COMMENT ON TABLE public.medhelp60_simulado_results IS
  'A student''s result in a MedHelp 60D Simulado 100Q, per cycle (cycle_cohort_id = the turma, 0 = staff). Written at each answer, never recalculated later: editing or replacing the simulado does not move it. frozen_at = the simulado was wholly replaced; that row is the result of the previous version. page_id / cycle_cohort_id are plain numbers on purpose (the record outlives the page and the turma).';

CREATE UNIQUE INDEX IF NOT EXISTS medhelp60_simulado_results_open
  ON public.medhelp60_simulado_results (user_id, cycle_cohort_id, page_id) WHERE frozen_at IS NULL;
CREATE INDEX IF NOT EXISTS medhelp60_simulado_results_page ON public.medhelp60_simulado_results (page_id);

ALTER TABLE public.medhelp60_simulado_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.medhelp60_simulado_results FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.medhelp60_simulado_results TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.medhelp60_simulado_results TO service_role;
DROP POLICY IF EXISTS medhelp60_simulado_results_select_own ON public.medhelp60_simulado_results;
CREATE POLICY medhelp60_simulado_results_select_own ON public.medhelp60_simulado_results
  FOR SELECT TO authenticated USING (user_id = auth.uid());

-- Writes (or refreshes) the student's OPEN result of one Simulado 100Q in one cycle, from the
-- answers given since the cycle began. Does nothing for a page that is not a 60D Simulado 100Q.
CREATE OR REPLACE FUNCTION public.medhelp60_record_simulado_result(
  p_user_id uuid, p_cycle_cohort_id smallint, p_since timestamptz, p_page_id bigint
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_title text; v_slug text; v_total int; v_answered int; v_correct int; v_first timestamptz; v_last timestamptz;
  v_n int;
BEGIN
  SELECT p.title, p.slug INTO v_title, v_slug
    FROM pages p
   WHERE p.id = p_page_id AND p.content_module_id = 1 AND p.view = 'simulados' AND p.slug LIKE 'simulado-100q-%';
  IF NOT FOUND THEN RETURN; END IF;
  v_n := NULLIF(regexp_replace(v_slug, '^simulado-100q-', ''), '')::int;

  SELECT count(*) INTO v_total FROM quiz_questions WHERE page_id = p_page_id;

  SELECT count(*), count(*) FILTER (WHERE l.is_correct), min(l.first_at), max(l.created_at)
    INTO v_answered, v_correct, v_first, v_last
    FROM (
      SELECT DISTINCT ON (a.question_id) a.question_id, a.is_correct, a.created_at,
             min(a.created_at) OVER (PARTITION BY a.question_id) AS first_at
        FROM quiz_attempts a
       WHERE a.user_id = p_user_id AND a.page_id = p_page_id
         AND (p_since IS NULL OR a.created_at >= p_since)
       ORDER BY a.question_id, a.created_at DESC, a.id DESC
    ) l;
  IF v_answered = 0 THEN RETURN; END IF;

  UPDATE medhelp60_simulado_results
     SET title = v_title, simulado_number = v_n, total_questions = v_total,
         answered = v_answered, correct = v_correct, first_answer_at = v_first, last_answer_at = v_last
   WHERE user_id = p_user_id AND cycle_cohort_id = p_cycle_cohort_id AND page_id = p_page_id AND frozen_at IS NULL;
  IF NOT FOUND THEN
    INSERT INTO medhelp60_simulado_results
      (user_id, cycle_cohort_id, page_id, simulado_number, title, total_questions, answered, correct, first_answer_at, last_answer_at)
    VALUES (p_user_id, p_cycle_cohort_id, p_page_id, v_n, v_title, v_total, v_answered, v_correct, v_first, v_last)
    ON CONFLICT DO NOTHING;
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.medhelp60_record_simulado_result(uuid, smallint, timestamptz, bigint) FROM PUBLIC, anon, authenticated;

-- Removes questions from their page. Answered ones are archived with their answers; the others
-- are deleted. When a page ends with no question at all (a simulado wholly replaced), its open
-- 60D results are closed, so the new version starts its own record.
CREATE OR REPLACE FUNCTION public.archive_or_delete_quiz_questions(p_ids bigint[])
RETURNS TABLE(out_question_id bigint, out_result text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_arch bigint; v_pos int; r record; v_pages bigint[] := '{}';
BEGIN
  SELECT id INTO v_arch FROM pages WHERE slug = 'questoes-arquivadas';
  IF v_arch IS NULL THEN RAISE EXCEPTION 'ARCHIVE_PAGE_MISSING'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('archive_quiz_questions'));
  SELECT COALESCE(max(position), 0) INTO v_pos FROM quiz_questions WHERE page_id = v_arch;

  FOR r IN SELECT q.id, q.page_id FROM quiz_questions q WHERE q.id = ANY(p_ids) AND q.page_id <> v_arch ORDER BY q.id FOR UPDATE LOOP
    v_pages := array_append(v_pages, r.page_id);
    IF EXISTS (SELECT 1 FROM quiz_attempts a WHERE a.question_id = r.id) THEN
      v_pos := v_pos + 1;
      UPDATE quiz_questions
         SET archived_from_page_id = r.page_id, archived_at = now(), page_id = v_arch, position = v_pos
       WHERE id = r.id;
      UPDATE quiz_attempts SET page_id = v_arch WHERE question_id = r.id;
      -- A removed question leaves the Revisão (reversible: suspended, never deleted).
      UPDATE review_schedule SET suspended = true
       WHERE item_type = 'quiz_question' AND item_id = r.id AND suspended = false;
      out_result := 'archived';
    ELSE
      DELETE FROM review_schedule WHERE item_type = 'quiz_question' AND item_id = r.id;
      DELETE FROM quiz_questions WHERE id = r.id;
      out_result := 'deleted';
    END IF;
    out_question_id := r.id;
    RETURN NEXT;
  END LOOP;

  UPDATE medhelp60_simulado_results s
     SET frozen_at = now()
   WHERE s.frozen_at IS NULL
     AND s.page_id = ANY(v_pages)
     AND NOT EXISTS (SELECT 1 FROM quiz_questions q WHERE q.page_id = s.page_id);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.archive_or_delete_quiz_questions(bigint[]) FROM PUBLIC, anon, authenticated;

-- No other path may delete a question students answered (a page delete cascades here too).
-- Deleting a STUDENT still works: their answers go with the account, the question stays.
CREATE OR REPLACE FUNCTION public.quiz_questions_refuse_answered_delete()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF current_setting('app.allow_answered_question_delete', true) = 'on' THEN RETURN OLD; END IF;
  IF EXISTS (SELECT 1 FROM quiz_attempts a WHERE a.question_id = OLD.id) THEN
    RAISE EXCEPTION 'QUESTION_HAS_ANSWERS: question % has student answers; use archive_or_delete_quiz_questions()', OLD.id;
  END IF;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS quiz_questions_refuse_answered_delete ON public.quiz_questions;
CREATE TRIGGER quiz_questions_refuse_answered_delete
  BEFORE DELETE ON public.quiz_questions
  FOR EACH ROW EXECUTE FUNCTION public.quiz_questions_refuse_answered_delete();

-- A page delete reaches the answers FIRST (quiz_attempts.page_id cascades before the question
-- trigger can see them), so the page itself refuses while students have answers on it.
CREATE OR REPLACE FUNCTION public.pages_refuse_answered_delete()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF current_setting('app.allow_answered_question_delete', true) = 'on' THEN RETURN OLD; END IF;
  IF EXISTS (SELECT 1 FROM quiz_attempts a WHERE a.page_id = OLD.id)
     OR EXISTS (SELECT 1 FROM quiz_attempts a JOIN quiz_questions q ON q.id = a.question_id WHERE q.page_id = OLD.id) THEN
    RAISE EXCEPTION 'QUESTION_HAS_ANSWERS: page % has student answers; archive its questions first', OLD.id;
  END IF;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS pages_refuse_answered_delete ON public.pages;
CREATE TRIGGER pages_refuse_answered_delete
  BEFORE DELETE ON public.pages
  FOR EACH ROW EXECUTE FUNCTION public.pages_refuse_answered_delete();

-- ── 2. Backfill: the results that already exist ──────────────────────────────
-- Nobody has passed to a second edition yet, so every answer belongs to the student's turma
-- (0 = staff without a turma). Re-run safe.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT DISTINCT a.user_id, a.page_id,
           COALESCE((SELECT m.cohort_id FROM user_cohort_memberships m JOIN cohorts c ON c.id = m.cohort_id
                      WHERE m.user_id = a.user_id
                      ORDER BY (now() BETWEEN c.membership_starts_at AND c.membership_ends_at) DESC, m.cohort_id DESC
                      LIMIT 1), 0)::smallint AS cycle
      FROM quiz_attempts a
      JOIN pages p ON p.id = a.page_id
     WHERE p.content_module_id = 1 AND p.view = 'simulados' AND p.slug LIKE 'simulado-100q-%'
  LOOP
    PERFORM medhelp60_record_simulado_result(r.user_id, r.cycle, NULL, r.page_id);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
