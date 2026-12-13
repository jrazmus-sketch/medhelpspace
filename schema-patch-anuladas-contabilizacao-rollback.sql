-- Rollback of schema-patch-anuladas-contabilizacao.sql (Karina 2026-12-11).
--
-- Lifts every Revisão hold (the schedules return exactly as they were), removes the triggers and functions and
-- restores medhelp60_record_simulado_result. REFUSES while an annulled answer exists (quiz_attempts.annulled = true):
-- those rows have is_correct NULL and cannot go back under NOT NULL without inventing a verdict — answers are never
-- rewritten or deleted. The added columns stay (harmless defaults); a code-only revert keeps working with them.

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.quiz_attempts WHERE annulled) THEN
    RAISE EXCEPTION 'rollback refused: annulled answers are recorded (quiz_attempts.annulled); revert the code only';
  END IF;
END $$;

-- Revisão holds lifted (exactly the schedules this patch suspended).
-- (re-runnable: after a first rollback the holds table is gone and there is nothing to lift)
DO $$
BEGIN
  IF to_regclass('public.review_schedule_annulment_holds') IS NOT NULL THEN
    UPDATE public.review_schedule rs SET suspended = false
      FROM public.review_schedule_annulment_holds h
     WHERE rs.id = h.schedule_id AND rs.suspended;
  END IF;
END $$;
DROP TRIGGER IF EXISTS exam_questions_annulment_review_holds ON public.exam_questions;
DROP FUNCTION IF EXISTS public.exam_questions_annulment_review_holds();
DROP FUNCTION IF EXISTS public.review_hold_annulled_question(bigint);
DROP FUNCTION IF EXISTS public.review_release_annulled_question(bigint);
DROP TABLE IF EXISTS public.review_schedule_annulment_holds;

DROP TRIGGER IF EXISTS quiz_attempts_classify_annulled ON public.quiz_attempts;
DROP FUNCTION IF EXISTS public.quiz_attempts_classify_annulled();
ALTER TABLE public.quiz_attempts DROP CONSTRAINT IF EXISTS quiz_attempts_annulled_unscored;
ALTER TABLE public.quiz_attempts DROP CONSTRAINT IF EXISTS quiz_attempts_annulled_no_error_category;
ALTER TABLE public.quiz_attempts ALTER COLUMN is_correct SET NOT NULL;

CREATE OR REPLACE FUNCTION public.medhelp60_record_simulado_result(p_user_id uuid, p_cycle_cohort_id smallint, p_since timestamp with time zone, p_page_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;

COMMIT;
