-- schema-patch-60d-etapa3-catalogo.sql — MedHelp 60D independente, Etapa 3 (Catálogo, campanhas e checkout).
-- Karina 2026-12-08 19:10Z (authorized in the TEST ENVIRONMENT only). Requires schema-patch-60d-etapa1-acesso.sql.
--
-- What it adds (nothing public changes: no 60D product exists until an admin creates one, and a new 60D
-- product is born WITHOUT sales authorization, while the general switch stays off):
--   1. revalida_products.kind 'medhelp_60d' — one edition, at most one 60D product per edition.
--   2. Commercial availability, separate from visibility and from rights:
--        status (draft / published / closed)  = visibility, as for every product;
--        sales_authorized (per product)       = Karina's commercial authorization / suspension;
--        site_settings.medhelp60_independente_ativo = general commercial switch.
--      A 60D product can be bought only with ALL of them + its sale window (medhelp60_product_sellable).
--      None of them is ever read by an access rule: rights come from the enrollment only.
--   3. No struck price, no percentage for a 60D product (forced by the database).
--   4. Texts of each moment of the campaign (pre-sale / launch), draftable like the other texts.
--   5. The 60D launch campaign: its END is derived — the LATER of the opening of the intensive and the
--      end of its minimum duration (admin-configurable, default 7 days), never after the end of sales.
--      Before the opening a change of the exam date recalculates it; after the opening, or once ended,
--      a date change never moves, restarts or reactivates it.
--   6. Purchase blocks for the same edition (existing 60D enrollment, regular enrollment, a Plus or a
--      launch passage covering it, a paid order of it), also before the opening — enforced by the
--      checkout, the charge route, the payment confirmation AND by a trigger on orders.
--   7. An enrollment created by an order follows THAT order's product: a 60D order can never become
--      the full preparation, whatever the writer sends ("no product = completo" only for an
--      administrative grant or a legacy turma order without product).
--   8. A refund / chargeback of a 60D order removes only the enrollment that order created.
--   9. Members can no longer read 60D products through the API (staff can).
-- Rollback: schema-patch-60d-etapa3-catalogo-rollback.sql (refuses to run once a 60D order exists).

BEGIN;
SET LOCAL lock_timeout = '3s';

-- ── 1. the kind ──────────────────────────────────────────────────────────────
ALTER TABLE public.revalida_products DROP CONSTRAINT IF EXISTS revalida_products_kind_check;
ALTER TABLE public.revalida_products
  ADD CONSTRAINT revalida_products_kind_check CHECK (kind IN ('revalida', 'revalida_plus', 'medhelp_60d'));
ALTER TABLE public.revalida_products DROP CONSTRAINT IF EXISTS revalida_products_editions_match_kind;
ALTER TABLE public.revalida_products
  ADD CONSTRAINT revalida_products_editions_match_kind CHECK ((kind IN ('revalida', 'medhelp_60d')) = (second_cohort_id IS NULL));

CREATE UNIQUE INDEX IF NOT EXISTS revalida_products_one_medhelp60_per_cohort
  ON public.revalida_products (first_cohort_id) WHERE kind = 'medhelp_60d';

-- ── 2. commercial availability + moment texts ───────────────────────────────
ALTER TABLE public.revalida_products
  ADD COLUMN IF NOT EXISTS sales_authorized     boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS sales_authorized_at  timestamptz,
  ADD COLUMN IF NOT EXISTS presale_price_label  text,
  ADD COLUMN IF NOT EXISTS presale_access_text  text,
  ADD COLUMN IF NOT EXISTS presale_note         text,
  ADD COLUMN IF NOT EXISTS launch_price_label   text,
  ADD COLUMN IF NOT EXISTS launch_access_text   text,
  ADD COLUMN IF NOT EXISTS launch_note          text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'revalida_products_moment_texts_length') THEN
    ALTER TABLE public.revalida_products ADD CONSTRAINT revalida_products_moment_texts_length CHECK (
      (presale_price_label IS NULL OR length(presale_price_label) <= 80)
      AND (presale_access_text IS NULL OR length(presale_access_text) <= 160)
      AND (presale_note IS NULL OR length(presale_note) <= 200)
      AND (launch_price_label IS NULL OR length(launch_price_label) <= 80)
      AND (launch_access_text IS NULL OR length(launch_access_text) <= 160)
      AND (launch_note IS NULL OR length(launch_note) <= 200)
    );
  END IF;
END $$;

COMMENT ON COLUMN public.revalida_products.sales_authorized IS
  'Commercial authorization of THIS product (Karina). A MedHelp 60D product is created without it; only a super_admin (or the server) changes it. Suspending sales never touches the rights of students who already bought.';
COMMENT ON COLUMN public.revalida_products.presale_price_label IS 'MedHelp 60D: price label before the opening while the campaign runs. Empty = "Preço exclusivo de pré-venda".';
COMMENT ON COLUMN public.revalida_products.launch_price_label IS 'MedHelp 60D: price label after the opening while the campaign runs. Empty = "Preço especial de lançamento".';

