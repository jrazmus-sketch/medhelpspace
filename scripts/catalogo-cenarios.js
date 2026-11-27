// The commercial catalog (Revalida Plus, etapa 4 — part 1) played out on a real database inside
// ONE transaction that is ALWAYS rolled back.
//
//   node scripts/catalogo-cenarios.js --db <url>    (default: the local Supabase)
//   node scripts/catalogo-cenarios.js --prod        (read/write inside a rolled-back tx)
//
// It applies schema-patch-catalogo-comercial.sql on top of whatever the database has, creates its
// own turmas, products and campaigns (prefixed zz-), and checks the database functions against her
// commercial plan — and that nothing the storefront reads today has moved.

const fs = require("fs");
const path = require("path");
const postgres = require("postgres");

const args = process.argv.slice(2);
const root = path.join(__dirname, "..");
function dbUrl() {
  const i = args.indexOf("--db");
  if (i >= 0) return args[i + 1];
  if (args.includes("--prod")) {
    const env = fs.readFileSync(path.join(root, "app", ".env.local"), "utf8");
    return env.match(/^DATABASE_URL=(.*)$/m)[1].trim().replace(/^"|"$/g, "");
  }
  return "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
}

class Rollback extends Error {}
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};

(async () => {
  const sql = postgres(dbUrl(), { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      const turmasBefore = await tx`select id, slug, price_cents, sale_price_cents, sale_price_starts_at, sale_price_ends_at, sale_badge_label, is_for_sale, sale_ends_at, display_order, active from cohorts order by id`;
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-catalogo-comercial.sql"), "utf8"));
      const turmasAfter = await tx`select id, slug, price_cents, sale_price_cents, sale_price_starts_at, sale_price_ends_at, sale_badge_label, is_for_sale, sale_ends_at, display_order, active from cohorts order by id`;
      check("1. no turma changed: prices, promotions and sale status exactly as before", JSON.stringify(turmasBefore) === JSON.stringify(turmasAfter));
      const [{ src }] = await tx`select catalog_source() src`;
      check("2. the storefront still reads the turmas (switch is off)", src === "turmas");

      const mirror = await tx`
        select p.slug, p.price_cents pp, c.price_cents cp, p.status, c.is_for_sale, p.sale_ends_at ps, c.sale_ends_at cs, p.display_order pd, coalesce(c.display_order,0) cd
          from revalida_products p join cohorts c on c.id = p.first_cohort_id where p.kind = 'revalida'`;
      check("3. every individual product mirrors its turma (price, sale status, sale end, order)",
        mirror.every((m) => m.pp === m.cp && (m.status === "published") === (m.is_for_sale && m.cp != null) && String(m.ps) === String(m.cs) && m.pd === m.cd),
        `${mirror.length} products`);

      const cohort = async (slug, exam, price, sale) =>
        (await tx`
          insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active, is_for_sale, price_cents)
          values (${slug}, ${slug}, (current_date + ${exam}::int), false, now() - interval '10 days', now() + (${exam} || ' days')::interval, true, ${sale}, ${price})
          returning id`)[0].id;
      const c1 = await cohort("zz-27-2", 300, 229700, true);
      const c2 = await cohort("zz-28-1", 480, 299700, false);
      const pid = async (cid) => (await tx`select id from revalida_products where kind='revalida' and first_cohort_id = ${cid}`)[0].id;
      const p1 = await pid(c1), p2 = await pid(c2);
      const [n1] = await tx`select price_cents, status from revalida_products where id = ${p1}`;
      const [n2] = await tx`select price_cents, status from revalida_products where id = ${p2}`;
      check("4. a new turma's product is mirrored at once (for sale → published, not for sale → draft)",
        n1.price_cents === 229700 && n1.status === "published" && n2.price_cents === 299700 && n2.status === "draft");

      await tx`update cohorts set price_cents = 239700, is_for_sale = false where id = ${c1}`;
      const [n1b] = await tx`select price_cents, status from revalida_products where id = ${p1}`;
      check("5. editing the turma in the Turmas form keeps the product in step (off sale → closed)", n1b.price_cents === 239700 && n1b.status === "closed");
      await tx`update cohorts set price_cents = 229700, is_for_sale = true where id = ${c1}`;

      // A Plus product, prepared as a draft
      const [{ id: plus }] = await tx`
        insert into revalida_products (slug, kind, name, first_cohort_id, second_cohort_id, price_cents, status)
        values ('zz-plus', 'revalida_plus', 'zz Plus', ${c1}, ${c2}, 399700, 'draft') returning id`;
      const sale = async (id, at = null) => (await tx`select product_on_sale(${id}::smallint, coalesce(${at}::timestamptz, now())) s`)[0].s;
      check("6. a draft product is not for sale", (await sale(plus)) === false);
      await tx`update revalida_products set status = 'published' where id = ${plus}`;
      check("7. published: for sale", (await sale(plus)) === true);
      await tx`update revalida_products set sale_starts_at = now() + interval '5 days', sale_ends_at = now() + interval '30 days' where id = ${plus}`;
      check("8. programmed sale start: not for sale before, for sale inside, not after",
        (await sale(plus)) === false && (await sale(plus, new Date(Date.now() + 6 * 864e5))) === true && (await sale(plus, new Date(Date.now() + 31 * 864e5))) === false);
      await tx`update revalida_products set sale_starts_at = null, sale_ends_at = null where id = ${plus}`;
      await tx`update cohorts set active = false where id = ${c2}`;
      check("9. a Plus whose second turma is inactive is not for sale", (await sale(plus)) === false);
      await tx`update cohorts set active = true where id = ${c2}`;
      let refused = false;
      try { await tx.savepoint((sp) => sp`update revalida_products set price_cents = null where id = ${plus}`); } catch { refused = true; }
      check("10. a published product can never be left without a price", refused);

      // Ano Novo: 30% on 2027.2, 2028.1 and the Plus — her figures
      await tx`update revalida_products set status = 'published' where id = ${p2}`;
      const start = new Date(Date.now() + 2 * 864e5), end = new Date(Date.now() + 12 * 864e5);
      const [{ id: camp }] = await tx`
        insert into revalida_campaigns (name, badge_label, discount_label, starts_at, ends_at, status)
        values ('zz Ano Novo', 'ANO NOVO', '{percentual}% de desconto', ${start}, ${end}, 'draft') returning id`;
      await tx`insert into revalida_campaign_products (campaign_id, product_id, promo_price_cents) values
        (${camp}, ${p1}, 160790), (${camp}, ${p2}, 209790), (${camp}, ${plus}, 279790)`;
      const offer = async (id, at = null) => (await tx`select * from product_offer(${id}::smallint, coalesce(${at}::timestamptz, now()))`)[0];
      const mid = new Date(Date.now() + 5 * 864e5), late = new Date(Date.now() + 13 * 864e5);
      let o = await offer(p1, mid);
      check("11. a draft campaign changes no price, even inside its dates", o.price_cents === 229700 && o.campaign_id === null);
      await tx`update revalida_campaigns set status = 'published' where id = ${camp}`;
      o = await offer(p1);
      check("12. published but not started: regular price", o.price_cents === 229700 && o.campaign_id === null);
      const [a, b, c] = [await offer(p1, mid), await offer(p2, mid), await offer(plus, mid)];
      check("13. inside the window: R$ 1.607,90 / R$ 2.097,90 / R$ 2.797,90, regular prices kept for the struck figure",
        a.price_cents === 160790 && a.regular_cents === 229700 && b.price_cents === 209790 && b.regular_cents === 299700 && c.price_cents === 279790 && c.regular_cents === 399700 && a.campaign_id === camp);
      o = await offer(p1, late);
      check("14. after the end: back to the regular price by itself", o.price_cents === 229700 && o.campaign_id === null);
      await tx`update revalida_campaigns set status = 'ended', ended_at = now() where id = ${camp}`;
      o = await offer(p1, mid);
      check("15. ended by hand: regular price at once", o.price_cents === 229700 && o.campaign_id === null);
      await tx`update revalida_campaigns set status = 'published', ended_at = null where id = ${camp}`;

      // A permanent change of the regular price, programmed (2027.1: R$ 2.997 → R$ 1.997)
      const c3 = await cohort("zz-27-1", 120, 299700, true);
      const p3 = await pid(c3);
      await tx`update revalida_products set next_price_cents = 199700, next_price_at = ${start} where id = ${p3}`;
      const before = await offer(p3), after = await offer(p3, mid);
      check("16. programmed permanent price: R$ 2.997,00 until its date, R$ 1.997,00 from then on, with no campaign",
        before.price_cents === 299700 && after.price_cents === 199700 && after.regular_cents === 199700 && after.campaign_id === null);

      // A campaign price that is not below the regular price is ignored
      await tx`insert into revalida_campaign_products (campaign_id, product_id, promo_price_cents) values (${camp}, ${p3}, 209790)`;
      o = await offer(p3, mid);
      check("17. a campaign price not below the regular price is ignored (R$ 2.097,90 vs the new R$ 1.997,00)", o.price_cents === 199700 && o.campaign_id === null);

      // Two campaigns at once → the lower price
      const [{ id: camp2 }] = await tx`
        insert into revalida_campaigns (name, starts_at, ends_at, status) values ('zz Outra', ${start}, ${end}, 'published') returning id`;
      await tx`insert into revalida_campaign_products (campaign_id, product_id, promo_price_cents) values (${camp2}, ${p1}, 150000)`;
      o = await offer(p1, mid);
      check("18. two campaigns at once: the lower price wins", o.price_cents === 150000 && o.campaign_id === camp2);

      // After the switch, the Turmas form no longer drives the product
      await tx`update site_settings set value = 'produtos' where key = 'catalog_source'`;
      await tx`update cohorts set price_cents = 111100 where id = ${c1}`;
      const [n1c] = await tx`select price_cents from revalida_products where id = ${p1}`;
      check("19. after the switch a turma edit no longer changes the product's price", n1c.price_cents === 229700);
      await tx`update site_settings set value = 'turmas' where key = 'catalog_source'`;

      // Deleting a campaign leaves products and orders alone
      await tx`delete from revalida_campaigns where id in (${camp}, ${camp2})`;
      const [{ n }] = await tx`select count(*)::int n from revalida_products where id in (${p1}, ${p2}, ${plus}, ${p3})`;
      check("20. deleting a campaign removes only the campaign", n === 4);

      const real = await tx`select id, slug, price_cents, is_for_sale from cohorts where slug not like 'zz-%' order by id`;
      check("21. real turmas untouched by all of this",
        JSON.stringify(real.map((r) => [r.id, r.price_cents, r.is_for_sale])) === JSON.stringify(turmasBefore.map((r) => [r.id, r.price_cents, r.is_for_sale])));

      console.log("\nReal products after the patch (what the catalog would hold):");
      for (const p of await tx`select p.slug, p.kind, p.status, p.price_cents from revalida_products p where p.slug not like 'zz-%' order by p.id`)
        console.log(`  ${p.slug} (${p.kind}): ${p.status}, ${p.price_cents == null ? "sem preço" : "R$ " + (p.price_cents / 100).toFixed(2)}`);

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) { console.error("ERROR:", e.message); process.exitCode = 1; }
  } finally {
    await sql.end();
  }
  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} scenarios passed — everything rolled back.`);
  if (pass !== results.length) process.exitCode = 1;
})();
