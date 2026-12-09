-- schema-patch-60d-etapa6-emails.sql
-- MedHelp 60D independente — ETAPA 6: automatic e-mails (Karina 2026-12-08; built in the TEST ENVIRONMENT only).
-- Nothing here is public and no e-mail is sent by it: it only seeds eight rows of email_templates, the admin-editable
-- templates of the student who holds the MedHelp 60D alone. The code that decides WHICH one goes out, and when, is
-- app/src/lib/medhelp60/emails.ts; the texts are a proposal for Karina's approval and she edits them in the admin e-mail
-- editor (/admin/email-templates) like every other template.
--
--   60d-ind-presale          bought during the pre-sale, official opening date   ("acesso programado")
--   60d-ind-presale-tbc      bought during the pre-sale, exam date not confirmed ("60 dias antes da prova")
--   60d-ind-open             bought after the opening                             (immediate access)
--   60d-ind-release          the opening arrived for a student who was waiting    (once per edition)
--   60d-ind-opening-update   a student still waiting: a new OFFICIAL opening date
--   60d-ind-opening-tbc      a student still waiting: the date is no longer confirmed
--   60d-ind-access-warning   the access ends in 7 days (exam day inclusive, or the administrative extension)
--   60d-ind-access-ended     the access has ended
--
-- IDEMPOTENT and SAFE: ON CONFLICT (kind) DO NOTHING — an existing row is somebody's edited copy and is never overwritten
-- (the same rule as every e-mail seed of this project). No table, column, function, trigger, policy or grant is created or
-- changed; no existing template, student, order or enrollment is touched. The body texts below are generated from
-- EMAIL_TEMPLATE_DEFAULTS (scripts/gen-email-template-seed.js --prefix 60d-ind-): the code defaults and the seed are the
-- same text, and a missing row falls back to the default, so a send never fails because the seed did not run.
-- Rollback: schema-patch-60d-etapa6-emails-rollback.sql.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- 60d-ind-presale — MedHelp 60D independente — matrícula na pré-venda
INSERT INTO email_templates (kind, name, description, subject, kicker, headline, body_html, cta_label, cta_href, variables, active, sort_order)
VALUES (
  '60d-ind-presale',
  'MedHelp 60D independente — matrícula na pré-venda',
  'Enviado ao aluno que compra o MedHelp 60D (sem a preparação completa) ANTES da abertura, quando a data oficial da prova já está confirmada. Acesso programado: nunca diz que o conteúdo já está disponível.',
  'Matrícula confirmada: {{productName}}',
  'Olá, {{displayName}}',
  'Sua matrícula está confirmada',
  '<p style="margin:0 0 16px;line-height:1.65">Recebemos a confirmação do seu pagamento. Você está matriculado(a) no <strong>{{productName}}</strong>, edição <strong>{{cohortName}}</strong>.</p>
<p style="margin:0 0 16px;line-height:1.65"><strong>Acesso programado.</strong> Os conteúdos serão liberados automaticamente em <strong>{{openingDate}}</strong>. Até lá, você pode entrar na sua conta para ver a sua matrícula, mas os conteúdos ainda não estão disponíveis.</p>
<p style="margin:0 0 16px;line-height:1.65">Entre sempre com o e-mail e a senha que você usou na compra. No dia da abertura, você receberá um novo e-mail avisando que os conteúdos estão disponíveis.</p>
<p style="margin:0 0 16px;line-height:1.65">Dúvidas? Fale com o nosso <a href="{{appUrl}}/suporte" style="color:#7a1d91;text-decoration:underline">suporte</a> ou escreva para {{contactEmail}}.</p>',
  'Entrar na minha conta →',
  '/app',
  '[{"tag":"displayName","description":"Primeiro nome do aluno"},{"tag":"productName","description":"Nome do produto comprado (MedHelp 60D — Intensivo de Reta Final)"},{"tag":"cohortName","description":"Edição (nome da turma)"},{"tag":"openingDate","description":"Data de abertura dos conteúdos, por extenso (só existe quando a data oficial da prova está confirmada)"}]'::jsonb,
  true,
  70
)
ON CONFLICT (kind) DO NOTHING;

