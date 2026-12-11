-- schema-patch-importacao-i1-complemento.sql
-- Importação I1 — complementary adjustments (Karina 2026-12-11, message 1a2669c2a108ae64, point 8).
--
--   content_import_withdraw_question(import, edition, number, user) — "Retirar do rascunho": takes ONE imported
--   question out of the drafts of an open import, on every page that holds a copy of it (the copies stay coherent).
--   Each copy goes back to its published content (the draft's base); a question the import would add is removed from
--   the draft. The other questions of the page stay in the draft. When nothing of the import is left in a page's
--   draft, that draft is discarded and the page row becomes 'cancelada'. The question's import stays in the log
--   (items[].withdrawn = true), so the same file can import it again later.
--   Refused, with nothing changed, when the import is closed or when one of those drafts was edited after the import
--   (her work is never overwritten here: the page editor is the place for it).
--
--   content_import_publish_group(pages, revisions, user) — the pages of an import that share a question are published
--   together, in ONE transaction (point 7: every copy of a question changes at the same time). Each page goes through
--   the same content_draft_publish as the page editor (every Etapa 3 rule); if one of them is refused, none of the
--   group is published and the refusal is returned with its page.
--
-- No table changes: two new functions. Additive; nothing published is read or written.
--
-- Rollback: schema-patch-importacao-i1-complemento-rollback.sql (drops the function).

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  IF to_regprocedure('public.content_import_write_page(bigint, bigint, jsonb, jsonb, jsonb, uuid)') IS NULL THEN
    RAISE EXCEPTION 'schema-patch-importacao-i1.sql must be installed first';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.content_import_withdraw_question(
  p_import_id bigint, p_edition text, p_number integer, p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  imp        content_imports%ROWTYPE;
  r          record;
  d          content_drafts%ROWTYPE;
  it         jsonb;
  new_items  jsonb;
  qs         jsonb;
  q          jsonb;
  base_q     jsonb;
  out_qs     jsonb;
  hit        boolean;
  remaining  integer;
  touched    bigint[] := '{}';
  discarded  bigint[] := '{}';
BEGIN
  SELECT * INTO imp FROM content_imports WHERE id = p_import_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'NOT_FOUND'); END IF;
  IF imp.status <> 'aberta' THEN RETURN jsonb_build_object('ok', false, 'error', 'IMPORT_CLOSED'); END IF;

  -- pass 1: every page draft holding the question must be the import's own, unedited
  FOR r IN
    SELECT * FROM content_import_pages
     WHERE import_id = p_import_id AND status = 'rascunho'
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(items) x
                    WHERE x ->> 'edition' = p_edition AND (x ->> 'number')::integer = p_number
                      AND coalesce((x ->> 'withdrawn')::boolean, false) = false)
     ORDER BY page_id
  LOOP
    PERFORM pg_advisory_xact_lock(hashtext('content_draft'), r.page_id::integer);
    SELECT * INTO d FROM content_drafts WHERE page_id = r.page_id FOR UPDATE;
    IF NOT FOUND OR d.created_at <> r.draft_created_at OR d.revision <> r.draft_revision THEN
      RETURN jsonb_build_object('ok', false, 'error', 'DRAFT_EDITED', 'page_id', r.page_id);
    END IF;
    touched := touched || r.page_id;
  END LOOP;
  IF cardinality(touched) = 0 THEN RETURN jsonb_build_object('ok', false, 'error', 'NOT_FOUND'); END IF;

  -- pass 2: put each copy back to its published content (or drop the new question) and mark the item withdrawn
  FOR r IN SELECT * FROM content_import_pages WHERE import_id = p_import_id AND page_id = ANY (touched) ORDER BY page_id LOOP
    SELECT * INTO d FROM content_drafts WHERE page_id = r.page_id;
    qs := coalesce(d.payload -> 'questions', '[]'::jsonb);
    new_items := '[]'::jsonb;
    FOR it IN SELECT value FROM jsonb_array_elements(r.items) LOOP
      IF it ->> 'edition' = p_edition AND (it ->> 'number')::integer = p_number
         AND coalesce((it ->> 'withdrawn')::boolean, false) = false THEN
        out_qs := '[]'::jsonb;
        hit := false;
        IF it ->> 'question_id' IS NOT NULL THEN
          SELECT b INTO base_q FROM jsonb_array_elements(coalesce(d.base -> 'questions', '[]'::jsonb)) b
           WHERE (b ->> 'id')::bigint = (it ->> 'question_id')::bigint;
          IF base_q IS NULL THEN RAISE EXCEPTION 'question % not in the base of page %', it ->> 'question_id', r.page_id; END IF;
          FOR q IN SELECT value FROM jsonb_array_elements(qs) LOOP
            IF (q ->> 'id') IS NOT NULL AND (q ->> 'id')::bigint = (it ->> 'question_id')::bigint THEN
              out_qs := out_qs || jsonb_build_array(base_q);
              hit := true;
            ELSE
              out_qs := out_qs || jsonb_build_array(q);
            END IF;
          END LOOP;
        ELSE
          FOR q IN SELECT value FROM jsonb_array_elements(qs) LOOP
            IF q -> 'exam_new' ->> 'edition' = p_edition AND (q -> 'exam_new' ->> 'number')::integer = p_number THEN
              hit := true;
            ELSE
              out_qs := out_qs || jsonb_build_array(q);
            END IF;
          END LOOP;
        END IF;
        IF NOT hit THEN RAISE EXCEPTION 'question %·% not in the draft of page %', p_edition, p_number, r.page_id; END IF;
        qs := out_qs;
        new_items := new_items || jsonb_build_array(it || jsonb_build_object('withdrawn', true, 'withdrawn_at', now(), 'withdrawn_by', p_user));
      ELSE
        new_items := new_items || jsonb_build_array(it);
      END IF;
    END LOOP;

    SELECT count(*) INTO remaining FROM jsonb_array_elements(new_items) x
     WHERE coalesce((x ->> 'withdrawn')::boolean, false) = false;
    IF remaining = 0 THEN
      -- nothing of the import left on this page: its draft is discarded (the published page was never touched)
      DELETE FROM content_drafts WHERE page_id = r.page_id;
      UPDATE content_import_pages SET items = new_items, status = 'cancelada', updated_at = now()
       WHERE import_id = p_import_id AND page_id = r.page_id;
      discarded := discarded || r.page_id;
    ELSE
      UPDATE content_drafts
         SET payload = jsonb_set(d.payload, '{questions}', qs), revision = d.revision + 1, updated_by = p_user, updated_at = now()
       WHERE page_id = r.page_id;
      UPDATE content_import_pages SET items = new_items, draft_revision = d.revision + 1, updated_at = now()
       WHERE import_id = p_import_id AND page_id = r.page_id;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'pages', to_jsonb(touched), 'discarded', to_jsonb(discarded));
