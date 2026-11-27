-- schema-patch-catalogo-comercial-rollback.sql
-- Undoes schema-patch-catalogo-comercial.sql. Only while site_settings.catalog_source = 'turmas'
-- (the storefront still reads the turmas): after the switch, switch back FIRST. Campaigns and the
-- products' commercial fields are kept in backup tables before being removed. No turma, order or
-- membership is touched.

DO $$ BEGIN
  IF (SELECT value FROM public.site_settings WHERE key = 'catalog_source') = 'produtos' THEN
    RAISE EXCEPTION 'CATALOG_IN_USE: set site_settings.catalog_source back to turmas before rolling back';
  END IF;
END $$;

DROP TRIGGER IF EXISTS cohorts_z_mirror_commerce_to_product_trg ON public.cohorts;
DROP FUNCTION IF EXISTS public.cohorts_mirror_commerce_to_product();
DROP FUNCTION IF EXISTS public.product_on_sale(smallint, timestamptz);
DROP FUNCTION IF EXISTS public.product_offer(smallint, timestamptz);
DROP FUNCTION IF EXISTS public.product_regular_price_cents(smallint, timestamptz);
DROP FUNCTION IF EXISTS public.catalog_source();
DELETE FROM public.site_settings WHERE key = 'catalog_source';

CREATE TABLE IF NOT EXISTS public.revalida_campaigns_bk_catalogo AS SELECT * FROM public.revalida_campaigns;
CREATE TABLE IF NOT EXISTS public.revalida_campaign_products_bk_catalogo AS SELECT * FROM public.revalida_campaign_products;
CREATE TABLE IF NOT EXISTS public.revalida_products_bk_catalogo AS SELECT * FROM public.revalida_products;
ALTER TABLE public.revalida_campaigns_bk_catalogo ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.revalida_campaign_products_bk_catalogo ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.revalida_products_bk_catalogo ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.revalida_campaigns_bk_catalogo, public.revalida_campaign_products_bk_catalogo,
              public.revalida_products_bk_catalogo FROM PUBLIC, anon, authenticated;

DROP TABLE IF EXISTS public.revalida_campaign_products;
DROP TABLE IF EXISTS public.revalida_campaigns;

ALTER TABLE public.revalida_products
  DROP CONSTRAINT IF EXISTS revalida_products_status_check,
  DROP CONSTRAINT IF EXISTS revalida_products_price_not_negative,
  DROP CONSTRAINT IF EXISTS revalida_products_published_needs_price,
  DROP CONSTRAINT IF EXISTS revalida_products_next_price_pair,
  DROP CONSTRAINT IF EXISTS revalida_products_next_price_not_negative,
  DROP CONSTRAINT IF EXISTS revalida_products_sale_window_order,
  DROP COLUMN IF EXISTS price_cents,
  DROP COLUMN IF EXISTS status,
  DROP COLUMN IF EXISTS sale_starts_at,
  DROP COLUMN IF EXISTS sale_ends_at,
  DROP COLUMN IF EXISTS display_order,
  DROP COLUMN IF EXISTS next_price_cents,
  DROP COLUMN IF EXISTS next_price_at,
  DROP COLUMN IF EXISTS show_struck_price,
  DROP COLUMN IF EXISTS show_discount_percent,
  DROP COLUMN IF EXISTS tagline;

NOTIFY pgrst, 'reload schema';
