-- Content preview — Etapa 3: Questões and Simulados (Karina 2026-12-10, message 1a2625f49246b221).
-- TEST ENVIRONMENT ONLY until Karina authorizes production.
--
-- Builds on schema-patch-previa-conteudo-etapa1.sql (must be installed first). Additive:
--   1. quiz_answer_key_changes — every answer-key change published by the Editor completo: previous and new key,
--      answers already recorded, kind (correção de cadastro / retificação oficial do Inep / questão nova), reason,
--      author, date. Never updated or deleted by the app.
--   2. quiz_answer_key_of(answers) + content_draft_key_changes(page) — one definition of "the key changed",
--      used by the editor's confirmation and enforced again by the publication.
--   3. content_page_snapshot(page) — question pages also carry their questions (lesson pages: unchanged shape, so a
--      draft started under Etapa 1 still matches its base).
--   4. content_draft_publish(page, revision, user, accept_live, key_decisions) — questions updated IN PLACE by id
--      (two-phase reorder: UNIQUE(page_id, position) is not deferrable), new ones inserted, removed ones through
--      archive_or_delete_quiz_questions (answered → arquivo with their answers; unanswered → removed). A key change
--      on an answered question is refused unless the editor confirmed it ("Corrigir no mesmo registro" with its kind,
--      or "Publicar como questão nova" — never for an official Revalida question). Past answers are never
--      recalculated: quiz_attempts.is_correct stays as recorded.
--
--   5. Karina 2026-12-11 (approval of Etapa 3, message 1a26323ca7dda842): a reason is required for every key change
--      and every annulment; "Anulada pelo Inep" is a mark of an official question, kept in the same record
--      (exam_questions.annulled, logged as anulacao_inep / anulacao_revertida, nothing recalculated); the letter
--      written in an alternative's text must be the letter shown (quiz_answer_letter_mismatches), which also keeps
--      the Inep booklet's order; an official question never gains or loses an alternative.
--
-- Rules (Karina 2026-12-10): corrections stay in the same record (spelling, formatting, transcription, comments,
-- a key registered wrongly, an official Inep rectification); "Publicar como questão nova" only for an effective
-- replacement; a key correction of an official Revalida question never creates a new question.
--
-- Rollback: schema-patch-previa-conteudo-etapa3-rollback.sql (restores the Etapa 1 functions; refuses once a key
-- change was recorded or a question-page draft exists).

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  IF to_regclass('public.content_drafts') IS NULL OR to_regclass('public.content_versions') IS NULL THEN
    RAISE EXCEPTION 'schema-patch-previa-conteudo-etapa1.sql must be installed first';
  END IF;
END $$;

-- ── 1. answer-key change log ─────────────────────────────────────────────────
-- No FK: like content_versions, the record outlives the rows it describes.
CREATE TABLE IF NOT EXISTS public.quiz_answer_key_changes (
  id                bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  question_id       bigint      NOT NULL,           -- the question as published before the change
  new_question_id   bigint,                         -- set only for "Publicar como questão nova"
  page_id           bigint      NOT NULL,
  content_version   integer,                        -- content_versions.version of the publication
  kind              text        NOT NULL CHECK (kind IN ('correcao_cadastro', 'retificacao_inep', 'questao_nova', 'sem_respostas',
                                                       'anulacao_inep', 'anulacao_revertida')),
  previous_key      jsonb       NOT NULL,           -- [{"letter":"A","text":"..."}]
  new_key           jsonb       NOT NULL,
  answers_recorded  integer     NOT NULL DEFAULT 0, -- quiz_attempts on the question when it was published
  reason            text,
  changed_by        uuid,
  changed_at        timestamptz NOT NULL DEFAULT now()
);
-- Installed before the annulment kinds (test environment, 11/12): the check is widened in place.
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
   WHERE conrelid = 'public.quiz_answer_key_changes'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%kind%' AND pg_get_constraintdef(oid) NOT LIKE '%anulacao_inep%';
  IF c IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.quiz_answer_key_changes DROP CONSTRAINT %I', c);
    ALTER TABLE public.quiz_answer_key_changes ADD CONSTRAINT quiz_answer_key_changes_kind_check
      CHECK (kind IN ('correcao_cadastro', 'retificacao_inep', 'questao_nova', 'sem_respostas', 'anulacao_inep', 'anulacao_revertida'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS quiz_answer_key_changes_question_idx ON public.quiz_answer_key_changes (question_id, changed_at);
ALTER TABLE public.quiz_answer_key_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.quiz_answer_key_changes FROM anon, authenticated;

-- ── 2. what "the key changed" means ──────────────────────────────────────────
-- The correct alternatives as [{letter, text}] in display order.
CREATE OR REPLACE FUNCTION public.quiz_answer_key_of(p_answers jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('letter', chr(64 + a.ord::int), 'text', a.val ->> 'text') ORDER BY a.ord), '[]'::jsonb)
    FROM jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) WITH ORDINALITY AS a(val, ord)
   WHERE coalesce((a.val ->> 'correct')::boolean, false)
