-- schema-patch-cohort-archive-rollback.sql
-- Undoes schema-patch-cohort-archive.sql: the deletion check and "Excluir" go back to the etapa 1
-- bodies (any link blocks), the restore function and the archive column are dropped.
-- Run with the code reverted first. REFUSES to run while any turma is archived: restore it first
-- (admin_restore_cohort), otherwise an archived turma would reappear as an ordinary inactive one.

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.cohorts WHERE archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'A turma is archived: restore it before rolling back';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.admin_restore_cohort(smallint);
DROP FUNCTION IF EXISTS public.cohort_delete_blockers(smallint);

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

ALTER TABLE public.cohorts DROP CONSTRAINT IF EXISTS cohorts_archived_inactive;
ALTER TABLE public.cohorts DROP COLUMN IF EXISTS archived_at;

NOTIFY pgrst, 'reload schema';
