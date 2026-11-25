-- schema-patch-revalida-products-rollback.sql
-- Undoes schema-patch-revalida-products.sql. Run only with the code that reads the catalog reverted.
-- Nothing outside the catalog is touched: turmas, prices, orders' amounts, memberships' turma and
-- dates stay exactly as they are.

DROP TRIGGER IF EXISTS cohorts_sync_individual_product_trg ON public.cohorts;
DROP FUNCTION IF EXISTS public.cohorts_sync_individual_product();

DROP INDEX IF EXISTS public.idx_user_cohort_memberships_source_order;
DROP INDEX IF EXISTS public.idx_user_cohort_memberships_product_id;
ALTER TABLE public.user_cohort_memberships
  DROP CONSTRAINT IF EXISTS user_cohort_memberships_product_id_fkey,
  DROP COLUMN IF EXISTS source_order_id,
  DROP COLUMN IF EXISTS product_id;

DROP INDEX IF EXISTS public.idx_orders_product_id;
ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_product_id_fkey,
  DROP COLUMN IF EXISTS product_snapshot,
  DROP COLUMN IF EXISTS product_id;

DROP TABLE IF EXISTS public.revalida_products;
DROP FUNCTION IF EXISTS public.revalida_products_validate();

NOTIFY pgrst, 'reload schema';