$$;

-- An alternative's text without the letter written at its start ("(B) …"): moving an alternative rewrites that
-- letter, which is neither a key change nor a new text (Karina 2026-12-11).
CREATE OR REPLACE FUNCTION public.quiz_answer_text_core(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT btrim(regexp_replace(coalesce(p_text, ''), '^((<[^>]*>|&nbsp;|[[:space:]])*)\(([A-J])\)', '\1'))
$$;

-- A key change = the correct alternative is another one. Reordering the alternatives (same correct text) is not a
-- change; fixing the wording of the correct alternative in its place (same letter) is not a change either.
CREATE OR REPLACE FUNCTION public.quiz_answer_key_changed(p_before jsonb, p_after jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT (SELECT coalesce(array_agg(quiz_answer_text_core(k ->> 'text') ORDER BY quiz_answer_text_core(k ->> 'text')), '{}') FROM jsonb_array_elements(quiz_answer_key_of(p_before)) k)
           IS DISTINCT FROM
         (SELECT coalesce(array_agg(quiz_answer_text_core(k ->> 'text') ORDER BY quiz_answer_text_core(k ->> 'text')), '{}') FROM jsonb_array_elements(quiz_answer_key_of(p_after)) k)
     AND (
           -- another letter is now correct...
           (SELECT coalesce(array_agg(k ->> 'letter' ORDER BY k ->> 'letter'), '{}') FROM jsonb_array_elements(quiz_answer_key_of(p_before)) k)
             IS DISTINCT FROM
           (SELECT coalesce(array_agg(k ->> 'letter' ORDER BY k ->> 'letter'), '{}') FROM jsonb_array_elements(quiz_answer_key_of(p_after)) k)
           -- ...or a previously correct alternative is still there, now marked wrong (a different alternative was
           -- marked correct and moved into the old letter: not a text fix).
           OR EXISTS (
             SELECT 1
               FROM jsonb_array_elements(quiz_answer_key_of(p_before)) k
               JOIN jsonb_array_elements(coalesce(p_after, '[]'::jsonb)) a
                 ON quiz_answer_text_core(a ->> 'text') = quiz_answer_text_core(k ->> 'text')
                AND NOT coalesce((a ->> 'correct')::boolean, false)
           )
         )
$$;

-- The letter written inside an alternative's text ("(B) …", as in 27,811 of the 27,831 published alternatives) must be
-- the letter the student sees (Karina 2026-12-11): the positions whose written letter is another one. Alternatives
-- with no written letter are not checked.
CREATE OR REPLACE FUNCTION public.quiz_answer_letter_mismatches(p_answers jsonb)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT coalesce(array_agg(chr(64 + a.ord::int) ORDER BY a.ord), '{}')
    FROM jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) WITH ORDINALITY AS a(val, ord),
         LATERAL (SELECT substring(
                    regexp_replace(replace(regexp_replace(coalesce(a.val ->> 'text', ''), '<[^>]*>', '', 'g'), '&nbsp;', ' '),
                                   '^[[:space:]]+', '')
                    FROM '^\(([A-J])\)') AS written) w
   WHERE w.written IS NOT NULL AND w.written <> chr(64 + a.ord::int)
$$;

-- Every question of the page's draft whose key differs from the published one, with the answers already recorded.
-- Also (change = 'annulment') every official question whose "Anulada pelo Inep" mark changes in the draft.
CREATE OR REPLACE FUNCTION public.content_draft_key_changes(p_page_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT coalesce(jsonb_agg(x.row ORDER BY x.ord, x.change), '[]'::jsonb)
    FROM (
      SELECT d.ord, 'key' AS change, jsonb_build_object(
               'change', 'key',
               'question_id', q.id,
               'position', d.ord,
               'question', left(regexp_replace(coalesce(d.item ->> 'question', ''), '<[^>]*>', '', 'g'), 160),
               'previous_key', quiz_answer_key_of(q.answers),
               'new_key', quiz_answer_key_of(d.item -> 'answers'),
               'answers_recorded', (SELECT count(*) FROM quiz_attempts a WHERE a.question_id = q.id),
               'official', q.exam_question_id IS NOT NULL) AS row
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
$$;

-- ── 3. the page as published ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.content_page_snapshot(p_page_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'page', jsonb_build_object(
      'title', p.title, 'slug', p.slug, 'status', p.status, 'specialty_id', p.specialty_id,
      'track_id', p.track_id, 'view', p.view, 'content_module_id', p.content_module_id, 'notes', p.notes),
    'lessons', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', l.id, 'title', l.title, 'body_html', l.body_html, 'audio_url', l.audio_url)
             ORDER BY l.position, l.id)
        FROM lessons l WHERE l.page_id = p.id), '[]'::jsonb))
  || CASE WHEN p.type = 'h5p-quiz' AND p.track_id IS DISTINCT FROM 3 THEN
       jsonb_build_object('questions', COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
                  'id', q.id, 'question', q.question, 'answers', q.answers,
                  'media_url', q.media_url, 'explanation_html', q.explanation_html)
                  -- official Revalida questions also carry their "Anulada pelo Inep" mark (Karina 2026-12-11)
                  || CASE WHEN e.id IS NOT NULL THEN jsonb_build_object('annulled', e.annulled) ELSE '{}'::jsonb END
                ORDER BY q.position, q.id)
           FROM quiz_questions q LEFT JOIN exam_questions e ON e.id = q.exam_question_id
          WHERE q.page_id = p.id), '[]'::jsonb))
     ELSE '{}'::jsonb END
  FROM pages p WHERE p.id = p_page_id
