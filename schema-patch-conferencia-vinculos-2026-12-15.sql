-- schema-patch-conferencia-vinculos-2026-12-15.sql — permanent admin check of the links between published study
-- materials and Meu Plano topics (Karina 2026-12-14 23:18Z, msg 1a276da027c85d94, section 6).
--
-- What it adds (no content, page, card, lesson, audio, question, classification, incidence, ranking, tier or
-- existing link is changed):
--   • material_link_exceptions — materials kept without a link ON PURPOSE or pending a decision, each with a written
--     justification, so they are not reported again as technical problems. One row per material.
--       sem_tema            — no registered topic corresponds (awaits Karina; no topic is created automatically);
--       aguardando_decisao  — Karina is still deciding the link;
--       excecao_intencional — kept without a link by pedagogical decision.
--   • material_link_history — every change of a material's link (topic_content rows of type resumo, revalida_up,
--     flashcards, medvoice) and of an exception, by trigger: who, when, from where (painel / importação / patch /
--     sistema), before and after. Append-only.
--   • view material_link_check — both directions, live on every visit:
--       material → link: every published Resumo Narrativo, Revalida Up page, Flashcards group, AudioCard and MedVoice
--         lesson with its status (vinculado / aguardando_vinculacao / sem_tema / aguardando_decisao /
--         excecao_intencional). AudioCards follow their Flashcards group (flashcard_groups.audiocard_lesson_id).
--       link → material: every link whose material is no longer published, no longer exists or no longer matches
--         (vinculo_inconsistente, with the reason).
--     Materials are identified by stable ids (page / group / lesson id), never by name. page_id is the page the
--     material is on (the Resumo / Revalida Up page itself, the deck, the MedVoice or AudioCards page), so an import
--     can list the materials of the pages it published.
--   • admin functions (service role only; the admin routes check the role first): create, move and remove a link,
--     set and clear an exception. Each records the actor and a reason in the history. Nothing is ever linked
--     automatically, and the absence of a link never blocks a publication.
--   • seeds the exceptions Karina decided on 14/12: the three area MedVoice lessons (excecao_intencional), the
--     Dor Torácica MedVoice lesson (aguardando_decisao) and the nine category D materials (sem_tema).
-- Fórmula MedHelp and MemoreCards are out of this check (Karina, section 6.5).
-- Rollback: schema-patch-conferencia-vinculos-2026-12-15-rollback.sql. Re-run safe.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- 1. Exceptions ------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS material_link_exceptions (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resource_type  text   NOT NULL CHECK (resource_type IN ('resumo', 'revalida_up', 'flashcards', 'medvoice')),
  material_id    bigint NOT NULL,
  status         text   NOT NULL CHECK (status IN ('sem_tema', 'aguardando_decisao', 'excecao_intencional')),
  justification  text   NOT NULL CHECK (length(btrim(justification)) > 0),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (resource_type, material_id)
);
COMMENT ON TABLE material_link_exceptions IS
  'Published materials kept without a Meu Plano topic link on purpose or pending a decision, with the justification '
  '(Karina 2026-12-14). Keyed by stable material id: page (resumo, revalida_up), flashcard group, lesson (medvoice).';
ALTER TABLE material_link_exceptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON material_link_exceptions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON material_link_exceptions TO service_role;

-- 2. History ---------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS material_link_history (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at             timestamptz NOT NULL DEFAULT now(),
  actor          uuid,
  source         text NOT NULL,
  action         text NOT NULL CHECK (action IN ('vinculo_criado', 'vinculo_alterado', 'vinculo_removido',
                                                 'excecao_registrada', 'excecao_alterada', 'excecao_removida')),
  resource_type  text NOT NULL,
  material_id    bigint,
  topic_id       bigint,
  link_id        bigint,
  reason         text,
  before         jsonb,
  after          jsonb
);
CREATE INDEX IF NOT EXISTS material_link_history_material_idx ON material_link_history (resource_type, material_id, at DESC);
CREATE INDEX IF NOT EXISTS material_link_history_at_idx ON material_link_history (at DESC);
COMMENT ON TABLE material_link_history IS
  'Append-only history of material ↔ topic links and of link exceptions (Karina 2026-12-14). Written by triggers.';
