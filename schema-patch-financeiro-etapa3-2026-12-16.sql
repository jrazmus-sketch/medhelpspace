-- schema-patch-financeiro-etapa3-2026-12-16.sql — Financeiro v3, Etapa 3: Receitas, competência e movimentações da
-- sócia (Karina 2026-12-16, msg 1a280b8ed535ca44). Requires Etapas 1 and 2.
--
-- What it adds (purely additive). orders and clinact_invoices are NOT altered: the plan's "campos novos" live in a
-- side table keyed by the sale, so the checkout, PagBank, refunds, enrollments and access never see a change.
--   • fin_revenue_meta       — per sale: the fiscal competence (typed in or applied from the competence rule once the
--                              accountant confirms it — never presumed; every change needs a reason and is audited)
--                              and the date the PagBank made the money available (Etapa 5 fills it from the reports).
--   • fin_refund_events      — each refund / chargeback recorded apart from the sale (the sale is never changed):
--                              date, amount, kind, origin. Financial effect in the month it happened; fiscal effect
--                              "a definir" until the treatment is recorded (e.g. PGDAS-D rectification of the
--                              original competence, linked to that tax month), never applied automatically.
--   • fin_partner_movements  — reimbursements, capital contributions, loans and repayments, pró-labore and its
--                              charges, profit distribution, other withdrawals (classification pending). Code
--                              SOC-YYYY-NNNN.
--   • fin_reimbursement_allocations — which expenses a reimbursement pays (partial allowed; never above what was
--                              paid by the partner; never a new expense).
--   • views fin_partner_balance and the extended fin_expense_overview (reembolsado_parcial / reembolsado).
-- Same security as Etapa 1. Rollback: schema-patch-financeiro-etapa3-2026-12-16-rollback.sql. Re-run safe.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- 1. Revenue metadata ---------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_revenue_meta (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sale_key           text NOT NULL UNIQUE CHECK (sale_key ~ '^(revalida:[0-9a-f-]{36}|clinact:[A-Za-z0-9_-]{1,80})$'),
  competence_month   date CHECK (competence_month IS NULL OR extract(day FROM competence_month) = 1),
  competence_reason  text,
  available_date     date,
  notes              text,
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (competence_month IS NULL OR length(btrim(coalesce(competence_reason, ''))) >= 3)
);
COMMENT ON TABLE fin_revenue_meta IS
  'Plan v3 item 4: fiscal competence of each sale (Revalida order or ClinAct invoice) and PagBank availability date. '
  'Side table: orders / clinact_invoices are never altered.';

-- ClinAct invoice ids are text (PagBank "INVO_<uuid>"), not numbers. Re-asserted by name so a re-run also
-- corrects a table created by an earlier draft of this patch.
ALTER TABLE fin_revenue_meta DROP CONSTRAINT IF EXISTS fin_revenue_meta_sale_key_check;
ALTER TABLE fin_revenue_meta ADD CONSTRAINT fin_revenue_meta_sale_key_check
  CHECK (sale_key ~ '^(revalida:[0-9a-f-]{36}|clinact:[A-Za-z0-9_-]{1,80})$');

-- 2. Refunds and chargebacks --------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_refund_events (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sale_key         text NOT NULL CHECK (sale_key ~ '^(revalida:[0-9a-f-]{36}|clinact:[A-Za-z0-9_-]{1,80})$'),
  kind             text NOT NULL CHECK (kind IN ('estorno_plataforma', 'estorno_pagbank', 'chargeback', 'estorno_parcial')),
  event_date       date,
  date_source      text NOT NULL DEFAULT 'manual' CHECK (date_source IN ('alerta', 'auditoria', 'cobranca', 'manual', 'pagbank')),
  amount_cents     bigint CHECK (amount_cents IS NULL OR amount_cents > 0),
  origin           text NOT NULL CHECK (origin IN ('automatico', 'manual')),
  fiscal_state     text NOT NULL DEFAULT 'a_definir' CHECK (fiscal_state IN ('a_definir', 'retificacao_pgdas', 'sem_ajuste', 'outro')),
  fiscal_note      text,
  fiscal_period_id bigint REFERENCES fin_tax_periods (id),
  status           text NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo', 'anulado')),
  void_reason      text,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (fiscal_state = 'a_definir' OR length(btrim(coalesce(fiscal_note, ''))) >= 3),
  CHECK (status <> 'anulado' OR length(btrim(coalesce(void_reason, ''))) >= 3)
);
-- One automatic event per refunded sale (manual events, e.g. a second partial refund, are free).
ALTER TABLE fin_refund_events DROP CONSTRAINT IF EXISTS fin_refund_events_sale_key_check;
ALTER TABLE fin_refund_events ADD CONSTRAINT fin_refund_events_sale_key_check
  CHECK (sale_key ~ '^(revalida:[0-9a-f-]{36}|clinact:[A-Za-z0-9_-]{1,80})$');
