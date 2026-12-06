-- schema-patch-flashcards-anki-fase2-2026-12-06-rollback.sql
-- Reverses schema-patch-flashcards-anki-fase2-2026-12-06.sql (roll the CODE back first).
-- Each row goes back to the text it had BEFORE that patch, and only if it still holds the patch's text
-- (a row edited since is left alone). The first patch (schema-patch-flashcards-anki.sql) keeps its own rollback.
--   DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:55322/postgres" node scripts/run-sql.js schema-patch-flashcards-anki-fase2-2026-12-06-rollback.sql

BEGIN;

UPDATE site_content
   SET value = E'**De novo:** Errei ou não consegui lembrar da resposta.\n\n**Difícil:** Acertei, mas tive muita dificuldade para lembrar.\n\n**Bom:** Acertei com algum esforço.\n\n**Fácil:** Acertei imediatamente, sem dificuldade.',
       updated_at = now()
 WHERE key = 'onboarding.flashcards.botoes.body';

UPDATE site_content
   SET value = 'Você se autoavalia — “errei” ou “acertei” — e a repetição espaçada cuida do resto. O que você domina espaça; o que você erra volta amanhã.',
       updated_at = now()
 WHERE key = 'sys.flashcards.body'
   AND value = 'Você se autoavalia — De novo, Difícil, Bom ou Fácil — e a repetição espaçada cuida do resto. O que você domina espaça; o que você erra volta amanhã.';

UPDATE site_content
   SET value = 'Cada card que você acerta volta em intervalos cada vez maiores — e some do caminho. Errou? Ele volta amanhã e recomeça. É o sistema que garante que você não esquece na hora da prova.',
       updated_at = now()
 WHERE key = 'fc.sr.body'
   AND value = 'Cada card que você acerta volta em intervalos cada vez maiores. Errou? Ele volta amanhã e recomeça. É o sistema que garante que você não esquece na hora da prova.';

UPDATE site_content
   SET value = '…e some do caminho', updated_at = now()
 WHERE key = 'fc.sr.card_note' AND value = '…e vai espaçando cada vez mais';

COMMIT;

NOTIFY pgrst, 'reload schema';
