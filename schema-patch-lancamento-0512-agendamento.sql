-- schema-patch-lancamento-0512-agendamento.sql
-- The scheduled launch of 05/12/2026 00h00 Brasília (Karina 2026-12-01, msg 1a233abd5c1c4b2a):
--   (1) if the launch goes in on ANY attempt — the first or a later one — the home page, the sales
--       page and the store are regenerated IMMEDIATELY after it, without waiting for a visitor or for
--       the daily 03:01 UTC rebuild;
--   (2) if no attempt up to 00h59 goes in, the super_admins receive an alert; the previous offer stays
--       fully available and nothing else is tried automatically.
--
-- pg_cron (scripts/lancamento-0512/3-agendar.js) calls launch_0512_scheduled_tick() every minute of
-- 03:00–03:59 UTC and, for the follow-up only, 04:00–04:10 UTC. Each call:
--   1. ATTEMPT — only while the launch was never applied and only inside [launch_at, launch_at + 60 min):
--      launch_0512_apply(false, 'pg_cron') in its own sub-transaction. A failure (a lock not granted in
--      3 s, a pre/post-condition) applies nothing and is logged; the next minute tries again.
--   2. REFRESH — once the launch is in (whoever applied it): GET <site>/api/storefront-sync through
--      pg_net. pg_net sends it only after this transaction COMMITS, so the pages are rebuilt from the
--      committed offer. Repeated each minute until a 200 answer is seen (then "confirmed").
--   3. ALERT — if the launch is still not in at launch_at + 59 min (after that minute's attempt):
--      POST <site>/api/launch-alert. The route decides alone and sends one e-mail per launch; the
--      tick repeats the call each minute until the route answers 200 (sent / already sent).
--   4. LOG — one row in commercial_launch_ticks per call (evidence for the report; the alert e-mail
--      quotes the last error from here).
-- The tick never raises: every part has its own exception block, so a fault in 2–4 can never undo a
-- launch that 1 committed, and the cron log stays readable.
--
-- <site> = site_settings.launch_0512_site_url (written by 3-agendar.js --site).
-- Run through scripts/run-sql.js (one transaction). Additive and idempotent. Rollback: schema-patch-lancamento-0512-agendamento-rollback.sql.

SET LOCAL lock_timeout = '3s';

-- pg_cron (the scheduler, preloaded on Supabase but not created on production as of 2026-12-01) and pg_net
-- (the HTTP calls). Same schemas as the LOCAL database the rehearsal ran on.
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.commercial_launch_ticks (
  id                 bigserial   PRIMARY KEY,
  launch_slug        text        NOT NULL,
  at                 timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempted          boolean     NOT NULL DEFAULT false,
  outcome            text        NOT NULL,
  error              text,
  refresh_state      text,
  refresh_request_id bigint,
  alert_state        text,
  alert_request_id   bigint,
  detail             jsonb       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS commercial_launch_ticks_slug_at_idx ON public.commercial_launch_ticks (launch_slug, at DESC);
COMMENT ON TABLE public.commercial_launch_ticks IS 'One row per scheduled call of launch_0512_scheduled_tick(): attempt outcome, error, page-refresh and alert requests (pg_net ids). Server only.';
ALTER TABLE public.commercial_launch_ticks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commercial_launch_ticks FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.commercial_launch_ticks_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.commercial_launch_ticks TO service_role;

CREATE OR REPLACE FUNCTION public.launch_0512_scheduled_tick()
RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public' AS $tick$
DECLARE
  c_slug     constant text     := 'lancamento-0512';
  c_attempts constant interval := interval '60 minutes';  -- attempts in [launch_at, launch_at + 60 min): 00h00–00h59
  c_alert    constant interval := interval '59 minutes';  -- alert once launch_at + 59 min has passed
  c_pending  constant interval := interval '2 minutes';   -- an unanswered request younger than this is still in flight
  c_headers  constant jsonb    := '{"User-Agent": "medhelpspace-launch-scheduler"}'::jsonb;
  l          commercial_launches%ROWTYPE;
  v_found    boolean := false;
  v_site     text;
  v_attempted boolean := false;
  v_outcome  text;
  v_error    text;
  v_res      jsonb;
  v_refresh_state text;
  v_refresh_id bigint;
  v_alert_state text;
  v_alert_id bigint;
  v_prev_id  bigint;
  v_prev_at  timestamptz;
  v_status   integer;
  v_detail   jsonb := '{}'::jsonb;
BEGIN
  -- ── 0. Read ───────────────────────────────────────────────────────────────────────────────────
  BEGIN
    SELECT * INTO l FROM commercial_launches WHERE slug = c_slug;
    v_found := FOUND;
    SELECT NULLIF(btrim(s.value), '') INTO v_site FROM site_settings s WHERE s.key = 'launch_0512_site_url';
    v_site := rtrim(v_site, '/');
  EXCEPTION WHEN others THEN
    v_outcome := 'read_failed'; v_error := SQLERRM;
  END;

  IF v_outcome IS NULL AND NOT v_found THEN v_outcome := 'no_launch'; END IF;

  -- ── 1. Attempt ────────────────────────────────────────────────────────────────────────────────
  IF v_outcome IS NULL THEN
    IF l.applied_at IS NOT NULL THEN
      v_outcome := CASE WHEN l.undone_at IS NULL THEN 'applied_earlier' ELSE 'undone' END;
    ELSIF clock_timestamp() < l.launch_at THEN
      v_outcome := 'waiting';
    ELSIF clock_timestamp() >= l.launch_at + c_attempts THEN
      v_outcome := 'window_closed';
    ELSE
      v_attempted := true;
      BEGIN
        v_res := launch_0512_apply(false, 'pg_cron');
        v_outcome := COALESCE(v_res->>'status', 'applied');
        v_detail := v_detail || jsonb_build_object('apply', v_res);
      EXCEPTION WHEN others THEN
        v_outcome := 'failed'; v_error := SQLERRM;
      END;
      BEGIN
        SELECT * INTO l FROM commercial_launches WHERE slug = c_slug;
      EXCEPTION WHEN others THEN
        v_detail := v_detail || jsonb_build_object('reread_error', SQLERRM);
      END;
    END IF;
  END IF;

  -- ── 2. Refresh the price pages once the launch is in ──────────────────────────────────────────
  IF v_found AND l.applied_at IS NOT NULL AND l.undone_at IS NULL THEN
    BEGIN
      IF EXISTS (SELECT 1 FROM commercial_launch_ticks t
                  WHERE t.launch_slug = c_slug AND t.refresh_state = 'confirmed' AND t.at >= l.applied_at) THEN
        v_refresh_state := NULL;  -- done earlier: nothing to do, nothing to log
      ELSE
        SELECT t.refresh_request_id, t.at INTO v_prev_id, v_prev_at
          FROM commercial_launch_ticks t
         WHERE t.launch_slug = c_slug AND t.refresh_request_id IS NOT NULL AND t.at >= l.applied_at
         ORDER BY t.at DESC LIMIT 1;
        v_status := NULL;
        IF v_prev_id IS NOT NULL THEN
          SELECT r.status_code INTO v_status FROM net._http_response r WHERE r.id = v_prev_id;
          v_detail := v_detail || jsonb_build_object('refresh_previous', jsonb_build_object(
            'id', v_prev_id, 'status', v_status,
            'answer', (SELECT left(r.content, 300) FROM net._http_response r WHERE r.id = v_prev_id),
            'error', (SELECT r.error_msg FROM net._http_response r WHERE r.id = v_prev_id)));
        END IF;
        IF v_status = 200 THEN
          v_refresh_state := 'confirmed';
        ELSIF v_prev_id IS NOT NULL AND v_status IS NULL
              AND NOT EXISTS (SELECT 1 FROM net._http_response r WHERE r.id = v_prev_id)
              AND clock_timestamp() - v_prev_at < c_pending THEN
          v_refresh_state := 'in_flight';
        ELSIF v_site IS NULL THEN
          v_refresh_state := 'no_site_url';
        ELSE
          v_refresh_id := net.http_get(v_site || '/api/storefront-sync', '{}'::jsonb, c_headers, 20000);
          v_refresh_state := 'requested';
        END IF;
      END IF;
    EXCEPTION WHEN others THEN
      v_refresh_state := 'error'; v_refresh_id := NULL;
      v_detail := v_detail || jsonb_build_object('refresh_error', SQLERRM);
    END;
  END IF;

  -- ── 3. Alert when no attempt went in by launch_at + 59 min ───────────────────────────────────
  IF v_found AND l.applied_at IS NULL AND clock_timestamp() >= l.launch_at + c_alert THEN
    BEGIN
      IF EXISTS (SELECT 1 FROM commercial_launch_ticks t
                  WHERE t.launch_slug = c_slug AND t.alert_state = 'sent' AND t.at >= l.launch_at) THEN
        v_alert_state := NULL;  -- sent earlier
      ELSE
        SELECT t.alert_request_id, t.at INTO v_prev_id, v_prev_at
          FROM commercial_launch_ticks t
         WHERE t.launch_slug = c_slug AND t.alert_request_id IS NOT NULL AND t.at >= l.launch_at
         ORDER BY t.at DESC LIMIT 1;
        v_status := NULL;
        IF v_prev_id IS NOT NULL THEN
          SELECT r.status_code INTO v_status FROM net._http_response r WHERE r.id = v_prev_id;
          v_detail := v_detail || jsonb_build_object('alert_previous', jsonb_build_object(
            'id', v_prev_id, 'status', v_status,
            'answer', (SELECT left(r.content, 300) FROM net._http_response r WHERE r.id = v_prev_id),
            'error', (SELECT r.error_msg FROM net._http_response r WHERE r.id = v_prev_id)));
        END IF;
        -- 200 only: the route answers 200 when it sent the alert or finds it already sent; a 204
        -- ("not due yet", e.g. a clock a few ms behind) is asked again next minute.
        IF v_status = 200 THEN
          v_alert_state := 'sent';
        ELSIF v_prev_id IS NOT NULL AND v_status IS NULL
              AND NOT EXISTS (SELECT 1 FROM net._http_response r WHERE r.id = v_prev_id)
              AND clock_timestamp() - v_prev_at < c_pending THEN
          v_alert_state := 'in_flight';
        ELSIF v_site IS NULL THEN
          v_alert_state := 'no_site_url';
        ELSE
          v_alert_id := net.http_post(v_site || '/api/launch-alert', '{}'::jsonb, '{}'::jsonb, c_headers, 20000);
          v_alert_state := 'requested';
        END IF;
      END IF;
    EXCEPTION WHEN others THEN
      v_alert_state := 'error'; v_alert_id := NULL;
      v_detail := v_detail || jsonb_build_object('alert_error', SQLERRM);
    END;
  END IF;

  -- ── 4. Log ────────────────────────────────────────────────────────────────────────────────────
  BEGIN
    INSERT INTO commercial_launch_ticks (launch_slug, attempted, outcome, error, refresh_state, refresh_request_id, alert_state, alert_request_id, detail)
    VALUES (c_slug, v_attempted, v_outcome, v_error, v_refresh_state, v_refresh_id, v_alert_state, v_alert_id, v_detail);
  EXCEPTION WHEN others THEN
    v_detail := v_detail || jsonb_build_object('log_error', SQLERRM);
  END;

  RETURN jsonb_build_object('outcome', v_outcome, 'attempted', v_attempted, 'error', v_error,
                            'refresh', v_refresh_state, 'refresh_request_id', v_refresh_id,
                            'alert', v_alert_state, 'alert_request_id', v_alert_id) || v_detail;
END $tick$;

COMMENT ON FUNCTION public.launch_0512_scheduled_tick() IS 'Called by pg_cron each minute of the launch window: attempts launch_0512_apply until launch_at + 59 min, then asks the site to rebuild the price pages (or to alert the super_admins). Never raises. Server only.';
REVOKE EXECUTE ON FUNCTION public.launch_0512_scheduled_tick() FROM PUBLIC, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