-- The 60D product's own rules, in the database (the admin form cannot bypass them).
CREATE OR REPLACE FUNCTION public.revalida_products_medhelp60_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.kind = 'medhelp_60d') <> (NEW.kind = 'medhelp_60d') THEN
    RAISE EXCEPTION 'MEDHELP60_KIND_CHANGE: a product does not become or stop being MedHelp 60D' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind <> 'medhelp_60d' THEN RETURN NEW; END IF;
  -- Sem preço riscado e sem percentual (Karina 2026-12-08).
  NEW.show_struck_price := false;
  NEW.show_discount_percent := false;
  IF TG_OP = 'INSERT' THEN
    -- Born without commercial authorization, whatever the writer sent.
    NEW.sales_authorized := false;
    NEW.sales_authorized_at := NULL;
  ELSIF NEW.sales_authorized IS DISTINCT FROM OLD.sales_authorized THEN
    -- A signed-in caller must be super_admin; the server (service role, no auth.uid()) checks the role itself.
    IF auth.uid() IS NOT NULL AND public.current_user_role() IS DISTINCT FROM 'super_admin' THEN
      RAISE EXCEPTION 'MEDHELP60_SALES_AUTH_ROLE: only a super_admin authorizes or suspends MedHelp 60D sales' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.sales_authorized AND OLD.sales_authorized_at IS NULL THEN NEW.sales_authorized_at := now(); END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.revalida_products_medhelp60_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS revalida_products_medhelp60_guard_trg ON public.revalida_products;
CREATE TRIGGER revalida_products_medhelp60_guard_trg
  BEFORE INSERT OR UPDATE ON public.revalida_products
  FOR EACH ROW EXECUTE FUNCTION public.revalida_products_medhelp60_guard();

-- General commercial switch (Etapa 1 created it 'false'). Unreadable / anything but 'true' = off.
CREATE OR REPLACE FUNCTION public.medhelp60_commercial_switch_on()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT value FROM public.site_settings WHERE key = 'medhelp60_independente_ativo') = 'true', false)
$$;

-- Can this 60D product be bought at p_at? Switch on + authorized + on sale (published, priced, inside its
-- window, turma active and not archived). Any other kind → false (they keep product_on_sale()).
CREATE OR REPLACE FUNCTION public.medhelp60_product_sellable(p_product_id smallint, p_at timestamptz DEFAULT now())
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((
    SELECT p.kind = 'medhelp_60d' AND p.sales_authorized AND public.medhelp60_commercial_switch_on()
           AND public.product_on_sale(p.id, p_at)
      FROM public.revalida_products p WHERE p.id = p_product_id), false)
$$;

-- ── 3. purchase blocks for the same edition ─────────────────────────────────
-- NULL = may buy; otherwise the reason. Applies before the opening too. p_exclude_order: the order being
-- confirmed — neither its own payment nor the enrollment it already granted is a block (finalize writes the
-- enrollment before it marks the order paid, so a retry, or a second confirmer racing the first, sees that row).
CREATE OR REPLACE FUNCTION public.medhelp60_purchase_block(p_user_id uuid, p_product_id smallint, p_exclude_order uuid DEFAULT NULL)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  e smallint;
BEGIN
  SELECT p.first_cohort_id INTO e FROM public.revalida_products p WHERE p.id = p_product_id AND p.kind = 'medhelp_60d';
  IF NOT FOUND THEN RETURN 'MEDHELP60_NOT_A_60D_PRODUCT'; END IF;
  IF EXISTS (SELECT 1 FROM public.user_cohort_memberships m
              WHERE m.user_id = p_user_id AND m.cohort_id = e AND m.access_level = 'medhelp_60d'
                AND (p_exclude_order IS NULL OR m.source_order_id IS DISTINCT FROM p_exclude_order)) THEN
    RETURN 'MEDHELP60_ALREADY_ENROLLED';
  END IF;
  IF EXISTS (SELECT 1 FROM public.user_cohort_memberships m WHERE m.user_id = p_user_id AND m.cohort_id = e
                AND (p_exclude_order IS NULL OR m.source_order_id IS DISTINCT FROM p_exclude_order)) THEN
    RETURN 'MEDHELP60_HAS_FULL_PREPARATION';
  END IF;
  -- A Revalida Plus (or a launch condition) whose next edition is this one.
  IF EXISTS (SELECT 1 FROM public.user_cohort_memberships m WHERE m.user_id = p_user_id AND m.rollover_to_cohort_id = e
                AND (p_exclude_order IS NULL OR m.source_order_id IS DISTINCT FROM p_exclude_order)) THEN
    RETURN 'MEDHELP60_COVERED_BY_PLUS';
  END IF;
  -- A paid order of this edition (or of a Plus covering it) that is not an enrollment yet.
  IF EXISTS (SELECT 1 FROM public.orders o
               LEFT JOIN public.revalida_products p ON p.id = o.product_id
              WHERE o.user_id = p_user_id AND o.status = 'paid'
                AND o.id IS DISTINCT FROM p_exclude_order
                AND (o.cohort_id = e OR p.second_cohort_id = e)) THEN
    RETURN 'MEDHELP60_PAID_ORDER';
  END IF;
  RETURN NULL;
