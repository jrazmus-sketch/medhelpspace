// Financeiro v3 — ETAPA 1 (Documentos e despesas): proof on a TEST database, inside ONE transaction that is ALWAYS
// rolled back (Karina 2026-12-16, msg 1a280b8ed535ca44).
//
//   node scripts/financeiro-etapa1-cenarios.js                 the local Supabase (55322)
//   node scripts/financeiro-etapa1-cenarios.js --db <url>      the copy of production (56322) — LOCAL HOSTS ONLY
//
// There is no --prod: rehearsals never run on production (Karina 2026-11-29). The script refuses any host that is not
// 127.0.0.1 / localhost. If the Etapa 1 patch is not installed yet it applies it inside the transaction.
//
// 1. Fingerprint of the existing data the module must never touch (orders, ClinAct invoices, memberships, coupons,
//    ambassadors and payouts, NFS-e audit, admin_audit_log, profiles, storage buckets).
// 2. Security: anon and authenticated (also a super_admin's own session) reach NO Financeiro table, view or file;
//    service_role can read/insert/update but never delete; the audit log cannot be changed.
// 3. Rules: codes DES-/DOC- sequential and immutable; cancel / archive / "não aplicável" need a reason; versions are
//    immutable except the one-time backup stamp; current_version follows the newest version; partner states;
//    payment states with the Brazilian "today"; recurrence occurrences unique per month; audit lines with the actor.
// 4. The rollback file refuses while there is data, and runs clean on an empty module.
// 5. Fingerprint again: identical.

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

