#!/usr/bin/env node
// REHEARSAL ONLY (LOCAL): what the launch operation does when things are NOT as expected. Needs
// steps 0–2 applied and the launch not applied. Every scenario ends with the database exactly as it
// started (state fingerprint compared), except the last two, which commit a forced launch and undo it.
//
//   node scripts/lancamento-0512/ensaio-falhas.js

"use strict";
const L = require("./lib");
const DB = "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
if (!L.isLocal(DB)) process.exit(2);

let pass = 0, fail = 0;
const ok = (cond, label, extra = "") => { cond ? pass++ : fail++; console.log(`${cond ? "✔" : "✘"} ${label}${extra ? ` — ${extra}` : ""}`); };

/** In a transaction that is always rolled back: tamper, call the launch, expect `pattern`, and check nothing else moved. */
async function refused(sql, label, tamper, pattern, force = true) {
  try {
    await sql.begin(async (tx) => {
      await tamper(tx);
      const before = await L.fingerprint(tx);
      let msg = "(no error)";
      try { await tx.savepoint((sp) => sp`SELECT launch_0512_apply(${force}, 'ensaio')`); } catch (e) { msg = e.message.split("\n")[0]; }
      const after = await L.fingerprint(tx);
      ok(pattern.test(msg) && L.same(before, after), label, `${msg.slice(0, 150)} · state untouched: ${L.same(before, after)}`);
      throw new L.Rollback();
    });
  } catch (e) { if (!(e instanceof L.Rollback)) throw e; }
}

