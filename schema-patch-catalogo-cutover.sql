-- schema-patch-catalogo-cutover.sql
-- Revalida Plus, etapa 4, part 5: THE SWITCH of the store from the turmas to the product catalog
-- (site_settings.catalog_source 'turmas' → 'produtos'), as guarded database functions. Installing
-- this patch switches NOTHING: the store keeps reading the turmas until catalog_switch_to_products()
-- is called (Karina's authorization, after the 19/12 campaign).
--
--   catalog_cutover_report()        what the switch would do and what stops it (read-only)
--   catalog_switch_to_products(u)   migrates the turmas' promotional prices still in force or
--                                   programmed into campaigns, flips the switch and then CHECKS
--                                   that every turma on sale is on sale as a product AT THE SAME
--                                   PRICE — any difference raises, and the whole call is undone.
--   catalog_switch_to_turmas(u)     flips back: ends the migrated campaigns and puts each turma's
--                                   own product back in step with its turma.
-- Rollback of this patch: schema-patch-catalogo-cutover-rollback.sql (only while on 'turmas').

ALTER TABLE public.revalida_campaigns
  ADD COLUMN IF NOT EXISTS migrated_from_turmas boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.revalida_campaigns.migrated_from_turmas IS
  'Created by catalog_switch_to_products() from a turma''s promotional price (cohorts.sale_price_*). Ended automatically by catalog_switch_to_turmas().';

-- The promotional prices that still matter: of a turma ON SALE, in force now or programmed for later.
-- (A turma that is not on sale sells nothing; its old promotional price is left where it is.)
CREATE OR REPLACE FUNCTION public.catalog_turma_sales_to_migrate()
RETURNS TABLE(cohort_id smallint, product_id smallint, promo_cents integer, starts_at timestamptz, ends_at timestamptz, badge text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT c.id, p.id, c.sale_price_cents, c.sale_price_starts_at, c.sale_price_ends_at, NULLIF(btrim(c.sale_badge_label), '')
    FROM cohorts c
    JOIN revalida_products p ON p.kind = 'revalida' AND p.first_cohort_id = c.id
   WHERE c.archived_at IS NULL AND c.active AND c.is_for_sale
     AND (c.sale_ends_at IS NULL OR c.sale_ends_at > now())
     AND c.sale_price_cents IS NOT NULL AND c.price_cents IS NOT NULL
     AND c.sale_price_cents >= 0 AND c.sale_price_cents < c.price_cents
     AND (c.sale_price_ends_at IS NULL OR c.sale_price_ends_at > now())
$$;

CREATE OR REPLACE FUNCTION public.catalog_cutover_report()
RETURNS TABLE(kind text, code text, detail text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF catalog_source() <> 'turmas' THEN
    RETURN QUERY SELECT 'blocker', 'ALREADY_PRODUCTS', 'A loja já lê o catálogo de produtos.';
    RETURN;
  END IF;
  -- A turma promotion with no end cannot become a campaign (a campaign always ends).
  RETURN QUERY
    SELECT 'blocker', 'SALE_WITHOUT_END', c.name
      FROM catalog_turma_sales_to_migrate() s JOIN cohorts c ON c.id = s.cohort_id
     WHERE s.ends_at IS NULL;
  -- Each turma's own product must still be in step with the turma.
  RETURN QUERY
    SELECT 'blocker', 'PRODUCT_OUT_OF_STEP', c.name
      FROM cohorts c JOIN revalida_products p ON p.kind = 'revalida' AND p.first_cohort_id = c.id
     WHERE c.archived_at IS NULL
       AND (p.price_cents IS DISTINCT FROM c.price_cents
            OR (p.status = 'published') IS DISTINCT FROM (c.is_for_sale AND c.price_cents IS NOT NULL)
            OR p.sale_ends_at IS DISTINCT FROM c.sale_ends_at);
  -- A list that would publish an empty card.
  RETURN QUERY
    SELECT 'blocker', 'BENEFITS_EMPTY', s.surface
      FROM (VALUES ('sales'), ('store'), ('store_60d')) AS s(surface)
     WHERE NOT EXISTS (SELECT 1 FROM sales_benefits b
                        WHERE b.surface = s.surface AND b.stage = 'published' AND b.visible
                          AND b.product_id IS NULL AND b.kind IS NULL);
  RETURN QUERY
    SELECT 'info', 'ON_SALE', c.name || ' — ' ||
           (CASE WHEN cohort_sale_price_active(c.slug) THEN c.sale_price_cents ELSE c.price_cents END)::text
      FROM cohorts c
     WHERE c.active AND c.is_for_sale AND c.archived_at IS NULL AND (c.sale_ends_at IS NULL OR c.sale_ends_at > now())
     ORDER BY c.display_order, c.id;
  RETURN QUERY
    SELECT 'info', 'SALE_TO_MIGRATE', c.name || ' — ' || s.promo_cents::text
      FROM catalog_turma_sales_to_migrate() s JOIN cohorts c ON c.id = s.cohort_id
     WHERE s.ends_at IS NOT NULL;
  RETURN QUERY
    SELECT 'info', 'PLUS_PUBLISHED', p.name
      FROM revalida_products p WHERE p.kind = 'revalida_plus' AND product_on_sale(p.id);
END $$;

CREATE OR REPLACE FUNCTION public.catalog_switch_to_products(p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_blockers text;
  v_expected jsonb;
  v_campaigns integer := 0;
  v_bad text;
  g record;
  v_campaign integer;
BEGIN
  -- One switch at a time.
  PERFORM 1 FROM site_settings WHERE key = 'catalog_source' FOR UPDATE;
  SELECT string_agg(r.code || ': ' || r.detail, '; ') INTO v_blockers FROM catalog_cutover_report() r WHERE r.kind = 'blocker';
  IF v_blockers IS NOT NULL THEN RAISE EXCEPTION 'CUTOVER_BLOCKED %', v_blockers; END IF;

  -- What a buyer pays for each turma on sale, right now, read the way the store reads it today.
  SELECT COALESCE(jsonb_object_agg(c.id::text,
           CASE WHEN cohort_sale_price_active(c.slug) THEN c.sale_price_cents ELSE c.price_cents END), '{}'::jsonb)
    INTO v_expected
    FROM cohorts c
   WHERE c.active AND c.is_for_sale AND c.archived_at IS NULL AND c.price_cents IS NOT NULL
     AND (c.sale_ends_at IS NULL OR c.sale_ends_at > now());

  -- The turmas' promotions become campaigns: one campaign per (name, start, end).
  FOR g IN
    SELECT s.badge, COALESCE(s.starts_at, now()) AS starts_at, s.ends_at
      FROM catalog_turma_sales_to_migrate() s
     GROUP BY s.badge, COALESCE(s.starts_at, now()), s.ends_at
  LOOP
    INSERT INTO revalida_campaigns (name, badge_label, starts_at, ends_at, status, migrated_from_turmas)
    VALUES (COALESCE(g.badge, 'Promoção das turmas'), g.badge, g.starts_at, g.ends_at, 'published', true)
    RETURNING id INTO v_campaign;
    INSERT INTO revalida_campaign_products (campaign_id, product_id, promo_price_cents)
    SELECT v_campaign, s.product_id, s.promo_cents
      FROM catalog_turma_sales_to_migrate() s
     WHERE s.badge IS NOT DISTINCT FROM g.badge AND COALESCE(s.starts_at, g.starts_at) = g.starts_at AND s.ends_at = g.ends_at;
    v_campaigns := v_campaigns + 1;
  END LOOP;

  UPDATE site_settings SET value = 'produtos' WHERE key = 'catalog_source';

  -- THE CHECK: the same turmas on sale, each at the same price, now read from the catalog.
  SELECT string_agg(x.name || ' (turma ' || COALESCE(x.expected::text, 'fora de venda') || ' × produto ' || COALESCE(x.got::text, 'fora de venda') || ')', '; ')
    INTO v_bad
    FROM (
      SELECT c.name,
             (v_expected ->> c.id::text)::integer AS expected,
             CASE WHEN product_on_sale(p.id) THEN (SELECT o.price_cents FROM product_offer(p.id, now()) o) END AS got
        FROM cohorts c JOIN revalida_products p ON p.kind = 'revalida' AND p.first_cohort_id = c.id
       WHERE c.archived_at IS NULL
    ) x
   WHERE x.expected IS DISTINCT FROM x.got;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'CUTOVER_PRICE_MISMATCH %', v_bad; END IF;

  INSERT INTO admin_audit_log (actor_user_id, action, target_user_id, details)
  VALUES (p_actor, 'catalog_switch_to_products', NULL,
          jsonb_build_object('prices', v_expected, 'campaigns_migrated', v_campaigns));
  RETURN jsonb_build_object('source', 'produtos', 'prices', v_expected, 'campaigns_migrated', v_campaigns);
END $$;

CREATE OR REPLACE FUNCTION public.catalog_switch_to_turmas(p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_ended integer;
BEGIN
  PERFORM 1 FROM site_settings WHERE key = 'catalog_source' FOR UPDATE;
  IF catalog_source() = 'turmas' THEN RAISE EXCEPTION 'CUTOVER_ALREADY_TURMAS'; END IF;
  UPDATE revalida_campaigns SET status = 'ended' WHERE migrated_from_turmas AND status = 'published';
  GET DIAGNOSTICS v_ended = ROW_COUNT;
  UPDATE site_settings SET value = 'turmas' WHERE key = 'catalog_source';
  -- Each turma's own product back in step with its turma (the mirror only runs on a turma edit).
  UPDATE revalida_products p
     SET price_cents   = c.price_cents,
         status        = CASE WHEN c.is_for_sale AND c.price_cents IS NOT NULL THEN 'published'
                              WHEN p.status = 'published' THEN 'closed' ELSE p.status END,
         sale_ends_at  = c.sale_ends_at,
         display_order = COALESCE(c.display_order, 0),
         next_price_cents = NULL, next_price_at = NULL
    FROM cohorts c
   WHERE p.kind = 'revalida' AND c.id = p.first_cohort_id;
  INSERT INTO admin_audit_log (actor_user_id, action, target_user_id, details)
  VALUES (p_actor, 'catalog_switch_to_turmas', NULL, jsonb_build_object('migrated_campaigns_ended', v_ended));
  RETURN jsonb_build_object('source', 'turmas', 'migrated_campaigns_ended', v_ended);
END $$;

REVOKE ALL ON FUNCTION public.catalog_turma_sales_to_migrate() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_cutover_report() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_switch_to_products(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_switch_to_turmas(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_cutover_report() TO service_role;
GRANT EXECUTE ON FUNCTION public.catalog_switch_to_products(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.catalog_switch_to_turmas(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
