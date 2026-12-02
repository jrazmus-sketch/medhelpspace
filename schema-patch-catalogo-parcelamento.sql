-- schema-patch-catalogo-parcelamento.sql
-- Launch of 05/12/2026 (Karina 2026-11-30, sections 4 and 9): a product card may lead with the
-- INSTALMENT ("12x de R$ 196,20") and show the à vista price right below.
--
--   revalida_products.price_headline             'avista' (today, default) | 'parcelado'
--   revalida_products.headline_installments      how many instalments the headline shows (2–12, default 12)
--   revalida_products.installment_override_cents a value typed by hand; NULL = automatic (PagBank)
--   revalida_products.pay_headline_text / pay_below_text / pay_total_text
--                                                the product's own payment texts; NULL = the site's texts
--                                                (site_content pricing.pay.*), then the built-in ones
--   installment_quotes                           server-only cache of what PagBank answers for an AMOUNT:
--                                                the same fee call the checkout makes. Keyed by the amount,
--                                                so the regular price, a programmed price and a campaign
--                                                price each get the right instalment with no configuration.
--
-- Additive and inert: every product stays 'avista' until edited, and the storefront reads these
-- columns only where it reads the product catalog (site_settings.catalog_source = 'produtos') and
-- in the staff preview. Run through scripts/run-sql.js (one transaction). Rollback: -rollback.sql.

SET LOCAL lock_timeout = '3s';

ALTER TABLE public.revalida_products
  ADD COLUMN IF NOT EXISTS price_headline             text     NOT NULL DEFAULT 'avista',
  ADD COLUMN IF NOT EXISTS headline_installments      smallint NOT NULL DEFAULT 12,
  ADD COLUMN IF NOT EXISTS installment_override_cents integer,
  ADD COLUMN IF NOT EXISTS pay_headline_text          text,
  ADD COLUMN IF NOT EXISTS pay_below_text             text,
  ADD COLUMN IF NOT EXISTS pay_total_text             text;

COMMENT ON COLUMN public.revalida_products.price_headline IS 'Which number leads the price block: avista (the price) or parcelado (N x the instalment, the price right below).';
COMMENT ON COLUMN public.revalida_products.headline_installments IS 'Instalments shown in the headline when price_headline = parcelado (2 to 12).';
COMMENT ON COLUMN public.revalida_products.installment_override_cents IS 'Instalment typed by hand, in cents. NULL = automatic: the value PagBank answers for the price in force (installment_quotes).';
COMMENT ON COLUMN public.revalida_products.pay_headline_text IS 'Headline wording with tokens {parcelas} {valor_parcela} {preco_avista} {total}. NULL = the site text.';
COMMENT ON COLUMN public.revalida_products.pay_below_text IS 'Line under the headline (same tokens). NULL = the site text.';
COMMENT ON COLUMN public.revalida_products.pay_total_text IS 'Optional third line, e.g. the total with interest (same tokens). NULL = the site text; empty there = no third line.';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'revalida_products_price_headline_check') THEN
    ALTER TABLE public.revalida_products ADD CONSTRAINT revalida_products_price_headline_check
      CHECK (price_headline IN ('avista', 'parcelado'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'revalida_products_headline_installments_check') THEN
    ALTER TABLE public.revalida_products ADD CONSTRAINT revalida_products_headline_installments_check
      CHECK (headline_installments BETWEEN 2 AND 12);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'revalida_products_installment_override_check') THEN
    ALTER TABLE public.revalida_products ADD CONSTRAINT revalida_products_installment_override_check
      CHECK (installment_override_cents IS NULL OR installment_override_cents > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'revalida_products_pay_texts_length') THEN
    ALTER TABLE public.revalida_products ADD CONSTRAINT revalida_products_pay_texts_length CHECK (
      (pay_headline_text IS NULL OR length(pay_headline_text) <= 80)
      AND (pay_below_text IS NULL OR length(pay_below_text) <= 120)
      AND (pay_total_text IS NULL OR length(pay_total_text) <= 160)
    );
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.installment_quotes (
  amount_cents      integer     NOT NULL CHECK (amount_cents > 0),
  installments      smallint    NOT NULL CHECK (installments BETWEEN 2 AND 12),
  installment_cents integer     NOT NULL CHECK (installment_cents > 0),
  total_cents       integer     NOT NULL CHECK (total_cents > 0),
  fetched_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (amount_cents, installments)
);
COMMENT ON TABLE public.installment_quotes IS 'What PagBank answered for an amount paid in N instalments with the buyer paying the interest (GET /charges/fees/calculate, the call the checkout makes). A cache: written only by the server, read for the price shown on the store.';

-- Server only: nobody reads or writes it from the browser.
ALTER TABLE public.installment_quotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.installment_quotes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.installment_quotes TO service_role;

NOTIFY pgrst, 'reload schema';
