-- Rollback of schema-patch-medhelp60-totais-ciclo.sql. Deploy the previous app code FIRST.
-- The consolidated totals are dropped; the ticks (medhelp60_checks) are not touched.
DROP TRIGGER IF EXISTS user_cohort_memberships_close_d60_cycle_trg ON public.user_cohort_memberships;
DROP FUNCTION IF EXISTS public.medhelp60_close_cycle();
DROP TABLE IF EXISTS public.medhelp60_cycle_totals;
DROP TABLE IF EXISTS public.medhelp60_edition_items;
NOTIFY pgrst, 'reload schema';