END;
$$;

CREATE OR REPLACE FUNCTION public.content_import_publish_group(p_page_ids bigint[], p_revisions integer[], p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  i        integer;
  res      jsonb;
  results  jsonb := '[]'::jsonb;
  failed   bigint;
  err      jsonb;
BEGIN
  IF p_page_ids IS NULL OR cardinality(p_page_ids) = 0 OR cardinality(p_page_ids) <> cardinality(p_revisions) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'INVALID');
  END IF;
  BEGIN
    FOR i IN 1 .. cardinality(p_page_ids) LOOP
      res := content_draft_publish(p_page_ids[i], p_revisions[i], p_user, NULL, NULL);
      IF NOT coalesce((res ->> 'ok')::boolean, false) THEN
        failed := p_page_ids[i];
        err := res;
        RAISE EXCEPTION 'group publication refused' USING ERRCODE = 'U0001';
      END IF;
      results := results || jsonb_build_array(jsonb_build_object('page_id', p_page_ids[i], 'version', res -> 'version'));
    END LOOP;
  EXCEPTION WHEN SQLSTATE 'U0001' THEN
    -- everything the group published above is rolled back with this block
    RETURN jsonb_build_object('ok', false, 'error', coalesce(err ->> 'error', 'FAILED'), 'page_id', failed);
  END;
  RETURN jsonb_build_object('ok', true, 'pages', results);
END;
$$;

REVOKE ALL ON FUNCTION public.content_import_publish_group(bigint[], integer[], uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.content_import_publish_group(bigint[], integer[], uuid) TO service_role;

REVOKE ALL ON FUNCTION public.content_import_withdraw_question(bigint, text, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.content_import_withdraw_question(bigint, text, integer, uuid) TO service_role;

COMMIT;
