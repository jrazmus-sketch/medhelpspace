-- Rollback of schema-patch-financeiro-etapa1-2026-12-16.sql (Financeiro v3, Etapa 1).
-- Refuses when the module already holds data typed in by an administrator (expenses, documents, recurrences,
-- settings, suppliers): those records are never destroyed by a rollback. In that case roll back the CODE only
-- (the new tables are invisible without it) and keep the data.
-- The storage bucket is removed only when it is empty.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
DECLARE n bigint := 0;
BEGIN
  IF to_regclass('public.fin_expenses') IS NOT NULL THEN
    SELECT (SELECT count(*) FROM fin_expenses) + (SELECT count(*) FROM fin_documents) + (SELECT count(*) FROM fin_recurrences)
         + (SELECT count(*) FROM fin_settings) + (SELECT count(*) FROM fin_suppliers) INTO n;
  END IF;
  IF n > 0 THEN
    RAISE EXCEPTION 'FIN_ROLLBACK_RECUSADO: o Financeiro já tem % registros; reverta somente o código e preserve os dados.', n;
  END IF;
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'financeiro-documentos') THEN
    RAISE EXCEPTION 'FIN_ROLLBACK_RECUSADO: o armazenamento financeiro-documentos contém arquivos.';
  END IF;
END $$;
DROP VIEW IF EXISTS fin_expense_overview;
DROP TABLE IF EXISTS fin_document_links, fin_document_versions, fin_documents, fin_expenses, fin_recurrences,
  fin_suppliers, fin_categories, fin_settings, fin_upload_tickets, fin_backup_runs, fin_code_counters, fin_audit_log;
DROP FUNCTION IF EXISTS fin_version_current(), fin_version_immutable(), fin_code_immutable(), fin_document_code(),
  fin_expense_code(), fin_audit_row(), fin_audit_append_only(), fin_touch_updated_at(), fin_refuse_delete(),
  fin_next_code(text, integer, integer);
-- The bucket is empty (checked above); storage protects direct deletes unless explicitly allowed for this transaction.
SELECT set_config('storage.allow_delete_query', 'true', true);
DELETE FROM storage.buckets WHERE id = 'financeiro-documentos';
COMMIT;
