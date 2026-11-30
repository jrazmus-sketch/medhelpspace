// The commercial catalog (Revalida Plus, etapa 4 — part 1) played out on a real database inside
// ONE transaction that is ALWAYS rolled back.
//
//   node scripts/catalogo-cenarios.js --db <url>    (default: the local Supabase)
//   node scripts/catalogo-cenarios.js --prod        (read/write inside a rolled-back tx)
//
// It applies schema-patch-catalogo-comercial.sql (and, for the coupon scenarios, schema-patch-catalogo-cupons.sql) on top of whatever the database has, creates its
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

      // ── part 3: coupons under the switch (schema-patch-catalogo-cupons.sql) ─────────────────
      const outcome = async (fn) => {
        let out;
        try { await tx.savepoint(async (sp) => { out = JSON.stringify(await fn(sp)); }); }
        catch (e) { out = (String(e.message).match(/COUPON_[A-Z_]+/) || [String(e.message)])[0]; }
        return out;
      };
      const preview = (code, slug, base) => outcome((sp) => sp`select discount_cents, final_amount_cents, is_full_discount from preview_coupon(${code}, ${slug}, ${base}::int)`);
      const realPairs = await tx`
        select k.code, c.slug, c.price_cents,
               case when cohort_sale_price_active(c.slug) then c.sale_price_cents else c.price_cents end as effective
          from coupons k cross join cohorts c
         where c.slug not like 'zz-%' and c.price_cents is not null order by k.id, c.id`;
      const snapshot = async () => {
        const out = [];
        for (const r of realPairs) out.push([r.code, r.slug, await preview(r.code, r.slug, r.effective), await preview(r.code, r.slug, r.price_cents)]);
        return JSON.stringify(out);
      };
      const couponsBefore = await snapshot();
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-catalogo-cupons.sql"), "utf8"));
      check("22. with the switch on 'turmas', every real coupon answers exactly as before on every real turma (at the price in force and at the list price)",
        couponsBefore === await snapshot(), `${realPairs.length} coupon × turma pairs`);

      await tx`insert into coupons (code, discount_type, discount_value, active, combinable_with_offers, applies_to_cohort_slugs) values
               ('ZZDEZ', 'percent', 10, true, false, null), ('ZZCOMB', 'percent', 10, true, true, null), ('ZZTURMA', 'percent', 10, true, true, ${["zz-27-2"]})`;
      await tx`update cohorts set price_cents = 229700, sale_price_cents = null where id = ${c1}`;
      const ok10 = (base) => JSON.stringify([{ discount_cents: Math.floor(base / 10), final_amount_cents: base - Math.floor(base / 10), is_full_discount: false }]);
      const ca = await preview("ZZDEZ", "zz-27-2", 229700);
      await tx`update cohorts set sale_price_cents = 199700, sale_price_starts_at = now() - interval '1 day', sale_price_ends_at = now() + interval '1 day' where id = ${c1}`;
      const cb = await preview("ZZDEZ", "zz-27-2", 199700), cc = await preview("ZZCOMB", "zz-27-2", 199700);
      check("23. 'turmas': a coupon applies at the list price; a non-combinable one is refused while the turma's promotion is on; a combinable one is not",
        ca === ok10(229700) && cb === "COUPON_NOT_COMBINABLE" && cc === ok10(199700), [ca, cb, cc].join(" | "));

      await tx`update site_settings set value = 'produtos' where key = 'catalog_source'`;
      const cd = await preview("ZZDEZ", "zz-27-2", 229700);
      check("24. 'produtos': the list price and the offer come from the PRODUCT — the turma's own promotional price no longer counts", cd === ok10(229700), cd);
      const ce = await preview("ZZDEZ", "zz-27-2", 199700);
      check("25. 'produtos': a base below the product's regular price is an offer price — the non-combinable coupon is refused", ce === "COUPON_NOT_COMBINABLE", ce);
      const [{ id: camp3 }] = await tx`
        insert into revalida_campaigns (name, starts_at, ends_at, status) values ('zz Cupons', now() - interval '1 hour', now() + interval '1 hour', 'published') returning id`;
      await tx`insert into revalida_campaign_products (campaign_id, product_id, promo_price_cents) values (${camp3}, ${p1}, 179700)`;
      const cf = await preview("ZZDEZ", "zz-27-2", 179700), cg = await preview("ZZCOMB", "zz-27-2", 179700);
      check("26. 'produtos': while a campaign runs, the non-combinable coupon is refused and the combinable one applies on the campaign price",
        cf === "COUPON_NOT_COMBINABLE" && cg === ok10(179700), [cf, cg].join(" | "));
      await tx`update revalida_campaigns set status = 'ended' where id = ${camp3}`;
      const ch = await preview("ZZDEZ", "zz-27-2", 229700);
      check("27. 'produtos': the campaign over, the same coupon applies again at the regular price", ch === ok10(229700), ch);

      await tx`update revalida_products set status = 'published' where id = ${plus}`;
      const i1 = await preview("ZZDEZ", "zz-plus", 399700), i2 = await preview("ZZTURMA", "zz-plus", 399700), i3 = await preview("ZZTURMA", "zz-27-2", 229700);
      await tx`update coupons set applies_to_cohort_slugs = ${["zz-27-2", "zz-plus"]} where code = 'ZZTURMA'`;
      const i4 = await preview("ZZTURMA", "zz-plus", 399700);
      check("28. Revalida Plus: a coupon without a list applies; a coupon limited to the turma does NOT reach the Plus until the Plus is added to its list",
        i1 === ok10(399700) && i2 === "COUPON_NOT_VALID_FOR_COHORT" && i3 === ok10(229700) && i4 === ok10(399700), [i1, i2, i3, i4].join(" | "));

      const [{ id: buyer }] = await tx`select id from auth.users order by created_at limit 1`;
      const red = await outcome((sp) => sp`select discount_cents, final_amount_cents from redeem_coupon('ZZDEZ', ${buyer}, 'zz-plus', 399700)`);
      const [{ used, reds }] = await tx`select k.redemptions_used used, (select count(*)::int from coupon_redemptions r where r.coupon_id = k.id) reds from coupons k where k.code = 'ZZDEZ'`;
      check("29. 'produtos': redeeming on a Plus records the redemption and the counter, at the product's price",
        red === JSON.stringify([{ discount_cents: 39970, final_amount_cents: 359730 }]) && used === 1 && reds === 1, `${red} · used ${used} · rows ${reds}`);
      await tx`update site_settings set value = 'turmas' where key = 'catalog_source'`;
      const grant = await tx`select has_function_privilege('anon', 'public.sale_terms_for_slug(text)', 'execute') a, has_function_privilege('authenticated', 'public.sale_terms_for_slug(text)', 'execute') b`;
      check("30. the new helper is not callable from the browser", !grant[0].a && !grant[0].b);

      // ── part 4: the benefit lists (schema-patch-sales-benefits.sql) ────────────────────────
      // On a database where she already edited the lists, start from the seed again (rolled back with everything else).
      if ((await tx`select to_regclass('public.sales_benefits') r`)[0].r) await tx`delete from sales_benefits`;
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-sales-benefits.sql"), "utf8"));
      const list = async (surface, stage) => (await tx`select text, visible, kind, product_id from sales_benefits where surface = ${surface} and stage = ${stage} order by position, id`).map((r) => [r.text, r.visible, r.kind, r.product_id]);
      const seeded = { sales: (await list("sales", "published")).length, store: (await list("store", "published")).length, d60: (await list("store_60d", "published")).length };
      check("31. the lists start with what the pages show today: 9 lines on the sales card, 10 on the store card, 3 in the 60D panel",
        seeded.sales === 9 && seeded.store === 10 && seeded.d60 === 3, JSON.stringify(seeded));
      const pubBefore = JSON.stringify(await list("store", "published"));
      await tx`select sales_benefits_save_draft('store', ${tx.json([
        { text: "  Questões  ", visible: true, kind: null, product_id: null },
        { text: "Oculta", visible: false, kind: null, product_id: null },
        { text: "Duas edições", visible: true, kind: "revalida_plus", product_id: null },
        { text: "Só este", visible: true, kind: null, product_id: plus },
      ])})`;
      check("32. saving a draft changes nothing that is published", pubBefore === JSON.stringify(await list("store", "published")));
      const [{ sales_benefits_publish: nPub }] = await tx`select sales_benefits_publish('store')`;
      const pub = await list("store", "published");
      check("33. publishing replaces the published list with the draft, in order, and leaves no draft",
        nPub === 4 && JSON.stringify(pub) === JSON.stringify([["Questões", true, null, null], ["Oculta", false, null, null], ["Duas edições", true, "revalida_plus", null], ["Só este", true, null, plus]])
          && (await list("store", "draft")).length === 0, JSON.stringify(pub));
      const noDraft = await outcome((sp) => sp`select sales_benefits_publish('store')`);
      check("34. publishing with no draft is refused", /BENEFITS_NO_DRAFT/.test(noDraft), noDraft);
      await tx`select sales_benefits_save_draft('store', ${tx.json([{ text: "Rascunho", visible: true, kind: null, product_id: null }])})`;
      await tx`select sales_benefits_discard_draft('store')`;
      check("35. discarding a draft leaves the published list as it was",
        (await list("store", "draft")).length === 0 && JSON.stringify(await list("store", "published")) === JSON.stringify(pub));
      const bad = [
        await outcome((sp) => sp`select sales_benefits_save_draft('outra', '[]'::jsonb)`),
        await outcome((sp) => sp`select sales_benefits_save_draft('store', ${tx.json([{ text: "   ", visible: true }])})`),
        await outcome((sp) => sp`select sales_benefits_save_draft('store', ${tx.json([{ text: "x", kind: "revalida", product_id: plus }])})`),
      ];
      check("36. an unknown list, an empty line and a line with two scopes are refused by the database", bad.every((b) => !b.startsWith("[")), bad.map((b) => b.slice(0, 40)).join(" | "));
      await tx`delete from revalida_products where id = ${plus}`;
      check("37. deleting a product removes only the lines that were for that product",
        JSON.stringify((await list("store", "published")).map((r) => r[0])) === JSON.stringify(["Questões", "Oculta", "Duas edições"]));
      let anonReads = "read";
      try { await tx.savepoint(async (sp) => { await sp`set local role anon`; await sp`select count(*) from sales_benefits`; }); } catch { anonReads = "refused"; }
      const fnGrants = await tx`select p.proname, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') b from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'sales_benefits_%'`;
      check("38. the lists and their three functions are not reachable from the browser", anonReads === "refused" && fnGrants.length === 3 && fnGrants.every((g) => !g.a && !g.b), anonReads);

      // ── part 5: the switch itself (schema-patch-catalogo-cutover.sql) ───────────────────────
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-catalogo-cutover.sql"), "utf8"));
      const report = async () => (await tx`select kind, code, detail from catalog_cutover_report()`);
      const storeNow = async () => JSON.stringify((await tx`
        select c.slug, case when cohort_sale_price_active(c.slug) then c.sale_price_cents else c.price_cents end price
          from cohorts c where c.active and c.is_for_sale and c.archived_at is null and (c.sale_ends_at is null or c.sale_ends_at > now()) order by c.slug`).map((r) => [r.slug, r.price]));
      const catalogNow = async () => JSON.stringify((await tx`
        select p.slug, (select o.price_cents from product_offer(p.id, now()) o) price
          from revalida_products p where p.kind = 'revalida' and product_on_sale(p.id) order by p.slug`).map((r) => [r.slug, r.price]));
      // our own turma, on sale with a promotion that has an end; and a second one whose promotion has none
      await tx`update cohorts set price_cents = 229700, sale_price_cents = 199700, sale_badge_label = 'ZZ PROMO', sale_price_starts_at = now() - interval '1 day', sale_price_ends_at = now() + interval '2 days' where id = ${c1}`;
      await tx`update cohorts set is_for_sale = true, sale_price_cents = 249700, sale_price_starts_at = null, sale_price_ends_at = null where id = ${c2}`;
      let rep = await report();
      check("39. the report refuses the switch while a turma on sale has a promotion with no end",
        rep.some((r) => r.kind === "blocker" && r.code === "SALE_WITHOUT_END" && r.detail === "zz-28-1"), JSON.stringify(rep.filter((r) => r.kind === "blocker")));
      const blocked = await outcome((sp) => sp`select catalog_switch_to_products(null)`);
      check("40. the switch itself refuses too, and nothing changes", /CUTOVER_BLOCKED/.test(blocked) && (await tx`select catalog_source() s`)[0].s === "turmas", blocked.slice(0, 80));
      await tx`update cohorts set sale_price_ends_at = now() + interval '5 days' where id = ${c2}`;
      rep = await report();
      const zzBlockers = rep.filter((r) => r.kind === "blocker" && /zz-/.test(r.detail));
      const realBlockers = rep.filter((r) => r.kind === "blocker" && !/zz-/.test(r.detail));
      check("41. with every promotion dated, our turmas no longer block the switch", zzBlockers.length === 0, JSON.stringify(zzBlockers));
      console.log("     (real blockers on this database today: " + (realBlockers.map((r) => r.code + " " + r.detail).join("; ") || "none") + ")");
      // make the real data switchable for the rehearsal (rolled back): give every dateless promotion of a turma on sale an end
      await tx`update cohorts set sale_price_ends_at = now() + interval '30 days' where is_for_sale and active and sale_price_cents is not null and sale_price_ends_at is null`;
      const storeBefore = await storeNow();
      const campaignsBefore = (await tx`select count(*)::int n from revalida_campaigns`)[0].n;
      const [{ r: sw }] = await tx`select catalog_switch_to_products(null) r`;
      const catalogAfter = await catalogNow();
      check("42. after the switch the catalog sells the SAME turmas at the SAME prices as the store did a moment before", storeBefore === catalogAfter && sw.source === "produtos", `${storeBefore} | ${catalogAfter}`);
      const mig = await tx`select c.name, c.badge_label, c.status, (select count(*)::int from revalida_campaign_products x where x.campaign_id = c.id) n from revalida_campaigns c where c.migrated_from_turmas order by c.id`;
      check("43. each turma promotion became a published campaign with its name, marked as migrated",
        mig.length >= 2 && mig.every((m) => m.status === "published" && m.n >= 1) && mig.some((m) => m.badge_label === "ZZ PROMO") && sw.campaigns_migrated === mig.length,
        JSON.stringify(mig));
      const k1 = await preview("ZZDEZ", "zz-27-2", 199700), k2 = await preview("ZZCOMB", "zz-27-2", 199700);
      check("44. coupons behave as before the switch: the non-combinable one is refused during the promotion, the combinable one applies",
        k1 === "COUPON_NOT_COMBINABLE" && k2 === ok10(199700), [k1, k2].join(" | "));
      const twice = await outcome((sp) => sp`select catalog_switch_to_products(null)`);
      check("45. switching twice is refused", /CUTOVER_BLOCKED ALREADY_PRODUCTS/.test(twice), twice.slice(0, 80));
      await tx`update revalida_products set price_cents = 111100 where kind = 'revalida' and first_cohort_id = ${c1}`;
      const [{ r: back }] = await tx`select catalog_switch_to_turmas(null) r`;
      const [pBack] = await tx`select p.price_cents, p.status from revalida_products p where p.kind = 'revalida' and p.first_cohort_id = ${c1}`;
      const stillPublished = (await tx`select count(*)::int n from revalida_campaigns where migrated_from_turmas and status = 'published'`)[0].n;
      check("46. switching back: the store reads the turmas again, the migrated campaigns end and each turma's product is back in step",
        back.source === "turmas" && (await storeNow()) === storeBefore && pBack.price_cents === 229700 && pBack.status === "published" && stillPublished === 0 && back.migrated_campaigns_ended === mig.length,
        JSON.stringify([back, pBack, stillPublished]));
      // a price that would differ stops the switch and leaves everything as it was
      await tx`alter table revalida_products disable trigger user`;
      await tx`update revalida_products set sale_starts_at = now() + interval '1 day' where kind = 'revalida' and first_cohort_id = ${c1}`;
      await tx`alter table revalida_products enable trigger user`;
      const mismatch = await outcome((sp) => sp`select catalog_switch_to_products(null)`);
      check("47. if a turma on sale would NOT be on sale at the same price in the catalog, the switch raises and is undone",
        /CUTOVER_PRICE_MISMATCH/.test(mismatch) && (await tx`select catalog_source() s`)[0].s === "turmas"
          && (await tx`select count(*)::int n from revalida_campaigns where migrated_from_turmas and status = 'published'`)[0].n === 0, mismatch.slice(0, 120));
      await tx`update revalida_products set sale_starts_at = null where kind = 'revalida' and first_cohort_id = ${c1}`;
      const audits = (await tx`select action from admin_audit_log where action like 'catalog_switch_to_%' order by created_at`).map((a) => a.action);
      check("48. every switch is written to the audit log", audits.filter((a) => a === "catalog_switch_to_products").length >= 1 && audits.includes("catalog_switch_to_turmas"), audits.join(","));
      const swGrants = await tx`select p.proname, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') b from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('catalog_cutover_report','catalog_switch_to_products','catalog_switch_to_turmas','catalog_turma_sales_to_migrate')`;
      check("49. the switch cannot be called from the browser", swGrants.length === 4 && swGrants.every((g) => !g.a && !g.b));

      // ── January 2027, her REVISED plan (Karina 2026-11-30, "Resumo dos novos preços — 2026/2027", updated version) ──
      //   At ONE instant the regular prices change (permanent, no promotional element) and the two NEW products open with
      //   a launch condition of 10 days:
      //   2027.1: R$ 2.997 → regular R$ 1.997   ·   2027.2: R$ 3.997 → regular R$ 2.297   (neither is in the launch condition)
      //   2028.1: regular R$ 2.997, launch R$ 2.497   ·   Plus 2027.2 + 2028.1: regular R$ 3.497, launch R$ 2.997
      //   Second phase (after the 2027.1 exam): 2027.1 leaves the store; 2027.2 R$ 1.997; 2028.1 R$ 2.497; 2028.2 R$ 2.997;
      //   Plus 2027.2 + 2028.1 R$ 3.297; Plus 2028.1 + 2028.2 R$ 3.997. No campaign in the second phase.
      const settingType = (await tx`select data_type t from information_schema.columns where table_schema='public' and table_name='site_settings' and column_name='value'`)[0].t;
      if (settingType === "jsonb") await tx`update site_settings set value = to_jsonb('produtos'::text) where key = 'catalog_source'`;
      else await tx`update site_settings set value = 'produtos' where key = 'catalog_source'`;
      const j1 = await cohort("zzj-27-1", 150, 299700, true), j2 = await cohort("zzj-27-2", 300, 399700, true), j3 = await cohort("zzj-28-1", 480, 299700, false);
      const q1 = await pid(j1), q2 = await pid(j2), q3 = await pid(j3);
      const T = new Date(Date.now() + 20 * 864e5), E = new Date(T.getTime() + 10 * 864e5);
      const at = (d, ms) => new Date(d.getTime() + ms);
      // what is on sale today stays exactly as it is until T
      await tx`update revalida_products set status = 'published', price_cents = 299700, next_price_cents = 199700, next_price_at = ${T} where id = ${q1}`;
      await tx`update revalida_products set status = 'published', price_cents = 399700, next_price_cents = 229700, next_price_at = ${T} where id = ${q2}`;
      await tx`update revalida_products set status = 'published', price_cents = 299700, sale_starts_at = ${T} where id = ${q3}`;
      const [{ id: jplus }] = await tx`
        insert into revalida_products (slug, kind, name, first_cohort_id, second_cohort_id, price_cents, status, sale_starts_at)
        values ('zzj-plus', 'revalida_plus', 'zzj Plus', ${j2}, ${j3}, 349700, 'published', ${T}) returning id`;
      const [{ id: jcamp }] = await tx`
        insert into revalida_campaigns (name, badge_label, discount_label, starts_at, ends_at, status)
        values ('zzj Lançamento', 'LANÇAMENTO', 'Condição de lançamento', ${T}, ${E}, 'published') returning id`;
      await tx`insert into revalida_campaign_products (campaign_id, product_id, promo_price_cents) values
        (${jcamp}, ${q3}, 249700), (${jcamp}, ${jplus}, 299700)`;
      const shelf = async (when) => {
        const out = {};
        for (const [k, id] of [["27.1", q1], ["27.2", q2], ["28.1", q3], ["plus", jplus]]) {
          const on = await sale(id, when);
          const o = await offer(id, when);
          out[k] = on ? [o.price_cents, o.regular_cents, o.campaign_id === jcamp] : null;
        }
        return JSON.stringify(out);
      };
      const eq = (got, want) => got === JSON.stringify(want);
      let sh = await shelf(at(T, -1000));
      check("50. January, one second BEFORE the instant: 2027.1 at today's R$ 2.997 and 2027.2 at today's R$ 3.997, 2028.1 and the Plus not yet on sale, no campaign",
        eq(sh, { "27.1": [299700, 299700, false], "27.2": [399700, 399700, false], "28.1": null, plus: null }), sh);
      sh = await shelf(T);
      const january = { "27.1": [199700, 199700, false], "27.2": [229700, 229700, false], "28.1": [249700, 299700, true], plus: [299700, 349700, true] };
      check("51. AT the instant, all together: 2027.1 regular R$ 1.997 and 2027.2 regular R$ 2.297, both with NO promotional element; launch condition only on the new products: 2028.1 R$ 2.997 → 2.497; Plus R$ 3.497 → 2.997",
        eq(sh, january), sh);
      sh = await shelf(at(E, -1000));
      check("52. one second before the launch condition ends (10 days): the same January prices", eq(sh, january), sh);
      sh = await shelf(E);
      check("53. at the end of the launch condition: 2028.1 and the Plus go back to their regular price by themselves (2.997 / 3.497); 2027.1 and 2027.2 stay at 1.997 / 2.297 — never back to 2.997 / 3.997",
        eq(sh, { "27.1": [199700, 199700, false], "27.2": [229700, 229700, false], "28.1": [299700, 299700, false], plus: [349700, 349700, false] }), sh);
      const pct = (promo, regular) => Math.floor((1 - promo / regular) * 100);
      check("54. a percentage, if she chooses to show one, is computed from the prices and never rounded up: 16% on 2028.1 and 14% on the Plus",
        pct(249700, 299700) === 16 && pct(299700, 349700) === 14);
      // the coupon side reads the same terms (list price + "offer in force") — now, before the instant
      const terms = async (slug) => (await tx`select * from sale_terms_for_slug(${slug})`)[0];
      const tNow = [await terms("zzj-27-1"), await terms("zzj-27-2")];
      check("55. before the instant the coupon rules see today's list prices (R$ 2.997 and R$ 3.997) and no offer in force",
        tNow[0].list_cents === 299700 && tNow[1].list_cents === 399700 && tNow.every((t) => t.offer_active === false), JSON.stringify(tNow));
      // move the whole plan into the past by 21 days: the instant has passed, the campaign is running
      await tx`update revalida_products set next_price_at = next_price_at - interval '21 days' where id in (${q1}, ${q2})`;
      await tx`update revalida_products set sale_starts_at = sale_starts_at - interval '21 days' where id in (${q3}, ${jplus})`;
      await tx`update revalida_campaigns set starts_at = starts_at - interval '21 days', ends_at = ends_at - interval '21 days' where id = ${jcamp}`;
      const tJan = [await terms("zzj-27-1"), await terms("zzj-27-2"), await terms("zzj-28-1"), await terms("zzj-plus")];
      check("56. during the launch condition the coupon rules see: 2027.1 (R$ 1.997) and 2027.2 (R$ 2.297) with NO offer — coupons follow their normal rule; 2028.1 (R$ 2.997) and the Plus (R$ 3.497) with the offer in force",
        tJan[0].list_cents === 199700 && tJan[0].offer_active === false && tJan[1].list_cents === 229700 && tJan[1].offer_active === false
          && tJan[2].list_cents === 299700 && tJan[2].offer_active === true && tJan[3].list_cents === 349700 && tJan[3].offer_active === true,
        JSON.stringify(tJan));

      // ── Second phase, after the 2027.1 exam: one instant X, regular prices only, no campaign ──
      const X = new Date(Date.now() + 60 * 864e5);
      const j4 = await cohort("zzj-28-2", 660, 299700, false), q4 = await pid(j4);
      await tx`update revalida_products set price_cents = 199700, next_price_cents = null, next_price_at = null, sale_ends_at = ${X} where id = ${q1}`;
      await tx`update revalida_products set price_cents = 229700, next_price_cents = 199700, next_price_at = ${X} where id = ${q2}`;
      await tx`update revalida_products set next_price_cents = 249700, next_price_at = ${X} where id = ${q3}`;
      await tx`update revalida_products set next_price_cents = 329700, next_price_at = ${X} where id = ${jplus}`;
      await tx`update revalida_products set status = 'published', price_cents = 299700, sale_starts_at = ${X} where id = ${q4}`;
      const [{ id: jplus2 }] = await tx`
        insert into revalida_products (slug, kind, name, first_cohort_id, second_cohort_id, price_cents, status, sale_starts_at)
        values ('zzj-plus-2', 'revalida_plus', 'zzj Plus 2', ${j3}, ${j4}, 399700, 'published', ${X}) returning id`;
      const shelf2 = async (when) => {
        const out = {};
        for (const [k, id] of [["27.1", q1], ["27.2", q2], ["28.1", q3], ["28.2", q4], ["plus", jplus], ["plus2", jplus2]]) {
          const on = await sale(id, when);
          const o = await offer(id, when);
          out[k] = on ? [o.price_cents, o.regular_cents, o.campaign_id != null] : null;
        }
        return JSON.stringify(out);
      };
      sh = await shelf2(at(X, -1000));
      check("57. second phase, one second BEFORE the instant: January's regular prices (1.997 / 2.297 / 2.997 / Plus 3.497), launch condition already over, 2028.2 and the second Plus not on sale",
        eq(sh, { "27.1": [199700, 199700, false], "27.2": [229700, 229700, false], "28.1": [299700, 299700, false], "28.2": null, plus: [349700, 349700, false], plus2: null }), sh);
      sh = await shelf2(X);
      check("58. second phase AT the instant: 2027.1 leaves the store; 2027.2 R$ 1.997; 2028.1 R$ 2.497; 2028.2 R$ 2.997; Plus 2027.2 + 2028.1 R$ 3.297; Plus 2028.1 + 2028.2 R$ 3.997 — regular prices only, no campaign",
        eq(sh, { "27.1": null, "27.2": [199700, 199700, false], "28.1": [249700, 249700, false], "28.2": [299700, 299700, false], plus: [329700, 329700, false], plus2: [399700, 399700, false] }), sh);
      sh = await shelf2(at(X, 30 * 864e5));
      check("59. thirty days later nothing moved by itself: the same second-phase prices",
        eq(sh, { "27.1": null, "27.2": [199700, 199700, false], "28.1": [249700, 249700, false], "28.2": [299700, 299700, false], plus: [329700, 329700, false], plus2: [399700, 399700, false] }), sh);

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
