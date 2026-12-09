-- schema-patch-60d-etapa8-decisoes-rollback.sql — undoes schema-patch-60d-etapa8-decisoes.sql.
-- Restores, word for word, the bodies the Etapa 1 / 2 / 3 / 7 patches gave the nine replaced functions (generated from
-- those files), then drops the two triggers, the six new functions and the two §4 columns of revalida_products (a
-- product whose sale was suspended by §4 stays not authorized: suspending sales never re-opens them). Releases recorded by the Etapa 8 trigger
-- (module_access_releases.reason = 'exam_date_unconfirmed') are KEPT: a student whose MedHelp 60D was already open keeps it.
-- After this rollback the Etapa 7 rule is back: a 'medhelp_60d' enrollment ends on cohorts.test_date whatever
-- date_confirmed says, and the opening follows the unlock date alone.

BEGIN;
SET LOCAL lock_timeout = '3s';

DROP TRIGGER IF EXISTS cohorts_medhelp60_exam_unconfirmed_trg ON public.cohorts;
DROP TRIGGER IF EXISTS cohorts_medhelp60_reconfirmed_clear_trg ON public.cohorts;

-- medhelp60_membership_is_open: as in schema-patch-60d-etapa1-acesso.sql
CREATE OR REPLACE FUNCTION public.medhelp60_membership_is_open(p_cohort_id smallint, p_extended_until date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.cohorts c
     WHERE c.id = p_cohort_id
       AND public.br_today() <= GREATEST(c.test_date, p_extended_until)
  );
