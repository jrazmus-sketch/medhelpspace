-- rollback-medvoice-npprr-2026-12-07.sql — undoes scripts/apply-medvoice-npprr-2026-12-07.js exactly (rows, ids, pages, order and
-- timestamps), from the `lessons_bk_medvoice_npprr_20261207` and `topic_content_bk_medvoice_npprr_20261207` tables that run created.
-- Run with scripts/run-sql.js (one transaction).
-- The 22 matched lessons get their previous text and recording back; the 4 lessons the delivery created (Crise de Asma, Derrame
-- Parapneumônico e Empiema, Artrite Reumatoide, Espondiloartrites) and their Meu Plano links are removed (their completions and
-- listening points go with them, by CASCADE); the retired "Artrite Infecciosa" and "Osteoartrite" return to the Reumatologia page and
-- position, and the Meu Plano link of Artrite Infecciosa comes back with its original id; the draft page
-- retirados-reumatologia-medvoice is removed when it holds nothing else. Other student records are never touched.

DO $$ BEGIN
  IF to_regclass('public.lessons_bk_medvoice_npprr_20261207') IS NULL OR to_regclass('public.topic_content_bk_medvoice_npprr_20261207') IS NULL THEN
    RAISE EXCEPTION 'backup tables of medvoice_npprr_20261207 not found — nothing changed';
  END IF;
END $$;

-- Meu Plano links of the lessons this delivery created (lesson on one of the four pages and not in the backup).
DELETE FROM topic_content c
 WHERE c.resource_type = 'medvoice'
   AND c.page_id IN (SELECT DISTINCT page_id FROM lessons_bk_medvoice_npprr_20261207)
   AND NOT EXISTS (SELECT 1 FROM lessons_bk_medvoice_npprr_20261207 b WHERE b.id::text = c.question_filter->>'lesson_id');

ALTER TABLE lessons DISABLE TRIGGER USER;

-- Lessons on the four pages that are not in the backup: the 4 created by the delivery.
DELETE FROM lessons l
 WHERE l.page_id IN (SELECT DISTINCT page_id FROM lessons_bk_medvoice_npprr_20261207)
   AND NOT EXISTS (SELECT 1 FROM lessons_bk_medvoice_npprr_20261207 b WHERE b.id = l.id);

-- Page and order first (UNIQUE (page_id, position) is not deferrable: through negative positions), then every column.
UPDATE lessons l SET page_id = b.page_id, position = -b.position
  FROM lessons_bk_medvoice_npprr_20261207 b WHERE b.id = l.id AND (l.page_id, l.position) IS DISTINCT FROM (b.page_id, b.position);
UPDATE lessons SET position = -position WHERE position < 0;
UPDATE lessons l SET (title, body_html, audio_url, audio_added_at, updated_at, audio_duration_seconds, audio_unavailable)
     = (b.title, b.body_html, b.audio_url, b.audio_added_at, b.updated_at, b.audio_duration_seconds, b.audio_unavailable)
  FROM lessons_bk_medvoice_npprr_20261207 b WHERE b.id = l.id;

ALTER TABLE lessons ENABLE TRIGGER USER;

-- The removed Meu Plano link(s), same id and every column.
INSERT INTO topic_content OVERRIDING SYSTEM VALUE SELECT b.* FROM topic_content_bk_medvoice_npprr_20261207 b
 WHERE NOT EXISTS (SELECT 1 FROM topic_content c WHERE c.id = b.id);

DELETE FROM pages p WHERE p.slug = 'retirados-reumatologia-medvoice' AND p.status = 'draft'
   AND NOT EXISTS (SELECT 1 FROM lessons l WHERE l.page_id = p.id);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM lessons l JOIN lessons_bk_medvoice_npprr_20261207 b ON b.id = l.id
              WHERE (l.page_id, l.position, l.title, l.body_html, l.audio_url, l.audio_added_at, l.created_at, l.updated_at, l.audio_duration_seconds, l.audio_unavailable)
                    IS DISTINCT FROM (b.page_id, b.position, b.title, b.body_html, b.audio_url, b.audio_added_at, b.created_at, b.updated_at, b.audio_duration_seconds, b.audio_unavailable))
     OR (SELECT count(*) FROM lessons l WHERE l.page_id IN (SELECT DISTINCT page_id FROM lessons_bk_medvoice_npprr_20261207)) <> (SELECT count(*) FROM lessons_bk_medvoice_npprr_20261207)
     OR EXISTS (SELECT 1 FROM topic_content_bk_medvoice_npprr_20261207 b LEFT JOIN topic_content c ON c.id = b.id
                 WHERE c.id IS NULL OR (to_jsonb(c) - 'updated_at') IS DISTINCT FROM (to_jsonb(b) - 'updated_at')) THEN
    RAISE EXCEPTION 'rollback did not restore every lesson and link — nothing changed';
  END IF;
END $$;

DROP TABLE lessons_bk_medvoice_npprr_20261207;
DROP TABLE topic_content_bk_medvoice_npprr_20261207;
