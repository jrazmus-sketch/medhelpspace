-- schema-patch-flashcards-anki-fase2-2026-12-06-rollback.sql
-- Reverses schema-patch-flashcards-anki-fase2-2026-12-06.sql (roll the CODE back first).
-- Each row goes back to the text PRODUCTION had before the patch (read-only check 06/12), and only if it still
-- holds the patch's text (a row edited since is left alone). The first patch keeps its own rollback.
--   DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:55322/postgres" node scripts/run-sql.js schema-patch-flashcards-anki-fase2-2026-12-06-rollback.sql

BEGIN;

UPDATE site_content
   SET value = E'**De novo:** Errei ou não consegui lembrar da resposta.\n\n**Difícil:** Acertei, mas tive muita dificuldade para lembrar.\n\n**Bom:** Acertei com algum esforço.\n\n**Fácil:** Acertei imediatamente, sem dificuldade.',
       updated_at = now()
 WHERE key = 'onboarding.flashcards.botoes.body';

UPDATE site_content
   SET value = 'Você responde, marca se acertou ou errou, e a repetição espaçada organiza suas próximas revisões. O que você domina aparece menos; o que ainda precisa reforçar volta com mais frequência.',
       updated_at = now()
 WHERE key = 'sys.flashcards.body'
   AND value = 'Você avalia seu aprendizado — De novo, Difícil, Bom ou Fácil — e a revisão espaçada ajusta os intervalos de acordo com seu desempenho. Os conteúdos que você domina retornam em intervalos maiores, enquanto aqueles em que você apresenta dificuldade são revisados com maior frequência.';

UPDATE site_content
   SET value = 'Cada card que você acerta volta em intervalos cada vez maiores — e some do caminho. Errou? Ele volta amanhã e recomeça. É o sistema que garante que você não esquece na hora da prova.',
       updated_at = now()
 WHERE key = 'fc.sr.body'
   AND value = 'Na preparação completa da MedHelpSpace Revalida, os Flashcards retornam em intervalos personalizados de acordo com seu desempenho. Os conteúdos que você domina são revisados com menor frequência, enquanto aqueles em que você apresenta dificuldade retornam mais cedo. Essa estratégia fortalece a memorização e a retenção do conhecimento ao longo da preparação para a prova.';

UPDATE site_content
   SET value = '…e some do caminho', updated_at = now()
 WHERE key = 'fc.sr.card_note' AND value = '…e vai espaçando cada vez mais';

UPDATE site_content
   SET value = 'Revisão espaçada de verdade', updated_at = now()
 WHERE key = 'fc.sr.title' AND value = 'Revisão espaçada · Memorização inteligente';

UPDATE site_content
   SET value = 'O intervalo cresce a cada acerto', updated_at = now()
 WHERE key = 'fc.sr.card_label' AND value = 'Exemplo de progressão dos intervalos — opção Bom';

COMMIT;

NOTIFY pgrst, 'reload schema';
