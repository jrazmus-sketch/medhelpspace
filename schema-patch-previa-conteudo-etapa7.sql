-- schema-patch-previa-conteudo-etapa7.sql — Pré-visualização nos editores de conteúdo, Etapa 7: MemoreCards
-- (importação como rascunho, pré-visualização, publicação e histórico de versões).
-- Karina 2026-12-12: Etapa 7 authorized in the TEST ENVIRONMENT ONLY. Her condition (10/12): "MemoreCards
-- preview-in-import approved; existing draft/preview features keep working; no scope creep". Her file rule (10/12): an
-- image replaced while editing is a NEW file tied to the draft; the original stays live; cancelling keeps the
-- originals; the version history must recover the previous files.
--
-- WHAT IT IS (additive: one private storage bucket, two tables, eight functions; nothing existing is changed)
--   1. bucket `memorecards-rascunho` (private, images only, 10 MB) — a new image waits here, protected, until the draft
--      is published; the app reaches it with signed addresses only (content administrators).
--   2. memorecard_drafts — ONE draft per theme (Revalida Up page): `cards` is the whole new list, in display order.
--      An entry is either a NEW image {path, width, height, filename} (a file in the private bucket) or a published
--      image KEPT as it is {image_url, width, height}. `revision` is the compare-and-set counter of the autosave.
--      `restored_from` (null for an ordinary draft) = the version this draft was created from by "Restaurar".
--   3. memorecard_versions — one row per publication (never updated or deleted by the app):
--      before_cards / after_cards = the theme's rows as [{image_url, width, height}] in position order.
--        VERSION N  = the set as published by publication N (its after_cards).
--        VERSION 0  = the ORIGINAL: the set before the first recorded publication (before_cards of the lowest version).
--      This is the same numbering as the page history of Etapa 6 (version N = the page as published by N; 0 = original).
--   4. memorecard_draft_publish(topic, revision, user, cards) — "Publicar e substituir": replaces the theme's rows IN
--      PLACE by position (update 1..min(old,new), insert the extra ones, delete the positions beyond the new count),
--      records the version and deletes the draft, all or nothing. The caller has already copied every new image to the
--      CDN under a NEW name (p_cards carries the final public addresses); this function checks that p_cards is exactly
--      the draft (same count, same order, same sizes, a kept image keeps its address, a new image gets a fresh one).
--      The version is recorded as source 'restauracao' (restored_from = N) only when the draft came from a restoration
--      AND the set published is exactly that version's set; a restored draft the editor changed is an ordinary
--      publication ('importacao'). An EMPTY list is refused, except as the exact restoration of a version that was
--      empty (the theme goes back to "Em breve").
--      Refusals (nothing written): NO_DRAFT, DRAFT_CHANGED (stale revision), NOT_A_THEME (the page must be
--      view = 'revalida-up'), INVALID (empty list, address empty / not http(s) / starting with "rascunho", width or
--      height outside 1..32767, count differs from the draft, a kept address this theme never had), NO_CHANGE.
--   5. memorecard_version_restore_to_draft(topic, version, user) — "Restaurar" (Karina 2026-12-13: restore follows the
--      same principle as every other editor): turns that version's set (version N = its after_cards; 0 = the original)
--      into the theme's DRAFT, with restored_from = the version. NOTHING published changes and no version is recorded:
--      students keep seeing the current cards until the draft goes through "Publicar e substituir" (which then records
--      the new version). The files of a past version are already on the CDN, so the draft holds them as KEPT images
--      (their public addresses; the preview shows them directly and the publication accepts them because the theme
--      had them). It NEVER overwrites a draft: while one exists it is refused (DRAFT_EXISTS), exactly as Etapa 6 does
--      for pages (publish or discard the draft first). Other refusals: NOT_A_THEME, NO_VERSION, INVALID,
--      SAME_AS_PUBLISHED. (An earlier draft of this patch had memorecard_version_restore, which replaced the published
--      rows at once; it was never installed on production and is dropped below where a test database has it.)
--
-- Nothing keys on a memorecard_items row id (Revisão tracks a theme by its topic page id), so replacing a theme's rows
-- loses no student history; rows are still updated in place by position.
-- Server only: RLS on, no policy, nothing granted to anon/authenticated; functions executable by service_role only.
-- Rollback: schema-patch-previa-conteudo-etapa7-rollback.sql (refuses while a draft exists). Apply with LF line endings.
-- No file is ever deleted by any of this: a publication copies a new image to a NEW CDN name and never overwrites or
-- removes one that exists, so every earlier version's files stay on the CDN and can be brought back.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- ── 1. protected storage ─────────────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('memorecards-rascunho', 'memorecards-rascunho', false, 10485760, ARRAY['image/webp', 'image/png', 'image/jpeg'])
ON CONFLICT (id) DO UPDATE
  SET public = false, file_size_limit = 10485760, allowed_mime_types = ARRAY['image/webp', 'image/png', 'image/jpeg'];

