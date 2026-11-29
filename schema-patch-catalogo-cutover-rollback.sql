-- Rollback of schema-patch-catalogo-cutover.sql. Only while the store reads the turmas: if it reads
-- the catalog, call catalog_switch_to_turmas() first.
DO $$ BEGIN
  IF public.catalog_source() <> 'turmas' THEN RAISE EXCEPTION 'the store reads the product catalog: switch back to the turmas first'; END IF;
END $$;
DROP FUNCTION IF EXISTS public.catalog_switch_to_products(uuid);
DROP FUNCTION IF EXISTS public.catalog_switch_to_turmas(uuid);
DROP FUNCTION IF EXISTS public.catalog_cutover_report();
DROP FUNCTION IF EXISTS public.catalog_turma_sales_to_migrate();
ALTER TABLE public.revalida_campaigns DROP COLUMN IF EXISTS migrated_from_turmas;
NOTIFY pgrst, 'reload schema';
