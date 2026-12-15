-- schema-patch-vinculos-materiais-bc-2026-12-15.sql — links of 49 more published materials to their topics (50 links).
-- Karina 2026-12-14 23:18Z (msg 1a276da027c85d94): category B (40 clear correspondences: 27 Resumos Narrativos and
-- 13 Flashcards groups with their AudioCards) and the 9 category C materials she authorized item by item:
--   Ataque Isquêmico Transitório Resumo → Neurologia › AVC Isquêmico (complementary, no Resumo replaced);
--   Bioestatística Resumo → Saúde Coletiva › Estudos Epidemiológicos AND › Testes Diagnósticos (same page, no copy);
--   Meningites Resumo → Neurologia › Infecções Neurológicas; Gota Resumo → Reumatologia › Monoartrite Aguda;
--   Hemorroidas Resumo → Cirurgia Geral › Doenças Orificiais;
--   Síndrome do Desconforto Respiratório Resumo + Flashcards group → Pediatria › Manejo Inicial do Desconforto
--     Respiratório no Recém-Nascido;
--   Crescimento e Desenvolvimento Infantil Flashcards → ONLY Pediatria › Distúrbios do Crescimento e Desenvolvimento;
--   Puberdade e Fisiologia Menstrual na Adolescência Flashcards → ONLY Ginecologia › Fisiologia Menstrual.
-- MedVoice "Avaliação da Dor Torácica" stays unlinked (intentional pedagogical decision, Karina 15/12). Applied after
-- schema-patch-conferencia-vinculos-2026-12-15.sql and schema-patch-vinculos-materiais-2026-12-14.sql (category A).
-- Revisão indications (Karina 2026-12-15, msg 1a27746febf5f7fa): Revalida 2026.1 Q96 (Monoartrite Aguda) keeps the
-- Artrite Infecciosa Resumo, and each topic that now has two Resumos keeps the Resumo it already had; the new one is
-- complementary. Rows in review_material_indications, removed by the rollback.
--
-- DATA ONLY: inserts topic_content and review_material_indications rows. No content, page, group, card, lesson, audio, question, classification,
-- incidence, ranking or tier is changed; no material is created or restored; no existing link is touched.
-- Each correspondence was checked against the material's content and the topic's questions
-- (parsed/vinculos-materiais-2026-12-15/evid-bc.json). Rows resolve by natural key and each must resolve to exactly
-- one PUBLISHED row; a link that already exists is not inserted again (re-running is a no-op).
-- Test environment first (production copy 56322); production only after Karina authorizes.
-- Rollback: schema-patch-vinculos-materiais-bc-2026-12-15-rollback.sql (deletes exactly these rows by note).

BEGIN;
SET LOCAL lock_timeout = '3s';
-- The link history (schema-patch-conferencia-vinculos-2026-12-15) records these rows as made by a patch; the reason is
-- the row's note.
SELECT set_config('app.link_source', 'patch', true);

