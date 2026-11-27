-- schema-patch-medhelp60-ciclos-rollback.sql
-- Undoes schema-patch-medhelp60-ciclos.sql (run with the code reverted first). The checklist goes
-- back to one set of ticks per student: when a student has ticks in two cycles, the ticks of the
-- turma they are on NOW are the ones kept; the earlier cycle's are saved in
-- medhelp60_checks_bk_ciclos before being removed from the table.

CREATE TABLE IF NOT EXISTS public.medhelp60_checks_bk_ciclos AS
  SELECT * FROM public.medhelp60_checks WHERE false;
ALTER TABLE public.medhelp60_checks_bk_ciclos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.medhelp60_checks_bk_ciclos FROM PUBLIC, anon, authenticated;

WITH cur AS (
  SELECT DISTINCT ON (u.user_id) u.user_id, u.cohort_id
    FROM public.user_cohort_memberships u
    JOIN public.cohorts c ON c.id = u.cohort_id
   ORDER BY u.user_id, (now() BETWEEN c.membership_starts_at AND c.membership_ends_at) DESC, u.joined_at DESC
), old AS (
  DELETE FROM public.medhelp60_checks k
   USING cur
   WHERE cur.user_id = k.user_id AND k.cycle_cohort_id <> cur.cohort_id
     AND EXISTS (SELECT 1 FROM public.medhelp60_checks x
                  WHERE x.user_id = k.user_id AND x.cycle_cohort_id = cur.cohort_id)
  RETURNING k.*
)
INSERT INTO public.medhelp60_checks_bk_ciclos SELECT * FROM old;

-- any remaining duplicate key (a student with no membership and ticks in two cycles): keep the latest
DELETE FROM public.medhelp60_checks k
 USING public.medhelp60_checks x
 WHERE x.user_id = k.user_id AND x.item_key = k.item_key
   AND (x.checked_at, x.cycle_cohort_id) > (k.checked_at, k.cycle_cohort_id);

ALTER TABLE public.medhelp60_checks DROP CONSTRAINT IF EXISTS medhelp60_checks_pkey;
ALTER TABLE public.medhelp60_checks ADD PRIMARY KEY (user_id, item_key);
ALTER TABLE public.medhelp60_checks DROP COLUMN IF EXISTS cycle_cohort_id;

NOTIFY pgrst, 'reload schema';
