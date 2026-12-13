-- schema-patch-previa-conteudo-etapa4-revisao-retirados.sql
-- Preview Etapa 4 complement (Karina 2026-12-13, Parte 3 item 1): a retired Flashcards card keeps its records but no
-- longer appears as a pending review while it is retired; a restored card comes back to the review.
--
-- WHAT IT IS (additive: one function, one trigger; nothing existing is changed)
--   A card leaves its deck by moving to the deck's `retirados-<slug>` page (content_flashcard_apply, or a whole group
--   moved there). The Revisão due list reads review_schedule rows with suspended = false, so a retired card's rows
--   would stay due. This trigger follows the card's page:
--     • into a retirados-* page  → its flashcard review_schedule rows are suspended (rows, intervals, dates, lapses and
--       answers are kept as they are — nothing is reset or deleted);
--     • out of a retirados-* page (a version restore brings it back, same id) → those rows are active again.
--   It is the same rule the earlier hand retirements followed ("Revisão rows suspended"). A student cannot suspend a
--   flashcard (actions/review.ts), so re-activating a returning card never undoes a student's own choice.
-- ROLLBACK: schema-patch-previa-conteudo-etapa4-revisao-retirados-rollback.sql (drops the trigger and the function;
--   rows it suspended stay suspended, as a hand retirement leaves them).

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.flashcard_items_retire_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  was_retired boolean;
  now_retired boolean;
BEGIN
  SELECT coalesce(slug LIKE 'retirados-%', false) INTO was_retired FROM pages WHERE id = OLD.page_id;
  SELECT coalesce(slug LIKE 'retirados-%', false) INTO now_retired FROM pages WHERE id = NEW.page_id;
  IF now_retired AND NOT coalesce(was_retired, false) THEN
    UPDATE review_schedule SET suspended = true
     WHERE item_type = 'flashcard' AND item_id = NEW.id AND NOT suspended;
  ELSIF coalesce(was_retired, false) AND NOT coalesce(now_retired, false) THEN
    UPDATE review_schedule SET suspended = false
     WHERE item_type = 'flashcard' AND item_id = NEW.id AND suspended;
  END IF;
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION public.flashcard_items_retire_review() IS
  'A card moved into a retirados-* deck: its Revisão rows are suspended (kept, not reset); moved out (restore): active again. Karina 2026-12-13.';
REVOKE ALL ON FUNCTION public.flashcard_items_retire_review() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS flashcard_items_retire_review ON public.flashcard_items;
CREATE TRIGGER flashcard_items_retire_review
  AFTER UPDATE ON public.flashcard_items
  FOR EACH ROW WHEN (OLD.page_id IS DISTINCT FROM NEW.page_id)
  EXECUTE FUNCTION public.flashcard_items_retire_review();

COMMIT;