$$;

-- ── 4. publish ───────────────────────────────────────────────────────────────
-- The Etapa 1 signature is replaced (the code published before Etapa 3 calls it with named arguments, which this
-- one still accepts: p_key_decisions defaults to NULL).
DROP FUNCTION IF EXISTS public.content_draft_publish(bigint, integer, uuid, jsonb);

CREATE OR REPLACE FUNCTION public.content_draft_publish(
  p_page_id bigint, p_revision integer, p_user uuid, p_accept_live jsonb DEFAULT NULL, p_key_decisions jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d            content_drafts%ROWTYPE;
  pg           pages%ROWTYPE;
  live         jsonb;
  meta         jsonb;
  item         jsonb;
  idx          integer := 0;
  kept         bigint[] := '{}';
  retired      bigint[] := '{}';
  retired_page bigint;
  retired_slug text;
  next_pos     integer;
  new_version  integer;
  lid          bigint;
  generated    boolean;
  -- questions
  has_q        boolean;
  q_kept       bigint[] := '{}';
  q_renew      bigint[] := '{}';
  q_removed    bigint[] := '{}';
  q_archived   bigint[] := '{}';
  q_deleted    bigint[] := '{}';
  qid          bigint;
  new_qid      bigint;
  kc           jsonb;
  kcs          jsonb;
  dec          jsonb;
  missing      jsonb := '[]'::jsonb;
  log_rows     jsonb := '[]'::jsonb;
  annul_rows   jsonb := '[]'::jsonb;
  r            record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('content_draft'), p_page_id::integer);

  SELECT * INTO d FROM content_drafts WHERE page_id = p_page_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'NO_DRAFT'); END IF;
  IF d.revision <> p_revision THEN
    RETURN jsonb_build_object('ok', false, 'error', 'DRAFT_CHANGED', 'revision', d.revision);
  END IF;

  SELECT * INTO pg FROM pages WHERE id = p_page_id FOR UPDATE;
  live := content_page_snapshot(p_page_id);
  IF live IS DISTINCT FROM coalesce(p_accept_live, d.base) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'BASE_CHANGED', 'live', live, 'base', d.base);
  END IF;

  meta := d.payload -> 'page';
  IF EXISTS (SELECT 1 FROM pages WHERE slug = meta ->> 'slug' AND id <> p_page_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'SLUG_TAKEN');
  END IF;
  IF length(btrim(coalesce(meta ->> 'title', ''))) = 0 OR length(btrim(coalesce(meta ->> 'slug', ''))) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'INVALID');
  END IF;

  has_q := live ? 'questions' AND d.payload ? 'questions';

  -- ── questions: validation and the answer-key confirmation, before anything is written ──
  IF has_q THEN
    idx := 0;
    FOR item IN SELECT * FROM jsonb_array_elements(d.payload -> 'questions') LOOP
      idx := idx + 1;
      IF length(btrim(regexp_replace(coalesce(item ->> 'question', ''), '<[^>]*>', '', 'g'))) = 0
         OR jsonb_typeof(item -> 'answers') <> 'array' OR jsonb_array_length(item -> 'answers') < 2
         OR jsonb_array_length(quiz_answer_key_of(item -> 'answers')) = 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'INVALID_QUESTION', 'position', idx);
      END IF;
      -- The letter written in an alternative's text is the letter shown (Karina 2026-12-11). For an official question
      -- this also keeps the Inep booklet's order: every official alternative carries its letter.
      IF cardinality(quiz_answer_letter_mismatches(item -> 'answers')) > 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'LETTER_MISMATCH', 'position', idx,
                                  'letters', to_jsonb(quiz_answer_letter_mismatches(item -> 'answers')));
      END IF;
      IF item ->> 'id' IS NOT NULL THEN
        qid := (item ->> 'id')::bigint;
        IF qid = ANY (q_kept) THEN
          RAISE EXCEPTION 'content_draft_publish: question % named twice', qid;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM quiz_questions q WHERE q.id = qid AND q.page_id = p_page_id) THEN
          RAISE EXCEPTION 'content_draft_publish: question % does not belong to page %', qid, p_page_id;
        END IF;
        -- An official question keeps the booklet's alternatives: a transcription fix never adds or removes one.
        IF EXISTS (SELECT 1 FROM quiz_questions q WHERE q.id = qid AND q.exam_question_id IS NOT NULL
                      AND jsonb_array_length(q.answers) <> jsonb_array_length(item -> 'answers')) THEN
          RETURN jsonb_build_object('ok', false, 'error', 'OFFICIAL_ALTERNATIVES', 'position', idx);
        END IF;
        q_kept := q_kept || qid;
      END IF;
    END LOOP;

    kcs := content_draft_key_changes(p_page_id);
    FOR kc IN SELECT * FROM jsonb_array_elements(kcs) LOOP
      qid := (kc ->> 'question_id')::bigint;
      -- Every key change and every annulment needs a reason (Karina 2026-12-11); an answered key change also needs
      -- its kind ("Corrigir no mesmo registro") or "Publicar como questão nova".
      IF kc ->> 'change' = 'annulment' THEN
        dec := p_key_decisions -> ('a' || qid::text);
        IF dec IS NULL OR length(btrim(coalesce(dec ->> 'reason', ''))) = 0 THEN
          missing := missing || kc;
          CONTINUE;
        END IF;
        annul_rows := annul_rows || jsonb_build_object('question_id', qid, 'annulled', (kc ->> 'annulled')::boolean);
        log_rows := log_rows || jsonb_build_object(
          'question_id', qid,
          'kind', CASE WHEN (kc ->> 'annulled')::boolean THEN 'anulacao_inep' ELSE 'anulacao_revertida' END,
          'previous_key', kc -> 'previous_key',
          'new_key', kc -> 'new_key',
          'answers_recorded', (kc ->> 'answers_recorded')::integer,
          'reason', btrim(dec ->> 'reason'));
        CONTINUE;
      END IF;
      dec := p_key_decisions -> (qid::text);
      IF dec IS NULL OR length(btrim(coalesce(dec ->> 'reason', ''))) = 0 THEN
        missing := missing || kc;
        CONTINUE;
      END IF;
      IF (kc ->> 'answers_recorded')::integer > 0 THEN
        IF NOT coalesce((dec ->> 'mode' = 'same' AND dec ->> 'kind' IN ('correcao_cadastro', 'retificacao_inep'))
                        OR dec ->> 'mode' = 'new', false) THEN
          missing := missing || kc;
          CONTINUE;
        END IF;
        IF dec ->> 'mode' = 'new' AND (kc ->> 'official')::boolean THEN
          RETURN jsonb_build_object('ok', false, 'error', 'KEY_CHANGE_OFFICIAL_SAME_RECORD', 'question_id', qid);
        END IF;
        IF dec ->> 'mode' = 'new' THEN
          q_renew := q_renew || qid;
        END IF;
      END IF;
      log_rows := log_rows || jsonb_build_object(
        'question_id', qid,
        'kind', CASE WHEN (kc ->> 'answers_recorded')::integer = 0 THEN 'sem_respostas'
                     WHEN dec ->> 'mode' = 'new' THEN 'questao_nova'
                     ELSE dec ->> 'kind' END,
        'previous_key', kc -> 'previous_key',
        'new_key', kc -> 'new_key',
        'answers_recorded', (kc ->> 'answers_recorded')::integer,
        'reason', btrim(dec ->> 'reason'));
    END LOOP;
    IF jsonb_array_length(missing) > 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'KEY_CHANGE_UNCONFIRMED', 'changes', missing);
    END IF;
  END IF;

  -- The version first: the page exactly as it was, and as it is about to become.
  SELECT coalesce(max(version), 0) + 1 INTO new_version FROM content_versions WHERE page_id = p_page_id;

  -- ── lessons (unchanged from Etapa 1) ──
  FOR item IN SELECT * FROM jsonb_array_elements(d.payload -> 'lessons') LOOP
    IF item ? 'id' AND item ->> 'id' IS NOT NULL THEN
      lid := (item ->> 'id')::bigint;
      IF lid = ANY (kept) THEN
        RAISE EXCEPTION 'content_draft_publish: lesson % named twice', lid;
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM lessons l WHERE l.id = lid
           AND (l.page_id = p_page_id
                OR l.page_id = (SELECT id FROM pages WHERE slug = 'retirados-' || pg.slug))) THEN
        RAISE EXCEPTION 'content_draft_publish: lesson % does not belong to page %', lid, p_page_id;
      END IF;
      kept := kept || lid;
    END IF;
  END LOOP;

  SELECT array_agg(l.id ORDER BY l.position) INTO retired
    FROM lessons l
   WHERE l.page_id = p_page_id AND NOT (l.id = ANY (kept))
     AND NOT EXISTS (SELECT 1 FROM flashcard_groups g WHERE g.audiocard_lesson_id = l.id);
  retired := coalesce(retired, '{}');
  IF cardinality(retired) > 0 THEN
    retired_slug := 'retirados-' || pg.slug;
    SELECT id INTO retired_page FROM pages WHERE slug = retired_slug;
    IF retired_page IS NULL THEN
      INSERT INTO pages (id, slug, title, type, status, specialty_id, track_id, view, content_module_id, notes)
      VALUES ((SELECT coalesce(max(id), 0) + 1 FROM pages), retired_slug, pg.title || ' — aulas retiradas (não publicadas)', pg.type, 'draft', pg.specialty_id,
              pg.track_id, pg.view, pg.content_module_id,
              'Aulas retiradas pelo Editor completo (pré-visualização). Não publicar; não apagar.')
      RETURNING id INTO retired_page;
    END IF;
    SELECT coalesce(max(position), 0) INTO next_pos FROM lessons WHERE page_id = retired_page;
    UPDATE lessons l
       SET page_id = retired_page,
           position = next_pos + r2.ord
      FROM unnest(retired) WITH ORDINALITY AS r2(id, ord)
     WHERE l.id = r2.id;
  END IF;

  UPDATE pages SET
    title = btrim(meta ->> 'title'),
    slug = btrim(meta ->> 'slug'),
    status = meta ->> 'status',
    specialty_id = (meta ->> 'specialty_id')::bigint,
    track_id = (meta ->> 'track_id')::bigint,
    view = (meta ->> 'view')::page_view,
    content_module_id = (meta ->> 'content_module_id')::bigint,
    notes = nullif(btrim(coalesce(meta ->> 'notes', '')), '')
  WHERE id = p_page_id
    AND (title, slug, status, specialty_id, track_id, view, content_module_id, notes) IS DISTINCT FROM
        (btrim(meta ->> 'title'), btrim(meta ->> 'slug'), meta ->> 'status', (meta ->> 'specialty_id')::bigint,
         (meta ->> 'track_id')::bigint, (meta ->> 'view')::page_view, (meta ->> 'content_module_id')::bigint,
         nullif(btrim(coalesce(meta ->> 'notes', '')), ''));

  UPDATE lessons l
     SET page_id = p_page_id, position = -k.ord
    FROM unnest(kept) WITH ORDINALITY AS k(id, ord)
   WHERE l.id = k.id;
  UPDATE lessons l SET position = -(cardinality(kept) + s.ord)
    FROM (SELECT id, row_number() OVER (ORDER BY position, id) AS ord
            FROM lessons WHERE page_id = p_page_id AND position > 0) s
   WHERE l.id = s.id;

  idx := 0;
  FOR item IN SELECT * FROM jsonb_array_elements(d.payload -> 'lessons') LOOP
    idx := idx + 1;
    IF item ->> 'id' IS NOT NULL THEN
      lid := (item ->> 'id')::bigint;
      generated := EXISTS (SELECT 1 FROM flashcard_groups g WHERE g.audiocard_lesson_id = lid);
      IF generated THEN
        UPDATE lessons SET position = idx,
               audio_url = nullif(item ->> 'audio_url', '')
         WHERE id = lid;
      ELSE
        UPDATE lessons SET position = idx,
               title = coalesce(item ->> 'title', ''),
               body_html = coalesce(item ->> 'body_html', ''),
               audio_url = nullif(item ->> 'audio_url', '')
         WHERE id = lid
           AND (title, body_html, audio_url) IS DISTINCT FROM
               (coalesce(item ->> 'title', ''), coalesce(item ->> 'body_html', ''), nullif(item ->> 'audio_url', ''));
        UPDATE lessons SET position = idx WHERE id = lid AND position <> idx;
      END IF;
    ELSE
      INSERT INTO lessons (page_id, position, title, body_html, audio_url)
      VALUES (p_page_id, idx, coalesce(item ->> 'title', ''), coalesce(item ->> 'body_html', ''),
              nullif(item ->> 'audio_url', ''));
    END IF;
  END LOOP;
  UPDATE lessons l SET position = idx + s.ord
    FROM (SELECT id, row_number() OVER (ORDER BY position DESC, id) AS ord
            FROM lessons WHERE page_id = p_page_id AND position < 0) s
   WHERE l.id = s.id;

  -- ── questions ──
  IF has_q THEN
    -- Removed from the draft, or replaced by "Publicar como questão nova": the approved archive path (an answered
    -- question goes to the arquivo with its answers and its Revisão suspended; one nobody answered is removed).
    SELECT coalesce(array_agg(q.id ORDER BY q.position), '{}') INTO q_removed
      FROM quiz_questions q
     WHERE q.page_id = p_page_id AND (NOT (q.id = ANY (q_kept)) OR q.id = ANY (q_renew));
    IF cardinality(q_removed) > 0 THEN
      FOR r IN SELECT * FROM archive_or_delete_quiz_questions(q_removed) LOOP
        IF r.out_result = 'archived' THEN q_archived := q_archived || r.out_question_id;
        ELSE q_deleted := q_deleted || r.out_question_id; END IF;
      END LOOP;
    END IF;

    -- Phase 1: the questions that stay to unique temporary (negative) positions.
    UPDATE quiz_questions q
       SET position = -k.ord
      FROM unnest(q_kept) WITH ORDINALITY AS k(id, ord)
     WHERE q.id = k.id AND q.page_id = p_page_id;

    -- Phase 2: content and final positions in the draft's order; new questions inserted.
    idx := 0;
    FOR item IN SELECT * FROM jsonb_array_elements(d.payload -> 'questions') LOOP
      idx := idx + 1;
      qid := (item ->> 'id')::bigint;
      IF qid IS NOT NULL AND NOT (qid = ANY (q_renew)) THEN
        UPDATE quiz_questions SET
               position = idx,
               question = item ->> 'question',
               answers = item -> 'answers',
               media_url = nullif(item ->> 'media_url', ''),
               explanation_html = nullif(item ->> 'explanation_html', '')
         WHERE id = qid
           AND (question, answers, media_url, explanation_html) IS DISTINCT FROM
               (item ->> 'question', item -> 'answers', nullif(item ->> 'media_url', ''), nullif(item ->> 'explanation_html', ''));
        UPDATE quiz_questions SET position = idx WHERE id = qid AND position <> idx;
      ELSE
        INSERT INTO quiz_questions (page_id, position, question, answers, media_url, explanation_html)
        VALUES (p_page_id, idx, item ->> 'question', item -> 'answers', nullif(item ->> 'media_url', ''),
                nullif(item ->> 'explanation_html', ''))
        RETURNING id INTO new_qid;
        IF qid IS NOT NULL THEN
          -- the replacement of qid: remembered for the log
          log_rows := (SELECT coalesce(jsonb_agg(CASE WHEN (x ->> 'question_id')::bigint = qid
                                                      THEN x || jsonb_build_object('new_question_id', new_qid) ELSE x END), '[]'::jsonb)
                         FROM jsonb_array_elements(log_rows) x);
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- "Anulada pelo Inep" (Karina 2026-12-11): the same record, marked on its official registration; no answer or
  -- result is recalculated.
  UPDATE exam_questions e
     SET annulled = (x ->> 'annulled')::boolean
    FROM jsonb_array_elements(annul_rows) x
    JOIN quiz_questions q ON q.id = (x ->> 'question_id')::bigint
   WHERE e.id = q.exam_question_id;

  INSERT INTO content_versions (page_id, version, before_snapshot, after_snapshot, retired_lesson_ids, source,
                                restored_from, published_by)
  VALUES (p_page_id, new_version, live, content_page_snapshot(p_page_id), retired,
          CASE WHEN d.payload ? 'restored_from' THEN 'restore' ELSE 'editor' END,
          (d.payload ->> 'restored_from')::integer, p_user);

  INSERT INTO quiz_answer_key_changes (question_id, new_question_id, page_id, content_version, kind, previous_key,
                                       new_key, answers_recorded, reason, changed_by)
  SELECT (x ->> 'question_id')::bigint, (x ->> 'new_question_id')::bigint, p_page_id, new_version, x ->> 'kind',
         x -> 'previous_key', x -> 'new_key', (x ->> 'answers_recorded')::integer, x ->> 'reason', p_user
    FROM jsonb_array_elements(log_rows) x;

  DELETE FROM content_drafts WHERE page_id = p_page_id;

  RETURN jsonb_build_object('ok', true, 'version', new_version, 'retired', to_jsonb(retired),
                            'retired_page_id', retired_page,
                            'questions_archived', to_jsonb(q_archived), 'questions_removed', to_jsonb(q_deleted),
                            'key_changes', jsonb_array_length(log_rows));
END;
$$;

REVOKE ALL ON FUNCTION public.quiz_answer_key_of(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.quiz_answer_letter_mismatches(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.quiz_answer_text_core(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.quiz_answer_key_changed(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_draft_key_changes(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_page_snapshot(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_draft_publish(bigint, integer, uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quiz_answer_key_of(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.quiz_answer_letter_mismatches(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.quiz_answer_text_core(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.quiz_answer_key_changed(jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_draft_key_changes(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_page_snapshot(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_draft_publish(bigint, integer, uuid, jsonb, jsonb) TO service_role;
GRANT SELECT ON public.quiz_answer_key_changes TO service_role;

COMMIT;
