-- Rollback of schema-patch-financeiro-etapa4-2026-12-16.sql. Refuses once a package was generated (the history of
-- what was sent to the accountant is kept); roll back the CODE only then.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
BEGIN
  IF to_regclass('public.fin_export_packages') IS NOT NULL AND EXISTS (SELECT 1 FROM fin_export_packages) THEN
    RAISE EXCEPTION 'FIN_ROLLBACK_RECUSADO: já existem pacotes exportados; reverta somente o código e preserve o histórico.';
  END IF;
END $$;
DROP TABLE IF EXISTS fin_export_packages;
COMMIT;
