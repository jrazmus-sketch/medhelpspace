#!/usr/bin/env node
// REHEARSAL ONLY — brings the LOCAL database to the commercial state PRODUCTION is in before the
// launch of 05/12/2026 (01–04/12: Black Friday over, store reading the turmas, two products at
// R$ 2.997 / R$ 3.997, no turma 2028.1, no Revalida Plus, coupons / e-mail texts / section texts as
// read from production), so steps 0 → 3 can be rehearsed from where production really starts.
//
//   node scripts/lancamento-0512/0-local-estado-producao.js            (applies)
//   node scripts/lancamento-0512/0-local-estado-producao.js --dry      (runs and rolls back)
//
// It REFUSES any database that is not on this machine — there is no flag to lift that.
//
// Sources (read-only production snapshots of 30/11/2026, in parsed/karina-2026-11-29/lancamento-0512/):
//   prod-read-2026-11-30.json   products, settings, pricing.* texts, faq.4.a
//   prod-loja-keys.txt          loja.* texts (first 140 characters of each)
//   cupons/prod-read.json       coupons, funnel settings, the 35 e-mail templates
// What the snapshots do NOT hold is listed at the end of the run (and in the README): the turmas'
// own columns and the published benefit lists are rebuilt by rule, not read.

"use strict";
const fs = require("fs");
const path = require("path");
const L = require("./lib");
const C = require("./config");

const DB = "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const DRY = process.argv.includes("--dry");
const SNAP = path.join(L.ROOT, "parsed", "karina-2026-11-29", "lancamento-0512");
const BF_END = "2026-12-01T03:00:00.000Z"; // Black Friday's own end (01/12 00h00 Brasília)

const sqlFile = (f) => fs.readFileSync(path.join(L.ROOT, f), "utf8");

