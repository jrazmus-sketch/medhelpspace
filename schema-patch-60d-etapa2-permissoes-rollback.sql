-- schema-patch-60d-etapa2-permissoes-rollback.sql — undoes schema-patch-60d-etapa2-permissoes.sql exactly.
-- The patch only added four functions (no table, column, policy or existing function was touched), so the rollback
-- only drops them. The Etapa 1 patch stays as it is (its own rollback is schema-patch-60d-etapa1-acesso-rollback.sql).
--
-- REFUSED once a MedHelp 60D enrollment exists (Karina 2026-12-08 20:44Z: a reversal preserves Etapa 1 AND Etapa 2):
-- these four functions are the Etapa 2 gates (the page scope, the review allow-list, the scoped review rows); without
-- them a 60D-only student's pages and Revisão have no database gate. After sales start, a technical reversal follows
-- the post-sale procedure in docs/project-record/meu-plano-and-medhelp-60d.md, never this file.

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
      RAISE EXCEPTION 'ROLLBACK_REFUSED: MedHelp 60D enrollments exist; removing the Etapa 2 gates would leave them without the database scope of their content. Follow the post-sale reversal procedure instead.';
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

DROP FUNCTION IF EXISTS public.medhelp60_review_schedule_rows(uuid);
DROP FUNCTION IF EXISTS public.medhelp60_review_item_allowed(text, bigint);
DROP FUNCTION IF EXISTS public.viewer_medhelp60_can_open_page(bigint);
DROP FUNCTION IF EXISTS public.medhelp60_page_in_scope(bigint);

COMMIT;

NOTIFY pgrst, 'reload schema';
