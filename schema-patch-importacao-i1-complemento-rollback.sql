-- Rollback of schema-patch-importacao-i1-complemento.sql: drops "Retirar do rascunho" and the group publication. Drafts and the import log are
-- kept as they are (items already marked withdrawn stay withdrawn).
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP FUNCTION IF EXISTS public.content_import_withdraw_question(bigint, text, integer, uuid);
DROP FUNCTION IF EXISTS public.content_import_publish_group(bigint[], integer[], uuid);
COMMIT;