END $$;

-- The last line of defence: no 60D order is ever written unless the product can be bought and the
-- buyer is not blocked — whatever route, script or tampered request writes it.
CREATE OR REPLACE FUNCTION public.orders_medhelp60_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_kind text;
  v_first smallint;
  v_block text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
     AND NEW.cohort_id IS NOT DISTINCT FROM OLD.cohort_id AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
    RETURN NEW;
  END IF;
  -- Deleting a member (orders.user_id is ON DELETE SET NULL) only blanks the buyer: the order keeps its product, its
  -- edition and its values, so it is not a rewrite. Without this, a member who bought the 60D could not be deleted
  -- (final audit, 2026-12-09).
  IF TG_OP = 'UPDATE' AND NEW.user_id IS NULL AND OLD.user_id IS NOT NULL
     AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id AND NEW.cohort_id IS NOT DISTINCT FROM OLD.cohort_id THEN
    RETURN NEW;
  END IF;
  IF NEW.product_id IS NULL THEN
    -- The snapshot the app writes (lib/product-snapshot.ts) keeps the kind under product.kind.
    IF COALESCE(NEW.product_snapshot -> 'product' ->> 'kind', NEW.product_snapshot ->> 'kind') = 'medhelp_60d' THEN
      RAISE EXCEPTION 'MEDHELP60_ORDER_WITHOUT_PRODUCT' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT p.kind, p.first_cohort_id INTO v_kind, v_first FROM public.revalida_products p WHERE p.id = NEW.product_id;
  IF v_kind IS DISTINCT FROM 'medhelp_60d' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'MEDHELP60_ORDER_REWRITE: an order does not change into a MedHelp 60D order' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.cohort_id IS DISTINCT FROM v_first THEN
    RAISE EXCEPTION 'MEDHELP60_ORDER_EDITION' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT public.medhelp60_product_sellable(NEW.product_id) THEN
    RAISE EXCEPTION 'MEDHELP60_NOT_FOR_SALE' USING ERRCODE = 'check_violation';
  END IF;
  v_block := public.medhelp60_purchase_block(NEW.user_id, NEW.product_id, NEW.id);
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION '%', v_block USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.orders_medhelp60_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS orders_medhelp60_guard_trg ON public.orders;
CREATE TRIGGER orders_medhelp60_guard_trg
  BEFORE INSERT OR UPDATE OF product_id, cohort_id, user_id ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_medhelp60_guard();

-- ── 4. an enrollment created by an order follows that order's product ───────
-- Replaces the Etapa 1 body. Added at the top: when the row was created by a MedHelp 60D ORDER (its product
-- is medhelp_60d, or an order without product whose snapshot says medhelp_60d), the order decides — the
-- row gets that product and the level medhelp_60d, or NULL (no access, listed by the admin alert) when the
-- product is missing. Whatever product or level the writer sends, a 60D order never becomes the full
-- preparation. Every other row follows the unchanged Etapa 1 rule below (the product decides; no product =
-- the writer's value: an administrative grant or a legacy turma order, both written as 'completo').
CREATE OR REPLACE FUNCTION public.ucm_derive_access_level()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  o record;
BEGIN
  IF NEW.source_order_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.source_order_id IS DISTINCT FROM OLD.source_order_id
          OR NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.access_level IS DISTINCT FROM OLD.access_level) THEN
    SELECT ord.product_id, COALESCE(ord.product_snapshot -> 'product' ->> 'kind', ord.product_snapshot ->> 'kind') AS snap_kind, p.kind AS product_kind INTO o
      FROM public.orders ord LEFT JOIN public.revalida_products p ON p.id = ord.product_id
     WHERE ord.id = NEW.source_order_id;
    IF FOUND AND o.product_kind = 'medhelp_60d' THEN
      NEW.product_id := o.product_id;
      NEW.access_level := 'medhelp_60d';
      RETURN NEW;
    ELSIF FOUND AND o.product_kind IS NULL AND o.snap_kind = 'medhelp_60d' THEN
      NEW.access_level := NULL;
      RETURN NEW;
    END IF;
  END IF;
  IF NEW.product_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.access_level IS DISTINCT FROM OLD.access_level) THEN
    NEW.access_level := public.access_level_for_product(NEW.product_id);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ucm_derive_access_level() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ucm_derive_access_level_trg ON public.user_cohort_memberships;
CREATE TRIGGER ucm_derive_access_level_trg
  BEFORE INSERT OR UPDATE OF product_id, access_level, source_order_id ON public.user_cohort_memberships
  FOR EACH ROW EXECUTE FUNCTION public.ucm_derive_access_level();

