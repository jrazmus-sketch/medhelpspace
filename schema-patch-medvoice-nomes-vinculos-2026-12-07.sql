-- schema-patch-medvoice-nomes-vinculos-2026-12-07.sql
-- MedVoice names and Meu Plano links after the final naming/link audit (Karina 2026-12-08 01:09Z, reply to
-- "Conferência final da nomenclatura e dos vínculos de todas as aulas do MedVoice", answers 2, 3, 4, 7 and 8).
-- Runs AFTER schema-patch-titulos-aba4-2026-11-30.sql (her answer 1: topic 43 is renamed there).
--   B (answer 2): the 3 old-set titles take the definitive name (464, 466, 477) + their stored copy on the Meu Plano link.
--   C (answer 3): Hiperparatireoidismo Primário → Doenças das Paratireoides (457) + its stored copy.
--   D (answer 4): 7 published lessons get their direct Meu Plano link and the topic name as title.
--                 NOT IVAS (answer 5: no link to Otite, no new topic without her authorization).
--   Dermatologia (answer 7): the stored lesson-title copy of 3 links (245, 250, 253) equals the lesson title again.
-- NAMES AND 7 NEW LINKS ONLY: no id, address, position, script, recording, question, classification, incidence,
-- ranking, card, completion or listening point changes. Every UPDATE is guarded by id AND current value.
-- Production ids (lessons are found by page + title on other databases). Rollback: -rollback.sql.
-- Run inside ONE transaction (scripts/run-sql.js does it).
SET LOCAL lock_timeout = '3s';

DO $$ BEGIN
  IF to_regclass('public.lessons_bk_medvoice_nomes_20261207') IS NOT NULL THEN
    RAISE EXCEPTION 'backup tables *_bk_medvoice_nomes_20261207 already exist: the patch was already applied (run the rollback first)';
  END IF;
END $$;

CREATE TEMP TABLE _lt (grp text, lesson_id bigint, page_slug text, old_title text, new_title text) ON COMMIT DROP;
INSERT INTO _lt VALUES
  ('B', 464, 'gastroenterologia-medvoice', 'Doença do Refluxo Gastroesofágico (DRGE)', 'Doença do Refluxo Gastroesofágico'),
  ('B', 466, 'gastroenterologia-medvoice', 'Úlcera Péptica e H. pylori', 'Úlcera Péptica e Helicobacter pylori'),
  ('B', 477, 'infectologia-medvoice', 'Infecção do Trato Urinário (ITU)', 'Infecção do Trato Urinário'),
  ('C', 457, 'endocrinologia-medvoice', 'Hiperparatireoidismo Primário', 'Doenças das Paratireoides'),
  ('D', 482, 'infectologia-medvoice', 'Úlceras Genitais', 'Úlceras Genitais - IST'),
  ('D', 516, 'cirurgia-geral-medvoice', 'Câncer de Estômago', 'Câncer Gástrico'),
  ('D', 554, 'obstetricia-medvoice', 'Diabetes Gestacional', 'Diabetes da Gestação'),
  ('D', 568, 'pediatria-medvoice', 'Alimentação Complementar', 'Alimentação Complementar do Lactente'),
  ('D', 571, 'pediatria-medvoice', 'Desnutrição e Obesidade', 'Desnutrição e Obesidade na Infância'),
  ('D', 587, 'pediatria-medvoice', 'Síndrome do Desconforto Respiratório', 'Manejo Inicial do Desconforto Respiratório no Recém-Nascido'),
  ('D', 593, 'saude-coletiva-medvoice', 'Ética Médica', 'Ética Médica e Medicina Legal');

