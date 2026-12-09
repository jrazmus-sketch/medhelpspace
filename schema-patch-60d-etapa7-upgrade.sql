-- schema-patch-60d-etapa7-upgrade.sql — MedHelp 60D independente, Etapa 7 (Arquitetura do upgrade).
-- Karina 2026-12-08 (msg 1a257feaadad4330, §6, §8, §12): authorized in the TEST ENVIRONMENT only. Requires the Etapa 1
-- and Etapa 3 patches (access_level, the medhelp_60d product kind, revoke_membership_for_order with its 60D branch).
--
-- WHAT IT IS: the architecture that lets an administrator turn a MedHelp 60D independente enrollment into the full
-- preparation (completo) of the SAME edition, with NO financial rule: no price, no discount, no credit of the amount
-- paid, no public option, no charge. Nothing here creates, changes or reads a price.
--
--   1. medhelp60_upgrades — one record per upgrade: the student, the edition, the 60D order and product it came from,
--      who did it, when and why, the enrollment as it was (to undo it exactly), and an OPTIONAL paid order of its own
--      (for the future financial rules; none can be created today). Written ONLY by the functions below. Closed, never
--      deleted: 'undone' (administrative undo) or 'revoked' (refund / chargeback / enrollment removed).
--   2. The enrollment is the SAME row (user_id, cohort_id): same account, same edition, so every record keyed to the
--      student — cronograma ticks (medhelp60_checks of the edition's cycle), lesson completions, simulado attempts,
--      MemoreCards and Fórmula progress, the spaced review (review_schedule), study availability (study_plans) — is
--      untouched and keeps counting. Only access_level changes ('medhelp_60d' → 'completo'); the row keeps the 60D
--      product and the 60D order it was bought with. No order is ever written or changed by an upgrade.
--   3. ucm_derive_access_level: an ACTIVE upgrade is the only thing that can make a row born of a 60D order
--      'completo'. Without it the Etapa 3 rule stands (a 60D order is always medhelp_60d).
--   4. revoke_membership_for_order: each order takes away only what IT paid for —
--        a. the upgrade's own order refunded/charged back → back to the 60D enrollment while its 60D order is still
--           paid (same row, every record kept), otherwise the enrollment is removed;
--        b. the 60D order refunded/charged back → another paid order of the same 60D product keeps everything (Etapa 3
--           rule); else a paid upgrade order keeps the full preparation; else the enrollment is removed and the
--           upgrade closed. A row of another edition, an administrative grant or another order is never touched.
--      Every other order follows the unchanged body.
--   5. admin_upgrade_membership_to_plus refuses an enrollment that came from a MedHelp 60D order (otherwise a 60D row
--      would get a passage and be moved to another edition by apply_promotion_rollovers). Plus rows: unchanged.
--   6. A deleted enrollment (admin removal, member deletion) closes its active upgrade, so an old upgrade can never
--      apply to a later enrollment of the same edition.
--   7. Every upgrade, undo and closure is written to admin_audit_log in the SAME transaction (the panel's history).
--   8. A never-re-lock release survives the upgrade (Karina 2026-12-08, decision 4): a student whose MedHelp 60D was
--      open when the exam was postponed keeps it open after becoming 'completo'. ucm_drop_module_releases no longer
--      drops releases on a level change (only with the enrollment or a change of turma), and the 'completo' branch of
--      user_has_module_access / viewer_access honours a recorded release. Releases are recorded only for
--      'medhelp_60d' rows, so a regular full-preparation student has none and is unchanged.
--
-- Who: super_admin only (checked here AND in the Server Action). billing_admin is NOT allowed (default; Karina decides).
-- ADDITIVE: one table, five functions, one trigger; six functions replaced (restored exactly by the rollback).
-- Rollback: schema-patch-60d-etapa7-upgrade-rollback.sql (refuses once an upgrade was ever recorded).

BEGIN;
SET LOCAL lock_timeout = '3s';

-- ── 1. the record ────────────────────────────────────────────────────────────
-- No FK to cohorts (keeps every cohort:cohorts(*) embed unambiguous) and none to auth.users (a deleted member's
-- history stays, like admin_audit_log). Orders are never deleted, so the order FKs are plain.
CREATE TABLE IF NOT EXISTS public.medhelp60_upgrades (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             uuid        NOT NULL,
  cohort_id           smallint    NOT NULL,
  origin_order_id     uuid        NOT NULL REFERENCES public.orders(id),
  origin_product_id   smallint    NOT NULL,
  upgrade_order_id    uuid        REFERENCES public.orders(id),
  from_access_level   text        NOT NULL DEFAULT 'medhelp_60d' CHECK (from_access_level = 'medhelp_60d'),
  to_access_level     text        NOT NULL DEFAULT 'completo' CHECK (to_access_level = 'completo'),
  phase_at_upgrade    text        NOT NULL CHECK (phase_at_upgrade IN ('before_opening', 'during_access')),
  reason              text        NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  performed_by        uuid        NOT NULL,
  performed_at        timestamptz NOT NULL DEFAULT now(),
  membership_before   jsonb       NOT NULL,
  status              text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'undone', 'revoked')),
  closed_at           timestamptz,
  closed_by           uuid,
  closed_reason       text        CHECK (closed_reason IN ('admin_undo', 'origin_order_revoked', 'upgrade_order_revoked', 'membership_removed')),
  closed_note         text,
  closed_by_order_id  uuid,
  CONSTRAINT medhelp60_upgrades_closed_shape CHECK ((status = 'active') = (closed_at IS NULL AND closed_reason IS NULL)),
  CONSTRAINT medhelp60_upgrades_two_orders CHECK (upgrade_order_id IS DISTINCT FROM origin_order_id)
);
-- One active upgrade per enrollment; an order pays for one upgrade at most.
CREATE UNIQUE INDEX IF NOT EXISTS medhelp60_upgrades_one_active
  ON public.medhelp60_upgrades (user_id, cohort_id) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS medhelp60_upgrades_upgrade_order_once
  ON public.medhelp60_upgrades (upgrade_order_id) WHERE upgrade_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS medhelp60_upgrades_origin_order ON public.medhelp60_upgrades (origin_order_id);