CREATE UNIQUE INDEX IF NOT EXISTS fin_refund_events_auto_uq ON fin_refund_events (sale_key) WHERE origin = 'automatico';
CREATE INDEX IF NOT EXISTS fin_refund_events_sale_idx ON fin_refund_events (sale_key);

-- 3. Partner movements --------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_partner_movements (
  id                      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                    text UNIQUE,
  kind                    text NOT NULL CHECK (kind IN ('reembolso', 'aporte', 'emprestimo', 'devolucao_emprestimo',
                            'pro_labore', 'encargos_pro_labore', 'distribuicao_lucros', 'outra_retirada')),
  movement_date           date NOT NULL,
  competence_month        date CHECK (competence_month IS NULL OR extract(day FROM competence_month) = 1),
  amount_cents            bigint NOT NULL CHECK (amount_cents > 0),
  description             text,
  classification_pending  boolean NOT NULL DEFAULT false,
  status                  text NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo', 'cancelado')),
  cancel_reason           text,
  created_by              uuid NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_by              uuid NOT NULL,
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'cancelado' OR length(btrim(coalesce(cancel_reason, ''))) >= 3),
  CHECK (kind NOT IN ('pro_labore', 'encargos_pro_labore') OR competence_month IS NOT NULL),
  -- Profit distribution is recorded by hand with a note, after the accounting definition (plan v3 item 8).
  CHECK (kind <> 'distribuicao_lucros' OR length(btrim(coalesce(description, ''))) >= 3)
);
COMMENT ON TABLE fin_partner_movements IS
  'Plan v3 item 8. Only pró-labore and its charges are company expenses (in their competence); contributions and '
  'loans are not revenue; repayments and distributions are not expenses; a reimbursement never creates an expense.';

CREATE OR REPLACE FUNCTION fin_partner_code() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS NULL THEN
    NEW.code := fin_next_code('SOC', extract(year FROM NEW.movement_date)::integer, 4);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fin_partner_movements_code ON fin_partner_movements;
CREATE TRIGGER fin_partner_movements_code BEFORE INSERT ON fin_partner_movements FOR EACH ROW EXECUTE FUNCTION fin_partner_code();
DROP TRIGGER IF EXISTS fin_partner_movements_code_immutable ON fin_partner_movements;
CREATE TRIGGER fin_partner_movements_code_immutable BEFORE UPDATE ON fin_partner_movements FOR EACH ROW EXECUTE FUNCTION fin_code_immutable();

CREATE TABLE IF NOT EXISTS fin_reimbursement_allocations (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  movement_id   bigint NOT NULL REFERENCES fin_partner_movements (id),
  expense_id    bigint NOT NULL REFERENCES fin_expenses (id),
  amount_cents  bigint NOT NULL CHECK (amount_cents > 0),
  status        text NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo', 'anulado')),
  void_reason   text,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'anulado' OR length(btrim(coalesce(void_reason, ''))) >= 3)
);
CREATE INDEX IF NOT EXISTS fin_reimbursement_allocations_expense_idx ON fin_reimbursement_allocations (expense_id) WHERE status = 'ativo';

