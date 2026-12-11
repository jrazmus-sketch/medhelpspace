-- Importação de conteúdos — Etapa I1: Questões oficiais do Revalida, individual e em lote (Karina 2026-12-11,
-- message 1a263313234b1369). TEST ENVIRONMENT ONLY: "Não autorizo nenhuma publicação em produção do sistema de
-- importação neste momento."
--
-- A separate improvement from the content preview (her rule: "Mantenha os dois projetos separados, inclusive nos
-- relatórios, nas versões e nos procedimentos de publicação e reversão"). Requires the preview Etapa 3 patch
-- (schema-patch-previa-conteudo-etapa3.sql). Additive:
--   1. content_imports — one row per import (file name, SHA-256 of the file, resource, individual/lote, template
--      version, totals of the analysis, author, date, status aberta / cancelada / concluida). Never deleted.
--   2. content_import_pages — the pages an import wrote a DRAFT into: the draft it created (created_at + revision),
--      the questions it put there, and later the version that published it. Never deleted.
--   3. content_import_write_page(import, page, payload, base, items, user) — writes ONE page's draft, all or nothing:
--      refused when the page already has a draft (her rule: excluded with a notice) or when the published page
--      changed after the analysis (BASE_CHANGED). The import never writes a published row.
--   4. content_import_cancel(import, user) — discards the drafts the import created and nobody edited since;
--      a draft edited after the import is kept and listed. Published content is never touched.
--   5. content_draft_publish — the Etapa 3 function plus: (a) a NEW official question (draft item with
--      "exam_new") gets its official registration (exam_questions: edition, number, booklet, "Anulada pelo Inep",
--      main topic, secondary topics) in the same transaction, only when that edition + number does not exist yet
--      and the topic's Questões page is this page (no area, specialty, topic or page is ever created); (b) a page
--      published from an import's draft records the version in content_import_pages. Everything else is the
--      Etapa 3 function unchanged (key-change and annulment rules included).
--
-- Rollback: schema-patch-importacao-i1-rollback.sql (restores the Etapa 3 content_draft_publish; refuses while an
-- import draft is open or once an import published a new official question).

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  IF to_regprocedure('public.content_draft_publish(bigint, integer, uuid, jsonb, jsonb)') IS NULL
     OR to_regclass('public.quiz_answer_key_changes') IS NULL THEN
    RAISE EXCEPTION 'schema-patch-previa-conteudo-etapa3.sql must be installed first';
  END IF;
END $$;

-- ── 1–2. the import log ─────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.content_imports (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resource         text NOT NULL CHECK (resource IN ('questoes_oficiais')),
  mode             text NOT NULL CHECK (mode IN ('individual', 'lote')),
  file_name        text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  file_sha256      text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  file_size        integer NOT NULL CHECK (file_size > 0),
  template_version integer,
  totals           jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta', 'cancelada', 'concluida')),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  closed_by        uuid,
  closed_at        timestamptz
);
CREATE INDEX IF NOT EXISTS content_imports_file_sha256_idx ON public.content_imports (file_sha256);
CREATE INDEX IF NOT EXISTS content_imports_created_at_idx ON public.content_imports (created_at DESC);

CREATE TABLE IF NOT EXISTS public.content_import_pages (
  import_id          bigint NOT NULL REFERENCES public.content_imports (id) ON DELETE RESTRICT,
  page_id            bigint NOT NULL REFERENCES public.pages (id) ON DELETE RESTRICT,
  draft_created_at   timestamptz NOT NULL,
  draft_revision     integer NOT NULL,
  -- [{ "edition", "number", "question_id" (null = new), "change": "nova" | "atualizada", "blocks": [...] }]
  items              jsonb NOT NULL,
  status             text NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho', 'publicada', 'cancelada')),
  published_version  integer,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (import_id, page_id)
);
CREATE INDEX IF NOT EXISTS content_import_pages_page_idx ON public.content_import_pages (page_id, status);

ALTER TABLE public.content_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.content_import_pages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.content_imports, public.content_import_pages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.content_imports, public.content_import_pages TO service_role;
-- The log is history: never deleted by the app (Supabase default privileges would grant these).
REVOKE DELETE, TRUNCATE ON public.content_imports, public.content_import_pages FROM service_role;

-- ── 3. one page's draft, all or nothing ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.content_import_write_page(
  p_import_id bigint, p_page_id bigint, p_payload jsonb, p_base jsonb, p_items jsonb, p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  imp     content_imports%ROWTYPE;
  live    jsonb;
  created timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('content_draft'), p_page_id::integer);
  SELECT * INTO imp FROM content_imports WHERE id = p_import_id FOR UPDATE;
  IF NOT FOUND OR imp.status <> 'aberta' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'IMPORT_CLOSED');
  END IF;
  IF EXISTS (SELECT 1 FROM content_drafts WHERE page_id = p_page_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'PAGE_HAS_DRAFT');
  END IF;
  IF EXISTS (SELECT 1 FROM content_import_pages WHERE import_id = p_import_id AND page_id = p_page_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ALREADY_WRITTEN');
  END IF;
  -- archive pages (arquivo, unpublished copies, retirados-*) are never written by an import
  IF EXISTS (SELECT 1 FROM pages WHERE id = p_page_id
             AND (slug IN ('questoes-arquivadas', 'questoes-copias-despublicadas') OR slug LIKE 'retirados-%')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NOT_ELIGIBLE');
  END IF;
  live := content_page_snapshot(p_page_id);
  IF live IS NULL OR NOT (live ? 'questions') OR jsonb_typeof(p_payload -> 'questions') <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NOT_ELIGIBLE');
  END IF;
  -- The draft was built on the server from this exact published state; a publication in between stops it.
  IF live IS DISTINCT FROM p_base THEN
    RETURN jsonb_build_object('ok', false, 'error', 'BASE_CHANGED');
  END IF;
  INSERT INTO content_drafts (page_id, payload, base, revision, created_by, updated_by)
  VALUES (p_page_id, p_payload, live, 1, p_user, p_user)
  RETURNING created_at INTO created;
  INSERT INTO content_import_pages (import_id, page_id, draft_created_at, draft_revision, items)
  VALUES (p_import_id, p_page_id, created, 1, p_items);
  RETURN jsonb_build_object('ok', true, 'draft_created_at', created);
END;
$$;

-- ── 4. cancel: only the drafts nobody edited after the import ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.content_import_cancel(p_import_id bigint, p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  imp        content_imports%ROWTYPE;
  r          record;
  discarded  bigint[] := '{}';
  kept       bigint[] := '{}';
BEGIN
  SELECT * INTO imp FROM content_imports WHERE id = p_import_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'NOT_FOUND'); END IF;
  IF imp.status <> 'aberta' THEN RETURN jsonb_build_object('ok', false, 'error', 'IMPORT_CLOSED'); END IF;
  FOR r IN SELECT * FROM content_import_pages WHERE import_id = p_import_id AND status = 'rascunho' ORDER BY page_id LOOP
    PERFORM pg_advisory_xact_lock(hashtext('content_draft'), r.page_id::integer);
    DELETE FROM content_drafts d
     WHERE d.page_id = r.page_id AND d.created_at = r.draft_created_at AND d.revision = r.draft_revision;
    IF FOUND THEN
      discarded := discarded || r.page_id;
      UPDATE content_import_pages SET status = 'cancelada', updated_at = now()
       WHERE import_id = p_import_id AND page_id = r.page_id;
    ELSIF EXISTS (SELECT 1 FROM content_drafts d WHERE d.page_id = r.page_id AND d.created_at = r.draft_created_at) THEN
      kept := kept || r.page_id;            -- edited after the import: her work, never discarded here
    ELSE
      UPDATE content_import_pages SET status = 'cancelada', updated_at = now()   -- already discarded in the editor
       WHERE import_id = p_import_id AND page_id = r.page_id;
    END IF;
  END LOOP;
  UPDATE content_imports SET status = 'cancelada', closed_by = p_user, closed_at = now() WHERE id = p_import_id;
  RETURN jsonb_build_object('ok', true, 'discarded', to_jsonb(discarded), 'kept', to_jsonb(kept));
END;
$$;

-- ── 5. content_draft_publish: Etapa 3 + new official questions + the import record ─────────────────────────────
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
  -- new official questions (importação I1)
  ex           jsonb;
  ex_key       text;
  ex_keys      text[] := '{}';
  new_eid      bigint;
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
      -- A NEW official Revalida question (importação I1, Karina 2026-12-11): its registration is created only when
      -- that edition + number does not exist yet, under an EXISTING topic whose Questões page is this page; the
      -- secondary topics must exist too. Nothing else (area, specialty, topic, page) is ever created.
      IF item ? 'exam_new' THEN
        ex := item -> 'exam_new';
        IF item ->> 'id' IS NOT NULL OR jsonb_typeof(ex) <> 'object'
           OR coalesce(ex ->> 'edition', '') !~ '^20[0-9]{2}(\.[12])?$'
           OR coalesce(ex ->> 'number', '') !~ '^[0-9]{1,3}$'
           OR coalesce(ex ->> 'topic_id', '') !~ '^[0-9]+$'
           OR (ex ? 'secondary_topic_ids' AND jsonb_typeof(ex -> 'secondary_topic_ids') <> 'array') THEN
          RETURN jsonb_build_object('ok', false, 'error', 'INVALID_QUESTION', 'position', idx);
        END IF;
        IF (ex ->> 'number')::integer NOT BETWEEN 1 AND 150 THEN
          RETURN jsonb_build_object('ok', false, 'error', 'INVALID_QUESTION', 'position', idx);
        END IF;
        ex_key := (ex ->> 'edition') || '#' || (ex ->> 'number')::integer;
        IF ex_key = ANY (ex_keys)
           OR EXISTS (SELECT 1 FROM exam_questions e WHERE e.edition = ex ->> 'edition' AND e.number = (ex ->> 'number')::integer) THEN
          RETURN jsonb_build_object('ok', false, 'error', 'OFFICIAL_EXISTS', 'position', idx,
                                    'edition', ex ->> 'edition', 'number', (ex ->> 'number')::integer);
        END IF;
        ex_keys := ex_keys || ex_key;
        IF NOT EXISTS (SELECT 1 FROM topics t WHERE t.id = (ex ->> 'topic_id')::bigint AND t.source_page_id = p_page_id) THEN
          RETURN jsonb_build_object('ok', false, 'error', 'OFFICIAL_TOPIC', 'position', idx);
        END IF;
        IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(ex -> 'secondary_topic_ids', '[]'::jsonb)) s(v)
                    WHERE v !~ '^[0-9]+$' OR v::bigint = (ex ->> 'topic_id')::bigint
                       OR NOT EXISTS (SELECT 1 FROM topics t WHERE t.id = v::bigint)) THEN
          RETURN jsonb_build_object('ok', false, 'error', 'OFFICIAL_TOPIC', 'position', idx);
        END IF;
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
        new_eid := NULL;
        IF item ? 'exam_new' THEN
          ex := item -> 'exam_new';
          INSERT INTO exam_questions (edition, number, booklet, annulled, topic_id, topic_status)
          VALUES (ex ->> 'edition', (ex ->> 'number')::smallint, nullif(btrim(coalesce(ex ->> 'booklet', '')), ''),
                  coalesce((item ->> 'annulled')::boolean, false), (ex ->> 'topic_id')::bigint, 'aprovado')
          RETURNING id INTO new_eid;
          INSERT INTO exam_question_secondary_topics (exam_question_id, topic_id)
          SELECT DISTINCT new_eid, v::bigint FROM jsonb_array_elements_text(coalesce(ex -> 'secondary_topic_ids', '[]'::jsonb)) s(v);
        END IF;
        INSERT INTO quiz_questions (page_id, position, question, answers, media_url, explanation_html, exam_question_id)
        VALUES (p_page_id, idx, item ->> 'question', item -> 'answers', nullif(item ->> 'media_url', ''),
                nullif(item ->> 'explanation_html', ''), new_eid)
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

  -- A draft an import created (importação I1): the import's record names the version that published it.
  UPDATE content_import_pages
     SET status = 'publicada', published_version = new_version, updated_at = now()
   WHERE page_id = p_page_id AND status = 'rascunho' AND draft_created_at = d.created_at;

  DELETE FROM content_drafts WHERE page_id = p_page_id;

  RETURN jsonb_build_object('ok', true, 'version', new_version, 'retired', to_jsonb(retired),
                            'retired_page_id', retired_page,
                            'questions_archived', to_jsonb(q_archived), 'questions_removed', to_jsonb(q_deleted),
                            'key_changes', jsonb_array_length(log_rows));
END;
$$;

REVOKE ALL ON FUNCTION public.content_import_write_page(bigint, bigint, jsonb, jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_import_cancel(bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_draft_publish(bigint, integer, uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.content_import_write_page(bigint, bigint, jsonb, jsonb, jsonb, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_import_cancel(bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_draft_publish(bigint, integer, uuid, jsonb, jsonb) TO service_role;

COMMIT;
