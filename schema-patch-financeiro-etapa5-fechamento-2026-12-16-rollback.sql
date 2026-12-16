-- Rollback of schema-patch-financeiro-etapa5-fechamento-2026-12-16.sql. Refuses once a closing was recorded.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
BEGIN
  IF to_regclass('public.fin_closings') IS NOT NULL AND EXISTS (SELECT 1 FROM fin_closings) THEN
    RAISE EXCEPTION 'FIN_ROLLBACK_RECUSADO: já existem fechamentos registrados; reverta somente o código e preserve o histórico.';
  END IF;
END $$;
DROP TRIGGER IF EXISTS fin_expenses_closed_lock ON fin_expenses;
DROP TRIGGER IF EXISTS fin_partner_movements_closed_lock ON fin_partner_movements;
DROP TRIGGER IF EXISTS fin_revenue_meta_closed_lock ON fin_revenue_meta;
DROP TRIGGER IF EXISTS fin_refund_events_closed_lock ON fin_refund_events;
DROP TRIGGER IF EXISTS fin_reimbursement_allocations_closed_lock ON fin_reimbursement_allocations;
DROP TABLE IF EXISTS fin_closing_events, fin_closings;
DROP FUNCTION IF EXISTS fin_closing_event_apply(), fin_closing_status_guard(), fin_closed_month_lock(), fin_allocation_closed_lock(), fin_month_is_closed(date);
COMMIT;
