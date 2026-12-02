#!/usr/bin/env node
// UNDO of step 1: removes the launch row and the announcement, the benefit drafts, the Revalida
// Plus draft, the 2028.1 draft product and the turma 2028.1 with its module dates, and the
// instalment values step 1 wrote. Refused while the launch is applied (undo step 3 first) and when
// the turma or a new product already has an order, an enrollment, a lead, a ticket or a notice —
// from that point they are history and stay.
// The public offer is read before and after: it must be identical (step 1 never changed it).
//
//   node scripts/lancamento-0512/1-desfazer.js --db <url> [--verificar | --apply] [--i-have-authorization] [--snapshot <file>]

"use strict";
const fs = require("fs");
const L = require("./lib");
const C = require("./config");

const args = L.parseArgs();
const { url, mode } = L.resolveMode(args, { name: "1-desfazer" });
const NEW = C.PRODUCTS.filter((p) => p.is_new).map((p) => p.slug);

async function main() {
  const sql = L.connect(url);
  const log = [];
  try {
    const result = await L.runTx(sql, mode, async (tx) => {
      const [l] = await tx`SELECT payload, (applied_at IS NOT NULL AND undone_at IS NULL) AS applied FROM commercial_launches WHERE slug = ${C.SLUG}`;
      const [cohort] = await tx`SELECT id FROM cohorts WHERE slug = ${C.NEW_COHORT.slug}`;
      const bad = [];
      if (l?.applied) bad.push("the launch is applied — run 3-desfazer.js first");
      if (cohort) {
        const [u] = await tx`
          SELECT (SELECT count(*) FROM orders o WHERE o.cohort_id = ${cohort.id} OR o.product_id IN (SELECT id FROM revalida_products WHERE slug IN ${tx(NEW)})) AS orders,
                 (SELECT count(*) FROM user_cohort_memberships m WHERE m.cohort_id = ${cohort.id} OR m.rollover_to_cohort_id = ${cohort.id}
                     OR m.product_id IN (SELECT id FROM revalida_products WHERE slug IN ${tx(NEW)})) AS members,
                 (SELECT count(*) FROM leads WHERE target_cohort = ${C.NEW_COHORT.slug}) AS leads,
                 (SELECT count(*) FROM announcements WHERE cohort_id = ${cohort.id}) AS notices,
                 (SELECT count(*) FROM support_tickets WHERE cohort_id = ${cohort.id}) AS tickets`;
        for (const [k, v] of Object.entries(u)) if (Number(v) > 0) bad.push(`${v} ${k} already name the turma 2028.1 or a new product`);
      }
      const before = await L.publicOffer(tx);
      if (mode === "verificar") return { before, bad };
      if (bad.length) throw new Error("cannot undo step 1:\n  - " + bad.join("\n  - "));

      await tx`DELETE FROM commercial_launches WHERE slug = ${C.SLUG}`;
      await tx`DELETE FROM site_settings WHERE key = 'storefront_change_expected_at'`;
      for (const surface of C.BENEFIT_SURFACES) {
        const [{ n }] = await tx`SELECT sales_benefits_discard_draft(${surface}) AS n`;
        log.push(`benefit draft "${surface}": ${n} line(s) discarded`);
      }
      const quotes = l?.payload?.prepared?.quotes_inserted ?? [];
      if (quotes.length) {
        await tx`DELETE FROM installment_quotes WHERE installments = ${C.HEADLINE_INSTALLMENTS} AND amount_cents IN ${tx(quotes)}`;
        log.push(`instalment values removed: ${quotes.join(", ")}`);
      }
      const gone = await tx`DELETE FROM revalida_products WHERE slug IN ${tx(NEW)} AND status = 'draft' RETURNING slug`;
      log.push(`draft products removed: ${gone.map((r) => r.slug).join(", ") || "none"}`);
      if (cohort) {
        await tx`DELETE FROM cohort_module_access WHERE cohort_id = ${cohort.id}`;
        await tx`DELETE FROM cohorts WHERE id = ${cohort.id}`;
        log.push(`turma ${C.NEW_COHORT.slug} removed`);
      }
      await tx`INSERT INTO admin_audit_log (actor_user_id, action, target_user_id, details) VALUES (NULL, 'commercial_launch_unprepare', NULL, ${tx.json({ launch: C.SLUG })})`;

      const after = await L.publicOffer(tx);
      const diffs = L.diffPaths(L.reachable(before, NEW), L.reachable(after, NEW));
      if (diffs.length) throw new Error("THE PUBLIC OFFER CHANGED:\n  - " + diffs.join("\n  - "));
      const snap = args.values.snapshot ? { fingerprint: await L.fingerprint(tx), offer: after } : null;
      return { before, after, bad: [], snap };
    });
    console.log(`UNDO OF STEP 1 (${L.MODE_LABEL[mode]})`);
    console.log(log.map((x) => `  · ${x}`).join("\n"));
    if (result.after) { L.printOffer(result.after, "public offer after the undo"); console.log("\n✔ public offer IDENTICAL before and after"); }
    else L.printOffer(result.before, "public offer now");
    if (result.bad.length) { console.log("\nWOULD NOT RUN:\n  - " + result.bad.join("\n  - ")); process.exitCode = 1; }
    if (result.snap) { fs.writeFileSync(args.values.snapshot, JSON.stringify(L.stable(result.snap), null, 1)); console.log(`snapshot → ${args.values.snapshot}`); }
    if (mode === "apply") await sql`NOTIFY pgrst, 'reload schema'`;
  } finally {
    await sql.end();
  }
}

main().catch((e) => { console.error("UNDO OF STEP 1 FAILED — nothing written.\n" + e.message); process.exit(1); });
