-- Rollback of schema-patch-assunto-email-compra-2026-12-03.sql: puts the purchase subject back exactly as it was.
DO $$
DECLARE n int;
BEGIN
  UPDATE email_templates
     SET subject = 'Acesso liberado — MedHelpSpace  {{cohortName}}', updated_at = now()
   WHERE kind = 'purchase' AND subject = 'Acesso liberado — MedHelpSpace {{cohortName}}';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'purchase subject is not the corrected text (% row(s)) — nothing changed', n; END IF;
  INSERT INTO admin_audit_log (actor_user_id, action, target_user_id, details)
  VALUES (NULL, 'email_template_update', NULL,
          jsonb_build_object('kind', 'purchase', 'field', 'subject', 'source', 'schema-patch-assunto-email-compra-2026-12-03-rollback'));
END $$;
