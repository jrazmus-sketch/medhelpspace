-- schema-patch-importacao-licoes.sql — Importação I2 + I3 (Karina 2026-12-13, message 1a27086a7d2154f7, item 5):
-- Resumos, Revalida Up, Fórmula MedHelp, text pages of the MedHelp 60D (I2) and MedVoice (I3). TEST ENVIRONMENT ONLY.
--
-- Requires schema-patch-importacao-i1.sql, -i1-complemento.sql and -recursos.sql. Additive: two new functions and one
-- trigger; no table is changed and nothing published is read or written.
--
--   content_import_write_lessons_page(import, page, payload, base, items, user) — the lesson-page counterpart of
--   content_import_write_page (which writes the QUESTIONS of a page and refuses any other payload). One page's draft,
--   all or nothing, under the same advisory lock the page editor uses, in the same import log (content_import_pages).
--   Refused, with nothing written: IMPORT_CLOSED, PAGE_HAS_DRAFT (a page that already has a draft is never touched),
--   ALREADY_WRITTEN, NOT_ELIGIBLE (archive / retirados-* pages, a page whose type takes no lesson draft, a payload that
--   carries anything but lessons), BASE_CHANGED (the page was published again after the file was analysed),
--   PAGE_CHANGED (the payload would change the page itself — title, slug, status, … — never the import's job) and
--   LESSON_DROPPED (a published lesson missing from the payload: an import never retires a lesson; absence is not
--   deletion, and content_draft_publish retires every lesson the payload leaves out).
--
--   lessons_refuse_draft_image_ref — a draft names a protected image as `rascunho-imagem:<bucket>/<path>` inside a
--   lesson's body_html (a Resumo's figure). That value never becomes a published address: the publication copies the
--   file to the CDN first and rewrites the draft; this guard refuses the reference in lessons whatever the path that
--   writes it (the publication, an import, a script, the admin panel). Same model as quiz_questions_refuse_draft_image_ref
--   (questoes-rascunho bucket, already installed) and lessons_refuse_draft_audio_ref (audio-rascunho).
--
-- Apply to the test environment only until the importer is approved: local (55322) and the copy (56322).
-- Rollback: schema-patch-importacao-licoes-rollback.sql. Apply with LF line endings.

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  IF to_regprocedure('public.content_import_write_page(bigint, bigint, jsonb, jsonb, jsonb, uuid)') IS NULL THEN
    RAISE EXCEPTION 'schema-patch-importacao-i1.sql must be installed first';
  END IF;
  IF to_regprocedure('public.content_import_publish_group(bigint[], integer[], uuid)') IS NULL THEN
    RAISE EXCEPTION 'schema-patch-importacao-i1-complemento.sql must be installed first';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.content_import_write_lessons_page(
  p_import_id bigint, p_page_id bigint, p_payload jsonb, p_base jsonb, p_items jsonb, p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  imp      content_imports%ROWTYPE;
  pg       pages%ROWTYPE;
  live     jsonb;
  created  timestamptz;
  live_ids bigint[];
  new_ids  bigint[];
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
  SELECT * INTO pg FROM pages WHERE id = p_page_id;
  IF NOT FOUND
     OR NOT content_page_draft_eligible(pg.type::text, pg.track_id::bigint, pg.slug)
     OR pg.slug IN ('questoes-arquivadas', 'questoes-copias-despublicadas')
     OR pg.slug LIKE 'retirados-%' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NOT_ELIGIBLE');
  END IF;
  live := content_page_snapshot(p_page_id);
  IF live IS NULL
     OR jsonb_typeof(p_payload -> 'lessons') <> 'array'
     OR p_payload ? 'questions' OR p_payload ? 'groups' OR p_payload ? 'cards'
     OR live ? 'questions' OR live ? 'groups' OR live ? 'cards' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NOT_ELIGIBLE');
  END IF;
  -- The draft was built on the server from this exact published state; a publication in between stops it.
  IF live IS DISTINCT FROM p_base THEN
    RETURN jsonb_build_object('ok', false, 'error', 'BASE_CHANGED');
  END IF;
  -- The import changes lessons only: the page itself (title, slug, status, area, notes) stays as published.
  IF (live -> 'page') IS DISTINCT FROM (p_payload -> 'page') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'PAGE_CHANGED');
  END IF;
  -- Absence is not deletion: every published lesson must be in the payload (content_draft_publish retires the rest).
  SELECT coalesce(array_agg((l ->> 'id')::bigint), '{}') INTO live_ids
    FROM jsonb_array_elements(live -> 'lessons') l WHERE l ->> 'id' IS NOT NULL;
  SELECT coalesce(array_agg((l ->> 'id')::bigint), '{}') INTO new_ids
    FROM jsonb_array_elements(p_payload -> 'lessons') l WHERE l ->> 'id' IS NOT NULL;
  IF NOT (live_ids <@ new_ids) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'LESSON_DROPPED');
  END IF;
  INSERT INTO content_drafts (page_id, payload, base, revision, created_by, updated_by)
  VALUES (p_page_id, p_payload, live, 1, p_user, p_user)
  RETURNING created_at INTO created;
  INSERT INTO content_import_pages (import_id, page_id, draft_created_at, draft_revision, items)
  VALUES (p_import_id, p_page_id, created, 1, p_items);
  RETURN jsonb_build_object('ok', true, 'draft_created_at', created);
END;
$$;

REVOKE ALL ON FUNCTION public.content_import_write_lessons_page(bigint, bigint, jsonb, jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.content_import_write_lessons_page(bigint, bigint, jsonb, jsonb, jsonb, uuid) TO service_role;

COMMENT ON FUNCTION public.content_import_write_lessons_page(bigint, bigint, jsonb, jsonb, jsonb, uuid) IS
  'Writes ONE lesson page''s draft of a Word import, all or nothing (importação I2 + I3): same lock and log as '
  'content_import_write_page, lessons only, the page itself untouched, no published lesson left out of the payload.';

-- ── guard: a draft image reference is never a published value (lessons) ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.lessons_refuse_draft_image_ref()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.body_html ILIKE '%rascunho-imagem:%' THEN
    RAISE EXCEPTION 'DRAFT_IMAGE_NOT_PUBLISHED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS lessons_refuse_draft_image_ref ON public.lessons;
CREATE TRIGGER lessons_refuse_draft_image_ref
  BEFORE INSERT OR UPDATE OF body_html ON public.lessons
  FOR EACH ROW WHEN (NEW.body_html ILIKE '%rascunho-imagem:%')
  EXECUTE FUNCTION public.lessons_refuse_draft_image_ref();

COMMENT ON FUNCTION public.lessons_refuse_draft_image_ref() IS
  'Refuses a protected draft image reference (rascunho-imagem:…) in a published lesson: the publication copies the '
  'image to the CDN and rewrites the address first (importação I2, figures of Resumos).';

COMMIT;
