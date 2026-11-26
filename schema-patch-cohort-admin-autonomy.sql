-- schema-patch-cohort-admin-autonomy.sql
-- Revalida Plus, etapa 1 (Karina 2026-11-25): a turma created in the admin must work everywhere
-- without a code change. Three things lived in code and move to the database here:
--
--   1. the DEFAULT turma (funnels, e-mails, the "next turma" link) — site_settings.default_cohort_slug;
--   2. the "quando" text the funnels show beside a turma ("início de 2027") — cohorts.funnel_when_label;
--   3. the coupon the funnels OFFER (welcome / recovery / undecided) — three site_settings keys.
--      A code is offered for a turma only when the coupon itself is active and valid for that turma
--      (coupons.applies_to_cohort_slugs), so a new turma is never mailed a code checkout would refuse.
--
-- And the safe deletion of a turma: cohort_delete_blockers() lists every reason a turma cannot be
-- deleted; admin_delete_cohort() deletes only when that list is empty. Nothing here deletes anything.
--
-- ADDITIVE. The seeded values are exactly what the code had, so behaviour does not change on apply.
-- Rollback: schema-patch-cohort-admin-autonomy-rollback.sql.

-- ── 1. "quando" text per turma ──────────────────────────────────────────────
ALTER TABLE public.cohorts ADD COLUMN IF NOT EXISTS funnel_when_label text;
COMMENT ON COLUMN public.cohorts.funnel_when_label IS
  'Short text the free funnels and their e-mails show for when this turma''s exam is ("início de 2027"). NULL = derived from the exam date: the full date when confirmed, otherwise only the semester and year (never a month — INEP has not announced it).';

UPDATE public.cohorts SET funnel_when_label = v.label
FROM (VALUES
  ('revalida-2026-2', '13 de setembro'),
  ('revalida-2027-1', 'início de 2027'),
  ('revalida-20272',  'setembro de 2027')
) AS v(slug, label)
WHERE cohorts.slug = v.slug AND cohorts.funnel_when_label IS NULL;

-- ── 2. settings ─────────────────────────────────────────────────────────────
INSERT INTO public.site_settings (key, value) VALUES
  ('default_cohort_slug',          'revalida-2027-1'),
  ('funnel_welcome_coupon_code',   'BEMVINDO10'),
  ('funnel_recovery_coupon_code',  'BEMVINDO10'),
  ('funnel_undecided_coupon_code', 'FLASH5')
ON CONFLICT (key) DO NOTHING;

-- The default turma, for the database's own defaults. Falls back to the soonest active turma on
-- sale, then to the soonest active one, so it never returns a slug that does not exist.
CREATE OR REPLACE FUNCTION public.default_cohort_slug()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT c.slug FROM public.cohorts c
       JOIN public.site_settings s ON s.key = 'default_cohort_slug' AND s.value = c.slug
      WHERE c.active),
    (SELECT c.slug FROM public.cohorts c
      WHERE c.active AND c.is_for_sale AND c.test_date >= CURRENT_DATE
      ORDER BY c.test_date, c.id LIMIT 1),
    (SELECT c.slug FROM public.cohorts c WHERE c.active ORDER BY c.test_date DESC, c.id LIMIT 1)
  );
$$;
REVOKE ALL ON FUNCTION public.default_cohort_slug() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.default_cohort_slug() TO service_role;

ALTER TABLE public.leads ALTER COLUMN target_cohort SET DEFAULT public.default_cohort_slug();

