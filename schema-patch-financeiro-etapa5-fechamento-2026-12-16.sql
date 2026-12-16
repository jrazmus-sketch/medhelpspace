-- schema-patch-financeiro-etapa5-fechamento-2026-12-16.sql — Financeiro v3, Etapa 5 (part 1): monthly and annual
-- closing (plan v3 item 16) — Karina 2026-12-16, msg 1a280b8ed535ca44. Requires Etapas 1–4. Additive.
-- The PagBank report import (item 14) is a separate patch, designed only after the real report files are checked.
--
--   • fin_closings        — one row per month (or year): status aberto / fechado, the confirmations the checklist asks
--                           for (who and when), the bank balance informed at the closing, notes.
--   • fin_closing_events  — every closing and reopening, with author, date and (for a reopening) the reason. Never
--                           deleted.
--   • Closed-month lock   — while a month is "fechado", its financial records (expenses, partner movements, revenue
--                           competence, refund events, reimbursements) are refused by the database, both moving into
--                           and out of that month. Tax documents, tax periods and the DAS payment stay free for the
--                           competence (item 16: "continuam liberados … sem reabertura"); documents can be attached.
-- Rollback: …-etapa5-fechamento-2026-12-16-rollback.sql.

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS fin_closings (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  period_kind      text NOT NULL CHECK (period_kind IN ('mes', 'ano')),
  period_start     date NOT NULL,
  status           text NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto', 'fechado')),
  confirmations    jsonb NOT NULL DEFAULT '{}'::jsonb,
  bank_balance_cents bigint,
  bank_balance_date  date,
  notes            text,
  closed_at        timestamptz,
  closed_by        uuid,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (period_kind, period_start),
  CHECK (period_kind <> 'mes' OR extract(day FROM period_start) = 1),
  CHECK (period_kind <> 'ano' OR (extract(day FROM period_start) = 1 AND extract(month FROM period_start) = 1)),
  CHECK (status <> 'fechado' OR (closed_at IS NOT NULL AND closed_by IS NOT NULL))
);
COMMENT ON TABLE fin_closings IS 'Plan v3 item 16: monthly financial closing (and annual closing with the DEFIS).';

CREATE TABLE IF NOT EXISTS fin_closing_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  closing_id  bigint NOT NULL REFERENCES fin_closings (id),
  action      text NOT NULL CHECK (action IN ('fechamento', 'reabertura')),
  reason      text,
  actor       uuid NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  CHECK (action <> 'reabertura' OR length(btrim(coalesce(reason, ''))) >= 3)
);

-- Closing / reopening is only done by writing the event: the status follows it, so no reopening exists without
-- its recorded reason.
CREATE OR REPLACE FUNCTION fin_closing_event_apply() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.action = 'fechamento' THEN
    UPDATE fin_closings SET status = 'fechado', closed_at = NEW.at, closed_by = NEW.actor, updated_by = NEW.actor
     WHERE id = NEW.closing_id AND status = 'aberto';
  ELSE
    UPDATE fin_closings SET status = 'aberto', updated_by = NEW.actor
     WHERE id = NEW.closing_id AND status = 'fechado';
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FIN_FECHAMENTO_ESTADO: o período já está %.', CASE WHEN NEW.action = 'fechamento' THEN 'fechado' ELSE 'aberto' END
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fin_closing_events_apply ON fin_closing_events;
CREATE TRIGGER fin_closing_events_apply AFTER INSERT ON fin_closing_events FOR EACH ROW EXECUTE FUNCTION fin_closing_event_apply();

CREATE OR REPLACE FUNCTION fin_closing_status_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'FIN_FECHAMENTO_DIRETO: fechar ou reabrir só pelo registro do evento (com autor e motivo).' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fin_closings_status_guard ON fin_closings;
CREATE TRIGGER fin_closings_status_guard BEFORE UPDATE ON fin_closings FOR EACH ROW EXECUTE FUNCTION fin_closing_status_guard();

