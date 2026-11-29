-- Rollback of scripts/apply-questoes-186-2026-11-28.js (the 186 official questions, Karina 28/11/2026).
-- Restores from the *_bk_q186_20261128 tables. ONE transaction (run with scripts/run-sql.js).
-- REFUSES to run when a student already answered one of the 186: an answered question is never deleted (archive it instead).
DO $$ BEGIN
  IF to_regclass('public.quiz_questions_bk_q186_20261128') IS NULL OR to_regclass('public.exam_questions_bk_q186_20261128') IS NULL
     OR to_regclass('public.topics_bk_q186_20261128') IS NULL OR to_regclass('public.topic_content_bk_q186_20261128') IS NULL
     OR to_regclass('public.pages_bk_q186_20261128') IS NULL OR to_regclass('public.nav_items_bk_q186_20261128') IS NULL THEN
    RAISE EXCEPTION 'backup tables *_bk_q186_20261128 not found - nothing changed';
  END IF;
END $$;

-- the 186 = records created by the publication for originals that had no record before
CREATE TEMP TABLE _new_q ON COMMIT DROP AS
  SELECT q.id FROM quiz_questions q JOIN exam_questions_bk_q186_20261128 b ON b.id = q.exam_question_id
   WHERE b.topic_status = 'proposto' AND q.id NOT IN (SELECT id FROM quiz_questions_bk_q186_20261128);
DO $$ BEGIN
  IF (SELECT count(*) FROM _new_q) <> 186 THEN RAISE EXCEPTION 'expected the 186 published records, found % - nothing changed', (SELECT count(*) FROM _new_q); END IF;
  IF EXISTS (SELECT 1 FROM quiz_attempts a WHERE a.question_id IN (SELECT id FROM _new_q)) THEN
    RAISE EXCEPTION 'one of the 186 questions already has answers - an answered question is never deleted; nothing changed';
  END IF;
END $$;
DELETE FROM review_schedule r WHERE r.item_type = 'quiz_question' AND r.item_id IN (SELECT id FROM _new_q);
DELETE FROM quiz_questions WHERE id IN (SELECT id FROM _new_q);

-- records that were there before go back to their section and position
UPDATE quiz_questions q SET position = q.position + 10000 WHERE q.id IN (SELECT id FROM quiz_questions_bk_q186_20261128);
UPDATE quiz_questions q SET page_id = b.page_id, position = b.position FROM quiz_questions_bk_q186_20261128 b WHERE b.id = q.id;

-- originals: topic, status and note as they were
UPDATE exam_questions e SET topic_id = b.topic_id, topic_status = b.topic_status, topic_note = b.topic_note, updated_at = b.updated_at
  FROM exam_questions_bk_q186_20261128 b
 WHERE b.id = e.id AND (e.topic_id, e.topic_status, e.topic_note) IS DISTINCT FROM (b.topic_id, b.topic_status, b.topic_note);

-- Meu Plano links, topics, hub cards and sections created by the publication
DELETE FROM topic_content c WHERE c.id NOT IN (SELECT id FROM topic_content_bk_q186_20261128);
DELETE FROM topics t WHERE t.id NOT IN (SELECT id FROM topics_bk_q186_20261128);
DELETE FROM nav_items n
 WHERE n.source_page_id IN (SELECT source_page_id FROM nav_items_bk_q186_20261128) AND n.id NOT IN (SELECT id FROM nav_items_bk_q186_20261128);
DELETE FROM pages p WHERE p.id NOT IN (SELECT id FROM pages_bk_q186_20261128) AND p.notes LIKE 'Karina 28/11/2026 (186 questões oficiais)%';
UPDATE pages p SET status = b.status, notes = b.notes, updated_at = b.updated_at FROM pages_bk_q186_20261128 b
 WHERE b.id = p.id AND (p.status, p.notes) IS DISTINCT FROM (b.status, b.notes);

