-- schema-patch-cohort-archive.sql
-- Turmas: historical links no longer block "Excluir" (Karina 2026-11-26, review of etapa 1).
--
-- Before: ANY linked record blocked the deletion (Revalida 2026.2: 3 orders, 16 leads, 3 coupons,
-- 1 notice — all history of an edition that already happened).
-- Now every link is one of two kinds:
--   blocking   — something still in force: open access, a pending passage, a pending order, a nota
--                still to issue, an unpaid commission, a Plus product, an active launch condition,
--                an active ambassador's access turma, turma on sale, default turma, or history on a
--                turma whose edition has not ended yet.
--   historical — records of an edition that ended: orders already settled, leads, coupons, notices,
--                tickets, ended memberships, ended launch conditions, terminated ambassadors.
-- "Excluir" (admin_delete_cohort):
--   blocking links            → refused, with the reasons;
--   no link at all            → the turma is deleted, as before;
--   only historical links     → the turma is ARCHIVED FOR GOOD: it leaves the operational register
--                               (inactive, not for sale, out of the regular list and every picker)
--                               and the row stays only so that the history keeps pointing at it.
-- NOT ONE historical record is changed: orders, notas, leads (their original choice), coupons,
-- notices and memberships stay exactly as they are.
--
-- ADDITIVE (one column, one constraint). Nothing is deleted or archived by this patch.
-- Rollback: schema-patch-cohort-archive-rollback.sql.

ALTER TABLE public.cohorts ADD COLUMN IF NOT EXISTS archived_at timestamptz;
COMMENT ON COLUMN public.cohorts.archived_at IS
  'Set when the turma was removed from the operational register but its history (orders, leads, coupons, notices) still points at it. An archived turma is always inactive and not for sale; it is listed only under "Turmas arquivadas".';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cohorts_archived_inactive') THEN
    ALTER TABLE public.cohorts ADD CONSTRAINT cohorts_archived_inactive
      CHECK (archived_at IS NULL OR (NOT active AND NOT is_for_sale));
  END IF;
END $$;

-- The return type gains a column, so the function is recreated.
DROP FUNCTION IF EXISTS public.cohort_delete_blockers(smallint);

