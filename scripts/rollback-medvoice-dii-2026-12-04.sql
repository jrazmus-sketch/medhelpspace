-- rollback-medvoice-dii-2026-12-04.sql — undoes scripts/apply-medvoice-dii-2026-12-04.js exactly, from the
-- `lessons_bk_medvoice_dii_20261204` table that run created: "Doenças Inflamatórias Intestinais" gets its previous text,
-- recording, length and timestamps back. Run with scripts/run-sql.js (one transaction). Student records are never touched.

DO $$ BEGIN
  IF to_regclass('public.lessons_bk_medvoice_dii_20261204') IS NULL THEN
    RAISE EXCEPTION 'backup table lessons_bk_medvoice_dii_20261204 not found — nothing changed';
  END IF;
  IF (SELECT count(*) FROM lessons_bk_medvoice_dii_20261204) <> 1 THEN
    RAISE EXCEPTION 'backup table must hold exactly one lesson — nothing changed';
  END IF;
END $$;

ALTER TABLE lessons DISABLE TRIGGER USER;

UPDATE lessons l SET body_html = b.body_html, audio_url = b.audio_url, audio_added_at = b.audio_added_at,
       audio_duration_seconds = b.audio_duration_seconds, updated_at = b.updated_at
  FROM lessons_bk_medvoice_dii_20261204 b WHERE b.id = l.id;

ALTER TABLE lessons ENABLE TRIGGER USER;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM lessons_bk_medvoice_dii_20261204 b JOIN lessons l ON l.id = b.id
              WHERE l.body_html IS DISTINCT FROM b.body_html OR l.audio_url IS DISTINCT FROM b.audio_url
                 OR l.audio_duration_seconds IS DISTINCT FROM b.audio_duration_seconds OR l.updated_at IS DISTINCT FROM b.updated_at) THEN
    RAISE EXCEPTION 'restore did not match the backup — rolled back';
  END IF;
END $$;

DROP TABLE lessons_bk_medvoice_dii_20261204;
