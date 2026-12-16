// Financeiro v3 — ETAPAS 2 (Tributos e notas fiscais) and 3 (Receitas, competência e movimentações da sócia): proof on
// a TEST database, inside transactions that are ALWAYS rolled back (Karina 2026-12-16, msg 1a280b8ed535ca44).
//
//   node scripts/financeiro-etapa23-cenarios.js                 the local Supabase (55322)
//   node scripts/financeiro-etapa23-cenarios.js --db <url>      the copy of production (56322) — LOCAL HOSTS ONLY
//
// There is no --prod: rehearsals never run on production (Karina 2026-11-29).

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const root = path.join(__dirname, "..");
const postgres = require(require.resolve("postgres", { paths: [__dirname, root, path.join(root, "..", "..", "medhelpspace")] }));

const args = process.argv.slice(2);
const i = args.indexOf("--db");
const url = i >= 0 ? args[i + 1] : "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost"].includes(host)) {
  console.error(`Refused: ${host} is not a local test database. This script never runs on production.`);
  process.exit(2);
}

const strip = (file) =>
  fs
    .readFileSync(path.join(root, file), "utf8")
    .replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "")
    .replace(/^\s*NOTIFY .*$/gim, "");

class Rollback extends Error {}
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};

const PROTECTED = [
  "orders", "clinact_invoices", "user_cohort_memberships", "coupons", "ambassadors", "ambassador_payouts",
  "admin_audit_log", "profiles", "cohorts", "email_templates",
];

async function fingerprint(tx) {
  const out = {};
  for (const t of PROTECTED) {
    const exists = (await tx`select to_regclass(${"public." + t}) is not null as e`)[0].e;
    if (!exists) { out[t] = "absent"; continue; }
    const rows = await tx.unsafe(`select md5(coalesce(string_agg(md5(t::text), '' order by md5(t::text)), '')) h, count(*) n from public.${t} t`);
    out[t] = `${rows[0].n}:${rows[0].h}`;
  }
  const b = await tx`select string_agg(id || ':' || public::text, ',' order by id) s from storage.buckets where id <> 'financeiro-documentos'`;
  out["storage.buckets"] = b[0].s;
  return out;
}

async function expectError(tx, name, fn, re) {
  await tx.savepoint(async (sp) => {
    try {
      await fn(sp);
      check(name, false, "no error");
    } catch (e) {
      check(name, re.test(e.message), e.message.slice(0, 110));
      throw new Rollback();
    }
  }).catch((e) => { if (!(e instanceof Rollback)) throw e; });
}


const etapa2 = "schema-patch-financeiro-etapa2-2026-12-16.sql";
const etapa3 = "schema-patch-financeiro-etapa3-2026-12-16.sql";