ALTER TABLE material_link_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON material_link_history FROM PUBLIC, anon, authenticated;
GRANT SELECT ON material_link_history TO service_role;

CREATE OR REPLACE FUNCTION material_link_history_no_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'material_link_history is append-only';
END $$;
DROP TRIGGER IF EXISTS material_link_history_append_only ON material_link_history;
CREATE TRIGGER material_link_history_append_only BEFORE UPDATE OR DELETE ON material_link_history
  FOR EACH ROW EXECUTE FUNCTION material_link_history_no_change();

-- The material a topic_content row points at (stable id): page for resumo / revalida_up, group for flashcards,
-- lesson for medvoice.
CREATE OR REPLACE FUNCTION topic_content_material_id(c topic_content) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE c.resource_type
    WHEN 'flashcards' THEN c.flashcard_group_id
    WHEN 'medvoice'   THEN nullif(c.question_filter->>'lesson_id', '')::bigint
    ELSE c.page_id END
$$;

CREATE OR REPLACE FUNCTION topic_content_link_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public AS $$
DECLARE
  r topic_content;
  act text;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  IF r.resource_type NOT IN ('resumo', 'revalida_up', 'flashcards', 'medvoice') THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.resource_type NOT IN ('resumo', 'revalida_up', 'flashcards', 'medvoice') THEN RETURN NULL; END IF;
    IF OLD.topic_id = NEW.topic_id AND OLD.page_id IS NOT DISTINCT FROM NEW.page_id
       AND OLD.flashcard_group_id IS NOT DISTINCT FROM NEW.flashcard_group_id
       AND OLD.question_filter IS NOT DISTINCT FROM NEW.question_filter THEN RETURN NULL; END IF;
  END IF;
  act := CASE TG_OP WHEN 'INSERT' THEN 'vinculo_criado' WHEN 'UPDATE' THEN 'vinculo_alterado' ELSE 'vinculo_removido' END;
  INSERT INTO material_link_history (actor, source, action, resource_type, material_id, topic_id, link_id, reason, before, after)
  VALUES (nullif(current_setting('app.link_actor', true), '')::uuid,
          coalesce(nullif(current_setting('app.link_source', true), ''), 'sistema'),
          act, r.resource_type, topic_content_material_id(r), r.topic_id, r.id,
          coalesce(nullif(current_setting('app.link_reason', true), ''), r.note),
          CASE WHEN TG_OP <> 'INSERT' THEN jsonb_build_object('topic_id', OLD.topic_id, 'page_id', OLD.page_id,
               'flashcard_group_id', OLD.flashcard_group_id, 'question_filter', OLD.question_filter, 'note', OLD.note) END,
          CASE WHEN TG_OP <> 'DELETE' THEN jsonb_build_object('topic_id', NEW.topic_id, 'page_id', NEW.page_id,
               'flashcard_group_id', NEW.flashcard_group_id, 'question_filter', NEW.question_filter, 'note', NEW.note) END);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS topic_content_link_history ON topic_content;
CREATE TRIGGER topic_content_link_history AFTER INSERT OR UPDATE OR DELETE ON topic_content
  FOR EACH ROW EXECUTE FUNCTION topic_content_link_history();

CREATE OR REPLACE FUNCTION material_link_exception_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public AS $$
DECLARE r material_link_exceptions;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  INSERT INTO material_link_history (actor, source, action, resource_type, material_id, reason, before, after)
  VALUES (nullif(current_setting('app.link_actor', true), '')::uuid,
          coalesce(nullif(current_setting('app.link_source', true), ''), 'sistema'),
          CASE TG_OP WHEN 'INSERT' THEN 'excecao_registrada' WHEN 'UPDATE' THEN 'excecao_alterada' ELSE 'excecao_removida' END,
          r.resource_type, r.material_id, nullif(current_setting('app.link_reason', true), ''),
          CASE WHEN TG_OP <> 'INSERT' THEN jsonb_build_object('status', OLD.status, 'justification', OLD.justification) END,
          CASE WHEN TG_OP <> 'DELETE' THEN jsonb_build_object('status', NEW.status, 'justification', NEW.justification) END);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS material_link_exception_history ON material_link_exceptions;
