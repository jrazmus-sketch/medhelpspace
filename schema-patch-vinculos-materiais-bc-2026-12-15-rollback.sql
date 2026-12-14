-- Rollback of schema-patch-vinculos-materiais-bc-2026-12-15.sql: removes exactly the 50 links it inserted (by note).
-- Topic links only; no material, topic or student row is touched.
BEGIN;
SET LOCAL lock_timeout = '3s';
DELETE FROM topic_content WHERE note = 'Karina 14/12/2026 (vínculos categorias B e C)';
COMMIT;