CREATE TEMP TABLE _vinc (cat text, spec text, topic text, typ text, a text, b text) ON COMMIT DROP;
INSERT INTO _vinc VALUES
  ('B', 'Cardiologia', 'Hipertensão Arterial', 'resumo', 'Hipertensão Arterial Resumos', NULL),
  ('B', 'Cardiologia', 'Insuficiência Cardíaca', 'flashcards', 'Cardiologia Flashcards', 'Insuficiência Cardíaca'),
  ('B', 'Cirurgia Geral', 'Apendicite', 'resumo', 'Apendicite Aguda Resumos', NULL),
  ('B', 'Cirurgia Geral', 'Câncer Gástrico', 'resumo', 'Câncer de Estômago Resumos', NULL),
  ('B', 'Cirurgia Geral', 'Câncer de Esôfago', 'flashcards', 'Cirurgia Geral Flashcards', 'Câncer de Esôfago'),
  ('B', 'Cirurgia Geral', 'Hemorragia Digestiva', 'resumo', 'Hemorragia Digestiva Resumos', NULL),
  ('B', 'Cirurgia Geral', 'Traumatismo Cranioencefálico', 'flashcards', 'Cirurgia Geral Flashcards', 'Traumatismo Cranioencefálico'),
  ('B', 'Dermatologia', 'Doenças Eczematosas', 'resumo', 'Doenças Eczematosas Resumos', NULL),
  ('B', 'Dermatologia', 'Farmacodermias', 'resumo', 'Farmacodermias Resumos', NULL),
  ('B', 'Emergência', 'Choque', 'resumo', 'Choque Resumos', NULL),
  ('B', 'Emergência', 'Ventilação Mecânica', 'resumo', 'Ventilação Mecânica Resumos', NULL),
  ('B', 'Endocrinologia', 'Doenças das Adrenais', 'resumo', 'Doença das Adrenais Resumos', NULL),
  ('B', 'Endocrinologia', 'Hipotireoidismo', 'resumo', 'Hipotireoidismo Resumos', NULL),
  ('B', 'Gastroenterologia', 'Hepatites Virais', 'resumo', 'Hepatites Virais Resumos', NULL),
  ('B', 'Gastroenterologia', 'Úlcera Péptica e Helicobacter pylori', 'flashcards', 'Gastroenterologia Flashcards', 'Úlcera Péptica e Helicobacter pylori'),
  ('B', 'Ginecologia', 'Anticoncepção', 'resumo', 'Anticoncepção Resumos', NULL),
  ('B', 'Ginecologia', 'Câncer de Endométrio', 'resumo', 'Câncer de Endométrio Resumos', NULL),
  ('B', 'Ginecologia', 'Doenças Benignas da Mama', 'resumo', 'Doenças Benignas da Mama Resumos', NULL),
  ('B', 'Nefrologia', 'Doença Renal Crônica', 'resumo', 'Doença Renal Crônica Resumos', NULL),
  ('B', 'Neurologia', 'Cefaleias', 'resumo', 'Cefaleia Resumos', NULL),
  ('B', 'Neurologia', 'Demências', 'resumo', 'Demências Resumos', NULL),
  ('B', 'Neurologia', 'Hipertensão Intracraniana', 'resumo', 'Hipertensão Intracraniana Resumos', NULL),
  ('B', 'Obstetrícia', 'Aborto', 'resumo', 'Aborto Resumos', NULL),
  ('B', 'Obstetrícia', 'Assistência Clínica ao Parto', 'resumo', 'Assistência Clínica ao Parto Resumos', NULL),
  ('B', 'Obstetrícia', 'Assistência Pré-Natal', 'resumo', 'Assistência Pré-Natal Resumos', NULL),
  ('B', 'Obstetrícia', 'HIV na Gestação', 'flashcards', 'Obstetrícia Flashcards', 'HIV na Gestação'),
  ('B', 'Obstetrícia', 'Puerpério', 'resumo', 'Puerpério Resumos', NULL),
  ('B', 'Obstetrícia', 'Relações Uterofetais', 'flashcards', 'Obstetrícia Flashcards', 'Relações Uterofetais'),
  ('B', 'Obstetrícia', 'Sífilis na Gestação', 'resumo', 'Sífilis na Gestação Resumos', NULL),
  ('B', 'Pediatria', 'Alimentação Complementar do Lactente', 'flashcards', 'Pediatria Flashcards', 'Alimentação Complementar'),
  ('B', 'Pediatria', 'Cardiopatia Congênita', 'flashcards', 'Pediatria Flashcards', 'Cardiopatia Congênita'),
  ('B', 'Pediatria', 'Desnutrição e Obesidade na Infância', 'flashcards', 'Pediatria Flashcards', 'Desnutrição e Obesidade'),
  ('B', 'Pediatria', 'Febre Reumática', 'resumo', 'Febre Reumática Resumos', NULL),
  ('B', 'Pediatria', 'Maus-tratos e Prevenção de Acidentes na Infância', 'flashcards', 'Pediatria Flashcards', 'Maus-tratos, Violência e Prevenção de Acidentes na Infância'),
  ('B', 'Pediatria', 'Sepse Neonatal', 'resumo', 'Sepse Neonatal Resumos', NULL),
  ('B', 'Pediatria', 'Síndrome Inflamatória Multissistêmica Pediátrica', 'flashcards', 'Pediatria Flashcards', 'Síndrome Inflamatória Multissistêmica Pediátrica'),
  ('B', 'Pediatria', 'Triagem Neonatal', 'resumo', 'Triagem Neonatal Resumos', NULL),
  ('B', 'Pneumologia', 'Abscesso Pulmonar', 'flashcards', 'Pneumologia Flashcards', 'Abscesso Pulmonar'),
  ('B', 'Pneumologia', 'DPOC', 'flashcards', 'Pneumologia Flashcards', 'DPOC'),
  ('B', 'Psiquiatria', 'Transtorno de Ansiedade', 'resumo', 'Transtorno de Ansiedade Resumos', NULL),
  ('C', 'Cirurgia Geral', 'Doenças Orificiais', 'resumo', 'Hemorroidas Resumos', NULL),
  ('C', 'Ginecologia', 'Fisiologia Menstrual', 'flashcards', 'Ginecologia Flashcards', 'Puberdade e Fisiologia Menstrual na Adolescência'),
  ('C', 'Neurologia', 'AVC Isquêmico', 'resumo', 'Ataque Isquêmico Transitório Resumos', NULL),
  ('C', 'Neurologia', 'Infecções Neurológicas', 'resumo', 'Meningites Resumos', NULL),
  ('C', 'Pediatria', 'Distúrbios do Crescimento e Desenvolvimento', 'flashcards', 'Pediatria Flashcards', 'Crescimento e Desenvolvimento Infantil'),
  ('C', 'Pediatria', 'Manejo Inicial do Desconforto Respiratório no Recém-Nascido', 'flashcards', 'Pediatria Flashcards', 'Síndrome do Desconforto Respiratório do Recém-Nascido'),
  ('C', 'Pediatria', 'Manejo Inicial do Desconforto Respiratório no Recém-Nascido', 'resumo', 'Síndrome do Desconforto Respiratório Resumos', NULL),
  ('C', 'Reumatologia', 'Monoartrite Aguda', 'resumo', 'Gota Resumos', NULL),
  ('C', 'Saúde Coletiva', 'Estudos Epidemiológicos', 'resumo', 'Bioestatística Resumos', NULL),
  ('C', 'Saúde Coletiva', 'Testes Diagnósticos', 'resumo', 'Bioestatística Resumos', NULL);

