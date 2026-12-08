-- Rollback of schema-patch-ivas-trm-2026-12-08.sql: removes the IVAS topic and its 2 links (no question, completion or
-- listening point references a topic) and returns lesson 531 and link 502 to Cirurgia Geral (from the backup tables).
-- Run inside ONE transaction.
SET LOCAL lock_timeout = '3s';
DO $$ BEGIN
  IF to_regclass('public.lessons_bk_ivas_trm_20261208') IS NULL THEN RAISE EXCEPTION 'backup tables *_bk_ivas_trm_20261208 not found - nothing changed'; END IF;
END $$;
DELETE FROM topic_content WHERE topic_id = (SELECT id FROM topics WHERE slug = 'infeccoes-das-vias-aereas-superiores');
DELETE FROM topic_incidence_changes WHERE topic_id = (SELECT id FROM topics WHERE slug = 'infeccoes-das-vias-aereas-superiores');
DELETE FROM topics WHERE slug = 'infeccoes-das-vias-aereas-superiores';
UPDATE lessons l SET page_id = b.page_id, position = b.position FROM lessons_bk_ivas_trm_20261208 b WHERE b.id = l.id;
UPDATE topic_content c SET page_id = b.page_id FROM topic_content_bk_ivas_trm_20261208 b WHERE b.id = c.id;
UPDATE lesson_completions SET page_id = 3654 WHERE lesson_id = 531 AND page_id = 3640;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM topics WHERE slug = 'infeccoes-das-vias-aereas-superiores')
  OR NOT EXISTS (SELECT 1 FROM lessons WHERE id = 531 AND page_id = 3654 AND position = 25)
  OR NOT EXISTS (SELECT 1 FROM topic_content WHERE id = 502 AND page_id = 3654) THEN
    RAISE EXCEPTION 'rollback did not restore the previous state';
  END IF;
END $$;
DROP TABLE lessons_bk_ivas_trm_20261208;
DROP TABLE topic_content_bk_ivas_trm_20261208;
NOTIFY pgrst, 'reload schema';