-- Closed-month lock ------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fin_month_is_closed(d date) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT d IS NOT NULL AND EXISTS (
    SELECT 1 FROM fin_closings WHERE period_kind = 'mes' AND status = 'fechado' AND period_start = date_trunc('month', d)::date)
$$;

-- TG_ARGV[0]: the column holding the record's month/date. For tables keyed by sale, competence_month.
CREATE OR REPLACE FUNCTION fin_closed_month_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE col text := TG_ARGV[0]; v_new date; v_old date;
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    EXECUTE format('SELECT ($1).%I::date', col) USING NEW INTO v_new;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    EXECUTE format('SELECT ($1).%I::date', col) USING OLD INTO v_old;
    -- The one-time backup stamp and similar technical columns never touch financial meaning; only the row's own
    -- financial update is refused.
  END IF;
  IF fin_month_is_closed(v_new) OR fin_month_is_closed(v_old) THEN
    RAISE EXCEPTION 'FIN_MES_FECHADO: o mês % está fechado; reabra o fechamento (com motivo) para alterar.',
      to_char(coalesce(v_old, v_new), 'MM/YYYY') USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS fin_expenses_closed_lock ON fin_expenses;
CREATE TRIGGER fin_expenses_closed_lock BEFORE INSERT OR UPDATE ON fin_expenses
  FOR EACH ROW EXECUTE FUNCTION fin_closed_month_lock('competence_month');
DROP TRIGGER IF EXISTS fin_partner_movements_closed_lock ON fin_partner_movements;
CREATE TRIGGER fin_partner_movements_closed_lock BEFORE INSERT OR UPDATE ON fin_partner_movements
  FOR EACH ROW EXECUTE FUNCTION fin_closed_month_lock('movement_date');
DROP TRIGGER IF EXISTS fin_revenue_meta_closed_lock ON fin_revenue_meta;
CREATE TRIGGER fin_revenue_meta_closed_lock BEFORE INSERT OR UPDATE ON fin_revenue_meta
  FOR EACH ROW EXECUTE FUNCTION fin_closed_month_lock('competence_month');
DROP TRIGGER IF EXISTS fin_refund_events_closed_lock ON fin_refund_events;
CREATE TRIGGER fin_refund_events_closed_lock BEFORE INSERT OR UPDATE ON fin_refund_events
  FOR EACH ROW EXECUTE FUNCTION fin_closed_month_lock('event_date');

-- Reimbursement allocations follow the reimbursement's month.
CREATE OR REPLACE FUNCTION fin_allocation_closed_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE d date;
BEGIN
  SELECT movement_date INTO d FROM fin_partner_movements WHERE id = NEW.movement_id;
  IF fin_month_is_closed(d) THEN
    RAISE EXCEPTION 'FIN_MES_FECHADO: o mês % está fechado; reabra o fechamento (com motivo) para alterar.', to_char(d, 'MM/YYYY') USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fin_reimbursement_allocations_closed_lock ON fin_reimbursement_allocations;
CREATE TRIGGER fin_reimbursement_allocations_closed_lock BEFORE INSERT OR UPDATE ON fin_reimbursement_allocations
  FOR EACH ROW EXECUTE FUNCTION fin_allocation_closed_lock();

-- Security ---------------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fin_closings', 'fin_closing_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON %I FROM service_role', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO service_role', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_no_delete', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION fin_refuse_delete()', t || '_no_delete', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_no_truncate', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION fin_refuse_delete()', t || '_no_truncate', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION fin_audit_row()', t || '_audit', t);
  END LOOP;
END $$;
-- Events are append-only.
REVOKE UPDATE ON fin_closing_events FROM service_role;
DROP TRIGGER IF EXISTS fin_closings_touch ON fin_closings;
CREATE TRIGGER fin_closings_touch BEFORE UPDATE ON fin_closings FOR EACH ROW EXECUTE FUNCTION fin_touch_updated_at();
REVOKE ALL ON FUNCTION fin_closing_event_apply() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_closing_status_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_month_is_closed(date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_closed_month_lock() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_allocation_closed_lock() FROM PUBLIC, anon, authenticated;

COMMIT;
