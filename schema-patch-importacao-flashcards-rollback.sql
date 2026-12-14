-- Rollback of schema-patch-importacao-flashcards.sql (drops only the function; import log rows stay).
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP FUNCTION IF EXISTS public.content_import_write_deck(bigint, bigint, jsonb, jsonb, jsonb, uuid);
COMMIT;
