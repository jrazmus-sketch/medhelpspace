-- schema-patch-60d-etapa3-catalogo-rollback.sql — undoes schema-patch-60d-etapa3-catalogo.sql exactly.
--
-- SAFE ONLY BEFORE ANY SALE. It refuses to run when a MedHelp 60D order, or an enrollment of a MedHelp 60D PRODUCT,
-- exists (a medhelp_60d enrollment with no product is Etapa 1's and is not touched by this file):
-- after the first sale a technical reversal is NOT this file — it is the procedure in the Etapa 3 report
-- (general switch off + sales suspended, code kept on a version that reads access_level; orders, enrollments,
-- history and progress untouched). It removes the 60D products that were only prepared (no order), their
-- campaign links and text drafts, and restores every function, trigger, constraint and policy it replaced.

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.orders o JOIN public.revalida_products p ON p.id = o.product_id WHERE p.kind = 'medhelp_60d')
     OR EXISTS (SELECT 1 FROM public.orders o WHERE COALESCE(o.product_snapshot -> 'product' ->> 'kind', o.product_snapshot ->> 'kind') = 'medhelp_60d')
     OR EXISTS (SELECT 1 FROM public.user_cohort_memberships m JOIN public.revalida_products p ON p.id = m.product_id
                 WHERE p.kind = 'medhelp_60d') THEN
    RAISE EXCEPTION 'ROLLBACK_REFUSED: MedHelp 60D orders or enrollments exist — use the post-sale reversal procedure, not this file';
  END IF;
END $$;

-- 60D campaigns (launch rule) and products that were only prepared.
DELETE FROM public.revalida_campaigns c
 WHERE c.end_rule = 'medhelp60_launch'
    OR EXISTS (SELECT 1 FROM public.revalida_campaign_products cp JOIN public.revalida_products p ON p.id = cp.product_id
                WHERE cp.campaign_id = c.id AND p.kind = 'medhelp_60d')
       AND NOT EXISTS (SELECT 1 FROM public.revalida_campaign_products cp JOIN public.revalida_products p ON p.id = cp.product_id
                        WHERE cp.campaign_id = c.id AND p.kind <> 'medhelp_60d');
DELETE FROM public.revalida_campaign_products cp USING public.revalida_products p
 WHERE p.id = cp.product_id AND p.kind = 'medhelp_60d';
DELETE FROM public.revalida_products WHERE kind = 'medhelp_60d';

-- policy
DROP POLICY IF EXISTS revalida_products_read ON public.revalida_products;
CREATE POLICY revalida_products_read ON public.revalida_products
  FOR SELECT TO authenticated USING (true);

-- campaigns
DROP TRIGGER IF EXISTS revalida_products_medhelp60_campaigns_trg ON public.revalida_products;
DROP FUNCTION IF EXISTS public.medhelp60_campaigns_follow_sale_end();
DROP TRIGGER IF EXISTS cohort_module_access_medhelp60_campaigns_trg ON public.cohort_module_access;
DROP FUNCTION IF EXISTS public.medhelp60_campaigns_follow_unlock();
DROP TRIGGER IF EXISTS revalida_campaign_products_medhelp60_after_trg ON public.revalida_campaign_products;
DROP FUNCTION IF EXISTS public.revalida_campaign_products_medhelp60_after();
DROP TRIGGER IF EXISTS revalida_campaign_products_medhelp60_trg ON public.revalida_campaign_products;
DROP FUNCTION IF EXISTS public.revalida_campaign_products_medhelp60();
DROP TRIGGER IF EXISTS revalida_campaigns_medhelp60_end_trg ON public.revalida_campaigns;
DROP FUNCTION IF EXISTS public.revalida_campaigns_medhelp60_end();
DROP FUNCTION IF EXISTS public.medhelp60_campaign_recompute(integer, text);
DROP FUNCTION IF EXISTS public.medhelp60_campaign_end(timestamptz, smallint, smallint);
DROP FUNCTION IF EXISTS public.medhelp60_opening_at(smallint);
ALTER TABLE public.revalida_campaigns DROP CONSTRAINT IF EXISTS revalida_campaigns_min_duration;
ALTER TABLE public.revalida_campaigns DROP CONSTRAINT IF EXISTS revalida_campaigns_end_rule_check;
ALTER TABLE public.revalida_campaigns
  DROP COLUMN IF EXISTS derived_opening_at,
  DROP COLUMN IF EXISTS min_duration_days,
  DROP COLUMN IF EXISTS end_rule;

