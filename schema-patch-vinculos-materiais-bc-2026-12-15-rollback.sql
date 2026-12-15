-- Rollback of schema-patch-vinculos-materiais-bc-2026-12-15.sql: removes exactly the 50 links and the 5 Revisão
-- indications it inserted (by note / justification prefix).
-- Topic links and Revisão indications only; no material, topic or student row is touched.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
BEGIN
  IF to_regclass('public.review_material_indications') IS NOT NULL THEN
    DELETE FROM review_material_indications WHERE justification LIKE 'Karina 15/12/2026:%';
  END IF;
END $$;
DELETE FROM topic_content WHERE note = 'Karina 14/12/2026 (vínculos categorias B e C)';
COMMIT;
