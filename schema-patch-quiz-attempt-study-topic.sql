-- schema-patch-quiz-attempt-study-topic.sql
-- Meu Plano (Karina 2026-11-29): each NEW answer records the topic the student was studying when it
-- was given (opened from Meu Plano / the Roteiro: ?tema= or ?estudo=). The plan uses it to tell which
-- topic an answer BEGAN when the question is shared by several topics.
--
-- Additive: one nullable column, no default, no backfill — answers given before stay exactly as they
-- are (NULL = "the topic was not recorded"; nothing is presumed for them). Rollback: -rollback.sql.
-- Never wait in the lock queue in front of the site's own queries: give up after 3 s (nothing is changed; run again).
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.quiz_attempts ADD COLUMN IF NOT EXISTS study_topic_id bigint;

COMMENT ON COLUMN public.quiz_attempts.study_topic_id IS
  'topics.id the student was studying when this answer was given (Meu Plano link). NULL = not recorded (older answers, or a page opened outside a topic).';

-- The topic may be deleted later: the answer stays, only the mark goes. NOT VALID: no scan of the
-- existing rows (they are all NULL), so the lock on quiz_attempts is held for an instant only.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quiz_attempts_study_topic_id_fkey') THEN
    ALTER TABLE public.quiz_attempts
      ADD CONSTRAINT quiz_attempts_study_topic_id_fkey FOREIGN KEY (study_topic_id) REFERENCES public.topics(id) ON DELETE SET NULL NOT VALID;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
