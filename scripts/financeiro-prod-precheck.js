// READ-ONLY check of production before / after the Financeiro v3 patches. No writes: sql.begin('read only').
const postgres = require("postgres");
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false });
(async () => {
  try {
    const r = await sql.begin("read only", async (tx) => ({
      fin_tables: (await tx`select table_name from information_schema.tables where table_schema='public' and table_name like 'fin\_%' order by 1`).map((x) => x.table_name),
      fin_bucket: (await tx`select id, public from storage.buckets where id like 'fin%'`),
      orders: Number((await tx`select count(*) c from orders`)[0].c),
      memberships: Number((await tx`select count(*) c from user_cohort_memberships`)[0].c),
      invoices: Number((await tx`select count(*) c from clinact_invoices`)[0].c),
      real_orders: Number((await tx`select count(*) c from orders where internal_test = false and status = 'paid' and amount_cents > 0`)[0].c),
    }));
    console.log(JSON.stringify(r));
  } finally { await sql.end(); }
})();