-- ── 2. drafts ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.memorecard_drafts (
  topic_page_id bigint      PRIMARY KEY REFERENCES public.pages(id) ON DELETE CASCADE,
  cards         jsonb       NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(cards) = 'array'),
  revision      integer     NOT NULL DEFAULT 1 CHECK (revision >= 1),
  restored_from integer     CHECK (restored_from >= 0),
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
-- A test database that already has the table from the first version of this patch gets the column here.
ALTER TABLE public.memorecard_drafts ADD COLUMN IF NOT EXISTS restored_from integer CHECK (restored_from >= 0);
ALTER TABLE public.memorecard_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.memorecard_drafts FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.memorecard_drafts TO service_role;
COMMENT ON TABLE public.memorecard_drafts IS
  'One draft per MemoreCards theme (Karina 2026-12-12, preview Etapa 7). cards = the whole new list in display order: '
  '{path,width,height,filename} for a new image in the private bucket memorecards-rascunho, {image_url,width,height} '
  'for a published image kept as it is. restored_from = the version a restoration started this draft from (null: an '
  'ordinary draft). The published rows (memorecard_items) never change before publication.';

-- ── 3. versions ──────────────────────────────────────────────────────────────
-- No FK to pages: a version outlives anything (like content_versions). Written only by memorecard_draft_publish.
CREATE TABLE IF NOT EXISTS public.memorecard_versions (
  id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic_page_id bigint      NOT NULL,
  version       integer     NOT NULL CHECK (version >= 1),
  before_cards  jsonb       NOT NULL CHECK (jsonb_typeof(before_cards) = 'array'),
  after_cards   jsonb       NOT NULL CHECK (jsonb_typeof(after_cards) = 'array'),
  source        text        NOT NULL CHECK (source IN ('importacao', 'restauracao')),
  restored_from integer     CHECK (restored_from >= 0),
  published_by  uuid,
  published_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (topic_page_id, version),
  CHECK ((source = 'restauracao') = (restored_from IS NOT NULL))
);
ALTER TABLE public.memorecard_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.memorecard_versions FROM anon, authenticated, service_role;
GRANT SELECT ON public.memorecard_versions TO service_role;

-- ── 4. helpers (internal: never granted) ─────────────────────────────────────
-- A width/height written as a whole number of 1–5 digits, or null.
CREATE OR REPLACE FUNCTION public.memorecard_dim(j jsonb)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE WHEN jsonb_typeof(j) = 'number' AND (j #>> '{}') ~ '^[0-9]{1,5}$' THEN (j #>> '{}')::integer END
$$;

-- The theme's published cards as [{image_url, width, height}] in position order.
CREATE OR REPLACE FUNCTION public.memorecard_cards_of(p_topic bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('image_url', image_url, 'width', width, 'height', height)
                            ORDER BY position), '[]'::jsonb)
    FROM memorecard_items WHERE topic_page_id = p_topic