-- ── 5. refunds and chargebacks of a 60D order ───────────────────────────────
-- Same function as schema-patch-revalida-plus-passage.sql, with ONE added branch at the top: a 60D order
-- removes only the enrollment IT created (source_order_id), or hands that enrollment to another paid
-- order of the same 60D product. It never touches a row without an order (an administrative grant) nor a
-- row of another product. Every other order follows the unchanged body below.
CREATE OR REPLACE FUNCTION public.revoke_membership_for_order(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  o record;
  x record;
  v_target smallint;
  v_removed int := 0;
  v_n int;
BEGIN
  SELECT id, user_id, cohort_id, promotion_id, product_id INTO o FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('result', 'order_not_found', 'removed', 0);
  END IF;

  IF EXISTS (SELECT 1 FROM public.revalida_products p WHERE p.id = o.product_id AND p.kind = 'medhelp_60d') THEN
    SELECT y.id INTO x
      FROM public.orders y
     WHERE y.user_id = o.user_id AND y.cohort_id = o.cohort_id AND y.product_id = o.product_id
       AND y.status = 'paid' AND y.id <> o.id
     ORDER BY y.created_at DESC
     LIMIT 1;
    IF FOUND THEN
      UPDATE public.user_cohort_memberships m SET source_order_id = x.id
       WHERE m.user_id = o.user_id AND m.source_order_id = o.id;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      RETURN jsonb_build_object('result', 'kept', 'removed', 0, 'kept_rows', v_n, 'kept_by_order_id', x.id);
    END IF;
    DELETE FROM public.user_cohort_memberships m WHERE m.user_id = o.user_id AND m.source_order_id = o.id;
    GET DIAGNOSTICS v_removed = ROW_COUNT;
    RETURN jsonb_build_object('result', 'revoked', 'removed', v_removed);
  END IF;

  -- Another paid order of the same turma; one for the SAME product is preferred.
  SELECT y.id, y.product_id, y.promotion_id INTO x
    FROM public.orders y
   WHERE y.user_id = o.user_id AND y.cohort_id = o.cohort_id
     AND y.status = 'paid' AND y.id <> o.id
   ORDER BY (y.product_id IS NOT DISTINCT FROM o.product_id) DESC, y.created_at DESC
   LIMIT 1;

  IF FOUND THEN
    -- What the remaining order entitles to after its turma: a Plus second edition, a launch
    -- condition's next turma, or nothing.
    SELECT COALESCE(
             (SELECT p.second_cohort_id FROM public.revalida_products p
               WHERE p.id = x.product_id AND p.kind = 'revalida_plus'),
             (SELECT cp.rollover_to_cohort_id FROM public.cohort_promotions cp WHERE cp.id = x.promotion_id))
      INTO v_target;

    -- A row this order granted that already left the order's turma is not covered by the other order.
    DELETE FROM public.user_cohort_memberships m
     WHERE m.user_id = o.user_id AND m.cohort_id <> o.cohort_id
       AND (m.source_order_id = o.id
            OR (o.promotion_id IS NOT NULL AND m.promotion_id = o.promotion_id
                AND m.rolled_over_from_cohort_id = o.cohort_id AND m.source_order_id IS NULL));
    GET DIAGNOSTICS v_removed = ROW_COUNT;

    -- The row on the order's turma stays, with exactly what the remaining order paid for.
    UPDATE public.user_cohort_memberships m
       SET source_order_id       = x.id,
           product_id            = x.product_id,
           promotion_id          = x.promotion_id,
           rollover_to_cohort_id = CASE
             WHEN v_target IS NULL OR v_target = m.cohort_id THEN NULL
             WHEN EXISTS (SELECT 1 FROM public.user_cohort_memberships z
                           WHERE z.user_id = m.user_id AND z.cohort_id = v_target) THEN NULL
             ELSE v_target END
     WHERE m.user_id = o.user_id AND m.cohort_id = o.cohort_id
       AND (m.source_order_id = o.id OR m.source_order_id IS NULL);
    GET DIAGNOSTICS v_n = ROW_COUNT;

    RETURN jsonb_build_object('result', 'kept', 'removed', v_removed, 'kept_rows', v_n, 'kept_by_order_id', x.id);
  END IF;

  DELETE FROM public.user_cohort_memberships m
   WHERE m.user_id = o.user_id
     AND (
       m.source_order_id = o.id
       OR (m.cohort_id = o.cohort_id AND m.source_order_id IS NULL)
       OR (o.promotion_id IS NOT NULL AND m.promotion_id = o.promotion_id
           AND m.rolled_over_from_cohort_id = o.cohort_id AND m.source_order_id IS NULL)
     );
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN jsonb_build_object('result', 'revoked', 'removed', v_removed);
END $$;
REVOKE ALL ON FUNCTION public.revoke_membership_for_order(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_membership_for_order(uuid) TO service_role;

-- ── 6. the 60D launch campaign: a derived end ───────────────────────────────
ALTER TABLE public.revalida_campaigns
  ADD COLUMN IF NOT EXISTS end_rule            text NOT NULL DEFAULT 'fixed',
  ADD COLUMN IF NOT EXISTS min_duration_days   smallint,
  ADD COLUMN IF NOT EXISTS derived_opening_at  timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'revalida_campaigns_end_rule_check') THEN
    ALTER TABLE public.revalida_campaigns
      ADD CONSTRAINT revalida_campaigns_end_rule_check CHECK (end_rule IN ('fixed', 'medhelp60_launch')),
      ADD CONSTRAINT revalida_campaigns_min_duration CHECK (
        end_rule = 'fixed' OR (min_duration_days IS NOT NULL AND min_duration_days BETWEEN 1 AND 60));
  END IF;
END $$;
COMMENT ON COLUMN public.revalida_campaigns.end_rule IS
  'fixed = ends_at as typed. medhelp60_launch = ends_at derived: the LATER of the opening of the MedHelp 60D (unlock date, 00:00 Brasília) and starts_at + min_duration_days, never after the product''s sale end. Recalculated by a date change only before the opening; an ended campaign is never reactivated.';
COMMENT ON COLUMN public.revalida_campaigns.derived_opening_at IS
  'The opening instant used in the last calculation of a medhelp60_launch campaign.';

-- The opening instant of a 60D product's edition (00:00 in Brasília of the unlock date), or NULL.
CREATE OR REPLACE FUNCTION public.medhelp60_opening_at(p_product_id smallint)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (a.unlock_date::timestamp AT TIME ZONE 'America/Sao_Paulo')
    FROM public.revalida_products p
    JOIN public.cohort_module_access a ON a.cohort_id = p.first_cohort_id AND a.content_module_id = public.medhelp60_module_id()
   WHERE p.id = p_product_id
$$;

-- The end the rule gives (no write). NULL when the campaign has no 60D product yet.
CREATE OR REPLACE FUNCTION public.medhelp60_campaign_end(p_starts_at timestamptz, p_min_days smallint, p_product_id smallint)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN p.sale_ends_at IS NULL
              THEN GREATEST(public.medhelp60_opening_at(p.id), p_starts_at + make_interval(days => p_min_days))
              ELSE LEAST(p.sale_ends_at,
                         GREATEST(public.medhelp60_opening_at(p.id), p_starts_at + make_interval(days => p_min_days)))
         END
    FROM public.revalida_products p
   WHERE p.id = p_product_id AND p.kind = 'medhelp_60d'
$$;

-- Recalculates a launch campaign. p_cause: 'admin' (its own fields changed), 'link' (product attached),
-- 'date' (exam / unlock date moved), 'sale_end' (product's end of sales changed).
--   · ended (status 'ended' or ends_at already past)  → never recalculated: an ended campaign is never reactivated;
--   · 'date' after the opening known at the last calculation, with the campaign started → unchanged: after the
--     opening a date change never moves or restarts the campaign (Karina §9);
--   · a result not after starts_at → unchanged for an automatic cause (the date change itself must not fail);
--     refused for an admin change.
CREATE OR REPLACE FUNCTION public.medhelp60_campaign_recompute(p_campaign_id integer, p_cause text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c record;
  v_product smallint;
  v_end timestamptz;
BEGIN
  SELECT * INTO c FROM public.revalida_campaigns WHERE id = p_campaign_id FOR UPDATE;
  IF NOT FOUND OR c.end_rule <> 'medhelp60_launch' THEN RETURN; END IF;
  IF c.status = 'ended' OR (c.derived_opening_at IS NOT NULL AND c.ends_at <= now()) THEN RETURN; END IF;
  IF p_cause = 'date' AND c.derived_opening_at IS NOT NULL AND c.derived_opening_at <= now() AND c.starts_at <= now() THEN
    RETURN;
  END IF;
  SELECT cp.product_id INTO v_product FROM public.revalida_campaign_products cp WHERE cp.campaign_id = c.id LIMIT 1;
  IF v_product IS NULL THEN RETURN; END IF;
  v_end := public.medhelp60_campaign_end(c.starts_at, c.min_duration_days, v_product);
  IF v_end IS NULL OR v_end <= c.starts_at THEN
    IF p_cause = 'admin' THEN
      RAISE EXCEPTION 'MEDHELP60_CAMPAIGN_NO_TIME: the sale ends before the campaign could run' USING ERRCODE = 'check_violation';
    END IF;
    RETURN;
  END IF;
  PERFORM set_config('mhs.medhelp60_campaign_recompute', 'on', true);
  UPDATE public.revalida_campaigns
     SET ends_at = v_end, derived_opening_at = public.medhelp60_opening_at(v_product), updated_at = now()
   WHERE id = c.id;
  PERFORM set_config('mhs.medhelp60_campaign_recompute', 'off', true);
END $$;

-- A launch campaign's end is never typed: on an admin write it is recalculated (or kept, if ended).
CREATE OR REPLACE FUNCTION public.revalida_campaigns_medhelp60_end()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_product smallint;
  v_end timestamptz;
BEGIN
  IF current_setting('mhs.medhelp60_campaign_recompute', true) = 'on' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.end_rule = 'medhelp60_launch' AND NEW.end_rule <> 'medhelp60_launch'
     AND OLD.derived_opening_at IS NOT NULL AND OLD.ends_at <= now() THEN
    RAISE EXCEPTION 'MEDHELP60_CAMPAIGN_ENDED: an ended launch campaign is not reopened' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.end_rule <> 'medhelp60_launch' THEN
    -- A MedHelp 60D product is only ever in a launch campaign (its end is derived, never typed).
    IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM public.revalida_campaign_products cp
                                      JOIN public.revalida_products p ON p.id = cp.product_id
                                     WHERE cp.campaign_id = NEW.id AND p.kind = 'medhelp_60d') THEN
      RAISE EXCEPTION 'MEDHELP60_CAMPAIGN_RULE: a MedHelp 60D product is only in a launch campaign' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- Ended → frozen (end and opening as they were).
  IF TG_OP = 'UPDATE' AND OLD.end_rule = 'medhelp60_launch'
     AND (OLD.status = 'ended' OR (OLD.derived_opening_at IS NOT NULL AND OLD.ends_at <= now())) THEN
    NEW.ends_at := OLD.ends_at;
    NEW.derived_opening_at := OLD.derived_opening_at;
    NEW.starts_at := OLD.starts_at;
    NEW.min_duration_days := OLD.min_duration_days;
    RETURN NEW;
  END IF;
  SELECT cp.product_id INTO v_product FROM public.revalida_campaign_products cp WHERE cp.campaign_id = NEW.id LIMIT 1;
  IF v_product IS NULL THEN
    -- No product yet (it is attached right after the campaign is created): provisional end.
    NEW.ends_at := NEW.starts_at + make_interval(days => NEW.min_duration_days);
    NEW.derived_opening_at := NULL;
    RETURN NEW;
  END IF;
  v_end := public.medhelp60_campaign_end(NEW.starts_at, NEW.min_duration_days, v_product);
  IF v_end IS NULL OR v_end <= NEW.starts_at THEN
    RAISE EXCEPTION 'MEDHELP60_CAMPAIGN_NO_TIME: the sale ends before the campaign could run' USING ERRCODE = 'check_violation';
  END IF;
  NEW.ends_at := v_end;
  NEW.derived_opening_at := public.medhelp60_opening_at(v_product);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.revalida_campaigns_medhelp60_end() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS revalida_campaigns_medhelp60_end_trg ON public.revalida_campaigns;
CREATE TRIGGER revalida_campaigns_medhelp60_end_trg
  BEFORE INSERT OR UPDATE ON public.revalida_campaigns
  FOR EACH ROW EXECUTE FUNCTION public.revalida_campaigns_medhelp60_end();

-- A launch campaign covers exactly ONE MedHelp 60D product.
CREATE OR REPLACE FUNCTION public.revalida_campaign_products_medhelp60()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rule text;
BEGIN
  SELECT end_rule INTO v_rule FROM public.revalida_campaigns WHERE id = NEW.campaign_id;
  IF v_rule = 'medhelp60_launch' THEN
    IF NOT EXISTS (SELECT 1 FROM public.revalida_products p WHERE p.id = NEW.product_id AND p.kind = 'medhelp_60d') THEN
      RAISE EXCEPTION 'MEDHELP60_CAMPAIGN_PRODUCT: a launch campaign is for a MedHelp 60D product' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM public.revalida_campaign_products cp
                WHERE cp.campaign_id = NEW.campaign_id AND cp.product_id <> NEW.product_id) THEN
      RAISE EXCEPTION 'MEDHELP60_CAMPAIGN_ONE_PRODUCT: a launch campaign covers one product' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.revalida_products p WHERE p.id = NEW.product_id AND p.kind = 'medhelp_60d') THEN
    RAISE EXCEPTION 'MEDHELP60_CAMPAIGN_RULE: a MedHelp 60D product is only in a launch campaign' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.revalida_campaign_products_medhelp60() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS revalida_campaign_products_medhelp60_trg ON public.revalida_campaign_products;
