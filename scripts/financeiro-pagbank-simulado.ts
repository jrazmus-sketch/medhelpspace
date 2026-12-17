// Financeiro v3 — Etapa 5: writes SIMULATED PagBank EDI files (official field names, marked "simulado": true) from the
// paid sales of a LOCAL test database, to try the import and the reconciliation in the test environment
// (Karina 2026-12-16, 1a280ca83d802582). The import refuses simulated files on production.
//
//   cd app && node --import ./tests/helpers/alias-hook.mjs ../scripts/financeiro-pagbank-simulado.ts <de> <até> <pasta> [--db <url>]
//
// Writes <pasta>/pagbank-simulado-transacional-<de>_<até>.json and …-financeiro-….json. LOCAL HOSTS ONLY.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { buildSimulatedEdi, type SimSale } from "../app/src/lib/financeiro/pagbank-edi.ts";

const req = createRequire(import.meta.url);
const postgres = req(req.resolve("postgres", { paths: [process.cwd(), path.join(process.cwd(), "..", "..", "..", "medhelpspace")] }));

const [from, to, dir] = process.argv.slice(2);
const i = process.argv.indexOf("--db");
const url = i >= 0 ? process.argv[i + 1] : "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) {
  console.error("Refused: local test databases only.");
  process.exit(2);
}
if (!/^\d{4}-\d{2}-\d{2}$/.test(from ?? "") || !/^\d{4}-\d{2}-\d{2}$/.test(to ?? "") || !dir) {
  console.error("Usage: <de AAAA-MM-DD> <até AAAA-MM-DD> <pasta>");
  process.exit(2);
}

const sql = postgres(url, { max: 1 });
const rows = await sql`
  select id::text, amount_cents, payment_method, cc_installments,
         to_char(coalesce((pagbank_response->>'paid_at')::timestamptz, (pagbank_response->'charges'->0->>'paid_at')::timestamptz) at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as paid_day
    from orders
   where status in ('paid', 'refunded') and internal_test = false and amount_cents > 0`;
await sql.end();
const sales: SimSale[] = rows
  .filter((r: { paid_day: string | null }) => r.paid_day)
  .map((r: { id: string; amount_cents: number; payment_method: string | null; cc_installments: number | null; paid_day: string }) => ({
    key: `revalida:${r.id}`,
    chargedCents: Number(r.amount_cents),
    paidDay: r.paid_day,
    method: r.payment_method,
    installments: r.cc_installments,
  }));
fs.mkdirSync(dir, { recursive: true });
for (const ex of ["transacional", "financeiro"] as const) {
  const file = path.join(dir, `pagbank-simulado-${ex}-${from}_${to}.json`);
  fs.writeFileSync(file, buildSimulatedEdi(sales, from, to, ex));
  console.log(file);
}
console.log(`${sales.length} paid sale(s) in the database`);