CREATE TRIGGER material_link_exception_history AFTER INSERT OR UPDATE OR DELETE ON material_link_exceptions
  FOR EACH ROW EXECUTE FUNCTION material_link_exception_history();

-- 3. The published materials ----------------------------------------------------------------------------------
-- One row per published material of the five resources (AudioCards carry their group's id in group_id).
CREATE OR REPLACE VIEW material_link_materials WITH (security_invoker = true) AS
SELECT 'resumo'::text AS resource_type, p.id AS material_id, p.title, NULL::text AS container, p.specialty_id,
       p.slug, NULL::bigint AS group_id, NULL::bigint AS page_id
  FROM pages p
 WHERE p.view = 'resumos' AND p.type = 'plain-content' AND p.status = 'publish'
UNION ALL
SELECT 'revalida_up', p.id, p.title, NULL, p.specialty_id, p.slug, NULL, NULL
  FROM pages p
 WHERE p.view = 'revalida-up' AND p.status = 'publish'
UNION ALL
SELECT 'flashcards', g.id, g.label, p.title, p.specialty_id, p.slug, g.id, p.id
  FROM flashcard_groups g JOIN pages p ON p.id = g.page_id
 WHERE p.status = 'publish'
UNION ALL
SELECT 'audiocard', l.id, l.title, p.title, p.specialty_id, p.slug,
       (SELECT min(g.id) FROM flashcard_groups g JOIN pages gp ON gp.id = g.page_id
         WHERE g.audiocard_lesson_id = l.id AND gp.status = 'publish'), p.id
  FROM lessons l JOIN pages p ON p.id = l.page_id JOIN pages hub ON hub.id = p.parent_id
 WHERE p.status = 'publish' AND hub.slug = 'audiocards'
UNION ALL
SELECT 'medvoice', l.id, l.title, p.title, p.specialty_id, p.slug, NULL, p.id
  FROM lessons l JOIN pages p ON p.id = l.page_id JOIN pages hub ON hub.id = p.parent_id
 WHERE p.status = 'publish' AND hub.slug IN ('medvoice', 'outros-medvoice');
REVOKE ALL ON material_link_materials FROM PUBLIC, anon, authenticated;
GRANT SELECT ON material_link_materials TO service_role;

-- 4. The check (both directions) --------------------------------------------------------------------------------
CREATE OR REPLACE VIEW material_link_check WITH (security_invoker = true) AS
WITH links AS (
  SELECT c.id AS link_id, c.topic_id, c.resource_type, topic_content_material_id(c) AS material_id, c.page_id, c.note,
         c.created_at, t.name AS topic_name, s.name AS topic_specialty, t.specialty_id AS topic_specialty_id
    FROM topic_content c JOIN topics t ON t.id = c.topic_id JOIN specialties s ON s.id = t.specialty_id
   WHERE c.resource_type IN ('resumo', 'revalida_up', 'flashcards', 'medvoice')
),
mat AS (
  SELECT m.*, CASE m.resource_type WHEN 'audiocard' THEN 'flashcards' ELSE m.resource_type END AS link_type,
         CASE m.resource_type WHEN 'audiocard' THEN m.group_id ELSE m.material_id END AS link_material_id
    FROM material_link_materials m
)
SELECT 'material'::text AS direction, m.resource_type, m.material_id, m.title, m.container, m.slug,
       m.specialty_id, sp.name AS specialty, m.group_id,
       CASE WHEN l.topics IS NOT NULL THEN 'vinculado'
            WHEN m.resource_type = 'audiocard' AND m.group_id IS NULL THEN 'aguardando_vinculacao'
            WHEN e.status IS NOT NULL THEN e.status
            ELSE 'aguardando_vinculacao' END AS status,
       l.topics,
       CASE WHEN e.id IS NOT NULL THEN jsonb_build_object('status', e.status, 'justification', e.justification,
            'updated_at', e.updated_at, 'updated_by', e.updated_by) END AS exception,
       NULL::bigint AS link_id, NULL::text AS issue,
       coalesce(m.page_id, m.material_id) AS page_id
  FROM mat m
  LEFT JOIN specialties sp ON sp.id = m.specialty_id
  LEFT JOIN material_link_exceptions e ON e.resource_type = m.link_type AND e.material_id = m.link_material_id
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('link_id', x.link_id, 'topic_id', x.topic_id, 'topic', x.topic_name,
                     'specialty', x.topic_specialty, 'specialty_id', x.topic_specialty_id) ORDER BY x.link_id) AS topics
      FROM links x WHERE x.resource_type = m.link_type AND x.material_id = m.link_material_id
  ) l ON true