-- stored lesson-title copies on existing links (link id, lesson id, old copy)
CREATE TEMP TABLE _tc (grp text, tc_id bigint, lesson_id bigint, old_copy text) ON COMMIT DROP;
INSERT INTO _tc VALUES
  ('B', 292, 464, 'Doença do Refluxo Gastroesofágico (DRGE)'),
  ('B', 303, 466, 'Úlcera Péptica e H. pylori'),
  ('B', 340, 477, 'Infecção do Trato Urinário (ITU)'),
  ('C', 272, 457, 'Hiperparatireoidismo Primário'),
  ('Derm', 245, 447, 'Farmacodermias'),
  ('Derm', 250, 448, 'Micoses'),
  ('Derm', 253, 449, 'Neoplasias Em Dermatologia');

-- new direct links (group D): lesson → topic whose name is the new title
CREATE TEMP TABLE _nl (lesson_id bigint, topic_id bigint, topic_name text) ON COMMIT DROP;
INSERT INTO _nl VALUES
  (482, 65, 'Úlceras Genitais - IST'),
  (516, 270, 'Câncer Gástrico'),
  (554, 155, 'Diabetes da Gestação'),
  (568, 185, 'Alimentação Complementar do Lactente'),
  (571, 181, 'Desnutrição e Obesidade na Infância'),
  (587, 194, 'Manejo Inicial do Desconforto Respiratório no Recém-Nascido'),
  (593, 197, 'Ética Médica e Medicina Legal');

-- Preconditions: lessons on the expected published MedVoice page with the surveyed title; topics with the expected
-- name and no MedVoice link yet; no link to any of the 7 lessons yet.
DO $$ DECLARE n int; BEGIN
  SELECT count(*) INTO n FROM _lt f JOIN lessons l ON l.id = f.lesson_id JOIN pages p ON p.id = l.page_id
   WHERE l.title = f.old_title AND p.slug = f.page_slug AND p.status = 'publish';
  IF n <> 11 THEN RAISE EXCEPTION 'lessons: % of 11 had the surveyed title on their published page', n; END IF;
  SELECT count(*) INTO n FROM _nl f JOIN topics t ON t.id = f.topic_id WHERE t.name = f.topic_name;
  IF n <> 7 THEN RAISE EXCEPTION 'topics: % of 7 had the expected name', n; END IF;
  SELECT count(*) INTO n FROM _nl f JOIN _lt l ON l.lesson_id = f.lesson_id WHERE l.new_title = f.topic_name;
  IF n <> 7 THEN RAISE EXCEPTION 'new titles: % of 7 equal the topic name', n; END IF;
  IF EXISTS (SELECT 1 FROM topic_content c JOIN _nl f ON f.topic_id = c.topic_id WHERE c.resource_type = 'medvoice') THEN
    RAISE EXCEPTION 'a topic of group D already has a MedVoice link';
  END IF;
  IF EXISTS (SELECT 1 FROM topic_content c JOIN _nl f ON (c.question_filter->>'lesson_id')::bigint = f.lesson_id WHERE c.resource_type = 'medvoice') THEN
    RAISE EXCEPTION 'a lesson of group D is already linked';
  END IF;
  SELECT count(*) INTO n FROM _tc f JOIN topic_content c ON c.id = f.tc_id
   WHERE c.resource_type = 'medvoice' AND (c.question_filter->>'lesson_id')::bigint = f.lesson_id AND c.question_filter->>'lesson_title' = f.old_copy;
  IF n <> 7 THEN RAISE EXCEPTION 'topic_content: % of 7 stored copies had the surveyed value', n; END IF;
END $$;

-- Backups (RLS on, as every backup table).
CREATE TABLE lessons_bk_medvoice_nomes_20261207 AS SELECT * FROM lessons WHERE id IN (SELECT lesson_id FROM _lt);
CREATE TABLE topic_content_bk_medvoice_nomes_20261207 AS SELECT * FROM topic_content WHERE id IN (SELECT tc_id FROM _tc);
ALTER TABLE lessons_bk_medvoice_nomes_20261207 ENABLE ROW LEVEL SECURITY;
ALTER TABLE topic_content_bk_medvoice_nomes_20261207 ENABLE ROW LEVEL SECURITY;

