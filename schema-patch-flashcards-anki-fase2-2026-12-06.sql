-- schema-patch-flashcards-anki-fase2-2026-12-06.sql
-- Flashcards four buttons — second round (Karina 2026-12-06, e-mail 1a24ce714b58388d). TEST ENVIRONMENT ONLY.
-- Runs AFTER schema-patch-flashcards-anki.sql.
--
-- WHAT THIS DOES (data only — no schema change, no table lock beyond a few single-row writes; idempotent):
--   1. onboarding.flashcards.botoes.body (Dica rápida "Como funcionam os flashcards", Dicas da plataforma,
--      guia de boas-vindas): her four definitions exactly as she wrote them in the 06/12 e-mail, lower case
--      after the colon: "De novo: errei ou não consegui lembrar da resposta." etc. (the first patch had the
--      sentence capitalised). Upsert: the row is ours.
--   2. sys.flashcards.body (public sales page, "Sistema" section — Flashcards card): the old copy named the
--      two-button flow ("errei" ou "acertei"). New: "Você se autoavalia — De novo, Difícil, Bom ou Fácil — e a
--      repetição espaçada cuida do resto. ..." (TEXTO NOVO — para aprovação da Karina; public/commercial: it
--      must go live TOGETHER with the new Flashcards).
--   3. fc.sr.body / fc.sr.card_note (lead page of the 50 free Flashcards, /flashcards-revalida): the fallback
--      text said a card "some do caminho" once mastered, which is no longer true (a card never leaves the
--      system: it keeps coming back, more and more spaced). These two rows do not exist on LOCAL (the page
--      shows the code fallback); on production they may. They are updated ONLY if they still hold the exact
--      old fallback text — a text Karina edited herself is never overwritten.
--   Steps 2 and 3 are GUARDED UPDATEs (WHERE value = <old exact text>): a row with any other text is left
--   alone, and the patch says so with a NOTICE so it can be reviewed by hand.
--
-- Rollback: schema-patch-flashcards-anki-fase2-2026-12-06-rollback.sql
-- Apply (test environment):
--   DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:55322/postgres" node scripts/run-sql.js schema-patch-flashcards-anki-fase2-2026-12-06.sql

BEGIN;

-- 1. The four definitions, verbatim.
INSERT INTO site_content (key, value)
VALUES (
  'onboarding.flashcards.botoes.body',
  E'**De novo:** errei ou não consegui lembrar da resposta.\n\n**Difícil:** acertei, mas tive muita dificuldade para lembrar.\n\n**Bom:** acertei com algum esforço.\n\n**Fácil:** acertei imediatamente, sem dificuldade.'
)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

-- 2 + 3. Guarded copy updates.
DO $$
DECLARE
  r record;
  n int;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('sys.flashcards.body',
       'Você se autoavalia — “errei” ou “acertei” — e a repetição espaçada cuida do resto. O que você domina espaça; o que você erra volta amanhã.',
       'Você se autoavalia — De novo, Difícil, Bom ou Fácil — e a repetição espaçada cuida do resto. O que você domina espaça; o que você erra volta amanhã.'),
      ('fc.sr.body',
       'Cada card que você acerta volta em intervalos cada vez maiores — e some do caminho. Errou? Ele volta amanhã e recomeça. É o sistema que garante que você não esquece na hora da prova.',
       'Cada card que você acerta volta em intervalos cada vez maiores. Errou? Ele volta amanhã e recomeça. É o sistema que garante que você não esquece na hora da prova.'),
      ('fc.sr.card_note',
       '…e some do caminho',
       '…e vai espaçando cada vez mais')
    ) AS t(k, old_value, new_value)
  LOOP
    UPDATE site_content SET value = r.new_value, updated_at = now() WHERE key = r.k AND value = r.old_value;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n = 0 THEN
      IF EXISTS (SELECT 1 FROM site_content WHERE key = r.k AND value = r.new_value) THEN
        RAISE NOTICE 'site_content % already has the new text', r.k;
      ELSIF EXISTS (SELECT 1 FROM site_content WHERE key = r.k) THEN
        RAISE NOTICE 'site_content % holds DIFFERENT text (edited by hand?) - NOT changed; review it', r.k;
      ELSE
        RAISE NOTICE 'site_content % has no row - the page shows the code fallback (already updated)', r.k;
      END IF;
    END IF;
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
