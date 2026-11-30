-- Rollback of schema-patch-quiz-attempt-study-topic.sql. Roll the CODE back first (the app writes the column).
-- The answers themselves are untouched; only the record of the topic studied is dropped.
ALTER TABLE public.quiz_attempts DROP CONSTRAINT IF EXISTS quiz_attempts_study_topic_id_fkey;
ALTER TABLE public.quiz_attempts DROP COLUMN IF EXISTS study_topic_id;
NOTIFY pgrst, 'reload schema';