-- 60d-ind-presale-tbc — MedHelp 60D independente — matrícula na pré-venda (data a confirmar)
INSERT INTO email_templates (kind, name, description, subject, kicker, headline, body_html, cta_label, cta_href, variables, active, sort_order)
VALUES (
  '60d-ind-presale-tbc',
  'MedHelp 60D independente — matrícula na pré-venda (data a confirmar)',
  'Enviado ao aluno que compra o MedHelp 60D (sem a preparação completa) ANTES da abertura, enquanto a data oficial da prova ainda NÃO está confirmada: não traz data, só “60 dias antes da prova”.',
  'Matrícula confirmada: {{productName}}',
  'Olá, {{displayName}}',
  'Sua matrícula está confirmada',
  '<p style="margin:0 0 16px;line-height:1.65">Recebemos a confirmação do seu pagamento. Você está matriculado(a) no <strong>{{productName}}</strong>, edição <strong>{{cohortName}}</strong>.</p>
<p style="margin:0 0 16px;line-height:1.65"><strong>Acesso programado.</strong> Os conteúdos serão liberados automaticamente <strong>60 dias antes da prova</strong>. A data oficial da prova ainda não foi confirmada; assim que for, avisaremos a data exata de abertura. Até lá, você pode entrar na sua conta para ver a sua matrícula, mas os conteúdos ainda não estão disponíveis.</p>
<p style="margin:0 0 16px;line-height:1.65">Entre sempre com o e-mail e a senha que você usou na compra. No dia da abertura, você receberá um novo e-mail avisando que os conteúdos estão disponíveis.</p>
<p style="margin:0 0 16px;line-height:1.65">Dúvidas? Fale com o nosso <a href="{{appUrl}}/suporte" style="color:#7a1d91;text-decoration:underline">suporte</a> ou escreva para {{contactEmail}}.</p>',
  'Entrar na minha conta →',
  '/app',
  '[{"tag":"displayName","description":"Primeiro nome do aluno"},{"tag":"productName","description":"Nome do produto comprado (MedHelp 60D — Intensivo de Reta Final)"},{"tag":"cohortName","description":"Edição (nome da turma)"}]'::jsonb,
  true,
  71
)
ON CONFLICT (kind) DO NOTHING;

-- 60d-ind-open — MedHelp 60D independente — matrícula após a abertura
INSERT INTO email_templates (kind, name, description, subject, kicker, headline, body_html, cta_label, cta_href, variables, active, sort_order)
VALUES (
  '60d-ind-open',
  'MedHelp 60D independente — matrícula após a abertura',
  'Enviado ao aluno que compra o MedHelp 60D (sem a preparação completa) DEPOIS da abertura: acesso imediato. Cita só os recursos do intensivo.',
  'Matrícula confirmada, acesso liberado: {{productName}}',
  'Olá, {{displayName}}',
  'Sua matrícula está confirmada',
  '<p style="margin:0 0 16px;line-height:1.65">Recebemos a confirmação do seu pagamento. Você está matriculado(a) no <strong>{{productName}}</strong>, edição <strong>{{cohortName}}</strong>.</p>
<p style="margin:0 0 16px;line-height:1.65"><strong>Seus conteúdos já estão disponíveis.</strong> Entre na sua conta com o e-mail e a senha que você usou na compra e abra o MedHelp 60D.</p>
<p style="margin:0 0 16px;line-height:1.65">Seu MedHelp 60D inclui Fórmula MedHelp, MemoreCards, Simulados 100Q, AudioCards, Revisão e Cronograma estratégico. {{accessEndLine}}</p>
<p style="margin:0 0 16px;line-height:1.65">Dúvidas? Fale com o nosso <a href="{{appUrl}}/suporte" style="color:#7a1d91;text-decoration:underline">suporte</a> ou escreva para {{contactEmail}}.</p>',
  'Abrir o MedHelp 60D →',
  '/app/medhelp-60d',
  '[{"tag":"displayName","description":"Primeiro nome do aluno"},{"tag":"productName","description":"Nome do produto comprado (MedHelp 60D — Intensivo de Reta Final)"},{"tag":"cohortName","description":"Edição (nome da turma)"},{"tag":"accessEndLine","description":"Frase sobre o fim do acesso, igual à da página inicial do aluno (“Seu acesso vai até 24 de fevereiro de 2027.” ou, enquanto a data da prova não é oficial, “Seu acesso vai até a data da prova.”)"}]'::jsonb,
  true,
  72
)
ON CONFLICT (kind) DO NOTHING;

