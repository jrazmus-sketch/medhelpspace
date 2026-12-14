-- Importação I5 — Flashcards (Karina 2026-12-13, message 1a27086a7d2154f7, item 5: "Autorizo … a implementação das
-- Etapas I2 a I7 no ambiente de testes"). TEST ENVIRONMENT ONLY.
--
-- Requires schema-patch-importacao-i1.sql, schema-patch-importacao-recursos.sql and schema-patch-previa-conteudo-etapa4.sql.
-- Additive: one new function, content_import_write_deck(import, page, payload, base, items, user). It is the twin of
-- content_import_write_page for a Flashcards deck (the snapshot of a deck has "groups" and "cards" instead of
-- "questions"): one page's draft written all or nothing, with the same checks (import open, page without a draft,
-- not written twice in the same import, not an archive / "retirados-*" page, published state still the one the draft was built on).
-- Publication, cancel and the import log are the ones I1 already has (content_flashcard_draft_publish,
-- content_import_cancel). Nothing here changes a card, a group or the free deck.
--
-- Rollback: schema-patch-importacao-flashcards-rollback.sql.

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.content_import_write_deck(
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
  IF NOT FOUND OR imp.status <> 'aberta' OR imp.resource <> 'flashcards' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'IMPORT_CLOSED');
  END IF;
  IF EXISTS (SELECT 1 FROM content_drafts WHERE page_id = p_page_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'PAGE_HAS_DRAFT');
  END IF;
  IF EXISTS (SELECT 1 FROM content_import_pages WHERE import_id = p_import_id AND page_id = p_page_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ALREADY_WRITTEN');
  END IF;
  -- retired-card pages and the question archives are never written by an import
  IF EXISTS (SELECT 1 FROM pages WHERE id = p_page_id
             AND (slug IN ('questoes-arquivadas', 'questoes-copias-despublicadas') OR slug LIKE 'retirados-%')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NOT_ELIGIBLE');
  END IF;
  live := content_page_snapshot(p_page_id);
  IF live IS NULL OR NOT (live ? 'cards') OR NOT (live ? 'groups')
     OR jsonb_typeof(p_payload -> 'cards') <> 'array' OR jsonb_typeof(p_payload -> 'groups') <> 'array' THEN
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

REVOKE ALL ON FUNCTION public.content_import_write_deck(bigint, bigint, jsonb, jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.content_import_write_deck(bigint, bigint, jsonb, jsonb, jsonb, uuid) TO service_role;

COMMIT;
