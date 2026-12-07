// READ-ONLY snapshot of the public texts, prices and benefit lists, taken before and after the
// store-text-drafts publication (Karina 2026-12-06, thread 1a243d62aac187bd).
//
//   node scripts/lancamento-0512/snapshot-textos-readonly.js antes|depois [--local]
//
// Production by default (DATABASE_URL in app/.env.local), always inside sql.begin('read only').
// Writes parsed/karina-2026-12-06-publicacao-textos/<label>.json. No personal data is read:
// only site_content, site_settings, revalida_products, sales_benefits and cohorts, hashed per row.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const root = path.resolve(__dirname, "..", "..");
const pg = require(path.join(root, "node_modules", "postgres"));

const label = process.argv[2];
if (!["antes", "depois"].includes(label)) {
  console.error("usage: snapshot-textos-readonly.js antes|depois [--local]");
  process.exit(2);
}
const local = process.argv.includes("--local");
let url = "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
if (!local) {
  const env = fs.readFileSync(path.join(root, "app", ".env.local"), "utf8");
  url = env.match(/^DATABASE_URL=(.*)$/m)[1].trim().replace(/^"|"$/g, "");
}

const sha = (v) => crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);
// Timestamps and actor columns change on any touch; compare the content only.
const strip = (row) => {
  const o = {};
  for (const [k, v] of Object.entries(row)) if (!/(_at|_by)$/.test(k)) o[k] = v;
  return o;
};

(async () => {
  const sql = pg(url, { max: 1, prepare: false });
  try {
    const out = await sql.begin("read only", async (t) => {
      const res = { label, target: local ? "LOCAL" : "PROD", taken_at: new Date().toISOString() };

      const sc = await t`select key, value from site_content order by key`;
      res.site_content = { n: sc.length, all: sha(sc.map((r) => [r.key, r.value])), rows: Object.fromEntries(sc.map((r) => [r.key, sha(r.value)])) };

      const ss = await t`select * from site_settings order by 1`;
      res.site_settings = { n: ss.length, all: sha(ss.map(strip)) };

      const rp = await t`select * from revalida_products order by id`;
      res.revalida_products = rp.map((r) => {
        const c = strip(r);
        const prices = {};
        for (const [k, v] of Object.entries(c)) if (/price|cents|install|parcel|valor/i.test(k)) prices[k] = v;
        return { id: r.id, slug: r.slug ?? null, hash: sha(c), prices };
      });

      const sb = await t`select * from sales_benefits order by 1`;
      res.sales_benefits = { n: sb.length, all: sha(sb.map(strip)), rows: sb.map((r) => sha(strip(r))) };

      const co = await t`select * from cohorts order by id`;
      res.cohorts = { n: co.length, rows: co.map((r) => ({ id: r.id, hash: sha(strip(r)) })) };

      const tabs = await t`select table_name from information_schema.tables
        where table_schema = 'public' and table_name in ('revalida_product_text_drafts', 'site_content_drafts') order by 1`;
      res.draft_tables = {};
      for (const { table_name } of tabs) {
        const [{ n }] = await t`select count(*)::int n from ${t(table_name)}`;
        res.draft_tables[table_name] = n;
      }
      const fns = await t`select p.proname, pg_get_function_identity_arguments(p.oid) args from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and (p.proname like '%draft%') order by 1, 2`;
      res.draft_functions = fns.map((f) => `${f.proname}(${f.args})`);
      return res;
    });

    const dir = path.join(root, "parsed", "karina-2026-12-06-publicacao-textos");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${label}${local ? "-local" : ""}.json`);
    fs.writeFileSync(file, JSON.stringify(out, null, 2));
    console.log(`${out.target} ${label}: site_content ${out.site_content.n} (${out.site_content.all}), ` +
      `products ${out.revalida_products.length}, benefits ${out.sales_benefits.n} (${out.sales_benefits.all}), ` +
      `cohorts ${out.cohorts.n}, draft tables ${JSON.stringify(out.draft_tables)}, functions ${out.draft_functions.length}`);
    console.log(`written ${path.relative(root, file)}`);
  } finally {
    await sql.end();
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
