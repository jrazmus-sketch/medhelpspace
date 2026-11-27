-- schema-patch-catalogo-comercial.sql
-- Revalida Plus, etapa 4 — part 1 (Karina 2026-11-25 §4–5, start authorized 2026-11-27): the
-- commercial side of the catalog. ADDITIVE; nothing public changes with this patch.
--
-- What is sold, for how much and when moves from the turma (cohorts) to the PRODUCT
-- (revalida_products), and a promotion becomes a CAMPAIGN (a named window over several products):
--
--   revalida_products   + regular price, status (draft / published / closed), sale window, order,
--                         a programmed permanent price change (next_price_*), display switches.
--   revalida_campaigns  name, seal, discount wording, window in time, status.
--   revalida_campaign_products   the promotional PRICE of each participating product (cents are
--                         the truth; the percentage shown is always computed from them).
--
-- THE SWITCH. site_settings.catalog_source says where the storefront, the checkout and the coupons
-- read from: 'turmas' (today — cohorts.price_cents / sale_price_* / is_for_sale, exactly as before)
-- or 'produtos' (this catalog). It stays 'turmas' until the cutover, so the Black Friday and the
-- 5–19/12 campaign keep running from the Turmas form untouched. While it is 'turmas', every
-- individual product MIRRORS its turma's regular price, sale status, sale end and order, so the
-- catalog is exact at the moment of the switch.
--
-- Rollback: schema-patch-catalogo-comercial-rollback.sql.

-- ── 1. the product's commercial fields ───────────────────────────────────────
ALTER TABLE public.revalida_products
  ADD COLUMN IF NOT EXISTS price_cents            integer,
  ADD COLUMN IF NOT EXISTS status                 text NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS sale_starts_at         timestamptz,
  ADD COLUMN IF NOT EXISTS sale_ends_at           timestamptz,
  ADD COLUMN IF NOT EXISTS display_order          integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_price_cents       integer,
  ADD COLUMN IF NOT EXISTS next_price_at          timestamptz,
  ADD COLUMN IF NOT EXISTS show_struck_price      boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS show_discount_percent  boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS tagline                text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'revalida_products_status_check') THEN
    ALTER TABLE public.revalida_products
      ADD CONSTRAINT revalida_products_status_check CHECK (status IN ('draft', 'published', 'closed')),
      ADD CONSTRAINT revalida_products_price_not_negative CHECK (price_cents IS NULL OR price_cents >= 0),
      ADD CONSTRAINT revalida_products_published_needs_price CHECK (status <> 'published' OR price_cents IS NOT NULL),
      ADD CONSTRAINT revalida_products_next_price_pair CHECK ((next_price_cents IS NULL) = (next_price_at IS NULL)),
      ADD CONSTRAINT revalida_products_next_price_not_negative CHECK (next_price_cents IS NULL OR next_price_cents >= 0),
      ADD CONSTRAINT revalida_products_sale_window_order CHECK (sale_starts_at IS NULL OR sale_ends_at IS NULL OR sale_ends_at > sale_starts_at);
  END IF;
END $$;

COMMENT ON COLUMN public.revalida_products.status IS
  'draft = prepared, never public nor purchasable; published = for sale inside its sale window; closed = sales ended (students already enrolled are not affected).';
COMMENT ON COLUMN public.revalida_products.next_price_cents IS
  'A programmed PERMANENT change of the regular price: from next_price_at on, this is the regular price. Not a promotion (no struck price, no percentage).';

-- ── 2. campaigns ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.revalida_campaigns (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name           text NOT NULL,
  badge_label    text,
  discount_label text NOT NULL DEFAULT '{percentual}% OFF',
  note           text,
  starts_at      timestamptz NOT NULL,
  ends_at        timestamptz NOT NULL,
  status         text NOT NULL DEFAULT 'draft',
  ended_at       timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT revalida_campaigns_name_not_blank CHECK (btrim(name) <> ''),
  CONSTRAINT revalida_campaigns_status_check CHECK (status IN ('draft', 'published', 'ended')),
  CONSTRAINT revalida_campaigns_window_order CHECK (ends_at > starts_at)
);
COMMENT ON TABLE public.revalida_campaigns IS
  'A promotion: a named window in time over one or more products. In force only while status = published and now is inside [starts_at, ends_at). When it ends, each product is simply back at its regular price.';
COMMENT ON COLUMN public.revalida_campaigns.discount_label IS
  'How the discount is worded on the price, with the token {percentual} — e.g. "{percentual}% OFF", "{percentual}% de desconto". The number is always the one computed from the prices.';

CREATE TABLE IF NOT EXISTS public.revalida_campaign_products (
  campaign_id        integer  NOT NULL REFERENCES public.revalida_campaigns (id) ON DELETE CASCADE,
  product_id         smallint NOT NULL REFERENCES public.revalida_products (id) ON DELETE CASCADE,
  promo_price_cents  integer  NOT NULL,
  PRIMARY KEY (campaign_id, product_id),
  CONSTRAINT revalida_campaign_products_price_not_negative CHECK (promo_price_cents >= 0)
);
CREATE INDEX IF NOT EXISTS revalida_campaign_products_product_idx ON public.revalida_campaign_products (product_id);

ALTER TABLE public.revalida_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.revalida_campaign_products ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.revalida_campaigns, public.revalida_campaign_products FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.revalida_campaigns, public.revalida_campaign_products TO service_role;

