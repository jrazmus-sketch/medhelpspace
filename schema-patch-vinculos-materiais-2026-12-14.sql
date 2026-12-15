-- schema-patch-vinculos-materiais-2026-12-14.sql — links of 30 already-published materials to their topics.
-- Karina 2026-12-14 (msg 1a275aaa37ec5e57, Parte 2): 20 Resumos Narrativos, 9 Flashcards groups (with their
-- AudioCards) and 1 MedVoice lesson, found published and in the students' navigation but without a topic_content
-- link (corrected 78-topic survey, 14/12). Transtornos da Personalidade (her item 3): its Resumo and MedVoice are
-- two of the 30. Each correspondence was checked against the material's content and the topic's questions,
-- not only the title (parsed/vinculos-materiais-2026-12-14/evid.json).
--
-- DATA ONLY: inserts topic_content rows. No content, page, group, card, lesson, audio, question, classification,
-- incidence, ranking or tier is changed; no material is created or restored. Group labels are kept as they are.
-- Rows are resolved by natural key (specialty + topic name; Resumo page title; deck title + group label;
-- MedVoice page title + lesson title), each must resolve to exactly one PUBLISHED row, and a link that already
-- exists is not inserted again (re-running is a no-op). The trigger topic_content_sync_flashcard_group fills a
-- Flashcards link's page and group label from the group.
-- Test environment first (production copy 56322); production only after Karina authorizes.
-- Rollback: schema-patch-vinculos-materiais-2026-12-14-rollback.sql (deletes exactly these rows by note).

BEGIN;
SET LOCAL lock_timeout = '3s';
-- The link history (schema-patch-conferencia-vinculos-2026-12-15) records these rows as made by a patch; the reason is
-- the row's note.
SELECT set_config('app.link_source', 'patch', true);

CREATE TEMP TABLE _vinc (spec text, topic text, typ text, a text, b text) ON COMMIT DROP;
INSERT INTO _vinc VALUES
  ('Cirurgia Geral', 'Feridas Cirúrgicas', 'flashcards', 'Cirurgia Geral Flashcards', 'Feridas Cirúrgicas e Traumáticas'),
  ('Cirurgia Geral', 'Perioperatório', 'flashcards', 'Cirurgia Geral Flashcards', 'Perioperatório'),
  ('Cirurgia Geral', 'Queimados', 'resumo', 'Queimaduras Resumos', NULL),
  ('Emergência', 'Anafilaxia', 'flashcards', 'Emergência Flashcards', 'Anafilaxia'),
  ('Endocrinologia', 'Diabetes', 'resumo', 'Diabetes Mellitus Resumos', NULL),
  ('Ginecologia', 'Amenorreia', 'resumo', 'Amenorreia Resumos', NULL),
  ('Ginecologia', 'HPV e Câncer de Colo Uterino', 'resumo', 'HPV e Câncer de Colo Uterino Resumos', NULL),
  ('Hematologia', 'Anemia Falciforme', 'resumo', 'Anemia Falciforme Resumos', NULL),
  ('Infectologia', 'HIV', 'flashcards', 'Infectologia Flashcards', 'HIV/Aids'),
  ('Infectologia', 'HIV', 'resumo', 'HIV e HIV/Tuberculose Resumos', NULL),
  ('Infectologia', 'Mononucleose', 'resumo', 'Mononucleose Resumos', NULL),
  ('Infectologia', 'Parasitoses Intestinais', 'resumo', 'Parasitoses Intestinais Resumos', NULL),
  ('Nefrologia', 'Distúrbios Hidroeletrolíticos', 'flashcards', 'Nefrologia Flashcards', 'Distúrbios Hidroeletrolíticos Nefrológicos'),
  ('Neurologia', 'Delirium', 'resumo', 'Delirium Resumos', NULL),
  ('Obstetrícia', 'Diabetes da Gestação', 'flashcards', 'Obstetrícia Flashcards', 'Diabetes Gestacional'),
  ('Obstetrícia', 'Diabetes da Gestação', 'resumo', 'Diabetes Gestacional Resumos', NULL),
  ('Pediatria', 'Doenças Exantemáticas na Infância', 'flashcards', 'Pediatria Flashcards', 'Doenças Exantemáticas na Infância'),
  ('Pediatria', 'Malformações Congênitas', 'resumo', 'Malformações Congênitas Resumos', NULL),
  ('Pediatria', 'Neuroblastoma', 'flashcards', 'Pediatria Flashcards', 'Neuroblastoma'),
  ('Pneumologia', 'Asma', 'resumo', 'Asma Resumos', NULL),
  ('Pneumologia', 'Pneumonia', 'resumo', 'Pneumonia Adquirida na Comunidade Resumos', NULL),
  ('Pneumologia', 'Tuberculose', 'resumo', 'Tuberculose Resumos', NULL),
  ('Psiquiatria', 'Transtorno de Humor', 'resumo', 'Transtorno de Humor Resumos', NULL),
  ('Psiquiatria', 'Transtornos da Personalidade', 'medvoice', 'Psiquiatria MedVoice', 'Transtornos de Personalidade'),
  ('Psiquiatria', 'Transtornos da Personalidade', 'resumo', 'Transtornos de Personalidade Resumos', NULL),
  ('Saúde Coletiva', 'Atenção ao Idoso', 'resumo', 'Atenção à Pessoa Idosa Resumos', NULL),
  ('Saúde Coletiva', 'Atenção Básica', 'resumo', 'Atenção Básica Resumos', NULL),
  ('Saúde Coletiva', 'Ética Médica e Medicina Legal', 'resumo', 'Ética Médica Resumos', NULL),
  ('Saúde Coletiva', 'Saúde do Trabalhador', 'flashcards', 'Saúde Coletiva Flashcards', 'Saúde do Trabalhador'),
  ('Saúde Coletiva', 'Vigilância Epidemiológica', 'resumo', 'Vigilância Epidemiológica Resumos', NULL);

