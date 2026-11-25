-- rollback-dpoc-gold2027-2026-11-24.sql — undoes scripts/apply-dpoc-gold2027-2026-11-24.js exactly (rows, ids and
-- timestamps), from the `*_bk_dpoc_20261124` tables that run created. Run with scripts/run-sql.js (one transaction).
-- The change log (flashcard_item_changes) is append-only and keeps the record of what was applied.

DO $$ BEGIN
  IF to_regclass('public.flashcard_items_bk_dpoc_20261124') IS NULL OR to_regclass('public.flashcard_groups_bk_dpoc_20261124') IS NULL
     OR to_regclass('public.lessons_bk_dpoc_20261124') IS NULL OR to_regclass('public.pages_bk_dpoc_20261124') IS NULL
     OR to_regclass('public.topic_content_bk_dpoc_20261124') IS NULL OR to_regclass('public.review_schedule_bk_dpoc_20261124') IS NULL
     OR to_regclass('public.audiocard_recordings_bk_dpoc_20261124') IS NULL THEN
    RAISE EXCEPTION 'backup tables *_bk_dpoc_20261124 not found — nothing changed';
  END IF;
END $$;

ALTER TABLE flashcard_items DISABLE TRIGGER USER;
ALTER TABLE flashcard_groups DISABLE TRIGGER USER;
ALTER TABLE lessons DISABLE TRIGGER USER;
ALTER TABLE pages DISABLE TRIGGER USER;
SET CONSTRAINTS ALL DEFERRED;

-- The recording registered by the import.
DELETE FROM audiocard_recordings r WHERE NOT EXISTS (SELECT 1 FROM audiocard_recordings_bk_dpoc_20261124 b WHERE b.id = r.id);

-- Cards: every card returns to its row of before (text, group and position).
DELETE FROM flashcard_group_moves m WHERE m.reason LIKE 'Karina 24/11/2026 (DPOC GOLD 2027)%';
UPDATE flashcard_items i SET (page_id, group_position, group_label, position, text, answer, group_id, updated_at)
     = (b.page_id, b.group_position, b.group_label, -b.position, b.text, b.answer, b.group_id, b.updated_at)
  FROM flashcard_items_bk_dpoc_20261124 b WHERE b.id = i.id AND row(i.*) IS DISTINCT FROM row(b.*);
UPDATE flashcard_items SET position = -position WHERE position < 0;

-- Groups: the archive group goes, the others return to before.
UPDATE flashcard_groups g SET (page_id, position, label, audiocard_lesson_id, created_at, updated_at, area)
     = (b.page_id, b.position, b.label, b.audiocard_lesson_id, b.created_at, b.updated_at, b.area)
  FROM flashcard_groups_bk_dpoc_20261124 b WHERE b.id = g.id AND row(g.*) IS DISTINCT FROM row(b.*);
DELETE FROM flashcard_groups g WHERE NOT EXISTS (SELECT 1 FROM flashcard_groups_bk_dpoc_20261124 b WHERE b.id = g.id);

-- AudioCard, Revalida Up and Resumo: the three texts return to before (title, text, audio).
UPDATE lessons l SET (page_id, position, title, body_html, audio_url, audio_added_at, updated_at, audio_duration_seconds, audio_unavailable)
     = (b.page_id, b.position, b.title, b.body_html, b.audio_url, b.audio_added_at, b.updated_at, b.audio_duration_seconds, b.audio_unavailable)
  FROM lessons_bk_dpoc_20261124 b WHERE b.id = l.id;
UPDATE pages p SET title = b.title, status = b.status, updated_at = b.updated_at FROM pages_bk_dpoc_20261124 b WHERE b.id = p.id;

-- The archive deck created by this publication (empty again).
DELETE FROM pages p WHERE p.slug IN ('retirados-pneumologia-flashcards', 'retirados-pneumologia-audiocards')
   AND p.notes LIKE 'Karina 24/11/2026 (DPOC GOLD 2027)%'
   AND NOT EXISTS (SELECT 1 FROM flashcard_groups g WHERE g.page_id = p.id) AND NOT EXISTS (SELECT 1 FROM lessons l WHERE l.page_id = p.id);

-- Revisão: the rows suspended by the import become active again.
UPDATE review_schedule rs SET suspended = b.suspended
  FROM review_schedule_bk_dpoc_20261124 b WHERE b.id = rs.id AND rs.suspended IS DISTINCT FROM b.suspended;

ALTER TABLE flashcard_items ENABLE TRIGGER USER;
ALTER TABLE flashcard_groups ENABLE TRIGGER USER;
ALTER TABLE lessons ENABLE TRIGGER USER;
ALTER TABLE pages ENABLE TRIGGER USER;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM flashcard_items i FULL JOIN flashcard_items_bk_dpoc_20261124 b ON b.id = i.id WHERE row(i.*) IS DISTINCT FROM row(b.*))
     OR EXISTS (SELECT 1 FROM flashcard_groups g FULL JOIN flashcard_groups_bk_dpoc_20261124 b ON b.id = g.id WHERE row(g.*) IS DISTINCT FROM row(b.*))
     OR EXISTS (SELECT 1 FROM lessons l JOIN lessons_bk_dpoc_20261124 b ON b.id = l.id WHERE (l.title, l.body_html, l.audio_url, l.updated_at) IS DISTINCT FROM (b.title, b.body_html, b.audio_url, b.updated_at))
     OR EXISTS (SELECT 1 FROM pages p JOIN pages_bk_dpoc_20261124 b ON b.id = p.id WHERE (p.title, p.status, p.updated_at) IS DISTINCT FROM (b.title, b.status, b.updated_at))
     OR EXISTS (SELECT 1 FROM topic_content c FULL JOIN topic_content_bk_dpoc_20261124 b ON b.id = c.id WHERE row(c.*) IS DISTINCT FROM row(b.*))
     OR EXISTS (SELECT 1 FROM audiocard_recordings r FULL JOIN audiocard_recordings_bk_dpoc_20261124 b ON b.id = r.id WHERE row(r.*) IS DISTINCT FROM row(b.*))
     OR EXISTS (SELECT 1 FROM pages WHERE slug LIKE 'retirados-pneumologia-%') THEN
    RAISE EXCEPTION 'rollback did not restore every row — nothing changed';
  END IF;
END $$;

DROP TABLE flashcard_items_bk_dpoc_20261124, flashcard_groups_bk_dpoc_20261124, lessons_bk_dpoc_20261124, pages_bk_dpoc_20261124,
           topic_content_bk_dpoc_20261124, review_schedule_bk_dpoc_20261124, audiocard_recordings_bk_dpoc_20261124;