-- Fingerprints BEFORE: everything that must come out identical.
CREATE TEMP TABLE _before ON COMMIT DROP AS
  SELECT 'lessons_but_title' AS tbl, md5(coalesce(string_agg(md5((to_jsonb(x) - 'title' - 'updated_at' - 'search_tsv')::text), '' ORDER BY x.id), '')) AS h FROM lessons x
  UNION ALL SELECT 'titles_of_other_lessons', md5(coalesce(string_agg(x.id || ':' || coalesce(x.title, ''), '|' ORDER BY x.id), '')) FROM lessons x WHERE x.id NOT IN (SELECT lesson_id FROM _lt)
  UNION ALL SELECT 'existing_links_but_copy', md5(coalesce(string_agg(md5(((to_jsonb(x) - 'question_filter') || jsonb_build_object('qf', x.question_filter - 'lesson_title'))::text), '' ORDER BY x.id), '')) FROM topic_content x
  UNION ALL SELECT 'other_link_copies', md5(coalesce(string_agg(x.id || ':' || coalesce(x.question_filter::text, ''), '|' ORDER BY x.id), '')) FROM topic_content x WHERE x.id NOT IN (SELECT tc_id FROM _tc)
  UNION ALL SELECT 'pages', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY x.id), '')) FROM pages x
  UNION ALL SELECT 'nav_items', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY x.id), '')) FROM nav_items x
  UNION ALL SELECT 'topics', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY x.id), '')) FROM topics x
  UNION ALL SELECT 'quiz_questions', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY x.id), '')) FROM quiz_questions x
  UNION ALL SELECT 'topic_question_links', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY to_jsonb(x)::text), '')) FROM topic_question_links x
  UNION ALL SELECT 'flashcard_groups', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY x.id), '')) FROM flashcard_groups x
  UNION ALL SELECT 'flashcard_items', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY x.id), '')) FROM flashcard_items x
  UNION ALL SELECT 'free_flashcard_deck', md5(coalesce(string_agg(x.position || ':' || x.flashcard_item_id, ',' ORDER BY x.position), '')) FROM free_flashcard_deck x
  UNION ALL SELECT 'lesson_completions', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY to_jsonb(x)::text), '')) FROM lesson_completions x
  UNION ALL SELECT 'lesson_progress', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY to_jsonb(x)::text), '')) FROM lesson_progress x;
CREATE TEMP TABLE _links_before ON COMMIT DROP AS SELECT count(*)::int AS cnt FROM topic_content WHERE resource_type = 'medvoice';

-- 1. Lesson titles (B, C, D).
DO $$ DECLARE n int; BEGIN
  UPDATE lessons l SET title = f.new_title FROM _lt f WHERE l.id = f.lesson_id AND l.title = f.old_title;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 11 THEN RAISE EXCEPTION 'lessons: % of 11 titles changed', n; END IF;
END $$;

-- 2. Stored lesson-title copies on existing links (B, C, Dermatologia): equal to the lesson title.
DO $$ DECLARE n int; BEGIN
  UPDATE topic_content c SET question_filter = jsonb_set(c.question_filter, '{lesson_title}', to_jsonb(l.title))
    FROM _tc f JOIN lessons l ON l.id = f.lesson_id
   WHERE c.id = f.tc_id AND c.resource_type = 'medvoice' AND c.question_filter->>'lesson_title' = f.old_copy;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 7 THEN RAISE EXCEPTION 'topic_content: % of 7 stored copies changed', n; END IF;
END $$;

-- 3. The 7 direct Meu Plano links of group D (same shape as every MedVoice link).
DO $$ DECLARE n int; BEGIN
  INSERT INTO topic_content (topic_id, resource_type, page_id, question_filter, note)
  SELECT f.topic_id, 'medvoice', l.page_id, jsonb_build_object('lesson_id', l.id::text, 'lesson_title', l.title),
         'Karina 08/12/2026 (conferência final do MedVoice, vínculo direto)'
    FROM _nl f JOIN lessons l ON l.id = f.lesson_id ORDER BY f.lesson_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 7 THEN RAISE EXCEPTION 'topic_content: % of 7 links created', n; END IF;
