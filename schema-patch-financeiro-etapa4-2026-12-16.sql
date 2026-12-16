-- schema-patch-financeiro-etapa4-2026-12-16.sql — Financeiro v3, Etapa 4: Exportação para a contabilidade
-- (Karina 2026-12-16, msg 1a280b8ed535ca44). Requires Etapas 1–3. Purely additive.
--
--   • fin_export_packages — one row per package generated (plan v3 item 12): the selection (month / date range /
--     competence range / year, groups), its version number per selection (…_2027-01_v2.zip), the manifest of what it
--     contained (each record's identification and fingerprint, each file's SHA-256), what changed since the previous
--     version, the files that could not be included, and who generated it. Never deleted.
-- The ZIP itself is assembled in the administrator's browser and written straight to disk; nothing is stored on the
-- server but this record. Same security as Etapa 1. Rollback: …-etapa4-2026-12-16-rollback.sql.

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS fin_export_packages (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  selection_key    text NOT NULL,                   -- e.g. "competencia:2027-01..2027-01|01,02,03,05,06,07"
  mode             text NOT NULL CHECK (mode IN ('mes', 'datas', 'competencias', 'ano')),
  period_from      date NOT NULL,
  period_to        date NOT NULL,
  groups           text[] NOT NULL,
  format           text NOT NULL CHECK (format IN ('xlsx', 'csv')),
  version          integer NOT NULL CHECK (version > 0),
  file_name        text NOT NULL,
  status           text NOT NULL DEFAULT 'preparado' CHECK (status IN ('preparado', 'concluido', 'interrompido')),
  manifest         jsonb NOT NULL DEFAULT '{}'::jsonb,
  changes          jsonb NOT NULL DEFAULT '{}'::jsonb,
  pendencies_count integer NOT NULL DEFAULT 0,
  files_expected   integer NOT NULL DEFAULT 0,
  files_included   integer,
  files_failed     jsonb,
  bytes_written    bigint,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  updated_by       uuid NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (selection_key, version),
  CHECK (period_to >= period_from),
  CHECK (cardinality(groups) > 0)
);
COMMENT ON TABLE fin_export_packages IS
  'Plan v3 item 12: accounting packages generated. Versioned per selection; manifest and changes since the previous '
  'version kept for the history. The ZIP is assembled in the browser; only this record is stored.';
CREATE INDEX IF NOT EXISTS fin_export_packages_created_idx ON fin_export_packages (created_at DESC);

DO $$
DECLARE t text := 'fin_export_packages';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
  EXECUTE format('REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON %I FROM service_role', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO service_role', t);
  EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_no_delete', t);
  EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION fin_refuse_delete()', t || '_no_delete', t);
  EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_no_truncate', t);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION fin_refuse_delete()', t || '_no_truncate', t);
  EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_touch', t);
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION fin_touch_updated_at()', t || '_touch', t);
  EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_audit', t);
  EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION fin_audit_row()', t || '_audit', t);
END $$;

COMMIT;