$$;

-- Every image address this theme has ever published (its rows now plus every version, before and after).
CREATE OR REPLACE FUNCTION public.memorecard_known_urls(p_topic bigint)
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT coalesce(array_agg(DISTINCT u), '{}')
    FROM (
      SELECT image_url AS u FROM memorecard_items WHERE topic_page_id = p_topic
      UNION
      SELECT e ->> 'image_url'
        FROM memorecard_versions v, jsonb_array_elements(v.before_cards || v.after_cards) e
       WHERE v.topic_page_id = p_topic
    ) s WHERE u IS NOT NULL
$$;

-- The raw set of cards of a version: version N (>= 1) = the set publication N published (its after_cards); 0 = the
-- ORIGINAL, the set before the first recorded publication (before_cards of the lowest version). NULL = no such version.
CREATE OR REPLACE FUNCTION public.memorecard_version_cards(p_topic bigint, p_version integer)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE WHEN p_version = 0 THEN (SELECT before_cards FROM memorecard_versions WHERE topic_page_id = p_topic ORDER BY version LIMIT 1)
              WHEN p_version > 0 THEN (SELECT after_cards FROM memorecard_versions WHERE topic_page_id = p_topic AND version = p_version)
         END
$$;

-- The list of cards of a request, checked: every entry an object with a plain http(s) address (never a protected
-- reference) and sizes in 1..32767. Returns the normalised list [{image_url,width,height}] or null when not acceptable.
CREATE OR REPLACE FUNCTION public.memorecard_clean_cards(p_cards jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  c    jsonb;
  u    text;
  res  jsonb := '[]'::jsonb;
BEGIN
  IF jsonb_typeof(p_cards) IS DISTINCT FROM 'array' OR jsonb_array_length(p_cards) > 500 THEN RETURN NULL; END IF;
  FOR c IN SELECT * FROM jsonb_array_elements(p_cards) LOOP
    IF jsonb_typeof(c) IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
    u := c ->> 'image_url';
    IF u IS NULL OR length(u) > 2000 OR u !~* '^https?://[^[:space:]]+$' OR u ~* '^rascunho' THEN RETURN NULL; END IF;
    IF (memorecard_dim(c -> 'width') BETWEEN 1 AND 32767) IS NOT TRUE
       OR (memorecard_dim(c -> 'height') BETWEEN 1 AND 32767) IS NOT TRUE THEN
      RETURN NULL;
    END IF;
    res := res || jsonb_build_array(jsonb_build_object(
      'image_url', u, 'width', memorecard_dim(c -> 'width'), 'height', memorecard_dim(c -> 'height')));
  END LOOP;
  RETURN res;
END;
$$;

-- Writes a list of cards into the theme's rows IN PLACE by position: update 1..min(old,new) where something changed,
-- insert the extra positions, delete the positions beyond the new count. Callers hold the theme's advisory lock.
CREATE OR REPLACE FUNCTION public.memorecard_apply_cards(p_topic bigint, p_cards jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n_new integer := jsonb_array_length(p_cards);
BEGIN
  UPDATE memorecard_items m
     SET image_url = c.url, width = c.w, height = c.h
    FROM (SELECT ord::integer AS pos, e ->> 'image_url' AS url, memorecard_dim(e -> 'width') AS w, memorecard_dim(e -> 'height') AS h
            FROM jsonb_array_elements(p_cards) WITH ORDINALITY AS x(e, ord)) c
   WHERE m.topic_page_id = p_topic AND m.position = c.pos
     AND (m.image_url, m.width::integer, m.height::integer) IS DISTINCT FROM (c.url, c.w, c.h);

  INSERT INTO memorecard_items (topic_page_id, position, image_url, width, height)
  SELECT p_topic, c.pos::smallint, c.url, c.w::smallint, c.h::smallint
    FROM (SELECT ord::integer AS pos, e ->> 'image_url' AS url, memorecard_dim(e -> 'width') AS w, memorecard_dim(e -> 'height') AS h
            FROM jsonb_array_elements(p_cards) WITH ORDINALITY AS x(e, ord)) c
   WHERE NOT EXISTS (SELECT 1 FROM memorecard_items m WHERE m.topic_page_id = p_topic AND m.position = c.pos)
   ORDER BY c.pos;

  DELETE FROM memorecard_items WHERE topic_page_id = p_topic AND position > n_new;
END;
$$;

-- ── 5. "Publicar e substituir" ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.memorecard_draft_publish(p_topic bigint, p_revision integer, p_user uuid, p_cards jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d           memorecard_drafts%ROWTYPE;
  pg          pages%ROWTYPE;
  norm        jsonb;
  known       text[];
  v_before    jsonb;
  v_after     jsonb;
  restoration jsonb;
  is_restoration boolean := false;
  new_source  text;
  dc          jsonb;
  c           jsonb;
  u           text;
  i           integer;
  n           integer;
  new_version integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('memorecard_draft'), p_topic::integer);

  SELECT * INTO d FROM memorecard_drafts WHERE topic_page_id = p_topic FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'NO_DRAFT'); END IF;
  IF d.revision <> p_revision THEN
    RETURN jsonb_build_object('ok', false, 'error', 'DRAFT_CHANGED', 'revision', d.revision);
  END IF;

  SELECT * INTO pg FROM pages WHERE id = p_topic;
  IF NOT FOUND OR pg.view::text IS DISTINCT FROM 'revalida-up' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NOT_A_THEME');
  END IF;

  -- ── validation, nothing written yet ──
  norm := memorecard_clean_cards(p_cards);
  IF norm IS NULL OR jsonb_typeof(d.cards) IS DISTINCT FROM 'array' OR jsonb_array_length(norm) <> jsonb_array_length(d.cards) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'INVALID');
  END IF;
  -- The draft came from a restoration: is what is published exactly that version's set?
  IF d.restored_from IS NOT NULL THEN
    restoration := memorecard_clean_cards(memorecard_version_cards(p_topic, d.restored_from));
    is_restoration := restoration IS NOT NULL AND restoration = norm;
  END IF;
  -- An empty list is only ever the exact restoration of a version that was empty (the theme goes back to "Em breve").
  IF jsonb_array_length(norm) = 0 AND NOT is_restoration THEN
    RETURN jsonb_build_object('ok', false, 'error', 'INVALID');
  END IF;
  n := jsonb_array_length(norm);
  known := memorecard_known_urls(p_topic);
  FOR i IN 0 .. n - 1 LOOP
    c := norm -> i;
    dc := d.cards -> i;
    u := c ->> 'image_url';
    IF jsonb_typeof(dc) IS DISTINCT FROM 'object'
       OR memorecard_dim(dc -> 'width') IS DISTINCT FROM memorecard_dim(c -> 'width')
       OR memorecard_dim(dc -> 'height') IS DISTINCT FROM memorecard_dim(c -> 'height') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'INVALID', 'position', i + 1);
    END IF;
    IF dc ? 'path' THEN
      -- a NEW image: it must have a fresh public address (an existing file is never pointed at or overwritten)
      IF u = ANY (known) THEN RETURN jsonb_build_object('ok', false, 'error', 'INVALID', 'position', i + 1); END IF;
    ELSE
      -- a KEPT image: the very same address, and one this theme already had
      IF dc ->> 'image_url' IS DISTINCT FROM u OR NOT (u = ANY (known)) THEN
        RETURN jsonb_build_object('ok', false, 'error', 'INVALID', 'position', i + 1);
      END IF;
    END IF;
  END LOOP;

  v_before := memorecard_cards_of(p_topic);
  IF v_before = norm THEN RETURN jsonb_build_object('ok', false, 'error', 'NO_CHANGE'); END IF;

  -- ── writes ──
  PERFORM memorecard_apply_cards(p_topic, norm);
  v_after := memorecard_cards_of(p_topic);

  SELECT coalesce(max(version), 0) + 1 INTO new_version FROM memorecard_versions WHERE topic_page_id = p_topic;
  new_source := CASE WHEN is_restoration THEN 'restauracao' ELSE 'importacao' END;
  INSERT INTO memorecard_versions (topic_page_id, version, before_cards, after_cards, source, restored_from, published_by)
  VALUES (p_topic, new_version, v_before, v_after, new_source, CASE WHEN is_restoration THEN d.restored_from END, p_user);

  DELETE FROM memorecard_drafts WHERE topic_page_id = p_topic;

  RETURN jsonb_build_object('ok', true, 'version', new_version, 'cards', v_after,
                            'replaced', jsonb_array_length(v_before), 'source', new_source);
