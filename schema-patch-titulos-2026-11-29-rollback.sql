-- Rollback of schema-patch-titulos-2026-11-29.sql: every name goes back to what it was (from *_bk_titulos_20261129).
-- Only the NAME columns are restored, so anything changed afterwards elsewhere is kept.
SET LOCAL lock_timeout = '3s';
DO $$ BEGIN
  IF to_regclass('public.pages_bk_titulos_20261129') IS NULL THEN RAISE EXCEPTION 'backup tables *_bk_titulos_20261129 not found - nothing changed'; END IF;
END $$;
UPDATE flashcard_groups g SET label = b.label FROM flashcard_groups_bk_titulos_20261129 b WHERE b.id = g.id AND g.label IS DISTINCT FROM b.label;
UPDATE flashcard_items g SET group_label = b.group_label FROM flashcard_items_bk_titulos_20261129 b WHERE b.id = g.id AND g.group_label IS DISTINCT FROM b.group_label;
UPDATE flashcard_theme_topics m SET group_label = b.group_label FROM flashcard_theme_topics_bk_titulos_20261129 b
 WHERE b.group_id = m.group_id AND m.group_label IS DISTINCT FROM b.group_label;
UPDATE nav_items n SET label = b.label FROM nav_items_bk_titulos_20261129 b WHERE b.id = n.id AND n.label IS DISTINCT FROM b.label;
UPDATE pages p SET title = b.title FROM pages_bk_titulos_20261129 b WHERE b.id = p.id AND p.title IS DISTINCT FROM b.title;
UPDATE topics t SET name = b.name FROM topics_bk_titulos_20261129 b WHERE b.id = t.id AND t.name IS DISTINCT FROM b.name;
UPDATE lessons l SET title = b.title FROM lessons_bk_titulos_20261129 b WHERE b.id = l.id AND l.title IS DISTINCT FROM b.title;
UPDATE topic_content c SET question_filter = b.question_filter FROM topic_content_bk_titulos_20261129 b
 WHERE b.id = c.id AND c.question_filter IS DISTINCT FROM b.question_filter;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pages p JOIN pages_bk_titulos_20261129 b ON b.id = p.id WHERE p.title IS DISTINCT FROM b.title)
  OR EXISTS (SELECT 1 FROM nav_items p JOIN nav_items_bk_titulos_20261129 b ON b.id = p.id WHERE p.label IS DISTINCT FROM b.label)
  OR EXISTS (SELECT 1 FROM topics p JOIN topics_bk_titulos_20261129 b ON b.id = p.id WHERE p.name IS DISTINCT FROM b.name)
  OR EXISTS (SELECT 1 FROM lessons p JOIN lessons_bk_titulos_20261129 b ON b.id = p.id WHERE p.title IS DISTINCT FROM b.title)
  OR EXISTS (SELECT 1 FROM flashcard_groups p JOIN flashcard_groups_bk_titulos_20261129 b ON b.id = p.id WHERE p.label IS DISTINCT FROM b.label)
  OR EXISTS (SELECT 1 FROM flashcard_items p JOIN flashcard_items_bk_titulos_20261129 b ON b.id = p.id WHERE p.group_label IS DISTINCT FROM b.group_label)
  OR EXISTS (SELECT 1 FROM topic_content p JOIN topic_content_bk_titulos_20261129 b ON b.id = p.id WHERE p.question_filter IS DISTINCT FROM b.question_filter) THEN
    RAISE EXCEPTION 'rollback did not restore every name';
  END IF;
END $$;
DROP TABLE pages_bk_titulos_20261129;
DROP TABLE nav_items_bk_titulos_20261129;
DROP TABLE topics_bk_titulos_20261129;
DROP TABLE lessons_bk_titulos_20261129;
DROP TABLE flashcard_groups_bk_titulos_20261129;
DROP TABLE flashcard_items_bk_titulos_20261129;
DROP TABLE topic_content_bk_titulos_20261129;
DROP TABLE flashcard_theme_topics_bk_titulos_20261129;
NOTIFY pgrst, 'reload schema';