CREATE TRIGGER revalida_campaign_products_medhelp60_trg
  BEFORE INSERT OR UPDATE ON public.revalida_campaign_products
  FOR EACH ROW EXECUTE FUNCTION public.revalida_campaign_products_medhelp60();

CREATE OR REPLACE FUNCTION public.revalida_campaign_products_medhelp60_after()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.medhelp60_campaign_recompute(NEW.campaign_id, 'link');
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.revalida_campaign_products_medhelp60_after() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS revalida_campaign_products_medhelp60_after_trg ON public.revalida_campaign_products;
CREATE TRIGGER revalida_campaign_products_medhelp60_after_trg
  AFTER INSERT OR UPDATE OF product_id ON public.revalida_campaign_products
  FOR EACH ROW EXECUTE FUNCTION public.revalida_campaign_products_medhelp60_after();

-- The exam date moved (unlock date of the 60D module) → launch campaigns of that edition.
CREATE OR REPLACE FUNCTION public.medhelp60_campaigns_follow_unlock()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
BEGIN
  IF NEW.content_module_id <> public.medhelp60_module_id() OR NEW.unlock_date IS NOT DISTINCT FROM OLD.unlock_date THEN
    RETURN NULL;
  END IF;
  FOR r IN SELECT DISTINCT c.id FROM public.revalida_campaigns c
             JOIN public.revalida_campaign_products cp ON cp.campaign_id = c.id
             JOIN public.revalida_products p ON p.id = cp.product_id
            WHERE p.kind = 'medhelp_60d' AND p.first_cohort_id = NEW.cohort_id AND c.end_rule = 'medhelp60_launch' LOOP
    PERFORM public.medhelp60_campaign_recompute(r.id, 'date');
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.medhelp60_campaigns_follow_unlock() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS cohort_module_access_medhelp60_campaigns_trg ON public.cohort_module_access;
CREATE TRIGGER cohort_module_access_medhelp60_campaigns_trg
  AFTER UPDATE OF unlock_date ON public.cohort_module_access
  FOR EACH ROW EXECUTE FUNCTION public.medhelp60_campaigns_follow_unlock();

