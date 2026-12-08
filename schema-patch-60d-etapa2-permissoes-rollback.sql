-- schema-patch-60d-etapa2-permissoes-rollback.sql — undoes schema-patch-60d-etapa2-permissoes.sql exactly.
-- The patch only added four functions (no table, column, policy or existing function was touched), so the rollback
-- only drops them. The Etapa 1 patch stays as it is (its own rollback is schema-patch-60d-etapa1-acesso-rollback.sql).

BEGIN;

DROP FUNCTION IF EXISTS public.medhelp60_review_schedule_rows(uuid);
DROP FUNCTION IF EXISTS public.medhelp60_review_item_allowed(text, bigint);
DROP FUNCTION IF EXISTS public.viewer_medhelp60_can_open_page(bigint);
DROP FUNCTION IF EXISTS public.medhelp60_page_in_scope(bigint);

COMMIT;

NOTIFY pgrst, 'reload schema';
