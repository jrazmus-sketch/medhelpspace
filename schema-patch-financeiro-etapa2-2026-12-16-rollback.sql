-- Rollback of schema-patch-financeiro-etapa2-2026-12-16.sql (Financeiro v3, Etapa 2).
-- Refuses when tax periods, tax years or NFS-e substitutions were typed in, or when a document already uses one of
-- the new types / link targets: those records are never destroyed by a rollback (roll back the CODE only).
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
DECLARE n bigint := 0;
BEGIN
  IF to_regclass('public.fin_tax_periods') IS NOT NULL THEN
    SELECT (SELECT count(*) FROM fin_tax_periods) + (SELECT count(*) FROM fin_tax_years) + (SELECT count(*) FROM fin_nfse_substitutions)
         + (SELECT count(*) FROM fin_documents WHERE doc_type IN ('pgdas_d','recibo_pgdas','extrato_apuracao','guia_das','comprovante_das','retificacao','defis','recibo_defis','nfse_cancelamento'))
         + (SELECT count(*) FROM fin_document_links WHERE entity_type = 'tributo_anual')
      INTO n;
  END IF;
  IF n > 0 THEN
    RAISE EXCEPTION 'FIN_ROLLBACK_RECUSADO: a Etapa 2 já tem % registros; reverta somente o código e preserve os dados.', n;
  END IF;
END $$;
DROP VIEW IF EXISTS fin_tax_period_overview;
DROP TABLE IF EXISTS fin_nfse_substitutions, fin_tax_years, fin_tax_periods;
ALTER TABLE fin_documents DROP CONSTRAINT IF EXISTS fin_documents_doc_type_check;
ALTER TABLE fin_documents ADD CONSTRAINT fin_documents_doc_type_check CHECK (doc_type IN (
  'nota_fiscal_fornecedor', 'recibo', 'comprovante_pagamento', 'fatura_cartao', 'boleto', 'contrato', 'guia_tributo',
  'declaracao', 'nfse_pdf', 'nfse_xml', 'relatorio_pagbank', 'extrato_bancario', 'outro'));
ALTER TABLE fin_document_links DROP CONSTRAINT IF EXISTS fin_document_links_entity_type_check;
ALTER TABLE fin_document_links ADD CONSTRAINT fin_document_links_entity_type_check CHECK (entity_type IN (
  'despesa', 'tributo', 'nfse', 'socia', 'pagbank', 'fechamento', 'receita'));
COMMIT;
