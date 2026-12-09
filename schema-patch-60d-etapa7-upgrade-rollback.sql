-- schema-patch-60d-etapa7-upgrade-rollback.sql — undoes schema-patch-60d-etapa7-upgrade.sql exactly.
--
-- REFUSED once an upgrade was ever recorded (any row of medhelp60_upgrades, active or closed): the upgraded students'
-- full preparation, the undo path and the refund rules per order depend on it, and the records are the panel's
-- history. After the first upgrade a technical reversal is NOT this file: it is the post-sale reversal procedure
-- (docs/project-record/meu-plano-and-medhelp-60d.md) — stop new upgrades (the screen is super_admin only; nobody
-- runs it), keep the table, its records and every enrollment as they are, and revert application code only to a
-- version that still contains Etapas 1, 2, 3 and 7.
--
-- Before any upgrade exists it restores, word for word, ucm_derive_access_level() and revoke_membership_for_order()
-- as in schema-patch-60d-etapa3-catalogo.sql, ucm_drop_module_releases(), user_has_module_access() and viewer_access()
-- as in schema-patch-60d-etapa1-acesso.sql, and admin_upgrade_membership_to_plus() as in
-- schema-patch-revalida-plus-passage.sql, and drops the table, the trigger and the functions the patch added.

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$ BEGIN
  IF to_regclass('public.medhelp60_upgrades') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.medhelp60_upgrades) THEN
    RAISE EXCEPTION 'ROLLBACK_REFUSED: MedHelp 60D upgrades were recorded — use the post-sale reversal procedure, not this file';
  END IF;
END $$;

DROP TRIGGER IF EXISTS ucm_close_medhelp60_upgrade_trg ON public.user_cohort_memberships;
DROP FUNCTION IF EXISTS public.ucm_close_medhelp60_upgrade();

-- ── restored as in schema-patch-60d-etapa3-catalogo.sql ─────────────────────
CREATE OR REPLACE FUNCTION public.ucm_derive_access_level()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  o record;
BEGIN
  IF NEW.source_order_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.source_order_id IS DISTINCT FROM OLD.source_order_id
          OR NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.access_level IS DISTINCT FROM OLD.access_level) THEN
    SELECT ord.product_id, COALESCE(ord.product_snapshot -> 'product' ->> 'kind', ord.product_snapshot ->> 'kind') AS snap_kind, p.kind AS product_kind INTO o
      FROM public.orders ord LEFT JOIN public.revalida_products p ON p.id = ord.product_id
     WHERE ord.id = NEW.source_order_id;
    IF FOUND AND o.product_kind = 'medhelp_60d' THEN
      NEW.product_id := o.product_id;
      NEW.access_level := 'medhelp_60d';
      RETURN NEW;
    ELSIF FOUND AND o.product_kind IS NULL AND o.snap_kind = 'medhelp_60d' THEN
      NEW.access_level := NULL;
      RETURN NEW;
    END IF;
  END IF;
  IF NEW.product_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.access_level IS DISTINCT FROM OLD.access_level) THEN
    NEW.access_level := public.access_level_for_product(NEW.product_id);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ucm_derive_access_level() FROM PUBLIC, anon, authenticated;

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

  IF EXISTS (SELECT 1 FROM public.revalida_products p WHERE p.id = o.product_id AND p.kind = 'medhelp_60d') THEN
    SELECT y.id INTO x
      FROM public.orders y
     WHERE y.user_id = o.user_id AND y.cohort_id = o.cohort_id AND y.product_id = o.product_id
       AND y.status = 'paid' AND y.id <> o.id
     ORDER BY y.created_at DESC
     LIMIT 1;
    IF FOUND THEN
      UPDATE public.user_cohort_memberships m SET source_order_id = x.id
       WHERE m.user_id = o.user_id AND m.source_order_id = o.id;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      RETURN jsonb_build_object('result', 'kept', 'removed', 0, 'kept_rows', v_n, 'kept_by_order_id', x.id);
    END IF;
    DELETE FROM public.user_cohort_memberships m WHERE m.user_id = o.user_id AND m.source_order_id = o.id;
    GET DIAGNOSTICS v_removed = ROW_COUNT;
    RETURN jsonb_build_object('result', 'revoked', 'removed', v_removed);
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