END;
$$;

-- ── 6. "Restaurar" (into a DRAFT; nothing published changes) ─────────────────
-- p_version N (>= 1) = the set as published by publication N; 0 = the original (before the first recorded publication).
-- The draft is created only when the theme has none (never overwritten: the same refusal as Etapa 6 for pages) and
-- holds the version's images as KEPT entries (public CDN addresses); the version history is not touched.
DROP FUNCTION IF EXISTS public.memorecard_version_restore(bigint, integer, uuid);
CREATE OR REPLACE FUNCTION public.memorecard_version_restore_to_draft(p_topic bigint, p_version integer, p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  pg       pages%ROWTYPE;
  raw      jsonb;
  target   jsonb;
  v_now    jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('memorecard_draft'), p_topic::integer);

  IF EXISTS (SELECT 1 FROM memorecard_drafts WHERE topic_page_id = p_topic) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'DRAFT_EXISTS');
  END IF;
  SELECT * INTO pg FROM pages WHERE id = p_topic;
  IF NOT FOUND OR pg.view::text IS DISTINCT FROM 'revalida-up' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NOT_A_THEME');
  END IF;
  IF p_version IS NULL OR p_version < 0 THEN RETURN jsonb_build_object('ok', false, 'error', 'NO_VERSION'); END IF;

  raw := memorecard_version_cards(p_topic, p_version);
  IF raw IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'NO_VERSION'); END IF;
  target := memorecard_clean_cards(raw);
  IF target IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'INVALID'); END IF;

  v_now := memorecard_cards_of(p_topic);
  IF v_now = target THEN RETURN jsonb_build_object('ok', false, 'error', 'SAME_AS_PUBLISHED'); END IF;

  -- A draft created meanwhile by the editor (the app does not take this advisory lock) wins: never overwritten.
  INSERT INTO memorecard_drafts (topic_page_id, cards, revision, restored_from, created_by, updated_by)
  VALUES (p_topic, target, 1, p_version, p_user, p_user)
  ON CONFLICT (topic_page_id) DO NOTHING;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'DRAFT_EXISTS'); END IF;

  RETURN jsonb_build_object('ok', true, 'revision', 1, 'restored_from', p_version,
                            'count', jsonb_array_length(target), 'replaced', jsonb_array_length(v_now));
END;
$$;

-- The helpers are internal: nobody (not even the service role) calls them directly; the two functions below run as
-- their owner (SECURITY DEFINER) and reach them from there.
REVOKE ALL ON FUNCTION public.memorecard_dim(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.memorecard_cards_of(bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.memorecard_known_urls(bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.memorecard_version_cards(bigint, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.memorecard_clean_cards(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.memorecard_apply_cards(bigint, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.memorecard_draft_publish(bigint, integer, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.memorecard_version_restore_to_draft(bigint, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.memorecard_draft_publish(bigint, integer, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.memorecard_version_restore_to_draft(bigint, integer, uuid) TO service_role;

COMMIT;
