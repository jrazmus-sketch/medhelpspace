-- Rollback of schema-patch-lancamento-0512.sql: removes the launch functions and the
-- commercial_launches table. REFUSED while a launch is applied and not undone (undo it first with
-- scripts/lancamento-0512/3-desfazer.js — the "before" state lives in that table).
-- The app code that reads site_settings storefront_change_expected_at / storefront_refresh_request
-- works without them; the two rows are removed here.
SET LOCAL lock_timeout = '3s';
DO $$ BEGIN
  IF to_regclass('public.commercial_launches') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.commercial_launches WHERE applied_at IS NOT NULL AND undone_at IS NULL) THEN
    RAISE EXCEPTION 'a launch is applied: undo it first (scripts/lancamento-0512/3-desfazer.js)';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.launch_0512_apply(boolean, text);
DROP FUNCTION IF EXISTS public.launch_0512_undo(boolean, text);
DROP FUNCTION IF EXISTS public.launch_0512_check();
DROP FUNCTION IF EXISTS public.launch_0512_preconditions();
DROP FUNCTION IF EXISTS public.launch_0512_coupons();
DROP FUNCTION IF EXISTS public.launch_0512_coupons_undo();
DROP TABLE IF EXISTS public.commercial_launches;
DELETE FROM public.site_settings WHERE key IN ('storefront_change_expected_at', 'storefront_refresh_request', 'storefront_refresh_done');
NOTIFY pgrst, 'reload schema';