-- ── 3. why a turma cannot be deleted ────────────────────────────────────────
-- One row per reason, with how many records hold it. Empty result = nothing depends on the turma.
-- The turma's own individual product and its module unlock dates are NOT reasons: they are part of
-- the turma and go with it.
CREATE OR REPLACE FUNCTION public.cohort_delete_blockers(p_cohort_id smallint)
RETURNS TABLE (reason text, n bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_slug text;
BEGIN
  SELECT slug INTO v_slug FROM public.cohorts WHERE id = p_cohort_id;
  IF v_slug IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT x.reason, x.n FROM (
    SELECT 'memberships'::text AS reason, count(*) AS n FROM public.user_cohort_memberships m
     WHERE m.cohort_id = p_cohort_id
        OR m.rollover_to_cohort_id = p_cohort_id
        OR m.rolled_over_from_cohort_id = p_cohort_id
    UNION ALL
    SELECT 'orders', count(*) FROM public.orders o
     WHERE o.cohort_id = p_cohort_id
        OR o.product_id IN (SELECT p.id FROM public.revalida_products p
                             WHERE p.first_cohort_id = p_cohort_id OR p.second_cohort_id = p_cohort_id)
    UNION ALL
    SELECT 'plus_products', count(*) FROM public.revalida_products p
     WHERE p.kind = 'revalida_plus'
       AND (p.first_cohort_id = p_cohort_id OR p.second_cohort_id = p_cohort_id)
    UNION ALL
    SELECT 'leads', count(*) FROM public.leads l
     WHERE l.target_cohort = v_slug OR l.previous_target_cohort = v_slug
    UNION ALL
    SELECT 'coupons', count(*) FROM public.coupons c
     WHERE c.applies_to_cohort_slugs IS NOT NULL AND v_slug = ANY (c.applies_to_cohort_slugs)
    UNION ALL
    SELECT 'promotions', count(*) FROM public.cohort_promotions cp
     WHERE cp.cohort_id = p_cohort_id OR cp.rollover_to_cohort_id = p_cohort_id
    UNION ALL
    SELECT 'ambassadors', count(*) FROM public.ambassadors a WHERE a.access_cohort_id = p_cohort_id
    UNION ALL
    SELECT 'announcements', count(*) FROM public.announcements an WHERE an.cohort_id = p_cohort_id
    UNION ALL
    SELECT 'support_tickets', count(*) FROM public.support_tickets st WHERE st.cohort_id = p_cohort_id
    UNION ALL
    SELECT 'default_cohort', count(*) FROM public.site_settings s
     WHERE s.key = 'default_cohort_slug' AND s.value = v_slug
    UNION ALL
    SELECT 'for_sale', count(*) FROM public.cohorts c WHERE c.id = p_cohort_id AND c.is_for_sale
  ) x
  WHERE x.n > 0;
END $$;
REVOKE ALL ON FUNCTION public.cohort_delete_blockers(smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cohort_delete_blockers(smallint) TO service_role;

-- Deletes the turma ONLY when nothing depends on it; the check and the delete are one transaction
-- (the turma row is locked first, so nothing can attach to it in between). Returns the turma as it
-- was, for the audit log.
CREATE OR REPLACE FUNCTION public.admin_delete_cohort(p_cohort_id smallint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row public.cohorts%ROWTYPE;
  v_blockers jsonb;
BEGIN
  SELECT * INTO v_row FROM public.cohorts WHERE id = p_cohort_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COHORT_NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;

  SELECT jsonb_agg(jsonb_build_object('reason', b.reason, 'n', b.n))
    INTO v_blockers
    FROM public.cohort_delete_blockers(p_cohort_id) b;
  IF v_blockers IS NOT NULL THEN
    RAISE EXCEPTION 'COHORT_HAS_DEPENDENCIES: %', v_blockers USING ERRCODE = 'restrict_violation';
  END IF;

  DELETE FROM public.cohort_module_access WHERE cohort_id = p_cohort_id;
  DELETE FROM public.revalida_products WHERE kind = 'revalida' AND first_cohort_id = p_cohort_id;
  DELETE FROM public.cohorts WHERE id = p_cohort_id;

  RETURN to_jsonb(v_row);
END $$;
REVOKE ALL ON FUNCTION public.admin_delete_cohort(smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_cohort(smallint) TO service_role;

-- ── 4. sales-page FAQ: the turmas on sale are named from the database ────────
-- The answer keeps Karina's sentence; only the two turma names become the {turmas} placeholder,
-- which the page fills with the turmas on sale at that moment (today: "Revalida 2027.1 e 2027.2",
-- so the visible text is identical).
UPDATE public.site_content
   SET value = replace(value, 'Revalida 2027.1 e 2027.2', '{turmas}')
 WHERE key = 'faq.4.a' AND value LIKE '%Revalida 2027.1 e 2027.2%';

NOTIFY pgrst, 'reload schema';
