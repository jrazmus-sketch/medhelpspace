-- Rollback of schema-patch-vinculos-materiais-2026-12-14.sql: removes exactly the 30 links it inserted.
-- A link carries no student data (progress lives on the materials themselves), so removing it changes only Meu Plano
-- and Revisão's view of the topic, back to what it was before.
BEGIN;
SET LOCAL lock_timeout = '3s';
DELETE FROM topic_content WHERE note = 'Karina 14/12/2026 (vínculos de materiais publicados)';
COMMIT;
