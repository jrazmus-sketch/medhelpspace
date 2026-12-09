-- schema-patch-60d-etapa1-acesso-rollback.sql — undoes schema-patch-60d-etapa1-acesso.sql exactly.
-- Restores user_has_active_membership() / user_has_module_access() as in schema-patch-revalida-plus-passage.sql
-- and removes everything the patch added. The access levels and the recorded releases are dropped with
-- their column/table (before the rollback, export them if they must be kept).
--
-- REFUSED once a MedHelp 60D enrollment exists (Karina 2026-12-08, Etapa 2 "reversão técnica"): dropping the
-- access level would turn a 60D-only student into a student of the full preparation. After sales start, a
-- technical reversal follows the specific procedure in docs/project-record/meu-plano-and-medhelp-60d.md
-- (stop new sales, keep these columns and their data; revert only application code that still reads them).

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
DECLARE
  v_n bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'user_cohort_memberships' AND column_name = 'access_level') THEN
    EXECUTE 'SELECT count(*) FROM public.user_cohort_memberships WHERE access_level IN (''medhelp_60d'')' INTO v_n;
    IF v_n > 0 THEN
      RAISE EXCEPTION 'ROLLBACK_REFUSED: MedHelp 60D enrollments exist; removing access_level would give them the full preparation. Follow the post-sale reversal procedure instead.';
    END IF;
  END IF;
  -- Etapa 7: an UPGRADED 60D enrollment is 'completo' but still born of a MedHelp 60D order (it keeps the 60D product),
  -- and its undo / refund path goes back to 'medhelp_60d': it refuses this rollback too, as does any recorded upgrade.
  IF EXISTS (SELECT 1 FROM public.user_cohort_memberships m JOIN public.revalida_products p ON p.id = m.product_id
              WHERE p.kind = 'medhelp_60d') THEN
    RAISE EXCEPTION 'ROLLBACK_REFUSED: enrollments of a MedHelp 60D product exist (upgraded or not). Follow the post-sale reversal procedure instead.';
  END IF;
  IF to_regclass('public.medhelp60_upgrades') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.medhelp60_upgrades' INTO v_n;
    IF v_n > 0 THEN
      RAISE EXCEPTION 'ROLLBACK_REFUSED: MedHelp 60D upgrades were recorded. Follow the post-sale reversal procedure instead.';
    END IF;
  END IF;
END $$;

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

DROP FUNCTION IF EXISTS public.memberships_without_access_level();
DROP FUNCTION IF EXISTS public.viewer_access();
DROP FUNCTION IF EXISTS public.user_has_medhelp60_enrollment();
DROP FUNCTION IF EXISTS public.membership_level_is_open(text, smallint, smallint, smallint, date);
DROP FUNCTION IF EXISTS public.medhelp60_membership_is_open(smallint, date);
DROP FUNCTION IF EXISTS public.medhelp60_module_id();

DROP TRIGGER IF EXISTS ucm_drop_module_releases_trg ON public.user_cohort_memberships;
DROP FUNCTION IF EXISTS public.ucm_drop_module_releases();
DROP TRIGGER IF EXISTS cohort_module_access_record_releases_trg ON public.cohort_module_access;
DROP FUNCTION IF EXISTS public.record_module_releases_on_unlock_move();
DROP TABLE IF EXISTS public.module_access_releases;

DROP TRIGGER IF EXISTS ucm_derive_access_level_trg ON public.user_cohort_memberships;
DROP FUNCTION IF EXISTS public.ucm_derive_access_level();
DROP FUNCTION IF EXISTS public.access_level_for_product(smallint);

ALTER TABLE public.user_cohort_memberships DROP CONSTRAINT IF EXISTS ucm_access_level_valid;
ALTER TABLE public.user_cohort_memberships
  DROP COLUMN IF EXISTS access_extended_until,
  DROP COLUMN IF EXISTS access_level;

DELETE FROM public.site_settings WHERE key = 'medhelp60_independente_ativo';

COMMIT;

NOTIFY pgrst, 'reload schema';
