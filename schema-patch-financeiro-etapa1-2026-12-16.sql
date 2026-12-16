-- schema-patch-financeiro-etapa1-2026-12-16.sql — Financeiro v3, Etapa 1: Documentos e despesas
-- (Karina 2026-12-16 21:18Z, msg 1a280b8ed535ca44: all five stages of the plan v3 of 10/12/2026 authorized,
-- development through production, with the plan's safety procedures).
--
-- What it adds (purely additive: no existing table, column, row, function, order, payment, enrollment, access,
-- refund, NFS-e or ambassador commission is changed):
--   • fin_settings        — key/value settings of the module (opening date, initial balance, provision %, …); every
--                            value is entered by a person, nothing is presumed.
--   • fin_categories       — expense categories, initial list of plan v3 item 7, editable (never deleted: deactivated).
--   • fin_suppliers        — suppliers, offered again on the next expense.
--   • fin_recurrences      — recurring expenses; each generates the next occurrence as "prevista".
--   • fin_expenses         — expenses (retroactive allowed), with competence month, due/paid dates, payment method,
--                            funding source (empresa / sócia), cost centre, documents. Code DES-YYYY-NNNN.
--   • fin_documents, fin_document_versions, fin_document_links — document centre: every file version is kept
--                            (replacement keeps the previous one, with author, date and reason); links to movements
--                            are removed only logically. Code DOC-YYYY-NNNNN.
--   • fin_upload_tickets   — the private upload addresses handed out by the server (direct browser → storage upload);
--                            a file is registered only against a ticket issued to that administrator.
--   • fin_audit_log        — append-only audit (create, change, replace, download, export, import, close, reopen),
--                            filled by triggers (actor = updated_by / created_by) and by the server (downloads).
--   • fin_backup_runs      — the nightly incremental copy of the files to the private Bunny zone, with failures.
--   • storage bucket financeiro-documentos — PRIVATE (no public address; signed addresses only), PDF / XML / JPG / PNG,
--                            25 MB per file; no storage.objects policy, so only the service role reaches it.
-- Security: RLS on every table with NO policy and no grant to anon / authenticated; the service role may SELECT,
-- INSERT and UPDATE but never DELETE, and a trigger refuses DELETE for everybody (movements and documents are
-- cancelled or archived with a reason). Access is checked in the server (super_admin / billing_admin) before any call.
-- Rollback: schema-patch-financeiro-etapa1-2026-12-16-rollback.sql (refuses when real data exists). Re-run safe.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- 0. Shared helpers -------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fin_refuse_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FIN_EXCLUSAO_PROIBIDA: % não aceita exclusão; cancele ou arquive com motivo.', TG_TABLE_NAME
    USING ERRCODE = 'P0001';
END $$;

CREATE OR REPLACE FUNCTION fin_touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE TABLE IF NOT EXISTS fin_code_counters (
  prefix  text    NOT NULL,
  year    integer NOT NULL,
  last    integer NOT NULL DEFAULT 0,
  PRIMARY KEY (prefix, year)
);
ALTER TABLE fin_code_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON fin_code_counters FROM PUBLIC, anon, authenticated;

-- Next sequential code for a prefix and year: DES-2027-0012, DOC-2027-00031. Atomic (row lock on the counter).
CREATE OR REPLACE FUNCTION fin_next_code(p_prefix text, p_year integer, p_width integer) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  INSERT INTO fin_code_counters (prefix, year, last) VALUES (p_prefix, p_year, 1)
  ON CONFLICT (prefix, year) DO UPDATE SET last = fin_code_counters.last + 1
  RETURNING last INTO n;
  RETURN p_prefix || '-' || p_year::text || '-' || lpad(n::text, p_width, '0');
END $$;

-- 1. Audit ----------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_audit_log (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at           timestamptz NOT NULL DEFAULT now(),
  actor        uuid,
  action       text NOT NULL,
  entity_type  text NOT NULL,
  entity_id    text,
  details      jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS fin_audit_log_entity_idx ON fin_audit_log (entity_type, entity_id, at DESC);
COMMENT ON TABLE fin_audit_log IS
  'Financeiro audit (plan v3 item 18): create, change, replace, download, export, import, close, reopen; append-only.';
ALTER TABLE fin_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON fin_audit_log FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION fin_audit_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FIN_AUDITORIA_IMUTAVEL: o registro de auditoria do Financeiro não pode ser alterado nem excluído.'
    USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS fin_audit_log_immutable ON fin_audit_log;
CREATE TRIGGER fin_audit_log_immutable BEFORE UPDATE OR DELETE ON fin_audit_log
  FOR EACH ROW EXECUTE FUNCTION fin_audit_append_only();

-- Generic row audit: one line per insert / update with the changed columns (before → after).
CREATE OR REPLACE FUNCTION fin_audit_row() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_new jsonb := to_jsonb(NEW);
  v_old jsonb;
  v_changes jsonb := '{}'::jsonb;
  k text;
  v_actor uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_actor := COALESCE(NULLIF(v_new->>'created_by', ''), NULLIF(v_new->>'uploaded_by', ''))::uuid;
    INSERT INTO fin_audit_log (actor, action, entity_type, entity_id, details)
    VALUES (v_actor, 'criado', TG_TABLE_NAME, v_new->>'id', v_new - 'created_at' - 'updated_at');
  ELSE
    v_old := to_jsonb(OLD);
    FOR k IN SELECT jsonb_object_keys(v_new) LOOP
      IF k NOT IN ('updated_at') AND (v_new->k) IS DISTINCT FROM (v_old->k) THEN
        v_changes := v_changes || jsonb_build_object(k, jsonb_build_object('antes', v_old->k, 'depois', v_new->k));
      END IF;
    END LOOP;
    IF v_changes = '{}'::jsonb THEN RETURN NEW; END IF;
    v_actor := COALESCE(NULLIF(v_new->>'updated_by', '')::uuid, NULLIF(v_new->>'created_by', '')::uuid);
    INSERT INTO fin_audit_log (actor, action, entity_type, entity_id, details)
    VALUES (v_actor, 'alterado', TG_TABLE_NAME, v_new->>'id', v_changes);
  END IF;
  RETURN NEW;
END $$;

-- 2. Settings -------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_settings (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key         text NOT NULL UNIQUE CHECK (key ~ '^[a-z0-9_]+$'),
  value       jsonb,
  note        text,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE fin_settings IS
  'Financeiro settings typed in by an administrator (company opening date, initial balance, provision %, …). '
  'A missing key means "pendente": nothing fiscal is presumed (Karina 2026-12-16).';

-- 3. Categories and suppliers ---------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_categories (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text NOT NULL CHECK (length(btrim(name)) > 0),
  active      boolean NOT NULL DEFAULT true,
  position    integer NOT NULL DEFAULT 0,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fin_categories_name_uq ON fin_categories (lower(btrim(name)));

CREATE TABLE IF NOT EXISTS fin_suppliers (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text NOT NULL CHECK (length(btrim(name)) > 0),
  document    text,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fin_suppliers_name_uq ON fin_suppliers (lower(btrim(name)));

-- 4. Recurrences ----------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_recurrences (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  description     text NOT NULL CHECK (length(btrim(description)) > 0),
  supplier_id     bigint REFERENCES fin_suppliers (id),
  category_id     bigint NOT NULL REFERENCES fin_categories (id),
  amount_cents    bigint NOT NULL CHECK (amount_cents > 0),
  frequency       text NOT NULL CHECK (frequency IN ('mensal', 'anual')),
  due_day         smallint CHECK (due_day BETWEEN 1 AND 31),
  start_month     date NOT NULL CHECK (extract(day FROM start_month) = 1),
  end_month       date CHECK (end_month IS NULL OR extract(day FROM end_month) = 1),
  payment_method  text CHECK (payment_method IN ('pix', 'boleto', 'cartao_empresa', 'cartao_socia', 'debito', 'transferencia')),
  funding_source  text NOT NULL DEFAULT 'empresa' CHECK (funding_source IN ('empresa', 'socia')),
  cost_center     text CHECK (cost_center IN ('revalida', 'clinact', 'medhelp_60d', 'geral')),
  notes           text,
  active          boolean NOT NULL DEFAULT true,
  end_reason      text,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (end_month IS NULL OR end_month >= start_month)
);

-- 5. Expenses -------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_expenses (
  id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                  text UNIQUE,
  description           text NOT NULL CHECK (length(btrim(description)) > 0),
  supplier_id           bigint REFERENCES fin_suppliers (id),
  category_id           bigint NOT NULL REFERENCES fin_categories (id),
  amount_cents          bigint NOT NULL CHECK (amount_cents > 0),
  expense_date          date NOT NULL,
  competence_month      date NOT NULL CHECK (extract(day FROM competence_month) = 1),
  due_date              date,
  paid_date             date,
  payment_method        text CHECK (payment_method IN ('pix', 'boleto', 'cartao_empresa', 'cartao_socia', 'debito', 'transferencia')),
  funding_source        text NOT NULL CHECK (funding_source IN ('empresa', 'socia')),
  cost_center           text CHECK (cost_center IN ('revalida', 'clinact', 'medhelp_60d', 'geral')),
  notes                 text,
  status                text NOT NULL DEFAULT 'confirmada' CHECK (status IN ('confirmada', 'prevista', 'cancelada')),
  cancel_reason         text,
  docs_not_applicable   boolean NOT NULL DEFAULT false,
  docs_na_reason        text,
  recurrence_id         bigint REFERENCES fin_recurrences (id),
  payment_batch_ref     text,
  partner_confirmed_at  timestamptz,
  partner_confirmed_by  uuid,
  created_by            uuid NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid NOT NULL,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'cancelada' OR length(btrim(coalesce(cancel_reason, ''))) > 0),
  CHECK (NOT docs_not_applicable OR length(btrim(coalesce(docs_na_reason, ''))) > 0),
  CHECK (funding_source = 'socia' OR partner_confirmed_at IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS fin_expenses_recurrence_month_uq
  ON fin_expenses (recurrence_id, competence_month) WHERE recurrence_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS fin_expenses_competence_idx ON fin_expenses (competence_month);
CREATE INDEX IF NOT EXISTS fin_expenses_due_idx ON fin_expenses (due_date) WHERE paid_date IS NULL;
COMMENT ON TABLE fin_expenses IS
  'Expenses (plan v3 item 7). A card purchase IS the expense; paying the invoice only marks its expenses paid '
  '(payment_batch_ref). An expense paid by the partner is recognised once, as an expense; its reimbursement '
  '(Etapa 3) never creates a new expense.';

CREATE OR REPLACE FUNCTION fin_expense_code() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS NULL THEN
    NEW.code := fin_next_code('DES', extract(year FROM NEW.expense_date)::integer, 4);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fin_expenses_code ON fin_expenses;
CREATE TRIGGER fin_expenses_code BEFORE INSERT ON fin_expenses FOR EACH ROW EXECUTE FUNCTION fin_expense_code();

-- The code never changes once given.
CREATE OR REPLACE FUNCTION fin_code_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION 'FIN_CODIGO_IMUTAVEL: a identificação % não pode ser alterada.', OLD.code USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fin_expenses_code_immutable ON fin_expenses;
CREATE TRIGGER fin_expenses_code_immutable BEFORE UPDATE ON fin_expenses FOR EACH ROW EXECUTE FUNCTION fin_code_immutable();

-- 6. Documents ------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_documents (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code              text UNIQUE,
  title             text NOT NULL CHECK (length(btrim(title)) > 0),
  doc_type          text NOT NULL CHECK (doc_type IN (
                      'nota_fiscal_fornecedor', 'recibo', 'comprovante_pagamento', 'fatura_cartao', 'boleto',
                      'contrato', 'guia_tributo', 'declaracao', 'nfse_pdf', 'nfse_xml', 'relatorio_pagbank',
                      'extrato_bancario', 'outro')),
  reference_date    date,
  competence_month  date CHECK (competence_month IS NULL OR extract(day FROM competence_month) = 1),
  supplier_id       bigint REFERENCES fin_suppliers (id),
  notes             text,
  status            text NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo', 'arquivado')),
  archive_reason    text,
  current_version   integer NOT NULL DEFAULT 0,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid NOT NULL,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'arquivado' OR length(btrim(coalesce(archive_reason, ''))) > 0)
);

CREATE OR REPLACE FUNCTION fin_document_code() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS NULL THEN
    NEW.code := fin_next_code('DOC', extract(year FROM coalesce(NEW.reference_date, (now() AT TIME ZONE 'America/Sao_Paulo')::date))::integer, 5);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fin_documents_code ON fin_documents;
CREATE TRIGGER fin_documents_code BEFORE INSERT ON fin_documents FOR EACH ROW EXECUTE FUNCTION fin_document_code();
DROP TRIGGER IF EXISTS fin_documents_code_immutable ON fin_documents;
CREATE TRIGGER fin_documents_code_immutable BEFORE UPDATE ON fin_documents FOR EACH ROW EXECUTE FUNCTION fin_code_immutable();

CREATE TABLE IF NOT EXISTS fin_document_versions (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  document_id        bigint NOT NULL REFERENCES fin_documents (id),
  version_no         integer NOT NULL CHECK (version_no >= 1),
  storage_path       text NOT NULL UNIQUE,
  original_filename  text NOT NULL,
  content_type       text NOT NULL CHECK (content_type IN ('application/pdf', 'application/xml', 'image/jpeg', 'image/png')),
  size_bytes         bigint NOT NULL CHECK (size_bytes > 0),
  sha256             text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  replace_reason     text,
  uploaded_by        uuid NOT NULL,
  uploaded_at        timestamptz NOT NULL DEFAULT now(),
  backup_copied_at   timestamptz,
  backup_path        text,
  UNIQUE (document_id, version_no),
  CHECK (version_no = 1 OR length(btrim(coalesce(replace_reason, ''))) > 0)
);
CREATE INDEX IF NOT EXISTS fin_document_versions_sha_idx ON fin_document_versions (sha256);
CREATE INDEX IF NOT EXISTS fin_document_versions_backup_idx ON fin_document_versions (id) WHERE backup_copied_at IS NULL;
COMMENT ON TABLE fin_document_versions IS
  'Every stored file version (plan v3 item 11): a replacement adds a version; none is ever removed or changed; only '
  'the backup columns are filled once by the nightly copy.';

-- A version is immutable except for the one-time backup stamp.
CREATE OR REPLACE FUNCTION fin_version_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'backup_copied_at' - 'backup_path') IS DISTINCT FROM (to_jsonb(OLD) - 'backup_copied_at' - 'backup_path') THEN
    RAISE EXCEPTION 'FIN_VERSAO_IMUTAVEL: a versão de um documento não pode ser alterada; envie uma nova versão.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fin_document_versions_immutable ON fin_document_versions;
CREATE TRIGGER fin_document_versions_immutable BEFORE UPDATE ON fin_document_versions
  FOR EACH ROW EXECUTE FUNCTION fin_version_immutable();

-- current_version follows the newest version, in the same transaction.
CREATE OR REPLACE FUNCTION fin_version_current() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE fin_documents SET current_version = NEW.version_no, updated_by = NEW.uploaded_by
   WHERE id = NEW.document_id AND current_version < NEW.version_no;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fin_document_versions_current ON fin_document_versions;
CREATE TRIGGER fin_document_versions_current AFTER INSERT ON fin_document_versions
  FOR EACH ROW EXECUTE FUNCTION fin_version_current();

CREATE TABLE IF NOT EXISTS fin_document_links (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  document_id     bigint NOT NULL REFERENCES fin_documents (id),
  entity_type     text NOT NULL CHECK (entity_type IN ('despesa', 'tributo', 'nfse', 'socia', 'pagbank', 'fechamento', 'receita')),
  entity_id       text NOT NULL CHECK (length(entity_id) > 0),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  removed_at      timestamptz,
  removed_by      uuid,
  removed_reason  text,
  updated_by      uuid,
  CHECK (removed_at IS NULL OR length(btrim(coalesce(removed_reason, ''))) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS fin_document_links_active_uq
  ON fin_document_links (document_id, entity_type, entity_id) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS fin_document_links_entity_idx ON fin_document_links (entity_type, entity_id) WHERE removed_at IS NULL;

-- 7. Upload tickets -------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_upload_tickets (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  storage_path  text NOT NULL UNIQUE,
  issued_to     uuid NOT NULL,
  issued_at     timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  purpose       jsonb NOT NULL DEFAULT '{}'::jsonb,
  used_at       timestamptz,
  outcome       text CHECK (outcome IN ('registrado', 'recusado'))
);

-- 8. Backup runs ----------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fin_backup_runs (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  status       text NOT NULL DEFAULT 'em_andamento' CHECK (status IN ('em_andamento', 'ok', 'parcial', 'erro')),
  copied       integer NOT NULL DEFAULT 0,
  failed       integer NOT NULL DEFAULT 0,
  details      jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- 9. Status view ----------------------------------------------------------------------------------------------
-- One line per expense with the states the screens and the pending lists use. "Today" is the Brazilian date.
-- Etapa 3 later widens this view (reimbursement columns); a re-run of this patch then leaves the wider view alone.
DO $fin_view$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'fin_expense_overview' AND column_name = 'reimbursed_cents') THEN
    EXECUTE $v$
CREATE OR REPLACE VIEW fin_expense_overview AS
WITH docs AS (
  SELECT l.entity_id::bigint AS expense_id, count(*) AS n
    FROM fin_document_links l
    JOIN fin_documents d ON d.id = l.document_id AND d.status = 'ativo' AND d.current_version > 0
   WHERE l.entity_type = 'despesa' AND l.removed_at IS NULL
   GROUP BY l.entity_id
)
SELECT e.*,
       coalesce(docs.n, 0)::integer AS documents_count,
       CASE WHEN e.status = 'cancelada' THEN 'cancelada'
            WHEN e.docs_not_applicable THEN 'nao_aplicavel'
            WHEN coalesce(docs.n, 0) > 0 THEN 'ok'
            ELSE 'pendente' END AS document_state,
       CASE WHEN e.status = 'cancelada' THEN 'cancelada'
            WHEN e.status = 'prevista' THEN 'prevista'
            WHEN e.paid_date IS NOT NULL AND e.funding_source = 'socia' THEN 'paga_pela_socia'
            WHEN e.paid_date IS NOT NULL THEN 'paga'
            WHEN e.due_date IS NOT NULL AND e.due_date < (now() AT TIME ZONE 'America/Sao_Paulo')::date THEN 'vencida'
            WHEN e.due_date IS NOT NULL AND e.due_date <= (now() AT TIME ZONE 'America/Sao_Paulo')::date + 7 THEN 'vence_7_dias'
            ELSE 'a_pagar' END AS payment_state,
       CASE WHEN e.funding_source <> 'socia' OR e.status <> 'confirmada' THEN NULL
            WHEN NOT e.docs_not_applicable AND coalesce(docs.n, 0) = 0 THEN 'aguardando_documentacao'
            WHEN e.partner_confirmed_at IS NULL THEN 'aguardando_confirmacao'
            ELSE 'reembolsavel' END AS partner_state
  FROM fin_expenses e
  LEFT JOIN docs ON docs.expense_id = e.id
$v$;
  END IF;
END $fin_view$;

-- 10. Security, triggers, grants -----------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fin_settings', 'fin_categories', 'fin_suppliers', 'fin_recurrences', 'fin_expenses',
                           'fin_documents', 'fin_document_versions', 'fin_document_links', 'fin_upload_tickets',
                           'fin_backup_runs', 'fin_code_counters', 'fin_audit_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
    -- Supabase's default privileges give service_role everything on a new table: take DELETE and TRUNCATE back.
    EXECUTE format('REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON %I FROM service_role', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO service_role', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_no_delete', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION fin_refuse_delete()', t || '_no_delete', t);
    -- TRUNCATE skips row triggers: a statement trigger refuses it too.
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_no_truncate', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION fin_refuse_delete()', t || '_no_truncate', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['fin_settings', 'fin_categories', 'fin_suppliers', 'fin_recurrences', 'fin_expenses',
                           'fin_documents'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_touch', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION fin_touch_updated_at()', t || '_touch', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['fin_settings', 'fin_categories', 'fin_suppliers', 'fin_recurrences', 'fin_expenses',
                           'fin_documents', 'fin_document_versions', 'fin_document_links'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION fin_audit_row()', t || '_audit', t);
  END LOOP;
END $$;
-- Audit log: the server appends (downloads, exports); nobody updates.
REVOKE UPDATE ON fin_audit_log FROM service_role;
REVOKE ALL ON fin_expense_overview FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON fin_expense_overview TO service_role;

REVOKE ALL ON FUNCTION fin_next_code(text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_refuse_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_touch_updated_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_audit_append_only() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_audit_row() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_expense_code() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_document_code() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_code_immutable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_version_immutable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fin_version_current() FROM PUBLIC, anon, authenticated;

-- 11. Initial categories (plan v3 item 7; editable in the panel) ----------------------------------------------
INSERT INTO fin_categories (name, position)
SELECT v.name, v.pos
  FROM (VALUES ('Marketing e publicidade', 1), ('Hospedagem e infraestrutura', 2), ('Softwares e assinaturas', 3),
               ('Serviços profissionais', 4), ('Produção de conteúdo', 5), ('Taxas financeiras e bancárias', 6),
               ('Comissões de embaixadores', 7), ('Tributos e taxas públicas (exceto o DAS)', 8),
               ('Despesas administrativas', 9), ('Outras', 10)) AS v(name, pos)
 WHERE NOT EXISTS (SELECT 1 FROM fin_categories);

-- 12. Private storage bucket ----------------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('financeiro-documentos', 'financeiro-documentos', false, 26214400,
        ARRAY['application/pdf', 'application/xml', 'text/xml', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit,
                               allowed_mime_types = EXCLUDED.allowed_mime_types;

COMMIT;