(async () => {
  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      const before = await fingerprint(tx);
      if (!(await tx`select to_regclass('public.fin_expenses') is not null as e`)[0].e) await tx.unsafe(strip("schema-patch-financeiro-etapa1-2026-12-16.sql"));
      for (const f of [etapa2, etapa3]) await tx.unsafe(strip(f));
      for (const f of [etapa2, etapa3]) await tx.unsafe(strip(f));
      check("Etapa 2 and 3 patches installed and re-run safely", true);

      // ── Security ────────────────────────────────────────────────────────────────────────────────────────
      const rels = ["fin_tax_periods", "fin_tax_years", "fin_nfse_substitutions", "fin_tax_period_overview", "fin_revenue_meta",
        "fin_refund_events", "fin_partner_movements", "fin_reimbursement_allocations", "fin_expense_overview", "fin_partner_balance"];
      const superAdmin = (await tx`select id from profiles where role='super_admin' limit 1`)[0]?.id ?? crypto.randomUUID();
      for (const role of ["anon", "authenticated"]) {
        let denied = 0;
        for (const t of rels) {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role ${role}`);
            await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: superAdmin, role })}, true)`;
            try { await sp.unsafe(`select 1 from public.${t} limit 1`); } catch (e) { if (/permission denied/.test(e.message)) denied++; }
            throw new Rollback();
          }).catch((e) => { if (!(e instanceof Rollback)) throw e; });
        }
        check(`${role} (even a super_admin session) is refused on the 10 new tables and views`, denied === rels.length, `${denied}/${rels.length}`);
      }
      const grants = await tx`select table_name, privilege_type, grantee from information_schema.role_table_grants
        where table_schema='public' and table_name = any(${rels}) and (grantee in ('anon','authenticated','PUBLIC') or (grantee='service_role' and privilege_type in ('DELETE','TRUNCATE')))`;
      check("no grant to anon / authenticated, no DELETE / TRUNCATE for the server", grants.length === 0, grants.map((g) => `${g.table_name}:${g.grantee}:${g.privilege_type}`).join(","));
      check("no RLS policy on any Financeiro table", (await tx`select count(*)::int n from pg_policies where tablename like 'fin\\_%'`)[0].n === 0);

      await tx.unsafe("set local role service_role");
      const A = superAdmin;

      // ── Etapa 2: monthly tax periods ────────────────────────────────────────────────────────────────────
      const today = (await tx`select (now() at time zone 'America/Sao_Paulo')::date d`)[0].d;
      const iso = (d) => new Date(d).toISOString().slice(0, 10);
      const addDays = (n) => iso(new Date(new Date(today).getTime() + n * 86400000));
      const tp = async (month, over = {}) => (await tx`insert into fin_tax_periods ${tx({ competence_month: month, created_by: A, updated_by: A, ...over })} returning id, code`)[0];
      const p1 = await tp("2031-03-01");
      check("tax period code TRB-YYYY-MM is generated", p1.code === "TRB-2031-03", p1.code);
      await expectError(tx, "one period per month", (sp) => sp`insert into fin_tax_periods (competence_month, created_by, updated_by) values ('2031-03-01', ${A}, ${A})`, /duplicate key/);
      await expectError(tx, "competence must be the first day of the month", (sp) => sp`insert into fin_tax_periods (competence_month, created_by, updated_by) values ('2031-04-15', ${A}, ${A})`, /check constraint/);
      await expectError(tx, "'sem movimento' cannot carry a tax amount", (sp) => sp`update fin_tax_periods set no_movement = true, official_amount_cents = 500 where id = ${p1.id}`, /check constraint/);
      await expectError(tx, "a payment needs an official amount", (sp) => sp`update fin_tax_periods set paid_date = ${today} where id = ${p1.id}`, /check constraint/);
      await expectError(tx, "a tax period cannot be deleted", (sp) => sp`delete from fin_tax_periods where id = ${p1.id}`, /FIN_EXCLUSAO_PROIBIDA|permission denied/);
      await expectError(tx, "the code cannot be changed", (sp) => sp`update fin_tax_periods set code = 'X' where id = ${p1.id}`, /generated column|only be updated to DEFAULT|FIN_CODIGO/);

      const ov = async (id) => (await tx`select situation, missing_docs, has_pendency, cash_regime_history from fin_tax_period_overview where id = ${id}`)[0];
      await tx`update fin_tax_periods set no_movement = true, official_amount_cents = 0 where id = ${p1.id}`;
      let o = await ov(p1.id);
      check("no movement: 'sem movimento', DAS guide not required", o.situation === "sem_movimento" && !o.missing_docs.includes("guia_das") && o.missing_docs.includes("pgdas_d"), JSON.stringify(o));
      const p2 = await tp("2031-04-01", { official_amount_cents: 12345, due_date: addDays(-1) });
      o = await ov(p2.id);
      check("unpaid tax past the due date: 'em atraso', DAS guide required", o.situation === "em_atraso" && o.missing_docs.includes("guia_das") && o.has_pendency, JSON.stringify(o));
      const p3 = await tp("2031-05-01", { official_amount_cents: 12345, due_date: addDays(10) });
      check("unpaid tax before the due date: 'a vencer'", (await ov(p3.id)).situation === "a_vencer");
      await tx`update fin_tax_periods set paid_date = ${addDays(-2)}, paid_amount_cents = 12345 where id = ${p2.id}`;
      o = await ov(p2.id);
      check("paid (also a DAS paid the following month): 'pago', proof of payment required", o.situation === "pago" && o.missing_docs.includes("comprovante_das"), JSON.stringify(o));
      // A 2026 month may already exist (generated from the opening date); reuse it rather than collide.
      const p26 = (await tx`select id from fin_tax_periods where competence_month = '2026-06-01'`)[0] ?? (await tp("2026-06-01"));
      check("2026 periods are flagged as cash-regime history", (await ov(p26.id)).cash_regime_history === true && (await ov(p1.id)).cash_regime_history === false);

      // Documents attached to a period clear the matching pendencies.
      const doc = async (type) => {
        const d = (await tx`insert into fin_documents (title, doc_type, created_by, updated_by) values (${"zz " + type}, ${type}, ${A}, ${A}) returning id`)[0];
        await tx`insert into fin_document_versions (document_id, version_no, storage_path, original_filename, content_type, size_bytes, sha256, uploaded_by)
                 values (${d.id}, 1, ${"2031/" + crypto.randomUUID()}, 'x.pdf', 'application/pdf', 10, ${crypto.randomBytes(32).toString("hex")}, ${A})`;
        return d.id;
      };
      for (const t of ["pgdas_d", "recibo_pgdas", "extrato_apuracao"]) {
        await tx`insert into fin_document_links (document_id, entity_type, entity_id, created_by, updated_by) values (${await doc(t)}, 'tributo', ${String(p1.id)}, ${A}, ${A})`;
      }
      o = await ov(p1.id);
      check("all required documents attached: no pendency left", o.missing_docs.length === 0 && o.has_pendency === false, JSON.stringify(o));
      check("the new Simples Nacional document types are accepted", !!(await doc("defis")) && !!(await doc("nfse_cancelamento")));

      const y = (await tx`insert into fin_tax_years (year, created_by, updated_by) values (2031, ${A}, ${A}) returning id, code`)[0];
      check("annual record TRB-YYYY (DEFIS)", y.code === "TRB-2031");
      await tx`insert into fin_document_links (document_id, entity_type, entity_id, created_by, updated_by) values (${await doc("recibo_defis")}, 'tributo_anual', ${String(y.id)}, ${A}, ${A})`;
      check("documents link to the annual record", true);

      // NFS-e substitutions
      const s = (await tx`insert into fin_nfse_substitutions (product, sale_ref, original_number, substitute_number, event_date, reason, created_by, updated_by)
                          values ('revalida', ${crypto.randomUUID()}, '101', '102', ${today}, 'dados do tomador', ${A}, ${A}) returning id`)[0];
      await expectError(tx, "voiding a substitution needs a reason", (sp) => sp`update fin_nfse_substitutions set status='anulado' where id = ${s.id}`, /check constraint/);
      await expectError(tx, "a substitution cannot be deleted", (sp) => sp`delete from fin_nfse_substitutions where id = ${s.id}`, /FIN_EXCLUSAO_PROIBIDA|permission denied/);

      // ── Etapa 3: revenue competence and refunds ─────────────────────────────────────────────────────────
      const order = (await tx`select id from orders limit 1`)[0];
      const key = order ? `revalida:${order.id}` : `revalida:${crypto.randomUUID()}`;
      await expectError(tx, "sale key must be revalida:<uuid> or clinact:<id>", (sp) => sp`insert into fin_revenue_meta (sale_key, created_by, updated_by) values ('x:1', ${A}, ${A})`, /check constraint/);
      const ck = (await tx`insert into fin_refund_events (sale_key, kind, origin, created_by, updated_by) values ('clinact:INVO_9F907B92-18C2-436E-B27F-41BCE831D987', 'chargeback', 'manual', ${A}, ${A}) returning sale_key`)[0];
      check("a ClinAct key in the real PagBank format (INVO_<uuid>) is accepted", !!ck);
      await expectError(tx, "a ClinAct key with other characters is refused", (sp) => sp`insert into fin_revenue_meta (sale_key, created_by, updated_by) values ('clinact:INVO 1;x', ${A}, ${A})`, /check constraint/);
      await expectError(tx, "a competence needs a reason", (sp) => sp`insert into fin_revenue_meta (sale_key, competence_month, created_by, updated_by) values (${key}, '2026-12-01', ${A}, ${A})`, /check constraint/);
      const rm = (await tx`insert into fin_revenue_meta (sale_key, competence_month, competence_reason, created_by, updated_by) values (${key}, '2026-12-01', 'regra do contador', ${A}, ${A}) returning id`)[0];
      await tx`update fin_revenue_meta set competence_month = '2027-01-01', competence_reason = 'correção', updated_by = ${A} where id = ${rm.id}`;
      const hist = await tx`select details from fin_audit_log where entity_type = 'fin_revenue_meta' and entity_id = ${String(rm.id)} order by id`;
      check("each competence change is kept in the audit history", hist.length >= 2, `${hist.length} lines`);
      await expectError(tx, "one competence row per sale", (sp) => sp`insert into fin_revenue_meta (sale_key, created_by, updated_by) values (${key}, ${A}, ${A})`, /duplicate key/);

      const ev = (await tx`insert into fin_refund_events (sale_key, kind, event_date, date_source, amount_cents, origin, created_by, updated_by)
                           values (${key}, 'estorno_plataforma', ${today}, 'auditoria', 1000, 'automatico', ${A}, ${A}) returning id, fiscal_state`)[0];
      check("a refund event starts with fiscal effect 'a definir' (never presumed)", ev.fiscal_state === "a_definir");
      await expectError(tx, "only one automatic event per sale", (sp) => sp`insert into fin_refund_events (sale_key, kind, origin, created_by, updated_by) values (${key}, 'estorno_pagbank', 'automatico', ${A}, ${A})`, /duplicate key/);
      check("a second (manual) partial refund is accepted", !!(await tx`insert into fin_refund_events (sale_key, kind, amount_cents, origin, created_by, updated_by) values (${key}, 'estorno_parcial', 500, 'manual', ${A}, ${A}) returning id`)[0].id);
      await expectError(tx, "a fiscal treatment needs a note", (sp) => sp`update fin_refund_events set fiscal_state = 'retificacao_pgdas' where id = ${ev.id}`, /check constraint/);
      await tx`update fin_refund_events set fiscal_state = 'retificacao_pgdas', fiscal_note = 'retificar PGDAS-D da competência original', fiscal_period_id = ${p2.id} where id = ${ev.id}`;
      check("the fiscal treatment links to the original competence's tax month", true);
      await expectError(tx, "a refund event cannot be deleted", (sp) => sp`delete from fin_refund_events where id = ${ev.id}`, /FIN_EXCLUSAO_PROIBIDA|permission denied/);

      // ── Etapa 3: partner movements and reimbursements ───────────────────────────────────────────────────
      const mv = async (kind, cents, over = {}) => (await tx`insert into fin_partner_movements ${tx({ kind, movement_date: "2031-05-10", amount_cents: cents, created_by: A, updated_by: A, ...over })} returning id, code`)[0];
      const r1 = await mv("reembolso", 10000);
      const r2 = await mv("reembolso", 2000);
      check("partner movement code SOC-YYYY-NNNN, sequential", /^SOC-2031-\d{4}$/.test(r1.code) && Number(r2.code.slice(-4)) === Number(r1.code.slice(-4)) + 1, `${r1.code} ${r2.code}`);
      await expectError(tx, "pró-labore needs its competence", (sp) => sp`insert into fin_partner_movements (kind, movement_date, amount_cents, created_by, updated_by) values ('pro_labore', '2031-05-10', 100, ${A}, ${A})`, /check constraint/);
      await expectError(tx, "profit distribution needs a description (manual, after the accounting definition)", (sp) => sp`insert into fin_partner_movements (kind, movement_date, amount_cents, created_by, updated_by) values ('distribuicao_lucros', '2031-05-10', 100, ${A}, ${A})`, /check constraint/);
      await expectError(tx, "amount must be positive", (sp) => sp`insert into fin_partner_movements (kind, movement_date, amount_cents, created_by, updated_by) values ('aporte', '2031-05-10', 0, ${A}, ${A})`, /check constraint/);

      const cat = (await tx`select id from fin_categories order by position limit 1`)[0].id;
      const exp = async (over) => (await tx`insert into fin_expenses ${tx({ description: "zz Despesa sócia", category_id: cat, amount_cents: 8000, expense_date: "2031-05-02", competence_month: "2031-05-01", funding_source: "socia", created_by: A, updated_by: A, ...over })} returning id, code`)[0];
      const company = await exp({ funding_source: "empresa" });
      const unconfirmed = await exp({ docs_not_applicable: true, docs_na_reason: "sem nota" });
      const ok = await exp({ docs_not_applicable: true, docs_na_reason: "sem nota", partner_confirmed_at: new Date(), partner_confirmed_by: A });
      const alloc = (m, e, c) => tx`insert into fin_reimbursement_allocations (movement_id, expense_id, amount_cents, created_by, updated_by) values (${m}, ${e}, ${c}, ${A}, ${A}) returning id`;
      await expectError(tx, "a company expense cannot be reimbursed", (sp) => sp`insert into fin_reimbursement_allocations (movement_id, expense_id, amount_cents, created_by, updated_by) values (${r1.id}, ${company.id}, 100, ${A}, ${A})`, /FIN_DESPESA_NAO_REEMBOLSAVEL/);
      await expectError(tx, "an expense not yet confirmed cannot be reimbursed", (sp) => sp`insert into fin_reimbursement_allocations (movement_id, expense_id, amount_cents, created_by, updated_by) values (${r1.id}, ${unconfirmed.id}, 100, ${A}, ${A})`, /FIN_DESPESA_NAO_REEMBOLSAVEL/);
      const ap = await mv("aporte", 5000);
      await expectError(tx, "only a reimbursement can pay expenses (a contribution is not revenue nor a reimbursement)", (sp) => sp`insert into fin_reimbursement_allocations (movement_id, expense_id, amount_cents, created_by, updated_by) values (${ap.id}, ${ok.id}, 100, ${A}, ${A})`, /FIN_REEMBOLSO_INVALIDO/);
      await expectError(tx, "a reimbursement never exceeds the expense", (sp) => sp`insert into fin_reimbursement_allocations (movement_id, expense_id, amount_cents, created_by, updated_by) values (${r1.id}, ${ok.id}, 8001, ${A}, ${A})`, /FIN_REEMBOLSO_ACIMA/);
      await expectError(tx, "allocations never exceed the reimbursement", (sp) => sp`insert into fin_reimbursement_allocations (movement_id, expense_id, amount_cents, created_by, updated_by) values (${r2.id}, ${ok.id}, 2001, ${A}, ${A})`, /FIN_REEMBOLSO_ACIMA/);
      const st = async (id) => (await tx`select partner_state, reimbursed_cents from fin_expense_overview where id = ${id}`)[0];
      const nExpBefore = (await tx`select count(*)::int n from fin_expenses`)[0].n;
      await alloc(r1.id, ok.id, 3000);
      let s1 = await st(ok.id);
      check("partial reimbursement: 'reembolsado parcial'", s1.partner_state === "reembolsado_parcial" && Number(s1.reimbursed_cents) === 3000, JSON.stringify(s1));
      await alloc(r2.id, ok.id, 2000);
      const a3 = (await alloc(r1.id, ok.id, 3000))[0];
      s1 = await st(ok.id);
      check("fully reimbursed: 'reembolsado'", s1.partner_state === "reembolsado" && Number(s1.reimbursed_cents) === 8000, JSON.stringify(s1));
      check("a reimbursement never creates an expense", (await tx`select count(*)::int n from fin_expenses`)[0].n === nExpBefore);
      await tx`update fin_reimbursement_allocations set status = 'anulado', void_reason = 'lançado em duplicidade' where id = ${a3.id}`;
      check("a voided allocation reopens the balance", (await st(ok.id)).partner_state === "reembolsado_parcial");
      // Guards once a reimbursement is attached (review 16/12)
      await expectError(tx, "a reimbursed expense cannot be cancelled", (sp) => sp`update fin_expenses set status='cancelada', cancel_reason='teste' where id = ${ok.id}`, /FIN_DESPESA_REEMBOLSADA/);
      await expectError(tx, "a reimbursed expense cannot be unconfirmed", (sp) => sp`update fin_expenses set partner_confirmed_at = null, partner_confirmed_by = null where id = ${ok.id}`, /FIN_DESPESA_REEMBOLSADA/);
      await expectError(tx, "a reimbursed expense cannot drop below what was reimbursed", (sp) => sp`update fin_expenses set amount_cents = 4000 where id = ${ok.id}`, /FIN_DESPESA_REEMBOLSADA/);
      await expectError(tx, "a reimbursement cannot drop below what it pays", (sp) => sp`update fin_partner_movements set amount_cents = 1000 where id = ${r1.id}`, /FIN_REEMBOLSO_VINCULADO/);
      await expectError(tx, "a reimbursement paying expenses cannot change kind", (sp) => sp`update fin_partner_movements set kind = 'aporte' where id = ${r1.id}`, /FIN_REEMBOLSO_VINCULADO/);
      await expectError(tx, "a reimbursement paying expenses cannot be cancelled directly", (sp) => sp`update fin_partner_movements set status = 'cancelado', cancel_reason = 'teste' where id = ${r1.id}`, /FIN_REEMBOLSO_VINCULADO/);
      await tx`update fin_expenses set notes = 'observação', updated_by = ${A} where id = ${ok.id}`;
      check("other edits of a reimbursed expense stay allowed", true);
      await expectError(tx, "cancelling a movement needs a reason", (sp) => sp`select fin_cancel_partner_movement(${r2.id}, 'x', ${A})`, /FIN_MOTIVO_OBRIGATORIO/);
      await tx`select fin_cancel_partner_movement(${r2.id}, 'lançado por engano', ${A})`;
      const r2s = (await tx`select status from fin_partner_movements where id = ${r2.id}`)[0].status;
      const r2a = (await tx`select count(*)::int n from fin_reimbursement_allocations where movement_id = ${r2.id} and status = 'ativo'`)[0].n;
      check("cancelling a movement voids its allocations and cancels it together", r2s === "cancelado" && r2a === 0);
      check("after that cancellation the expense is partly reimbursed again", (await st(ok.id)).partner_state === "reembolsado_parcial");
      await expectError(tx, "cancelling an already cancelled movement is refused", (sp) => sp`select fin_cancel_partner_movement(${r2.id}, 'de novo', ${A})`, /FIN_NAO_ENCONTRADO/);
      await mv("emprestimo", 7000);
      await mv("devolucao_emprestimo", 2500);
      const bal = (await tx`select * from fin_partner_balance`)[0];
      check("partner balance keeps reimbursements and loans apart", Number(bal.loans_cents) >= 7000 && Number(bal.loan_repayments_cents) >= 2500 && Number(bal.reimbursed_cents) >= 3000, JSON.stringify(bal));
      await expectError(tx, "a partner movement cannot be deleted", (sp) => sp`delete from fin_partner_movements where id = ${r1.id}`, /FIN_EXCLUSAO_PROIBIDA|permission denied/);
      const audited = (await tx`select count(*)::int n from fin_audit_log where entity_type in ('fin_partner_movements','fin_reimbursement_allocations','fin_refund_events','fin_tax_periods') and actor = ${A}`)[0].n;
      check("every write is audited with its author", audited > 10, `${audited} lines`);

      // ── Rollbacks refuse while there is data ────────────────────────────────────────────────────────────
      await tx.unsafe("reset role");
      await expectError(tx, "Etapa 3 rollback refuses while it holds data", (sp) => sp.unsafe(strip("schema-patch-financeiro-etapa3-2026-12-16-rollback.sql")), /FIN_ROLLBACK_RECUSADO/);

      const after = await fingerprint(tx);
      const diff = Object.keys(before).filter((k) => before[k] !== after[k]);
      check("existing orders, invoices, memberships, coupons, ambassadors, audit, profiles, buckets unchanged", diff.length === 0, diff.join(","));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) { console.error(e); results.push(false); }
  }

  // Rollback of Etapas 3 then 2 on modules with no data, and re-apply (separate transaction, rolled back).
  try {
    await sql.begin(async (tx) => {
      if (!(await tx`select to_regclass('public.fin_expenses') is not null as e`)[0].e) await tx.unsafe(strip("schema-patch-financeiro-etapa1-2026-12-16.sql"));
      for (const f of [etapa2, etapa3]) await tx.unsafe(strip(f));
      const n = (await tx`select (select count(*) from fin_revenue_meta)+(select count(*) from fin_refund_events)+(select count(*) from fin_partner_movements)+(select count(*) from fin_tax_periods)+(select count(*) from fin_tax_years)+(select count(*) from fin_nfse_substitutions) n`)[0].n;
      if (Number(n) > 0) { check("rollback on empty Etapas 2–3", true, "skipped: this database holds Etapa 2/3 data"); throw new Rollback(); }
      await tx.unsafe(strip("schema-patch-financeiro-etapa3-2026-12-16-rollback.sql"));
      const ov = (await tx`select count(*)::int n from information_schema.columns where table_name='fin_expense_overview' and column_name='reimbursed_cents'`)[0].n;
      check("Etapa 3 rollback removes its tables and restores the Etapa 1 expense view", ov === 0 && !(await tx`select to_regclass('public.fin_partner_movements') is not null as e`)[0].e);
      await tx.unsafe(strip("schema-patch-financeiro-etapa2-2026-12-16-rollback.sql"));
      check("Etapa 2 rollback removes its tables", !(await tx`select to_regclass('public.fin_tax_periods') is not null as e`)[0].e);
      await expectError(tx, "after the Etapa 2 rollback the Etapa 2 document types are refused again", (sp) => sp`insert into fin_documents (title, doc_type, created_by, updated_by) values ('x', 'pgdas_d', ${crypto.randomUUID()}, ${crypto.randomUUID()})`, /check constraint/);
      for (const f of [etapa2, etapa3]) await tx.unsafe(strip(f));
      check("Etapas 2 and 3 re-apply after the rollback", (await tx`select to_regclass('public.fin_partner_balance') is not null as e`)[0].e);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) { console.error(e); results.push(false); }
  }
  await sql.end();
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