UNION ALL
SELECT 'vinculo', x.resource_type, x.material_id,
       coalesce(p.title, g.label, ls.title), NULL, coalesce(p.slug, gp.slug, lp.slug),
       x.topic_specialty_id, x.topic_specialty, NULL,
       'vinculo_inconsistente',
       jsonb_build_array(jsonb_build_object('link_id', x.link_id, 'topic_id', x.topic_id, 'topic', x.topic_name,
                         'specialty', x.topic_specialty, 'specialty_id', x.topic_specialty_id)),
       NULL, x.link_id,
       CASE
         WHEN x.material_id IS NULL THEN 'material_nao_identificado'
         WHEN x.resource_type IN ('resumo', 'revalida_up') AND p.id IS NULL THEN 'material_inexistente'
         WHEN x.resource_type = 'flashcards' AND g.id IS NULL THEN 'material_inexistente'
         WHEN x.resource_type = 'medvoice' AND ls.id IS NULL THEN 'material_inexistente'
         WHEN x.resource_type = 'medvoice' AND ls.page_id IS DISTINCT FROM x.page_id THEN 'pagina_divergente'
         WHEN x.resource_type = 'flashcards' AND g.page_id IS DISTINCT FROM x.page_id THEN 'pagina_divergente'
         ELSE 'material_nao_publicado' END,
       x.page_id
  FROM links x
  LEFT JOIN pages p ON x.resource_type IN ('resumo', 'revalida_up') AND p.id = x.material_id
  LEFT JOIN flashcard_groups g ON x.resource_type = 'flashcards' AND g.id = x.material_id
  LEFT JOIN pages gp ON gp.id = g.page_id
  LEFT JOIN lessons ls ON x.resource_type = 'medvoice' AND ls.id = x.material_id
  LEFT JOIN pages lp ON lp.id = ls.page_id
 WHERE NOT EXISTS (SELECT 1 FROM material_link_materials m
                    WHERE m.resource_type = x.resource_type AND m.material_id = x.material_id
                      AND (x.resource_type NOT IN ('medvoice', 'flashcards') OR m.page_id = x.page_id));
COMMENT ON VIEW material_link_check IS
  'Live two-way check of study material ↔ Meu Plano topic links (Karina 2026-12-14): each published Resumo, '
  'Revalida Up, Flashcards group, AudioCard and MedVoice lesson with its status, and each link whose material is no '
  'longer published or no longer matches. Warns only — nothing is linked automatically.';
REVOKE ALL ON material_link_check FROM PUBLIC, anon, authenticated;
GRANT SELECT ON material_link_check TO service_role;

-- 5. Admin functions (service role only) -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION material_link_set_context(p_actor uuid, p_source text, p_reason text) RETURNS void
LANGUAGE sql AS $$
  SELECT set_config('app.link_actor', coalesce(p_actor::text, ''), true),
         set_config('app.link_source', p_source, true),
         set_config('app.link_reason', coalesce(p_reason, ''), true);