-- The product's end of sales moved → its launch campaigns (never past the end of sales).
CREATE OR REPLACE FUNCTION public.medhelp60_campaigns_follow_sale_end()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
BEGIN
  IF NEW.kind <> 'medhelp_60d' OR NEW.sale_ends_at IS NOT DISTINCT FROM OLD.sale_ends_at THEN RETURN NULL; END IF;
  FOR r IN SELECT DISTINCT c.id FROM public.revalida_campaigns c
             JOIN public.revalida_campaign_products cp ON cp.campaign_id = c.id
            WHERE cp.product_id = NEW.id AND c.end_rule = 'medhelp60_launch' LOOP
    PERFORM public.medhelp60_campaign_recompute(r.id, 'sale_end');
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.medhelp60_campaigns_follow_sale_end() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS revalida_products_medhelp60_campaigns_trg ON public.revalida_products;
CREATE TRIGGER revalida_products_medhelp60_campaigns_trg
  AFTER UPDATE OF sale_ends_at ON public.revalida_products
  FOR EACH ROW EXECUTE FUNCTION public.medhelp60_campaigns_follow_sale_end();

-- ── 7. moment texts in the text drafts (same mechanism, six more columns) ───
CREATE OR REPLACE FUNCTION public.revalida_product_text_columns()
RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT ARRAY['name', 'tagline', 'description', 'access_text', 'd60_text', 'price_note', 'cta_text',
               'pay_headline_text', 'pay_below_text', 'pay_total_text',
               'presale_price_label', 'presale_access_text', 'presale_note',
               'launch_price_label', 'launch_access_text', 'launch_note']::text[];
