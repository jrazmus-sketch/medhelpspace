-- Questões anuladas pelo Inep — contabilização (Karina 2026-12-11, message 1a26770f767ffb01, answer 2 SIM).
-- TEST ENVIRONMENT ONLY until Karina authorizes production (it ships together with the annulled presentation fix).
--
-- Her rule: an answer to a question annulled by Inep is recorded (the activity counts) and marked as an answer to an
-- annulled question, but it is neither a hit nor a miss, it stays out of the denominator of every percentage, and it
-- never schedules a Revisão. Answers recorded before this rule are NOT recalculated.
--
--   1. quiz_attempts.annulled (new, default false) + is_correct nullable. An annulled answer is stored with
--      annulled = true and is_correct = NULL; a CHECK keeps the two in step. A BEFORE INSERT trigger decides it from
--      the question's registration (exam_questions.annulled) at the moment of the answer, whatever the client sent —
--      the classification never depends on the browser. Existing rows: annulled = false, is_correct unchanged.
--   2. medhelp60_simulado_results.annulled (new, default 0): how many of the answered questions of a Simulado 100Q
--      were annulled answers; the percentage is correct / (answered − annulled). Rows written before: 0 (unchanged,
--      frozen results are never touched). medhelp60_record_simulado_result counts it.
--   3. Revisão: the schedules of a question annulled later are put ON HOLD — review_schedule.suspended = true, the
--      schedule row (interval, ease, lapses, dates) kept as it is, and the hold written down in
--      review_schedule_annulment_holds so that it can be lifted exactly. A trigger on exam_questions.annulled holds
--      them when a question is annulled (any path: Editor completo, import, SQL) and lifts only its own holds when
--      the annulment is reverted. The questions already annulled get the same hold now (the student is never asked to
--      "recover" an error on an annulled question; nothing is deleted).
--
-- Rollback: schema-patch-anuladas-contabilizacao-rollback.sql.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- ── 1. quiz_attempts ────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.quiz_attempts ADD COLUMN IF NOT EXISTS annulled boolean NOT NULL DEFAULT false;
ALTER TABLE public.quiz_attempts ALTER COLUMN is_correct DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quiz_attempts_annulled_unscored') THEN
    ALTER TABLE public.quiz_attempts ADD CONSTRAINT quiz_attempts_annulled_unscored
      CHECK ((annulled AND is_correct IS NULL) OR (NOT annulled AND is_correct IS NOT NULL)) NOT VALID;
  END IF;
END $$;
ALTER TABLE public.quiz_attempts VALIDATE CONSTRAINT quiz_attempts_annulled_unscored;
-- An annulled answer is not an error, so it never carries an error classification ("Por que errei?").
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quiz_attempts_annulled_no_error_category') THEN
    ALTER TABLE public.quiz_attempts ADD CONSTRAINT quiz_attempts_annulled_no_error_category
      CHECK (NOT annulled OR error_category IS NULL) NOT VALID;
  END IF;
END $$;
ALTER TABLE public.quiz_attempts VALIDATE CONSTRAINT quiz_attempts_annulled_no_error_category;

COMMENT ON COLUMN public.quiz_attempts.annulled IS
  'Answer to a question annulled by Inep at the moment of the answer (Karina 2026-12-11): recorded, is_correct NULL, '
  'never a hit or a miss, out of every percentage, no Revisão. Set by quiz_attempts_classify_annulled.';

CREATE OR REPLACE FUNCTION public.quiz_attempts_classify_annulled()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM quiz_questions q JOIN exam_questions e ON e.id = q.exam_question_id
     WHERE q.id = NEW.question_id AND e.annulled
  ) THEN
    NEW.annulled := true;
    NEW.is_correct := NULL;
    NEW.error_category := NULL;
  ELSE
    NEW.annulled := false;
    IF NEW.is_correct IS NULL THEN
      RAISE EXCEPTION 'quiz_attempts: is_correct is required for a question that is not annulled' USING ERRCODE = '23502';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.quiz_attempts_classify_annulled() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS quiz_attempts_classify_annulled ON public.quiz_attempts;
CREATE TRIGGER quiz_attempts_classify_annulled
  BEFORE INSERT ON public.quiz_attempts
  FOR EACH ROW EXECUTE FUNCTION public.quiz_attempts_classify_annulled();

-- ── 2. MedHelp 60D — Simulados 100Q ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.medhelp60_simulado_results ADD COLUMN IF NOT EXISTS annulled integer NOT NULL DEFAULT 0;
COMMENT ON COLUMN public.medhelp60_simulado_results.annulled IS
  'Answered questions whose latest answer was an annulled answer (Karina 2026-12-11). Percentage = correct / (answered - annulled).';

