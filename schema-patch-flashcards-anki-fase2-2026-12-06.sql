-- schema-patch-flashcards-anki-fase2-2026-12-06.sql
-- Flashcards four buttons — second round (Karina 2026-12-06, e-mails 1a24ce714b58388d and 1a24d535b4950e9b).
-- Runs AFTER schema-patch-flashcards-anki.sql. Production only with Karina's express approval.
--
-- WHAT THIS DOES (data only — no schema change, single-row writes on site_content; idempotent):
--   1. onboarding.flashcards.botoes.body (Dica rápida, Dicas da plataforma, guia de boas-vindas): her four
--      definitions exactly as she wrote them, lower case after the colon. Upsert: the row is ours.
--   2. sys.flashcards.body (public sales page, Flashcards card): her TEXTO 1 of 06/12 21:47Z, verbatim.
--   3. fc.sr.body (/flashcards-revalida, "Revisão espaçada de verdade"): her TEXTO 2, verbatim.
--   4. fc.sr.card_note: "…e vai espaçando cada vez mais" (her TEXTO 3, approved).
--   5. fc.sr.title: "Revisão espaçada · Memorização inteligente" and fc.sr.card_label: "Exemplo de progressão dos
--      intervalos — opção Bom"; fc.sr.body opens with "Na preparação completa da MedHelpSpace Revalida" (Karina
--      2026-12-06 22:08Z, e-mail 1a24d6726044f44f).
--   Steps 2–5 are GUARDED: the row changes only if it still holds one of the KNOWN earlier texts (production's
--   current text, the old seed text, or the interim proposal). Any other text is left alone with a NOTICE.
--   Production's texts before this patch (read-only check 06/12): sys.flashcards.body = "Você responde, marca se
--   acertou ou errou, …", fc.sr.body = the "some do caminho" text, fc.sr.card_note = "…e some do caminho", fc.sr.title = "Revisão espaçada de verdade",
--   fc.sr.card_label = "O intervalo cresce a cada acerto". The
--   rollback restores exactly those.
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

-- 2–5. Guarded copy updates.
DO $$
DECLARE
  r record;
  n int;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('sys.flashcards.body', ARRAY[
         'Você responde, marca se acertou ou errou, e a repetição espaçada organiza suas próximas revisões. O que você domina aparece menos; o que ainda precisa reforçar volta com mais frequência.',
         'Você se autoavalia — “errei” ou “acertei” — e a repetição espaçada cuida do resto. O que você domina espaça; o que você erra volta amanhã.',
         'Você se autoavalia — De novo, Difícil, Bom ou Fácil — e a repetição espaçada cuida do resto. O que você domina espaça; o que você erra volta amanhã.'],
       'Você avalia seu aprendizado — De novo, Difícil, Bom ou Fácil — e a revisão espaçada ajusta os intervalos de acordo com seu desempenho. Os conteúdos que você domina retornam em intervalos maiores, enquanto aqueles em que você apresenta dificuldade são revisados com maior frequência.'),
      ('fc.sr.body', ARRAY[
         'Cada card que você acerta volta em intervalos cada vez maiores — e some do caminho. Errou? Ele volta amanhã e recomeça. É o sistema que garante que você não esquece na hora da prova.',
         'Cada card que você acerta volta em intervalos cada vez maiores. Errou? Ele volta amanhã e recomeça. É o sistema que garante que você não esquece na hora da prova.',
         'Os Flashcards retornam em intervalos personalizados de acordo com seu desempenho. Os conteúdos que você domina são revisados com menor frequência, enquanto aqueles em que você apresenta dificuldade retornam mais cedo. Essa estratégia fortalece a memorização e a retenção do conhecimento ao longo da preparação para a prova.'],
       'Na preparação completa da MedHelpSpace Revalida, os Flashcards retornam em intervalos personalizados de acordo com seu desempenho. Os conteúdos que você domina são revisados com menor frequência, enquanto aqueles em que você apresenta dificuldade retornam mais cedo. Essa estratégia fortalece a memorização e a retenção do conhecimento ao longo da preparação para a prova.'),
      ('fc.sr.card_note', ARRAY['…e some do caminho'], '…e vai espaçando cada vez mais'),
      ('fc.sr.title', ARRAY['Revisão espaçada de verdade'], 'Revisão espaçada · Memorização inteligente'),
      ('fc.sr.card_label', ARRAY['O intervalo cresce a cada acerto'], 'Exemplo de progressão dos intervalos — opção Bom')
    ) AS t(k, old_values, new_value)
  LOOP
    UPDATE site_content SET value = r.new_value, updated_at = now() WHERE key = r.k AND value = ANY (r.old_values);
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
