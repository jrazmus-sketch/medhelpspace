#!/usr/bin/env node
// STEP 2 of the launch of 05/12/2026 — the store starts reading the PRODUCT CATALOG, at today's
// prices, with nothing visible changing (catalog_switch_to_products, built and rehearsed in etapa 4).
//
// After the switch the pages read PRODUCT fields and the published benefit lists (sales_benefits)
// instead of the turmas and the pages' own lists. So before switching this script checks that
// nothing prepared for the launch can leak:
//   · the two products on sale are PRISTINE (see PRISTINE below — every one of those fields changes
//     only in step 3);
//   · the published benefit lists say exactly what the pages show today (the page's own list with
//     the site texts). A difference stops the step; --alinhar-beneficios rewrites the published
//     lists to today's wording (drafts untouched) in the same transaction.
// and it reads the public offer before and after INSIDE the transaction: any difference in what a
// visitor can see or buy (cards, prices, benefits, texts, funnels, coupons, checkout) aborts.
//
//   node scripts/lancamento-0512/2-trocar-para-catalogo.js --db <url> --verificar   read-only: report + prediction
//   node scripts/lancamento-0512/2-trocar-para-catalogo.js --db <url>               dry run (LOCAL only)
//   node scripts/lancamento-0512/2-trocar-para-catalogo.js --db <url> --apply       commits
//   production: --i-have-authorization. Optional: --actor <admin user uuid>, --alinhar-beneficios, --snapshot <file>
// Undo: 2-desfazer.js (clean until the launch is applied).
//
// The cached public pages (/, /revalida, /loja) are not rebuilt by this script: they show the same
// content either way and rebuild by themselves within the hour (and at once through
// /api/cron/storefront-refresh). The request token written here makes the first visitor do it.

"use strict";
const fs = require("fs");
const L = require("./lib");
const C = require("./config");

const args = L.parseArgs();
const { url, mode } = L.resolveMode(args, { name: "2-trocar-para-catalogo" });
const NEW = C.PRODUCTS.filter((p) => p.is_new).map((p) => p.slug);
const OLD = C.PRODUCTS.filter((p) => !p.is_new);

// Product fields the pages read once the store is the catalog. On the two products sold today they
// must still hold these values after steps 1 and 2 — their launch values are written by step 3.
const PRISTINE = {
  price_headline: "avista", installment_override_cents: null, pay_headline_text: null, pay_below_text: null, pay_total_text: null,
  tagline: null, description: null, access_text: null, d60_text: null, price_note: null, cta_text: null,
  next_price_cents: null, next_price_at: null, sale_starts_at: null,
};

async function checks(tx) {
  const problems = [];
  const notes = [];
  const [{ source }] = await tx`SELECT catalog_source() AS source`;
  if (source === "produtos") { problems.push("the store already reads the catalog"); return { problems, notes, report: [], fix: [] }; }

  const report = await tx`SELECT * FROM catalog_cutover_report()`;
  for (const r of report.filter((x) => x.kind === "blocker")) problems.push(`cutover blocker ${r.code}: ${r.detail}`);
  for (const r of report.filter((x) => x.code === "SALE_TO_MIGRATE")) {
    problems.push(`a turma promotion is still in force or programmed (${r.detail}) — the launch plan has NO campaign; wait for it to end or remove it in Turmas`);
  }

  const rows = await tx`SELECT * FROM revalida_products WHERE slug IN ${tx(OLD.map((p) => p.slug))}`;
  for (const p of OLD) {
    const row = rows.find((r) => r.slug === p.slug);
    if (!row) { problems.push(`product ${p.slug} missing`); continue; }
    if (row.status !== "published" || row.price_cents !== p.before_cents) problems.push(`${p.slug}: ${row.status} at ${row.price_cents}, expected published at ${p.before_cents}`);
    for (const [k, v] of Object.entries(PRISTINE)) {
      if (!(k in row)) { problems.push(`${p.slug}: column ${k} missing (step 0)`); continue; }
      if (L.iso(row[k]) !== v) problems.push(`${p.slug}.${k} = ${JSON.stringify(L.iso(row[k]))} — must be ${JSON.stringify(v)} until the launch (it would show on the store after the switch)`);
    }
  }
  notes.push(`pristine fields checked on ${OLD.map((p) => p.slug).join(" and ")}: ${Object.keys(PRISTINE).join(", ")}`);

  // The published benefit lists against what the pages show today.
  const lists = L.pageLists();
  const content = Object.fromEntries((await tx`SELECT key, value FROM site_content WHERE key LIKE 'pricing.included.%' OR key LIKE 'loja.included.%'`).map((r) => [r.key, r.value]));
  const today = {
    sales: lists.sales.map((it) => content[`pricing.included.${it.key}`] ?? it.text),
    store: lists.store.map((it) => content[`loja.included.${it.key}`] ?? it.text),
    store_60d: lists.store60d,
  };
  const published = await tx`SELECT surface, text, kind, product_id, visible FROM sales_benefits WHERE stage = 'published' ORDER BY surface, position, id`;
  const fix = [];
  for (const [surface, want] of Object.entries(today)) {
    const have = published.filter((r) => r.surface === surface);
    const plain = have.every((r) => r.kind == null && r.product_id == null && r.visible);
    const equal = plain && JSON.stringify(have.map((r) => r.text)) === JSON.stringify(want);
    // The 60D panel shows the site text of each position when it exists; only the NUMBER of lines must match then.
    const sixty = surface === "store_60d" && plain && have.length === want.length;
    if (equal || sixty) { notes.push(`published list "${surface}": ${have.length} lines = the page today`); continue; }
    fix.push({ surface, want });
    const firstDiff = want.findIndex((t, i) => have[i]?.text !== t);
    const msg = `published list "${surface}" differs from the page today (${have.length} vs ${want.length} lines; first difference at line ${firstDiff + 1}: published "${have[firstDiff]?.text ?? "—"}" × page "${want[firstDiff] ?? "—"}")`;
    if (args.flags.has("alinhar-beneficios")) notes.push(`${msg} — WILL BE ALIGNED to the page`);
    else problems.push(`${msg} — pass --alinhar-beneficios to rewrite the published list to today's wording`);
  }
  return { problems, notes, report, fix };
}

