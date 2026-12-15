-- Rollback of schema-patch-conferencia-vinculos-2026-12-15.sql. Drops the check, the admin functions, the history
-- trigger, the Revisão indications and the tables (the exceptions and the link history are lost: export them first if they matter).
-- topic_content rows are not touched.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP TRIGGER IF EXISTS topic_content_link_history ON topic_content;
DROP VIEW IF EXISTS review_indication_check;
DROP FUNCTION IF EXISTS review_indication_set(uuid, text, bigint, bigint, text);
DROP FUNCTION IF EXISTS review_indication_clear(uuid, text, bigint, text);
DROP TABLE IF EXISTS review_material_indications;
DROP FUNCTION IF EXISTS review_indication_history();
DROP VIEW IF EXISTS material_link_check;
DROP VIEW IF EXISTS material_link_materials;
DROP FUNCTION IF EXISTS material_link_create(uuid, text, bigint, bigint, text);
DROP FUNCTION IF EXISTS material_link_move(uuid, bigint, bigint, text);
DROP FUNCTION IF EXISTS material_link_delete(uuid, bigint, text);
DROP FUNCTION IF EXISTS material_exception_set(uuid, text, bigint, text, text);
DROP FUNCTION IF EXISTS material_exception_clear(uuid, text, bigint, text);
DROP FUNCTION IF EXISTS material_link_set_context(uuid, text, text);
DROP TABLE IF EXISTS material_link_exceptions;
DROP TABLE IF EXISTS material_link_history;
DROP FUNCTION IF EXISTS topic_content_link_history();
DROP FUNCTION IF EXISTS material_link_exception_history();
DROP FUNCTION IF EXISTS material_link_history_no_change();
DROP FUNCTION IF EXISTS topic_content_material_id(topic_content);
COMMIT;
