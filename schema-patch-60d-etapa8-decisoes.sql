-- schema-patch-60d-etapa8-decisoes.sql — MedHelp 60D independente: Karina's decisions after the final audit.
-- Karina 2026-12-09 04:15Z (msg 1a25903f45fa196f, §1 and §13): authorized in the TEST ENVIRONMENT only. Requires the
-- Etapa 1, 2, 3, 6 and 7 patches. Applies to the MedHelp 60D independente ONLY: the full preparation (regular turmas,
-- Revalida Plus) is not read or changed by anything below — its branch of every replaced function is kept word for word.
--
--   1. Decision 1 — an exam postponed WITHOUT a new official date (the administrator unticks "data confirmada"):
--      a. students whose MedHelp 60D had already opened keep it open: when cohorts.date_confirmed goes true → false, the
--         'medhelp_60d' enrollments whose opening had arrived get a recorded release (reason 'exam_date_unconfirmed'),
--         like the Etapa 1 release when an arrived opening moves into the future;
--      b. while the date is not official, a 'medhelp_60d' enrollment does not end on the old day: the end follows the
--         official date once it is set again (the exam day inclusive, or the administrative extension if later);
--      c. a student still waiting is NOT opened on the old forecast: the MedHelp 60D opens for a 'medhelp_60d'
--         enrollment only with a recorded release, or when the exam date is official AND its opening day has arrived;
--         and the Etapa 1 "an arrived opening moves into the future" release is no longer given while the date is not
--         official, nor when it becomes official again (the old forecast opening had not opened anything);
--      d. viewer_access() prints no end day while the date is not official (the end warnings never use a stale day);
--      e. the admin alert medhelp60_without_official_exam_date() lists the editions in that situation.
--   2. Decision 4 — the order linked as the upgrade's payment must be identified as the FULL preparation of the same
--      edition: a Revalida Plus order is refused (UPGRADE_ORDER_PLUS); an order whose product cannot be identified as
--      the full preparation (no product and no snapshot saying so) is refused (UPGRADE_ORDER_UNIDENTIFIED). On
--      production on 09/12 every order carries a product, so no real order changes status.
--   (Decision 3 — the end warnings — is application code: lib/medhelp60/emails-server.ts.)
--   3. Pergunta 1 (Karina 2026-12-09 msg 1a25bc53b8659812, SIM) — the releases of 1a and 1c' are also recorded for a
--      student upgraded from the 60D independente (a 'completo' row with an ACTIVE upgrade), under the same conditions,
--      so a later postponement never re-locks what was already legitimately released. Regular turmas and Revalida Plus:
--      unchanged.
--   4. Section 4 (same message) — no new MedHelp 60D sale while the edition's exam date is not official: the date is
--      required by medhelp60_product_sellable (the orders guard), and unticking it withdraws the product's commercial
--      authorization (resuming needs a super_admin, with Karina's authorization). Rights, orders and campaigns: unchanged.
--
-- Replaced functions: medhelp60_membership_is_open, record_module_releases_on_unlock_move, user_has_module_access,
-- viewer_access, viewer_medhelp60_can_open_page, medhelp60_enrollment_phase, admin_upgrade_medhelp60_to_completo,
-- medhelp60_product_sellable, revalida_products_medhelp60_guard. New: medhelp60_module_open,
-- medhelp60_without_official_exam_date, record_releases_on_exam_unconfirmed, medhelp60_clear_reconfirmed_mark + their
-- two triggers on cohorts; medhelp60_independente_row, medhelp60_sales_suspended_no_official_date; the columns
-- revalida_products.sales_suspended_reason / sales_suspended_at (a brief ACCESS EXCLUSIVE lock on revalida_products, as
-- Etapa 3 takes; none on cohorts).
-- Rollback: schema-patch-60d-etapa8-decisoes-rollback.sql (restores the Etapa 1/2/3/7 bodies exactly; releases recorded
-- by this patch are kept, so nobody loses an access already opened; a sale suspended by §4 stays suspended).

BEGIN;
SET LOCAL lock_timeout = '3s';

-- ── 3. Pergunta 1 (Karina 2026-12-09, msg 1a25bc53b8659812): students who came from the 60D independente ─
-- "A realização do upgrade não deverá retirar direitos anteriormente adquiridos." A row is "from the MedHelp 60D
-- independente" when it is 'medhelp_60d', or 'completo' through an ACTIVE upgrade (medhelp60_upgrades). Only those rows
-- get a never-re-lock release, and only under the SAME conditions as a 'medhelp_60d' row (official date and opening day
-- reached; or the official date unticked after the opening): nobody is released early. A regular full-preparation or
-- Revalida Plus row has no active upgrade, so it is never recorded and its rule is unchanged (Karina: "Não está
-- autorizada a alteração geral das regras de bloqueio do MedHelp 60D dos alunos regulares ou do Revalida Plus").
-- The release lives with the enrollment row: the upgrade undone (back to the 60D order), the upgrade's order refunded
-- (back to the 60D order) or the 60D order refunded while the upgrade's own paid order stands (row handed to it) keep
-- it; when no paid order stands behind the row the row is removed and its releases with it (ucm_drop_module_releases).
CREATE OR REPLACE FUNCTION public.medhelp60_independente_row(p_user_id uuid, p_cohort_id smallint, p_access_level text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_access_level = 'medhelp_60d'
      OR (p_access_level = 'completo'
          AND EXISTS (SELECT 1 FROM public.medhelp60_upgrades u
                       WHERE u.user_id = p_user_id AND u.cohort_id = p_cohort_id AND u.status = 'active'));
$$;
REVOKE ALL ON FUNCTION public.medhelp60_independente_row(uuid, smallint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_independente_row(uuid, smallint, text) TO service_role;

-- ── 1c. the MedHelp 60D of a 'medhelp_60d' enrollment is open ────────────────
CREATE OR REPLACE FUNCTION public.medhelp60_module_open(p_user_id uuid, p_cohort_id smallint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.module_access_releases r
                  WHERE r.user_id = p_user_id AND r.cohort_id = p_cohort_id
                    AND r.content_module_id = public.medhelp60_module_id())
      OR EXISTS (SELECT 1 FROM public.cohorts c
                   JOIN public.cohort_module_access a
                     ON a.cohort_id = c.id AND a.content_module_id = public.medhelp60_module_id()
                  WHERE c.id = p_cohort_id
                    AND c.date_confirmed IS TRUE
                    AND a.unlock_date <= public.br_today());
$$;
REVOKE ALL ON FUNCTION public.medhelp60_module_open(uuid, smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_module_open(uuid, smallint) TO service_role;

-- ── 1b. the end of a 'medhelp_60d' enrollment ────────────────────────────────
-- Official date: from the purchase through the exam day (inclusive) or the extension. No official date: no end yet.
CREATE OR REPLACE FUNCTION public.medhelp60_membership_is_open(p_cohort_id smallint, p_extended_until date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.cohorts c
     WHERE c.id = p_cohort_id
       AND (c.date_confirmed IS NOT TRUE
            OR public.br_today() <= GREATEST(c.test_date, p_extended_until))
  );
$$;
REVOKE ALL ON FUNCTION public.medhelp60_membership_is_open(smallint, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_membership_is_open(smallint, date) TO service_role;

-- ── 1a. the date stops being official → already-opened students are recorded ─
-- Also marks, for the rest of the statement, an edition whose date BECOMES official again: the unlock-move trigger
-- below must not treat the old forecast opening of such an edition as an opening that had arrived.
CREATE OR REPLACE FUNCTION public.record_releases_on_exam_unconfirmed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.date_confirmed IS TRUE AND NEW.date_confirmed IS NOT TRUE THEN
    INSERT INTO public.module_access_releases (user_id, cohort_id, content_module_id, released_on, reason)
    SELECT m.user_id, NEW.id, a.content_module_id, a.unlock_date, 'exam_date_unconfirmed'
      FROM public.user_cohort_memberships m
      JOIN public.cohort_module_access a
        ON a.cohort_id = NEW.id AND a.content_module_id = public.medhelp60_module_id()
     WHERE m.cohort_id = NEW.id AND public.medhelp60_independente_row(m.user_id, m.cohort_id, m.access_level)
       AND a.unlock_date <= public.br_today()
    ON CONFLICT DO NOTHING;
    -- §4: new MedHelp 60D sales of this edition stop. The product's commercial authorization is withdrawn (it does not
    -- come back by itself when the date is official again: resuming needs a super_admin, with Karina's authorization).
    PERFORM set_config('medhelp60.auto_suspend', 'on', true);
    WITH s AS (
      UPDATE public.revalida_products p
         SET sales_authorized = false, sales_suspended_reason = 'exam_date_unconfirmed', sales_suspended_at = now()
       WHERE p.kind = 'medhelp_60d' AND p.first_cohort_id = NEW.id AND p.sales_authorized
      RETURNING p.id, p.slug
    )
    INSERT INTO public.admin_audit_log (actor_user_id, action, target_user_id, details)
    SELECT NULL, 'medhelp60_sales_auto_suspend', NULL,
           jsonb_build_object('product_id', s.id, 'slug', s.slug, 'cohort_id', NEW.id, 'reason', 'exam_date_unconfirmed')
      FROM s;
    PERFORM set_config('medhelp60.auto_suspend', '', true);
  ELSIF OLD.date_confirmed IS NOT TRUE AND NEW.date_confirmed IS TRUE THEN
    PERFORM set_config('medhelp60.reconfirmed_cohorts',
                       concat_ws(',', NULLIF(current_setting('medhelp60.reconfirmed_cohorts', true), ''), NEW.id::text), true);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.record_releases_on_exam_unconfirmed() FROM PUBLIC, anon, authenticated;

-- Named so it fires BEFORE cohorts_sync_unlock_dates (same statement, alphabetical order): it reads the opening day as it
-- was, and sets the mark before the sync moves the opening. If the sync moved the opening first, the unlock-move trigger
-- records the same students anyway (ON CONFLICT DO NOTHING).
-- Created only when missing: DROP TRIGGER would take an ACCESS EXCLUSIVE lock on cohorts, which the public pages read;
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE, which does not block reads. A re-run keeps the trigger (its function is
-- replaced above).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.cohorts'::regclass AND tgname = 'cohorts_medhelp60_exam_unconfirmed_trg') THEN
    CREATE TRIGGER cohorts_medhelp60_exam_unconfirmed_trg
      AFTER UPDATE OF date_confirmed ON public.cohorts
      FOR EACH ROW EXECUTE FUNCTION public.record_releases_on_exam_unconfirmed();
  END IF;
END $$;

-- The mark lives for one statement on cohorts only.
CREATE OR REPLACE FUNCTION public.medhelp60_clear_reconfirmed_mark()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('medhelp60.reconfirmed_cohorts', '', true);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.medhelp60_clear_reconfirmed_mark() FROM PUBLIC, anon, authenticated;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.cohorts'::regclass AND tgname = 'cohorts_medhelp60_reconfirmed_clear_trg') THEN
    CREATE TRIGGER cohorts_medhelp60_reconfirmed_clear_trg
      AFTER UPDATE ON public.cohorts
      FOR EACH STATEMENT EXECUTE FUNCTION public.medhelp60_clear_reconfirmed_mark();
  END IF;
END $$;

-- ── 1c'. an opening that moves into the future (the Etapa 1 trigger body, two conditions added) ─
-- Etapa 1 recorded every 'medhelp_60d' enrollment when an opening that had ARRIVED moved into the future. With decision 1
-- an arrived forecast opening does not open anything while the date is not official, so it is recorded only when the
-- exam date is official and is not becoming official in this same statement. Students already open when the date
-- stopped being official were recorded by 1a.
CREATE OR REPLACE FUNCTION public.record_module_releases_on_unlock_move()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.unlock_date <= public.br_today() AND NEW.unlock_date > public.br_today()
     AND EXISTS (SELECT 1 FROM public.cohorts c WHERE c.id = NEW.cohort_id AND c.date_confirmed IS TRUE)
     AND NOT (NEW.cohort_id::text = ANY (string_to_array(COALESCE(current_setting('medhelp60.reconfirmed_cohorts', true), ''), ','))) THEN
    INSERT INTO public.module_access_releases (user_id, cohort_id, content_module_id, released_on)
    SELECT m.user_id, NEW.cohort_id, NEW.content_module_id, OLD.unlock_date
      FROM public.user_cohort_memberships m
     WHERE m.cohort_id = NEW.cohort_id AND public.medhelp60_independente_row(m.user_id, m.cohort_id, m.access_level)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.record_module_releases_on_unlock_move() FROM PUBLIC, anon, authenticated;

-- ── access rule: the Etapa 7 body, the 'medhelp_60d' branch reads medhelp60_module_open ─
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
          AND medhelp60_module_open(ucm.user_id, ucm.cohort_id))
      )
  )
$$;

-- ── 1d. viewer_access: the Etapa 7 body; for 'medhelp_60d' no end day without an official date ─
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
           WHEN 'medhelp_60d' THEN CASE WHEN c.date_confirmed IS TRUE THEN GREATEST(c.test_date, m.access_extended_until) END
           ELSE (c.membership_ends_at AT TIME ZONE 'America/Sao_Paulo')::date
         END,
         a.unlock_date,
         CASE m.access_level
           WHEN 'medhelp_60d' THEN medhelp60_module_open(m.user_id, m.cohort_id)
           ELSE a.unlock_date IS NOT NULL AND (
             a.unlock_date <= br_today()
             OR EXISTS (SELECT 1 FROM module_access_releases r
                         WHERE r.user_id = m.user_id AND r.cohort_id = m.cohort_id AND r.content_module_id = a.content_module_id)
           )
         END,
         m.rolled_over_from_cohort_id
    FROM user_cohort_memberships m
    JOIN cohorts c ON c.id = m.cohort_id
    LEFT JOIN cohort_module_access a ON a.cohort_id = m.cohort_id AND a.content_module_id = medhelp60_module_id()
   WHERE m.user_id = auth.uid()
     AND m.access_level IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.viewer_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.viewer_access() TO authenticated, service_role;

-- ── the page gate of the scope: the Etapa 2 body, the opening read from medhelp60_module_open ─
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
          AND public.medhelp60_module_open(ucm.user_id, ucm.cohort_id)
     );
$$;
REVOKE ALL ON FUNCTION public.viewer_medhelp60_can_open_page(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.viewer_medhelp60_can_open_page(bigint) TO authenticated, service_role;

-- ── the phase used by the upgrade: the Etapa 7 body, the same opening rule ──
CREATE OR REPLACE FUNCTION public.medhelp60_enrollment_phase(p_user_id uuid, p_cohort_id smallint, p_extended_until date)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
           WHEN NOT public.medhelp60_membership_is_open(p_cohort_id, p_extended_until) THEN 'ended'
           WHEN public.medhelp60_module_open(p_user_id, p_cohort_id) THEN 'during_access'
           ELSE 'before_opening'
         END
    FROM public.cohorts c
   WHERE c.id = p_cohort_id;
$$;
REVOKE ALL ON FUNCTION public.medhelp60_enrollment_phase(uuid, smallint, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_enrollment_phase(uuid, smallint, date) TO service_role;

-- ── 1e. the admin alert ──────────────────────────────────────────────────────
-- Editions whose exam date is not official and that hold MedHelp 60D independente enrollments: 'released' = access kept
-- open with no end day; 'waiting' = bought, MedHelp 60D not open yet.
CREATE OR REPLACE FUNCTION public.medhelp60_without_official_exam_date()
RETURNS TABLE (cohort_id smallint, cohort_name text, released integer, waiting integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.name,
         count(*) FILTER (WHERE public.medhelp60_module_open(m.user_id, m.cohort_id))::int,
         count(*) FILTER (WHERE NOT public.medhelp60_module_open(m.user_id, m.cohort_id))::int
    FROM public.user_cohort_memberships m
    JOIN public.cohorts c ON c.id = m.cohort_id
   WHERE m.access_level = 'medhelp_60d' AND c.date_confirmed IS NOT TRUE
   GROUP BY c.id, c.name
   ORDER BY c.id;
$$;
REVOKE ALL ON FUNCTION public.medhelp60_without_official_exam_date() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_without_official_exam_date() TO service_role;

-- ── 2. decision 4: the upgrade's payment order (the Etapa 7 body, the order check tightened) ─
-- Refusals: as in Etapa 7, plus UPGRADE_ORDER_PLUS (a Revalida Plus order) and UPGRADE_ORDER_UNIDENTIFIED (no proof the
-- order is the full preparation of this edition: its product is not 'revalida' of this edition and it has no product
-- snapshot saying 'revalida').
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
  -- LINKED (never written). No such order can be created today (no financial rule exists). Decision 4 (Karina
  -- 2026-12-09): it must be identified as the FULL preparation of this edition.
  IF p_upgrade_order_id IS NOT NULL THEN
    SELECT o.id, o.status, o.user_id, o.cohort_id, o.product_id, p.kind, p.first_cohort_id,
           COALESCE(o.product_snapshot -> 'product' ->> 'kind', o.product_snapshot ->> 'kind') AS snap_kind
      INTO uo
      FROM public.orders o LEFT JOIN public.revalida_products p ON p.id = o.product_id
     WHERE o.id = p_upgrade_order_id;
    IF NOT FOUND OR uo.user_id IS DISTINCT FROM p_user_id OR uo.cohort_id IS DISTINCT FROM p_cohort_id
       OR uo.status <> 'paid' OR uo.id = ord.id
       OR uo.kind IS NOT DISTINCT FROM 'medhelp_60d' OR uo.snap_kind IS NOT DISTINCT FROM 'medhelp_60d' THEN
      RAISE EXCEPTION 'UPGRADE_ORDER_INVALID' USING ERRCODE = 'check_violation';
    END IF;
    IF uo.kind IS NOT DISTINCT FROM 'revalida_plus' OR uo.snap_kind IS NOT DISTINCT FROM 'revalida_plus' THEN
      RAISE EXCEPTION 'UPGRADE_ORDER_PLUS' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT ((uo.kind IS NOT DISTINCT FROM 'revalida' AND uo.first_cohort_id IS NOT DISTINCT FROM p_cohort_id)
            OR (uo.product_id IS NULL AND uo.snap_kind IS NOT DISTINCT FROM 'revalida')) THEN
      RAISE EXCEPTION 'UPGRADE_ORDER_UNIDENTIFIED' USING ERRCODE = 'check_violation';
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

-- ── 4. Section 4 (Karina 2026-12-09, msg 1a25bc53b8659812): no new MedHelp 60D sales without an official exam date ─
-- "Caso, depois de iniciada a comercialização, a prova seja adiada sem nova data oficial confirmada, não quero que
-- continuem ocorrendo novas vendas durante esse período." Two layers:
--   a. medhelp60_product_sellable (read by the orders guard, so by every route, script or tampered request that writes
--      a 60D order) also requires the edition's date to be official. The application applies the same rule to the
--      store, the sales page, the checkout and the charge route (lib/catalog/storefront-shared.ts).
--   b. the moment the date stops being official, the product's commercial authorization is withdrawn (trigger above),
--      so sales do NOT resume by themselves when the date is official again: a super_admin authorizes them again.
-- Nothing here reads or writes an enrollment, an order, a payment or a campaign: students already enrolled and orders
-- made before keep every right (a pending order created before still confirms normally); a campaign keeps its own dates
-- and an ended campaign is never reactivated (Etapa 3 rule, unchanged).
ALTER TABLE public.revalida_products
  ADD COLUMN IF NOT EXISTS sales_suspended_reason text,
  ADD COLUMN IF NOT EXISTS sales_suspended_at     timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'revalida_products_sales_suspended_reason_check') THEN
    ALTER TABLE public.revalida_products ADD CONSTRAINT revalida_products_sales_suspended_reason_check
      CHECK (sales_suspended_reason IS NULL OR sales_suspended_reason = 'exam_date_unconfirmed');
  END IF;
END $$;
COMMENT ON COLUMN public.revalida_products.sales_suspended_reason IS
  'MedHelp 60D: why the sale was suspended automatically (exam_date_unconfirmed = the edition''s exam date stopped being official). Cleared when a super_admin authorizes the sale again. NULL = not suspended automatically.';

CREATE OR REPLACE FUNCTION public.medhelp60_product_sellable(p_product_id smallint, p_at timestamptz DEFAULT now())
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((
    SELECT p.kind = 'medhelp_60d' AND p.sales_authorized AND public.medhelp60_commercial_switch_on()
           AND public.product_on_sale(p.id, p_at)
           AND EXISTS (SELECT 1 FROM public.cohorts c WHERE c.id = p.first_cohort_id AND c.date_confirmed IS TRUE)
      FROM public.revalida_products p WHERE p.id = p_product_id), false)
$$;
REVOKE ALL ON FUNCTION public.medhelp60_product_sellable(smallint, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_product_sellable(smallint, timestamptz) TO service_role;

-- The Etapa 3 guard, with the automatic suspension let through (only towards "not authorized", only from the trigger
-- above) and the suspension reason kept in step: cleared on a new authorization, never set by a manual suspension.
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
    NEW.sales_suspended_reason := NULL;
    NEW.sales_suspended_at := NULL;
  ELSIF NEW.sales_authorized IS DISTINCT FROM OLD.sales_authorized THEN
    IF NOT NEW.sales_authorized AND current_setting('medhelp60.auto_suspend', true) = 'on' THEN
      -- The automatic suspension (exam date no longer official): allowed whoever changed the date.
      RETURN NEW;
    END IF;
    -- A signed-in caller must be super_admin; the server (service role, no auth.uid()) checks the role itself.
    IF auth.uid() IS NOT NULL AND public.current_user_role() IS DISTINCT FROM 'super_admin' THEN
      RAISE EXCEPTION 'MEDHELP60_SALES_AUTH_ROLE: only a super_admin authorizes or suspends MedHelp 60D sales' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.sales_authorized AND OLD.sales_authorized_at IS NULL THEN NEW.sales_authorized_at := now(); END IF;
    NEW.sales_suspended_reason := NULL;
    NEW.sales_suspended_at := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.revalida_products_medhelp60_guard() FROM PUBLIC, anon, authenticated;

-- The admin alert: MedHelp 60D products whose sale was suspended automatically and not authorized again.
CREATE OR REPLACE FUNCTION public.medhelp60_sales_suspended_no_official_date()
RETURNS TABLE (product_id smallint, product_name text, cohort_id smallint, cohort_name text, suspended_at timestamptz,
               date_confirmed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.id, p.name, c.id, c.name, p.sales_suspended_at, c.date_confirmed IS TRUE
    FROM public.revalida_products p
    JOIN public.cohorts c ON c.id = p.first_cohort_id
   WHERE p.kind = 'medhelp_60d' AND NOT p.sales_authorized AND p.sales_suspended_reason = 'exam_date_unconfirmed'
   ORDER BY p.id;
$$;
REVOKE ALL ON FUNCTION public.medhelp60_sales_suspended_no_official_date() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_sales_suspended_no_official_date() TO service_role;

-- ── checks ───────────────────────────────────────────────────────────────────
DO $$ BEGIN
  IF to_regprocedure('public.medhelp60_sales_suspended_no_official_date()') IS NULL
     OR to_regprocedure('public.medhelp60_independente_row(uuid,smallint,text)') IS NULL
     OR has_function_privilege('authenticated', 'public.medhelp60_sales_suspended_no_official_date()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.medhelp60_sales_suspended_no_official_date()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.medhelp60_independente_row(uuid,smallint,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Etapa 8 (§3, §4): incomplete, or a new function is not server only';
  END IF;
  IF to_regprocedure('public.medhelp60_module_open(uuid,smallint)') IS NULL
     OR to_regprocedure('public.medhelp60_without_official_exam_date()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'cohorts_medhelp60_exam_unconfirmed_trg')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'cohorts_medhelp60_reconfirmed_clear_trg') THEN
    RAISE EXCEPTION 'Etapa 8 patch incomplete';
  END IF;
  IF has_function_privilege('authenticated', 'public.medhelp60_module_open(uuid,smallint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.medhelp60_without_official_exam_date()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.medhelp60_without_official_exam_date()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Etapa 8: the new functions must be server only';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
