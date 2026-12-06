-- schema-patch-revisao-ajustes-finais-2026-12-06.sql
--
-- "Dica rápida" of the Fórmula MedHelp pages (Karina 2026-12-06, final adjustments to the Revisão, item 1).
--
-- A Fórmula page used to show the Resumos tip ("Como ler os resumos", whose line says Resumos do not enter the
-- Revisão). It now has a tip of its own, which says the student can include the page in the spaced review with
-- "Quero revisar"; in the Fórmula REVIEW mode no tip is shown. The Resumos tip is untouched.
--
-- TEXTO NOVO — para aprovação da Karina. Written 2026-12-06; the same text is the TIPS.formula fallback in
-- app/src/lib/onboarding/tips.ts, so the page reads the same with or without these rows (the rows only make it
-- editable inline, like every other quick tip).
--
-- DATA ONLY. Three NEW keys; each insert is guarded (ON CONFLICT DO NOTHING), so an existing row — for example one
-- Karina already edited — is never overwritten, and running the file twice changes nothing. No DDL, no table
-- rewrite, one short transaction on site_content.
-- Rollback: schema-patch-revisao-ajustes-finais-2026-12-06-rollback.sql.

BEGIN;

INSERT INTO site_content (key, value)
VALUES ('onboarding.formula.title', 'Como usar o Fórmula MedHelp')
ON CONFLICT (key) DO NOTHING;

INSERT INTO site_content (key, value)
VALUES (
  'onboarding.formula.body',
  'Leia a página no seu ritmo. Se quiser retomar este conteúdo mais tarde, marque **“Quero revisar”** no fim da página: ele entra na revisão espaçada e volta na hora certa pela **Revisão**.'
)
ON CONFLICT (key) DO NOTHING;

INSERT INTO site_content (key, value)
VALUES (
  'onboarding.formula.review',
  'Só entra na **Revisão** o que você marcar com “Quero revisar”. Você pode desmarcar quando quiser.'
)
ON CONFLICT (key) DO NOTHING;

COMMIT;
