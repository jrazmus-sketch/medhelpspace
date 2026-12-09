-- schema-patch-60d-etapa6-emails-rollback.sql — undoes schema-patch-60d-etapa6-emails.sql.
--
-- Removes the eight MedHelp 60D independente e-mail templates ONLY while they still hold the seeded text: a template
-- Karina edited in the admin editor (email_templates.updated_by is set by every admin save) is kept and reported, so her
-- edits are never lost. Nothing else is touched: email_log rows (the history of what was sent, and the record of what each
-- waiting student was last told about the opening) and every student, order and enrollment stay exactly as they are.
--
-- ORDER: revert the code first, then run this file. If the code were left in place, a missing row simply falls back to the
-- text in EMAIL_TEMPLATE_DEFAULTS (the send never fails), so this file is harmless either way — and it is never needed for a
-- technical reversal after the first sale: a student's rights do not depend on a template.

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
DECLARE removed int; kept text;
BEGIN
  DELETE FROM email_templates WHERE kind LIKE '60d-ind-%' AND updated_by IS NULL;
  GET DIAGNOSTICS removed = ROW_COUNT;
  SELECT string_agg(kind, ', ' ORDER BY kind) INTO kept FROM email_templates WHERE kind LIKE '60d-ind-%';
  RAISE NOTICE '% MedHelp 60D independente template(s) removed; kept (edited by an admin): %', removed, COALESCE(kept, 'none');
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
