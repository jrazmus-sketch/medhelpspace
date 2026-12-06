-- schema-patch-catalogo-rascunho-textos.sql
-- Draft + preview before publish for the TEXTS of the store (Karina 2026-12-05, both parts authorized):
--
--   Part 1 — the texts of a product sheet (name, tagline, description, access line, MedHelp 60D lines,
--            note under the price, button text and the three payment texts) can be saved as a DRAFT
--            beside the product, previewed on /previa/* (with drafts) and published in one step.
--   Part 2 — inline texts edited INSIDE the preview (/previa/loja, /previa/revalida), and the site-wide
--            payment texts saved as a draft in Produtos e campanhas, are drafts of site_content keys,
--            published or discarded all at once.
--
-- Her condition (binding): every drafted field stores the PUBLIC value it was based on. At publish,
-- a field whose public value changed since (someone corrected the live text directly) is a CONFLICT:
-- nothing is published until each such field is resolved explicitly ('draft' = publish the draft
-- anyway, 'public' = keep the current public value). A field the draft did not change never
-- overwrites the public value.
--
-- Prices never enter a draft: the price, programmed price, status, sale window, display order and the
-- instalment presentation stay live on save, exactly as before. The public pages, the checkout, the
-- e-mails, Financeiro and order snapshots never read these tables — only the staff preview with
-- drafts does. Both tables are new (no rewrite of a table a public page reads); RLS on, no grant to
-- anon / authenticated; the functions are service_role only.
-- Rollback: schema-patch-catalogo-rascunho-textos-rollback.sql.

-- ── Part 1: product texts ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.revalida_product_text_drafts (
  product_id  smallint PRIMARY KEY REFERENCES public.revalida_products(id) ON DELETE CASCADE,
  -- {column: text | null} for the text columns of the product (whole set, as the sheet sends it).
  fields      jsonb NOT NULL,
  -- {column: text | null}: the PUBLIC value each field was based on when it entered the draft.
  base        jsonb NOT NULL,
  saved_at    timestamptz NOT NULL DEFAULT now(),
  saved_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CHECK (jsonb_typeof(fields) = 'object' AND jsonb_typeof(base) = 'object')
);
COMMENT ON TABLE public.revalida_product_text_drafts IS
  'Draft of the TEXT columns of a product (never a price). Read only by the staff preview with drafts and by /admin/produtos. Written only through revalida_product_text_draft_save / _publish (and deleted on discard). base = the public value each drafted field was based on (conflict check at publish).';

ALTER TABLE public.revalida_product_text_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.revalida_product_text_drafts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.revalida_product_text_drafts TO service_role;

-- The text columns a draft may carry. Keep identical to PRODUCT_TEXT_FIELDS in
-- app/src/lib/catalog/text-drafts-shared.ts.
CREATE OR REPLACE FUNCTION public.revalida_product_text_columns()
RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT ARRAY['name', 'tagline', 'description', 'access_text', 'd60_text', 'price_note', 'cta_text',
               'pay_headline_text', 'pay_below_text', 'pay_total_text']::text[];
$$;

-- The product's current public texts as {column: value}.
CREATE OR REPLACE FUNCTION public.revalida_product_public_texts(p_product_id smallint)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'name', p.name, 'tagline', p.tagline, 'description', p.description, 'access_text', p.access_text,
    'd60_text', p.d60_text, 'price_note', p.price_note, 'cta_text', p.cta_text,
    'pay_headline_text', p.pay_headline_text, 'pay_below_text', p.pay_below_text, 'pay_total_text', p.pay_total_text)
    FROM revalida_products p WHERE p.id = p_product_id;
$$;

-- Saves the draft of a product's texts. p_fields = {column: text | null} (already cleaned by the app).
-- Per field: equal to the public value → not drafted (base = public); already drafted → keeps the base
-- it had (the value it was first based on); newly drafted → base = the public value now.
-- A draft that changes nothing is removed. Returns the number of drafted fields (0 = no draft).
CREATE OR REPLACE FUNCTION public.revalida_product_text_draft_save(p_product_id smallint, p_fields jsonb, p_actor uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_cols text[] := revalida_product_text_columns();
  v_pub jsonb;
  v_old record;
  v_fields jsonb := '{}'::jsonb;
  v_base jsonb := '{}'::jsonb;
  v_col text;
  v_new jsonb;
  v_cur jsonb;
  v_n integer := 0;
BEGIN
  IF jsonb_typeof(p_fields) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'TEXT_DRAFT_BAD_FIELDS'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_fields) k WHERE k <> ALL (v_cols)) THEN RAISE EXCEPTION 'TEXT_DRAFT_BAD_FIELDS'; END IF;
  PERFORM 1 FROM revalida_products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TEXT_DRAFT_NO_PRODUCT'; END IF;
  v_pub := revalida_product_public_texts(p_product_id);
  SELECT * INTO v_old FROM revalida_product_text_drafts WHERE product_id = p_product_id FOR UPDATE;

  FOREACH v_col IN ARRAY v_cols LOOP
    v_cur := COALESCE(v_pub -> v_col, 'null'::jsonb);
    v_new := CASE WHEN p_fields ? v_col THEN COALESCE(p_fields -> v_col, 'null'::jsonb) ELSE v_cur END;
    IF jsonb_typeof(v_new) NOT IN ('string', 'null') THEN RAISE EXCEPTION 'TEXT_DRAFT_BAD_FIELDS'; END IF;
    IF v_col = 'name' AND (jsonb_typeof(v_new) = 'null' OR btrim(v_new #>> '{}') = '') THEN RAISE EXCEPTION 'TEXT_DRAFT_NAME'; END IF;
    v_fields := v_fields || jsonb_build_object(v_col, v_new);
    IF v_new = v_cur THEN
      v_base := v_base || jsonb_build_object(v_col, v_cur);
    ELSIF v_old.product_id IS NOT NULL
          AND COALESCE(v_old.fields -> v_col, 'null'::jsonb) IS DISTINCT FROM COALESCE(v_old.base -> v_col, 'null'::jsonb) THEN
      v_base := v_base || jsonb_build_object(v_col, COALESCE(v_old.base -> v_col, 'null'::jsonb));
      v_n := v_n + 1;
    ELSE
      v_base := v_base || jsonb_build_object(v_col, v_cur);
      v_n := v_n + 1;
    END IF;
  END LOOP;

  IF v_n = 0 THEN
    DELETE FROM revalida_product_text_drafts WHERE product_id = p_product_id;
    RETURN 0;
  END IF;
  INSERT INTO revalida_product_text_drafts (product_id, fields, base, saved_at, saved_by)
  VALUES (p_product_id, v_fields, v_base, now(), p_actor)
  ON CONFLICT (product_id) DO UPDATE SET fields = EXCLUDED.fields, base = EXCLUDED.base, saved_at = now(), saved_by = p_actor;
  RETURN v_n;
END $$;

-- Publishes a product's draft texts in ONE step. p_resolutions = {column: 'draft' | 'public'} for the
-- conflicting fields. Returns jsonb:
--   {"status": "no_draft"}
--   {"status": "conflict", "conflicts": [{"field", "base", "public", "draft"}, ...]}   — nothing changed
--   {"status": "published", "changes": {column: {"before", "after"}}, "kept_public": [...], "forced": [...]}
-- Audited in admin_audit_log ('product_texts_publish') in the same transaction; the draft is removed.
CREATE OR REPLACE FUNCTION public.revalida_product_text_draft_publish(p_product_id smallint, p_actor uuid, p_resolutions jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_cols text[] := revalida_product_text_columns();
  v_d record;
  v_pub jsonb;
  v_col text;
  v_draft jsonb; v_base jsonb; v_cur jsonb;
  v_res text;
  v_apply jsonb := '{}'::jsonb;
  v_changes jsonb := '{}'::jsonb;
  v_conflicts jsonb := '[]'::jsonb;
  v_kept jsonb := '[]'::jsonb;
  v_forced jsonb := '[]'::jsonb;
  v_slug text;
BEGIN
  SELECT slug INTO v_slug FROM revalida_products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'no_draft'); END IF;
  SELECT * INTO v_d FROM revalida_product_text_drafts WHERE product_id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'no_draft'); END IF;
  v_pub := revalida_product_public_texts(p_product_id);
  p_resolutions := COALESCE(p_resolutions, '{}'::jsonb);

  FOREACH v_col IN ARRAY v_cols LOOP
    IF NOT (v_d.fields ? v_col) THEN CONTINUE; END IF;
    v_draft := COALESCE(v_d.fields -> v_col, 'null'::jsonb);
    v_base := COALESCE(v_d.base -> v_col, 'null'::jsonb);
    v_cur := COALESCE(v_pub -> v_col, 'null'::jsonb);
    IF v_draft = v_base THEN CONTINUE; END IF;        -- the draft did not change it: the public value stays
    IF v_draft = v_cur THEN CONTINUE; END IF;         -- already what the draft says
    IF v_cur <> v_base THEN                            -- the public value moved since the draft was based on it
      v_res := p_resolutions ->> v_col;
      IF v_res = 'public' THEN
        v_kept := v_kept || to_jsonb(v_col);
        CONTINUE;
      ELSIF v_res = 'draft' THEN
        v_forced := v_forced || to_jsonb(v_col);
      ELSE
        v_conflicts := v_conflicts || jsonb_build_object('field', v_col, 'base', v_base, 'public', v_cur, 'draft', v_draft);
        CONTINUE;
      END IF;
    END IF;
    v_apply := v_apply || jsonb_build_object(v_col, v_draft);
    v_changes := v_changes || jsonb_build_object(v_col, jsonb_build_object('before', v_cur, 'after', v_draft));
  END LOOP;

  IF jsonb_array_length(v_conflicts) > 0 THEN
    RETURN jsonb_build_object('status', 'conflict', 'conflicts', v_conflicts);
  END IF;

  IF v_apply <> '{}'::jsonb THEN
    UPDATE revalida_products SET
      name              = CASE WHEN v_apply ? 'name'              THEN v_apply ->> 'name'              ELSE name END,
      tagline           = CASE WHEN v_apply ? 'tagline'           THEN v_apply ->> 'tagline'           ELSE tagline END,
      description       = CASE WHEN v_apply ? 'description'       THEN v_apply ->> 'description'       ELSE description END,
      access_text       = CASE WHEN v_apply ? 'access_text'       THEN v_apply ->> 'access_text'       ELSE access_text END,
      d60_text          = CASE WHEN v_apply ? 'd60_text'          THEN v_apply ->> 'd60_text'          ELSE d60_text END,
      price_note        = CASE WHEN v_apply ? 'price_note'        THEN v_apply ->> 'price_note'        ELSE price_note END,
      cta_text          = CASE WHEN v_apply ? 'cta_text'          THEN v_apply ->> 'cta_text'          ELSE cta_text END,
      pay_headline_text = CASE WHEN v_apply ? 'pay_headline_text' THEN v_apply ->> 'pay_headline_text' ELSE pay_headline_text END,
      pay_below_text    = CASE WHEN v_apply ? 'pay_below_text'    THEN v_apply ->> 'pay_below_text'    ELSE pay_below_text END,
      pay_total_text    = CASE WHEN v_apply ? 'pay_total_text'    THEN v_apply ->> 'pay_total_text'    ELSE pay_total_text END
    WHERE id = p_product_id;
  END IF;

  DELETE FROM revalida_product_text_drafts WHERE product_id = p_product_id;
  INSERT INTO admin_audit_log (actor_user_id, action, target_user_id, details)
  VALUES (p_actor, 'product_texts_publish', NULL, jsonb_build_object(
    'product_id', p_product_id, 'slug', v_slug, 'changes', v_changes, 'kept_public', v_kept, 'forced', v_forced));
  RETURN jsonb_build_object('status', 'published', 'changes', v_changes, 'kept_public', v_kept, 'forced', v_forced);
END $$;

-- ── Part 2: site texts (site_content keys) ───────────────────────────────────

CREATE TABLE IF NOT EXISTS public.site_content_drafts (
  key         text PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 200),
  value       text NOT NULL CHECK (length(value) <= 10000),
  -- The PUBLIC value it was based on ('' when site_content had no row for the key).
  base_value  text NOT NULL,
  saved_at    timestamptz NOT NULL DEFAULT now(),
  saved_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
COMMENT ON TABLE public.site_content_drafts IS
  'Draft of site_content texts edited inside the staff preview (/previa/*) or saved as a draft in Produtos e campanhas (payment texts). Never read by a public page. Written only through site_content_draft_save / site_content_drafts_publish (and deleted on discard). base_value = the public value the draft was based on (conflict check at publish).';

ALTER TABLE public.site_content_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.site_content_drafts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.site_content_drafts TO service_role;

-- Saves one drafted text. Equal to the public value → the draft for the key is removed (returns false).
-- A key already drafted keeps the base it had; a new one is based on the public value now.
CREATE OR REPLACE FUNCTION public.site_content_draft_save(p_key text, p_value text, p_actor uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_cur text;
BEGIN
  IF p_key IS NULL OR p_value IS NULL THEN RAISE EXCEPTION 'SITE_DRAFT_BAD'; END IF;
  -- One key at a time: serialise concurrent saves of the same key.
  PERFORM pg_advisory_xact_lock(hashtext('site_content_drafts:' || p_key));
  SELECT COALESCE(value, '') INTO v_cur FROM site_content WHERE key = p_key;
  v_cur := COALESCE(v_cur, '');
  IF p_value = v_cur THEN
    DELETE FROM site_content_drafts WHERE key = p_key;
    RETURN false;
  END IF;
  INSERT INTO site_content_drafts (key, value, base_value, saved_at, saved_by)
  VALUES (p_key, p_value, v_cur, now(), p_actor)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, saved_at = now(), saved_by = p_actor;  -- base kept
  RETURN true;
END $$;

-- Publishes EVERY drafted text at once. p_resolutions = {key: 'draft' | 'public'} for conflicts.
-- Returns {"status": "no_draft"} | {"status": "conflict", "conflicts": [{"key", "base", "public", "draft"}]}
-- (nothing changed) | {"status": "published", "changes": {key: {"before", "after"}}, "kept_public", "forced"}.
-- Audited ('site_texts_publish'); the drafts are removed.
-- Who may publish what (Karina 2026-12-06): p_forbidden_keys = keys the caller may NOT publish (the payment
-- texts, for a content admin); p_allowed_keys = when given, the ONLY keys the caller may publish (the
-- payment texts, for a billing admin). If any drafted key falls outside, NOTHING is published:
-- {"status": "forbidden", "keys": [...]}. Checked here, on the same locked rows that would be published, so
-- a draft saved a moment before cannot be published indirectly. Only the drafts read by this call are
-- removed (a draft saved meanwhile stays).
DROP FUNCTION IF EXISTS public.site_content_drafts_publish(uuid, jsonb, text[], text[]);
DROP FUNCTION IF EXISTS public.site_content_drafts_publish(uuid, jsonb, text[]);
DROP FUNCTION IF EXISTS public.site_content_drafts_publish(uuid, jsonb);
CREATE OR REPLACE FUNCTION public.site_content_drafts_publish(
  p_actor uuid, p_resolutions jsonb DEFAULT '{}'::jsonb, p_forbidden_keys text[] DEFAULT NULL,
  p_allowed_keys text[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  r record;
  v_cur text;
  v_res text;
  v_apply jsonb := '{}'::jsonb;
  v_changes jsonb := '{}'::jsonb;
  v_conflicts jsonb := '[]'::jsonb;
  v_kept jsonb := '[]'::jsonb;
  v_forced jsonb := '[]'::jsonb;
  v_forbidden jsonb := '[]'::jsonb;
  v_seen text[] := ARRAY[]::text[];
  v_any boolean := false;
  v_key text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('site_content_drafts:publish'));
  p_resolutions := COALESCE(p_resolutions, '{}'::jsonb);
  FOR r IN SELECT d.key, d.value, d.base_value, c.value AS cur
             FROM site_content_drafts d LEFT JOIN site_content c ON c.key = d.key
            ORDER BY d.key
              FOR UPDATE OF d LOOP
    v_any := true;
    v_seen := v_seen || r.key;
    IF (p_forbidden_keys IS NOT NULL AND r.key = ANY (p_forbidden_keys))
       OR (p_allowed_keys IS NOT NULL AND NOT (r.key = ANY (p_allowed_keys))) THEN
      v_forbidden := v_forbidden || to_jsonb(r.key);
      CONTINUE;
    END IF;
    v_cur := COALESCE(r.cur, '');
    IF r.value = v_cur THEN CONTINUE; END IF;
    IF v_cur <> r.base_value THEN
      v_res := p_resolutions ->> r.key;
      IF v_res = 'public' THEN
        v_kept := v_kept || to_jsonb(r.key);
        CONTINUE;
      ELSIF v_res = 'draft' THEN
        v_forced := v_forced || to_jsonb(r.key);
      ELSE
        v_conflicts := v_conflicts || jsonb_build_object('key', r.key, 'base', r.base_value, 'public', v_cur, 'draft', r.value);
        CONTINUE;
      END IF;
    END IF;
    v_apply := v_apply || jsonb_build_object(r.key, r.value);
    v_changes := v_changes || jsonb_build_object(r.key, jsonb_build_object('before', r.cur, 'after', r.value));
  END LOOP;

  IF NOT v_any THEN RETURN jsonb_build_object('status', 'no_draft'); END IF;
  IF jsonb_array_length(v_forbidden) > 0 THEN
    RETURN jsonb_build_object('status', 'forbidden', 'keys', v_forbidden);
  END IF;
  IF jsonb_array_length(v_conflicts) > 0 THEN
    RETURN jsonb_build_object('status', 'conflict', 'conflicts', v_conflicts);
  END IF;

  FOR v_key IN SELECT jsonb_object_keys(v_apply) LOOP
    INSERT INTO site_content (key, value, updated_by, updated_at)
    VALUES (v_key, v_apply ->> v_key, p_actor, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
  END LOOP;
  DELETE FROM site_content_drafts WHERE key = ANY (v_seen);
  INSERT INTO admin_audit_log (actor_user_id, action, target_user_id, details)
  VALUES (p_actor, 'site_texts_publish', NULL, jsonb_build_object('changes', v_changes, 'kept_public', v_kept, 'forced', v_forced));
  RETURN jsonb_build_object('status', 'published', 'changes', v_changes, 'kept_public', v_kept, 'forced', v_forced);
END $$;

REVOKE ALL ON FUNCTION public.revalida_product_text_columns() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revalida_product_public_texts(smallint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revalida_product_text_draft_save(smallint, jsonb, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revalida_product_text_draft_publish(smallint, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.site_content_draft_save(text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.site_content_drafts_publish(uuid, jsonb, text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revalida_product_text_columns() TO service_role;
GRANT EXECUTE ON FUNCTION public.revalida_product_public_texts(smallint) TO service_role;
GRANT EXECUTE ON FUNCTION public.revalida_product_text_draft_save(smallint, jsonb, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.revalida_product_text_draft_publish(smallint, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.site_content_draft_save(text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.site_content_drafts_publish(uuid, jsonb, text[], text[]) TO service_role;

NOTIFY pgrst, 'reload schema';
