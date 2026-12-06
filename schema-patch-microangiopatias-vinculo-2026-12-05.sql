-- Microangiopatias Trombóticas — remove the incorrect SECONDARY link of 2023.1 Q11 (Karina 2026-12-02, item 2).
-- The question is about immune thrombocytopenia; thrombotic microangiopathies appear only as wrong options.
-- Its materials were archived in P29, so the topic must not stay programmable in Meu Plano: 239 → 238.
--
-- Touches ONE row of exam_question_secondary_topics (411, 54). Nothing else:
--   * the question (exam_questions 411), its primary topic (47), statement, options, key, comment — untouched;
--   * incidence / ranking / bands are computed from PRIMARY topics only (P20 triggers live on exam_questions,
--     none on this table) — untouched;
--   * quiz_attempts, review_schedule, lesson/plan history — untouched (no row references this link);
--   * topic 54 itself stays (archived materials are not restored, nothing else is reclassified).
-- Backup: exam_question_secondary_topics_bk_micro_20261205. Rollback: schema-patch-microangiopatias-vinculo-2026-12-05-rollback.sql.
-- Idempotent: a second run finds no row and changes nothing. Run with scripts/run-sql.js (one transaction).


CREATE TABLE IF NOT EXISTS exam_question_secondary_topics_bk_micro_20261205 AS
  SELECT * FROM exam_question_secondary_topics WHERE exam_question_id = 411 AND topic_id = 54;
REVOKE ALL ON exam_question_secondary_topics_bk_micro_20261205 FROM anon, authenticated;

DO $$
DECLARE
  q record;
  n int;
BEGIN
  SELECT id, edition, number, topic_id INTO q FROM exam_questions WHERE id = 411;
  IF q.id IS NULL OR q.edition <> '2023.1' OR q.number <> 11 THEN
    RAISE EXCEPTION 'exam_questions 411 is not 2023.1 Q11 (found %) — refusing', q;
  END IF;
  IF q.topic_id = 54 THEN
    RAISE EXCEPTION 'the PRIMARY topic of 2023.1 Q11 is Microangiopatias — this patch only removes a secondary link';
  END IF;

  DELETE FROM exam_question_secondary_topics WHERE exam_question_id = 411 AND topic_id = 54;
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE 'secondary link (411, 54) removed: % row(s)', n;

  IF EXISTS (SELECT 1 FROM topic_question_links WHERE topic_id = 54) THEN
    RAISE NOTICE 'topic 54 still has other question links — it stays programmable';
  END IF;
END $$;

