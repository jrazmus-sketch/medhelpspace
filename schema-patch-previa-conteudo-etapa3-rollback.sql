-- Rollback of schema-patch-previa-conteudo-etapa3.sql: back to the Etapa 1 functions (copied verbatim from
-- schema-patch-previa-conteudo-etapa1.sql). Refuses once an answer-key change was recorded (its history must not be
-- lost) or while a question page has a draft (it would no longer match the Etapa 1 snapshot).
-- Apply it (and the patch) with LF line endings: a Windows CRLF checkout puts carriage returns into the function
-- bodies, and the result would no longer be byte-identical to the functions live before the patch.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
DECLARE has_rows boolean := false;
BEGIN
  -- dynamic, so a second run (table already dropped) is not refused at planning time
  IF to_regclass('public.quiz_answer_key_changes') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.quiz_answer_key_changes)' INTO has_rows;
  END IF;
  IF has_rows THEN
    RAISE EXCEPTION 'quiz_answer_key_changes has rows: export them before rolling back';
  END IF;
  IF EXISTS (SELECT 1 FROM public.content_drafts WHERE payload ? 'questions') THEN
    RAISE EXCEPTION 'a question page has a draft: publish or discard it before rolling back';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.content_draft_publish(bigint, integer, uuid, jsonb, jsonb);
DROP FUNCTION IF EXISTS public.content_draft_key_changes(bigint);
DROP FUNCTION IF EXISTS public.quiz_answer_key_changed(jsonb, jsonb);
DROP FUNCTION IF EXISTS public.quiz_answer_key_of(jsonb);
DROP FUNCTION IF EXISTS public.quiz_answer_letter_mismatches(jsonb);
DROP FUNCTION IF EXISTS public.quiz_answer_text_core(text);
DROP TABLE IF EXISTS public.quiz_answer_key_changes;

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


REVOKE ALL ON FUNCTION public.content_page_snapshot(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_draft_publish(bigint, integer, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.content_page_snapshot(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_draft_publish(bigint, integer, uuid, jsonb) TO service_role;
COMMIT;