CREATE TEMP TABLE _res ON COMMIT DROP AS
SELECT v.*,
  (SELECT array_agg(t.id) FROM topics t JOIN specialties s ON s.id = t.specialty_id WHERE s.name = v.spec AND t.name = v.topic) AS topic_ids,
  CASE v.typ
    WHEN 'resumo' THEN (SELECT array_agg(p.id) FROM pages p WHERE p.title = v.a AND p.status = 'publish')
    WHEN 'flashcards' THEN (SELECT array_agg(g.id) FROM flashcard_groups g JOIN pages p ON p.id = g.page_id
                              WHERE p.title = v.a AND g.label = v.b AND p.status = 'publish')
    ELSE (SELECT array_agg(l.id) FROM lessons l JOIN pages p ON p.id = l.page_id
            WHERE p.title = v.a AND l.title = v.b AND p.status = 'publish' AND l.audio_url IS NOT NULL)
  END AS mat_ids
FROM _vinc v;

DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(topic || ' / ' || typ || ' / ' || a, '; ') INTO bad
    FROM _res WHERE coalesce(array_length(topic_ids, 1), 0) <> 1 OR coalesce(array_length(mat_ids, 1), 0) <> 1;
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'vinculos-materiais: not exactly one row for: %', bad; END IF;
  IF (SELECT count(*) FROM _res) <> 30 THEN RAISE EXCEPTION 'vinculos-materiais: expected 30 materials'; END IF;
END $$;

-- Resumos
INSERT INTO topic_content (topic_id, resource_type, page_id, note)
SELECT r.topic_ids[1], 'resumo', r.mat_ids[1], 'Karina 14/12/2026 (vínculos de materiais publicados)'
  FROM _res r
 WHERE r.typ = 'resumo'
   AND NOT EXISTS (SELECT 1 FROM topic_content c WHERE c.topic_id = r.topic_ids[1] AND c.resource_type = 'resumo' AND c.page_id = r.mat_ids[1]);

-- Flashcards groups (the AudioCard follows its group: flashcard_groups.audiocard_lesson_id)
INSERT INTO topic_content (topic_id, resource_type, page_id, flashcard_group_id, note)
SELECT r.topic_ids[1], 'flashcards', g.page_id, g.id, 'Karina 14/12/2026 (vínculos de materiais publicados)'
  FROM _res r JOIN flashcard_groups g ON g.id = r.mat_ids[1]
 WHERE r.typ = 'flashcards'
   AND NOT EXISTS (SELECT 1 FROM topic_content c WHERE c.topic_id = r.topic_ids[1] AND c.resource_type = 'flashcards' AND c.flashcard_group_id = g.id);

-- MedVoice lesson
INSERT INTO topic_content (topic_id, resource_type, page_id, question_filter, note)
SELECT r.topic_ids[1], 'medvoice', l.page_id, jsonb_build_object('lesson_id', l.id::text, 'lesson_title', l.title), 'Karina 14/12/2026 (vínculos de materiais publicados)'
  FROM _res r JOIN lessons l ON l.id = r.mat_ids[1]
 WHERE r.typ = 'medvoice'
   AND NOT EXISTS (SELECT 1 FROM topic_content c WHERE c.topic_id = r.topic_ids[1] AND c.resource_type = 'medvoice'
                     AND c.question_filter->>'lesson_id' = l.id::text);

DO $$
BEGIN
  IF (SELECT count(*) FROM topic_content WHERE note = 'Karina 14/12/2026 (vínculos de materiais publicados)') <> 30 THEN
    RAISE EXCEPTION 'vinculos-materiais: expected 30 links with this note, found %',
      (SELECT count(*) FROM topic_content WHERE note = 'Karina 14/12/2026 (vínculos de materiais publicados)');
  END IF;
END $$;

COMMIT;
