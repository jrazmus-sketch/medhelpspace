-- schema-patch-revalida-plus-passage-rollback.sql
-- Undoes schema-patch-revalida-plus-passage.sql: the three access/passage functions go back to the
-- bodies they had, the four new ones are dropped. Run with the code that calls them reverted first.
-- No membership, order or turma is touched. Do NOT run it while any Revalida Plus membership
-- exists: its passage would then follow the launch-condition rule (one day before the turma closes).

CREATE OR REPLACE FUNCTION public.user_has_active_membership()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM user_cohort_memberships ucm
    JOIN cohorts c ON c.id = ucm.cohort_id
    WHERE ucm.user_id = auth.uid()
      AND now() BETWEEN c.membership_starts_at AND c.membership_ends_at
  )
$$;

CREATE OR REPLACE FUNCTION public.user_has_module_access(mod_id smallint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM user_cohort_memberships ucm
    JOIN cohorts c              ON c.id  = ucm.cohort_id
    JOIN cohort_module_access a ON a.cohort_id = c.id
                               AND a.content_module_id = mod_id
    WHERE ucm.user_id = auth.uid()
      AND now()          BETWEEN c.membership_starts_at AND c.membership_ends_at
      AND a.unlock_date <= br_today()
  )
$$;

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
    WHERE m.rollover_to_cohort_id IS NOT NULL
      AND c.membership_ends_at <= now() + p_lookahead
      AND (p_user_id IS NULL OR m.user_id = p_user_id)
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

DROP FUNCTION IF EXISTS public.admin_upgrade_membership_to_plus(uuid, smallint);
DROP FUNCTION IF EXISTS public.revoke_membership_for_order(uuid);
DROP FUNCTION IF EXISTS public.plus_passages_waiting();
DROP FUNCTION IF EXISTS public.membership_is_open(smallint, smallint, smallint);

NOTIFY pgrst, 'reload schema';
