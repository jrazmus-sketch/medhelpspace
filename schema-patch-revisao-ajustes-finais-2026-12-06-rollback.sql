-- Rollback of schema-patch-revisao-ajustes-finais-2026-12-06.sql.
--
-- Removes the three Fórmula MedHelp quick-tip rows, but only while each one still holds the text the patch
-- inserted: a row edited inline since is left alone (it then simply keeps feeding the tip).
-- Deploy the previous code in the same window (it shows the Resumos tip on Fórmula pages again). Without the rows
-- the tip falls back to the text in tips.ts, so removing them never leaves a blank box.

BEGIN;

DELETE FROM site_content
 WHERE (key = 'onboarding.formula.title'
        AND value = 'Como usar a Fórmula MedHelp')
    OR (key = 'onboarding.formula.body'
        AND value = 'Leia o conteúdo no seu ritmo. Se quiser revisá-lo mais tarde, marque **“Quero revisar”** ao final da página. O conteúdo será incluído na revisão espaçada e aparecerá na página Revisão nas datas programadas.')
    OR (key = 'onboarding.formula.review'
        AND value = 'Na Fórmula MedHelp, a inclusão na revisão espaçada é opcional. Você pode desmarcar essa opção quando quiser.');

COMMIT;