-- 60d-ind-release — MedHelp 60D independente — conteúdos liberados
INSERT INTO email_templates (kind, name, description, subject, kicker, headline, body_html, cta_label, cta_href, variables, active, sort_order)
VALUES (
  '60d-ind-release',
  'MedHelp 60D independente — conteúdos liberados',
  'Enviado UMA vez, no dia da abertura, ao aluno do MedHelp 60D (sem a preparação completa) que comprou antes: os conteúdos já estão disponíveis. Não repete se a rotina rodar de novo, nem num adiamento.',
  'Seus conteúdos já estão disponíveis: {{productName}}',
  'Olá, {{displayName}}',
  'Seus conteúdos já estão disponíveis',
  '<p style="margin:0 0 16px;line-height:1.65">O <strong>{{productName}}</strong>, edição <strong>{{cohortName}}</strong>, acaba de abrir. A partir de agora todos os recursos da sua matrícula estão disponíveis: Fórmula MedHelp, MemoreCards, Simulados 100Q, AudioCards, Revisão e Cronograma estratégico.</p>
<p style="margin:0 0 16px;line-height:1.65">Comece pelo Cronograma estratégico, que organiza os 60 dias finais em oito semanas. {{accessEndLine}}</p>
<p style="margin:0 0 16px;line-height:1.65">Dúvidas? Fale com o nosso <a href="{{appUrl}}/suporte" style="color:#7a1d91;text-decoration:underline">suporte</a> ou escreva para {{contactEmail}}.</p>',
  'Abrir o MedHelp 60D →',
  '/app/medhelp-60d',
  '[{"tag":"displayName","description":"Primeiro nome do aluno"},{"tag":"productName","description":"Nome do produto comprado (MedHelp 60D — Intensivo de Reta Final)"},{"tag":"cohortName","description":"Edição (nome da turma)"},{"tag":"accessEndLine","description":"Frase sobre o fim do acesso, igual à da página inicial do aluno (“Seu acesso vai até 24 de fevereiro de 2027.” ou, enquanto a data da prova não é oficial, “Seu acesso vai até a data da prova.”)"}]'::jsonb,
  true,
  73
)
ON CONFLICT (kind) DO NOTHING;

-- 60d-ind-opening-update — MedHelp 60D independente — nova data de abertura (aluno aguardando)
INSERT INTO email_templates (kind, name, description, subject, kicker, headline, body_html, cta_label, cta_href, variables, active, sort_order)
VALUES (
  '60d-ind-opening-update',
  'MedHelp 60D independente — nova data de abertura (aluno aguardando)',
  'Enviado ao aluno do MedHelp 60D que ainda AGUARDA a abertura quando a data oficial de abertura passa a existir ou muda (prova confirmada, adiada ou antecipada). Nunca vai a quem já recebeu o acesso.',
  'Atualização sobre a abertura do seu {{productName}}',
  'Olá, {{displayName}}',
  'Atualização da data de abertura',
  '<p style="margin:0 0 16px;line-height:1.65">A data de abertura do <strong>{{productName}}</strong>, edição <strong>{{cohortName}}</strong>, foi atualizada. Os conteúdos serão liberados automaticamente em <strong>{{openingDate}}</strong>.</p>
<p style="margin:0 0 16px;line-height:1.65">Sua matrícula está mantida e o seu acesso continua programado. Você não precisa fazer nada: no dia da abertura, avisaremos por e-mail que os conteúdos estão disponíveis.</p>
<p style="margin:0 0 16px;line-height:1.65">Dúvidas? Fale com o nosso <a href="{{appUrl}}/suporte" style="color:#7a1d91;text-decoration:underline">suporte</a> ou escreva para {{contactEmail}}.</p>',
  'Ver minha matrícula →',
  '/app',
  '[{"tag":"displayName","description":"Primeiro nome do aluno"},{"tag":"productName","description":"Nome do produto comprado (MedHelp 60D — Intensivo de Reta Final)"},{"tag":"cohortName","description":"Edição (nome da turma)"},{"tag":"openingDate","description":"Nova data de abertura dos conteúdos, por extenso (sempre uma data oficial)"}]'::jsonb,
  true,
  74
)
ON CONFLICT (kind) DO NOTHING;

-- 60d-ind-opening-tbc — MedHelp 60D independente — abertura a confirmar (aluno aguardando)
INSERT INTO email_templates (kind, name, description, subject, kicker, headline, body_html, cta_label, cta_href, variables, active, sort_order)
VALUES (
  '60d-ind-opening-tbc',
  'MedHelp 60D independente — abertura a confirmar (aluno aguardando)',
  'Enviado ao aluno do MedHelp 60D que ainda AGUARDA a abertura quando a data oficial deixa de estar confirmada (por exemplo, prova adiada sem nova data). Sem data. Nunca vai a quem já recebeu o acesso.',
  'Atualização sobre a abertura do seu {{productName}}',
  'Olá, {{displayName}}',
  'Atualização sobre a abertura',
  '<p style="margin:0 0 16px;line-height:1.65">A abertura do <strong>{{productName}}</strong>, edição <strong>{{cohortName}}</strong>, depende da data oficial da prova, que ainda não está confirmada. Os conteúdos continuam programados para abrir <strong>60 dias antes da prova</strong>, e avisaremos a data exata assim que ela for definida.</p>
<p style="margin:0 0 16px;line-height:1.65">Sua matrícula está mantida e o seu acesso continua programado. Você não precisa fazer nada: no dia da abertura, avisaremos por e-mail que os conteúdos estão disponíveis.</p>
<p style="margin:0 0 16px;line-height:1.65">Dúvidas? Fale com o nosso <a href="{{appUrl}}/suporte" style="color:#7a1d91;text-decoration:underline">suporte</a> ou escreva para {{contactEmail}}.</p>',
  'Ver minha matrícula →',
  '/app',
  '[{"tag":"displayName","description":"Primeiro nome do aluno"},{"tag":"productName","description":"Nome do produto comprado (MedHelp 60D — Intensivo de Reta Final)"},{"tag":"cohortName","description":"Edição (nome da turma)"}]'::jsonb,
  true,
  75
)
ON CONFLICT (kind) DO NOTHING;

