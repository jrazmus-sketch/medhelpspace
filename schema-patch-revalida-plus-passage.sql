-- schema-patch-revalida-plus-passage.sql
-- Revalida Plus, etapa 2 (Karina 2026-11-25 §7–§11, rule approved 2026-11-26): ONE membership that
-- passes from the first edition to the second.
--
-- A Plus membership is the ordinary row of user_cohort_memberships with
--   product_id            → a revalida_products row of kind 'revalida_plus'
--   cohort_id             → the FIRST edition (until the passage)
--   rollover_to_cohort_id → the SECOND edition (cleared by the passage)
-- It reuses the launch condition's mechanism (schema-patch-cohort-promotions.sql). What is new:
--
--   1. WHEN it passes. At the END OF THE ACCESS PERIOD of the first turma — never the day after the
--      exam (the extra days Karina may give after the exam keep the first MedHelp 60D open) — and
--      ONLY when that turma's exam date is confirmed and the exam has already been held. An
--      estimated date never causes a passage.
--   2. NO GAP. While a Plus passage is waiting (access period over, date not yet confirmed), the
--      student keeps full access as a member of the first edition: user_has_active_membership() and
--      user_has_module_access() count that row as open until the SECOND turma's access ends.
--   3. REFUNDS find the membership wherever it is: revoke_membership_for_order() follows
--      source_order_id, so a refund made at PagBank after a passage removes the access (it did not).
--   4. ADMIN UPGRADE of an individual membership to Plus, with no charge and no second membership.
--
-- The launch-condition memberships (promotion_id set, not Plus) keep EXACTLY the behaviour they
-- had: moved one day before their turma closes, with no date condition.
--
-- ADDITIVE: no table or column is created, changed or removed; four functions are replaced and
-- three are added. Rollback: schema-patch-revalida-plus-passage-rollback.sql.

-- ── 1. is this membership open right now? ────────────────────────────────────
-- Inside its turma's access period, or a Plus passage that is waiting (see header, item 2).
CREATE OR REPLACE FUNCTION public.membership_is_open(
  p_cohort_id smallint,
  p_rollover_to_cohort_id smallint,
  p_product_id smallint
)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.cohorts c
     WHERE c.id = p_cohort_id
       AND (
         now() BETWEEN c.membership_starts_at AND c.membership_ends_at
         OR (
           p_rollover_to_cohort_id IS NOT NULL
           AND now() > c.membership_ends_at
           AND EXISTS (SELECT 1 FROM public.revalida_products p
                        WHERE p.id = p_product_id AND p.kind = 'revalida_plus')
           AND EXISTS (SELECT 1 FROM public.cohorts t
                        WHERE t.id = p_rollover_to_cohort_id AND now() <= t.membership_ends_at)
         )
       )
  );
$$;
REVOKE ALL ON FUNCTION public.membership_is_open(smallint, smallint, smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.membership_is_open(smallint, smallint, smallint) TO service_role;

CREATE OR REPLACE FUNCTION public.user_has_active_membership()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM user_cohort_memberships ucm
    WHERE ucm.user_id = auth.uid()
      AND membership_is_open(ucm.cohort_id, ucm.rollover_to_cohort_id, ucm.product_id)
  )
$$;

CREATE OR REPLACE FUNCTION public.user_has_module_access(mod_id smallint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM user_cohort_memberships ucm
    JOIN cohort_module_access a ON a.cohort_id = ucm.cohort_id
                               AND a.content_module_id = mod_id
    WHERE ucm.user_id = auth.uid()
      AND membership_is_open(ucm.cohort_id, ucm.rollover_to_cohort_id, ucm.product_id)
      AND a.unlock_date <= br_today()
  )
$$;

