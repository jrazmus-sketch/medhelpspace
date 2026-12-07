-- schema-patch-flashcards-anki.sql
-- Flashcards: four self-assessment buttons, Anki style — De novo / Difícil / Bom / Fácil
-- (Karina 2026-12-03, approved for the TEST ENVIRONMENT only).
--
-- WHAT THIS DOES (additive, idempotent, re-run safe):
--   1. flashcard_attempts gains an OPTIONAL `rating` column ('again' | 'hard' | 'good' | 'easy') — the
--      button pressed. The existing `result` column stays the two-valued answer every reader uses
--      (Meu Plano "cards seen", theme-grid accuracy, pace, site completion): only 'again' (De novo) is
--      'incorrect' (Karina 03/12 — Difícil counts as acerto). A CHECK keeps the two columns consistent.
--      Existing rows keep rating NULL; NO existing row is changed or deleted.
--   2. review_schedule: NOTHING changes — same columns, same rows, same intervals/ease/due dates. The new
--      intervals are computed in app code (app/src/lib/review/flashcard-anki.ts) from the stored state.
--   3. The quick tip "Como funcionam os flashcards" (Dica rápida, Dicas da plataforma, onboarding):
--      onboarding.flashcards.body / .review updated, and a new titled section
--      onboarding.flashcards.botoes.title / .body with her four meanings, verbatim.
--      Keep equal to the fallback in app/src/lib/onboarding/tips.ts.
--
-- Locks: ADD COLUMN (nullable, no default) is metadata-only; the CHECKs scan flashcard_attempts
-- (tiny). site_content: four single-row upserts.
-- Rollback: schema-patch-flashcards-anki-rollback.sql (roll the CODE back first).
--
-- Apply (test environment):
--   DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:55322/postgres" node scripts/run-sql.js schema-patch-flashcards-anki.sql

BEGIN;

ALTER TABLE public.flashcard_attempts ADD COLUMN IF NOT EXISTS rating text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'flashcard_attempts_rating_check') THEN
    ALTER TABLE public.flashcard_attempts
      ADD CONSTRAINT flashcard_attempts_rating_check
      CHECK (rating IS NULL OR rating IN ('again', 'hard', 'good', 'easy'));
  END IF;
  -- Only "De novo" is an error: rating 'again' <=> result 'incorrect'.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'flashcard_attempts_rating_result_check') THEN
    ALTER TABLE public.flashcard_attempts
      ADD CONSTRAINT flashcard_attempts_rating_result_check
      CHECK (rating IS NULL OR ((rating = 'again') = (result = 'incorrect')));
  END IF;
END $$;

COMMENT ON COLUMN public.flashcard_attempts.rating IS
  'Button pressed (again=De novo, hard=Difícil, good=Bom, easy=Fácil). NULL = answered before the four buttons (Errei/Acertei). Only again is result=incorrect.';

-- ── Quick tip "Como funcionam os flashcards" ───────────────────────────────────────────────
INSERT INTO site_content (key, value)
VALUES (
  'onboarding.flashcards.body',
  'Toque para virar o cartão e ver a resposta. Depois, escolha a opção que melhor representa seu desempenho: **De novo, Difícil, Bom ou Fácil.** Acima de cada botão, você verá quando o cartão retornará para revisão. No computador, utilize as teclas **1, 2, 3 e 4.**'
)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

INSERT INTO site_content (key, value)
VALUES (
  'onboarding.flashcards.review',
  'Sua autoavaliação alimenta a **Revisão**: **De novo** conta como erro e o cartão volta ainda nesta sessão e amanhã; **Difícil**, **Bom** e **Fácil** contam como acerto, e o cartão demora cada vez mais para voltar — menos no Difícil, mais no Fácil.'
)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

INSERT INTO site_content (key, value)
VALUES ('onboarding.flashcards.botoes.title', 'O que significa cada botão')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

INSERT INTO site_content (key, value)
VALUES (
  'onboarding.flashcards.botoes.body',
  E'**De novo:** Errei ou não consegui lembrar da resposta.\n\n**Difícil:** Acertei, mas tive muita dificuldade para lembrar.\n\n**Bom:** Acertei com algum esforço.\n\n**Fácil:** Acertei imediatamente, sem dificuldade.'
)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

COMMIT;

NOTIFY pgrst, 'reload schema';