-- orders guard and purchase blocks
DROP TRIGGER IF EXISTS orders_medhelp60_guard_trg ON public.orders;
DROP FUNCTION IF EXISTS public.orders_medhelp60_guard();
DROP FUNCTION IF EXISTS public.medhelp60_purchase_block(uuid, smallint, uuid);
DROP FUNCTION IF EXISTS public.medhelp60_product_sellable(smallint, timestamptz);
DROP FUNCTION IF EXISTS public.medhelp60_commercial_switch_on();

-- the access level derivation, as in schema-patch-60d-etapa1-acesso.sql
CREATE OR REPLACE FUNCTION public.ucm_derive_access_level()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.product_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.access_level IS DISTINCT FROM OLD.access_level) THEN
    NEW.access_level := public.access_level_for_product(NEW.product_id);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ucm_derive_access_level() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS ucm_derive_access_level_trg ON public.user_cohort_memberships;
CREATE TRIGGER ucm_derive_access_level_trg
  BEFORE INSERT OR UPDATE OF product_id, access_level ON public.user_cohort_memberships
  FOR EACH ROW EXECUTE FUNCTION public.ucm_derive_access_level();

-- refunds, as in schema-patch-revalida-plus-passage.sql
CREATE OR REPLACE FUNCTION public.revoke_membership_for_order(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  o record;
  x record;
  v_target smallint;
  v_removed int := 0;
  v_n int;
BEGIN
  SELECT id, user_id, cohort_id, promotion_id, product_id INTO o FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('result', 'order_not_found', 'removed', 0);
  END IF;

  -- Another paid order of the same turma; one for the SAME product is preferred.
  SELECT y.id, y.product_id, y.promotion_id INTO x
    FROM public.orders y
   WHERE y.user_id = o.user_id AND y.cohort_id = o.cohort_id
     AND y.status = 'paid' AND y.id <> o.id
   ORDER BY (y.product_id IS NOT DISTINCT FROM o.product_id) DESC, y.created_at DESC
   LIMIT 1;

  IF FOUND THEN
    -- What the remaining order entitles to after its turma: a Plus second edition, a launch
    -- condition's next turma, or nothing.
    SELECT COALESCE(
             (SELECT p.second_cohort_id FROM public.revalida_products p
               WHERE p.id = x.product_id AND p.kind = 'revalida_plus'),
             (SELECT cp.rollover_to_cohort_id FROM public.cohort_promotions cp WHERE cp.id = x.promotion_id))
      INTO v_target;

    -- A row this order granted that already left the order's turma is not covered by the other order.
    DELETE FROM public.user_cohort_memberships m
     WHERE m.user_id = o.user_id AND m.cohort_id <> o.cohort_id
       AND (m.source_order_id = o.id
            OR (o.promotion_id IS NOT NULL AND m.promotion_id = o.promotion_id
                AND m.rolled_over_from_cohort_id = o.cohort_id AND m.source_order_id IS NULL));
    GET DIAGNOSTICS v_removed = ROW_COUNT;

    -- The row on the order's turma stays, with exactly what the remaining order paid for.
    UPDATE public.user_cohort_memberships m
       SET source_order_id       = x.id,
           product_id            = x.product_id,
           promotion_id          = x.promotion_id,
           rollover_to_cohort_id = CASE
             WHEN v_target IS NULL OR v_target = m.cohort_id THEN NULL
             WHEN EXISTS (SELECT 1 FROM public.user_cohort_memberships z
                           WHERE z.user_id = m.user_id AND z.cohort_id = v_target) THEN NULL
             ELSE v_target END
     WHERE m.user_id = o.user_id AND m.cohort_id = o.cohort_id
       AND (m.source_order_id = o.id OR m.source_order_id IS NULL);
    GET DIAGNOSTICS v_n = ROW_COUNT;

    RETURN jsonb_build_object('result', 'kept', 'removed', v_removed, 'kept_rows', v_n, 'kept_by_order_id', x.id);
  END IF;

  DELETE FROM public.user_cohort_memberships m
   WHERE m.user_id = o.user_id
     AND (
       m.source_order_id = o.id
       OR (m.cohort_id = o.cohort_id AND m.source_order_id IS NULL)
       OR (o.promotion_id IS NOT NULL AND m.promotion_id = o.promotion_id
           AND m.rolled_over_from_cohort_id = o.cohort_id AND m.source_order_id IS NULL)
     );
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN jsonb_build_object('result', 'revoked', 'removed', v_removed);
END $$;
REVOKE ALL ON FUNCTION public.revoke_membership_for_order(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_membership_for_order(uuid) TO service_role;

-- text drafts, as in schema-patch-catalogo-rascunho-textos.sql
CREATE OR REPLACE FUNCTION public.revalida_product_text_columns()
RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT ARRAY['name', 'tagline', 'description', 'access_text', 'd60_text', 'price_note', 'cta_text',
               'pay_headline_text', 'pay_below_text', 'pay_total_text']::text[];
$$;

CREATE OR REPLACE FUNCTION public.revalida_product_public_texts(p_product_id smallint)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'name', p.name, 'tagline', p.tagline, 'description', p.description, 'access_text', p.access_text,
    'd60_text', p.d60_text, 'price_note', p.price_note, 'cta_text', p.cta_text,
    'pay_headline_text', p.pay_headline_text, 'pay_below_text', p.pay_below_text, 'pay_total_text', p.pay_total_text)
    FROM revalida_products p WHERE p.id = p_product_id;
$$;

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

-- product guard, columns, kind
DROP TRIGGER IF EXISTS revalida_products_medhelp60_guard_trg ON public.revalida_products;
DROP FUNCTION IF EXISTS public.revalida_products_medhelp60_guard();
ALTER TABLE public.revalida_products DROP CONSTRAINT IF EXISTS revalida_products_moment_texts_length;
ALTER TABLE public.revalida_products
  DROP COLUMN IF EXISTS launch_note,
  DROP COLUMN IF EXISTS launch_access_text,
  DROP COLUMN IF EXISTS launch_price_label,
  DROP COLUMN IF EXISTS presale_note,
  DROP COLUMN IF EXISTS presale_access_text,
  DROP COLUMN IF EXISTS presale_price_label,
  DROP COLUMN IF EXISTS sales_authorized_at,
  DROP COLUMN IF EXISTS sales_authorized;
DROP INDEX IF EXISTS public.revalida_products_one_medhelp60_per_cohort;
ALTER TABLE public.revalida_products DROP CONSTRAINT IF EXISTS revalida_products_editions_match_kind;
ALTER TABLE public.revalida_products
  ADD CONSTRAINT revalida_products_editions_match_kind CHECK ((kind = 'revalida') = (second_cohort_id IS NULL));
ALTER TABLE public.revalida_products DROP CONSTRAINT IF EXISTS revalida_products_kind_check;
ALTER TABLE public.revalida_products
  ADD CONSTRAINT revalida_products_kind_check CHECK (kind IN ('revalida', 'revalida_plus'));

COMMIT;

NOTIFY pgrst, 'reload schema';
