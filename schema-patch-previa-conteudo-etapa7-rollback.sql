-- schema-patch-previa-conteudo-etapa7-rollback.sql — undoes schema-patch-previa-conteudo-etapa7.sql.
-- Refuses while something would be lost: a MemoreCards draft (memorecard_drafts has a row; publish or discard it
-- first, which also removes its private files). The published rows (memorecard_items) are never touched by this file.
-- memorecard_versions is history (what each publication replaced) and is KEPT, like content_versions; the private
-- bucket memorecards-rascunho is kept too (Supabase refuses direct deletes from storage tables) — empty it and delete
-- it from the Storage dashboard if wanted. Re-applying the patch afterwards picks the history up again.
-- Apply with LF line endings.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
DECLARE
  n bigint := 0;
BEGIN
  -- dynamic: the table is already gone when this file is run a second time
  IF to_regclass('public.memorecard_drafts') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.memorecard_drafts' INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION 'rollback refused: a MemoreCards draft exists (publish or discard it first)';
    END IF;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.memorecard_version_restore_to_draft(bigint, integer, uuid);
-- the immediate-restore function of the first version of the patch (a test database may still have it)
DROP FUNCTION IF EXISTS public.memorecard_version_restore(bigint, integer, uuid);
DROP FUNCTION IF EXISTS public.memorecard_draft_publish(bigint, integer, uuid, jsonb);
DROP FUNCTION IF EXISTS public.memorecard_apply_cards(bigint, jsonb);
DROP FUNCTION IF EXISTS public.memorecard_clean_cards(jsonb);
DROP FUNCTION IF EXISTS public.memorecard_known_urls(bigint);
DROP FUNCTION IF EXISTS public.memorecard_version_cards(bigint, integer);
DROP FUNCTION IF EXISTS public.memorecard_cards_of(bigint);
DROP FUNCTION IF EXISTS public.memorecard_dim(jsonb);
DROP TABLE IF EXISTS public.memorecard_drafts;
COMMIT;
