-- Financeiro v3 (Karina 2026-12-16, message 1a280ca83d802582): company opening date 04/06/2025, as she wrote it.
-- Same rows the screens create ("Data de abertura" in Configurações + "Gerar meses desde a abertura" in Tributos).
-- Idempotent: nothing is overwritten.
BEGIN;
SET LOCAL lock_timeout = '3s';
INSERT INTO fin_settings (key, value, note, created_by, updated_by)
SELECT 'data_abertura_empresa', to_jsonb('2025-06-04'::text), 'Informada pela Karina por e-mail em 16/12/2026.',
       'b454bf32-2bb4-49ca-b642-0b1e993047f0', 'b454bf32-2bb4-49ca-b642-0b1e993047f0'
WHERE NOT EXISTS (SELECT 1 FROM fin_settings WHERE key = 'data_abertura_empresa');
INSERT INTO fin_tax_periods (competence_month, created_by, updated_by)
SELECT m::date, 'b454bf32-2bb4-49ca-b642-0b1e993047f0', 'b454bf32-2bb4-49ca-b642-0b1e993047f0'
FROM generate_series('2025-06-01'::date, '2026-12-01'::date, interval '1 month') m
ON CONFLICT (competence_month) DO NOTHING;
COMMIT;
