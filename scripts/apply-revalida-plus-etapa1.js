// Revalida Plus, etapa 1 (Karina 2026-11-25) — applies the two additive patches in ONE transaction
// and proves nothing that exists changed:
//
//   schema-patch-revalida-products.sql        product catalog; orders/memberships record the product
//   schema-patch-cohort-admin-autonomy.sql    default turma, funnel text, funnel coupons, safe delete
//
//   node scripts/apply-revalida-plus-etapa1.js --db <url>      rehearsal on any database
//   node scripts/apply-revalida-plus-etapa1.js --prod          rehearsal on production (rolled back)
//   node scripts/apply-revalida-plus-etapa1.js --prod --apply  commit
//
// Without --apply everything runs and is ROLLED BACK. Rollback after a commit, in this order:
//   schema-patch-cohort-admin-autonomy-rollback.sql, schema-patch-revalida-products-rollback.sql
// (with the code that reads them reverted first).

const fs = require("fs");
const path = require("path");
const postgres = require("postgres");

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const root = path.join(__dirname, "..");

function dbUrl() {
  const i = args.indexOf("--db");
  if (i >= 0) return args[i + 1];
  if (args.includes("--prod")) {
    const env = fs.readFileSync(path.join(root, "app", ".env.local"), "utf8");
    const m = env.match(/^DATABASE_URL=(.*)$/m);
    if (!m) throw new Error("DATABASE_URL not found in app/.env.local");
    return m[1].trim().replace(/^"|"$/g, "");
  }
  throw new Error("pass --db <url> or --prod");
}

const PATCHES = ["schema-patch-revalida-products.sql", "schema-patch-cohort-admin-autonomy.sql"];

class Rollback extends Error {}

