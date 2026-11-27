// Turmas — "Excluir" with blocking vs historical links (Karina 2026-11-26), played out on a real
// database inside ONE transaction that is ALWAYS rolled back.
//
//   node scripts/turma-exclusao-cenarios.js --db <url>     (default: the local Supabase)
//   node scripts/turma-exclusao-cenarios.js --prod         (read/write inside a rolled-back tx)
//
// It applies schema-patch-cohort-archive.sql on top of whatever the database has, creates its own
// turmas, students, orders, leads, coupons and notices (prefixed zz-), runs the scenarios, then
// reads what "Excluir" would do to every REAL turma — and rolls everything back.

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
      const real = await tx`select id, slug, name from cohorts order by id`;
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-cohort-archive.sql"), "utf8"));

      const cohort = async (slug, { exam, starts = -400, ends, sale = false }) =>
        (await tx`
          insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active, is_for_sale, price_cents)
          values (${slug}, ${slug}, (current_date + ${exam}::int), true,
                  now() + (${starts} || ' days')::interval, now() + (${ends} || ' days')::interval, true, ${sale}, 100000)
          returning id`)[0].id;
      const user = async (name) =>
        (await tx`
          insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
          values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                  ${"zz-" + name + "@cenario.test"}, now(), now())
          returning id`)[0].id;
      const order = async (uid, cohortId, extra = {}) =>
        (await tx`insert into orders ${tx({ user_id: uid, cohort_id: cohortId, status: "paid", amount_cents: 100000, base_amount_cents: 100000, payment_method: "pix", ...extra })} returning id`)[0].id;
      const lead = async (slug, n) => {
        const [src] = await tx`select to_jsonb(l) j from leads l limit 1`;
        if (!src) return false;
        const j = { ...src.j, target_cohort: slug, previous_target_cohort: null };
        for (const k of Object.keys(j)) if (/token/i.test(k) && typeof j[k] === "string") j[k] = /^[0-9a-f-]{36}$/.test(j[k]) ? require("crypto").randomUUID() : "zz" + n + j[k].slice(3);
        await tx`insert into leads select (jsonb_populate_record(null::leads, ${tx.json(j)}::jsonb
                   || jsonb_build_object('id', gen_random_uuid(), 'email', ${"zz-lead-" + n + "@cenario.test"}::text))).*`;
        return true;
      };
      const links = async (id) => await tx`select reason, n::int, kind from cohort_delete_blockers(${id}::smallint) order by kind, reason`;
      const show = (rows) => rows.map((r) => `${r.kind === "blocking" ? "BLOCK " : ""}${r.reason}:${r.n}`).join(", ") || "nothing";
      const excluir = async (id) => {
        await tx`savepoint s`;
        try {
          const [r] = await tx`select admin_delete_cohort(${id}::smallint) r`;
          return r.r.result;
        } catch (e) {
          await tx`rollback to savepoint s`;
          return /COHORT_HAS_DEPENDENCIES/.test(e.message) ? "refused" : "error: " + e.message;
        }
      };
      const totals = async () =>
        (await tx`select (select count(*) from orders)::int orders, (select count(*) from leads)::int leads,
                         (select count(*) from coupons)::int coupons, (select count(*) from announcements)::int announcements,
                         (select count(*) from user_cohort_memberships)::int memberships`)[0];

      // ── 1. nothing points at the turma → deleted ───────────────────────────
      const E = await cohort("zz-empty", { exam: 300, ends: 310 });
      check("1. a turma nothing points at is deleted", (await excluir(E)) === "deleted" &&
        (await tx`select count(*)::int n from cohorts where id = ${E}`)[0].n === 0 &&
        (await tx`select count(*)::int n from revalida_products where slug = 'zz-empty'`)[0].n === 0);

      // ── 2. ended edition, only history → archived, nothing changed ─────────
      const H = await cohort("zz-hist", { exam: -70, ends: -60 });
      const uh = await user("hist");
      const oRef = await order(uh, H, { status: "refunded", internal_test: true, amount_cents: 100 });
      const oPaid = await order(uh, H, { nfse_number: "123", nfse_issued_at: new Date() });
      await tx`insert into user_cohort_memberships ${tx({ user_id: uh, cohort_id: H })}`;
      const hasLead = await lead("zz-hist", 1);
      const [cp] = await tx`insert into coupons (code, discount_type, discount_value, active, applies_to_cohort_slugs)
                            values ('ZZHIST', 'percent', 5, false, array['zz-hist']) returning id`;
      const [anSrc] = await tx`select to_jsonb(a) j from announcements a limit 1`;
      const anJ = { ...anSrc.j, cohort_id: H, title: "zz", created_by: null, is_welcome: false, pinned: false };
      delete anJ.id;
      const [an] = await tx`insert into announcements select (jsonb_populate_record(null::announcements, ${tx.json(anJ)}::jsonb
                              || jsonb_build_object('id', (select max(id) + 1 from announcements)))).* returning id`;
      const before = await totals();
      const l2 = await links(H);
      check("2a. ended edition: every link is historical", l2.length >= 4 && l2.every((r) => r.kind === "historical"), show(l2));
      check("2b. Excluir archives it", (await excluir(H)) === "archived");
      const [h] = await tx`select active, is_for_sale, archived_at is not null archived from cohorts where id = ${H}`;
      check("2c. archived = inactive, not for sale, row kept", h && h.archived && !h.active && !h.is_for_sale);
      const after = await totals();
      check("2d. no order, lead, coupon, notice or membership was deleted", JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));
      const [keep] = await tx`select
          (select cohort_id from orders where id = ${oRef}) o1, (select cohort_id from orders where id = ${oPaid}) o2,
          (select nfse_number from orders where id = ${oPaid}) nf,
          (select count(*)::int from leads where target_cohort = 'zz-hist') leads,
          (select applies_to_cohort_slugs from coupons where id = ${cp.id}) scope,
          (select cohort_id from announcements where id = ${an.id}) an,
          (select cohort_id from user_cohort_memberships where user_id = ${uh}) m`;
      check("2e. every historical record still points at the turma, unchanged",
        keep.o1 === H && keep.o2 === H && keep.nf === "123" && (!hasLead || keep.leads === 1) &&
        keep.scope[0] === "zz-hist" && keep.an === H && keep.m === H, JSON.stringify(keep));
      check("2f. an archived turma cannot be activated or put on sale",
        await tx`savepoint c`.then(() => tx`update cohorts set active = true where id = ${H}`).then(() => false)
          .catch(async () => { await tx`rollback to savepoint c`; return true; }));
      check("2g. Excluir on an archived turma is refused", /error: .*COHORT_ALREADY_ARCHIVED/.test(await excluir(H)));
      await tx`select admin_restore_cohort(${H}::smallint)`;
      const [hr] = await tx`select active, is_for_sale, archived_at from cohorts where id = ${H}`;
      check("2h. Restaurar brings it back inactive and not for sale", hr.archived_at === null && !hr.active && !hr.is_for_sale);

      // ── 3. obligations still open → refused ────────────────────────────────
      const blocked = async (name, id, reason) => {
        const l = await links(id);
        check(name, l.some((r) => r.reason === reason && r.kind === "blocking") && (await excluir(id)) === "refused" &&
          (await tx`select archived_at is null and active ok from cohorts where id = ${id}`)[0].ok, show(l));
      };
      const P = await cohort("zz-pending", { exam: -70, ends: -60 });
      await order(await user("pend"), P, { status: "pending" });
      await blocked("3a. an order awaiting payment blocks", P, "orders_pending");

      const N = await cohort("zz-nfse", { exam: -70, ends: -60 });
      const on = await order(await user("nf"), N);
      await blocked("3b. a paid order without its nota blocks", N, "nfse_pending");
      await tx`update orders set nfse_number = '77', nfse_issued_at = now() where id = ${on}`;
      check("3c. …and stops blocking once the nota is recorded", (await excluir(N)) === "archived");

      const G = await cohort("zz-gratis", { exam: -70, ends: -60 });
      await order(await user("gratis"), G, { amount_cents: 0 });
      check("3d. a R$ 0 enrollment or an internal test never waits for a nota", (await excluir(G)) === "archived");

      // ── 4. access in force / passage pending → refused ─────────────────────
      const O = await cohort("zz-open", { exam: -3, ends: 5 });
      await tx`insert into user_cohort_memberships ${tx({ user_id: await user("open"), cohort_id: O })}`;
      await blocked("4a. a student with access in force blocks", O, "memberships_open");

      const X = await cohort("zz-next", { exam: -70, ends: -60 });
      const F = await cohort("zz-first", { exam: -200, ends: -190 });
      await tx`insert into user_cohort_memberships ${tx({ user_id: await user("pass"), cohort_id: F, rollover_to_cohort_id: X })}`;
      await blocked("4b. a pending passage INTO the turma blocks", X, "passages_incoming");

      // ── 5. history on an edition that has not ended → refused ──────────────
      const U = await cohort("zz-future", { exam: 120, ends: 125 });
      if (await lead("zz-future", 2)) await blocked("5. leads of an edition that has not happened yet block", U, "not_ended");

      // ── 6. on sale / default turma → refused ───────────────────────────────
      const S = await cohort("zz-sale", { exam: 120, ends: 125, sale: true });
      await blocked("6a. a turma on sale blocks", S, "for_sale");
      const D = await cohort("zz-default", { exam: 120, ends: 125 });
      const [prevDefault] = await tx`select value from site_settings where key = 'default_cohort_slug'`;
      await tx`update site_settings set value = 'zz-default' where key = 'default_cohort_slug'`;
      await blocked("6b. the default turma blocks", D, "default_cohort");
      await tx`update site_settings set value = ${prevDefault.value} where key = 'default_cohort_slug'`;

      // ── 7. a Plus product on the turma → refused ───────────────────────────
      const Q1 = await cohort("zz-q1", { exam: -70, ends: -60 }), Q2 = await cohort("zz-q2", { exam: 100, ends: 105 });
      await tx`insert into revalida_products (slug, kind, name, first_cohort_id, second_cohort_id) values ('zz-plus', 'revalida_plus', 'zz-plus', ${Q1}, ${Q2})`;
      await blocked("7. a Revalida Plus product that includes the turma blocks", Q1, "plus_products");

      // ── 8. the functions are not callable from the browser ─────────────────
      const [g] = await tx`select
          has_function_privilege('anon', 'public.admin_delete_cohort(smallint)', 'execute') a1,
          has_function_privilege('authenticated', 'public.admin_delete_cohort(smallint)', 'execute') a2,
          has_function_privilege('authenticated', 'public.admin_restore_cohort(smallint)', 'execute') a3,
          has_function_privilege('authenticated', 'public.cohort_delete_blockers(smallint)', 'execute') a4`;
      check("8. delete, restore and the check are not callable from the browser", !g.a1 && !g.a2 && !g.a3 && !g.a4);

      // ── what "Excluir" would do to each REAL turma today (nothing is done) ─
      console.log("\nReal turmas — what Excluir would do today:");
      for (const c of real) {
        const l = await links(c.id);
        const verdict = l.some((r) => r.kind === "blocking") ? "REFUSED" : l.length ? "ARCHIVED (history kept)" : "DELETED (nothing linked)";
        console.log(`  ${c.name} [${c.slug}] → ${verdict} — ${show(l)}`);
      }
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) {
      console.error("ERROR", e.message);
      process.exitCode = 1;
    }
  } finally {
    await sql.end();
  }
  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} scenarios passed`);
  console.log("ROLLED BACK — nothing was kept");
  if (pass !== results.length) process.exitCode = 1;
})();
