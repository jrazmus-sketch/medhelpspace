-- Rollback of schema-patch-previa-conteudo-etapa6.sql: removes the two functions it added. Nothing else was
-- touched by the patch, so nothing else changes. Drafts already created by a restore stay (they are ordinary drafts,
-- published or discarded from the editor); versions are never touched.
BEGIN;
SET LOCAL lock_timeout = '3s';

DROP FUNCTION IF EXISTS public.content_version_restore_to_draft(bigint, integer, uuid, boolean);
DROP FUNCTION IF EXISTS public.content_page_draft_eligible(text, bigint, text);

COMMIT;
