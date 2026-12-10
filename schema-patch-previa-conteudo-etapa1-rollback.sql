-- Rollback of schema-patch-previa-conteudo-etapa1.sql. Removes the two tables and three functions it added.
-- Refuses while any version was recorded (a publication by the new editor happened: its history must not be lost).
-- Open drafts are discarded with the table (the published content never depended on them).
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
BEGIN
  IF to_regclass('public.content_versions') IS NOT NULL AND EXISTS (SELECT 1 FROM public.content_versions) THEN
    RAISE EXCEPTION 'content_versions has rows: export them before rolling back';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.content_version_to_draft(bigint, integer, uuid);
DROP FUNCTION IF EXISTS public.content_draft_publish(bigint, integer, uuid, jsonb);
DROP FUNCTION IF EXISTS public.content_page_snapshot(bigint);
DROP TABLE IF EXISTS public.content_versions;
DROP TABLE IF EXISTS public.content_drafts;
COMMIT;