SELECT refresh_topic_incidence();

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM quiz_questions_bk_q186_20261128 b LEFT JOIN quiz_questions q ON q.id = b.id
              WHERE q.id IS NULL OR (q.page_id, q.position, q.question, q.answers::text, coalesce(q.explanation_html, ''), coalesce(q.media_url, ''), q.exam_question_id)
                    IS DISTINCT FROM (b.page_id, b.position, b.question, b.answers::text, coalesce(b.explanation_html, ''), coalesce(b.media_url, ''), b.exam_question_id)) THEN
    RAISE EXCEPTION 'rollback did not restore the questions that were there before';
  END IF;
  IF EXISTS (SELECT 1 FROM exam_questions e FULL JOIN exam_questions_bk_q186_20261128 b ON b.id = e.id
              WHERE e.id IS NULL OR b.id IS NULL OR (e.topic_id, e.topic_status, e.topic_note, e.annulled) IS DISTINCT FROM (b.topic_id, b.topic_status, b.topic_note, b.annulled)) THEN
    RAISE EXCEPTION 'rollback did not restore the originals';
  END IF;
  IF EXISTS (SELECT 1 FROM topics t FULL JOIN topics_bk_q186_20261128 b ON b.id = t.id
              WHERE t.id IS NULL OR b.id IS NULL OR (t.name, t.slug, t.specialty_id, t.source_page_id, t.incidence_count) IS DISTINCT FROM (b.name, b.slug, b.specialty_id, b.source_page_id, b.incidence_count)) THEN
    RAISE EXCEPTION 'rollback did not restore the topics (or their incidence)';
  END IF;
  IF EXISTS (SELECT 1 FROM topic_content c FULL JOIN topic_content_bk_q186_20261128 b ON b.id = c.id
              WHERE c.id IS NULL OR b.id IS NULL OR (c.topic_id, c.resource_type, c.page_id, c.question_filter, c.flashcard_group_id) IS DISTINCT FROM (b.topic_id, b.resource_type, b.page_id, b.question_filter, b.flashcard_group_id)) THEN
    RAISE EXCEPTION 'rollback did not restore the Meu Plano links';
  END IF;
  IF EXISTS (SELECT 1 FROM pages p FULL JOIN pages_bk_q186_20261128 b ON b.id = p.id
              WHERE p.id IS NULL OR b.id IS NULL OR (p.slug, p.title, p.status, p.parent_id, p.specialty_id, p.notes) IS DISTINCT FROM (b.slug, b.title, b.status, b.parent_id, b.specialty_id, b.notes)) THEN
    RAISE EXCEPTION 'rollback did not restore the pages';
  END IF;
  IF EXISTS (SELECT 1 FROM nav_items_bk_q186_20261128 b LEFT JOIN nav_items n ON n.id = b.id WHERE n.id IS NULL OR (n.source_page_id, n.target_page_id, n.position, n.label) IS DISTINCT FROM (b.source_page_id, b.target_page_id, b.position, b.label))
     OR (SELECT count(*) FROM nav_items n WHERE n.source_page_id IN (SELECT source_page_id FROM nav_items_bk_q186_20261128)) <> (SELECT count(*) FROM nav_items_bk_q186_20261128) THEN
    RAISE EXCEPTION 'rollback did not restore the hub cards';
  END IF;
  IF (SELECT count(*) FILTER (WHERE registered) FROM exam_question_registry) <> 914 OR (SELECT sum(incidence_count) FROM topics) <> 914 THEN
    RAISE EXCEPTION 'rollback: registered originals / incidence are not back to 914';
  END IF;
END $$;

DROP TABLE quiz_questions_bk_q186_20261128;
DROP TABLE exam_questions_bk_q186_20261128;
DROP TABLE topics_bk_q186_20261128;
DROP TABLE topic_content_bk_q186_20261128;
DROP TABLE pages_bk_q186_20261128;
DROP TABLE nav_items_bk_q186_20261128;
NOTIFY pgrst, 'reload schema';