-- 60d-ind-access-warning — MedHelp 60D independente — acesso termina em 7 dias
INSERT INTO email_templates (kind, name, description, subject, kicker, headline, body_html, cta_label, cta_href, variables, active, sort_order)
VALUES (
  '60d-ind-access-warning',
  'MedHelp 60D independente — acesso termina em 7 dias',
  'Enviado 7 dias antes do último dia de acesso do aluno do MedHelp 60D (dia da prova, inclusive, ou a prorrogação do administrador). Só com data oficial; segue a data vigente.',
  'Seu acesso ao {{productName}} termina em 7 dias',
  'Olá, {{displayName}}',
  'Seu acesso termina em 7 dias',
  '<p style="margin:0 0 16px;line-height:1.65">O seu acesso ao <strong>{{productName}}</strong>, edição <strong>{{cohortName}}</strong>, vai até <strong>{{endsAt}}</strong>, inclusive.</p>
<p style="margin:0 0 16px;line-height:1.65">Aproveite os próximos dias para concluir o que ainda falta no Cronograma estratégico e na Revisão.</p>',
  'Abrir o MedHelp 60D →',
  '/app/medhelp-60d',
  '[{"tag":"displayName","description":"Primeiro nome do aluno"},{"tag":"productName","description":"Nome do produto comprado (MedHelp 60D — Intensivo de Reta Final)"},{"tag":"cohortName","description":"Edição (nome da turma)"},{"tag":"endsAt","description":"Último dia de acesso, por extenso (data oficial da prova ou prorrogação)"}]'::jsonb,
  true,
  76
)
ON CONFLICT (kind) DO NOTHING;

-- 60d-ind-access-ended — MedHelp 60D independente — acesso encerrado
INSERT INTO email_templates (kind, name, description, subject, kicker, headline, body_html, cta_label, cta_href, variables, active, sort_order)
VALUES (
  '60d-ind-access-ended',
  'MedHelp 60D independente — acesso encerrado',
  'Enviado depois do último dia de acesso do aluno do MedHelp 60D, apenas quando o acesso realmente terminou (nunca enquanto o acesso é válido) e o aluno não tem outra matrícula vigente.',
  'Seu acesso ao {{productName}} foi encerrado',
  'Olá, {{displayName}}',
  'Acesso encerrado',
  '<p style="margin:0 0 16px;line-height:1.65">O acesso ao <strong>{{productName}}</strong>, edição <strong>{{cohortName}}</strong>, foi encerrado, conforme o período da matrícula, que ia até o dia da prova.</p>
<p style="margin:0 0 16px;line-height:1.65">Obrigado por estudar com a MedHelpSpace. Se tiver dúvidas sobre o seu acesso, fale com o nosso <a href="{{appUrl}}/suporte" style="color:#7a1d91;text-decoration:underline">suporte</a>.</p>',
  '',
  '',
  '[{"tag":"displayName","description":"Primeiro nome do aluno"},{"tag":"productName","description":"Nome do produto comprado (MedHelp 60D — Intensivo de Reta Final)"},{"tag":"cohortName","description":"Edição (nome da turma)"}]'::jsonb,
  true,
  77
)
ON CONFLICT (kind) DO NOTHING;

-- ── checks ───────────────────────────────────────────────────────────────────
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM email_templates WHERE kind LIKE '60d-ind-%';
  IF n <> 8 THEN RAISE EXCEPTION 'CHECK 1: expected 8 MedHelp 60D independente templates, found %', n; END IF;
  SELECT count(*) INTO n FROM email_templates WHERE kind LIKE '60d-ind-%' AND active IS NOT TRUE;
  IF n > 0 THEN RAISE EXCEPTION 'CHECK 2: % template(s) inactive', n; END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
