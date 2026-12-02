-- Rollback of schema-patch-catalogo-parcelamento.sql. Deploy the previous app code FIRST (the store
-- selects these columns where it reads the product catalog). The headline choices, typed instalments
-- and payment texts are lost; the quote cache is only a cache. The site texts pricing.pay.* in
-- site_content are left where they are (nothing reads them after the rollback).
SET LOCAL lock_timeout = '3s';
DROP TABLE IF EXISTS public.installment_quotes;
ALTER TABLE public.revalida_products
  DROP CONSTRAINT IF EXISTS revalida_products_price_headline_check,
  DROP CONSTRAINT IF EXISTS revalida_products_headline_installments_check,
  DROP CONSTRAINT IF EXISTS revalida_products_installment_override_check,
  DROP CONSTRAINT IF EXISTS revalida_products_pay_texts_length;
ALTER TABLE public.revalida_products
  DROP COLUMN IF EXISTS price_headline, DROP COLUMN IF EXISTS headline_installments,
  DROP COLUMN IF EXISTS installment_override_cents, DROP COLUMN IF EXISTS pay_headline_text,
  DROP COLUMN IF EXISTS pay_below_text, DROP COLUMN IF EXISTS pay_total_text;
NOTIFY pgrst, 'reload schema';
