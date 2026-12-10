-- schema-patch-previa-conteudo-etapa1.sql — Pré-visualização nos editores de conteúdo, Etapa 1 (base compartilhada).
-- Karina 2026-12-10 (msg 1a2613b1e88e6181): plan approved; Etapas 1 and 2 authorized in the TEST ENVIRONMENT only.
-- Production: authorized by Karina 2026-12-10 (msg 1a2618fdc7cdc981) after the final checks, at a quiet hour, with a
-- rehearsal on the production copy (done 10/12: 237 ms, rollback + idempotent re-run, publish + restore cycle OK).
--
-- WHAT IT IS
--   1. content_drafts — one draft per page (page_id is the key): the whole editable state of the page (metadata +
--      lessons) as the editor left it, autosaved, plus `base`, the published snapshot the draft started from, and a
--      `revision` that every save must name (two tabs / two people never overwrite each other silently).
--   2. content_versions — before each publication the page as it WAS (and as it became) is kept, with date, time and
--      author. The source of the per-content restore (Karina's condition 5) and of the Etapa 6 history.
--   3. content_page_snapshot(page) — the one definition of "the page as published": the fields the editor manages.
--   4. content_draft_publish(...) — "Salvar e publicar" in ONE transaction: refuses a stale revision, stops when the
--      published page changed after the draft began (unless the editor saw exactly that change and chose to publish
--      over it), keeps a
--      version, updates every lesson IN PLACE by id (ids, completions, audio positions and Meu Plano links stay),
--      inserts new ones, moves removed ones to the page's `retirados-<slug>` draft page (never deletes), reorders in
--      two phases (UNIQUE(page_id, position) is not deferrable), then deletes the draft. Any failure → nothing changes.
--   5. content_version_to_draft(...) — restore: turns a kept version into the page's draft, which is then checked in
--      the preview and published with the same function. Never writes the published content by itself.
--
-- Nothing here touches an existing table's rows or structure. The drafts never fire the triggers of `lessons`/`pages`;
-- those fire once, at publication, exactly as an editor save does today.
-- Server only: RLS on, no policy, nothing granted to anon/authenticated; functions executable by service_role only.
-- Rollback: schema-patch-previa-conteudo-etapa1-rollback.sql.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- ── 1. drafts ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.content_drafts (
  page_id     bigint      PRIMARY KEY REFERENCES public.pages(id) ON DELETE CASCADE,
  payload     jsonb       NOT NULL,
  base        jsonb       NOT NULL,
  revision    integer     NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.content_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.content_drafts FROM anon, authenticated;

-- ── 2. versions ──────────────────────────────────────────────────────────────
-- No FK to pages: a version outlives anything (like admin_audit_log). Never updated or deleted by the app.
CREATE TABLE IF NOT EXISTS public.content_versions (
  id                 bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  page_id            bigint      NOT NULL,
  version            integer     NOT NULL CHECK (version >= 1),
  before_snapshot    jsonb       NOT NULL,
  after_snapshot     jsonb       NOT NULL,
  retired_lesson_ids bigint[]    NOT NULL DEFAULT '{}',
  source             text        NOT NULL DEFAULT 'editor' CHECK (source IN ('editor', 'restore')),
  restored_from      integer,
  published_by       uuid,
  published_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (page_id, version)
);
ALTER TABLE public.content_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.content_versions FROM anon, authenticated;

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
  FROM pages p WHERE p.id = p_page_id
$$;

-- ── 4. publish ───────────────────────────────────────────────────────────────
-- p_accept_live: the published snapshot the editor was SHOWN in the "published page changed" comparison and chose
-- to publish over. Only that exact state is accepted: any later change stops the publication again.
CREATE OR REPLACE FUNCTION public.content_draft_publish(
  p_page_id bigint, p_revision integer, p_user uuid, p_accept_live jsonb DEFAULT NULL)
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

  -- The version first: the page exactly as it was, and as it is about to become.
  SELECT coalesce(max(version), 0) + 1 INTO new_version FROM content_versions WHERE page_id = p_page_id;

  -- Lessons kept: every id named must be this page's, or a lesson it retired earlier (a restore brings it back).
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

  -- Removed lessons → the page's retirados page (created as a draft of the same kind when missing). Never deleted:
  -- completions, audio positions and history keep pointing at the same row. A generated AudioCard is never removed.
  SELECT array_agg(l.id ORDER BY l.position) INTO retired
    FROM lessons l
   WHERE l.page_id = p_page_id AND NOT (l.id = ANY (kept))
     AND NOT EXISTS (SELECT 1 FROM flashcard_groups g WHERE g.audiocard_lesson_id = l.id);
  retired := coalesce(retired, '{}');
  IF cardinality(retired) > 0 THEN
    retired_slug := 'retirados-' || pg.slug;
    SELECT id INTO retired_page FROM pages WHERE slug = retired_slug;
    IF retired_page IS NULL THEN
      -- pages.id has no sequence (WordPress ids were kept): a new page takes max(id) + 1, as the admin does.
      INSERT INTO pages (id, slug, title, type, status, specialty_id, track_id, view, content_module_id, notes)
      VALUES ((SELECT coalesce(max(id), 0) + 1 FROM pages), retired_slug, pg.title || ' — aulas retiradas (não publicadas)', pg.type, 'draft', pg.specialty_id,
              pg.track_id, pg.view, pg.content_module_id,
              'Aulas retiradas pelo Editor completo (pré-visualização). Não publicar; não apagar.')
      RETURNING id INTO retired_page;
    END IF;
    SELECT coalesce(max(position), 0) INTO next_pos FROM lessons WHERE page_id = retired_page;
    UPDATE lessons l
       SET page_id = retired_page,
           position = next_pos + r.ord
      FROM unnest(retired) WITH ORDINALITY AS r(id, ord)
     WHERE l.id = r.id;
  END IF;

  -- Page metadata.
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

  -- Phase 1: every kept lesson to a unique temporary (negative) position on this page.
  UPDATE lessons l
     SET page_id = p_page_id, position = -k.ord
    FROM unnest(kept) WITH ORDINALITY AS k(id, ord)
   WHERE l.id = k.id;
  -- A generated AudioCard the draft does not name stays on the page, after the named ones (never removed here).
  UPDATE lessons l SET position = -(cardinality(kept) + s.ord)
    FROM (SELECT id, row_number() OVER (ORDER BY position, id) AS ord
            FROM lessons WHERE page_id = p_page_id AND position > 0) s
   WHERE l.id = s.id;

  -- Phase 2: content and final positions, in the draft's order; new lessons inserted.
  idx := 0;
  FOR item IN SELECT * FROM jsonb_array_elements(d.payload -> 'lessons') LOOP
    idx := idx + 1;
    IF item ->> 'id' IS NOT NULL THEN
      lid := (item ->> 'id')::bigint;
      generated := EXISTS (SELECT 1 FROM flashcard_groups g WHERE g.audiocard_lesson_id = lid);
      IF generated THEN
        -- Single source: title and transcript come from the Flashcards group; only the audio is the editor's.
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
        -- position only (content unchanged): no content trigger fires for an untouched lesson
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

  INSERT INTO content_versions (page_id, version, before_snapshot, after_snapshot, retired_lesson_ids, source,
                                restored_from, published_by)
  VALUES (p_page_id, new_version, live, content_page_snapshot(p_page_id), retired,
          CASE WHEN d.payload ? 'restored_from' THEN 'restore' ELSE 'editor' END,
          (d.payload ->> 'restored_from')::integer, p_user);

  DELETE FROM content_drafts WHERE page_id = p_page_id;

  RETURN jsonb_build_object('ok', true, 'version', new_version, 'retired', to_jsonb(retired),
                            'retired_page_id', retired_page);
END;
$$;

-- ── 5. restore a kept version into the draft ─────────────────────────────────
-- Refuses when the page already has a draft (it would be overwritten): discard or publish it first.
CREATE OR REPLACE FUNCTION public.content_version_to_draft(p_page_id bigint, p_version integer, p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v content_versions%ROWTYPE;
  payload jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('content_draft'), p_page_id::integer);
  IF EXISTS (SELECT 1 FROM content_drafts WHERE page_id = p_page_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'DRAFT_EXISTS');
  END IF;
  SELECT * INTO v FROM content_versions WHERE page_id = p_page_id AND version = p_version;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'NO_VERSION'); END IF;
  -- The version's "before" is the page as it was before that publication.
  payload := v.before_snapshot || jsonb_build_object('restored_from', p_version);
  INSERT INTO content_drafts (page_id, payload, base, revision, created_by, updated_by)
  VALUES (p_page_id, payload, content_page_snapshot(p_page_id), 1, p_user, p_user);
  RETURN jsonb_build_object('ok', true, 'revision', 1);
END;
$$;

REVOKE ALL ON FUNCTION public.content_page_snapshot(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_draft_publish(bigint, integer, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_version_to_draft(bigint, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.content_page_snapshot(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_draft_publish(bigint, integer, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_version_to_draft(bigint, integer, uuid) TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.content_drafts TO service_role;
GRANT SELECT ON public.content_versions TO service_role;

COMMIT;
