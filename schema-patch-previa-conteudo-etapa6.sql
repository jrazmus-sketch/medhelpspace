-- Content preview — Etapa 6: version history and restore (Karina's approved plan, section 4 + the Etapa 6 row;
-- authorized for the TEST ENVIRONMENT ONLY on 2026-12-12). Nothing here is installed on production.
--
-- Builds on schema-patch-previa-conteudo-etapa1.sql (content_drafts, content_versions, content_page_snapshot,
-- content_draft_publish) and Etapa 3 (questions in the snapshot). Additive: no table is altered, no row is touched, and
-- content_draft_publish / content_version_to_draft stay exactly as they are (Etapas 1+3 are live on production).
--
-- WHAT A "VERSION" IS (the decision this patch makes explicit)
--   A history entry "v N" is the page as it was PUBLISHED BY publication N = content_versions.after_snapshot. That is
--   what the history shows, what the preview of v N renders, and what "Restaurar esta versão" brings back.
--   The only state that is not the "after" of some version is the page as it was BEFORE the first recorded publication
--   (the original text, before the Editor completo ever published it): it is reachable as "version 0" = the
--   before_snapshot of the lowest version, and restoring it records restored_from = 0.
--   The Etapa 1 function content_version_to_draft restores before_snapshot ("the page as it was before publication N",
--   the semantic of scripts/restaurar-versao-conteudo.js until now). It is left untouched (production runs it), but the
--   history UI and the script use the function below, so the whole product says the same thing by "restore v N".
--
--   1. content_page_draft_eligible(type, track_id, slug) — SQL twin of lib/content-drafts/shared.ts isDraftEligible,
--      so the database also refuses a restore that would turn the page into one the draft flow does not cover.
--   2. content_version_restore_to_draft(page, version, user, dry_run) — turns a version into the page's DRAFT (never
--      into published rows) and returns what was adjusted so the editor is told, never surprised:
--        • lessons: a lesson of the version that has since moved to the page's retirados-* page comes back with the SAME
--          id (completions, audio positions, Meu Plano links keep pointing at it — the Etapa 1 design); a lesson whose
--          row no longer exists (or lives on another page) is restored as a NEW lesson with the old text;
--        • questions: a question of the version that is no longer on this page (archived with its answers, deleted, or
--          moved) is NEVER brought back — an archived answered question is not resurrected, and a new copy is not
--          invented; it is left out and listed. Questions on the page now that the version did not have are removed by
--          the publication like any removal (answered ones go to the arquivo with their answers);
--        • the answer key, "Anulada pelo Inep" marks and copies of official questions are NOT decided here: the draft
--          goes through content_draft_publish, whose key-change confirmation (reason, kind) and copy propagation apply;
--        • refuses: a draft already exists (DRAFT_EXISTS), the version does not exist (NO_VERSION), the version is the
--          page as it is now (SAME_AS_PUBLISHED), nothing of the version's questions can be restored
--          (NOTHING_RESTORABLE), the version's metadata would make the page ineligible or change its kind
--          (VERSION_NOT_RESTORABLE), the page itself is not eligible (NOT_ELIGIBLE).
--      p_dry_run = true runs every check and returns the same report plus the draft payload, writing nothing (the
--      preview frame uses it to say what a restore would do before the editor confirms).
--
-- Server only: nothing granted to anon/authenticated; functions executable by service_role only.
-- Rollback: schema-patch-previa-conteudo-etapa6-rollback.sql.

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  IF to_regclass('public.content_drafts') IS NULL OR to_regclass('public.content_versions') IS NULL
     OR to_regprocedure('public.content_page_snapshot(bigint)') IS NULL
     OR to_regprocedure('public.content_draft_publish(bigint, integer, uuid, jsonb, jsonb)') IS NULL THEN
    RAISE EXCEPTION 'schema-patch-previa-conteudo-etapa1.sql and -etapa3.sql must be installed first';
  END IF;
END $$;

