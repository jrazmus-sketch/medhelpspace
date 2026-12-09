// MedHelp 60D independente — ETAPA 6: renders every model of the 60D-only student's automatic e-mails to a standalone HTML file,
// for Karina to read. It uses the app's REAL renderer (renderEmail) and the REAL builders (the same functions the payment
// finalizer and the daily cron call), the code-default templates (= the database seed) and SAMPLE data. Nothing is read from
// or written to any database, and no e-mail is sent.
//
//   node scripts/60d-etapa6-emails-html.js [output-dir]
//
// Default output: C:\Users\jrazm\claudebuilds\medhelpspace\parsed\60d-avulso-2026-12-08\etapa6-emails\

delete process.env.RESEND_API_KEY;

const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..");
const OUT = process.argv[2] || "C:\\Users\\jrazm\\claudebuilds\\medhelpspace\\parsed\\60d-avulso-2026-12-08\\etapa6-emails";

(async () => {
  await import(pathToFileURL(path.join(root, "app", "tests", "helpers", "alias-hook.mjs")).href);
  const load = (rel) => import(pathToFileURL(path.join(root, "app", "src", rel)).href);
  const E = await load("lib/medhelp60/emails.ts");
  const R = await load("lib/email-render.ts");
  const I = await load("lib/access/intensivo.ts");

  // One SIMULATED sample edition (exam dates of real turmas are never shown as official): exam 14/03/2027, opening 13/01/2027.
  const base = {
    userId: "00000000-0000-0000-0000-000000000001",
    cohortId: 2,
    cohortName: "Turma de teste — data oficial simulada",
    productName: I.INTENSIVO_NAME,
    joinedAt: "2026-12-10T15:00:00Z",
    testDate: "2027-03-14",
    examConfirmed: true,
    extendedUntil: null,
    unlockDate: "2027-01-13",
    released: false,
  };
  const NAME = "Maria";

  const models = [
    {
      file: "01-matricula-pre-venda-data-oficial.html",
      title: "Matrícula na pré-venda, data oficial da prova confirmada",
      when: "No pagamento confirmado, antes da abertura, com a data oficial.",
      out: () => {
        const p = E.purchaseEmail(base, NAME, "2026-12-10");
        return { kind: p.kind, vars: p.vars };
      },
    },
    {
      file: "02-matricula-pre-venda-data-a-confirmar.html",
      title: "Matrícula na pré-venda, data da prova ainda não confirmada",
      when: "No pagamento confirmado, antes da abertura, enquanto a data oficial da prova não está confirmada. Não traz data.",
      out: () => {
        const p = E.purchaseEmail({ ...base, examConfirmed: false }, NAME, "2026-12-10");
        return { kind: p.kind, vars: p.vars };
      },
    },
    {
      file: "03-conteudos-liberados.html",
      title: "Abertura: conteúdos disponíveis",
      when: "No dia da abertura, uma única vez, para quem comprou antes. Não repete e não sai depois de um adiamento.",
      out: () => {
        const r = E.releaseEmail(base, NAME);
        return { kind: r.kind, vars: r.vars };
      },
    },
    {
      file: "04-matricula-apos-abertura.html",
      title: "Matrícula depois da abertura (acesso imediato)",
      when: "No pagamento confirmado, depois da abertura.",
      out: () => {
        const p = E.purchaseEmail({ ...base, joinedAt: "2027-01-20T12:00:00Z" }, NAME, "2027-01-20");
        return { kind: p.kind, vars: p.vars };
      },
    },
    {
      file: "05-mudanca-de-data-aluno-aguardando-oficial.html",
      title: "Mudança da data de abertura, aluno ainda aguardando (nova data oficial)",
      when: "Só para quem ainda aguarda a abertura, quando a data oficial passa a existir ou muda. Nunca para quem já recebeu o acesso.",
      out: () => {
        const d = E.openingNoticeDecision({ ...base, testDate: "2027-05-16", unlockDate: "2027-03-17" }, NAME, {
          todayKey: "2027-01-05",
          last: { seq: 1, stateKey: "2027-01-13|official" },
        });
        if (d.action !== "send") throw new Error("expected a send decision");
        return { kind: d.kind, vars: d.vars };
      },
    },
    {
      file: "06-mudanca-de-data-aluno-aguardando-a-confirmar.html",
      title: "Mudança da data de abertura, aluno ainda aguardando (data volta a ser a confirmar)",
      when: "Só para quem ainda aguarda a abertura, quando a data oficial deixa de estar confirmada. Não traz data.",
      out: () => {
        const d = E.openingNoticeDecision({ ...base, examConfirmed: false }, NAME, {
          todayKey: "2027-01-05",
          last: { seq: 1, stateKey: "2027-01-13|official" },
        });
        if (d.action !== "send") throw new Error("expected a send decision");
        return { kind: d.kind, vars: d.vars };
      },
    },
    {
      file: "07-acesso-termina-em-7-dias.html",
      title: "Aviso: o acesso termina em 7 dias",
      when: "Sete dias antes do último dia de acesso (o dia da prova, inclusive, ou a prorrogação), só com data oficial ou prorrogação.",
      out: () => ({ kind: E.MEDHELP60_EMAIL_KINDS.accessWarning, vars: E.accessWarningVars({ ...base, released: true }, NAME, "2027-03-14") }),
    },
    {
      file: "08-acesso-encerrado.html",
      title: "Acesso encerrado",
      when: "No dia seguinte ao último dia de acesso, só se o acesso realmente terminou e o aluno não tem outra matrícula vigente.",
      out: () => ({ kind: E.MEDHELP60_EMAIL_KINDS.accessEnded, vars: E.accessEndedVars(base, NAME) }),
    },
  ];

  fs.mkdirSync(OUT, { recursive: true });
  const rows = [];
  for (const m of models) {
    const { kind, vars } = m.out();
    const tpl = R.EMAIL_TEMPLATE_DEFAULTS[kind];
    const { subject, html } = R.renderEmail(tpl, R.DEFAULT_EMAIL_SETTINGS, vars);
    if (/\{\{|\}\}/.test(subject + html)) throw new Error(`${m.file}: leftover tag`);
    const header = `<!-- MedHelp 60D independente, Etapa 6 — modelo de e-mail (dados de exemplo; nada foi enviado)\n     Modelo: ${m.title}\n     Quando sai: ${m.when}\n     Assunto: ${subject}\n     Template (admin → E-mails): ${kind} -->\n`;
    fs.writeFileSync(path.join(OUT, m.file), header + html, "utf8");
    rows.push({ ...m, kind, subject });
    console.log(`ok  ${m.file}  [${kind}]  ${subject}`);
  }

  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const index = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>MedHelp 60D independente — Etapa 6 — modelos de e-mail</title>
<style>body{font-family:-apple-system,Segoe UI,sans-serif;max-width:860px;margin:32px auto;padding:0 16px;color:#111827;line-height:1.5}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #e5e7eb;padding:8px 10px;text-align:left;vertical-align:top;font-size:14px}th{background:#f5f5f5}
code{background:#f5f5f5;padding:1px 4px;border-radius:4px;font-size:12px}</style></head><body>
<h1>MedHelp 60D independente — Etapa 6 — modelos de e-mail</h1>
<p>Ambiente de teste. Cada arquivo é o e-mail renderizado pelo renderizador real do app, com dados de exemplo (Maria; edição de teste com data oficial simulada; prova em 14/03/2027; abertura em 13/01/2027). Nenhum e-mail foi enviado. Os textos são uma proposta e ficam editáveis no painel (Admin → E-mails).</p>
<table><tr><th>Modelo</th><th>Quando sai</th><th>Assunto</th></tr>
${rows.map((r) => `<tr><td><a href="${r.file}">${esc(r.title)}</a><br><code>${r.kind}</code></td><td>${esc(r.when)}</td><td>${esc(r.subject)}</td></tr>`).join("\n")}
</table></body></html>
`;
  fs.writeFileSync(path.join(OUT, "00-indice.html"), index, "utf8");
  console.log(`ok  00-indice.html\n\n${rows.length} models + index written to ${OUT}`);
})();
