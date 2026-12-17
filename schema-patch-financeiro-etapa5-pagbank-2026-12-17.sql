-- schema-patch-financeiro-etapa5-pagbank-2026-12-17.sql — Financeiro v3, Etapa 5 (part 2): PagBank report import and
-- reconciliation (plan v3 item 14) — Karina 2026-12-16, msgs 1a280b8ed535ca44 and 1a280ca83d802582 ("desenvolva a
-- estrutura de importação e conciliação com base na documentação oficial disponível e em dados simulados no ambiente de
-- testes, deixando a validação definitiva dos arquivos reais para posteriormente"). Requires Etapas 1–5 (fechamento).
-- Purely additive: orders, ClinAct invoices, payments, enrollments and access are never read for writing here.
--
-- The layout is PagBank's official EDI ("Extrato Eletrônico", spec v3.01 of 07/07/2026): Transacional and Financeiro
-- extracts, one line per event (sale, cancellation, chargeback, fee…) and per installment, values unsigned with the
-- sign given by the event type.
--
--   • fin_pagbank_imports    — one row per file imported: its SHA-256 (the same file is recognized and not imported
--                              twice), the extract, the period it covers (typed in by the administrator; a day with
--                              no movement has no line), the counts and who imported it. The file itself is NOT kept:
--                              the EDI carries card fragments (BIN, last digits), and only financial fields are stored.
--   • fin_pagbank_movements  — one row per EDI line, normalized, identified by extract + transaction code + event type
--                              + installment + event date and time: importing the same file again, or overlapping
--                              periods, never duplicates. No personal data (no name, CPF, e-mail or card number).
--   • fin_pagbank_reviews    — the divergences an administrator checked ("conferida", with a note). Never deleted.
--   • fin_pagbank_import()   — writes one import and its movements in one transaction and returns the counts.
-- Rollback: …-etapa5-pagbank-2026-12-17-rollback.sql.

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS fin_pagbank_imports (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sha256          text NOT NULL UNIQUE CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  file_name       text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  layout          text NOT NULL CHECK (layout IN ('edi_json', 'edi_csv')),
  extract         text NOT NULL CHECK (extract IN ('transacional', 'financeiro')),
  period_from     date NOT NULL,
  period_to       date NOT NULL,
  rows_read       integer NOT NULL DEFAULT 0 CHECK (rows_read >= 0),
  rows_new        integer NOT NULL DEFAULT 0 CHECK (rows_new >= 0),
  rows_updated    integer NOT NULL DEFAULT 0 CHECK (rows_updated >= 0),
  rows_unchanged  integer NOT NULL DEFAULT 0 CHECK (rows_unchanged >= 0),
  rows_ignored    integer NOT NULL DEFAULT 0 CHECK (rows_ignored >= 0),
  simulated       boolean NOT NULL DEFAULT false,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (period_to >= period_from)
);
COMMENT ON TABLE fin_pagbank_imports IS
  'Plan v3 item 14: PagBank EDI files imported. The file fingerprint (SHA-256) is unique: the same file is never '
  'imported twice. The file itself is not stored (card fragments). simulated = test data (test environment only).';

CREATE TABLE IF NOT EXISTS fin_pagbank_movements (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  extract            text NOT NULL CHECK (extract IN ('transacional', 'financeiro')),
  transaction_code   text NOT NULL CHECK (length(transaction_code) BETWEEN 1 AND 120),
  event_code         text NOT NULL CHECK (event_code ~ '^[0-9]{2}$'),
  movement_type      text NOT NULL CHECK (movement_type IN ('venda', 'cancelamento', 'chargeback', 'disputa', 'taxa', 'ajuste', 'outro')),
  sign               smallint NOT NULL CHECK (sign IN (-1, 1)),
  installment_no     integer NOT NULL DEFAULT 1 CHECK (installment_no >= 0),
  installments_total integer CHECK (installments_total IS NULL OR installments_total >= 0),
  event_date         date NOT NULL,
  event_time         text NOT NULL DEFAULT '' CHECK (event_time = '' OR event_time ~ '^[0-9]{2}:[0-9]{2}:[0-9]{2}$'),
  release_date       date,
  payment_method     text CHECK (payment_method IS NULL OR payment_method IN ('pix', 'boleto', 'credito', 'debito', 'outro')),
  gross_cents        bigint NOT NULL CHECK (gross_cents >= 0),
  fee_cents          bigint NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  net_cents          bigint NOT NULL CHECK (net_cents >= 0),
  reference          text CHECK (reference IS NULL OR length(reference) <= 120),
  sale_key           text CHECK (sale_key IS NULL OR sale_key ~ '^(revalida:[0-9a-f-]{36}|clinact:[A-Za-z0-9_-]{1,80})$'),
  api_code           text CHECK (api_code IS NULL OR length(api_code) <= 64),
  details            jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_import_id    bigint NOT NULL REFERENCES fin_pagbank_imports (id),
  last_import_id     bigint NOT NULL REFERENCES fin_pagbank_imports (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (extract, transaction_code, event_code, installment_no, event_date, event_time)
);
COMMENT ON TABLE fin_pagbank_movements IS
  'Plan v3 item 14: PagBank EDI lines, normalized; unique per extract + transaction + event type + installment + event '
  'date/time. Values unsigned, sign from the event type. Financial fields only. Written only by fin_pagbank_import().';
CREATE INDEX IF NOT EXISTS fin_pagbank_movements_event_idx ON fin_pagbank_movements (event_date);
CREATE INDEX IF NOT EXISTS fin_pagbank_movements_release_idx ON fin_pagbank_movements (release_date);
CREATE INDEX IF NOT EXISTS fin_pagbank_movements_sale_idx ON fin_pagbank_movements (sale_key);
CREATE INDEX IF NOT EXISTS fin_pagbank_movements_tx_idx ON fin_pagbank_movements (transaction_code);

CREATE TABLE IF NOT EXISTS fin_pagbank_reviews (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  divergence_key  text NOT NULL UNIQUE CHECK (length(divergence_key) BETWEEN 3 AND 300),
  note            text NOT NULL CHECK (length(btrim(note)) >= 3),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE fin_pagbank_reviews IS 'Plan v3 item 14: divergences checked by an administrator, with the note.';

-- One import, atomically. p_movements: array of objects with the normalized fields above. A line already known (same
-- identity) is updated only when one of its values changed; otherwise it counts as unchanged.
-- Returns {import_id, new, updated, unchanged}.
CREATE OR REPLACE FUNCTION fin_pagbank_import(p_import jsonb, p_movements jsonb, p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_import bigint;
  v_new int := 0; v_upd int := 0; v_same int := 0;
  m jsonb;
  v_id bigint; v_rc int;
  v_extract text := p_import->>'extract';
BEGIN
  IF p_actor IS NULL THEN RAISE EXCEPTION 'FIN_PAGBANK: autor obrigatório.' USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM fin_pagbank_imports WHERE sha256 = p_import->>'sha256') THEN
    RAISE EXCEPTION 'FIN_PAGBANK_ARQUIVO_REPETIDO: este arquivo já foi importado.' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO fin_pagbank_imports (sha256, file_name, layout, extract, period_from, period_to, rows_read, rows_ignored,
                                   simulated, created_by, updated_by)
  VALUES (p_import->>'sha256', p_import->>'file_name', p_import->>'layout', v_extract, (p_import->>'period_from')::date,
          (p_import->>'period_to')::date, coalesce((p_import->>'rows_read')::int, 0), coalesce((p_import->>'rows_ignored')::int, 0),
          coalesce((p_import->>'simulated')::boolean, false), p_actor, p_actor)
  RETURNING id INTO v_import;

  FOR m IN SELECT * FROM jsonb_array_elements(coalesce(p_movements, '[]'::jsonb)) LOOP
    IF (m->>'event_date')::date < (p_import->>'period_from')::date OR (m->>'event_date')::date > (p_import->>'period_to')::date THEN
      RAISE EXCEPTION 'FIN_PAGBANK_FORA_DO_PERIODO: movimento fora do período informado.' USING ERRCODE = 'P0001';
    END IF;
    v_id := NULL;
    SELECT id INTO v_id FROM fin_pagbank_movements
     WHERE extract = v_extract AND transaction_code = m->>'transaction_code' AND event_code = m->>'event_code'
       AND installment_no = coalesce((m->>'installment_no')::int, 1) AND event_date = (m->>'event_date')::date
       AND event_time = coalesce(m->>'event_time', '');
    IF v_id IS NULL THEN
      INSERT INTO fin_pagbank_movements (extract, transaction_code, event_code, movement_type, sign, installment_no,
        installments_total, event_date, event_time, release_date, payment_method, gross_cents, fee_cents, net_cents,
        reference, sale_key, api_code, details, first_import_id, last_import_id)
      VALUES (v_extract, m->>'transaction_code', m->>'event_code', m->>'movement_type', (m->>'sign')::smallint,
        coalesce((m->>'installment_no')::int, 1), (m->>'installments_total')::int, (m->>'event_date')::date,
        coalesce(m->>'event_time', ''), (m->>'release_date')::date, m->>'payment_method', (m->>'gross_cents')::bigint,
        coalesce((m->>'fee_cents')::bigint, 0), (m->>'net_cents')::bigint, m->>'reference', m->>'sale_key',
        m->>'api_code', coalesce(m->'details', '{}'::jsonb), v_import, v_import);
      v_new := v_new + 1;
    ELSE
      UPDATE fin_pagbank_movements SET
        movement_type = m->>'movement_type',
        sign = (m->>'sign')::smallint,
        installments_total = (m->>'installments_total')::int,
        release_date = (m->>'release_date')::date,
        payment_method = m->>'payment_method',
        gross_cents = (m->>'gross_cents')::bigint,
        fee_cents = coalesce((m->>'fee_cents')::bigint, 0),
        net_cents = (m->>'net_cents')::bigint,
        reference = coalesce(m->>'reference', reference),
        sale_key = coalesce(m->>'sale_key', sale_key),
        api_code = coalesce(m->>'api_code', api_code),
        details = coalesce(m->'details', details),
        last_import_id = v_import,
        updated_at = now()
      WHERE id = v_id AND (
        movement_type IS DISTINCT FROM m->>'movement_type' OR
        sign IS DISTINCT FROM (m->>'sign')::smallint OR
        installments_total IS DISTINCT FROM (m->>'installments_total')::int OR
        release_date IS DISTINCT FROM (m->>'release_date')::date OR
        payment_method IS DISTINCT FROM m->>'payment_method' OR
        gross_cents IS DISTINCT FROM (m->>'gross_cents')::bigint OR
        fee_cents IS DISTINCT FROM coalesce((m->>'fee_cents')::bigint, 0) OR
        net_cents IS DISTINCT FROM (m->>'net_cents')::bigint OR
        (m->>'sale_key' IS NOT NULL AND sale_key IS DISTINCT FROM m->>'sale_key'));
      GET DIAGNOSTICS v_rc = ROW_COUNT;
      IF v_rc > 0 THEN v_upd := v_upd + 1; ELSE
        UPDATE fin_pagbank_movements SET last_import_id = v_import WHERE id = v_id;
        v_same := v_same + 1;
      END IF;
    END IF;
  END LOOP;

  UPDATE fin_pagbank_imports SET rows_new = v_new, rows_updated = v_upd, rows_unchanged = v_same, updated_by = p_actor
   WHERE id = v_import;
  RETURN jsonb_build_object('import_id', v_import, 'new', v_new, 'updated', v_upd, 'unchanged', v_same);
END $$;

-- Security ---------------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fin_pagbank_imports', 'fin_pagbank_movements', 'fin_pagbank_reviews'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON %I FROM service_role', t);
    EXECUTE format('GRANT SELECT ON %I TO service_role', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_no_delete', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION fin_refuse_delete()', t || '_no_delete', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_no_truncate', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION fin_refuse_delete()', t || '_no_truncate', t);
  END LOOP;
END $$;
-- Imports and movements are written only through fin_pagbank_import(); reviews are inserted / updated by the app.
REVOKE INSERT, UPDATE ON fin_pagbank_imports, fin_pagbank_movements FROM service_role;
GRANT INSERT, UPDATE ON fin_pagbank_reviews TO service_role;
-- The import and the reviews are audited (one line per import, not per movement: the counts are on the import).
DROP TRIGGER IF EXISTS fin_pagbank_imports_audit ON fin_pagbank_imports;
CREATE TRIGGER fin_pagbank_imports_audit AFTER INSERT ON fin_pagbank_imports FOR EACH ROW EXECUTE FUNCTION fin_audit_row();
DROP TRIGGER IF EXISTS fin_pagbank_reviews_audit ON fin_pagbank_reviews;
CREATE TRIGGER fin_pagbank_reviews_audit AFTER INSERT OR UPDATE ON fin_pagbank_reviews FOR EACH ROW EXECUTE FUNCTION fin_audit_row();
DROP TRIGGER IF EXISTS fin_pagbank_reviews_touch ON fin_pagbank_reviews;
CREATE TRIGGER fin_pagbank_reviews_touch BEFORE UPDATE ON fin_pagbank_reviews FOR EACH ROW EXECUTE FUNCTION fin_touch_updated_at();

-- The function runs with its owner's rights so it can write the two tables service_role cannot write directly.
ALTER FUNCTION fin_pagbank_import(jsonb, jsonb, uuid) SECURITY DEFINER SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION fin_pagbank_import(jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fin_pagbank_import(jsonb, jsonb, uuid) TO service_role;

COMMIT;