-- ── restored as in schema-patch-60d-etapa1-acesso.sql ───────────────────────
CREATE OR REPLACE FUNCTION public.ucm_drop_module_releases()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.cohort_id IS DISTINCT FROM OLD.cohort_id OR NEW.access_level IS DISTINCT FROM OLD.access_level THEN
    DELETE FROM public.module_access_releases r WHERE r.user_id = OLD.user_id AND r.cohort_id = OLD.cohort_id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.ucm_drop_module_releases() FROM PUBLIC, anon, authenticated;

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
          AND a.unlock_date <= br_today())
        OR (ucm.access_level = 'medhelp_60d'
          AND mod_id = medhelp60_module_id()
          AND medhelp60_membership_is_open(ucm.cohort_id, ucm.access_extended_until)
          AND (a.unlock_date <= br_today()
               OR EXISTS (SELECT 1 FROM module_access_releases r
                           WHERE r.user_id = ucm.user_id AND r.cohort_id = ucm.cohort_id AND r.content_module_id = mod_id)))
      )
  )
$$;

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
           OR (m.access_level = 'medhelp_60d' AND EXISTS (SELECT 1 FROM module_access_releases r
                       WHERE r.user_id = m.user_id AND r.cohort_id = m.cohort_id AND r.content_module_id = a.content_module_id))
         ),
         m.rolled_over_from_cohort_id
    FROM user_cohort_memberships m
    JOIN cohorts c ON c.id = m.cohort_id
    LEFT JOIN cohort_module_access a ON a.cohort_id = m.cohort_id AND a.content_module_id = medhelp60_module_id()
   WHERE m.user_id = auth.uid()
     AND m.access_level IS NOT NULL
$$;

-- ── restored as in schema-patch-revalida-plus-passage.sql ───────────────────
CREATE OR REPLACE FUNCTION public.admin_upgrade_membership_to_plus(p_user_id uuid, p_plus_product_id smallint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  p record;
  m record;
BEGIN
  SELECT id, kind, first_cohort_id, second_cohort_id INTO p
    FROM public.revalida_products WHERE id = p_plus_product_id;
  IF NOT FOUND OR p.kind <> 'revalida_plus' THEN
    RAISE EXCEPTION 'NOT_A_PLUS_PRODUCT' USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO m FROM public.user_cohort_memberships
   WHERE user_id = p_user_id AND cohort_id = p.first_cohort_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_IN_FIRST_EDITION' USING ERRCODE = 'check_violation';
  END IF;
  IF m.rollover_to_cohort_id IS NOT NULL THEN
    RAISE EXCEPTION 'ALREADY_HAS_PASSAGE' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.user_cohort_memberships x
              WHERE x.user_id = p_user_id AND x.cohort_id = p.second_cohort_id) THEN
    RAISE EXCEPTION 'ALREADY_IN_SECOND_EDITION' USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.user_cohort_memberships
     SET product_id = p.id, rollover_to_cohort_id = p.second_cohort_id
   WHERE user_id = p_user_id AND cohort_id = p.first_cohort_id;

  RETURN jsonb_build_object(
    'user_id', p_user_id,
    'product_id', p.id,
    'previous_product_id', m.product_id,
    'first_cohort_id', p.first_cohort_id,
    'second_cohort_id', p.second_cohort_id
  );
END $$;
REVOKE ALL ON FUNCTION public.admin_upgrade_membership_to_plus(uuid, smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upgrade_membership_to_plus(uuid, smallint) TO service_role;

-- ── what the patch added ────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.admin_undo_medhelp60_upgrade(uuid, smallint, uuid, text);
DROP FUNCTION IF EXISTS public.admin_upgrade_medhelp60_to_completo(uuid, smallint, uuid, text, uuid);
DROP FUNCTION IF EXISTS public.medhelp60_upgrade_back_to_60d(bigint, uuid);
DROP FUNCTION IF EXISTS public.medhelp60_enrollment_phase(uuid, smallint, date);
DROP TABLE IF EXISTS public.medhelp60_upgrades;
DROP FUNCTION IF EXISTS public.medhelp60_upgrades_guard();

DO $$ BEGIN
  IF to_regclass('public.medhelp60_upgrades') IS NOT NULL
     OR to_regprocedure('public.admin_upgrade_medhelp60_to_completo(uuid,smallint,uuid,text,uuid)') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ucm_close_medhelp60_upgrade_trg') THEN
    RAISE EXCEPTION 'Etapa 7 rollback incomplete';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
