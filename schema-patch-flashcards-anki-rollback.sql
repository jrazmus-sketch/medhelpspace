-- schema-patch-flashcards-anki-rollback.sql
-- Reverses schema-patch-flashcards-anki.sql. Roll the CODE back first (the four-button player writes
-- `rating`; the old two-button code never reads it).
--
--   - Drops flashcard_attempts.rating and its two CHECKs. The answers themselves stay: `result`
--     (correct / incorrect) was always written, so Meu Plano, accuracy and completion are unchanged.
--     Only the record of WHICH of the three "acerto" buttons was pressed is lost.
--   - review_schedule is untouched by the patch, so nothing to restore: intervals written with the
--     four buttons stay valid for the old Errei/Acertei algorithm (same columns, same meaning).
--   - Restores the quick tip texts exactly as they were before (2026-12-05 values) and removes the
--     new "O que significa cada botão" section rows.
--
--   DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:55322/postgres" node scripts/run-sql.js schema-patch-flashcards-anki-rollback.sql

BEGIN;

ALTER TABLE public.flashcard_attempts DROP CONSTRAINT IF EXISTS flashcard_attempts_rating_result_check;
ALTER TABLE public.flashcard_attempts DROP CONSTRAINT IF EXISTS flashcard_attempts_rating_check;
ALTER TABLE public.flashcard_attempts DROP COLUMN IF EXISTS rating;

UPDATE site_content
   SET value = 'Toque para virar o cartão e ver a resposta. Depois, marque com honestidade se **errou** ou **acertou**.',
       updated_at = now()
 WHERE key = 'onboarding.flashcards.body';

UPDATE site_content
   SET value = 'Sua autoavaliação alimenta a **Revisão**: acertou, o cartão demora mais para voltar; errou, ele volta logo.',
       updated_at = now()
 WHERE key = 'onboarding.flashcards.review';

DELETE FROM site_content WHERE key IN ('onboarding.flashcards.botoes.title', 'onboarding.flashcards.botoes.body');

COMMIT;

NOTIFY pgrst, 'reload schema';
