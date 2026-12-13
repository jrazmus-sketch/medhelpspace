-- Correção de gabarito de questão oficial aplicada a todas as cópias (Karina 2026-12-11, message 1a26770f767ffb01,
-- answer 3 SIM). TEST ENVIRONMENT ONLY until Karina authorizes production (an independent correction, with its own
-- validation and authorization).
--
-- Her rule: when the key of an official Revalida question is corrected (correção de cadastro or retificação oficial
-- do Inep), the correction is applied to EVERY copy of that question (quiz_questions sharing exam_question_id) in the
-- same publication — same records (ids), topic links, answers, results, Meu Plano and Revisão preserved; each copy
-- logged with date, time, author and reason. A draft or conflict on another copy's page is never overwritten: the
-- publication is refused and nothing is written. An unpublished copy keeps its status.
--
-- Independent of the version of content_draft_publish installed (Etapa 3 on production, Etapa 3 + importação I1 in
-- the test environment): the correction is carried by the answer-key log, which every publication path writes
-- (Editor completo, import, a future Edição rápida — all through content_draft_publish).
--   1. quiz_answer_key_changes.propagated_from (new): the log row of the correction a copy's row comes from.
--   2. content_versions.source gains 'gabarito_copia': each copy's page gets a version (before / after), like any
--      publication, so its history shows the correction and a restore sees it.
--   3. quiz_key_letters(answers): the letters marked correct ("B", "AC"), the comparison used for copies.
--   4. content_draft_key_changes (replaced, same output plus): for an official question, `answers_recorded` counts the
--      answers on ALL its copies (so the editor is asked for the kind whenever any copy was answered), with
--      `answers_recorded_here` (this record) and `copies` (each other copy: page, status, answers, and why it would
--      block: an open draft on its page, a copy on this same page with another key, alternatives that differ in
--      number, order or text — quiz_answer_texts, Karina 2026-12-13).
--   5. Triggers on quiz_answer_key_changes: BEFORE INSERT keeps answers_recorded per record; AFTER INSERT applies the
--      correction to the other copies (positions marked correct copied by position — an official question keeps the
--      booklet's order and number of alternatives), or raises KEY_COPIES_BLOCKED, which rolls the whole publication
--      back. Annulments are not concerned (the mark lives on the shared registration already).
--
-- Rollback: schema-patch-gabarito-copias-rollback.sql.

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  IF to_regclass('public.quiz_answer_key_changes') IS NULL OR to_regprocedure('public.content_page_snapshot(bigint)') IS NULL THEN
    RAISE EXCEPTION 'schema-patch-previa-conteudo-etapa3.sql must be installed first';
  END IF;
END $$;

-- ── 1. log: where a copy's row comes from ────────────────────────────────────────────────────────────────────────
ALTER TABLE public.quiz_answer_key_changes ADD COLUMN IF NOT EXISTS propagated_from bigint;
COMMENT ON COLUMN public.quiz_answer_key_changes.propagated_from IS
  'Copy of an official question corrected together with it (Karina 2026-12-11): the id of the log row of the correction '
  'published on the original page. NULL = a correction published on this page.';

-- ── 2. content_versions.source: 'gabarito_copia' ─────────────────────────────────────────────────────────────────
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
   WHERE conrelid = 'public.content_versions'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%source%';
  IF c IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = c AND pg_get_constraintdef(oid) LIKE '%gabarito_copia%') THEN
    EXECUTE format('ALTER TABLE public.content_versions DROP CONSTRAINT %I', c);
    ALTER TABLE public.content_versions ADD CONSTRAINT content_versions_source_check
      CHECK (source = ANY (ARRAY['editor'::text, 'restore'::text, 'gabarito_copia'::text])) NOT VALID;
    ALTER TABLE public.content_versions VALIDATE CONSTRAINT content_versions_source_check;
  END IF;
END $$;

