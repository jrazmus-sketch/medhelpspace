-- Purchase-confirmation e-mail: remove the double space in its subject (Karina 2026-12-03, msg 1a23e1d9b4611a63:
-- "corrigir exclusivamente o espaço duplo no assunto do e-mail de confirmação de compra").
-- ONE column of ONE row (email_templates.kind = 'purchase'); body, buttons, active flag and every other template untouched.
-- The template is read at send time (lib/email.ts, no cache): no deploy, no page affected.
-- Outside the launch: the launch rewrites only lead-* templates and compares the others with a backup it takes at
-- its own instant, so this edit cannot trip its checks.
-- Guarded: changes the row only if it still holds the exact text read on 03/12; otherwise raises and changes nothing.
-- Rollback: schema-patch-assunto-email-compra-2026-12-03-rollback.sql

DO $$
DECLARE n int;
BEGIN
  UPDATE email_templates
     SET subject = 'Acesso liberado — MedHelpSpace {{cohortName}}', updated_at = now()
   WHERE kind = 'purchase' AND subject = 'Acesso liberado — MedHelpSpace  {{cohortName}}';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN
    RAISE EXCEPTION 'purchase subject is not the text read on 03/12 (% row(s) matched) — nothing changed', n;
  END IF;
  INSERT INTO admin_audit_log (actor_user_id, action, target_user_id, details)
  VALUES (NULL, 'email_template_update', NULL,
          jsonb_build_object('kind', 'purchase', 'field', 'subject', 'source', 'schema-patch-assunto-email-compra-2026-12-03',
                             'before', 'Acesso liberado — MedHelpSpace  {{cohortName}}',
                             'after', 'Acesso liberado — MedHelpSpace {{cohortName}}'));
END $$;
