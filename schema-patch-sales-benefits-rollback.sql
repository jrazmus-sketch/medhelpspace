-- Rollback of schema-patch-sales-benefits.sql. Deploy the previous app code FIRST (and keep
-- site_settings.catalog_source = 'turmas'): the pages then show their own lists again.
DROP FUNCTION IF EXISTS public.sales_benefits_save_draft(text, jsonb);
DROP FUNCTION IF EXISTS public.sales_benefits_publish(text);
DROP FUNCTION IF EXISTS public.sales_benefits_discard_draft(text);
DROP TABLE IF EXISTS public.sales_benefits;
NOTIFY pgrst, 'reload schema';
