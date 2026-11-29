-- schema-patch-product-texts.sql
-- Revalida Plus, etapa 5 (Karina 2026-11-29): each product may have its OWN commercial texts, so a
-- Revalida Plus can say "Acesso contínuo até a data da prova de 2028.1" and present its two MedHelp
-- 60D cycles without changing the texts of the single turmas.
--
-- All five are optional. Empty = the card shows what it shows today (the shared text of the page,
-- or the MedHelp 60D line computed from the turma). They are read only where the store reads the
-- product catalog (site_settings.catalog_source = 'produtos') and in the staff preview, so nothing
-- public changes with this patch. Additive; rollback: -rollback.sql.

ALTER TABLE public.revalida_products
  ADD COLUMN IF NOT EXISTS description  text,
  ADD COLUMN IF NOT EXISTS access_text  text,
  ADD COLUMN IF NOT EXISTS d60_text     text,
  ADD COLUMN IF NOT EXISTS price_note   text,
  ADD COLUMN IF NOT EXISTS cta_text     text;

COMMENT ON COLUMN public.revalida_products.description IS 'Short description shown on the product card, under its name. Optional.';
COMMENT ON COLUMN public.revalida_products.access_text IS 'Access validity line of the card ("Acesso até a data da prova de 2027.2"). Empty = the page''s shared text.';
COMMENT ON COLUMN public.revalida_products.d60_text    IS 'MedHelp 60D line(s) of the card, one per line (a Plus can list its two cycles). Empty = the line computed from the turma.';
COMMENT ON COLUMN public.revalida_products.price_note  IS 'Complementary text under the price. Optional.';
COMMENT ON COLUMN public.revalida_products.cta_text    IS 'Text of the buy button. Empty = the page''s shared text.';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'revalida_products_texts_length') THEN
    ALTER TABLE public.revalida_products ADD CONSTRAINT revalida_products_texts_length CHECK (
      (description IS NULL OR length(description) <= 300)
      AND (access_text IS NULL OR length(access_text) <= 160)
      AND (d60_text IS NULL OR length(d60_text) <= 400)
      AND (price_note IS NULL OR length(price_note) <= 200)
      AND (cta_text IS NULL OR length(cta_text) <= 60)
    );
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
