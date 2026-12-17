// Financeiro v3 — ETAPA 5, PagBank import and reconciliation: proof on a TEST database, inside transactions that are
// ALWAYS rolled back (Karina 2026-12-16, msgs 1a280b8ed535ca44 and 1a280ca83d802582).
//
//   node scripts/financeiro-etapa5-pagbank-cenarios.js                 the local Supabase (55322)
//   node scripts/financeiro-etapa5-pagbank-cenarios.js --db <url>      the copy of production (56322) — LOCAL HOSTS ONLY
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
  "admin_audit_log", "profiles", "cohorts", "fin_expenses", "fin_documents", "fin_closings",
];

async function fingerprint(tx) {
  const out = {};
  for (const t of PROTECTED) {
    const exists = (await tx`select to_regclass(${"public." + t}) is not null as e`)[0].e;
    if (!exists) { out[t] = "absent"; continue; }
    const rows = await tx.unsafe(`select md5(coalesce(string_agg(md5(t::text), '' order by md5(t::text)), '')) h, count(*) n from public.${t} t`);
    out[t] = `${rows[0].n}:${rows[0].h}`;
  }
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

const PATCH = "schema-patch-financeiro-etapa5-pagbank-2026-12-17.sql";
const ROLLBACK = "schema-patch-financeiro-etapa5-pagbank-2026-12-17-rollback.sql";
const P = (n) => `schema-patch-financeiro-${n}-2026-12-16.sql`;

const mv = (over = {}) => ({
  transaction_code: "SIMTX1",
  event_code: "01",
  movement_type: "venda",
  sign: 1,
  installment_no: 1,
  installments_total: 1,
  event_date: "2031-03-10",
  event_time: "10:00:05",
  release_date: "2031-04-09",
  payment_method: "credito",
  gross_cents: 10000,
  fee_cents: 439,
  net_cents: 9561,
  reference: "x",
  sale_key: null,
  api_code: "A1",
  details: {},
  ...over,
});
const imp = (sha, over = {}) => ({
  sha256: sha,
  file_name: "sim.json",
  layout: "edi_json",
  extract: "transacional",
  period_from: "2031-03-01",
  period_to: "2031-03-31",
  rows_read: 1,
  rows_ignored: 0,
  simulated: true,
  ...over,
});
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

(async () => {
  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      if (!(await tx`select to_regclass('public.fin_expenses') is not null as e`)[0].e) await tx.unsafe(strip(P("etapa1")));
      for (const n of ["etapa2", "etapa3", "etapa4", "etapa5-fechamento"]) await tx.unsafe(strip(P(n)));
      // Fingerprint after the prerequisites (on the copy of production the closing tables only exist from here).
      const before = await fingerprint(tx);
      await tx.unsafe(strip(PATCH));
      await tx.unsafe(strip(PATCH));
      check("PagBank patch installed and re-run safely", true);

      const rels = ["fin_pagbank_imports", "fin_pagbank_movements", "fin_pagbank_reviews"];
      const A = (await tx`select id from profiles where role='super_admin' limit 1`)[0]?.id ?? crypto.randomUUID();
      for (const role of ["anon", "authenticated"]) {
        let denied = 0;
        for (const t of rels) {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role ${role}`);
            await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: A, role })}, true)`;
            try { await sp.unsafe(`select 1 from public.${t} limit 1`); } catch (e) { if (/permission denied/.test(e.message)) denied++; }
            throw new Rollback();
          }).catch((e) => { if (!(e instanceof Rollback)) throw e; });
        }
        check(`${role} (even a super_admin session) is refused on the PagBank tables`, denied === rels.length, `${denied}/${rels.length}`);
        let fnDenied = false;
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role ${role}`);
          try { await sp`select fin_pagbank_import(${sp.json(imp(sha("x")))}, '[]'::jsonb, ${A}::uuid)`; } catch (e) { fnDenied = /permission denied/.test(e.message); }
          throw new Rollback();
        }).catch((e) => { if (!(e instanceof Rollback)) throw e; });
        check(`${role} cannot call fin_pagbank_import()`, fnDenied);
      }
      const grants = await tx`select table_name, privilege_type, grantee from information_schema.role_table_grants
        where table_schema='public' and table_name = any(${rels}) and (grantee in ('anon','authenticated','PUBLIC')
          or (grantee='service_role' and (privilege_type in ('DELETE','TRUNCATE') or (table_name <> 'fin_pagbank_reviews' and privilege_type in ('INSERT','UPDATE')))))`;
      check("no grant to anon / authenticated; the server only reads imports and movements, never deletes", grants.length === 0, grants.map((g) => `${g.table_name}:${g.grantee}:${g.privilege_type}`).join(","));

      // As the server: import, re-import, overlap.
      await tx.unsafe("set local role service_role");
      const r1 = (await tx`select fin_pagbank_import(${tx.json(imp(sha("f1")))}, ${tx.json([mv(), mv({ installment_no: 2, api_code: "A2" })])}, ${A}::uuid) r`)[0].r;
      check("first import: 2 new movements", r1.new === 2 && r1.updated === 0 && r1.unchanged === 0, JSON.stringify(r1));
      await expectError(tx, "the same file (same SHA-256) is refused", (sp) => sp`select fin_pagbank_import(${sp.json(imp(sha("f1")))}, '[]'::jsonb, ${A}::uuid)`, /FIN_PAGBANK_ARQUIVO_REPETIDO/);
      const r2 = (await tx`select fin_pagbank_import(${tx.json(imp(sha("f2")))}, ${tx.json([mv(), mv({ installment_no: 2, api_code: "A2", net_cents: 9000 }), mv({ transaction_code: "SIMTX2" })])}, ${A}::uuid) r`)[0].r;
      check("overlapping file: 1 new, 1 updated, 1 unchanged — nothing duplicated", r2.new === 1 && r2.updated === 1 && r2.unchanged === 1, JSON.stringify(r2));
      const n = (await tx`select count(*)::int n from fin_pagbank_movements where transaction_code like 'SIMTX%'`)[0].n;
      check("3 movements stored", n === 3);
      const r3 = (await tx`select fin_pagbank_import(${tx.json(imp(sha("f3"), { extract: "financeiro" }))}, ${tx.json([mv({ release_date: "2031-03-10" })])}, ${A}::uuid) r`)[0].r;
      check("the same line in the Financeiro extract is a separate movement", r3.new === 1);
      await expectError(tx, "a movement outside the period entered is refused", (sp) => sp`select fin_pagbank_import(${sp.json(imp(sha("f4")))}, ${sp.json([mv({ event_date: "2031-04-01" })])}, ${A}::uuid)`, /FIN_PAGBANK_FORA_DO_PERIODO/);
      await expectError(tx, "an invalid sale key is refused", (sp) => sp`select fin_pagbank_import(${sp.json(imp(sha("f5")))}, ${sp.json([mv({ sale_key: "revalida:../x" })])}, ${A}::uuid)`, /sale_key_check|violates check/);
      await expectError(tx, "a negative amount is refused (values are unsigned)", (sp) => sp`select fin_pagbank_import(${sp.json(imp(sha("f6")))}, ${sp.json([mv({ gross_cents: -1 })])}, ${A}::uuid)`, /check/);
      await expectError(tx, "the server cannot write movements directly", (sp) => sp`insert into fin_pagbank_movements (extract) values ('transacional')`, /permission denied/);
      await expectError(tx, "the server cannot delete movements", (sp) => sp`delete from fin_pagbank_movements`, /permission denied/);
      await expectError(tx, "the server cannot change an import record", (sp) => sp`update fin_pagbank_imports set simulated = false`, /permission denied/);
      await tx`insert into fin_pagbank_reviews (divergence_key, note, created_by, updated_by) values ('sem_pedido:SIMTX2', 'Venda conferida', ${A}, ${A})`;
      await expectError(tx, "a review note needs 3 characters", (sp) => sp`insert into fin_pagbank_reviews (divergence_key, note, created_by, updated_by) values ('sem_pedido:SIMTX9', ' a ', ${A}, ${A})`, /check/);
      await expectError(tx, "a review is never deleted", (sp) => sp`delete from fin_pagbank_reviews`, /permission denied|FIN_/);
      await tx.unsafe("reset role");
      await expectError(tx, "even the owner cannot delete a movement (trigger)", (sp) => sp`delete from fin_pagbank_movements where transaction_code = 'SIMTX1'`, /FIN_/);
      const audit = (await tx`select count(*)::int n from fin_audit_log where entity_type in ('fin_pagbank_imports', 'fin_pagbank_reviews') and at >= now() - interval '1 minute'`)[0].n;
      check("each import and the review are audited (one line each)", audit >= 4, String(audit));
      await expectError(tx, "rollback refuses once a real (non-simulated) file was imported", async (sp) => {
        await sp`select fin_pagbank_import(${sp.json(imp(sha("real"), { simulated: false }))}, '[]'::jsonb, ${A}::uuid)`;
        await sp.unsafe(strip(ROLLBACK));
      }, /FIN_ROLLBACK_RECUSADO/);
      const after = await fingerprint(tx);
      const diff = Object.keys(before).filter((k) => before[k] !== after[k]);
      check("orders, invoices, memberships, coupons, ambassadors, audit, profiles, cohorts, expenses, documents, closings unchanged", diff.length === 0, diff.join(","));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) { console.error(e); results.push(false); }
  }

  try {
    await sql.begin(async (tx) => {
      if (!(await tx`select to_regclass('public.fin_expenses') is not null as e`)[0].e) await tx.unsafe(strip(P("etapa1")));
      for (const n of ["etapa2", "etapa3", "etapa4", "etapa5-fechamento"]) await tx.unsafe(strip(P(n)));
      await tx.unsafe(strip(PATCH));
      const real = (await tx`select count(*)::int n from fin_pagbank_imports where not simulated`)[0].n;
      if (real > 0) { check("rollback with only simulated imports", true, "skipped: this database holds real imports"); throw new Rollback(); }
      await tx.unsafe(strip(ROLLBACK));
      check("rollback removes the three tables and the function", !(await tx`select to_regclass('public.fin_pagbank_movements') is not null as e`)[0].e &&
        (await tx`select count(*)::int n from pg_proc where proname = 'fin_pagbank_import'`)[0].n === 0);
      await tx.unsafe(strip(PATCH));
      check("the patch re-applies after the rollback", (await tx`select to_regclass('public.fin_pagbank_movements') is not null as e`)[0].e);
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