-- ── 3. the letters marked correct ────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.quiz_key_letters(p_answers jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $$
  SELECT coalesce(string_agg(chr(64 + o::int), '' ORDER BY o), '')
    FROM jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) WITH ORDINALITY AS a(x, o)
   WHERE (x ->> 'correct')::boolean IS TRUE
$$;

-- ── 3b. the alternatives' text, for the copy comparison (Karina 2026-12-13, Parte 1 item 2) ────────────────────
-- "A correspondência entre as alternativas das diferentes cópias considera não somente a quantidade de alternativas,
-- mas também a ordem e o conteúdo correspondente à letra do gabarito." A copy whose alternatives differ in number,
-- order or text never receives the correction (the whole publication is refused). Only presentation is ignored: HTML
-- tags and &nbsp;, Unicode compatibility forms (O₂ = O2), letter case, spaces, a leading letter label written in the
-- text ("(B) ", "B) ", "B. ") and the punctuation at the very end of an alternative.
CREATE OR REPLACE FUNCTION public.quiz_answer_texts(p_answers jsonb)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $$
  SELECT coalesce(array_agg(t ORDER BY o), '{}'::text[])
    FROM (
      SELECT o,
             regexp_replace(
               regexp_replace(
                 btrim(regexp_replace(lower(normalize(
                   regexp_replace(regexp_replace(coalesce(x ->> 'text', ''), '<[^>]*>', ' ', 'g'), '&nbsp;|&#160;', ' ', 'gi'),
                   NFKC)), '\s+', ' ', 'g')),
                 '^\(?[a-e]\s*[).:-]\s*', ''),
               '[\s.;:]+$', '') AS t
        FROM jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) WITH ORDINALITY AS a(x, o)
    ) s
$$;