$$;

CREATE OR REPLACE FUNCTION material_link_create(p_actor uuid, p_resource_type text, p_material_id bigint,
                                                p_topic_id bigint, p_reason text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  m material_link_materials;
  new_id bigint;
BEGIN
  IF p_resource_type NOT IN ('resumo', 'revalida_up', 'flashcards', 'medvoice') THEN
    RAISE EXCEPTION 'TIPO_INVALIDO' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO m FROM material_link_materials WHERE resource_type = p_resource_type AND material_id = p_material_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'MATERIAL_NAO_PUBLICADO' USING ERRCODE = 'P0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM topics WHERE id = p_topic_id) THEN RAISE EXCEPTION 'TEMA_INEXISTENTE' USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM topic_content c WHERE c.topic_id = p_topic_id AND c.resource_type = p_resource_type
                AND topic_content_material_id(c) = p_material_id) THEN
    RAISE EXCEPTION 'VINCULO_EXISTENTE' USING ERRCODE = 'P0001';
  END IF;
  PERFORM material_link_set_context(p_actor, 'painel', p_reason);
  INSERT INTO topic_content (topic_id, resource_type, page_id, flashcard_group_id, question_filter, note)
  VALUES (p_topic_id, p_resource_type,
          CASE p_resource_type WHEN 'resumo' THEN m.material_id WHEN 'revalida_up' THEN m.material_id ELSE m.page_id END,
          CASE WHEN p_resource_type = 'flashcards' THEN m.material_id END,
          CASE WHEN p_resource_type = 'medvoice' THEN jsonb_build_object('lesson_id', m.material_id::text, 'lesson_title', m.title) END,
          'Painel ' || to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY') || coalesce(': ' || nullif(btrim(p_reason), ''), ''))
  RETURNING id INTO new_id;
  RETURN new_id;
END $$;

CREATE OR REPLACE FUNCTION material_link_move(p_actor uuid, p_link_id bigint, p_topic_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c topic_content;
BEGIN
  SELECT * INTO c FROM topic_content WHERE id = p_link_id FOR UPDATE;
  IF NOT FOUND OR c.resource_type NOT IN ('resumo', 'revalida_up', 'flashcards', 'medvoice') THEN
    RAISE EXCEPTION 'VINCULO_INEXISTENTE' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM topics WHERE id = p_topic_id) THEN RAISE EXCEPTION 'TEMA_INEXISTENTE' USING ERRCODE = 'P0001'; END IF;
  IF c.topic_id = p_topic_id THEN RAISE EXCEPTION 'MESMO_TEMA' USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM topic_content x WHERE x.topic_id = p_topic_id AND x.resource_type = c.resource_type
                AND topic_content_material_id(x) = topic_content_material_id(c)) THEN
    RAISE EXCEPTION 'VINCULO_EXISTENTE' USING ERRCODE = 'P0001';
  END IF;
  PERFORM material_link_set_context(p_actor, 'painel', p_reason);
  UPDATE topic_content SET topic_id = p_topic_id WHERE id = p_link_id;
END $$;