async function main() {
  if (!L.isLocal(DB)) throw new Error("local only");
  const prod = JSON.parse(fs.readFileSync(path.join(SNAP, "prod-read-2026-11-30.json"), "utf8"));
  const prodCoupons = JSON.parse(fs.readFileSync(path.join(SNAP, "cupons", "prod-read.json"), "utf8"));
  const lojaKeys = fs.readFileSync(path.join(SNAP, "prod-loja-keys.txt"), "utf8").split(/\r?\n/).filter(Boolean)
    .map((l) => { const i = l.indexOf(" => "); return [l.slice(0, i), l.slice(i + 4)]; });

  const notices = [];
  const sql = L.connect(DB, notices);
  const log = [];
  const unknown = [];
  try {
    const offer = await L.runTx(sql, DRY ? "dry" : "apply", async (tx) => {
      const reg = async (t) => (await tx`SELECT to_regclass(${"public." + t}) AS r`)[0].r != null;

      // 1. Undo whatever a previous rehearsal or the preview left applied.
      if (await reg("commercial_launches")) {
        const [l] = await tx`SELECT (applied_at IS NOT NULL AND undone_at IS NULL) AS applied FROM commercial_launches WHERE slug = ${C.SLUG}`;
        if (l?.applied) { await tx`SELECT launch_0512_undo(true, 'reset local')`; log.push("launch undone"); }
      }
      if (await reg("coupons_bk_lancamento_20261205")) {
        await tx.unsafe(sqlFile("schema-patch-cupons-lancamento-2026-12-05-rollback.sql"));
        log.push("coupon patch rolled back (it had been applied by hand for the preview)");
      }
      if ((await tx`SELECT catalog_source() AS s`)[0].s === "produtos") {
        await tx`SELECT catalog_switch_to_turmas(NULL)`;
        log.push("store switched back to the turmas");
      }
      if (await reg("commercial_launches")) {
        await tx.unsafe(sqlFile("schema-patch-lancamento-0512-rollback.sql"));
        log.push("schema-patch-lancamento-0512 rolled back (step 0 will install it again)");
      }
      await tx`DELETE FROM site_settings WHERE key IN ('storefront_change_expected_at', 'storefront_refresh_request', 'storefront_refresh_done')`;

      // 2. No turma 2028.1, no Revalida Plus.
      const newSlugs = C.PRODUCTS.filter((p) => p.is_new).map((p) => p.slug);
      const [{ n: used }] = await tx`
        SELECT (SELECT count(*) FROM orders o JOIN revalida_products p ON p.id = o.product_id WHERE p.slug IN ${tx(newSlugs)})
             + (SELECT count(*) FROM user_cohort_memberships m JOIN cohorts c ON c.id IN (m.cohort_id, m.rollover_to_cohort_id) WHERE c.slug = ${C.NEW_COHORT.slug}) AS n`;
      if (Number(used) > 0) throw new Error("the local turma 2028.1 / new products have orders or enrollments — clean them by hand first");
      await tx`DELETE FROM revalida_campaign_products WHERE product_id IN (SELECT id FROM revalida_products WHERE slug IN ${tx(newSlugs)})`;
      const delP = await tx`DELETE FROM revalida_products WHERE slug IN ${tx(newSlugs)} RETURNING slug`;
      await tx`DELETE FROM cohort_module_access WHERE cohort_id IN (SELECT id FROM cohorts WHERE slug = ${C.NEW_COHORT.slug})`;
      const delC = await tx`DELETE FROM cohorts WHERE slug = ${C.NEW_COHORT.slug} RETURNING slug`;
      log.push(`removed products: ${delP.map((r) => r.slug).join(", ") || "none"}; turmas: ${delC.map((r) => r.slug).join(", ") || "none"}`);
      const camp = await tx`DELETE FROM revalida_campaigns RETURNING id`;
      if (camp.length) log.push(`removed ${camp.length} campaign(s) (production has none)`);

      // 3. The technical patch of the instalment headline: uninstalled, so step 0 is rehearsed whole.
      const [{ has }] = await tx`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'revalida_products' AND column_name = 'price_headline') AS has`;
      if (has) { await tx.unsafe(sqlFile("schema-patch-catalogo-parcelamento-rollback.sql")); log.push("schema-patch-catalogo-parcelamento rolled back (step 0 will install it again)"); }

      // 4. The two turmas on sale and their products, as production (Black Friday over).
      const [{ now }] = await tx`SELECT clock_timestamp() AS now`;
      const bfEnd = now.toISOString() >= BF_END ? BF_END : new Date(now.getTime() - 3600 * 1000).toISOString();
      if (bfEnd !== BF_END) log.push(`!! the clock is before ${BF_END}: Black Friday's end was moved to ${bfEnd} on LOCAL so the state is the one of 01–04/12`);
      for (const p of prod.products.filter((x) => ["revalida-2027-1", "revalida-20272"].includes(x.slug))) {
        await tx`UPDATE cohorts SET active = true, is_for_sale = true, price_cents = ${p.price_cents}, display_order = ${p.display_order},
                        sale_ends_at = NULL, sale_price_ends_at = CASE WHEN sale_price_cents IS NULL THEN sale_price_ends_at ELSE ${bfEnd}::timestamptz END
                  WHERE slug = ${p.slug}`;
        await tx`UPDATE revalida_products SET price_cents = ${p.price_cents}, status = ${p.status}, next_price_cents = NULL, next_price_at = NULL,
                        sale_starts_at = NULL, sale_ends_at = NULL, display_order = ${p.display_order}, show_struck_price = ${p.show_struck_price},
                        show_discount_percent = ${p.show_discount_percent}, tagline = ${p.tagline}, description = NULL, access_text = NULL, d60_text = NULL,
                        price_note = NULL, cta_text = NULL
                  WHERE slug = ${p.slug}`;
      }
      log.push("2027.1 and 2027.2: turma and product at 299700 / 399700, published, nothing programmed, no product text");
      unknown.push("cohorts (2027.1, 2027.2): dates, access window, promotional columns and funnel_when_label were NOT in the snapshot — LOCAL's own values are kept");

      // 5. Coupons, funnel settings, e-mail templates — as read from production.
      const coupons = prodCoupons.coupons.map(({ redemptions_rows, amb_id, amb_code, amb_status, amb_ends, id, created_by, ...c }) => c);
      for (const c of coupons) {
        const [row] = await tx`SELECT id FROM coupons WHERE upper(code) = upper(${c.code})`;
        if (row) await tx`UPDATE coupons SET ${tx(c)} WHERE id = ${row.id}`;
        else await tx`INSERT INTO coupons ${tx(c)}`;
      }
      const extra = await tx`UPDATE coupons SET active = false WHERE upper(code) NOT IN ${tx(coupons.map((c) => c.code.toUpperCase()))} AND active RETURNING code`;
      const localOnly = await tx`SELECT code FROM coupons WHERE upper(code) NOT IN ${tx(coupons.map((c) => c.code.toUpperCase()))}`;
      log.push(`coupons: ${coupons.length} as production (active: ${coupons.filter((c) => c.active).map((c) => c.code).join(", ")})` +
        (localOnly.length ? `; ${localOnly.length} coupon(s) that exist only on LOCAL kept inactive (${localOnly.map((r) => r.code).join(", ")}${extra.length ? " — deactivated now" : ""})` : ""));

      for (const s of prodCoupons.settings.filter((x) => x.key.startsWith("funnel_") || x.key === "default_cohort_slug")) {
        await tx`INSERT INTO site_settings (key, value) VALUES (${s.key}, ${s.value}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
      }
      const keep = prodCoupons.settings.map((s) => s.key);
      await tx`DELETE FROM site_settings WHERE key LIKE 'funnel\_%' AND key NOT IN ${tx(keep)}`;
      log.push(`funnel settings as production: ${prodCoupons.settings.filter((s) => s.key.startsWith("funnel_")).map((s) => `${s.key}=${s.value}`).join(", ")}`);

      const templates = prodCoupons.templates.map(({ id, ...t }) => t);
      for (const t of templates) {
        const row = { ...t, variables: tx.json(t.variables) };
        const [has] = await tx`SELECT 1 FROM email_templates WHERE kind = ${t.kind}`;
        if (has) await tx`UPDATE email_templates SET ${tx(row)} WHERE kind = ${t.kind}`;
        else await tx`INSERT INTO email_templates ${tx(row)}`;
      }
      const tExtra = await tx`DELETE FROM email_templates WHERE kind NOT IN ${tx(templates.map((t) => t.kind))} RETURNING kind`;
      log.push(`e-mail templates: ${templates.length} as production${tExtra.length ? `; removed LOCAL-only: ${tExtra.map((r) => r.kind).join(", ")}` : ""}`);

      // 6. Section texts (pricing.*, loja.*, faq.4.a) as production.
      const texts = new Map(prod.faq.map((r) => [r.key, r.v]));
      for (const [k, v] of lojaKeys) {
        if (v.length >= 140) { unknown.push(`site_content ${k}: the snapshot holds only its first 140 characters — LOCAL's value kept`); continue; }
        texts.set(k, v);
      }
      for (const [k, v] of texts) {
        await tx`INSERT INTO site_content (key, value) VALUES (${k}, ${v}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value WHERE site_content.value IS DISTINCT FROM EXCLUDED.value`;
      }
      const known = [...texts.keys(), ...lojaKeys.map(([k]) => k)];
      const gone = await tx`DELETE FROM site_content WHERE (key LIKE 'pricing.%' OR key LIKE 'loja.%') AND key NOT IN ${tx(known)} RETURNING key`;
      log.push(`site_content: ${texts.size} pricing.* / loja.* / faq.4.a rows as production${gone.length ? `; removed LOCAL-only rows: ${gone.map((r) => r.key).join(", ")}` : ""}`);

      // 7. Published benefit lists: what schema-patch-sales-benefits.sql seeded on production
      //    (the page's own list with the site_content text where a row exists; the 60D panel from
      //    the code). No draft.
      await tx`DELETE FROM sales_benefits`;
      const lists = L.pageLists();
      const content = Object.fromEntries((await tx`SELECT key, value FROM site_content WHERE key LIKE 'pricing.included.%' OR key LIKE 'loja.included.%'`).map((r) => [r.key, r.value]));
      const seed = [
        ...lists.sales.map((it, i) => ["sales", i + 1, content[`pricing.included.${it.key}`]?.trim() || it.text]),
        ...lists.store.map((it, i) => ["store", i + 1, content[`loja.included.${it.key}`]?.trim() || it.text]),
        ...lists.store60d.map((t, i) => ["store_60d", i + 1, t]),
      ];
      for (const [surface, position, text] of seed) await tx`INSERT INTO sales_benefits (surface, stage, text, position) VALUES (${surface}, 'published', ${text}, ${position})`;
      log.push(`sales_benefits: ${seed.length} published lines rebuilt by the seed rule, no draft`);
      unknown.push("sales_benefits (published lists): NOT in the snapshot — rebuilt as the 29/11 seed would have written them from production's texts; step 2 compares them with what the page shows and refuses on a difference");

      return await L.publicOffer(tx);
    });
    console.log(log.map((l) => `  · ${l}`).join("\n"));
    if (notices.length) console.log(notices.map((n) => `  NOTICE: ${n}`).join("\n"));
    L.printOffer(offer, "LOCAL now mimics production before the launch");
    console.log("\nNot read from production (assumptions of this rehearsal):");
    for (const u of unknown) console.log(`  ? ${u}`);
    console.log(DRY ? "\nDRY RUN — rolled back." : "\nApplied to LOCAL.");
    if (!DRY) await sql`NOTIFY pgrst, 'reload schema'`;
  } finally {
    await sql.end();
  }
}

main().catch((e) => { console.error("FAILED —", e.message); process.exit(1); });
