-- schema-patch-financeiro-etapa2-2026-12-16.sql — Financeiro v3, Etapa 2: Tributos e notas fiscais
-- (Karina 2026-12-16, msg 1a280b8ed535ca44). Requires Etapa 1 (schema-patch-financeiro-etapa1-2026-12-16.sql).
--
-- What it adds (purely additive; orders, ClinAct invoices and the NFS-e columns and screen keep their behaviour):
--   • fin_tax_periods  — one row per competence month of the Simples Nacional, created from the company opening date
--                        typed in Configurações (never presumed) or added by hand; retroactive months, months with no
--                        movement and months with no tax are all kept. Official amount, due date and payment date are
--                        typed in from the PGDAS-D / DAS (nothing is calculated). Code TRB-YYYY-MM.
--   • fin_tax_years    — the annual area (DEFIS, receipts, rectifications).
--   • fin_nfse_substitutions — link between a cancelled NFS-e and the one that replaced it, with the reason.
--   • new document types (PGDAS-D, transmission receipt, apuração statement, DAS guide and receipt, rectification,
--     DEFIS and its receipt, NFS-e cancellation) and link targets ('tributo_anual').
--   • view fin_tax_period_overview — situation of each month (sem movimento · apuração pendente · a vencer · pago ·
--     em atraso) plus the "pendência" flag (expected document missing, or rectification in progress). 2026 months are
--     marked "regime de caixa — histórico"; from 2027 the base is by competence (Etapa 3).
-- Same security as Etapa 1: RLS without policies, nothing for anon / authenticated, no DELETE / TRUNCATE.
-- Rollback: schema-patch-financeiro-etapa2-2026-12-16-rollback.sql (refuses when data exists). Re-run safe.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- 1. Document types and link targets ------------------------------------------------------------------------
ALTER TABLE fin_documents DROP CONSTRAINT IF EXISTS fin_documents_doc_type_check;
ALTER TABLE fin_documents ADD CONSTRAINT fin_documents_doc_type_check CHECK (doc_type IN (
  'nota_fiscal_fornecedor', 'recibo', 'comprovante_pagamento', 'fatura_cartao', 'boleto', 'contrato', 'guia_tributo',
  'declaracao', 'nfse_pdf', 'nfse_xml', 'relatorio_pagbank', 'extrato_bancario', 'outro',
  'pgdas_d', 'recibo_pgdas', 'extrato_apuracao', 'guia_das', 'comprovante_das', 'retificacao', 'defis', 'recibo_defis',
  'nfse_cancelamento'));

ALTER TABLE fin_document_links DROP CONSTRAINT IF EXISTS fin_document_links_entity_type_check;
ALTER TABLE fin_document_links ADD CONSTRAINT fin_document_links_entity_type_check CHECK (entity_type IN (
  'despesa', 'tributo', 'tributo_anual', 'nfse', 'socia', 'pagbank', 'fechamento', 'receita'));

-- 2. Monthly periods ----------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_tax_periods (
  id                        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  competence_month          date NOT NULL UNIQUE CHECK (extract(day FROM competence_month) = 1),
  code                      text GENERATED ALWAYS AS ('TRB-' || extract(year FROM competence_month)::int::text || '-' || lpad(extract(month FROM competence_month)::int::text, 2, '0')) STORED,
  no_movement               boolean NOT NULL DEFAULT false,
  official_amount_cents     bigint CHECK (official_amount_cents IS NULL OR official_amount_cents >= 0),
  due_date                  date,
  paid_date                 date,
  paid_amount_cents         bigint CHECK (paid_amount_cents IS NULL OR paid_amount_cents > 0),
  retification_in_progress  boolean NOT NULL DEFAULT false,
  notes                     text,
  created_by                uuid NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_by                uuid NOT NULL,
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT no_movement OR coalesce(official_amount_cents, 0) = 0),
  CHECK (paid_date IS NULL OR coalesce(official_amount_cents, 0) > 0)
);
COMMENT ON TABLE fin_tax_periods IS
  'Simples Nacional by competence month (plan v3 item 9). Official values typed in from the PGDAS-D; the platform '
  'calculates no tax. A DAS paid in the following month stays in its original competence.';