END $$;

-- Checks.
DO $$
DECLARE n int; r record;
BEGIN
  CREATE TEMP TABLE _after ON COMMIT DROP AS
  SELECT 'lessons_but_title' AS tbl, md5(coalesce(string_agg(md5((to_jsonb(x) - 'title' - 'updated_at' - 'search_tsv')::text), '' ORDER BY x.id), '')) AS h FROM lessons x
  UNION ALL SELECT 'titles_of_other_lessons', md5(coalesce(string_agg(x.id || ':' || coalesce(x.title, ''), '|' ORDER BY x.id), '')) FROM lessons x WHERE x.id NOT IN (SELECT lesson_id FROM _lt)
  UNION ALL SELECT 'existing_links_but_copy', md5(coalesce(string_agg(md5(((to_jsonb(x) - 'question_filter') || jsonb_build_object('qf', x.question_filter - 'lesson_title'))::text), '' ORDER BY x.id), '')) FROM topic_content x WHERE x.id NOT IN (SELECT c.id FROM topic_content c JOIN _nl f ON (c.question_filter->>'lesson_id')::bigint = f.lesson_id WHERE c.resource_type = 'medvoice')
  UNION ALL SELECT 'other_link_copies', md5(coalesce(string_agg(x.id || ':' || coalesce(x.question_filter::text, ''), '|' ORDER BY x.id), '')) FROM topic_content x WHERE x.id NOT IN (SELECT tc_id FROM _tc) AND x.id NOT IN (SELECT c.id FROM topic_content c JOIN _nl f ON (c.question_filter->>'lesson_id')::bigint = f.lesson_id WHERE c.resource_type = 'medvoice')
  UNION ALL SELECT 'pages', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY x.id), '')) FROM pages x
  UNION ALL SELECT 'nav_items', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY x.id), '')) FROM nav_items x
  UNION ALL SELECT 'topics', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY x.id), '')) FROM topics x
  UNION ALL SELECT 'quiz_questions', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY x.id), '')) FROM quiz_questions x
  UNION ALL SELECT 'topic_question_links', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY to_jsonb(x)::text), '')) FROM topic_question_links x
  UNION ALL SELECT 'flashcard_groups', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY x.id), '')) FROM flashcard_groups x
  UNION ALL SELECT 'flashcard_items', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY x.id), '')) FROM flashcard_items x
  UNION ALL SELECT 'free_flashcard_deck', md5(coalesce(string_agg(x.position || ':' || x.flashcard_item_id, ',' ORDER BY x.position), '')) FROM free_flashcard_deck x
  UNION ALL SELECT 'lesson_completions', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY to_jsonb(x)::text), '')) FROM lesson_completions x
  UNION ALL SELECT 'lesson_progress', md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' ORDER BY to_jsonb(x)::text), '')) FROM lesson_progress x;
  FOR r IN SELECT b.tbl FROM _before b JOIN _after a USING (tbl) WHERE a.h IS DISTINCT FROM b.h LOOP
    RAISE EXCEPTION 'CHECK FAILED — % changed', r.tbl;
  END LOOP;
  SELECT count(*) INTO n FROM _after; IF n <> 14 THEN RAISE EXCEPTION 'fingerprints missing'; END IF;
  RAISE NOTICE 'ok 1: 14 fingerprints identical (scripts, recordings, addresses, positions, other titles, other links, pages, hub cards, topics, questions, classification, cards, free deck, completions, listening points)';

  SELECT count(*) INTO n FROM _lt f JOIN lessons l ON l.id = f.lesson_id WHERE l.title = f.new_title;
  IF n <> 11 THEN RAISE EXCEPTION 'titles in place: %', n; END IF; RAISE NOTICE 'ok 2: 11 titles in place (B 3, C 1, D 7)';

  SELECT count(*) INTO n FROM topic_content c JOIN lessons l ON l.id = (c.question_filter->>'lesson_id')::bigint
   WHERE c.resource_type = 'medvoice' AND c.question_filter->>'lesson_title' IS DISTINCT FROM l.title;
  IF n <> 0 THEN RAISE EXCEPTION '% MedVoice links store a lesson title different from the lesson', n; END IF;
  RAISE NOTICE 'ok 3: every MedVoice link stores the title of its lesson (Dermatologia copies corrected)';

  SELECT count(*) INTO n FROM topic_content WHERE resource_type = 'medvoice';
  IF n <> (SELECT cnt FROM _links_before) + 7 THEN RAISE EXCEPTION 'MedVoice links: % (expected %)', n, (SELECT cnt FROM _links_before) + 7; END IF;
  RAISE NOTICE 'ok 4: MedVoice links % → % (+7)', (SELECT cnt FROM _links_before), n;

  SELECT count(*) INTO n FROM _nl f JOIN topic_content c ON c.topic_id = f.topic_id AND c.resource_type = 'medvoice'
   AND (c.question_filter->>'lesson_id')::bigint = f.lesson_id;
  IF n <> 7 THEN RAISE EXCEPTION 'group D links: %', n; END IF;
  IF EXISTS (SELECT 1 FROM topic_content c WHERE c.resource_type = 'medvoice' GROUP BY c.topic_id, c.question_filter->>'lesson_id' HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'a lesson is linked twice to the same topic';
  END IF;
  IF EXISTS (SELECT 1 FROM topic_content c JOIN _nl f ON (c.question_filter->>'lesson_id')::bigint = f.lesson_id
              WHERE c.resource_type = 'medvoice' GROUP BY f.lesson_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'a lesson of group D is linked to more than one topic';
  END IF;
  RAISE NOTICE 'ok 5: 7 direct links, one per lesson and topic, no duplicates';

  IF EXISTS (SELECT 1 FROM topic_content c JOIN lessons l ON l.id = (c.question_filter->>'lesson_id')::bigint JOIN pages p ON p.id = l.page_id
              WHERE c.resource_type = 'medvoice' AND (p.status <> 'publish' OR l.audio_url IS NULL OR c.page_id IS DISTINCT FROM l.page_id)) THEN
    RAISE EXCEPTION 'a MedVoice link points to an unpublished lesson, a lesson without recording or the wrong page';
  END IF;
  IF EXISTS (SELECT 1 FROM topic_content c WHERE c.resource_type = 'medvoice' AND NOT EXISTS (SELECT 1 FROM lessons l WHERE l.id = (c.question_filter->>'lesson_id')::bigint)) THEN
    RAISE EXCEPTION 'a MedVoice link points to no lesson';
  END IF;
  RAISE NOTICE 'ok 6: every MedVoice link leads to a published lesson with its recording, on its own page';

  IF EXISTS (SELECT 1 FROM lessons l JOIN pages p ON p.id = l.page_id WHERE p.slug = 'pediatria-medvoice' AND l.id = 579
              AND EXISTS (SELECT 1 FROM topic_content c WHERE c.resource_type = 'medvoice' AND (c.question_filter->>'lesson_id')::bigint = 579)) THEN
    RAISE EXCEPTION 'IVAS got a link (answer 5: not authorized)';
  END IF;
  RAISE NOTICE 'ok 7: IVAS untouched and without a link (answer 5)';

  IF EXISTS (SELECT 1 FROM lessons l JOIN pages p ON p.id = l.page_id WHERE p.slug ILIKE '%medvoice%' AND p.status = 'publish'
              GROUP BY l.page_id, lower(l.title) HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'two lessons with the same title on one MedVoice page';
  END IF;
  SELECT count(*) INTO n FROM free_flashcard_deck; IF n <> 50 THEN RAISE EXCEPTION 'free deck has % cards', n; END IF;
  RAISE NOTICE 'ok 8: no duplicate title on any MedVoice page; free deck 50 cards';
END $$;

NOTIFY pgrst, 'reload schema';
