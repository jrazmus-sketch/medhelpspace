-- Rollback of schema-patch-revisao-ajustes-finais-2026-12-06.sql.
--
-- Removes the three Fórmula MedHelp quick-tip rows, but only while each one still holds the text the patch
-- inserted: a row Karina edited inline since is hers and is left alone (it then simply keeps feeding the tip).
-- Deploy the previous code in the same window (it shows the Resumos tip on Fórmula pages again). Without the rows
-- the tip falls back to the text in tips.ts, so removing them never leaves a blank box.

BEGIN;

DELETE FROM site_content
 WHERE (key = 'onboarding.formula.title'
        AND value = 'Como usar o Fórmula MedHelp')
    OR (key = 'onboarding.formula.body'
        AND value = 'Leia a página no seu ritmo. Se quiser retomar este conteúdo mais tarde, marque **“Quero revisar”** no fim da página: ele entra na revisão espaçada e volta na hora certa pela **Revisão**.')
    OR (key = 'onboarding.formula.review'
        AND value = 'Só entra na **Revisão** o que você marcar com “Quero revisar”. Você pode desmarcar quando quiser.');

COMMIT;