CREATE OR REPLACE FUNCTION public.medhelp60_record_simulado_result(p_user_id uuid, p_cycle_cohort_id smallint, p_since timestamp with time zone, p_page_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_title text; v_slug text; v_total int; v_answered int; v_correct int; v_annulled int; v_first timestamptz; v_last timestamptz;
  v_n int;
BEGIN
  SELECT p.title, p.slug INTO v_title, v_slug
    FROM pages p
   WHERE p.id = p_page_id AND p.content_module_id = 1 AND p.view = 'simulados' AND p.slug LIKE 'simulado-100q-%';
  IF NOT FOUND THEN RETURN; END IF;
  v_n := NULLIF(regexp_replace(v_slug, '^simulado-100q-', ''), '')::int;

  SELECT count(*) INTO v_total FROM quiz_questions WHERE page_id = p_page_id;

  SELECT count(*), count(*) FILTER (WHERE l.is_correct), count(*) FILTER (WHERE l.annulled), min(l.first_at), max(l.created_at)
    INTO v_answered, v_correct, v_annulled, v_first, v_last
    FROM (
      SELECT DISTINCT ON (a.question_id) a.question_id, a.is_correct, a.annulled, a.created_at,
             min(a.created_at) OVER (PARTITION BY a.question_id) AS first_at
        FROM quiz_attempts a
       WHERE a.user_id = p_user_id AND a.page_id = p_page_id
         AND (p_since IS NULL OR a.created_at >= p_since)
       ORDER BY a.question_id, a.created_at DESC, a.id DESC
    ) l;
  IF v_answered = 0 THEN RETURN; END IF;

  UPDATE medhelp60_simulado_results
     SET title = v_title, simulado_number = v_n, total_questions = v_total,
         answered = v_answered, correct = v_correct, annulled = v_annulled,
         first_answer_at = v_first, last_answer_at = v_last
   WHERE user_id = p_user_id AND cycle_cohort_id = p_cycle_cohort_id AND page_id = p_page_id AND frozen_at IS NULL;
  IF NOT FOUND THEN
    INSERT INTO medhelp60_simulado_results
      (user_id, cycle_cohort_id, page_id, simulado_number, title, total_questions, answered, correct, annulled,
       first_answer_at, last_answer_at)
    VALUES (p_user_id, p_cycle_cohort_id, p_page_id, v_n, v_title, v_total, v_answered, v_correct, v_annulled,
            v_first, v_last)
    ON CONFLICT DO NOTHING;
  END IF;
END;
$function$;

-- ── 3. Revisão — holds for annulled questions ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.review_schedule_annulment_holds (
  schedule_id      bigint PRIMARY KEY REFERENCES public.review_schedule(id) ON DELETE CASCADE,
  exam_question_id bigint NOT NULL REFERENCES public.exam_questions(id) ON DELETE CASCADE,
  held_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS review_schedule_annulment_holds_exam_idx
  ON public.review_schedule_annulment_holds (exam_question_id);
ALTER TABLE public.review_schedule_annulment_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.review_schedule_annulment_holds FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.review_schedule_annulment_holds IS
  'Revisão schedules suspended because their question was annulled by Inep (Karina 2026-12-11). Lifted only by the '
  'reversal of that annulment; the schedule row itself is never deleted or reset.';

CREATE OR REPLACE FUNCTION public.review_hold_annulled_question(p_exam_question_id bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_n integer;
BEGIN
  INSERT INTO review_schedule_annulment_holds (schedule_id, exam_question_id)
  SELECT rs.id, p_exam_question_id
    FROM review_schedule rs
    JOIN quiz_questions q ON q.id = rs.item_id
   WHERE rs.item_type = 'quiz_question' AND q.exam_question_id = p_exam_question_id AND NOT rs.suspended
  ON CONFLICT (schedule_id) DO NOTHING;

  UPDATE review_schedule rs SET suspended = true
    FROM review_schedule_annulment_holds h
   WHERE h.exam_question_id = p_exam_question_id AND rs.id = h.schedule_id AND NOT rs.suspended;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_release_annulled_question(p_exam_question_id bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_n integer;
BEGIN
  UPDATE review_schedule rs SET suspended = false
    FROM review_schedule_annulment_holds h
   WHERE h.exam_question_id = p_exam_question_id AND rs.id = h.schedule_id AND rs.suspended;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM review_schedule_annulment_holds WHERE exam_question_id = p_exam_question_id;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.review_hold_annulled_question(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.review_release_annulled_question(bigint) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.exam_questions_annulment_review_holds()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.annulled AND NOT OLD.annulled THEN
    PERFORM review_hold_annulled_question(NEW.id);
  ELSIF OLD.annulled AND NOT NEW.annulled THEN
    PERFORM review_release_annulled_question(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.exam_questions_annulment_review_holds() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS exam_questions_annulment_review_holds ON public.exam_questions;
CREATE TRIGGER exam_questions_annulment_review_holds
  AFTER UPDATE OF annulled ON public.exam_questions
  FOR EACH ROW WHEN (OLD.annulled IS DISTINCT FROM NEW.annulled)
  EXECUTE FUNCTION public.exam_questions_annulment_review_holds();

-- The questions already annulled: the same hold, now (idempotent — a schedule already held or suspended is skipped).
DO $$
DECLARE v_held integer := 0;
BEGIN
  SELECT coalesce(sum(public.review_hold_annulled_question(e.id)), 0) INTO v_held FROM public.exam_questions e WHERE e.annulled;
  RAISE NOTICE 'Revisão schedules of annulled questions put on hold: %', v_held;
END $$;

COMMIT;