$$;

CREATE OR REPLACE FUNCTION public.revalida_product_public_texts(p_product_id smallint)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'name', p.name, 'tagline', p.tagline, 'description', p.description, 'access_text', p.access_text,
    'd60_text', p.d60_text, 'price_note', p.price_note, 'cta_text', p.cta_text,
    'pay_headline_text', p.pay_headline_text, 'pay_below_text', p.pay_below_text, 'pay_total_text', p.pay_total_text,
    'presale_price_label', p.presale_price_label, 'presale_access_text', p.presale_access_text, 'presale_note', p.presale_note,
    'launch_price_label', p.launch_price_label, 'launch_access_text', p.launch_access_text, 'launch_note', p.launch_note)
    FROM revalida_products p WHERE p.id = p_product_id;
$$;

-- Same body as schema-patch-catalogo-rascunho-textos.sql; the UPDATE lists the six moment columns too.
CREATE OR REPLACE FUNCTION public.revalida_product_text_draft_publish(p_product_id smallint, p_actor uuid, p_resolutions jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_cols text[] := revalida_product_text_columns();
  v_d record;
  v_pub jsonb;
  v_col text;
  v_draft jsonb; v_base jsonb; v_cur jsonb;
  v_res text;
  v_apply jsonb := '{}'::jsonb;
  v_changes jsonb := '{}'::jsonb;
  v_conflicts jsonb := '[]'::jsonb;
  v_kept jsonb := '[]'::jsonb;
  v_forced jsonb := '[]'::jsonb;
  v_slug text;
BEGIN
  SELECT slug INTO v_slug FROM revalida_products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'no_draft'); END IF;
  SELECT * INTO v_d FROM revalida_product_text_drafts WHERE product_id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'no_draft'); END IF;
  v_pub := revalida_product_public_texts(p_product_id);
  p_resolutions := COALESCE(p_resolutions, '{}'::jsonb);

  FOREACH v_col IN ARRAY v_cols LOOP
    IF NOT (v_d.fields ? v_col) THEN CONTINUE; END IF;
    v_draft := COALESCE(v_d.fields -> v_col, 'null'::jsonb);
    v_base := COALESCE(v_d.base -> v_col, 'null'::jsonb);
    v_cur := COALESCE(v_pub -> v_col, 'null'::jsonb);
    IF v_draft = v_base THEN CONTINUE; END IF;
    IF v_draft = v_cur THEN CONTINUE; END IF;
    IF v_cur <> v_base THEN
      v_res := p_resolutions ->> v_col;
      IF v_res = 'public' THEN
        v_kept := v_kept || to_jsonb(v_col);
        CONTINUE;
      ELSIF v_res = 'draft' THEN
        v_forced := v_forced || to_jsonb(v_col);
      ELSE
        v_conflicts := v_conflicts || jsonb_build_object('field', v_col, 'base', v_base, 'public', v_cur, 'draft', v_draft);
        CONTINUE;
      END IF;
    END IF;
    v_apply := v_apply || jsonb_build_object(v_col, v_draft);
    v_changes := v_changes || jsonb_build_object(v_col, jsonb_build_object('before', v_cur, 'after', v_draft));
  END LOOP;

  IF jsonb_array_length(v_conflicts) > 0 THEN
    RETURN jsonb_build_object('status', 'conflict', 'conflicts', v_conflicts);
  END IF;

  IF v_apply <> '{}'::jsonb THEN
    UPDATE revalida_products SET
      name              = CASE WHEN v_apply ? 'name'              THEN v_apply ->> 'name'              ELSE name END,
      tagline           = CASE WHEN v_apply ? 'tagline'           THEN v_apply ->> 'tagline'           ELSE tagline END,
      description       = CASE WHEN v_apply ? 'description'       THEN v_apply ->> 'description'       ELSE description END,
      access_text       = CASE WHEN v_apply ? 'access_text'       THEN v_apply ->> 'access_text'       ELSE access_text END,
      d60_text          = CASE WHEN v_apply ? 'd60_text'          THEN v_apply ->> 'd60_text'          ELSE d60_text END,
      price_note        = CASE WHEN v_apply ? 'price_note'        THEN v_apply ->> 'price_note'        ELSE price_note END,
      cta_text          = CASE WHEN v_apply ? 'cta_text'          THEN v_apply ->> 'cta_text'          ELSE cta_text END,
      pay_headline_text = CASE WHEN v_apply ? 'pay_headline_text' THEN v_apply ->> 'pay_headline_text' ELSE pay_headline_text END,
      pay_below_text    = CASE WHEN v_apply ? 'pay_below_text'    THEN v_apply ->> 'pay_below_text'    ELSE pay_below_text END,
      pay_total_text    = CASE WHEN v_apply ? 'pay_total_text'    THEN v_apply ->> 'pay_total_text'    ELSE pay_total_text END,
      presale_price_label = CASE WHEN v_apply ? 'presale_price_label' THEN v_apply ->> 'presale_price_label' ELSE presale_price_label END,
      presale_access_text = CASE WHEN v_apply ? 'presale_access_text' THEN v_apply ->> 'presale_access_text' ELSE presale_access_text END,
      presale_note        = CASE WHEN v_apply ? 'presale_note'        THEN v_apply ->> 'presale_note'        ELSE presale_note END,
      launch_price_label  = CASE WHEN v_apply ? 'launch_price_label'  THEN v_apply ->> 'launch_price_label'  ELSE launch_price_label END,
      launch_access_text  = CASE WHEN v_apply ? 'launch_access_text'  THEN v_apply ->> 'launch_access_text'  ELSE launch_access_text END,
      launch_note         = CASE WHEN v_apply ? 'launch_note'         THEN v_apply ->> 'launch_note'         ELSE launch_note END
    WHERE id = p_product_id;
  END IF;

  DELETE FROM revalida_product_text_drafts WHERE product_id = p_product_id;
  INSERT INTO admin_audit_log (actor_user_id, action, target_user_id, details)
  VALUES (p_actor, 'product_texts_publish', NULL, jsonb_build_object(
    'product_id', p_product_id, 'slug', v_slug, 'changes', v_changes, 'kept_public', v_kept, 'forced', v_forced));
  RETURN jsonb_build_object('status', 'published', 'changes', v_changes, 'kept_public', v_kept, 'forced', v_forced);