-- ── 4. what the editor is shown before publishing ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.content_draft_key_changes(p_page_id bigint)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT coalesce(jsonb_agg(x.row ORDER BY x.ord, x.change), '[]'::jsonb)
    FROM (
      SELECT d.ord, 'key' AS change, jsonb_build_object(
               'change', 'key',
               'question_id', q.id,
               'position', d.ord,
               'question', left(regexp_replace(coalesce(d.item ->> 'question', ''), '<[^>]*>', '', 'g'), 160),
               'previous_key', quiz_answer_key_of(q.answers),
               'new_key', quiz_answer_key_of(d.item -> 'answers'),
               -- An official question: the answers on every copy (Karina 2026-12-11), so the kind is asked whenever
               -- any copy was answered.
               'answers_recorded', CASE WHEN q.exam_question_id IS NULL
                                        THEN (SELECT count(*) FROM quiz_attempts a WHERE a.question_id = q.id)
                                        ELSE (SELECT count(*) FROM quiz_attempts a JOIN quiz_questions c ON c.id = a.question_id
                                               WHERE c.exam_question_id = q.exam_question_id) END,
               'answers_recorded_here', (SELECT count(*) FROM quiz_attempts a WHERE a.question_id = q.id),
               'official', q.exam_question_id IS NOT NULL,
               'copies', coalesce((
                 SELECT jsonb_agg(jsonb_build_object(
                          'question_id', c.id,
                          'page_id', c.page_id,
                          'page_title', p.title,
                          'page_status', p.status,
                          'answers_recorded', (SELECT count(*) FROM quiz_attempts a WHERE a.question_id = c.id),
                          'aligned', quiz_key_letters(coalesce(dc.item -> 'answers', c.answers)) = quiz_key_letters(d.item -> 'answers'),
                          'blocked', CASE
                            WHEN quiz_key_letters(coalesce(dc.item -> 'answers', c.answers)) = quiz_key_letters(d.item -> 'answers') THEN NULL
                            WHEN c.page_id = p_page_id THEN 'same_page'
                            WHEN quiz_answer_texts(c.answers) IS DISTINCT FROM quiz_answer_texts(d.item -> 'answers') THEN 'alternatives'
                            WHEN EXISTS (SELECT 1 FROM content_drafts od WHERE od.page_id = c.page_id) THEN 'draft'
                          END) ORDER BY c.page_id = p_page_id DESC, p.title, c.id)
                   FROM quiz_questions c
                   JOIN pages p ON p.id = c.page_id
                   -- a copy on this same page: the draft's version of it
                   LEFT JOIN LATERAL (
                     SELECT e.item FROM jsonb_array_elements(coalesce(cd.payload -> 'questions', '[]'::jsonb)) e(item)
                      WHERE c.page_id = p_page_id AND (e.item ->> 'id')::bigint = c.id LIMIT 1) dc ON true
                  WHERE q.exam_question_id IS NOT NULL AND c.exam_question_id = q.exam_question_id AND c.id <> q.id), '[]'::jsonb)
             ) AS row
        FROM content_drafts cd
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(cd.payload -> 'questions', '[]'::jsonb)) WITH ORDINALITY AS d(item, ord)
        JOIN quiz_questions q ON q.id = (d.item ->> 'id')::bigint AND q.page_id = cd.page_id
       WHERE cd.page_id = p_page_id
         AND d.item ->> 'id' IS NOT NULL
         AND quiz_answer_key_changed(q.answers, d.item -> 'answers')
      UNION ALL
      SELECT d.ord, 'annulment', jsonb_build_object(
               'change', 'annulment',
               'annulled', (d.item ->> 'annulled')::boolean,
               'question_id', q.id,
               'position', d.ord,
               'question', left(regexp_replace(coalesce(d.item ->> 'question', ''), '<[^>]*>', '', 'g'), 160),
               'previous_key', quiz_answer_key_of(q.answers),
               'new_key', quiz_answer_key_of(d.item -> 'answers'),
               'answers_recorded', (SELECT count(*) FROM quiz_attempts a WHERE a.question_id = q.id),
               'official', true)
        FROM content_drafts cd
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(cd.payload -> 'questions', '[]'::jsonb)) WITH ORDINALITY AS d(item, ord)
        JOIN quiz_questions q ON q.id = (d.item ->> 'id')::bigint AND q.page_id = cd.page_id
        JOIN exam_questions e ON e.id = q.exam_question_id
       WHERE cd.page_id = p_page_id
         AND d.item ->> 'id' IS NOT NULL
         AND jsonb_typeof(d.item -> 'annulled') = 'boolean'
         AND (d.item ->> 'annulled')::boolean IS DISTINCT FROM e.annulled
    ) x
$function$;