-- Server only: RLS on, no policy, no grant to the browser roles. The service role (the admin screen) may only READ:
-- every write goes through the SECURITY DEFINER functions below.
ALTER TABLE public.medhelp60_upgrades ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.medhelp60_upgrades FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.medhelp60_upgrades TO service_role;

-- History is closed, never rewritten: an upgrade only goes from 'active' to closed, and nothing that says what was
-- done, to whom, from which order, by whom and why can change afterwards.
CREATE OR REPLACE FUNCTION public.medhelp60_upgrades_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.status <> 'active' THEN
    RAISE EXCEPTION 'MEDHELP60_UPGRADE_CLOSED: a closed upgrade is history and is not changed' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.user_id, NEW.cohort_id, NEW.origin_order_id, NEW.origin_product_id, NEW.upgrade_order_id, NEW.phase_at_upgrade,
      NEW.reason, NEW.performed_by, NEW.performed_at, NEW.membership_before)
     IS DISTINCT FROM
     (OLD.user_id, OLD.cohort_id, OLD.origin_order_id, OLD.origin_product_id, OLD.upgrade_order_id, OLD.phase_at_upgrade,
      OLD.reason, OLD.performed_by, OLD.performed_at, OLD.membership_before) THEN
    RAISE EXCEPTION 'MEDHELP60_UPGRADE_IMMUTABLE: only the closing of an upgrade is written' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.medhelp60_upgrades_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS medhelp60_upgrades_guard_trg ON public.medhelp60_upgrades;
CREATE TRIGGER medhelp60_upgrades_guard_trg BEFORE UPDATE ON public.medhelp60_upgrades
  FOR EACH ROW EXECUTE FUNCTION public.medhelp60_upgrades_guard();

-- ── 2. where a 60D enrollment stands today ──────────────────────────────────
-- 'before_opening' (enrolled, the MedHelp 60D not open yet), 'during_access' (open, or released and never re-locked),
-- 'ended' (past the exam day / the administrative extension). The same rules as medhelp60_membership_is_open and
-- user_has_module_access.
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

-- ── 3. an active upgrade is the only way a 60D-order row is 'completo' ──────
-- The Etapa 3 body, with ONE added check at the top. Everything below it is unchanged.
CREATE OR REPLACE FUNCTION public.ucm_derive_access_level()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  o record;
BEGIN
  -- Etapa 7: an enrollment upgraded by an administrator (medhelp60_upgrades, status 'active') is the full
  -- preparation, whatever product or order it carries; undone or revoked, the rules below apply again.
  IF EXISTS (SELECT 1 FROM public.medhelp60_upgrades u
              WHERE u.user_id = NEW.user_id AND u.cohort_id = NEW.cohort_id AND u.status = 'active') THEN
    NEW.access_level := 'completo';
    RETURN NEW;
  END IF;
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

