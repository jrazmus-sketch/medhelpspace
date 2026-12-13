-- Rollback of schema-patch-previa-conteudo-etapa4-revisao-retirados.sql. Rows it suspended stay suspended (as a hand
-- retirement leaves them); nothing is deleted.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP TRIGGER IF EXISTS flashcard_items_retire_review ON public.flashcard_items;
DROP FUNCTION IF EXISTS public.flashcard_items_retire_review();
COMMIT;