CREATE TABLE IF NOT EXISTS fin_tax_years (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  year        integer NOT NULL UNIQUE CHECK (year BETWEEN 2000 AND 2100),
  code        text GENERATED ALWAYS AS ('TRB-' || year::text) STORED,
  notes       text,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- 3. NFS-e substitutions ------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_nfse_substitutions (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product            text NOT NULL CHECK (product IN ('revalida', 'clinact')),
  sale_ref           text NOT NULL CHECK (length(sale_ref) > 0),
  original_number    text NOT NULL CHECK (length(btrim(original_number)) > 0),
  substitute_number  text NOT NULL CHECK (length(btrim(substitute_number)) > 0),
  event_date         date NOT NULL,
  reason             text NOT NULL CHECK (length(btrim(reason)) >= 3),
  status             text NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo', 'anulado')),
  void_reason        text,
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'anulado' OR length(btrim(coalesce(void_reason, ''))) > 0)
);
CREATE INDEX IF NOT EXISTS fin_nfse_substitutions_sale_idx ON fin_nfse_substitutions (product, sale_ref);
COMMENT ON TABLE fin_nfse_substitutions IS
  'Plan v3 item 10: link between the original NFS-e and its substitute. sale_ref = order id (revalida) or ClinAct '
  'invoice id. The NFS-e number, issue and cancellation themselves stay in orders / clinact_invoices.';

-- 4. Overview -----------------------------------------------------------------------------------------------
CREATE OR REPLACE VIEW fin_tax_period_overview AS
WITH docs AS (
  SELECT l.entity_id::bigint AS period_id, array_agg(DISTINCT d.doc_type) AS types
    FROM fin_document_links l
    JOIN fin_documents d ON d.id = l.document_id AND d.status = 'ativo' AND d.current_version > 0
   WHERE l.entity_type = 'tributo' AND l.removed_at IS NULL
   GROUP BY l.entity_id
), base AS (
  SELECT p.*,
         coalesce(docs.types, ARRAY[]::text[]) AS doc_types,
         (p.no_movement OR coalesce(p.official_amount_cents, -1) = 0) AS without_tax,
         extract(year FROM p.competence_month)::int < 2027 AS cash_regime_history,
         (now() AT TIME ZONE 'America/Sao_Paulo')::date AS today_br
    FROM fin_tax_periods p
    LEFT JOIN docs ON docs.period_id = p.id
)
SELECT b.id, b.competence_month, b.code, b.no_movement, b.official_amount_cents, b.due_date, b.paid_date,
       b.paid_amount_cents, b.retification_in_progress, b.notes, b.created_by, b.created_at, b.updated_by, b.updated_at,
       b.doc_types, b.cash_regime_history,
       CASE WHEN b.no_movement THEN 'sem_movimento'
            WHEN b.official_amount_cents IS NULL THEN 'apuracao_pendente'
            WHEN b.official_amount_cents = 0 THEN 'sem_movimento'
            WHEN b.paid_date IS NOT NULL THEN 'pago'
            WHEN b.due_date IS NOT NULL AND b.due_date < b.today_br THEN 'em_atraso'
            ELSE 'a_vencer' END AS situation,
       -- Expected documents: PGDAS-D, transmission receipt and apuração statement every month; DAS guide and its
       -- receipt only when tax is due (otherwise "não aplicável").
       ARRAY(SELECT t FROM unnest(
         ARRAY['pgdas_d', 'recibo_pgdas', 'extrato_apuracao']
         || CASE WHEN b.without_tax THEN ARRAY[]::text[] ELSE ARRAY['guia_das'] END
         || CASE WHEN b.paid_date IS NOT NULL THEN ARRAY['comprovante_das'] ELSE ARRAY[]::text[] END) t
         WHERE NOT (t = ANY (b.doc_types))) AS missing_docs,
       (b.retification_in_progress
         OR EXISTS (SELECT 1 FROM unnest(
              ARRAY['pgdas_d', 'recibo_pgdas', 'extrato_apuracao']
              || CASE WHEN b.without_tax THEN ARRAY[]::text[] ELSE ARRAY['guia_das'] END
              || CASE WHEN b.paid_date IS NOT NULL THEN ARRAY['comprovante_das'] ELSE ARRAY[]::text[] END) t
            WHERE NOT (t = ANY (b.doc_types)))) AS has_pendency
  FROM base b;

-- 5. Security, triggers, grants ----------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fin_tax_periods', 'fin_tax_years', 'fin_nfse_substitutions'] LOOP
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
REVOKE ALL ON fin_tax_period_overview FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON fin_tax_period_overview TO service_role;

COMMIT;
