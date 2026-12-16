-- Rollback of schema-patch-financeiro-etapa3-2026-12-16.sql (Financeiro v3, Etapa 3).
-- Refuses when competences, refund events or partner movements were recorded (roll back the CODE only then).
-- Restores fin_expense_overview to its Etapa 1 definition.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
DECLARE n bigint := 0;
BEGIN
  IF to_regclass('public.fin_revenue_meta') IS NOT NULL THEN
    SELECT (SELECT count(*) FROM fin_revenue_meta) + (SELECT count(*) FROM fin_refund_events)
         + (SELECT count(*) FROM fin_partner_movements) + (SELECT count(*) FROM fin_reimbursement_allocations) INTO n;
  END IF;
  IF n > 0 THEN
    RAISE EXCEPTION 'FIN_ROLLBACK_RECUSADO: a Etapa 3 já tem % registros; reverta somente o código e preserve os dados.', n;
  END IF;
END $$;
DROP TRIGGER IF EXISTS fin_expenses_reimbursed_guard ON fin_expenses;
DROP FUNCTION IF EXISTS fin_cancel_partner_movement(bigint, text, uuid);
DROP VIEW IF EXISTS fin_partner_balance;
DROP VIEW IF EXISTS fin_expense_overview;
DROP TABLE IF EXISTS fin_reimbursement_allocations, fin_partner_movements, fin_refund_events, fin_revenue_meta;
DROP FUNCTION IF EXISTS fin_allocation_check(), fin_partner_code(), fin_movement_allocated_guard(), fin_expense_reimbursed_guard();
CREATE VIEW fin_expense_overview AS
WITH docs AS (
  SELECT l.entity_id::bigint AS expense_id, count(*) AS n
    FROM fin_document_links l
    JOIN fin_documents d ON d.id = l.document_id AND d.status = 'ativo' AND d.current_version > 0
   WHERE l.entity_type = 'despesa' AND l.removed_at IS NULL
   GROUP BY l.entity_id
)
SELECT e.*,
       coalesce(docs.n, 0)::integer AS documents_count,
       CASE WHEN e.status = 'cancelada' THEN 'cancelada'
            WHEN e.docs_not_applicable THEN 'nao_aplicavel'
            WHEN coalesce(docs.n, 0) > 0 THEN 'ok'
            ELSE 'pendente' END AS document_state,
       CASE WHEN e.status = 'cancelada' THEN 'cancelada'
            WHEN e.status = 'prevista' THEN 'prevista'
            WHEN e.paid_date IS NOT NULL AND e.funding_source = 'socia' THEN 'paga_pela_socia'
            WHEN e.paid_date IS NOT NULL THEN 'paga'
            WHEN e.due_date IS NOT NULL AND e.due_date < (now() AT TIME ZONE 'America/Sao_Paulo')::date THEN 'vencida'
            WHEN e.due_date IS NOT NULL AND e.due_date <= (now() AT TIME ZONE 'America/Sao_Paulo')::date + 7 THEN 'vence_7_dias'
            ELSE 'a_pagar' END AS payment_state,
       CASE WHEN e.funding_source <> 'socia' OR e.status <> 'confirmada' THEN NULL
            WHEN NOT e.docs_not_applicable AND coalesce(docs.n, 0) = 0 THEN 'aguardando_documentacao'
            WHEN e.partner_confirmed_at IS NULL THEN 'aguardando_confirmacao'
            ELSE 'reembolsavel' END AS partner_state
  FROM fin_expenses e
  LEFT JOIN docs ON docs.expense_id = e.id;
REVOKE ALL ON fin_expense_overview FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON fin_expense_overview TO service_role;
COMMIT;
