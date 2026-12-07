-- schema-patch-revisao-ajustes-finais-2026-12-06.sql
--
-- "Dica rápida" of the Fórmula MedHelp pages (Karina 2026-12-06, final adjustments to the Revisão, item 1;
-- final text: her version of 2026-12-07 00:21Z, used word for word).
--
-- A Fórmula page used to show the Resumos tip ("Como ler os resumos", whose line says Resumos do not enter the
-- Revisão). It now has a tip of its own, which says the student can include the page in the spaced review with
-- "Quero revisar"; in the Fórmula REVIEW mode no tip is shown. The Resumos tip is untouched.
-- The same text is the TIPS.formula fallback in app/src/lib/onboarding/tips.ts, so the page reads the same with or
-- without these rows (the rows only make it editable inline, like every other quick tip).
--
-- DATA ONLY. Three NEW keys; each insert is guarded (ON CONFLICT DO NOTHING), so an existing row — for example one
-- edited inline — is never overwritten, and running the file twice changes nothing. No DDL, one short transaction on
-- site_content. Rollback: schema-patch-revisao-ajustes-finais-2026-12-06-rollback.sql.

BEGIN;

INSERT INTO site_content (key, value)
VALUES ('onboarding.formula.title', 'Como usar a Fórmula MedHelp')
ON CONFLICT (key) DO NOTHING;

INSERT INTO site_content (key, value)
VALUES ('onboarding.formula.body', 'Leia o conteúdo no seu ritmo. Se quiser revisá-lo mais tarde, marque **“Quero revisar”** ao final da página. O conteúdo será incluído na revisão espaçada e aparecerá na página Revisão nas datas programadas.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO site_content (key, value)
VALUES ('onboarding.formula.review', 'Na Fórmula MedHelp, a inclusão na revisão espaçada é opcional. Você pode desmarcar essa opção quando quiser.')
ON CONFLICT (key) DO NOTHING;

COMMIT;