-- A reimbursement only pays a CONFIRMED expense paid by the partner, never above its amount, and the allocations of
-- one reimbursement never exceed the reimbursement itself.
CREATE OR REPLACE FUNCTION fin_allocation_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE e record; m record; v_exp bigint; v_mov bigint;
BEGIN
  IF NEW.status <> 'ativo' THEN RETURN NEW; END IF;
  SELECT * INTO e FROM fin_expenses WHERE id = NEW.expense_id FOR UPDATE;
  SELECT * INTO m FROM fin_partner_movements WHERE id = NEW.movement_id FOR UPDATE;
  IF m.kind <> 'reembolso' OR m.status <> 'ativo' THEN
    RAISE EXCEPTION 'FIN_REEMBOLSO_INVALIDO: só um reembolso ativo pode ser vinculado a despesas.' USING ERRCODE = 'P0001';
  END IF;
  IF e.funding_source <> 'socia' OR e.status <> 'confirmada' OR e.partner_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'FIN_DESPESA_NAO_REEMBOLSAVEL: % não é uma despesa da sócia confirmada.', e.code USING ERRCODE = 'P0001';
  END IF;
  SELECT coalesce(sum(amount_cents), 0) INTO v_exp FROM fin_reimbursement_allocations
   WHERE expense_id = NEW.expense_id AND status = 'ativo' AND id <> coalesce(NEW.id, -1);
  IF v_exp + NEW.amount_cents > e.amount_cents THEN
    RAISE EXCEPTION 'FIN_REEMBOLSO_ACIMA: o reembolso de % passaria do valor da despesa.', e.code USING ERRCODE = 'P0001';
  END IF;
  SELECT coalesce(sum(amount_cents), 0) INTO v_mov FROM fin_reimbursement_allocations
   WHERE movement_id = NEW.movement_id AND status = 'ativo' AND id <> coalesce(NEW.id, -1);
  IF v_mov + NEW.amount_cents > m.amount_cents THEN
    RAISE EXCEPTION 'FIN_REEMBOLSO_ACIMA: as despesas vinculadas passam do valor do reembolso %.', m.code USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fin_reimbursement_allocations_check ON fin_reimbursement_allocations;
CREATE TRIGGER fin_reimbursement_allocations_check BEFORE INSERT OR UPDATE ON fin_reimbursement_allocations
  FOR EACH ROW EXECUTE FUNCTION fin_allocation_check();

-- 3b. Guards once a reimbursement is attached (review 16/12) -----------------------------------------------
-- A reimbursed expense keeps what made it reimbursable: it cannot be cancelled, unconfirmed, moved to the company or
-- reduced below what was already reimbursed. A reimbursement cannot change kind, be cancelled while it still pays
-- expenses, or drop below the total it pays. (Void the allocations first, with a reason.)
CREATE OR REPLACE FUNCTION fin_expense_reimbursed_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
  SELECT coalesce(sum(a.amount_cents), 0) INTO v
    FROM fin_reimbursement_allocations a
    JOIN fin_partner_movements m ON m.id = a.movement_id AND m.status = 'ativo'
   WHERE a.expense_id = OLD.id AND a.status = 'ativo';
  IF v > 0 AND (NEW.status <> 'confirmada' OR NEW.funding_source <> 'socia' OR NEW.partner_confirmed_at IS NULL
                OR NEW.amount_cents < v) THEN
    RAISE EXCEPTION 'FIN_DESPESA_REEMBOLSADA: % já tem reembolso vinculado; anule o vínculo (com motivo) antes desta alteração.', OLD.code
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fin_expenses_reimbursed_guard ON fin_expenses;
CREATE TRIGGER fin_expenses_reimbursed_guard BEFORE UPDATE ON fin_expenses FOR EACH ROW EXECUTE FUNCTION fin_expense_reimbursed_guard();

CREATE OR REPLACE FUNCTION fin_movement_allocated_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
  SELECT coalesce(sum(amount_cents), 0) INTO v FROM fin_reimbursement_allocations WHERE movement_id = OLD.id AND status = 'ativo';
  IF v > 0 AND (NEW.kind <> 'reembolso' OR NEW.status <> 'ativo' OR NEW.amount_cents < v) THEN
    RAISE EXCEPTION 'FIN_REEMBOLSO_VINCULADO: % paga despesas no total de % centavos; anule os vínculos (com motivo) antes desta alteração.', OLD.code, v
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fin_partner_movements_allocated_guard ON fin_partner_movements;
CREATE TRIGGER fin_partner_movements_allocated_guard BEFORE UPDATE ON fin_partner_movements FOR EACH ROW EXECUTE FUNCTION fin_movement_allocated_guard();

