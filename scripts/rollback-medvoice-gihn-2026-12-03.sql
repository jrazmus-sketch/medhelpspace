-- rollback-medvoice-gihn-2026-12-03.sql — undoes scripts/apply-medvoice-gihn-2026-12-03.js exactly (rows, ids, pages, order and
-- timestamps), from the `lessons_bk_medvoice_gihn_20261203` table that run created. Run with scripts/run-sql.js (one transaction).
-- The 23 lessons get their previous text and recording back; the retired "Toxoplasmose" returns to its Infectologia page and
-- position; the draft page retirados-infectologia-medvoice is removed when it holds nothing else. Student records are never touched.

DO $$ BEGIN
  IF to_regclass('public.lessons_bk_medvoice_gihn_20261203') IS NULL THEN
    RAISE EXCEPTION 'backup table lessons_bk_medvoice_gihn_20261203 not found — nothing changed';
  END IF;
END $$;

ALTER TABLE lessons DISABLE TRIGGER USER;

-- Lessons on the four pages that are not in the backup (none expected).
DELETE FROM lessons l
 WHERE l.page_id IN (SELECT DISTINCT page_id FROM lessons_bk_medvoice_gihn_20261203)
   AND NOT EXISTS (SELECT 1 FROM lessons_bk_medvoice_gihn_20261203 b WHERE b.id = l.id);

-- Page and order first (UNIQUE (page_id, position) is not deferrable: through negative positions), then every column.
UPDATE lessons l SET page_id = b.page_id, position = -b.position
  FROM lessons_bk_medvoice_gihn_20261203 b WHERE b.id = l.id AND (l.page_id, l.position) IS DISTINCT FROM (b.page_id, b.position);
UPDATE lessons SET position = -position WHERE position < 0;
UPDATE lessons l SET (title, body_html, audio_url, audio_added_at, updated_at, audio_duration_seconds, audio_unavailable)
     = (b.title, b.body_html, b.audio_url, b.audio_added_at, b.updated_at, b.audio_duration_seconds, b.audio_unavailable)
  FROM lessons_bk_medvoice_gihn_20261203 b WHERE b.id = l.id;

ALTER TABLE lessons ENABLE TRIGGER USER;

DELETE FROM pages p WHERE p.slug = 'retirados-infectologia-medvoice' AND p.status = 'draft'
   AND NOT EXISTS (SELECT 1 FROM lessons l WHERE l.page_id = p.id);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM lessons l JOIN lessons_bk_medvoice_gihn_20261203 b ON b.id = l.id
              WHERE (l.page_id, l.position, l.title, l.body_html, l.audio_url, l.audio_added_at, l.created_at, l.updated_at, l.audio_duration_seconds, l.audio_unavailable)
                    IS DISTINCT FROM (b.page_id, b.position, b.title, b.body_html, b.audio_url, b.audio_added_at, b.created_at, b.updated_at, b.audio_duration_seconds, b.audio_unavailable))
     OR (SELECT count(*) FROM lessons l WHERE l.page_id IN (SELECT DISTINCT page_id FROM lessons_bk_medvoice_gihn_20261203)) <> (SELECT count(*) FROM lessons_bk_medvoice_gihn_20261203) THEN
    RAISE EXCEPTION 'rollback did not restore every lesson — nothing changed';
  END IF;
END $$;

DROP TABLE lessons_bk_medvoice_gihn_20261203;
