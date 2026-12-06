-- Rollback of schema-patch-microangiopatias-vinculo-2026-12-05.sql: puts the secondary link back from the backup.
INSERT INTO exam_question_secondary_topics
  SELECT * FROM exam_question_secondary_topics_bk_micro_20261205
  ON CONFLICT DO NOTHING;