-- ── 4. back to the 60D enrollment (undo, or the upgrade's own order refunded) ─
-- Internal. The upgrade must already be closed. The row goes back to the 60D order that still pays for it (the
-- trigger derives 'medhelp_60d' and the 60D product from it) and the never-re-lock releases it had before the upgrade
-- are put back (ucm_drop_module_releases drops them on every level change).
CREATE OR REPLACE FUNCTION public.medhelp60_upgrade_back_to_60d(p_upgrade_id bigint, p_order_id uuid)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  u record;
  v_n int;
BEGIN
  SELECT * INTO u FROM public.medhelp60_upgrades WHERE id = p_upgrade_id;
  IF NOT FOUND OR u.status = 'active' THEN
    RAISE EXCEPTION 'MEDHELP60_UPGRADE_NOT_CLOSED' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.user_cohort_memberships m
     SET source_order_id = p_order_id, access_level = 'medhelp_60d'
   WHERE m.user_id = u.user_id AND m.cohort_id = u.cohort_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO public.module_access_releases (user_id, cohort_id, content_module_id, released_on, recorded_at, reason)
  SELECT u.user_id, u.cohort_id, (r ->> 'content_module_id')::smallint, (r ->> 'released_on')::date,
         (r ->> 'recorded_at')::timestamptz, r ->> 'reason'
    FROM jsonb_array_elements(COALESCE(u.membership_before -> 'releases', '[]'::jsonb)) r
   WHERE v_n > 0
  ON CONFLICT DO NOTHING;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.medhelp60_upgrade_back_to_60d(bigint, uuid) FROM PUBLIC, anon, authenticated;

-- ── 5. the administrative upgrade ───────────────────────────────────────────
-- Refusals (raised with the code in the message; the Server Action maps them):
--   FORBIDDEN, REASON_REQUIRED, NOT_FOUND, ALREADY_UPGRADED, NOT_A_MEDHELP60_ENROLLMENT, HAS_PASSAGE,
--   ORIGIN_ORDER_NOT_PAID, MEDHELP60_ENROLLMENT_ENDED, EDITION_ENDED, OTHER_ENROLLMENT_IN_FORCE,
--   UPGRADE_ORDER_INVALID, UPGRADE_ORDER_IN_USE.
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

-- ── 6. the administrative undo ──────────────────────────────────────────────
-- Back to the MedHelp 60D independente enrollment, the same row, every record kept. Refused when no paid 60D order
-- stands behind the row any more (then it is a refund matter, not an undo): NO_ACTIVE_UPGRADE, ORIGIN_ORDER_NOT_PAID.
CREATE OR REPLACE FUNCTION public.admin_undo_medhelp60_upgrade(
  p_user_id   uuid,
  p_cohort_id smallint,
  p_actor     uuid,
  p_reason    text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  u record;
  m record;
  x record;
  v_reason text := btrim(COALESCE(p_reason, ''));
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_actor AND role = 'super_admin') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(v_reason) < 3 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO u FROM public.medhelp60_upgrades
   WHERE user_id = p_user_id AND cohort_id = p_cohort_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NO_ACTIVE_UPGRADE' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO m FROM public.user_cohort_memberships WHERE user_id = p_user_id AND cohort_id = p_cohort_id FOR UPDATE;
  SELECT y.id INTO x
    FROM public.orders y
   WHERE y.id = m.source_order_id AND y.status = 'paid' AND y.product_id = u.origin_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORIGIN_ORDER_NOT_PAID' USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.medhelp60_upgrades
     SET status = 'undone', closed_at = now(), closed_by = p_actor, closed_reason = 'admin_undo', closed_note = v_reason
   WHERE id = u.id;
  PERFORM public.medhelp60_upgrade_back_to_60d(u.id, x.id);

  INSERT INTO public.admin_audit_log (actor_user_id, action, target_user_id, details)
  VALUES (p_actor, 'membership_upgrade_medhelp60_undone', p_user_id, jsonb_build_object(
    'upgrade_id', u.id, 'cohort_id', p_cohort_id, 'reason', v_reason, 'source_order_id', x.id,
    'before', jsonb_build_object('access_level', 'completo'), 'after', jsonb_build_object('access_level', 'medhelp_60d')));

  RETURN jsonb_build_object('upgrade_id', u.id, 'user_id', p_user_id, 'cohort_id', p_cohort_id, 'source_order_id', x.id);
END $$;
REVOKE ALL ON FUNCTION public.admin_undo_medhelp60_upgrade(uuid, smallint, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_undo_medhelp60_upgrade(uuid, smallint, uuid, text) TO service_role;

-- ── 7. refunds and chargebacks: each order takes away only what it paid for ──
-- The Etapa 3 body with two additions: (a) the upgrade's own order, before everything; (b) in the 60D branch, an
-- active upgrade (kept by its own paid order, or closed with the enrollment). Every other order: unchanged.
CREATE OR REPLACE FUNCTION public.revoke_membership_for_order(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  o record;
  x record;
  u record;
  v_target smallint;
  v_removed int := 0;
  v_n int;
BEGIN
  SELECT id, user_id, cohort_id, promotion_id, product_id INTO o FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('result', 'order_not_found', 'removed', 0);
  END IF;

  -- (a) Etapa 7: the order that paid for an upgrade. It takes away the full preparation only: while a paid MedHelp 60D
  -- order of the edition still stands, the student goes back to that enrollment (same row, every record kept).
  SELECT * INTO u FROM public.medhelp60_upgrades WHERE upgrade_order_id = o.id FOR UPDATE;
  IF FOUND THEN
    IF u.status <> 'active' THEN
      RETURN jsonb_build_object('result', 'upgrade_already_closed', 'removed', 0, 'upgrade_id', u.id);
    END IF;
    SELECT y.id INTO x
      FROM public.orders y
     WHERE y.user_id = u.user_id AND y.cohort_id = u.cohort_id AND y.product_id = u.origin_product_id
       AND y.status = 'paid' AND y.id <> o.id
     ORDER BY (y.id = u.origin_order_id) DESC, y.created_at DESC
     LIMIT 1;
    UPDATE public.medhelp60_upgrades
       SET status = 'revoked', closed_at = now(), closed_reason = 'upgrade_order_revoked', closed_by_order_id = o.id
     WHERE id = u.id;
    -- target_user_id is NULL when the account was deleted (its orders stay refundable: Karina 2026-12-09 §8); the id
    -- stays in details.
    INSERT INTO public.admin_audit_log (actor_user_id, action, target_user_id, details)
    VALUES (NULL, 'membership_upgrade_medhelp60_closed', (SELECT au.id FROM auth.users au WHERE au.id = u.user_id), jsonb_build_object(
      'user_id', u.user_id, 'upgrade_id', u.id, 'cohort_id', u.cohort_id, 'closed_reason', 'upgrade_order_revoked', 'order_id', o.id,
      'back_to_medhelp60_by_order_id', x.id));
    IF x.id IS NOT NULL THEN
      v_n := public.medhelp60_upgrade_back_to_60d(u.id, x.id);
      RETURN jsonb_build_object('result', 'downgraded', 'removed', 0, 'kept_rows', v_n, 'kept_by_order_id', x.id, 'upgrade_id', u.id);
    END IF;
    DELETE FROM public.user_cohort_memberships m WHERE m.user_id = u.user_id AND m.cohort_id = u.cohort_id;
    GET DIAGNOSTICS v_removed = ROW_COUNT;
    RETURN jsonb_build_object('result', 'revoked', 'removed', v_removed, 'upgrade_id', u.id);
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
    -- (b) Etapa 7: the enrollment this order created was upgraded.
    SELECT up.* INTO u
      FROM public.medhelp60_upgrades up
      JOIN public.user_cohort_memberships m ON m.user_id = up.user_id AND m.cohort_id = up.cohort_id AND m.source_order_id = o.id
     WHERE up.user_id = o.user_id AND up.cohort_id = o.cohort_id AND up.status = 'active'
     FOR UPDATE OF up;
    IF FOUND THEN
      -- The upgrade has its own paid order: the full preparation was paid for by it and stays (the 60D right this
      -- order paid for is part of it). The row is handed to that order.
      IF u.upgrade_order_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM public.orders y WHERE y.id = u.upgrade_order_id AND y.status = 'paid') THEN
        UPDATE public.user_cohort_memberships m SET source_order_id = u.upgrade_order_id
         WHERE m.user_id = o.user_id AND m.source_order_id = o.id;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        RETURN jsonb_build_object('result', 'kept', 'removed', 0, 'kept_rows', v_n, 'kept_by_order_id', u.upgrade_order_id, 'upgrade_id', u.id);
      END IF;
      -- Otherwise the upgrade stood on this order alone: it is closed with the enrollment.
      UPDATE public.medhelp60_upgrades
         SET status = 'revoked', closed_at = now(), closed_reason = 'origin_order_revoked', closed_by_order_id = o.id
       WHERE id = u.id;
      INSERT INTO public.admin_audit_log (actor_user_id, action, target_user_id, details)
      VALUES (NULL, 'membership_upgrade_medhelp60_closed', (SELECT au.id FROM auth.users au WHERE au.id = u.user_id), jsonb_build_object(
        'user_id', u.user_id, 'upgrade_id', u.id, 'cohort_id', u.cohort_id, 'closed_reason', 'origin_order_revoked', 'order_id', o.id));
    END IF;
    DELETE FROM public.user_cohort_memberships m WHERE m.user_id = o.user_id AND m.source_order_id = o.id;
    GET DIAGNOSTICS v_removed = ROW_COUNT;
    IF u.id IS NOT NULL THEN
      RETURN jsonb_build_object('result', 'revoked', 'removed', v_removed, 'upgrade_id', u.id);
    END IF;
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

-- ── 8. Revalida Plus upgrade: never on an enrollment born of a 60D order ────
-- The schema-patch-revalida-plus-passage.sql body with ONE added refusal (MEDHELP60_ENROLLMENT). A Plus upgrade of
-- an ordinary enrollment is exactly as before.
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
  -- Etapa 7: a MedHelp 60D independente enrollment (upgraded or not) is not turned into a Revalida Plus here.
  IF m.access_level = 'medhelp_60d'
     OR EXISTS (SELECT 1 FROM public.revalida_products q WHERE q.id = m.product_id AND q.kind = 'medhelp_60d') THEN
    RAISE EXCEPTION 'MEDHELP60_ENROLLMENT' USING ERRCODE = 'check_violation';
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

-- ── 9. an enrollment that goes away (or changes edition) closes its upgrade ──
CREATE OR REPLACE FUNCTION public.ucm_close_medhelp60_upgrade()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.cohort_id IS DISTINCT FROM OLD.cohort_id OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    UPDATE public.medhelp60_upgrades
       SET status = 'revoked', closed_at = now(), closed_reason = 'membership_removed'
     WHERE user_id = OLD.user_id AND cohort_id = OLD.cohort_id AND status = 'active';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.ucm_close_medhelp60_upgrade() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS ucm_close_medhelp60_upgrade_trg ON public.user_cohort_memberships;
CREATE TRIGGER ucm_close_medhelp60_upgrade_trg
  AFTER DELETE OR UPDATE OF cohort_id, user_id ON public.user_cohort_memberships
  FOR EACH ROW EXECUTE FUNCTION public.ucm_close_medhelp60_upgrade();

-- ── 8. a release survives the upgrade ────────────────────────────────────────
-- As in schema-patch-60d-etapa1-acesso.sql, without the level change in the delete condition.
CREATE OR REPLACE FUNCTION public.ucm_drop_module_releases()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.cohort_id IS DISTINCT FROM OLD.cohort_id THEN
    DELETE FROM public.module_access_releases r WHERE r.user_id = OLD.user_id AND r.cohort_id = OLD.cohort_id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.ucm_drop_module_releases() FROM PUBLIC, anon, authenticated;

-- As in Etapa 1, plus a recorded release in the 'completo' branch (only an upgraded 60D enrollment can have one).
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

-- As in Etapa 1, with the release honoured for every level.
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

-- ── checks ───────────────────────────────────────────────────────────────────
DO $$ BEGIN
  IF to_regclass('public.medhelp60_upgrades') IS NULL
     OR to_regprocedure('public.admin_upgrade_medhelp60_to_completo(uuid,smallint,uuid,text,uuid)') IS NULL
     OR to_regprocedure('public.admin_undo_medhelp60_upgrade(uuid,smallint,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'Etapa 7 patch incomplete';
  END IF;
  IF has_function_privilege('authenticated', 'public.admin_upgrade_medhelp60_to_completo(uuid,smallint,uuid,text,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.admin_undo_medhelp60_upgrade(uuid,smallint,uuid,text)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'public.medhelp60_upgrades', 'SELECT')
     OR has_table_privilege('service_role', 'public.medhelp60_upgrades', 'INSERT')
     OR has_table_privilege('service_role', 'public.medhelp60_upgrades', 'UPDATE')
     OR has_table_privilege('service_role', 'public.medhelp60_upgrades', 'DELETE') THEN
    RAISE EXCEPTION 'Etapa 7: the upgrade functions / table must be server only';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
