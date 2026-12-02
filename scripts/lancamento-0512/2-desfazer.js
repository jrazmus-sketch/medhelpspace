#!/usr/bin/env node
// UNDO of step 2: the store reads the turmas again (catalog_switch_to_turmas). A clean return while
// the launch is NOT applied: the two products on sale are put back in step with their turmas and
// the public offer is read before and after — any difference aborts.
// After the launch it is refused: the turmas cannot sell a Revalida Plus (undo step 3 first; and
// once the new products have real orders, see the README — the way back is by product, not this).
//
//   node scripts/lancamento-0512/2-desfazer.js --db <url> [--verificar | --apply] [--i-have-authorization] [--actor <uuid>] [--snapshot <file>]
// Benefit lists rewritten by "--alinhar-beneficios" are NOT put back (they say what the page says).

"use strict";
const fs = require("fs");
const L = require("./lib");
const C = require("./config");

const args = L.parseArgs();
const { url, mode } = L.resolveMode(args, { name: "2-desfazer" });
const NEW = C.PRODUCTS.filter((p) => p.is_new).map((p) => p.slug);

async function main() {
  const sql = L.connect(url);
  try {
    const result = await L.runTx(sql, mode, async (tx) => {
      const bad = [];
      const [{ source }] = await tx`SELECT catalog_source() AS source`;
      if (source !== "produtos") bad.push("the store already reads the turmas");
      const [{ r: has }] = await tx`SELECT to_regclass('public.commercial_launches') AS r`;
      if (has) {
        const [l] = await tx`SELECT (applied_at IS NOT NULL AND undone_at IS NULL) AS applied FROM commercial_launches WHERE slug = ${C.SLUG}`;
        if (l?.applied) bad.push("the launch is applied — run 3-desfazer.js first");
      }
      const before = await L.publicOffer(tx);
      if (mode === "verificar") return { before, bad, predicted: source === "produtos" ? await L.publicOffer(tx, { as: "turmas" }) : null };
      if (bad.length) throw new Error("cannot switch back:\n  - " + bad.join("\n  - "));

      const [{ r }] = await tx`SELECT catalog_switch_to_turmas(${args.values.actor ?? null}::uuid) AS r`;
      await tx`INSERT INTO site_settings (key, value) VALUES ('storefront_refresh_request', ${"turmas " + new Date().toISOString()})
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
      const after = await L.publicOffer(tx);
      const diffs = L.diffPaths(L.reachable(before, NEW), L.reachable(after, NEW));
      if (diffs.length) throw new Error("THE PUBLIC OFFER WOULD CHANGE — nothing done:\n  - " + diffs.join("\n  - "));
      const snap = args.values.snapshot ? { fingerprint: await L.fingerprint(tx), offer: after } : null;
      return { before, after, bad: [], switched: r, snap };
    });
    console.log(`UNDO OF STEP 2 — back to the turmas (${L.MODE_LABEL[mode]})`);
    L.printOffer(result.before, "public offer before");
    if (result.predicted) {
      const strip = (o) => { const x = L.reachable(o, NEW); delete x.coupons; return x; };
      const d = L.diffPaths(strip(result.before), strip(result.predicted));
      console.log(d.length ? `\n✘ prediction: ${d.length} visible difference(s):\n    ${d.join("\n    ")}` : "\n✔ prediction: read from the turmas the offer is IDENTICAL");
    }
    if (result.after) {
      L.printOffer(result.after, "public offer after");
      console.log(`\n✔ ${JSON.stringify(result.switched)}\n✔ public offer IDENTICAL before and after`);
    }
    if (result.bad.length) { console.log("\nWOULD NOT RUN:\n  - " + result.bad.join("\n  - ")); process.exitCode = 1; }
    if (result.snap) { fs.writeFileSync(args.values.snapshot, JSON.stringify(L.stable(result.snap), null, 1)); console.log(`snapshot → ${args.values.snapshot}`); }
    if (mode === "apply") await sql`NOTIFY pgrst, 'reload schema'`;
  } finally {
    await sql.end();
  }
}

main().catch((e) => { console.error("UNDO OF STEP 2 FAILED — nothing written.\n" + e.message); process.exit(1); });