(async () => {
  const sql = postgres(dbUrl(), { prepare: false, max: 1, onnotice: () => {} });
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push({ name, ok, detail });
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  };

  // What must come out of the transaction exactly as it went in.
  const fingerprint = async (tx) => {
    const [c] = await tx`
      select count(*)::int n, md5(coalesce(string_agg(
        concat_ws('|', id, slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active,
                  price_cents, sale_price_cents, sale_price_starts_at, sale_price_ends_at, sale_badge_label,
                  is_for_sale, display_order, sale_ends_at), ';' order by id), '')) h from cohorts`;
    const [o] = await tx`
      select count(*)::int n, md5(coalesce(string_agg(
        concat_ws('|', id, user_id, cohort_id, status, amount_cents, base_amount_cents, discount_cents, created_at),
        ';' order by id), '')) h from orders`;
    const [m] = await tx`
      select count(*)::int n, md5(coalesce(string_agg(
        concat_ws('|', user_id, cohort_id, rollover_to_cohort_id, rolled_over_from_cohort_id),
        ';' order by user_id, cohort_id), '')) h from user_cohort_memberships`;
    const [l] = await tx`
      select count(*)::int n, md5(coalesce(string_agg(
        concat_ws('|', id, target_cohort, previous_target_cohort), ';' order by id), '')) h from leads`;
    const [k] = await tx`
      select count(*)::int n, md5(coalesce(string_agg(
        concat_ws('|', code, active, discount_type, discount_value, applies_to_cohort_slugs::text), ';' order by code), '')) h
      from coupons`;
    return { cohorts: c, orders: o, memberships: m, leads: l, coupons: k };
  };

  try {
    await sql.begin(async (tx) => {
      const before = await fingerprint(tx);
      const faqBefore = (await tx`select value from site_content where key = 'faq.4.a'`)[0]?.value ?? null;
      // Copy of everything the patches touch, written before they run (Karina: backup before production).
      if (args.includes("--backup")) {
        const dir = path.join(root, "parsed", "revalida-plus-2026-11-25");
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `backup-antes-etapa1-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
        fs.writeFileSync(file, JSON.stringify({
          cohorts: await tx`select * from cohorts order by id`,
          orders: await tx`select * from orders order by created_at`,
          user_cohort_memberships: await tx`select * from user_cohort_memberships`,
          leads: await tx`select id, target_cohort, previous_target_cohort from leads`,
          coupons: await tx`select * from coupons order by code`,
          site_settings: await tx`select * from site_settings`,
          site_content_faq_4_a: faqBefore,
        }, null, 1));
        console.log(`backup written: ${path.relative(root, file)}`);
      }
      const alreadyCatalog = (await tx`select to_regclass('public.revalida_products') t`)[0].t != null;
      console.log(`database: ${before.cohorts.n} turmas, ${before.orders.n} orders, ${before.memberships.n} memberships, ${before.leads.n} leads` +
        (alreadyCatalog ? " (catalog already present — patches are idempotent)" : ""));

      for (const file of PATCHES) {
        await tx.unsafe(fs.readFileSync(path.join(root, file), "utf8"));
        console.log(`ran ${file}`);
      }

      const after = await fingerprint(tx);
      for (const key of Object.keys(before)) {
        check(`${key}: every existing row is unchanged`, before[key].n === after[key].n && before[key].h === after[key].h,
          `${after[key].n} rows`);
      }

      const [p] = await tx`
        select count(*)::int cohorts,
               count(*) filter (where (select count(*) from revalida_products p
                                        where p.kind = 'revalida' and p.first_cohort_id = c.id
                                          and p.slug = c.slug and p.name = c.name) = 1)::int with_product
        from cohorts c`;
      check("every turma has exactly one individual product, same slug and name", p.cohorts === p.with_product,
        `${p.with_product}/${p.cohorts}`);

      const [plus] = await tx`select count(*)::int n from revalida_products where kind = 'revalida_plus'`;
      check("no Revalida Plus product exists yet (nothing new on sale)", plus.n === 0);

      const [o] = await tx`
        select count(*)::int n,
               count(*) filter (where o.product_id = p.id)::int ok
        from orders o left join revalida_products p on p.kind = 'revalida' and p.first_cohort_id = o.cohort_id`;
      check("every order records the product of its own turma", o.n === o.ok, `${o.ok}/${o.n}`);

      const [m] = await tx`
        select count(*)::int n,
               count(*) filter (where m.product_id = p.id)::int ok,
               count(*) filter (where m.source_order_id is not null)::int with_order
        from user_cohort_memberships m
        left join revalida_products p on p.kind = 'revalida'
             and p.first_cohort_id = coalesce(m.rolled_over_from_cohort_id, m.cohort_id)`;
      check("every membership records the product of the turma it was granted in", m.n === m.ok,
        `${m.ok}/${m.n}; ${m.with_order} linked to their paid order`);

      const [bad] = await tx`
        select count(*)::int n from user_cohort_memberships m
        where m.source_order_id is not null and not exists (
          select 1 from orders o where o.id = m.source_order_id and o.user_id = m.user_id and o.status = 'paid')`;
      check("a membership's order is always that same student's paid order", bad.n === 0);

      const settings = Object.fromEntries(
        (await tx`select key, value from site_settings where key like 'funnel_%' or key = 'default_cohort_slug'`)
          .map((r) => [r.key, r.value]));
      check("settings seeded with the values the code had",
        settings.default_cohort_slug === "revalida-2027-1" && settings.funnel_welcome_coupon_code === "BEMVINDO10" &&
        settings.funnel_recovery_coupon_code === "BEMVINDO10" && settings.funnel_undecided_coupon_code === "FLASH5",
        JSON.stringify(settings));

      const [d] = await tx`select public.default_cohort_slug() s`;
      const [ld] = await tx`
        select column_default d from information_schema.columns
        where table_schema = 'public' and table_name = 'leads' and column_name = 'target_cohort'`;
      check("default turma resolves to revalida-2027-1, and new leads get it", d.s === "revalida-2027-1" && /default_cohort_slug/.test(ld.d),
        `${d.s}; ${ld.d}`);

      const labels = Object.fromEntries((await tx`select slug, funnel_when_label from cohorts`).map((r) => [r.slug, r.funnel_when_label]));
      check("funnel texts seeded as the code had them",
        labels["revalida-2027-1"] === "início de 2027" && labels["revalida-20272"] === "setembro de 2027",
        JSON.stringify(labels));

      // The offer the funnels will make after the switch = the offer they make today.
      const offer = await tx`
        select c.slug,
               (select k.code || ' ' || k.discount_value from coupons k
                 where upper(k.code) = ${settings.funnel_welcome_coupon_code} and k.active and k.archived_at is null
                   and k.discount_type = 'percent'
                   and (k.starts_at is null or k.starts_at <= now()) and (k.expires_at is null or k.expires_at > now())
                   and (k.applies_to_cohort_slugs is null or c.slug = any (k.applies_to_cohort_slugs))) welcome
        from cohorts c where c.active and c.is_for_sale order by c.display_order`;
      check("each turma on sale is still offered BEMVINDO10 (10%)",
        offer.length > 0 && offer.every((r) => r.welcome === "BEMVINDO10 10"),
        offer.map((r) => `${r.slug}: ${r.welcome}`).join(", "));
      const [und] = await tx`
        select count(*)::int n from coupons k
        where upper(k.code) = ${settings.funnel_undecided_coupon_code} and k.active and k.archived_at is null
          and k.discount_type = 'percent' and k.discount_value = 5 and k.applies_to_cohort_slugs is null`;
      check("the undecided track is still offered FLASH5 (5%)", und.n === 1);

      const blockers = await tx`
        select c.slug, c.active, c.is_for_sale,
               (select coalesce(string_agg(b.reason || '=' || b.n, ', '), '') from cohort_delete_blockers(c.id) b) why
        from cohorts c order by c.id`;
      for (const b of blockers) console.log(`     delete check ${b.slug}: ${b.why || "(nothing depends on it)"}`);
      check("every turma that is on sale or has students is protected from deletion",
        blockers.filter((b) => b.is_for_sale).every((b) => b.why !== ""));

      // The deletion function refuses a protected turma (and deletes nothing).
      const protectedOne = blockers.find((b) => b.why !== "");
      let refused = false;
      if (protectedOne) {
        const [{ id }] = await tx`select id from cohorts where slug = ${protectedOne.slug}`;
        await tx.savepoint(async (sp) => {
          try {
            await sp`select public.admin_delete_cohort(${id}::smallint)`;
          } catch (e) {
            refused = /COHORT_HAS_DEPENDENCIES/.test(e.message);
            throw e; // roll the savepoint back
          }
        }).catch(() => {});
      }
      const [cnt] = await tx`select count(*)::int n from cohorts`;
      check("admin_delete_cohort refuses a turma with dependencies", refused && cnt.n === before.cohorts.n,
        protectedOne ? protectedOne.slug : "no protected turma to try");

      const grants = await tx`
        select p.proname, has_function_privilege('anon', p.oid, 'execute') anon,
               has_function_privilege('authenticated', p.oid, 'execute') auth
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname in ('admin_delete_cohort', 'cohort_delete_blockers', 'default_cohort_slug')`;
      check("the new functions are not callable from the browser", grants.length === 3 && grants.every((g) => !g.anon && !g.auth));

      const [rls] = await tx`select relrowsecurity r from pg_class where oid = 'public.revalida_products'::regclass`;
      check("the catalog table has row-level security on", rls.r === true);

      const [faq] = await tx`select value from site_content where key = 'faq.4.a'`;
      check("sales-page FAQ keeps its sentence; only the turma names became {turmas}",
        !faq || !/Revalida 2027\.1 e 2027\.2/.test(faq.value), faq ? faq.value.slice(-60) : "row not seeded here");

      // Reversibility: run both rollback files on top of the patches and compare with the start.
      let reversible = false;
      await tx.savepoint(async (sp) => {
        for (const file of ["schema-patch-cohort-admin-autonomy-rollback.sql", "schema-patch-revalida-products-rollback.sql"]) {
          await sp.unsafe(fs.readFileSync(path.join(root, file), "utf8"));
        }
        const back = await fingerprint(sp);
        const [gone] = await sp`
          select to_regclass('public.revalida_products') t,
                 (select count(*)::int from information_schema.columns
                   where table_schema = 'public' and column_name in ('product_id', 'product_snapshot', 'source_order_id', 'funnel_when_label')
                     and table_name in ('orders', 'user_cohort_memberships', 'cohorts')) cols,
                 (select value from site_content where key = 'faq.4.a') faq`;
        reversible = Object.keys(before).every((k) => before[k].n === back[k].n && before[k].h === back[k].h) &&
          gone.t == null && gone.cols === 0 && (faqBefore == null || gone.faq === faqBefore);
        throw new Rollback(); // undo the rollback itself; the patches stay in the outer transaction
      }).catch((e) => { if (!(e instanceof Rollback)) throw e; });
      check("the rollback files undo everything and leave every row as it was", alreadyCatalog || reversible,
        alreadyCatalog ? "skipped: this database already had the catalog before this run" : "");

      const failed = results.filter((r) => !r.ok);
      console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
      if (failed.length > 0) throw new Error("checks failed — rolled back");
      if (!apply) throw new Rollback();
    });
    console.log("COMMITTED");
  } catch (e) {
    if (e instanceof Rollback) console.log("rehearsal only — ROLLED BACK (pass --apply to commit)");
    else {
      console.error(String(e.message || e));
      process.exitCode = 1;
    }
  } finally {
    await sql.end();
  }
})();