-- One row per kind of link, how many records hold it, and whether it BLOCKS or is only HISTORY.
-- Empty result = nothing points at the turma.
CREATE FUNCTION public.cohort_delete_blockers(p_cohort_id smallint)
RETURNS TABLE (reason text, n bigint, kind text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v public.cohorts%ROWTYPE;
  v_ended boolean;
BEGIN
  SELECT * INTO v FROM public.cohorts WHERE id = p_cohort_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- The edition ended: the exam day passed AND the access period is over.
  v_ended := v.test_date < public.br_today() AND v.membership_ends_at <= now();

  RETURN QUERY
  WITH turma_orders AS (
    SELECT o.* FROM public.orders o
     WHERE o.cohort_id = p_cohort_id
        OR o.product_id IN (SELECT p.id FROM public.revalida_products p
                             WHERE p.first_cohort_id = p_cohort_id OR p.second_cohort_id = p_cohort_id)
  ),
  links AS (
    -- ── blocking ────────────────────────────────────────────────────────────
    SELECT 'for_sale'::text AS reason, count(*) AS n, 'blocking'::text AS kind
      FROM public.cohorts c WHERE c.id = p_cohort_id AND c.is_for_sale
    UNION ALL
    SELECT 'default_cohort', count(*), 'blocking' FROM public.site_settings s
     WHERE s.key = 'default_cohort_slug' AND s.value = v.slug
    UNION ALL
    SELECT 'memberships_open', count(*), 'blocking' FROM public.user_cohort_memberships m
     WHERE m.cohort_id = p_cohort_id
       AND public.membership_is_open(m.cohort_id, m.rollover_to_cohort_id, m.product_id)
    UNION ALL
    SELECT 'passages_incoming', count(*), 'blocking' FROM public.user_cohort_memberships m
     WHERE m.rollover_to_cohort_id = p_cohort_id
    UNION ALL
    SELECT 'orders_pending', count(*), 'blocking' FROM turma_orders o WHERE o.status = 'pending'
    UNION ALL
    SELECT 'nfse_pending', count(*), 'blocking' FROM turma_orders o
     WHERE o.status = 'paid' AND NOT o.internal_test AND o.amount_cents > 0 AND o.nfse_number IS NULL
    UNION ALL
    SELECT 'commissions_open', count(*), 'blocking' FROM public.commissions cm
     WHERE cm.status IN ('pendente', 'liberada', 'em_analise')
       AND cm.order_id IN (SELECT o.id FROM turma_orders o)
    UNION ALL
    SELECT 'plus_products', count(*), 'blocking' FROM public.revalida_products p
     WHERE p.kind = 'revalida_plus'
       AND (p.first_cohort_id = p_cohort_id OR p.second_cohort_id = p_cohort_id)
    UNION ALL
    SELECT 'promotions_active', count(*), 'blocking' FROM public.cohort_promotions cp
     WHERE cp.active AND (cp.cohort_id = p_cohort_id OR cp.rollover_to_cohort_id = p_cohort_id)
    UNION ALL
    SELECT 'ambassadors_active', count(*), 'blocking' FROM public.ambassadors a
     WHERE a.access_cohort_id = p_cohort_id AND a.status <> 'terminated'
    -- ── historical ──────────────────────────────────────────────────────────
    UNION ALL
    SELECT 'memberships_ended', count(*), 'historical' FROM public.user_cohort_memberships m
     WHERE (m.cohort_id = p_cohort_id
            AND NOT public.membership_is_open(m.cohort_id, m.rollover_to_cohort_id, m.product_id))
        OR m.rolled_over_from_cohort_id = p_cohort_id
    UNION ALL
    SELECT 'orders', count(*), 'historical' FROM turma_orders o WHERE o.status <> 'pending'
    UNION ALL
    SELECT 'leads', count(*), 'historical' FROM public.leads l
     WHERE l.target_cohort = v.slug OR l.previous_target_cohort = v.slug
    UNION ALL
    SELECT 'coupons', count(*), 'historical' FROM public.coupons c
     WHERE c.applies_to_cohort_slugs IS NOT NULL AND v.slug = ANY (c.applies_to_cohort_slugs)
    UNION ALL
    SELECT 'promotions_ended', count(*), 'historical' FROM public.cohort_promotions cp
     WHERE NOT cp.active AND (cp.cohort_id = p_cohort_id OR cp.rollover_to_cohort_id = p_cohort_id)
    UNION ALL
    SELECT 'ambassadors_ended', count(*), 'historical' FROM public.ambassadors a
     WHERE a.access_cohort_id = p_cohort_id AND a.status = 'terminated'
    UNION ALL
    SELECT 'announcements', count(*), 'historical' FROM public.announcements an WHERE an.cohort_id = p_cohort_id
    UNION ALL
    SELECT 'support_tickets', count(*), 'historical' FROM public.support_tickets st WHERE st.cohort_id = p_cohort_id
  ),
  found AS (SELECT l.reason, l.n, l.kind FROM links l WHERE l.n > 0)
  SELECT f.reason, f.n, f.kind FROM found f
  UNION ALL
  -- History on an edition that has not ended is not history yet.
  SELECT 'not_ended'::text, 1::bigint, 'blocking'::text
   WHERE NOT v_ended AND EXISTS (SELECT 1 FROM found f WHERE f.kind = 'historical');
END $$;
REVOKE ALL ON FUNCTION public.cohort_delete_blockers(smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cohort_delete_blockers(smallint) TO service_role;

-- "Excluir". The check and the action are one transaction (the turma row is locked first).
-- Returns {result: 'deleted' | 'archived', cohort: <the row as it was>, historical: [...]}.
CREATE OR REPLACE FUNCTION public.admin_delete_cohort(p_cohort_id smallint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row public.cohorts%ROWTYPE;
  v_blocking jsonb;
  v_historical jsonb;
BEGIN
  SELECT * INTO v_row FROM public.cohorts WHERE id = p_cohort_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COHORT_NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_row.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'COHORT_ALREADY_ARCHIVED' USING ERRCODE = 'restrict_violation';
  END IF;

  SELECT jsonb_agg(jsonb_build_object('reason', b.reason, 'n', b.n)) FILTER (WHERE b.kind = 'blocking'),
         jsonb_agg(jsonb_build_object('reason', b.reason, 'n', b.n)) FILTER (WHERE b.kind = 'historical')
    INTO v_blocking, v_historical
    FROM public.cohort_delete_blockers(p_cohort_id) b;

  IF v_blocking IS NOT NULL THEN
    RAISE EXCEPTION 'COHORT_HAS_DEPENDENCIES: %', v_blocking USING ERRCODE = 'restrict_violation';
  END IF;

  IF v_historical IS NOT NULL THEN
    -- History points at the turma: the row stays, out of the operational register. Nothing else moves.
    UPDATE public.cohorts
       SET archived_at = now(), active = false, is_for_sale = false
     WHERE id = p_cohort_id;
    RETURN jsonb_build_object('result', 'archived', 'cohort', to_jsonb(v_row), 'historical', v_historical);
  END IF;

  DELETE FROM public.cohort_module_access WHERE cohort_id = p_cohort_id;
  DELETE FROM public.revalida_products WHERE kind = 'revalida' AND first_cohort_id = p_cohort_id;
  DELETE FROM public.cohorts WHERE id = p_cohort_id;
  RETURN jsonb_build_object('result', 'deleted', 'cohort', to_jsonb(v_row));
END $$;
REVOKE ALL ON FUNCTION public.admin_delete_cohort(smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_cohort(smallint) TO service_role;

-- Brings an archived turma back to the regular list — INACTIVE and not for sale; activating it or
-- putting it on sale stays a separate, deliberate step.
CREATE OR REPLACE FUNCTION public.admin_restore_cohort(p_cohort_id smallint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row public.cohorts%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.cohorts WHERE id = p_cohort_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COHORT_NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_row.archived_at IS NULL THEN
    RAISE EXCEPTION 'COHORT_NOT_ARCHIVED' USING ERRCODE = 'restrict_violation';
  END IF;
  UPDATE public.cohorts SET archived_at = NULL WHERE id = p_cohort_id;
  RETURN to_jsonb(v_row);
END $$;
REVOKE ALL ON FUNCTION public.admin_restore_cohort(smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_restore_cohort(smallint) TO service_role;

NOTIFY pgrst, 'reload schema';
