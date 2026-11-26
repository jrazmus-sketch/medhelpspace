-- schema-patch-cohort-admin-autonomy-rollback.sql
-- Undoes schema-patch-cohort-admin-autonomy.sql. Run only with the code that reads these settings
-- reverted (the code then uses its own constants again). No turma, lead, order or coupon is touched.

ALTER TABLE public.leads ALTER COLUMN target_cohort SET DEFAULT 'revalida-2027-1';

DROP FUNCTION IF EXISTS public.admin_delete_cohort(smallint);
DROP FUNCTION IF EXISTS public.cohort_delete_blockers(smallint);
DROP FUNCTION IF EXISTS public.default_cohort_slug();

DELETE FROM public.site_settings
 WHERE key IN ('default_cohort_slug', 'funnel_welcome_coupon_code',
               'funnel_recovery_coupon_code', 'funnel_undecided_coupon_code');

ALTER TABLE public.cohorts DROP COLUMN IF EXISTS funnel_when_label;

UPDATE public.site_content
   SET value = replace(value, '{turmas}', 'Revalida 2027.1 e 2027.2')
 WHERE key = 'faq.4.a' AND value LIKE '%{turmas}%';

NOTIFY pgrst, 'reload schema';