async function main() {
  const sql = L.connect(DB);
  const other = L.connect(DB);
  try {
    let start;
    await sql.begin("read only", async (tx) => { start = await L.fingerprint(tx); });

    await refused(sql, "1. before the instant, without force: refused", async () => {}, /LAUNCH_TOO_EARLY/, false);
    await refused(sql, "2. store still on the turmas: refused", (tx) => tx`UPDATE site_settings SET value = 'turmas' WHERE key = 'catalog_source'`, /LAUNCH_PRECONDITION.*turmas/);
    await refused(sql, "3. a product on sale is not at its expected price: refused", (tx) => tx`UPDATE revalida_products SET price_cents = 279700 WHERE slug = 'revalida-2027-1'`, /LAUNCH_PRECONDITION.*revalida-2027-1 is not as expected/);
    await refused(sql, "4. a campaign is published and not over: refused", async (tx) => {
      const [c] = await tx`INSERT INTO revalida_campaigns (name, starts_at, ends_at, status) VALUES ('Teste', now() - interval '1 day', now() + interval '10 days', 'published') RETURNING id`;
      await tx`INSERT INTO revalida_campaign_products (campaign_id, product_id, promo_price_cents) SELECT ${c.id}, id, 100000 FROM revalida_products WHERE slug = 'revalida-2027-1'`;
    }, /LAUNCH_PRECONDITION.*campaign "Teste"/);
    await refused(sql, "5. a new product was published early: refused", (tx) => tx`UPDATE revalida_products SET status = 'published' WHERE slug = 'revalida-2028-1'`, /LAUNCH_PRECONDITION/);
    await refused(sql, "6. FLASH5 is not as audited (coupon patch's own guard): refused", (tx) => tx`UPDATE coupons SET discount_value = 10 WHERE code = 'FLASH5'`, /FLASH5 is not as audited/);
    await refused(sql, "7. a funnel setting changed since the audit: refused", (tx) => tx`UPDATE site_settings SET value = 'REVALIDA10' WHERE key = 'funnel_welcome_coupon_code'`, /changed since the audit/);
    await refused(sql, "8. an e-mail template outside the audited list shows a coupon: refused", (tx) => tx`UPDATE email_templates SET body_html = body_html || '<p>Use o cupom XPTO</p>' WHERE kind = 'lead-d0'`, /mentions a coupon and is not covered/);
    await refused(sql, "9. the coupon patch was applied by hand before (backup tables exist): refused", (tx) => tx`CREATE TABLE coupons_bk_lancamento_20261205 AS SELECT * FROM coupons`, /LAUNCH_PRECONDITION.*backup tables/);
    await refused(sql, "10. no stored instalment value for a launch price: refused", (tx) => tx`DELETE FROM installment_quotes WHERE amount_cents = 299700`, /LAUNCH_PRECONDITION.*no instalment value/);
    // A POST-condition: everything was applied inside the call and is undone by the exception.
    await refused(sql, "11. POST-condition fails (stored instalment ≠ the approved one): everything undone", (tx) => tx`UPDATE installment_quotes SET installment_cents = 19999 WHERE amount_cents = 189700`, /LAUNCH_POSTCONDITION_FAILED.*instalment value stored/);
    await refused(sql, "12. POST-condition fails (FLASH5 has an end date in the past — the patch's guard does not look at it): everything undone", (tx) => tx`UPDATE coupons SET expires_at = now() - interval '1 day' WHERE code = 'FLASH5'`, /LAUNCH_POSTCONDITION_FAILED.*FLASH5: 5 %/);
    await refused(sql, "13. POST-condition fails (the turma 2028.1 carries a month in its \"quando\" text): everything undone", (tx) => tx`UPDATE cohorts SET funnel_when_label = 'abril de 2028' WHERE slug = 'revalida-2028-1'`, /LAUNCH_POSTCONDITION_FAILED.*names no month/);

    // 14. A lock held by someone else: fails after 3 s with nothing applied.
    {
      let release; const held = new Promise((r) => { release = r; });
      const holder = other.begin(async (tx) => { await tx`SELECT 1 FROM coupons WHERE code = 'VOLTA10' FOR UPDATE`; await held; }).catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
      const t0 = Date.now(); let msg = "(no error)";
      try { await sql`SELECT launch_0512_apply(true, 'ensaio')`; } catch (e) { msg = e.message.split("\n")[0]; }
      const waited = Date.now() - t0;
      release(); await holder;
      let now; await sql.begin("read only", async (tx) => { now = await L.fingerprint(tx); });
      ok(/lock timeout/i.test(msg) && waited < 4500 && L.same(start, now), "14. a row locked by another session: gives up after 3 s, nothing applied", `${msg} · ${waited} ms`);
    }

    // 15. Two callers at the same instant (manual + scheduler): one applies, the other finds it done.
    {
      const [a, b] = await Promise.all([sql`SELECT launch_0512_apply(true, 'manual') AS r`, other`SELECT launch_0512_apply(true, 'pg_cron') AS r`]);
      const s = [a[0].r.status, b[0].r.status].sort().join(" + ");
      ok(s === "already_applied + applied", "15. two simultaneous calls: one applies, the other is a no-op", s);
      const [{ n }] = await sql`SELECT count(*)::int AS n FROM launch_0512_check() WHERE NOT ok`;
      ok(n === 0, "16. after it: every post-condition holds", `${n} failing`);
      // 17. Undo refused when a new product has an order since the launch (simulated, rolled back).
      try {
        await sql.begin(async (tx) => {
          await tx`INSERT INTO orders (user_id, cohort_id, product_id, status, amount_cents, base_amount_cents, payment_method)
                   SELECT (SELECT id FROM auth.users LIMIT 1), p.first_cohort_id, p.id, 'pending', 299700, 299700, 'credit_card' FROM revalida_products p WHERE p.slug = 'revalida-plus-2027-2-2028-1'`;
          let msg = "(no error)";
          try { await tx.savepoint((sp) => sp`SELECT launch_0512_undo(false, 'ensaio')`); } catch (e) { msg = e.message.split("\n")[0]; }
          ok(/LAUNCH_HAS_SALES/.test(msg), "17. undo with an order of a new product: refused without --force", msg.slice(0, 120));
          throw new L.Rollback();
        });
      } catch (e) { if (!(e instanceof L.Rollback)) { ok(false, "17. undo with an order of a new product", e.message.split("\n")[0]); } }
      await sql`SELECT launch_0512_undo(false, 'ensaio')`;
      let now; await sql.begin("read only", async (tx) => { now = await L.fingerprint(tx); });
      ok(L.same(start, now), "18. undone: the database is exactly as before the rehearsal");
      if (!L.same(start, now)) L.compareFingerprints(start, now, "state");
    }
    console.log(`\n${pass} passed, ${fail} failed`);
    if (fail) process.exitCode = 1;
  } finally {
    await sql.end(); await other.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
