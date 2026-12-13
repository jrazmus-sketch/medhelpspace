-- Rollback of schema-patch-importacao-recursos.sql: back to the I1 resource list. Refused while the log has an import
-- of another resource (the log is history and is never deleted).

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.content_imports WHERE resource <> 'questoes_oficiais') THEN
    RAISE EXCEPTION 'content_imports has imports of other resources: rollback refused';
  END IF;
END $$;

ALTER TABLE public.content_imports DROP CONSTRAINT IF EXISTS content_imports_resource_check;
ALTER TABLE public.content_imports ADD CONSTRAINT content_imports_resource_check CHECK (resource IN ('questoes_oficiais'));

COMMIT;
