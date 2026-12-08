-- schema-patch-60d-etapa2-permissoes-rollback.sql — undoes schema-patch-60d-etapa2-permissoes.sql exactly.
-- The patch only added four functions (no table, column, policy or existing function was touched), so the rollback
-- only drops them. The Etapa 1 patch stays as it is (its own rollback is schema-patch-60d-etapa1-acesso-rollback.sql).
--
-- REFUSED once a MedHelp 60D enrollment exists (Karina 2026-12-08 20:44Z: a reversal preserves Etapa 1 AND Etapa 2):
-- these four functions are the Etapa 2 gates (the page scope, the review allow-list, the scoped review rows); without
-- them a 60D-only student's pages and Revisão have no database gate. After sales start, a technical reversal follows
-- the post-sale procedure in docs/project-record/meu-plano-and-medhelp-60d.md, never this file.

BEGIN;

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
END $$;

DROP FUNCTION IF EXISTS public.medhelp60_review_schedule_rows(uuid);
DROP FUNCTION IF EXISTS public.medhelp60_review_item_allowed(text, bigint);
DROP FUNCTION IF EXISTS public.viewer_medhelp60_can_open_page(bigint);
DROP FUNCTION IF EXISTS public.medhelp60_page_in_scope(bigint);

COMMIT;

NOTIFY pgrst, 'reload schema';
