-- schema-patch-ivas-trm-2026-12-08.sql
-- Karina 2026-12-08 02:44Z (reply to "Conferência final da nomenclatura e dos vínculos de todas as aulas do MedVoice"):
--   1 IVAS — SIM: new Pediatria topic "Infecções das Vias Aéreas Superiores (IVAS)", linked to the existing MedVoice lesson
--     579 and the existing Resumo page 6365. The materials KEEP their descriptive titles (her answer). No question is
--     moved or reclassified (Otite, Laringite Viral, Faringoamigdalite untouched). Incidence is computed by the trigger (0).
--   2 Trauma Raquimedular — SIM: lesson 531 moves from cirurgia-geral-medvoice (3654) to neurologia-medvoice (3640), same
--     id, script, recording, link (502, topic 123) and history; not duplicated. Position 8 = last, alphabetical on that page.
--     The other lessons' positions are not rewritten (stored order is data).
--   3 Osteomielite (530): no change (stays on Cirurgia Geral provisionally; future MedVoice › Outros › Ortopedia).
-- Production ids. Rollback: schema-patch-ivas-trm-2026-12-08-rollback.sql. Run inside ONE transaction (scripts/run-sql.js).
SET LOCAL lock_timeout = '3s';

DO $$ DECLARE n int; BEGIN
  IF to_regclass('public.lessons_bk_ivas_trm_20261208') IS NOT NULL THEN
    RAISE EXCEPTION 'backup table lessons_bk_ivas_trm_20261208 already exists: the patch was already applied';
  END IF;
  IF EXISTS (SELECT 1 FROM topics WHERE slug = 'infeccoes-das-vias-aereas-superiores' OR name ILIKE '%vias aéreas superiores%') THEN
    RAISE EXCEPTION 'an IVAS topic already exists';
  END IF;
  -- lesson 579 on the published Pediatria MedVoice page, unlinked
  SELECT count(*) INTO n FROM lessons l JOIN pages p ON p.id = l.page_id
   WHERE l.id = 579 AND l.title = 'IVAS – Resfriado, Sinusite e Otite' AND p.slug = 'pediatria-medvoice' AND p.status = 'publish';
  IF n <> 1 THEN RAISE EXCEPTION 'lesson 579 not found as surveyed'; END IF;
  IF EXISTS (SELECT 1 FROM topic_content WHERE resource_type = 'medvoice' AND question_filter->>'lesson_id' = '579') THEN
    RAISE EXCEPTION 'lesson 579 is already linked';
  END IF;
  -- Resumo page 6365 published in Pediatria, unlinked
  SELECT count(*) INTO n FROM pages WHERE id = 6365 AND slug = 'ivas-resfriado-sinusite-e-otite-resumos' AND status = 'publish' AND specialty_id = 16;
  IF n <> 1 THEN RAISE EXCEPTION 'Resumo page 6365 not found as surveyed'; END IF;
  IF EXISTS (SELECT 1 FROM topic_content WHERE page_id = 6365) THEN RAISE EXCEPTION 'Resumo page 6365 is already linked'; END IF;
  -- lesson 531 on Cirurgia Geral, link 502 as surveyed, position 8 free on Neurologia
  SELECT count(*) INTO n FROM lessons WHERE id = 531 AND page_id = 3654 AND title = 'Trauma Raquimedular' AND position = 25;
  IF n <> 1 THEN RAISE EXCEPTION 'lesson 531 not found as surveyed'; END IF;
  SELECT count(*) INTO n FROM pages WHERE id = 3640 AND slug = 'neurologia-medvoice' AND status = 'publish';
  IF n <> 1 THEN RAISE EXCEPTION 'neurologia-medvoice page 3640 not found'; END IF;
  IF EXISTS (SELECT 1 FROM lessons WHERE page_id = 3640 AND position >= 8) THEN RAISE EXCEPTION 'position 8 taken on page 3640'; END IF;
  IF EXISTS (SELECT 1 FROM lessons WHERE page_id = 3640 AND title = 'Trauma Raquimedular') THEN RAISE EXCEPTION 'duplicate title on page 3640'; END IF;
  SELECT count(*) INTO n FROM topic_content WHERE id = 502 AND topic_id = 123 AND resource_type = 'medvoice' AND page_id = 3654
     AND question_filter->>'lesson_id' = '531';
  IF n <> 1 THEN RAISE EXCEPTION 'link 502 not found as surveyed'; END IF;
END $$;

CREATE TABLE lessons_bk_ivas_trm_20261208 AS SELECT * FROM lessons WHERE id = 531;
CREATE TABLE topic_content_bk_ivas_trm_20261208 AS SELECT * FROM topic_content WHERE id = 502;
ALTER TABLE lessons_bk_ivas_trm_20261208 ENABLE ROW LEVEL SECURITY;
ALTER TABLE topic_content_bk_ivas_trm_20261208 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON lessons_bk_ivas_trm_20261208, topic_content_bk_ivas_trm_20261208 FROM anon, authenticated;