async function main() {
  const notices = [];
  const sql = L.connect(url, notices);
  try {
    const result = await L.runTx(sql, mode, async (tx) => {
      const c = await checks(tx);
      const before = await L.publicOffer(tx);

      if (mode === "verificar") {
        // What the catalog reader would give right now, without switching (benefit fix not simulated).
        const predicted = await L.publicOffer(tx, { as: "produtos" });
        return { c, before, predicted };
      }
      if (c.problems.length) throw new Error("cannot switch:\n  - " + c.problems.join("\n  - "));

      for (const f of c.fix) {
        await tx`DELETE FROM sales_benefits WHERE surface = ${f.surface} AND stage = 'published'`;
        for (const [i, text] of f.want.entries()) await tx`INSERT INTO sales_benefits (surface, stage, text, position) VALUES (${f.surface}, 'published', ${text}, ${i + 1})`;
      }
      const [{ r: switched }] = await tx`SELECT catalog_switch_to_products(${args.values.actor ?? null}::uuid) AS r`;
      await tx`INSERT INTO site_settings (key, value) VALUES ('storefront_refresh_request', ${"catalogo " + new Date().toISOString()})
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;

      const after = await L.publicOffer(tx);
      const diffs = L.diffPaths(L.reachable(before, NEW), L.reachable(after, NEW));
      if (diffs.length) throw new Error("THE PUBLIC OFFER WOULD CHANGE — switch undone:\n  - " + diffs.join("\n  - "));
      for (const slug of NEW) if (after.checkout[slug] != null) throw new Error(`the checkout would accept ${slug} — switch undone`);
      const snap = args.values.snapshot ? { fingerprint: await L.fingerprint(tx), offer: after } : null;
      return { c, before, after, switched, snap };
    });

    const { c } = result;
    console.log(`STEP 2 — switch the store to the product catalog (${L.MODE_LABEL[mode]})`);
    console.log("catalog_cutover_report():");
    for (const r of c.report) console.log(`  ${r.kind.padEnd(8)} ${r.code}: ${r.detail}`);
    if (c.report.length === 0) console.log("  (no row)");
    for (const n of c.notes) console.log(`  · ${n}`);
    L.printOffer(result.before, mode === "verificar" ? "public offer now (turmas)" : "public offer BEFORE the switch");
    if (result.predicted) {
      L.printOffer(result.predicted, "PREDICTION — the same instant read from the catalog");
      const d = L.diffPaths(strip(result.before), strip(result.predicted));
      console.log(d.length ? `\n✘ prediction: ${d.length} visible difference(s):\n    ${d.join("\n    ")}` : "\n✔ prediction: cards, benefits, texts, funnels and checkout IDENTICAL (coupon list prices are a database function: checked by the switch itself)");
    }
    if (result.after) {
      L.printOffer(result.after, "public offer AFTER the switch");
      console.log(`\n✔ switched: ${JSON.stringify(result.switched)}`);
      console.log("✔ public offer IDENTICAL before and after (cards, prices, benefits, texts, funnels, coupons with their list prices and previews, e-mails, checkout)");
      console.log(`✔ still refused by the checkout: ${NEW.join(", ")}`);
    }
    if (c.problems.length) { console.log("\nWOULD NOT RUN:\n  - " + c.problems.join("\n  - ")); process.exitCode = 1; }
    else if (mode === "verificar") console.log("\n✔ nothing stops the switch");
    if (result.snap) { fs.writeFileSync(args.values.snapshot, JSON.stringify(L.stable(result.snap), null, 1)); console.log(`snapshot → ${args.values.snapshot}`); }
    if (mode === "apply") await sql`NOTIFY pgrst, 'reload schema'`;
  } finally {
    await sql.end();
  }
}

/** For the prediction: everything but the coupon part (not computed without the real switch). */
function strip(o) {
  const r = L.reachable(o, NEW);
  delete r.coupons;
  return r;
}

main().catch((e) => { console.error("STEP 2 FAILED — nothing written.\n" + e.message); process.exit(1); });