CREATE TEMP TABLE _res ON COMMIT DROP AS
SELECT v.*,
  (SELECT array_agg(t.id) FROM topics t JOIN specialties s ON s.id = t.specialty_id WHERE s.name = v.spec AND t.name = v.topic) AS topic_ids,
  CASE v.typ
    WHEN 'resumo' THEN (SELECT array_agg(p.id) FROM pages p WHERE p.title = v.a AND p.status = 'publish' AND p.view = 'resumos')
    ELSE (SELECT array_agg(g.id) FROM flashcard_groups g JOIN pages p ON p.id = g.page_id
            WHERE p.title = v.a AND g.label = v.b AND p.status = 'publish')
  END AS mat_ids
FROM _vinc v;

DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(topic || ' / ' || typ || ' / ' || a, '; ') INTO bad
    FROM _res WHERE coalesce(array_length(topic_ids, 1), 0) <> 1 OR coalesce(array_length(mat_ids, 1), 0) <> 1;
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'vinculos-bc: not exactly one row for: %', bad; END IF;
  IF (SELECT count(*) FROM _res) <> 50 THEN RAISE EXCEPTION 'vinculos-bc: expected 50 links'; END IF;
  IF (SELECT count(*) FROM _res WHERE cat = 'B') <> 40 THEN RAISE EXCEPTION 'vinculos-bc: expected 40 category B links'; END IF;
END $$;

INSERT INTO topic_content (topic_id, resource_type, page_id, note)
SELECT r.topic_ids[1], 'resumo', r.mat_ids[1], 'Karina 14/12/2026 (vínculos categorias B e C)'
  FROM _res r
 WHERE r.typ = 'resumo'
   AND NOT EXISTS (SELECT 1 FROM topic_content c WHERE c.topic_id = r.topic_ids[1] AND c.resource_type = 'resumo' AND c.page_id = r.mat_ids[1])
 ORDER BY r.cat, r.spec, r.topic;

-- Flashcards groups (the AudioCard follows its group: flashcard_groups.audiocard_lesson_id)
INSERT INTO topic_content (topic_id, resource_type, page_id, flashcard_group_id, note)
SELECT r.topic_ids[1], 'flashcards', g.page_id, g.id, 'Karina 14/12/2026 (vínculos categorias B e C)'
  FROM _res r JOIN flashcard_groups g ON g.id = r.mat_ids[1]
 WHERE r.typ = 'flashcards'
   AND NOT EXISTS (SELECT 1 FROM topic_content c WHERE c.topic_id = r.topic_ids[1] AND c.resource_type = 'flashcards' AND c.flashcard_group_id = g.id)
 ORDER BY r.cat, r.spec, r.topic;

DO $$
BEGIN
  IF (SELECT count(*) FROM topic_content WHERE note = 'Karina 14/12/2026 (vínculos categorias B e C)') <> 50 THEN
    RAISE EXCEPTION 'vinculos-bc: expected 50 links with this note, found %',
      (SELECT count(*) FROM topic_content WHERE note = 'Karina 14/12/2026 (vínculos categorias B e C)');
  END IF;
