// Financeiro v3 — ETAPAS 4 (Exportação para a contabilidade) and 5 (fechamento mensal/anual): proof on a TEST database,
// inside transactions that are ALWAYS rolled back (Karina 2026-12-16, msg 1a280b8ed535ca44).
//
//   node scripts/financeiro-etapa45-cenarios.js                 the local Supabase (55322)
//   node scripts/financeiro-etapa45-cenarios.js --db <url>      the copy of production (56322) — LOCAL HOSTS ONLY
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


const P = (n) => (n.endsWith("-rollback") ? `schema-patch-financeiro-${n.slice(0, -9)}-2026-12-16-rollback.sql` : `schema-patch-financeiro-${n}-2026-12-16.sql`);

(async () => {
  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      const before = await fingerprint(tx);
      if (!(await tx`select to_regclass('public.fin_expenses') is not null as e`)[0].e) await tx.unsafe(strip(P("etapa1")));
      for (const n of ["etapa2", "etapa3", "etapa4", "etapa5-fechamento"]) await tx.unsafe(strip(P(n)));
      for (const n of ["etapa4", "etapa5-fechamento"]) await tx.unsafe(strip(P(n)));
      check("Etapa 4 and 5 patches installed and re-run safely", true);

      const rels = ["fin_export_packages", "fin_closings", "fin_closing_events"];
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
        check(`${role} (even a super_admin session) is refused on packages and closings`, denied === rels.length, `${denied}/${rels.length}`);
      }
      const grants = await tx`select table_name, privilege_type, grantee from information_schema.role_table_grants
        where table_schema='public' and table_name = any(${rels}) and (grantee in ('anon','authenticated','PUBLIC') or (grantee='service_role' and privilege_type in ('DELETE','TRUNCATE')))`;
      check("no grant to anon / authenticated, no DELETE / TRUNCATE for the server", grants.length === 0, grants.map((g) => `${g.table_name}:${g.privilege_type}`).join(","));

      await tx.unsafe("set local role service_role");
      const A = superAdmin;

      // ── Etapa 4: packages ───────────────────────────────────────────────────────────────────────────────
      const pk = (v) => tx`insert into fin_export_packages (selection_key, mode, period_from, period_to, groups, format, version, file_name, created_by, updated_by)
                         values ('competencia:2031-01-01..2031-01-31|01,02', 'mes', '2031-01-01', '2031-01-31', '{01,02}', 'xlsx', ${v}, ${"x_v" + v + ".zip"}, ${A}, ${A}) returning id`;
      const k1 = (await pk(1))[0];
      await pk(2);
      await expectError(tx, "one package per selection and version", (sp) => sp`insert into fin_export_packages (selection_key, mode, period_from, period_to, groups, format, version, file_name, created_by, updated_by)
                         values ('competencia:2031-01-01..2031-01-31|01,02', 'mes', '2031-01-01', '2031-01-31', '{01,02}', 'xlsx', 2, 'y', ${A}, ${A})`, /duplicate key/);
      await expectError(tx, "a package needs at least one group", (sp) => sp`insert into fin_export_packages (selection_key, mode, period_from, period_to, groups, format, version, file_name, created_by, updated_by)
                         values ('z', 'mes', '2031-01-01', '2031-01-31', '{}', 'xlsx', 1, 'y', ${A}, ${A})`, /check constraint/);
      await expectError(tx, "a package record cannot be deleted", (sp) => sp`delete from fin_export_packages where id = ${k1.id}`, /FIN_EXCLUSAO_PROIBIDA|permission denied/);

      // ── Etapa 5: closing ───────────────────────────────────────────────────────────────────────────────
      const cat = (await tx`select id from fin_categories order by position limit 1`)[0].id;
      const exp = async (month, over = {}) => (await tx`insert into fin_expenses ${tx({ description: "zz Fech", category_id: cat, amount_cents: 1000, expense_date: month, competence_month: month, funding_source: "empresa", created_by: A, updated_by: A, ...over })} returning id`)[0];
      const e1 = await exp("2031-02-01");
      const mv = (await tx`insert into fin_partner_movements (kind, movement_date, amount_cents, created_by, updated_by) values ('reembolso', '2031-02-10', 500, ${A}, ${A}) returning id`)[0];
      const pexp = await exp("2031-02-01", { funding_source: "socia", docs_not_applicable: true, docs_na_reason: "sem nota", partner_confirmed_at: new Date(), partner_confirmed_by: A });
      const tp = (await tx`insert into fin_tax_periods (competence_month, official_amount_cents, created_by, updated_by) values ('2031-02-01', 900, ${A}, ${A}) returning id`)[0];
      const c = (await tx`insert into fin_closings (period_kind, period_start, created_by, updated_by) values ('mes', '2031-02-01', ${A}, ${A}) returning id`)[0];
      await expectError(tx, "the status cannot be set directly (only through a recorded event)", (sp) => sp`update fin_closings set status='fechado', closed_at=now(), closed_by=${A} where id = ${c.id}`, /FIN_FECHAMENTO_DIRETO/);
      await expectError(tx, "a closing month must start on day 1", (sp) => sp`insert into fin_closings (period_kind, period_start, created_by, updated_by) values ('mes', '2031-03-05', ${A}, ${A})`, /check constraint/);
      await tx`insert into fin_closing_events (closing_id, action, actor) values (${c.id}, 'fechamento', ${A})`;
      const st = (await tx`select status, closed_by from fin_closings where id = ${c.id}`)[0];
      check("closing through the event records status, author and date", st.status === "fechado" && st.closed_by === A);
      await expectError(tx, "closing an already closed month is refused", (sp) => sp`insert into fin_closing_events (closing_id, action, actor) values (${c.id}, 'fechamento', ${A})`, /FIN_FECHAMENTO_ESTADO/);
      await expectError(tx, "closed month: a new expense is refused", (sp) => sp`insert into fin_expenses ${sp({ description: "zz", category_id: cat, amount_cents: 1, expense_date: "2031-02-03", competence_month: "2031-02-01", funding_source: "empresa", created_by: A, updated_by: A })}`, /FIN_MES_FECHADO/);
      await expectError(tx, "closed month: changing an expense is refused", (sp) => sp`update fin_expenses set amount_cents = 2000 where id = ${e1.id}`, /FIN_MES_FECHADO/);
      const e3 = await exp("2031-03-01");
      await expectError(tx, "closed month: moving an expense INTO it is refused", (sp) => sp`update fin_expenses set competence_month = '2031-02-01' where id = ${e3.id}`, /FIN_MES_FECHADO/);
      await expectError(tx, "closed month: a partner movement is refused", (sp) => sp`update fin_partner_movements set amount_cents = 600 where id = ${mv.id}`, /FIN_MES_FECHADO/);
      await expectError(tx, "closed month: a reimbursement allocation is refused", (sp) => sp`insert into fin_reimbursement_allocations (movement_id, expense_id, amount_cents, created_by, updated_by) values (${mv.id}, ${pexp.id}, 100, ${A}, ${A})`, /FIN_MES_FECHADO/);
      await expectError(tx, "closed month: a revenue competence is refused", (sp) => sp`insert into fin_revenue_meta (sale_key, competence_month, competence_reason, created_by, updated_by) values (${"clinact:999999"}, '2031-02-01', 'teste', ${A}, ${A})`, /FIN_MES_FECHADO/);
      await expectError(tx, "closed month: a refund event dated in it is refused", (sp) => sp`insert into fin_refund_events (sale_key, kind, event_date, origin, created_by, updated_by) values ('clinact:999999', 'chargeback', '2031-02-15', 'manual', ${A}, ${A})`, /FIN_MES_FECHADO/);
      await tx`update fin_tax_periods set paid_date = '2031-03-20', paid_amount_cents = 900, due_date = '2031-03-20' where id = ${tp.id}`;
      check("closed month: the tax period and DAS payment stay free (no reopening needed)", true);
      const d = (await tx`insert into fin_documents (title, doc_type, created_by, updated_by) values ('zz comp', 'comprovante_das', ${A}, ${A}) returning id`)[0];
      await tx`insert into fin_document_links (document_id, entity_type, entity_id, created_by, updated_by) values (${d.id}, 'tributo', ${String(tp.id)}, ${A}, ${A})`;
      check("closed month: tax documents can still be attached", true);
      await expectError(tx, "reopening needs a reason", (sp) => sp`insert into fin_closing_events (closing_id, action, actor) values (${c.id}, 'reabertura', ${A})`, /check constraint/);
      await tx`insert into fin_closing_events (closing_id, action, reason, actor) values (${c.id}, 'reabertura', 'lançamento esquecido', ${A})`;
      await tx`update fin_expenses set amount_cents = 2000, updated_by = ${A} where id = ${e1.id}`;
      check("after a recorded reopening the month accepts changes again", Number((await tx`select amount_cents from fin_expenses where id = ${e1.id}`)[0].amount_cents) === 2000);
      await expectError(tx, "closing events cannot be changed", (sp) => sp`update fin_closing_events set reason = 'x' where closing_id = ${c.id}`, /permission denied/);
      await expectError(tx, "closing events cannot be deleted", (sp) => sp`delete from fin_closing_events where closing_id = ${c.id}`, /permission denied|FIN_EXCLUSAO_PROIBIDA/);
      const ev = (await tx`select count(*)::int n from fin_closing_events where closing_id = ${c.id}`)[0].n;
      check("the closing history keeps both events", ev === 2);
      check("annual closing row accepted (1 January)", !!(await tx`insert into fin_closings (period_kind, period_start, created_by, updated_by) values ('ano', '2031-01-01', ${A}, ${A}) returning id`)[0].id);

      await tx.unsafe("reset role");
      await expectError(tx, "Etapa 5 rollback refuses once closings exist", (sp) => sp.unsafe(strip(P("etapa5-fechamento-rollback"))), /FIN_ROLLBACK_RECUSADO/);
      await expectError(tx, "Etapa 4 rollback refuses once packages exist", (sp) => sp.unsafe(strip(P("etapa4-rollback"))), /FIN_ROLLBACK_RECUSADO/);
      const after = await fingerprint(tx);
      const diff = Object.keys(before).filter((k) => before[k] !== after[k]);
      check("existing orders, invoices, memberships, coupons, ambassadors, audit, profiles, buckets unchanged", diff.length === 0, diff.join(","));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) { console.error(e); results.push(false); }
  }

  try {
    await sql.begin(async (tx) => {
      if (!(await tx`select to_regclass('public.fin_expenses') is not null as e`)[0].e) await tx.unsafe(strip(P("etapa1")));
      for (const n of ["etapa2", "etapa3", "etapa4", "etapa5-fechamento"]) await tx.unsafe(strip(P(n)));
      const n = (await tx`select (select count(*) from fin_closings)+(select count(*) from fin_export_packages) n`)[0].n;
      if (Number(n) > 0) { check("rollback on empty Etapas 4–5", true, "skipped: this database holds packages or closings"); throw new Rollback(); }
      await tx.unsafe(strip(P("etapa5-fechamento-rollback")));
      const trig = (await tx`select count(*)::int n from pg_trigger where tgname like '%closed_lock'`)[0].n;
      check("Etapa 5 rollback removes the closings and every month lock", trig === 0 && !(await tx`select to_regclass('public.fin_closings') is not null as e`)[0].e);
      await tx.unsafe(strip(P("etapa4-rollback")));
      check("Etapa 4 rollback removes the package table", !(await tx`select to_regclass('public.fin_export_packages') is not null as e`)[0].e);
      for (const n of ["etapa4", "etapa5-fechamento"]) await tx.unsafe(strip(P(n)));
      check("Etapas 4 and 5 re-apply after the rollback", (await tx`select count(*)::int n from pg_trigger where tgname like '%closed_lock'`)[0].n === 5);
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
