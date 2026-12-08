-- Rollback of schema-patch-medvoice-nomes-vinculos-2026-12-07.sql: the 11 lesson titles and 7 stored copies go back to
-- what they were (from *_bk_medvoice_nomes_20261207) and the 7 direct links of group D are removed (no table references
-- topic_content; completions and listening points are by lesson and are kept).
-- Run inside ONE transaction. Run BEFORE the rollback of schema-patch-titulos-aba4-2026-11-30.sql if both are undone.
SET LOCAL lock_timeout = '3s';
DO $$ BEGIN
  IF to_regclass('public.lessons_bk_medvoice_nomes_20261207') IS NULL THEN RAISE EXCEPTION 'backup tables *_bk_medvoice_nomes_20261207 not found - nothing changed'; END IF;
END $$;
DELETE FROM topic_content c
 WHERE c.resource_type = 'medvoice' AND c.note = 'Karina 08/12/2026 (conferência final do MedVoice, vínculo direto)'
   AND (c.question_filter->>'lesson_id')::bigint IN (482, 516, 554, 568, 571, 587, 593);
UPDATE lessons l SET title = b.title FROM lessons_bk_medvoice_nomes_20261207 b WHERE b.id = l.id AND l.title IS DISTINCT FROM b.title;
UPDATE topic_content c SET question_filter = b.question_filter FROM topic_content_bk_medvoice_nomes_20261207 b
 WHERE b.id = c.id AND c.question_filter IS DISTINCT FROM b.question_filter;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM lessons l JOIN lessons_bk_medvoice_nomes_20261207 b ON b.id = l.id WHERE l.title IS DISTINCT FROM b.title)
  OR EXISTS (SELECT 1 FROM topic_content c JOIN topic_content_bk_medvoice_nomes_20261207 b ON b.id = c.id WHERE c.question_filter IS DISTINCT FROM b.question_filter)
  OR EXISTS (SELECT 1 FROM topic_content c WHERE c.resource_type = 'medvoice' AND (c.question_filter->>'lesson_id')::bigint IN (482, 516, 554, 568, 571, 587, 593)) THEN
    RAISE EXCEPTION 'rollback did not restore every title, copy and link';
  END IF;
END $$;
DROP TABLE lessons_bk_medvoice_nomes_20261207;
DROP TABLE topic_content_bk_medvoice_nomes_20261207;
NOTIFY pgrst, 'reload schema';