-- ── 5. the correction reaches every copy ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.quiz_answer_key_changes_own_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  -- Each log row records the answers of ITS record (the editor saw the official question's total).
  NEW.answers_recorded := (SELECT count(*) FROM quiz_attempts a WHERE a.question_id = NEW.question_id);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.quiz_answer_key_changes_to_copies()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  src      quiz_questions%ROWTYPE;
  c        record;
  letters  text;
  blocked  jsonb := '[]'::jsonb;
  todo     bigint[] := '{}';
  cid      bigint;
  cp       bigint;
  before_s jsonb;
  ver      integer;
  prev     jsonb;
BEGIN
  IF NEW.propagated_from IS NOT NULL OR NEW.kind NOT IN ('correcao_cadastro', 'retificacao_inep', 'sem_respostas') THEN
    RETURN NULL;
  END IF;
  SELECT * INTO src FROM quiz_questions WHERE id = NEW.question_id;
  IF NOT FOUND OR src.exam_question_id IS NULL THEN RETURN NULL; END IF;
  letters := quiz_key_letters(src.answers);

  FOR c IN
    SELECT q.id, q.page_id, q.answers, p.title FROM quiz_questions q JOIN pages p ON p.id = q.page_id
     WHERE q.exam_question_id = src.exam_question_id AND q.id <> src.id ORDER BY q.page_id, q.id
  LOOP
    IF quiz_key_letters(c.answers) = letters THEN CONTINUE; END IF;  -- already the corrected key
    IF c.page_id = src.page_id THEN
      blocked := blocked || jsonb_build_object('question_id', c.id, 'page_id', c.page_id, 'page_title', c.title, 'reason', 'same_page');
      CONTINUE;
    END IF;
    -- number, order and text of the alternatives (Karina 2026-12-13): never propagated to a divergent transcription
    IF quiz_answer_texts(c.answers) IS DISTINCT FROM quiz_answer_texts(src.answers) THEN
      blocked := blocked || jsonb_build_object('question_id', c.id, 'page_id', c.page_id, 'page_title', c.title, 'reason', 'alternatives');
      CONTINUE;
    END IF;
    -- the same lock a publication or a restore of that page takes
    PERFORM pg_advisory_xact_lock(hashtext('content_draft'), c.page_id::integer);
    IF EXISTS (SELECT 1 FROM content_drafts d WHERE d.page_id = c.page_id) THEN
      blocked := blocked || jsonb_build_object('question_id', c.id, 'page_id', c.page_id, 'page_title', c.title, 'reason', 'draft');
      CONTINUE;
    END IF;
    todo := todo || c.id;
  END LOOP;

  IF jsonb_array_length(blocked) > 0 THEN
    RAISE EXCEPTION 'KEY_COPIES_BLOCKED' USING ERRCODE = 'P0001', DETAIL = blocked::text,
      HINT = 'Outra cópia desta questão oficial não pode receber a correção agora; nada foi publicado.';
  END IF;

  FOREACH cid IN ARRAY todo LOOP
    SELECT page_id, answers INTO cp, prev FROM quiz_questions WHERE id = cid;
    before_s := content_page_snapshot(cp);
    UPDATE quiz_questions q
       SET answers = (SELECT jsonb_agg(x || jsonb_build_object('correct', coalesce((src.answers -> (o::int - 1) ->> 'correct')::boolean, false))
                                       ORDER BY o)
                        FROM jsonb_array_elements(q.answers) WITH ORDINALITY AS a(x, o))
     WHERE q.id = cid;
    SELECT coalesce(max(version), 0) + 1 INTO ver FROM content_versions WHERE page_id = cp;
    INSERT INTO content_versions (page_id, version, before_snapshot, after_snapshot, retired_lesson_ids, source, published_by)
    VALUES (cp, ver, before_s, content_page_snapshot(cp), '{}', 'gabarito_copia', NEW.changed_by);
    INSERT INTO quiz_answer_key_changes (question_id, page_id, content_version, kind, previous_key, new_key,
                                         answers_recorded, reason, changed_by, propagated_from)
    SELECT cid, cp, ver, NEW.kind, quiz_answer_key_of(prev), quiz_answer_key_of(q.answers), 0, NEW.reason, NEW.changed_by, NEW.id
      FROM quiz_questions q WHERE q.id = cid;
  END LOOP;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.quiz_key_letters(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.quiz_answer_texts(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_draft_key_changes(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.quiz_answer_key_changes_own_count() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.quiz_answer_key_changes_to_copies() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quiz_key_letters(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.quiz_answer_texts(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_draft_key_changes(bigint) TO service_role;

DROP TRIGGER IF EXISTS quiz_answer_key_changes_own_count ON public.quiz_answer_key_changes;
CREATE TRIGGER quiz_answer_key_changes_own_count
  BEFORE INSERT ON public.quiz_answer_key_changes
  FOR EACH ROW EXECUTE FUNCTION public.quiz_answer_key_changes_own_count();

DROP TRIGGER IF EXISTS quiz_answer_key_changes_to_copies ON public.quiz_answer_key_changes;
CREATE TRIGGER quiz_answer_key_changes_to_copies
  AFTER INSERT ON public.quiz_answer_key_changes
  FOR EACH ROW EXECUTE FUNCTION public.quiz_answer_key_changes_to_copies();

COMMIT;
