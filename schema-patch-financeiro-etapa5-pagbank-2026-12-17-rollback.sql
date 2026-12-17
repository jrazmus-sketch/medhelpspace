-- Rollback of schema-patch-financeiro-etapa5-pagbank-2026-12-17.sql. Refuses once a real (non-simulated) PagBank file
-- was imported; roll back the CODE only then.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
BEGIN
  IF to_regclass('public.fin_pagbank_imports') IS NOT NULL AND EXISTS (SELECT 1 FROM fin_pagbank_imports WHERE NOT simulated) THEN
    RAISE EXCEPTION 'FIN_ROLLBACK_RECUSADO: já existem relatórios do PagBank importados; reverta somente o código e preserve o histórico.';
  END IF;
END $$;
DROP FUNCTION IF EXISTS fin_pagbank_import(jsonb, jsonb, uuid);
DROP TABLE IF EXISTS fin_pagbank_reviews, fin_pagbank_movements, fin_pagbank_imports;
COMMIT;
