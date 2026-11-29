-- Rollback of schema-patch-product-texts.sql. Deploy the previous app code FIRST. The texts typed are lost.
ALTER TABLE public.revalida_products DROP CONSTRAINT IF EXISTS revalida_products_texts_length;
ALTER TABLE public.revalida_products
  DROP COLUMN IF EXISTS description, DROP COLUMN IF EXISTS access_text, DROP COLUMN IF EXISTS d60_text,
  DROP COLUMN IF EXISTS price_note, DROP COLUMN IF EXISTS cta_text;
NOTIFY pgrst, 'reload schema';