-- ── 2. the passage ──────────────────────────────────────────────────────────
-- Launch condition rows: as before (moved when their turma closes within p_lookahead).
-- Plus rows: only after the first turma's access period ENDED, its exam date is CONFIRMED and the
-- exam was HELD (a day in Brasília before today). No lookahead: the row is open while it waits.
CREATE OR REPLACE FUNCTION public.apply_promotion_rollovers(
  p_user_id   uuid     DEFAULT NULL,
  p_lookahead interval DEFAULT interval '1 day'
)
RETURNS TABLE(out_user_id uuid, out_from_cohort_id smallint, out_to_cohort_id smallint, out_result text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT m.user_id AS uid, m.cohort_id AS from_id, m.rollover_to_cohort_id AS to_id
    FROM user_cohort_memberships m
    JOIN cohorts c ON c.id = m.cohort_id
    LEFT JOIN revalida_products p ON p.id = m.product_id
    WHERE m.rollover_to_cohort_id IS NOT NULL
      AND (p_user_id IS NULL OR m.user_id = p_user_id)
      AND CASE
            WHEN p.kind = 'revalida_plus'
              THEN c.membership_ends_at <= now() AND c.date_confirmed AND c.test_date < br_today()
            ELSE c.membership_ends_at <= now() + p_lookahead
          END
    FOR UPDATE OF m SKIP LOCKED
  LOOP
    IF EXISTS (
      SELECT 1 FROM user_cohort_memberships x
      WHERE x.user_id = r.uid AND x.cohort_id = r.to_id
    ) THEN
      UPDATE user_cohort_memberships
         SET rollover_to_cohort_id = NULL
       WHERE user_id = r.uid AND cohort_id = r.from_id;
      out_result := 'already_member';
    ELSE
      UPDATE user_cohort_memberships
         SET cohort_id                  = r.to_id,
             rollover_to_cohort_id      = NULL,
             rolled_over_from_cohort_id = r.from_id,
             rolled_over_at             = now()
       WHERE user_id = r.uid AND cohort_id = r.from_id;
      out_result := 'moved';
    END IF;
    out_user_id := r.uid;
    out_from_cohort_id := r.from_id;
    out_to_cohort_id := r.to_id;
    RETURN NEXT;
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.apply_promotion_rollovers(uuid, interval) FROM PUBLIC, anon, authenticated;

-- Plus passages whose turma's access period is over but that cannot happen yet — for the admin.
CREATE OR REPLACE FUNCTION public.plus_passages_waiting()
RETURNS TABLE(user_id uuid, from_cohort_id smallint, to_cohort_id smallint, reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.user_id, m.cohort_id, m.rollover_to_cohort_id,
         CASE WHEN NOT c.date_confirmed THEN 'date_not_confirmed' ELSE 'exam_not_held' END
    FROM public.user_cohort_memberships m
    JOIN public.cohorts c ON c.id = m.cohort_id
    JOIN public.revalida_products p ON p.id = m.product_id AND p.kind = 'revalida_plus'
   WHERE m.rollover_to_cohort_id IS NOT NULL
     AND c.membership_ends_at <= now()
     AND NOT (c.date_confirmed AND c.test_date < public.br_today());
$$;
REVOKE ALL ON FUNCTION public.plus_passages_waiting() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.plus_passages_waiting() TO service_role;

-- ── 3. a refund removes the access the order gave, in whichever turma it is ──
-- Returns what happened: 'kept' (another paid order of the same student still covers the same
-- turma — a duplicate payment was refunded), or 'revoked' with the number of rows removed.
--
-- Rows this order answers for: the one it granted (source_order_id — it follows the row through
-- a passage), the row still sitting on the order's own turma with no order link (older rows), and
-- the launch-condition row already moved to its next turma. A turma the student paid for with
-- ANOTHER order is never touched: its row points at that other order.
--
-- 'kept' NEVER keeps more than the remaining order paid for. When the remaining order is a
-- different product (the refunded one was a Revalida Plus, the other a single edition), the row
-- is cut down to that order's entitlement: its product, its passage (or none). And a row that
-- already passed to the second edition is removed — an order for the first turma does not cover it.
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

-- ── 4. admin: turn an individual membership into a Revalida Plus ─────────────
-- No charge, no second membership: the student's own row gets the Plus product and the pending
-- passage. Refused (with a code) when the row is not on the Plus's first edition, already has a
-- passage, or the student already holds the second edition.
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

NOTIFY pgrst, 'reload schema';