$$;
REVOKE ALL ON FUNCTION public.medhelp60_membership_is_open(smallint, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_membership_is_open(smallint, date) TO service_role;

-- record_module_releases_on_unlock_move: as in schema-patch-60d-etapa1-acesso.sql
CREATE OR REPLACE FUNCTION public.record_module_releases_on_unlock_move()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.unlock_date <= public.br_today() AND NEW.unlock_date > public.br_today() THEN
    INSERT INTO public.module_access_releases (user_id, cohort_id, content_module_id, released_on)
    SELECT m.user_id, NEW.cohort_id, NEW.content_module_id, OLD.unlock_date
      FROM public.user_cohort_memberships m
     WHERE m.cohort_id = NEW.cohort_id AND m.access_level = 'medhelp_60d'
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.record_module_releases_on_unlock_move() FROM PUBLIC, anon, authenticated;

-- user_has_module_access: as in schema-patch-60d-etapa7-upgrade.sql
CREATE OR REPLACE FUNCTION public.user_has_module_access(mod_id smallint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM user_cohort_memberships ucm
    JOIN cohort_module_access a ON a.cohort_id = ucm.cohort_id
                               AND a.content_module_id = mod_id
    WHERE ucm.user_id = auth.uid()
      AND (
        (ucm.access_level = 'completo'
          AND membership_is_open(ucm.cohort_id, ucm.rollover_to_cohort_id, ucm.product_id)
          AND (a.unlock_date <= br_today()
               OR EXISTS (SELECT 1 FROM module_access_releases r
                           WHERE r.user_id = ucm.user_id AND r.cohort_id = ucm.cohort_id AND r.content_module_id = mod_id)))
        OR (ucm.access_level = 'medhelp_60d'
          AND mod_id = medhelp60_module_id()
          AND medhelp60_membership_is_open(ucm.cohort_id, ucm.access_extended_until)
          AND (a.unlock_date <= br_today()
               OR EXISTS (SELECT 1 FROM module_access_releases r
                           WHERE r.user_id = ucm.user_id AND r.cohort_id = ucm.cohort_id AND r.content_module_id = mod_id)))
      )
  )
$$;

-- viewer_access: as in schema-patch-60d-etapa7-upgrade.sql
CREATE OR REPLACE FUNCTION public.viewer_access()
RETURNS TABLE (
  cohort_id smallint,
  access_level text,
  is_open boolean,
  access_ends_on date,
  medhelp60_unlock_date date,
  medhelp60_open boolean,
  rolled_over_from_cohort_id smallint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT m.cohort_id,
         m.access_level,
         membership_level_is_open(m.access_level, m.cohort_id, m.rollover_to_cohort_id, m.product_id, m.access_extended_until),
         CASE m.access_level
           WHEN 'medhelp_60d' THEN GREATEST(c.test_date, m.access_extended_until)
           ELSE (c.membership_ends_at AT TIME ZONE 'America/Sao_Paulo')::date
         END,
         a.unlock_date,
         a.unlock_date IS NOT NULL AND (
           a.unlock_date <= br_today()
           OR EXISTS (SELECT 1 FROM module_access_releases r
                       WHERE r.user_id = m.user_id AND r.cohort_id = m.cohort_id AND r.content_module_id = a.content_module_id)
         ),
         m.rolled_over_from_cohort_id
    FROM user_cohort_memberships m
    JOIN cohorts c ON c.id = m.cohort_id
    LEFT JOIN cohort_module_access a ON a.cohort_id = m.cohort_id AND a.content_module_id = medhelp60_module_id()
   WHERE m.user_id = auth.uid()
     AND m.access_level IS NOT NULL
$$;

-- viewer_medhelp60_can_open_page: as in schema-patch-60d-etapa2-permissoes.sql
CREATE OR REPLACE FUNCTION public.viewer_medhelp60_can_open_page(p_page_id bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.medhelp60_page_in_scope(p_page_id)
     AND EXISTS (
       SELECT 1
         FROM public.user_cohort_memberships ucm
         JOIN public.cohort_module_access a
           ON a.cohort_id = ucm.cohort_id AND a.content_module_id = public.medhelp60_module_id()
        WHERE ucm.user_id = auth.uid()
          AND ucm.access_level = 'medhelp_60d'
          AND public.medhelp60_membership_is_open(ucm.cohort_id, ucm.access_extended_until)
          AND (
                a.unlock_date <= public.br_today()
             OR EXISTS (SELECT 1 FROM public.module_access_releases r
                         WHERE r.user_id = ucm.user_id AND r.cohort_id = ucm.cohort_id
                           AND r.content_module_id = a.content_module_id)
          )
     );
$$;
REVOKE ALL ON FUNCTION public.viewer_medhelp60_can_open_page(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.viewer_medhelp60_can_open_page(bigint) TO authenticated, service_role;

-- medhelp60_enrollment_phase: as in schema-patch-60d-etapa7-upgrade.sql
CREATE OR REPLACE FUNCTION public.medhelp60_enrollment_phase(p_user_id uuid, p_cohort_id smallint, p_extended_until date)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
           WHEN NOT public.medhelp60_membership_is_open(p_cohort_id, p_extended_until) THEN 'ended'
           WHEN (a.unlock_date IS NOT NULL AND a.unlock_date <= public.br_today())
                OR EXISTS (SELECT 1 FROM public.module_access_releases r
                            WHERE r.user_id = p_user_id AND r.cohort_id = p_cohort_id
                              AND r.content_module_id = public.medhelp60_module_id()) THEN 'during_access'
           ELSE 'before_opening'
         END
    FROM public.cohorts c
    LEFT JOIN public.cohort_module_access a ON a.cohort_id = c.id AND a.content_module_id = public.medhelp60_module_id()
   WHERE c.id = p_cohort_id;
$$;
REVOKE ALL ON FUNCTION public.medhelp60_enrollment_phase(uuid, smallint, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_enrollment_phase(uuid, smallint, date) TO service_role;

-- admin_upgrade_medhelp60_to_completo: as in schema-patch-60d-etapa7-upgrade.sql
CREATE OR REPLACE FUNCTION public.admin_upgrade_medhelp60_to_completo(
  p_user_id          uuid,
  p_cohort_id        smallint,
  p_actor            uuid,
  p_reason           text,
  p_upgrade_order_id uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  m record;
  ord record;
  uo record;
  v_phase text;
  v_releases jsonb;
  v_id bigint;
  v_reason text := btrim(COALESCE(p_reason, ''));
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_actor AND role = 'super_admin') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(v_reason) < 3 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO m FROM public.user_cohort_memberships
   WHERE user_id = p_user_id AND cohort_id = p_cohort_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'no_data_found';
  END IF;
  IF EXISTS (SELECT 1 FROM public.medhelp60_upgrades u
              WHERE u.user_id = p_user_id AND u.cohort_id = p_cohort_id AND u.status = 'active') THEN
    RAISE EXCEPTION 'ALREADY_UPGRADED' USING ERRCODE = 'check_violation';
  END IF;
  IF m.access_level IS DISTINCT FROM 'medhelp_60d' THEN
    RAISE EXCEPTION 'NOT_A_MEDHELP60_ENROLLMENT' USING ERRCODE = 'check_violation';
  END IF;
  IF m.rollover_to_cohort_id IS NOT NULL THEN
    RAISE EXCEPTION 'HAS_PASSAGE' USING ERRCODE = 'check_violation';
  END IF;

  -- The 60D enrollment must stand on a paid MedHelp 60D order of this edition: the refund rules follow it.
  SELECT o.id, o.status, o.product_id INTO ord
    FROM public.orders o JOIN public.revalida_products p ON p.id = o.product_id AND p.kind = 'medhelp_60d'
   WHERE o.id = m.source_order_id AND o.user_id = p_user_id AND o.cohort_id = p_cohort_id;
  IF NOT FOUND OR ord.status <> 'paid' THEN
    RAISE EXCEPTION 'ORIGIN_ORDER_NOT_PAID' USING ERRCODE = 'check_violation';
  END IF;

  v_phase := public.medhelp60_enrollment_phase(p_user_id, p_cohort_id, m.access_extended_until);
  IF v_phase IS NULL OR v_phase = 'ended' THEN
    RAISE EXCEPTION 'MEDHELP60_ENROLLMENT_ENDED' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cohorts c WHERE c.id = p_cohort_id AND c.membership_ends_at > now()) THEN
    RAISE EXCEPTION 'EDITION_ENDED' USING ERRCODE = 'check_violation';
  END IF;

  -- One student, one enrollment: no other enrollment in force (open, or with a passage programmed).
  IF EXISTS (SELECT 1 FROM public.user_cohort_memberships x
              WHERE x.user_id = p_user_id AND x.cohort_id <> p_cohort_id
                AND (x.rollover_to_cohort_id IS NOT NULL
                     OR public.membership_level_is_open(x.access_level, x.cohort_id, x.rollover_to_cohort_id, x.product_id, x.access_extended_until))) THEN
    RAISE EXCEPTION 'OTHER_ENROLLMENT_IN_FORCE' USING ERRCODE = 'check_violation';
  END IF;

  -- Optional: an order of the student's own, already paid, for this edition, that pays for the upgrade. It is only
  -- LINKED (never written). No such order can be created today (no financial rule exists).
  IF p_upgrade_order_id IS NOT NULL THEN
    SELECT o.id, o.status, o.user_id, o.cohort_id, p.kind INTO uo
      FROM public.orders o LEFT JOIN public.revalida_products p ON p.id = o.product_id
     WHERE o.id = p_upgrade_order_id;
    IF NOT FOUND OR uo.user_id IS DISTINCT FROM p_user_id OR uo.cohort_id IS DISTINCT FROM p_cohort_id
       OR uo.status <> 'paid' OR uo.id = ord.id OR uo.kind IS NOT DISTINCT FROM 'medhelp_60d' THEN
      RAISE EXCEPTION 'UPGRADE_ORDER_INVALID' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM public.medhelp60_upgrades u WHERE u.upgrade_order_id = p_upgrade_order_id)
       OR EXISTS (SELECT 1 FROM public.user_cohort_memberships x WHERE x.source_order_id = p_upgrade_order_id) THEN
      RAISE EXCEPTION 'UPGRADE_ORDER_IN_USE' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('content_module_id', r.content_module_id, 'released_on', r.released_on,
                                               'recorded_at', r.recorded_at, 'reason', r.reason)
                            ORDER BY r.content_module_id), '[]'::jsonb)
    INTO v_releases
    FROM public.module_access_releases r WHERE r.user_id = p_user_id AND r.cohort_id = p_cohort_id;

  INSERT INTO public.medhelp60_upgrades (user_id, cohort_id, origin_order_id, origin_product_id, upgrade_order_id,
                                         phase_at_upgrade, reason, performed_by, membership_before)
  VALUES (p_user_id, p_cohort_id, ord.id, ord.product_id, p_upgrade_order_id, v_phase, v_reason, p_actor,
          jsonb_build_object('row', to_jsonb(m), 'releases', v_releases))
  RETURNING id INTO v_id;

  -- The same row: the trigger sees the active upgrade and keeps 'completo'. Product and order stay as contracted.
  UPDATE public.user_cohort_memberships SET access_level = 'completo'
   WHERE user_id = p_user_id AND cohort_id = p_cohort_id;

  INSERT INTO public.admin_audit_log (actor_user_id, action, target_user_id, details)
  VALUES (p_actor, 'membership_upgrade_medhelp60', p_user_id, jsonb_build_object(
    'upgrade_id', v_id, 'cohort_id', p_cohort_id, 'phase', v_phase, 'reason', v_reason,
    'origin_order_id', ord.id, 'origin_product_id', ord.product_id, 'upgrade_order_id', p_upgrade_order_id,
    'before', jsonb_build_object('access_level', m.access_level, 'product_id', m.product_id, 'source_order_id', m.source_order_id),
    'after', jsonb_build_object('access_level', 'completo', 'product_id', m.product_id, 'source_order_id', m.source_order_id)));

  RETURN jsonb_build_object('upgrade_id', v_id, 'user_id', p_user_id, 'cohort_id', p_cohort_id, 'phase', v_phase,
                            'origin_order_id', ord.id, 'upgrade_order_id', p_upgrade_order_id);
END $$;
REVOKE ALL ON FUNCTION public.admin_upgrade_medhelp60_to_completo(uuid, smallint, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upgrade_medhelp60_to_completo(uuid, smallint, uuid, text, uuid) TO service_role;

-- medhelp60_product_sellable: as in schema-patch-60d-etapa3-catalogo.sql
CREATE OR REPLACE FUNCTION public.medhelp60_product_sellable(p_product_id smallint, p_at timestamptz DEFAULT now())
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((
    SELECT p.kind = 'medhelp_60d' AND p.sales_authorized AND public.medhelp60_commercial_switch_on()
           AND public.product_on_sale(p.id, p_at)
      FROM public.revalida_products p WHERE p.id = p_product_id), false)
$$;
REVOKE ALL ON FUNCTION public.medhelp60_product_sellable(smallint, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_product_sellable(smallint, timestamptz) TO service_role;

-- revalida_products_medhelp60_guard: as in schema-patch-60d-etapa3-catalogo.sql
CREATE OR REPLACE FUNCTION public.revalida_products_medhelp60_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.kind = 'medhelp_60d') <> (NEW.kind = 'medhelp_60d') THEN
    RAISE EXCEPTION 'MEDHELP60_KIND_CHANGE: a product does not become or stop being MedHelp 60D' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind <> 'medhelp_60d' THEN RETURN NEW; END IF;
  -- Sem preço riscado e sem percentual (Karina 2026-12-08).
  NEW.show_struck_price := false;
  NEW.show_discount_percent := false;
  IF TG_OP = 'INSERT' THEN
    -- Born without commercial authorization, whatever the writer sent.
    NEW.sales_authorized := false;
    NEW.sales_authorized_at := NULL;
  ELSIF NEW.sales_authorized IS DISTINCT FROM OLD.sales_authorized THEN
    -- A signed-in caller must be super_admin; the server (service role, no auth.uid()) checks the role itself.
    IF auth.uid() IS NOT NULL AND public.current_user_role() IS DISTINCT FROM 'super_admin' THEN
      RAISE EXCEPTION 'MEDHELP60_SALES_AUTH_ROLE: only a super_admin authorizes or suspends MedHelp 60D sales' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.sales_authorized AND OLD.sales_authorized_at IS NULL THEN NEW.sales_authorized_at := now(); END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.revalida_products_medhelp60_guard() FROM PUBLIC, anon, authenticated;

-- §4 columns (a product suspended automatically stays not authorized; only the reason goes).
ALTER TABLE public.revalida_products DROP CONSTRAINT IF EXISTS revalida_products_sales_suspended_reason_check;
ALTER TABLE public.revalida_products DROP COLUMN IF EXISTS sales_suspended_reason, DROP COLUMN IF EXISTS sales_suspended_at;

DROP FUNCTION IF EXISTS public.medhelp60_without_official_exam_date();
DROP FUNCTION IF EXISTS public.medhelp60_sales_suspended_no_official_date();
DROP FUNCTION IF EXISTS public.medhelp60_independente_row(uuid, smallint, text);
DROP FUNCTION IF EXISTS public.record_releases_on_exam_unconfirmed();
DROP FUNCTION IF EXISTS public.medhelp60_clear_reconfirmed_mark();
DROP FUNCTION IF EXISTS public.medhelp60_module_open(uuid, smallint);

DO $$ BEGIN
  IF to_regprocedure('public.medhelp60_module_open(uuid,smallint)') IS NOT NULL
     OR to_regprocedure('public.medhelp60_independente_row(uuid,smallint,text)') IS NOT NULL
     OR to_regprocedure('public.medhelp60_sales_suspended_no_official_date()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'revalida_products' AND column_name = 'sales_suspended_reason')
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgname IN ('cohorts_medhelp60_exam_unconfirmed_trg', 'cohorts_medhelp60_reconfirmed_clear_trg')) THEN
    RAISE EXCEPTION 'Etapa 8 rollback incomplete';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