END $$;

-- ── 8. members do not read 60D products through the API ─────────────────────
-- The app reads the catalog with the service role; a signed-in member keeps reading the other products
-- (what they bought), staff read everything.
DROP POLICY IF EXISTS revalida_products_read ON public.revalida_products;
CREATE POLICY revalida_products_read ON public.revalida_products
  FOR SELECT TO authenticated
  USING (kind <> 'medhelp_60d'
         OR public.current_user_role() IN ('super_admin', 'billing_admin', 'content_admin', 'support_admin'));

-- ── grants: server only ──────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.medhelp60_commercial_switch_on() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.medhelp60_product_sellable(smallint, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.medhelp60_purchase_block(uuid, smallint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.medhelp60_opening_at(smallint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.medhelp60_campaign_end(timestamptz, smallint, smallint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.medhelp60_campaign_recompute(integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.medhelp60_commercial_switch_on() TO service_role;
GRANT EXECUTE ON FUNCTION public.medhelp60_product_sellable(smallint, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.medhelp60_purchase_block(uuid, smallint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.medhelp60_opening_at(smallint) TO service_role;
GRANT EXECUTE ON FUNCTION public.medhelp60_campaign_end(timestamptz, smallint, smallint) TO service_role;

-- ── checks ───────────────────────────────────────────────────────────────────
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.revalida_products WHERE kind = 'medhelp_60d' AND sales_authorized) THEN
    RAISE EXCEPTION 'check: a MedHelp 60D product is authorized for sale right after the patch';
  END IF;
  IF EXISTS (SELECT 1 FROM public.revalida_products WHERE kind <> 'medhelp_60d' AND NOT sales_authorized) THEN
    RAISE EXCEPTION 'check: an existing product lost its sales authorization';
  END IF;
  IF public.medhelp60_commercial_switch_on() THEN
    RAISE EXCEPTION 'check: the general switch is on';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