-- ── 3. the price in force (database twin of lib/catalog/pricing.ts) ──────────
-- Regular price at a moment: the programmed permanent change counts from its own instant.
CREATE OR REPLACE FUNCTION public.product_regular_price_cents(p_product_id smallint, p_at timestamptz DEFAULT now())
RETURNS integer LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN p.next_price_at IS NOT NULL AND p.next_price_at <= p_at THEN p.next_price_cents ELSE p.price_cents END
    FROM revalida_products p WHERE p.id = p_product_id
$$;

-- The offer in force: regular price, price charged, and the campaign behind it (NULL = none).
-- A campaign counts only when published, inside its window, and strictly below the regular
-- price. Two at once (the admin refuses that overlap): the lower price wins, then the newer one.
CREATE OR REPLACE FUNCTION public.product_offer(p_product_id smallint, p_at timestamptz DEFAULT now())
RETURNS TABLE(regular_cents integer, price_cents integer, campaign_id integer, campaign_ends_at timestamptz)
LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $$
DECLARE
  v_regular integer;
BEGIN
  v_regular := product_regular_price_cents(p_product_id, p_at);
  IF v_regular IS NULL THEN RETURN; END IF;
  RETURN QUERY
    SELECT v_regular, COALESCE(o.promo_price_cents, v_regular), o.id, o.ends_at
      FROM (SELECT 1) one
      LEFT JOIN LATERAL (
        SELECT c.id, c.ends_at, cp.promo_price_cents
          FROM revalida_campaign_products cp
          JOIN revalida_campaigns c ON c.id = cp.campaign_id
         WHERE cp.product_id = p_product_id
           AND c.status = 'published'
           AND c.starts_at <= p_at AND p_at < c.ends_at
           AND cp.promo_price_cents < v_regular
         ORDER BY cp.promo_price_cents ASC, c.id DESC
         LIMIT 1
      ) o ON true;
END;
$$;

-- Can this product be bought now? Published, inside its sale window, priced, and its turma(s)
-- active and not archived.
CREATE OR REPLACE FUNCTION public.product_on_sale(p_product_id smallint, p_at timestamptz DEFAULT now())
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1
      FROM revalida_products p
      JOIN cohorts c1 ON c1.id = p.first_cohort_id
      LEFT JOIN cohorts c2 ON c2.id = p.second_cohort_id
     WHERE p.id = p_product_id
       AND p.status = 'published'
       AND product_regular_price_cents(p.id, p_at) IS NOT NULL
       AND (p.sale_starts_at IS NULL OR p.sale_starts_at <= p_at)
       AND (p.sale_ends_at IS NULL OR p.sale_ends_at > p_at)
       AND c1.active AND c1.archived_at IS NULL
       AND (p.second_cohort_id IS NULL OR (c2.active AND c2.archived_at IS NULL))
  )
$$;

REVOKE EXECUTE ON FUNCTION public.product_regular_price_cents(smallint, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.product_offer(smallint, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.product_on_sale(smallint, timestamptz) FROM PUBLIC, anon, authenticated;

-- ── 4. the switch, and the mirror while the turmas are the source ────────────
INSERT INTO public.site_settings (key, value) VALUES ('catalog_source', 'turmas')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.catalog_source()
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN (SELECT value FROM site_settings WHERE key = 'catalog_source') = 'produtos' THEN 'produtos' ELSE 'turmas' END
$$;

CREATE OR REPLACE FUNCTION public.cohorts_mirror_commerce_to_product()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF catalog_source() <> 'turmas' THEN RETURN NEW; END IF;
  UPDATE revalida_products p
     SET price_cents   = NEW.price_cents,
         status        = CASE WHEN NEW.is_for_sale AND NEW.price_cents IS NOT NULL THEN 'published'
                              WHEN p.status = 'published' THEN 'closed' ELSE p.status END,
         sale_ends_at  = NEW.sale_ends_at,
         display_order = COALESCE(NEW.display_order, 0)
   WHERE p.kind = 'revalida' AND p.first_cohort_id = NEW.id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.cohorts_mirror_commerce_to_product() FROM PUBLIC, anon, authenticated;

-- Named to fire AFTER cohorts_sync_individual_product_trg (triggers run in name order): on a new
-- turma the product row must exist before it can be mirrored.
DROP TRIGGER IF EXISTS cohorts_z_mirror_commerce_to_product_trg ON public.cohorts;
CREATE TRIGGER cohorts_z_mirror_commerce_to_product_trg
  AFTER INSERT OR UPDATE OF price_cents, is_for_sale, sale_ends_at, display_order ON public.cohorts
  FOR EACH ROW EXECUTE FUNCTION public.cohorts_mirror_commerce_to_product();

-- First mirror (only while the turmas are the source; a re-run after the switch changes nothing).
UPDATE public.revalida_products p
   SET price_cents   = c.price_cents,
       status        = CASE WHEN c.is_for_sale AND c.price_cents IS NOT NULL THEN 'published'
                            WHEN p.status = 'published' THEN 'closed' ELSE p.status END,
       sale_ends_at  = c.sale_ends_at,
       display_order = COALESCE(c.display_order, 0)
  FROM public.cohorts c
 WHERE p.kind = 'revalida' AND c.id = p.first_cohort_id AND public.catalog_source() = 'turmas';

NOTIFY pgrst, 'reload schema';