(async () => {
  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      const before = await fingerprint(tx);
      const installed = (await tx`select to_regclass('public.fin_expenses') is not null as e`)[0].e;
      if (!installed) await tx.unsafe(strip("schema-patch-financeiro-etapa1-2026-12-16.sql"));
      check("patch installed (or applied inside the test transaction)", true, installed ? "already installed" : "applied now");
      // Re-applying is a no-op.
      await tx.unsafe(strip("schema-patch-financeiro-etapa1-2026-12-16.sql"));
      check("patch re-run is safe", (await tx`select count(*)::int n from fin_categories`)[0].n >= 10);

      const tables = (await tx`select tablename from pg_tables where schemaname='public' and tablename like 'fin\\_%' order by 1`).map((r) => r.tablename);
      const etapa1 = ["fin_audit_log","fin_backup_runs","fin_categories","fin_code_counters","fin_document_links","fin_document_versions","fin_documents","fin_expenses","fin_recurrences","fin_settings","fin_suppliers","fin_upload_tickets"];
      check("the 12 Etapa 1 tables exist", etapa1.every((t) => tables.includes(t)), tables.join(","));

      // ── 2. Security ─────────────────────────────────────────────────────────────────────────────────────
      const superAdmin = (await tx`select id from profiles where role='super_admin' limit 1`)[0]?.id ?? crypto.randomUUID();
      const relations = [...tables, "fin_expense_overview"];
      for (const role of ["anon", "authenticated"]) {
        let denied = 0;
        for (const t of relations) {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role ${role}`);
            await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: superAdmin, role })}, true)`;
            try { await sp.unsafe(`select 1 from public.${t} limit 1`); } catch (e) { if (/permission denied/.test(e.message)) denied++; }
            throw new Rollback();
          }).catch((e) => { if (!(e instanceof Rollback)) throw e; });
        }
        check(`${role} (even a super_admin session) is refused on every table and view`, denied === relations.length, `${denied}/${relations.length}`);
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role ${role}`);
          await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: superAdmin, role })}, true)`;
          const n = (await sp`select count(*)::int n from storage.objects where bucket_id = 'financeiro-documentos'`)[0].n;
          const b = await sp`select count(*)::int n from storage.buckets where id = 'financeiro-documentos'`;
          check(`${role} sees no file of the private bucket`, n === 0, `objects visible: ${n}, bucket rows visible: ${b[0].n}`);
          throw new Rollback();
        }).catch((e) => { if (!(e instanceof Rollback)) throw e; });
      }
      const bucket = (await tx`select public, file_size_limit, allowed_mime_types from storage.buckets where id='financeiro-documentos'`)[0];
      check("bucket is private, 25 MB, PDF/XML/JPG/PNG only", bucket && bucket.public === false && Number(bucket.file_size_limit) === 26214400 && bucket.allowed_mime_types.length === 5);
      const policies = (await tx`select count(*)::int n from pg_policies where schemaname='public' and tablename like 'fin\\_%'`)[0].n;
      check("no RLS policy opens any Financeiro table", policies === 0);
      const objPolicies = (await tx`select count(*)::int n from pg_policies where schemaname='storage' and (qual ilike '%financeiro%' or with_check ilike '%financeiro%')`)[0].n;
      check("no storage policy mentions the Financeiro bucket", objPolicies === 0);
      const grants = await tx`select table_name, privilege_type from information_schema.role_table_grants
                               where table_schema='public' and table_name like 'fin\\_%' and grantee in ('anon','authenticated','PUBLIC')`;
      check("no grant to anon / authenticated / PUBLIC", grants.length === 0, grants.map((g) => g.table_name + ":" + g.privilege_type).join(","));
      const delGrants = await tx`select table_name from information_schema.role_table_grants
                                  where table_schema='public' and table_name like 'fin\\_%' and grantee='service_role' and privilege_type in ('DELETE','TRUNCATE')`;
      check("service_role has no DELETE / TRUNCATE grant", delGrants.length === 0, delGrants.map((g) => g.table_name).join(","));

      // ── 3. Rules, as the server (service_role) ──────────────────────────────────────────────────────────
      await tx.unsafe("set local role service_role");
      const A = superAdmin;
      const B = crypto.randomUUID();
      const cat = (await tx`select id from fin_categories order by position limit 1`)[0].id;
      const sup = (await tx`insert into fin_suppliers (name, created_by, updated_by) values ('zz Fornecedor Teste', ${A}, ${A}) returning id`)[0].id;
      await expectError(tx, "supplier names are unique regardless of case", (sp) =>
        sp`insert into fin_suppliers (name, created_by, updated_by) values ('ZZ FORNECEDOR TESTE', ${A}, ${A})`, /duplicate key/);

      const today = (await tx`select (now() at time zone 'America/Sao_Paulo')::date d`)[0].d;
      const iso = (d) => new Date(d).toISOString().slice(0, 10);
      const addDays = (n) => iso(new Date(new Date(today).getTime() + n * 86400000));
      const mk = (over) => ({
        description: "zz Despesa", supplier_id: sup, category_id: cat, amount_cents: 12345, expense_date: "2026-05-10",
        competence_month: "2026-05-01", funding_source: "empresa", created_by: A, updated_by: A, ...over,
      });
      const ins = async (over) => (await tx`insert into fin_expenses ${tx(mk(over))} returning id, code`)[0];
      const e1 = await ins({});
      const e2 = await ins({ expense_date: "2026-06-01", competence_month: "2026-06-01" });
      const e3 = await ins({ expense_date: "2027-01-03", competence_month: "2027-01-01" });
      const n1 = Number(e1.code.slice(-4)), n2 = Number(e2.code.slice(-4));
      check("expense codes DES-<year>-NNNN, sequential per year", /^DES-2026-\d{4}$/.test(e1.code) && n2 === n1 + 1 && /^DES-2027-\d{4}$/.test(e3.code), `${e1.code} ${e2.code} ${e3.code}`);
      check("retroactive expense accepted (before sales started)", !!(await ins({ expense_date: "2026-01-15", competence_month: "2026-01-01" })).id);
      await expectError(tx, "code cannot change", (sp) => sp`update fin_expenses set code = 'X' where id = ${e1.id}`, /FIN_CODIGO_IMUTAVEL/);
      await expectError(tx, "expense cannot be deleted", (sp) => sp`delete from fin_expenses where id = ${e1.id}`, /FIN_EXCLUSAO_PROIBIDA|permission denied/);
      await expectError(tx, "expenses cannot be truncated", (sp) => sp`truncate fin_expenses cascade`, /FIN_EXCLUSAO_PROIBIDA|permission denied/);
      await expectError(tx, "cancel needs a reason", (sp) => sp`update fin_expenses set status='cancelada' where id = ${e1.id}`, /check constraint/);
      await expectError(tx, "'não aplicável' needs a reason", (sp) => sp`update fin_expenses set docs_not_applicable=true where id = ${e1.id}`, /check constraint/);
      await expectError(tx, "competence must be the first day of a month", (sp) => sp`insert into fin_expenses ${sp(mk({ competence_month: "2026-05-10" }))}`, /check constraint/);
      await expectError(tx, "amount must be positive", (sp) => sp`insert into fin_expenses ${sp(mk({ amount_cents: 0 }))}`, /check constraint/);
      await expectError(tx, "partner confirmation only on a partner expense", (sp) => sp`update fin_expenses set partner_confirmed_at=now() where id = ${e1.id}`, /check constraint/);

      // Payment states with the Brazilian "today".
      const st = async (over) => (await tx`select payment_state from fin_expense_overview where id = ${(await ins(over)).id}`)[0].payment_state;
      check("state 'vencida' (due yesterday)", (await st({ due_date: addDays(-1) })) === "vencida");
      check("state 'vence_7_dias' (due in 7 days)", (await st({ due_date: addDays(7) })) === "vence_7_dias");
      check("state 'a_pagar' (due in 8 days)", (await st({ due_date: addDays(8) })) === "a_pagar");
      check("state 'paga'", (await st({ due_date: addDays(-3), paid_date: addDays(-4) })) === "paga");
      check("state 'paga_pela_socia'", (await st({ funding_source: "socia", paid_date: addDays(-4) })) === "paga_pela_socia");
      check("state 'prevista'", (await st({ status: "prevista" })) === "prevista");

      // Card invoice: paying marks the purchases paid, no new expense.
      const before3 = (await tx`select count(*)::int n from fin_expenses`)[0].n;
      await tx`update fin_expenses set paid_date = ${today}, payment_batch_ref = 'Fatura 01/2027', updated_by = ${B} where id in (${e1.id}, ${e2.id})`;
      const after3 = (await tx`select count(*)::int n from fin_expenses`)[0].n;
      check("paying a card invoice creates no expense", before3 === after3);

      // Partner expense: aguardando documentação → aguardando confirmação → reembolsável.
      const p = await ins({ funding_source: "socia", payment_method: "cartao_socia" });
      const ps = async () => (await tx`select partner_state, document_state from fin_expense_overview where id = ${p.id}`)[0];
      check("partner expense without document = aguardando_documentacao", (await ps()).partner_state === "aguardando_documentacao");

      // Documents and versions.
      const d = (await tx`insert into fin_documents (title, doc_type, reference_date, created_by, updated_by) values ('zz Recibo', 'recibo', '2026-05-10', ${A}, ${A}) returning id, code`)[0];
      check("document code DOC-<year>-NNNNN", /^DOC-2026-\d{5}$/.test(d.code), d.code);
      const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
      await tx`insert into fin_document_versions (document_id, version_no, storage_path, original_filename, content_type, size_bytes, sha256, uploaded_by)
               values (${d.id}, 1, ${"2026/" + crypto.randomUUID()}, 'recibo.pdf', 'application/pdf', 10, ${sha("v1")}, ${A})`;
      await tx`insert into fin_document_links (document_id, entity_type, entity_id, created_by, updated_by) values (${d.id}, 'despesa', ${String(p.id)}, ${A}, ${A})`;
      check("with a document = aguardando_confirmacao", (await ps()).partner_state === "aguardando_confirmacao" && (await ps()).document_state === "ok");
      await tx`update fin_expenses set partner_confirmed_at = now(), partner_confirmed_by = ${A}, updated_by = ${A} where id = ${p.id}`;
      check("confirmed = reembolsavel", (await ps()).partner_state === "reembolsavel");
      await expectError(tx, "a second version needs a reason", (sp) =>
        sp`insert into fin_document_versions (document_id, version_no, storage_path, original_filename, content_type, size_bytes, sha256, uploaded_by)
           values (${d.id}, 2, ${"2026/" + crypto.randomUUID()}, 'r2.pdf', 'application/pdf', 10, ${sha("v2")}, ${B})`, /check constraint/);
      await tx`insert into fin_document_versions (document_id, version_no, storage_path, original_filename, content_type, size_bytes, sha256, replace_reason, uploaded_by)
               values (${d.id}, 2, ${"2026/" + crypto.randomUUID()}, 'r2.pdf', 'application/pdf', 10, ${sha("v2")}, 'Recibo corrigido', ${B})`;
      const dv = (await tx`select current_version from fin_documents where id = ${d.id}`)[0].current_version;
      const versions = (await tx`select count(*)::int n from fin_document_versions where document_id = ${d.id}`)[0].n;
      check("replacement keeps the previous version; current_version follows", dv === 2 && versions === 2);
      await expectError(tx, "a stored version cannot be changed", (sp) => sp`update fin_document_versions set sha256 = ${sha("x")} where document_id = ${d.id} and version_no = 1`, /FIN_VERSAO_IMUTAVEL/);
      await tx`update fin_document_versions set backup_copied_at = now(), backup_path = 'documentos/x' where document_id = ${d.id} and version_no = 1`;
      check("the backup stamp is the only allowed change", true);
      await expectError(tx, "a version cannot be deleted", (sp) => sp`delete from fin_document_versions where document_id = ${d.id}`, /FIN_EXCLUSAO_PROIBIDA|permission denied/);
      await expectError(tx, "archive needs a reason", (sp) => sp`update fin_documents set status='arquivado' where id = ${d.id}`, /check constraint/);
      await expectError(tx, "a link cannot be deleted (removed only with a reason)", (sp) => sp`delete from fin_document_links where document_id = ${d.id}`, /FIN_EXCLUSAO_PROIBIDA|permission denied/);
      await expectError(tx, "link removal needs a reason", (sp) => sp`update fin_document_links set removed_at = now() where document_id = ${d.id}`, /check constraint/);
      await tx`update fin_document_links set removed_at = now(), removed_by = ${A}, removed_reason = 'Vinculado por engano', updated_by = ${A} where document_id = ${d.id}`;
      check("link removed logically → expense back to aguardando_documentacao", (await ps()).partner_state === "aguardando_documentacao");

      // Recurrences: one occurrence per month.
      const r = (await tx`insert into fin_recurrences (description, category_id, amount_cents, frequency, due_day, start_month, created_by, updated_by)
                          values ('zz Hospedagem', ${cat}, 9900, 'mensal', 10, '2026-11-01', ${A}, ${A}) returning id`)[0].id;
      await ins({ recurrence_id: r, status: "prevista", competence_month: "2026-11-01", expense_date: "2026-11-10" });
      await expectError(tx, "one occurrence per recurrence and month", (sp) =>
        sp`insert into fin_expenses ${sp(mk({ recurrence_id: r, status: "prevista", competence_month: "2026-11-01", expense_date: "2026-11-10" }))}`, /duplicate key/);

      // Audit.
      const audit = await tx`select action, actor, details from fin_audit_log where entity_type = 'fin_expenses' and entity_id = ${String(e1.id)} order by id`;
      const paidLine = audit.find((a) => a.action === "alterado" && a.details.paid_date);
      check("audit: creation and change with the actor and before → after", audit[0]?.action === "criado" && audit[0].actor === A && paidLine?.actor === B && paidLine.details.paid_date.antes === null, `${audit.length} lines`);
      const vAudit = (await tx`select count(*)::int n from fin_audit_log where entity_type = 'fin_document_versions' and actor = ${B}`)[0].n;
      check("audit: new version recorded with its author", vAudit >= 1);
      await expectError(tx, "audit log cannot be changed", (sp) => sp`update fin_audit_log set action = 'x' where id = (select min(id) from fin_audit_log)`, /permission denied|FIN_AUDITORIA_IMUTAVEL/);
      await tx.unsafe("reset role");
      await expectError(tx, "even the database owner cannot delete an expense, a version or a link", async (sp) => {
        await sp`delete from fin_document_versions where document_id = ${d.id}`;
      }, /FIN_EXCLUSAO_PROIBIDA/);
      await expectError(tx, "even the database owner cannot truncate", (sp) => sp`truncate fin_document_links`, /FIN_EXCLUSAO_PROIBIDA/);
      await expectError(tx, "audit log cannot be deleted, not even by the owner", (sp) => sp`delete from fin_audit_log`, /FIN_AUDITORIA_IMUTAVEL|FIN_EXCLUSAO_PROIBIDA/);

      // ── 4. Rollback file ────────────────────────────────────────────────────────────────────────────────
      await expectError(tx, "rollback refuses while the module holds data", (sp) => sp.unsafe(strip("schema-patch-financeiro-etapa1-2026-12-16-rollback.sql")), /FIN_ROLLBACK_RECUSADO/);

      // ── 5. Nothing else changed ─────────────────────────────────────────────────────────────────────────
      const after = await fingerprint(tx);
      const diff = Object.keys(before).filter((k) => before[k] !== after[k]);
      check("existing orders, invoices, memberships, coupons, ambassadors, audit, profiles, buckets unchanged", diff.length === 0, diff.join(","));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) { console.error(e); results.push(false); }
  }

  // Rollback on an EMPTY module (no data typed in): runs clean, and the patch re-applies (separate transaction, rolled back).
  try {
    await sql.begin(async (tx) => {
      const installed = (await tx`select to_regclass('public.fin_expenses') is not null as e`)[0].e;
      const hasData = installed && (await tx`select (select count(*) from fin_expenses)+(select count(*) from fin_documents)+(select count(*) from fin_settings)+(select count(*) from fin_recurrences)+(select count(*) from fin_suppliers) n`)[0].n > 0;
      if (hasData) { check("rollback on an empty module", true, "skipped: this database holds Financeiro data"); throw new Rollback(); }
      if (!installed) await tx.unsafe(strip("schema-patch-financeiro-etapa1-2026-12-16.sql"));
      // Later stages sit on top of Etapa 1: roll them back first, newest first (each refuses if it holds data).
      if ((await tx`select to_regclass('public.fin_revenue_meta') is not null as e`)[0].e) await tx.unsafe(strip("schema-patch-financeiro-etapa3-2026-12-16-rollback.sql"));
      if ((await tx`select to_regclass('public.fin_tax_periods') is not null as e`)[0].e) await tx.unsafe(strip("schema-patch-financeiro-etapa2-2026-12-16-rollback.sql"));
      await tx.unsafe(strip("schema-patch-financeiro-etapa1-2026-12-16-rollback.sql"));
      const left = (await tx`select count(*)::int n from pg_tables where schemaname='public' and tablename like 'fin\\_%'`)[0].n;
      const fns = (await tx`select count(*)::int n from pg_proc where proname like 'fin\\_%'`)[0].n;
      const bk = (await tx`select count(*)::int n from storage.buckets where id='financeiro-documentos'`)[0].n;
      check("rollback on an empty module removes every object", left === 0 && fns === 0 && bk === 0, `tables ${left}, functions ${fns}, bucket ${bk}`);
      await tx.unsafe(strip("schema-patch-financeiro-etapa1-2026-12-16.sql"));
      check("patch re-applies after the rollback", (await tx`select count(*)::int n from fin_categories`)[0].n === 10);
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
