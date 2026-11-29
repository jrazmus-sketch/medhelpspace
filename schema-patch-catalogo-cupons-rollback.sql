-- Rollback of schema-patch-catalogo-cupons.sql: preview_coupon / redeem_coupon exactly as they were
-- before it (they read the turma directly), and the helper dropped. Safe at any time while
-- site_settings.catalog_source = 'turmas'; with 'produtos', flip the switch back FIRST.

CREATE OR REPLACE FUNCTION public.preview_coupon(p_code text, p_cohort_slug text, p_base_amount_cents integer)
 RETURNS TABLE(coupon_id bigint, discount_cents integer, final_amount_cents integer, is_full_discount boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_coupon coupons%ROWTYPE;
  v_discount_cents INTEGER;
  v_final_cents INTEGER;
  v_list_cents INTEGER;
BEGIN
  IF cohort_coupons_blocked(p_cohort_slug) THEN RAISE EXCEPTION 'COUPON_BLOCKED_BY_PROMOTION'; END IF;

  SELECT * INTO v_coupon FROM coupons WHERE UPPER(code) = UPPER(p_code);
  IF NOT FOUND THEN RAISE EXCEPTION 'COUPON_NOT_FOUND'; END IF;
  IF NOT v_coupon.active THEN RAISE EXCEPTION 'COUPON_INACTIVE'; END IF;
  IF v_coupon.starts_at IS NOT NULL AND v_coupon.starts_at > now()
    THEN RAISE EXCEPTION 'COUPON_NOT_YET_VALID'; END IF;
  IF v_coupon.expires_at IS NOT NULL AND v_coupon.expires_at < now()
    THEN RAISE EXCEPTION 'COUPON_EXPIRED'; END IF;
  IF v_coupon.max_redemptions IS NOT NULL
     AND v_coupon.redemptions_used >= v_coupon.max_redemptions
    THEN RAISE EXCEPTION 'COUPON_FULLY_REDEEMED'; END IF;
  IF v_coupon.applies_to_cohort_slugs IS NOT NULL
     AND NOT (p_cohort_slug = ANY(v_coupon.applies_to_cohort_slugs))
    THEN RAISE EXCEPTION 'COUPON_NOT_VALID_FOR_COHORT'; END IF;
  -- Not combinable while the promo is on â€” by the DB's clock OR because the caller already
  -- priced the turma below its list price (a base under price_cents IS the promo price).
  -- The second test closes the boundary race: the app read the sale at 23:59:59, the RPC
  -- runs at 00:00:00 â€” without it, the coupon would stack on the sale price.
  SELECT c.price_cents INTO v_list_cents FROM cohorts c WHERE c.slug = p_cohort_slug;
  IF NOT v_coupon.combinable_with_offers
     AND (cohort_sale_price_active(p_cohort_slug)
          OR (v_list_cents IS NOT NULL AND p_base_amount_cents < v_list_cents))
    THEN RAISE EXCEPTION 'COUPON_NOT_COMBINABLE'; END IF;

  IF v_coupon.discount_type = 'percent' THEN
    v_discount_cents := (p_base_amount_cents * v_coupon.discount_value) / 100;
  ELSE
    v_discount_cents := LEAST(v_coupon.discount_value, p_base_amount_cents);
  END IF;
  v_final_cents := GREATEST(p_base_amount_cents - v_discount_cents, 0);

  RETURN QUERY SELECT
    v_coupon.id,
    v_discount_cents,
    v_final_cents,
    (v_final_cents = 0) AS is_full_discount;
END;
$function$;

CREATE OR REPLACE FUNCTION public.redeem_coupon(p_code text, p_user_id uuid, p_cohort_slug text, p_base_amount_cents integer)
 RETURNS TABLE(coupon_id bigint, redemption_id bigint, discount_cents integer, final_amount_cents integer, is_full_discount boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_coupon coupons%ROWTYPE;
  v_user_uses INTEGER;
  v_discount_cents INTEGER;
  v_final_cents INTEGER;
  v_redemption_id BIGINT;
  v_list_cents INTEGER;
BEGIN
  IF cohort_coupons_blocked(p_cohort_slug) THEN RAISE EXCEPTION 'COUPON_BLOCKED_BY_PROMOTION'; END IF;

  -- Lock the coupon row so concurrent redemptions serialize on it.
  SELECT * INTO v_coupon FROM coupons
  WHERE UPPER(code) = UPPER(p_code) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COUPON_NOT_FOUND'; END IF;
  IF NOT v_coupon.active THEN RAISE EXCEPTION 'COUPON_INACTIVE'; END IF;
  IF v_coupon.starts_at IS NOT NULL AND v_coupon.starts_at > now()
    THEN RAISE EXCEPTION 'COUPON_NOT_YET_VALID'; END IF;
  IF v_coupon.expires_at IS NOT NULL AND v_coupon.expires_at < now()
    THEN RAISE EXCEPTION 'COUPON_EXPIRED'; END IF;
  IF v_coupon.max_redemptions IS NOT NULL
     AND v_coupon.redemptions_used >= v_coupon.max_redemptions
    THEN RAISE EXCEPTION 'COUPON_FULLY_REDEEMED'; END IF;
  IF v_coupon.applies_to_cohort_slugs IS NOT NULL
     AND NOT (p_cohort_slug = ANY(v_coupon.applies_to_cohort_slugs))
    THEN RAISE EXCEPTION 'COUPON_NOT_VALID_FOR_COHORT'; END IF;
  -- Not combinable while the promo is on â€” by the DB's clock OR because the caller already
  -- priced the turma below its list price (a base under price_cents IS the promo price).
  -- The second test closes the boundary race: the app read the sale at 23:59:59, the RPC
  -- runs at 00:00:00 â€” without it, the coupon would stack on the sale price.
  SELECT c.price_cents INTO v_list_cents FROM cohorts c WHERE c.slug = p_cohort_slug;
  IF NOT v_coupon.combinable_with_offers
     AND (cohort_sale_price_active(p_cohort_slug)
          OR (v_list_cents IS NOT NULL AND p_base_amount_cents < v_list_cents))
    THEN RAISE EXCEPTION 'COUPON_NOT_COMBINABLE'; END IF;

  -- Per-user limit (NULL = unlimited). Table alias is required: the bare
  -- column name coupon_id is ambiguous with this function's OUT parameter.
  IF v_coupon.max_uses_per_user IS NOT NULL THEN
    SELECT COUNT(*) INTO v_user_uses FROM coupon_redemptions cr
    WHERE cr.coupon_id = v_coupon.id AND cr.user_id = p_user_id;
    IF v_user_uses >= v_coupon.max_uses_per_user
      THEN RAISE EXCEPTION 'COUPON_ALREADY_USED'; END IF;
  END IF;

  IF v_coupon.discount_type = 'percent' THEN
    v_discount_cents := (p_base_amount_cents * v_coupon.discount_value) / 100;
  ELSE
    v_discount_cents := LEAST(v_coupon.discount_value, p_base_amount_cents);
  END IF;
  v_final_cents := GREATEST(p_base_amount_cents - v_discount_cents, 0);

  INSERT INTO coupon_redemptions (coupon_id, user_id, amount_discount_cents)
  VALUES (v_coupon.id, p_user_id, v_discount_cents)
  RETURNING id INTO v_redemption_id;

  UPDATE coupons
  SET redemptions_used = redemptions_used + 1
  WHERE id = v_coupon.id;

  RETURN QUERY SELECT
    v_coupon.id,
    v_redemption_id,
    v_discount_cents,
    v_final_cents,
    (v_final_cents = 0) AS is_full_discount;
END;
$function$;

DROP FUNCTION IF EXISTS public.sale_terms_for_slug(text);
NOTIFY pgrst, 'reload schema';