CREATE OR REPLACE FUNCTION material_link_delete(p_actor uuid, p_link_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c topic_content;
BEGIN
  SELECT * INTO c FROM topic_content WHERE id = p_link_id FOR UPDATE;
  IF NOT FOUND OR c.resource_type NOT IN ('resumo', 'revalida_up', 'flashcards', 'medvoice') THEN
    RAISE EXCEPTION 'VINCULO_INEXISTENTE' USING ERRCODE = 'P0001';
  END IF;
  IF length(btrim(coalesce(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'MOTIVO_OBRIGATORIO' USING ERRCODE = 'P0001'; END IF;
  PERFORM material_link_set_context(p_actor, 'painel', p_reason);
  DELETE FROM topic_content WHERE id = p_link_id;
END $$;

CREATE OR REPLACE FUNCTION material_exception_set(p_actor uuid, p_resource_type text, p_material_id bigint,
                                                  p_status text, p_justification text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_resource_type NOT IN ('resumo', 'revalida_up', 'flashcards', 'medvoice') THEN
    RAISE EXCEPTION 'TIPO_INVALIDO' USING ERRCODE = 'P0001';
  END IF;
  IF p_status NOT IN ('sem_tema', 'aguardando_decisao', 'excecao_intencional') THEN
    RAISE EXCEPTION 'SITUACAO_INVALIDA' USING ERRCODE = 'P0001';
  END IF;
  IF length(btrim(coalesce(p_justification, ''))) = 0 THEN RAISE EXCEPTION 'JUSTIFICATIVA_OBRIGATORIA' USING ERRCODE = 'P0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM material_link_materials WHERE resource_type = p_resource_type AND material_id = p_material_id) THEN
    RAISE EXCEPTION 'MATERIAL_NAO_PUBLICADO' USING ERRCODE = 'P0001';
  END IF;
  PERFORM material_link_set_context(p_actor, 'painel', NULL);
  INSERT INTO material_link_exceptions (resource_type, material_id, status, justification, created_by, updated_by)
  VALUES (p_resource_type, p_material_id, p_status, btrim(p_justification), p_actor, p_actor)
  ON CONFLICT (resource_type, material_id) DO UPDATE
     SET status = EXCLUDED.status, justification = EXCLUDED.justification, updated_by = p_actor, updated_at = now()
   WHERE material_link_exceptions.status IS DISTINCT FROM EXCLUDED.status
      OR material_link_exceptions.justification IS DISTINCT FROM EXCLUDED.justification;
END $$;

CREATE OR REPLACE FUNCTION material_exception_clear(p_actor uuid, p_resource_type text, p_material_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF length(btrim(coalesce(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'MOTIVO_OBRIGATORIO' USING ERRCODE = 'P0001'; END IF;
  PERFORM material_link_set_context(p_actor, 'painel', p_reason);
  DELETE FROM material_link_exceptions WHERE resource_type = p_resource_type AND material_id = p_material_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXCECAO_INEXISTENTE' USING ERRCODE = 'P0001'; END IF;
END $$;

REVOKE ALL ON FUNCTION material_link_set_context(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION material_link_create(uuid, text, bigint, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION material_link_move(uuid, bigint, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION material_link_delete(uuid, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION material_exception_set(uuid, text, bigint, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION material_exception_clear(uuid, text, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION topic_content_link_history() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION material_link_exception_history() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION material_link_create(uuid, text, bigint, bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION material_link_move(uuid, bigint, bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION material_link_delete(uuid, bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION material_exception_set(uuid, text, bigint, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION material_exception_clear(uuid, text, bigint, text) TO service_role;

-- 6. Exceptions Karina decided on 14/12/2026 (msg 1a276da027c85d94), by natural key ----------------------------
SELECT material_link_set_context(NULL, 'patch', 'Karina 14/12/2026 (conferência dos vínculos)');

CREATE TEMP TABLE _exc (typ text, page_title text, lesson_title text, status text, justification text) ON COMMIT DROP;
INSERT INTO _exc VALUES
  ('medvoice', 'Oftalmologia MedVoice', 'Oftalmologia', 'excecao_intencional',
   'Aula de área do MedVoice. Essas aulas devem permanecer sem vínculo individual aos temas, evitando sua programação repetida no Meu Plano (Karina, 14/12/2026).'),
  ('medvoice', 'Otorrinolaringologia MedVoice', 'Otorrinolaringologia', 'excecao_intencional',
   'Aula de área do MedVoice. Essas aulas devem permanecer sem vínculo individual aos temas, evitando sua programação repetida no Meu Plano (Karina, 14/12/2026).'),
  ('medvoice', 'Urologia MedVoice', 'Urologia', 'excecao_intencional',
   'Aula de área do MedVoice. Essas aulas devem permanecer sem vínculo individual aos temas, evitando sua programação repetida no Meu Plano (Karina, 14/12/2026).'),
  ('medvoice', 'Emergência MedVoice', 'Avaliação da Dor Torácica', 'aguardando_decisao',
   'Ainda preciso avaliar o conteúdo integral dessa aula antes de definir o vínculo. Mantenha essa aula sem vínculo até minha decisão (Karina, 14/12/2026).'),
  ('resumo', 'Síndrome Coronariana Crônica Resumos', NULL, 'sem_tema', 'Sem tema cadastrado correspondente. Permanece temporariamente sem vínculo, aguardando a conferência complementar e a decisão da Karina (14/12/2026).'),
  ('resumo', 'Osteoartrite Resumos', NULL, 'sem_tema', 'Sem tema cadastrado correspondente. Permanece temporariamente sem vínculo, aguardando a conferência complementar e a decisão da Karina (14/12/2026).'),
  ('resumo', 'Neoplasias do Sistema Nervoso Resumos', NULL, 'sem_tema', 'Sem tema cadastrado correspondente. Permanece temporariamente sem vínculo, aguardando a conferência complementar e a decisão da Karina (14/12/2026).'),
  ('resumo', 'Anemia de Doença Crônica Resumos', NULL, 'sem_tema', 'Sem tema cadastrado correspondente. Permanece temporariamente sem vínculo, aguardando a conferência complementar e a decisão da Karina (14/12/2026).'),
  ('resumo', 'Doença Celíaca Resumos', NULL, 'sem_tema', 'Sem tema cadastrado correspondente. Permanece temporariamente sem vínculo, aguardando a conferência complementar e a decisão da Karina (14/12/2026).'),
  ('resumo', 'Transtornos Psicóticos Resumos', NULL, 'sem_tema', 'Sem tema cadastrado correspondente. Permanece temporariamente sem vínculo, aguardando a conferência complementar e a decisão da Karina (14/12/2026).'),
  ('resumo', 'Abdome Agudo Hemorrágico Resumos', NULL, 'sem_tema', 'Sem tema cadastrado correspondente. Permanece temporariamente sem vínculo, aguardando a conferência complementar e a decisão da Karina (14/12/2026).'),
  ('medvoice', 'Psiquiatria MedVoice', 'Transtornos Psicóticos', 'sem_tema', 'Sem tema cadastrado correspondente. Permanece temporariamente sem vínculo, aguardando a conferência complementar e a decisão da Karina (14/12/2026).'),
  ('medvoice', 'Cirurgia Geral MedVoice', 'Abdome Agudo Hemorrágico', 'sem_tema', 'Sem tema cadastrado correspondente. Permanece temporariamente sem vínculo, aguardando a conferência complementar e a decisão da Karina (14/12/2026).');

CREATE TEMP TABLE _exc_res ON COMMIT DROP AS
SELECT e.*, (SELECT array_agg(m.material_id) FROM material_link_materials m
               WHERE m.resource_type = e.typ
                 AND CASE e.typ WHEN 'resumo' THEN m.title = e.page_title ELSE m.container = e.page_title AND m.title = e.lesson_title END) AS ids
  FROM _exc e;
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(coalesce(lesson_title, page_title), '; ') INTO bad FROM _exc_res WHERE coalesce(array_length(ids, 1), 0) <> 1;
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'conferencia-vinculos: exception material not found exactly once: %', bad; END IF;
END $$;
INSERT INTO material_link_exceptions (resource_type, material_id, status, justification)
SELECT typ, ids[1], status, justification FROM _exc_res
ON CONFLICT (resource_type, material_id) DO NOTHING;

DO $$
BEGIN
  IF (SELECT count(*) FROM material_link_exceptions) < 13 THEN RAISE EXCEPTION 'conferencia-vinculos: expected 13 exceptions'; END IF;
END $$;

COMMIT;
