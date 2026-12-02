-- Rollback of schema-patch-cupons-lancamento-2026-12-05.sql (from *_bk_lancamento_20261205).
-- Coupons: only "active" goes back, and only for coupons the patch switched off that are still off and
-- not archived — a coupon Karina reactivated, deactivated or archived afterwards keeps HER state.
-- Settings: the three funnel codes go back; funnel_flashcards_coupon_code is removed when the patch
-- created it (the Flashcards funnel then follows the welcome coupon again, as before).
-- E-mails: the sent text, name, description and variables of the rewritten templates go back, unless the
-- template was edited after the patch (then it is left and named in a NOTICE).
-- Roll the CODE back only if needed: the code works with both states. Run inside ONE transaction.
SET LOCAL lock_timeout = '3s';
DO $$ BEGIN
  IF to_regclass('public.coupons_bk_lancamento_20261205') IS NULL THEN RAISE EXCEPTION 'backup tables *_bk_lancamento_20261205 not found - nothing changed'; END IF;
END $$;

UPDATE coupons c SET active = true
  FROM coupons_bk_lancamento_20261205 k
 WHERE k.id = c.id AND k.active AND NOT c.active AND c.archived_at IS NULL;

UPDATE site_settings s SET value = k.value, updated_at = now()
  FROM site_settings_bk_lancamento_20261205 k WHERE k.key = s.key AND s.value IS DISTINCT FROM k.value;
DELETE FROM site_settings s
 WHERE s.key = 'funnel_flashcards_coupon_code' AND NOT EXISTS (SELECT 1 FROM site_settings_bk_lancamento_20261205 k WHERE k.key = s.key);

DO $$
DECLARE r record; patched timestamptz;
BEGIN
  -- every row the patch rewrote carries the patch's own timestamp (one transaction = one now())
  SELECT max(e.updated_at) INTO patched FROM email_templates e JOIN email_templates_bk_lancamento_20261205 k ON k.kind = e.kind
   WHERE e.updated_at IS DISTINCT FROM k.updated_at AND e.kind IN ($t$lead-sim-d2$t$, $t$lead-sim-d5$t$, $t$lead-sim-sales-3$t$, $t$lead-sim-sales-4$t$, $t$lead-sim-finish-2$t$, $t$lead-sim-sales-2$t$);
  FOR r IN SELECT e.kind FROM email_templates e JOIN email_templates_bk_lancamento_20261205 k ON k.kind = e.kind
            WHERE e.updated_at IS DISTINCT FROM k.updated_at AND e.updated_at IS DISTINCT FROM patched
              AND (e.subject, e.headline, e.body_html, e.cta_label) IS DISTINCT FROM (k.subject, k.headline, k.body_html, k.cta_label) LOOP
    RAISE NOTICE 'e-mail template % was edited after the patch — left as it is', r.kind;
  END LOOP;
  UPDATE email_templates e
     SET subject = k.subject, headline = k.headline, body_html = k.body_html, cta_label = k.cta_label, cta_href = k.cta_href,
         name = k.name, description = k.description, variables = k.variables, updated_at = k.updated_at
    FROM email_templates_bk_lancamento_20261205 k
   WHERE k.kind = e.kind
     AND (e.updated_at IS NOT DISTINCT FROM k.updated_at OR e.updated_at IS NOT DISTINCT FROM patched)
     AND (e.subject, e.headline, e.body_html, e.cta_label, e.cta_href, e.name, e.description, e.variables, e.updated_at)
         IS DISTINCT FROM (k.subject, k.headline, k.body_html, k.cta_label, k.cta_href, k.name, k.description, k.variables, k.updated_at);
END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM site_settings s JOIN site_settings_bk_lancamento_20261205 k ON k.key = s.key WHERE s.value IS DISTINCT FROM k.value) THEN
    RAISE EXCEPTION 'rollback did not restore the funnel settings';
  END IF;
END $$;
DROP TABLE coupons_bk_lancamento_20261205;
DROP TABLE email_templates_bk_lancamento_20261205;
DROP TABLE site_settings_bk_lancamento_20261205;
NOTIFY pgrst, 'reload schema';