-- 1. IVAS
INSERT INTO topics (name, slug, specialty_id, source_page_id, exam_cycle_source, notes)
VALUES ('Infecções das Vias Aéreas Superiores (IVAS)', 'infeccoes-das-vias-aereas-superiores', 16, NULL, '2020-2026.1',
        'Karina 08/12/2026: tema próprio de Pediatria, sem questões oficiais (nenhuma transferida ou reclassificada). MedVoice e Resumo com títulos descritivos.');
INSERT INTO topic_content (topic_id, resource_type, page_id, question_filter, note)
SELECT t.id, 'medvoice', 3678, jsonb_build_object('lesson_id', '579', 'lesson_title', 'IVAS – Resfriado, Sinusite e Otite'),
       'Karina 08/12/2026 (tema IVAS)'
  FROM topics t WHERE t.slug = 'infeccoes-das-vias-aereas-superiores';
INSERT INTO topic_content (topic_id, resource_type, page_id, note)
SELECT t.id, 'resumo', 6365, 'Karina 08/12/2026 (tema IVAS)'
  FROM topics t WHERE t.slug = 'infeccoes-das-vias-aereas-superiores';

-- 2. Trauma Raquimedular → Neurologia
UPDATE lessons SET page_id = 3640, position = 8 WHERE id = 531 AND page_id = 3654;
UPDATE topic_content SET page_id = 3640 WHERE id = 502 AND page_id = 3654;
UPDATE lesson_completions SET page_id = 3640 WHERE lesson_id = 531 AND page_id = 3654;

-- Checks
DO $$ DECLARE n int; v_t bigint; BEGIN
  SELECT id INTO v_t FROM topics WHERE slug = 'infeccoes-das-vias-aereas-superiores';
  IF (SELECT incidence_count FROM topics WHERE id = v_t) <> 0 THEN RAISE EXCEPTION 'check 1: IVAS incidence is not 0'; END IF;
  IF (SELECT priority_tier FROM topics WHERE id = v_t) IS NOT NULL THEN RAISE EXCEPTION 'check 2: IVAS has a priority tier'; END IF;
  SELECT count(*) INTO n FROM topic_content WHERE topic_id = v_t;
  IF n <> 2 THEN RAISE EXCEPTION 'check 3: IVAS has % links, expected 2', n; END IF;
  SELECT count(*) INTO n FROM topic_content WHERE resource_type = 'medvoice' AND question_filter->>'lesson_id' = '579';
  IF n <> 1 THEN RAISE EXCEPTION 'check 4: lesson 579 linked % times', n; END IF;
  IF EXISTS (SELECT 1 FROM topic_question_links WHERE topic_id = v_t) THEN RAISE EXCEPTION 'check 5: IVAS has questions'; END IF;
  IF (SELECT count(*) FROM topics) <> 243 THEN RAISE EXCEPTION 'check 6: topics count is not 243'; END IF;
  SELECT count(*) INTO n FROM lessons l JOIN pages p ON p.id = l.page_id
   WHERE l.title = 'Trauma Raquimedular' AND p.slug LIKE '%-medvoice' AND p.status = 'publish';
  IF n <> 1 OR NOT EXISTS (SELECT 1 FROM lessons WHERE id = 531 AND page_id = 3640 AND position = 8) THEN
    RAISE EXCEPTION 'check 7: lesson 531 not moved exactly once';
  END IF;
  IF EXISTS (SELECT 1 FROM lessons l JOIN lessons_bk_ivas_trm_20261208 b ON b.id = l.id
              WHERE l.title IS DISTINCT FROM b.title OR l.body_html IS DISTINCT FROM b.body_html OR l.audio_url IS DISTINCT FROM b.audio_url
                 OR l.audio_duration_seconds IS DISTINCT FROM b.audio_duration_seconds) THEN
    RAISE EXCEPTION 'check 8: lesson 531 content changed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM topic_content WHERE id = 502 AND topic_id = 123 AND page_id = 3640 AND question_filter->>'lesson_id' = '531') THEN
    RAISE EXCEPTION 'check 9: link 502 not updated';
  END IF;
  IF EXISTS (SELECT 1 FROM topic_content c WHERE c.resource_type = 'medvoice' AND NOT EXISTS (
       SELECT 1 FROM lessons l WHERE l.id = (c.question_filter->>'lesson_id')::bigint AND l.page_id = c.page_id)) THEN
    RAISE EXCEPTION 'check 10: a MedVoice link points to a page that does not hold its lesson';
  END IF;
  IF (SELECT count(*) FROM topic_content WHERE resource_type = 'medvoice') <> 163 THEN RAISE EXCEPTION 'check 11: MedVoice links not 163'; END IF;
END $$;
NOTIFY pgrst, 'reload schema';