END $$;

-- Revisão indications (Karina 15/12/2026): pedagogical relevance, not link order. By natural key.
SELECT material_link_set_context(NULL, 'patch', 'Karina 15/12/2026 (indicação da Revisão)');
CREATE TEMP TABLE _ind (scope text, spec text, topic text, edition text, num int, resumo text, justification text) ON COMMIT DROP;
INSERT INTO _ind VALUES
  ('questao', NULL, NULL, '2026.1', 96, 'Artrite Infecciosa Resumos',
   'Karina 15/12/2026: a Revisão da Q96 do Revalida 2026.1 (Monoartrite Aguda) continua indicando o Resumo de Artrite Infecciosa; o Resumo de Gota é complementar ao tema. A questão e sua classificação não foram alteradas.'),
  ('tema', 'Neurologia', 'AVC Isquêmico', NULL, NULL, 'AVC Isquêmico Resumos',
   'Karina 15/12/2026: o Resumo do tema permanece como o material indicado na Revisão; o Resumo de Ataque Isquêmico Transitório é complementar.'),
  ('tema', 'Neurologia', 'Infecções Neurológicas', NULL, NULL, 'Infecções Neurológicas Resumos',
   'Karina 15/12/2026: o Resumo do tema permanece como o material indicado na Revisão; o Resumo de Meningites é complementar.'),
  ('tema', 'Cirurgia Geral', 'Doenças Orificiais', NULL, NULL, 'Doenças Orificiais Resumos',
   'Karina 15/12/2026: o Resumo do tema permanece como o material indicado na Revisão; o Resumo de Hemorroidas é complementar.'),
  ('tema', 'Saúde Coletiva', 'Estudos Epidemiológicos', NULL, NULL, 'Estudos Epidemiológicos Resumos',
   'Karina 15/12/2026: o Resumo do tema permanece como o material indicado na Revisão; o Resumo de Bioestatística é complementar.');
CREATE TEMP TABLE _ind_res ON COMMIT DROP AS
SELECT i.*,
       (SELECT array_agg(t.id) FROM topics t JOIN specialties s ON s.id = t.specialty_id
         WHERE i.scope = 'tema' AND t.name = i.topic AND s.name = i.spec) AS topic_ids,
       (SELECT array_agg(e.id) FROM exam_questions e WHERE i.scope = 'questao' AND e.edition = i.edition AND e.number = i.num) AS exam_ids,
       (SELECT array_agg(p.id) FROM pages p WHERE p.title = i.resumo AND p.view = 'resumos' AND p.type = 'plain-content'
           AND p.status = 'publish') AS page_ids
  FROM _ind i;
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(coalesce(topic, edition || ' Q' || num), '; ') INTO bad FROM _ind_res
   WHERE coalesce(array_length(page_ids, 1), 0) <> 1
      OR (scope = 'tema' AND coalesce(array_length(topic_ids, 1), 0) <> 1)
      OR (scope = 'questao' AND coalesce(array_length(exam_ids, 1), 0) <> 1);
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'vinculos-bc: indication not resolved exactly once: %', bad; END IF;
  SELECT string_agg(topic, '; ') INTO bad FROM _ind_res r
   WHERE scope = 'tema' AND NOT EXISTS (SELECT 1 FROM topic_content c WHERE c.topic_id = r.topic_ids[1]
                                          AND c.resource_type = 'resumo' AND c.page_id = r.page_ids[1]);
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'vinculos-bc: indicated Resumo not linked to its topic: %', bad; END IF;
END $$;
INSERT INTO review_material_indications (scope, topic_id, exam_question_id, page_id, justification)
SELECT r.scope, CASE WHEN r.scope = 'tema' THEN r.topic_ids[1] END, CASE WHEN r.scope = 'questao' THEN r.exam_ids[1] END,
       r.page_ids[1], r.justification
  FROM _ind_res r
 WHERE NOT EXISTS (SELECT 1 FROM review_material_indications x
                    WHERE x.scope = r.scope
                      AND (CASE r.scope WHEN 'tema' THEN x.topic_id = r.topic_ids[1] ELSE x.exam_question_id = r.exam_ids[1] END));
DO $$
BEGIN
  IF (SELECT count(*) FROM review_material_indications WHERE justification LIKE 'Karina 15/12/2026:%') <> 5 THEN
    RAISE EXCEPTION 'vinculos-bc: expected 5 Revisão indications';
  END IF;
END $$;

COMMIT;