-- ── 1. which pages take a draft (twin of isDraftEligible in lib/content-drafts/shared.ts) ─────────────────────────
CREATE OR REPLACE FUNCTION public.content_page_draft_eligible(p_type text, p_track_id bigint, p_slug text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE p_type
    WHEN 'plain-content' THEN true
    WHEN 'text-lesson'   THEN p_track_id IS DISTINCT FROM 2
    WHEN 'audio-lesson'  THEN p_track_id IS DISTINCT FROM 2
    -- Flashcards decks joined in Etapa 4 (Karina 2026-12-12); their retirados-* decks never take a draft.
    WHEN 'h5p-quiz'      THEN coalesce(p_slug, '') <> 'questoes-arquivadas'
                              AND left(coalesce(p_slug, ''), 10) <> 'retirados-'
    ELSE false
  END
$$;

-- ── 2. restore a version into the page's draft ──────────────────────────────────────────────────────────────────
-- p_version >= 1: the page as published by that version (after_snapshot). p_version = 0: the page as it was before the
-- first recorded publication (before_snapshot of the lowest version). The draft carries restored_from = p_version.
CREATE OR REPLACE FUNCTION public.content_version_restore_to_draft(
  p_page_id bigint, p_version integer, p_user uuid, p_dry_run boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  pg           pages%ROWTYPE;
  v            content_versions%ROWTYPE;
  live         jsonb;
  target       jsonb;
  payload      jsonb;
  new_lessons  jsonb := '[]'::jsonb;
  new_quest    jsonb := '[]'::jsonb;
  returning_l  jsonb := '[]'::jsonb;
  recreated_l  jsonb := '[]'::jsonb;
  skipped_q    jsonb := '[]'::jsonb;
  retired_page bigint;
  archive_page bigint;
  t_slug       text;
  t_track      bigint;
  had_q        integer := 0;
  new_groups   jsonb := '[]'::jsonb;
  new_cards    jsonb := '[]'::jsonb;
  returning_c  integer := 0;
  recreated_c  integer := 0;
  kept_free    integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('content_draft'), p_page_id::integer);

  SELECT * INTO pg FROM pages WHERE id = p_page_id;
  IF NOT FOUND OR NOT content_page_draft_eligible(pg.type::text, pg.track_id, pg.slug) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NOT_ELIGIBLE');
  END IF;
  IF EXISTS (SELECT 1 FROM content_drafts WHERE page_id = p_page_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'DRAFT_EXISTS');
  END IF;

  IF p_version = 0 THEN
    SELECT * INTO v FROM content_versions WHERE page_id = p_page_id ORDER BY version LIMIT 1;
    target := v.before_snapshot;
  ELSE
    SELECT * INTO v FROM content_versions WHERE page_id = p_page_id AND version = p_version;
    target := v.after_snapshot;
  END IF;
  IF NOT FOUND OR p_version < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NO_VERSION');
  END IF;

  live := content_page_snapshot(p_page_id);
  t_slug := target -> 'page' ->> 'slug';
  t_track := (target -> 'page' ->> 'track_id')::bigint;
  -- The version must still describe a page of the same kind that the draft flow covers: a restore never changes what
  -- kind of page this is (lessons vs questions) nor moves it to the AudioCards / Flashcards tracks, the arquivo or a
  -- retirados page.
  IF NOT content_page_draft_eligible(pg.type::text, t_track, t_slug) OR (target ? 'questions') <> (live ? 'questions')
     OR (target ? 'cards') <> (live ? 'cards')
     -- a deck stays a deck and a question page stays a question page (Etapa 4: decks are eligible too)
     OR (coalesce(t_track, 0) = 3) <> (coalesce(pg.track_id, 0) = 3) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'VERSION_NOT_RESTORABLE');
  END IF;

  -- ── lessons ──
  SELECT id INTO retired_page FROM pages WHERE slug = 'retirados-' || pg.slug;
  WITH src AS (
    SELECT e.item, e.ord, (e.item ->> 'id')::bigint AS lid
      FROM jsonb_array_elements(coalesce(target -> 'lessons', '[]'::jsonb)) WITH ORDINALITY AS e(item, ord)
  ), cls AS (
    SELECT s.item, s.ord, s.lid,
           CASE WHEN s.lid IS NULL THEN 'new'
                WHEN l.id IS NULL THEN 'recreate'
                WHEN l.page_id = p_page_id THEN 'keep'
                WHEN retired_page IS NOT NULL AND l.page_id = retired_page THEN 'return'
                ELSE 'recreate' END AS kind
      FROM src s LEFT JOIN lessons l ON l.id = s.lid
  )
  SELECT coalesce(jsonb_agg(CASE WHEN kind = 'recreate' THEN item || '{"id": null}'::jsonb ELSE item END ORDER BY ord), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object('id', lid, 'title', item ->> 'title') ORDER BY ord) FILTER (WHERE kind = 'return'), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object('title', item ->> 'title') ORDER BY ord) FILTER (WHERE kind = 'recreate'), '[]'::jsonb)
    INTO new_lessons, returning_l, recreated_l
    FROM cls;
  payload := jsonb_set(target, '{lessons}', new_lessons);

  -- ── questions: only those still on THIS page ──
  IF target ? 'questions' THEN
    SELECT id INTO archive_page FROM pages WHERE slug = 'questoes-arquivadas';
    WITH src AS (
      SELECT e.item, e.ord, (e.item ->> 'id')::bigint AS qid
        FROM jsonb_array_elements(coalesce(target -> 'questions', '[]'::jsonb)) WITH ORDINALITY AS e(item, ord)
    ), cls AS (
      SELECT s.item, s.ord, s.qid, q.page_id AS cur_page,
             (s.qid IS NULL OR (q.id IS NOT NULL AND q.page_id = p_page_id)) AS here
        FROM src s LEFT JOIN quiz_questions q ON q.id = s.qid
    )
    SELECT coalesce(jsonb_agg(item ORDER BY ord) FILTER (WHERE here), '[]'::jsonb),
           coalesce(jsonb_agg(jsonb_build_object(
                      'position', ord, 'id', qid,
                      'question', left(regexp_replace(coalesce(item ->> 'question', ''), '<[^>]*>', '', 'g'), 120),
                      'where', CASE WHEN archive_page IS NOT NULL AND cur_page = archive_page THEN 'archived'
                                    WHEN cur_page IS NOT NULL THEN 'moved'
                                    ELSE 'removed' END) ORDER BY ord) FILTER (WHERE NOT here), '[]'::jsonb),
           count(*)::integer
      INTO new_quest, skipped_q, had_q
      FROM cls;
    IF had_q > 0 AND jsonb_array_length(new_quest) = 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'NOTHING_RESTORABLE', 'questions_skipped', skipped_q);
    END IF;
    payload := jsonb_set(payload, '{questions}', new_quest);
  END IF;

  -- ── Flashcards deck (Etapa 4): cards come back by id ──
  -- A card of the version still on this deck, or moved to its retirados deck, returns with the SAME id (answers,
  -- progress and Revisão follow it); one whose row is gone comes back as a new card. A group of the version that no
  -- longer exists comes back as a new group; the deck's groups the version did not have stay (a group linked to an
  -- AudioCard or a topic never leaves the deck). The free 50-card deck keeps its cards: one the version did not have
  -- stays in the deck too.
  IF target ? 'cards' THEN
    SELECT coalesce(jsonb_agg(CASE WHEN g.id IS NULL THEN e.item || '{"id": null}'::jsonb ELSE e.item END ORDER BY e.ord), '[]'::jsonb)
      INTO new_groups
      FROM jsonb_array_elements(coalesce(target -> 'groups', '[]'::jsonb)) WITH ORDINALITY AS e(item, ord)
      LEFT JOIN flashcard_groups g ON g.id = (e.item ->> 'id')::bigint AND g.page_id = p_page_id;
    new_groups := new_groups || coalesce((
      SELECT jsonb_agg(lg.item ORDER BY lg.ord)
        FROM jsonb_array_elements(live -> 'groups') WITH ORDINALITY AS lg(item, ord)
       WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(new_groups) x WHERE x ->> 'key' = lg.item ->> 'key')), '[]'::jsonb);
    WITH src AS (
      SELECT e.item, e.ord, (e.item ->> 'id')::bigint AS cid
        FROM jsonb_array_elements(coalesce(target -> 'cards', '[]'::jsonb)) WITH ORDINALITY AS e(item, ord)
    ), cls AS (
      SELECT s.item, s.ord,
             CASE WHEN s.cid IS NULL THEN 'new'
                  WHEN f.id IS NOT NULL AND f.page_id = p_page_id THEN 'keep'
                  WHEN f.id IS NOT NULL AND retired_page IS NOT NULL AND f.page_id = retired_page THEN 'return'
                  ELSE 'recreate' END AS kind
        FROM src s LEFT JOIN flashcard_items f ON f.id = s.cid
    )
    SELECT coalesce(jsonb_agg(CASE WHEN kind = 'recreate' THEN item || '{"id": null}'::jsonb ELSE item END ORDER BY ord), '[]'::jsonb),
           count(*) FILTER (WHERE kind = 'return')::integer,
           count(*) FILTER (WHERE kind = 'recreate')::integer
      INTO new_cards, returning_c, recreated_c
      FROM cls;
    SELECT new_cards || coalesce(jsonb_agg(lc.item ORDER BY lc.ord), '[]'::jsonb), count(*)::integer
      INTO new_cards, kept_free
      FROM jsonb_array_elements(live -> 'cards') WITH ORDINALITY AS lc(item, ord)
     WHERE EXISTS (SELECT 1 FROM free_flashcard_deck d WHERE d.flashcard_item_id = (lc.item ->> 'id')::bigint)
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(new_cards) x WHERE x ->> 'id' = lc.item ->> 'id');
    payload := jsonb_set(jsonb_set(payload, '{groups}', new_groups), '{cards}', new_cards);
  END IF;

  IF payload IS NOT DISTINCT FROM live THEN
    RETURN jsonb_build_object('ok', false, 'error', 'SAME_AS_PUBLISHED');
  END IF;

  IF NOT p_dry_run THEN
    INSERT INTO content_drafts (page_id, payload, base, revision, created_by, updated_by)
    VALUES (p_page_id, payload || jsonb_build_object('restored_from', p_version), live, 1, p_user, p_user);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'dry_run', p_dry_run,
    'revision', CASE WHEN p_dry_run THEN NULL ELSE 1 END,
    'restored_from', p_version,
    'version', v.version,
    'state', CASE WHEN p_version = 0 THEN 'original' ELSE 'after' END,
    'lessons_returning', returning_l,
    'lessons_recreated', recreated_l,
    'questions_skipped', skipped_q,
    'cards_returning', returning_c,
    'cards_recreated', recreated_c,
    'cards_kept_free', kept_free,
    'slug_taken', EXISTS (SELECT 1 FROM pages WHERE slug = t_slug AND id <> p_page_id),
    'payload', CASE WHEN p_dry_run THEN payload END);
END;
$$;

REVOKE ALL ON FUNCTION public.content_page_draft_eligible(text, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.content_version_restore_to_draft(bigint, integer, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.content_page_draft_eligible(text, bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_version_restore_to_draft(bigint, integer, uuid, boolean) TO service_role;

COMMIT;