-- Cancelling a movement voids its allocations and cancels it in ONE statement (all or nothing).
CREATE OR REPLACE FUNCTION fin_cancel_partner_movement(p_id bigint, p_reason text, p_actor uuid) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF length(btrim(coalesce(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'FIN_MOTIVO_OBRIGATORIO' USING ERRCODE = 'P0001';
  END IF;
  UPDATE fin_reimbursement_allocations SET status = 'anulado', void_reason = p_reason, updated_by = p_actor
   WHERE movement_id = p_id AND status = 'ativo';
  UPDATE fin_partner_movements SET status = 'cancelado', cancel_reason = p_reason, updated_by = p_actor
   WHERE id = p_id AND status = 'ativo';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FIN_NAO_ENCONTRADO: movimentação % não encontrada ou já cancelada.', p_id USING ERRCODE = 'P0001';
  END IF;
END $$;

-- 4. Views --------------------------------------------------------------------------------------------------
-- fin_expense_overview gains the reimbursed amount and the reembolsado / reembolsado_parcial states (new columns at
-- the end; the existing ones keep their meaning).
CREATE OR REPLACE VIEW fin_expense_overview AS
WITH docs AS (
  SELECT l.entity_id::bigint AS expense_id, count(*) AS n
    FROM fin_document_links l
    JOIN fin_documents d ON d.id = l.document_id AND d.status = 'ativo' AND d.current_version > 0
   WHERE l.entity_type = 'despesa' AND l.removed_at IS NULL
   GROUP BY l.entity_id
), paid_back AS (
  SELECT a.expense_id, sum(a.amount_cents) AS cents
    FROM fin_reimbursement_allocations a
    JOIN fin_partner_movements m ON m.id = a.movement_id AND m.status = 'ativo'
   WHERE a.status = 'ativo'
   GROUP BY a.expense_id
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
            WHEN coalesce(paid_back.cents, 0) >= e.amount_cents THEN 'reembolsado'
            WHEN coalesce(paid_back.cents, 0) > 0 THEN 'reembolsado_parcial'
            WHEN NOT e.docs_not_applicable AND coalesce(docs.n, 0) = 0 THEN 'aguardando_documentacao'
            WHEN e.partner_confirmed_at IS NULL THEN 'aguardando_confirmacao'
            ELSE 'reembolsavel' END AS partner_state,
       coalesce(paid_back.cents, 0)::bigint AS reimbursed_cents
  FROM fin_expenses e
  LEFT JOIN docs ON docs.expense_id = e.id
  LEFT JOIN paid_back ON paid_back.expense_id = e.id;

-- Partner balance (plan v3 item 15): reimbursable expenses minus reimbursements, plus loans still owed — two
-- separate balances (Karina 10/12: reimbursement balance apart from the loan balance).
CREATE OR REPLACE VIEW fin_partner_balance AS
SELECT
  (SELECT coalesce(sum(amount_cents), 0) FROM fin_expense_overview
    WHERE funding_source = 'socia' AND status = 'confirmada' AND partner_state IN ('reembolsavel', 'reembolsado_parcial', 'reembolsado'))::bigint AS reimbursable_cents,
  (SELECT coalesce(sum(reimbursed_cents), 0) FROM fin_expense_overview WHERE funding_source = 'socia' AND status = 'confirmada')::bigint AS reimbursed_cents,
  (SELECT coalesce(sum(amount_cents), 0) FROM fin_expense_overview
    WHERE funding_source = 'socia' AND status = 'confirmada' AND partner_state IN ('aguardando_documentacao', 'aguardando_confirmacao'))::bigint AS awaiting_cents,
  (SELECT coalesce(sum(amount_cents), 0) FROM fin_partner_movements WHERE kind = 'emprestimo' AND status = 'ativo')::bigint AS loans_cents,
  (SELECT coalesce(sum(amount_cents), 0) FROM fin_partner_movements WHERE kind = 'devolucao_emprestimo' AND status = 'ativo')::bigint AS loan_repayments_cents;

-- 5. Security, triggers, grants ----------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fin_revenue_meta', 'fin_refund_events', 'fin_partner_movements', 'fin_reimbursement_allocations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON %I FROM service_role', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO service_role', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_no_delete', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION fin_refuse_delete()', t || '_no_delete', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_no_truncate', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION fin_refuse_delete()', t || '_no_truncate', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_touch', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION fin_touch_updated_at()', t || '_touch', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION fin_audit_row()', t || '_audit', t);
  END LOOP;
END $$;
REVOKE ALL ON fin_expense_overview FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON fin_expense_overview TO service_role;
REVOKE ALL ON fin_partner_balance FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON fin_partner_balance TO service_role;
REVOKE ALL ON FUNCTION fin_partner_code() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_allocation_check() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_expense_reimbursed_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_movement_allocated_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_cancel_partner_movement(bigint, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fin_cancel_partner_movement(bigint, text, uuid) TO service_role;

COMMIT;
