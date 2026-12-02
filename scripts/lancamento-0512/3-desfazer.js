#!/usr/bin/env node
// UNDO of step 3: launch_0512_undo() puts back, in one transaction, exactly what the launch changed
// — the four products (prices, status, texts, headline), the turmas' sale flag and price, the benefit
// lists (published and draft, same rows), the section texts, the coupons / funnel settings / e-mail
// texts (the coupon patch's own rollback) and the announcement of the instant — and asks the pages
// to rebuild. The store goes back to two products at the previous prices.
//
// HONEST LIMIT: it never touches orders or enrollments. An order or enrollment made at a launch
// price or of a new product STAYS valid; the undo only takes the offer off the store. So it is
// REFUSED when a new product (2028.1, Plus) was ordered since the launch, unless --force — and with
// real sales the sensible way back is usually by product, in Produtos e campanhas, not this.
// A coupon / template Karina changed after the launch keeps HER state (the coupon rollback's rule).
//
//   node scripts/lancamento-0512/3-desfazer.js --db <url> [--verificar | --apply] [--force] [--i-have-authorization] [--actor <text>] [--snapshot <file>]

"use strict";
const fs = require("fs");
const L = require("./lib");
const C = require("./config");

const args = L.parseArgs();
const { url, mode } = L.resolveMode(args, { name: "3-desfazer" });
const FORCE = args.flags.has("force");
const ACTOR = args.values.actor ?? "manual";

async function main() {
  const notices = [];
  const sql = L.connect(url, notices);
  try {
    const r = await L.runTx(sql, mode, async (tx) => {
      const [l] = await tx`SELECT applied_at, undone_at FROM commercial_launches WHERE slug = ${C.SLUG}`;
      const applied = !!l?.applied_at && !l.undone_at;
      const orders = applied ? await tx`
        SELECT p.slug, o.status, count(*)::int AS n FROM orders o JOIN revalida_products p ON p.id = o.product_id
         WHERE o.created_at >= ${l.applied_at} AND p.slug IN ${tx(C.PRODUCTS.map((x) => x.slug))} GROUP BY 1, 2 ORDER BY 1, 2` : [];
      const before = await L.publicOffer(tx);
      if (mode === "verificar") return { applied, orders, before };
      if (!applied) throw new Error("the launch is not applied — nothing to undo");
      const [{ r: res }] = await tx`SELECT launch_0512_undo(${FORCE}, ${ACTOR}) AS r`;
      const after = await L.publicOffer(tx);
      const snap = args.values.snapshot ? { fingerprint: await L.fingerprint(tx), offer: after } : null;
      return { applied, orders, before, after, res, snap };
    });
    console.log(`UNDO OF STEP 3 (${L.MODE_LABEL[mode]})`);
    console.log(`  launch applied: ${r.applied ? "yes" : "no"}`);
    console.log(`  orders since the launch, by product: ${r.orders.length ? r.orders.map((o) => `${o.slug} ${o.status} ×${o.n}`).join(", ") : "none"}`);
    L.printOffer(r.before, "public offer before the undo");
    if (r.after) { L.printOffer(r.after, "public offer after the undo"); console.log(`\n✔ ${JSON.stringify(r.res)}`); }
    for (const n of notices) console.log(`  NOTICE: ${n}`);
    if (r.snap) { fs.writeFileSync(args.values.snapshot, JSON.stringify(L.stable(r.snap), null, 1)); console.log(`snapshot → ${args.values.snapshot}`); }
    if (mode === "apply") await sql`NOTIFY pgrst, 'reload schema'`;
  } finally {
    await sql.end();
  }
}

main().catch((e) => { console.error("UNDO OF STEP 3 FAILED — nothing written.\n" + e.message); process.exit(1); });
