// Revalida Plus, etapa 2 — the passage, the access with no gap, refunds and the admin upgrade,
// played out on a real database inside ONE transaction that is ALWAYS rolled back.
//
//   node scripts/revalida-plus-cenarios.js --db <url>     (default: the local Supabase)
//   node scripts/revalida-plus-cenarios.js --prod         (read/write inside a rolled-back tx)
//
// It creates its own turmas, product, students and orders (prefixed zz-), applies
// schema-patch-revalida-plus-passage.sql and schema-patch-medhelp60-ciclos.sql on top of whatever the database has, runs the scenarios
// and rolls everything back. Nothing it does is ever committed.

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
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-revalida-plus-passage.sql"), "utf8"));

      // ── fixtures ──────────────────────────────────────────────────────────
      const cohort = async (slug, { exam, confirmed, starts, ends }) => {
        const [c] = await tx`
          insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active)
          values (${slug}, ${slug}, (current_date + ${exam}::int), ${confirmed},
                  now() + (${starts} || ' days')::interval, now() + (${ends} || ' days')::interval, true)
          returning id`;
        await tx`
          insert into cohort_module_access (cohort_id, content_module_id, unlock_date)
          select ${c.id}, 1, (current_date + ${exam}::int - 60)
          on conflict do nothing`;
        return c.id;
      };
      // A1: access over, exam held, date CONFIRMED          → the passage happens
      // A2: access over, date NOT confirmed                 → waits
      // A3: access over, date confirmed but exam is TODAY   → waits
      // A4: access still open (extra days after the exam)   → no passage yet
      // B : the second edition, far ahead. BX: a second edition whose access is already over.
      const A1 = await cohort("zz-a1", { exam: -10, confirmed: true, starts: -300, ends: -1 });
      const A2 = await cohort("zz-a2", { exam: -10, confirmed: false, starts: -300, ends: -1 });
      const A3 = await cohort("zz-a3", { exam: 0, confirmed: true, starts: -300, ends: -0.01 });
      const A4 = await cohort("zz-a4", { exam: -3, confirmed: true, starts: -300, ends: 4 });
      const B = await cohort("zz-b", { exam: 200, confirmed: false, starts: -300, ends: 205 });
      const BX = await cohort("zz-bx", { exam: -2, confirmed: true, starts: -300, ends: -0.5 });
      const A5 = await cohort("zz-a5", { exam: -10, confirmed: true, starts: -300, ends: -1 });
      // launch-condition turma that closes within the next day
      const P = await cohort("zz-p", { exam: 30, confirmed: false, starts: -300, ends: 0.5 });

      const plus = async (slug, first, second) =>
        (await tx`insert into revalida_products (slug, kind, name, first_cohort_id, second_cohort_id)
                  values (${slug}, 'revalida_plus', ${slug}, ${first}, ${second}) returning id`)[0].id;
      const plusA1 = await plus("zz-plus-a1", A1, B);
      const plusA2 = await plus("zz-plus-a2", A2, B);
      const plusA3 = await plus("zz-plus-a3", A3, B);
      const plusA4 = await plus("zz-plus-a4", A4, B);
      const plusA5 = await plus("zz-plus-a5", A5, BX);
      const individual = async (c) =>
        (await tx`select id from revalida_products where kind = 'revalida' and first_cohort_id = ${c}`)[0].id;

      const user = async (name) => {
        const [u] = await tx`
          insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
          values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                  ${"zz-" + name + "@cenario.test"}, now(), now())
          returning id`;
        return u.id;
      };
      const [orderCols] = await tx`
        select string_agg(column_name, ',') cols from information_schema.columns
        where table_schema = 'public' and table_name = 'orders' and is_nullable = 'NO' and column_default is null`;
      const order = async (uid, cohortId, productId, status = "paid") => {
        const [o] = await tx`
          insert into orders (user_id, cohort_id, product_id, status, amount_cents, base_amount_cents, payment_method)
          values (${uid}, ${cohortId}, ${productId}, ${status}, 100000, 100000, 'pix') returning id`;
        return o.id;
      };
      const member = (uid, cohortId, extra = {}) => tx`
        insert into user_cohort_memberships ${tx({ user_id: uid, cohort_id: cohortId, ...extra })}`;
      const as = async (uid, fn) => {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true)`;
        return fn();
      };
      const active = (uid) => as(uid, async () => (await tx`select user_has_active_membership() v`)[0].v);
      const has60d = (uid) => as(uid, async () => (await tx`select user_has_module_access(1::smallint) v`)[0].v);
      const row = async (uid) => (await tx`select * from user_cohort_memberships where user_id = ${uid}`);
      console.log(`orders NOT NULL without default: ${orderCols.cols}`);

      // Plus students, one per first edition
      const u1 = await user("u1"), u2 = await user("u2"), u3 = await user("u3"), u4 = await user("u4"), u5 = await user("u5");
      const o1 = await order(u1, A1, plusA1);
      await member(u1, A1, { product_id: plusA1, rollover_to_cohort_id: B, source_order_id: o1 });
      await member(u2, A2, { product_id: plusA2, rollover_to_cohort_id: B });
      await member(u3, A3, { product_id: plusA3, rollover_to_cohort_id: B });
      await member(u4, A4, { product_id: plusA4, rollover_to_cohort_id: B });
      await member(u5, A5, { product_id: plusA5, rollover_to_cohort_id: BX });
      // individual student of a turma whose access is over
      const ui = await user("ui");
      await member(ui, A2, { product_id: await individual(A2) });
      // launch-condition student (not Plus) whose turma closes within the day
      const up = await user("up");
      await member(up, P, { product_id: await individual(P), rollover_to_cohort_id: B });

      // ── before the passage runs ───────────────────────────────────────────
      check("Plus, access over, date not confirmed: keeps access (no gap)", (await active(u2)) === true);
      check("…and keeps the FIRST MedHelp 60D open while it waits", (await has60d(u2)) === true);
      check("Plus, access over, exam is today: keeps access", (await active(u3)) === true);
      check("Plus, extra days after the exam (access still open): active, first 60D open",
        (await active(u4)) === true && (await has60d(u4)) === true);
      check("individual student after the end of access: NO access (the waiting rule is Plus only)", (await active(ui)) === false);
      check("Plus whose SECOND edition's access is also over: no access", (await active(u5)) === false);

      const waiting = await tx`select * from plus_passages_waiting() where user_id in ${tx([u1, u2, u3, u4, u5])}`;
      const why = Object.fromEntries(waiting.map((w) => [w.user_id, w.reason]));
      check("admin list of waiting passages names the reason",
        why[u2] === "date_not_confirmed" && why[u3] === "exam_not_held" && !(u1 in why) && !(u4 in why),
        JSON.stringify(waiting.map((w) => w.reason)));

      // ── the passage ───────────────────────────────────────────────────────
      const moved = await tx`select * from apply_promotion_rollovers() where out_user_id in ${tx([u1, u2, u3, u4, u5, up])}`;
      const res = Object.fromEntries(moved.map((m) => [m.out_user_id, m.out_result]));
      check("passage happens ONLY for: access over + date confirmed + exam held (and the launch condition as before)",
        res[u1] === "moved" && res[up] === "moved" && !(u2 in res) && !(u3 in res) && !(u4 in res),
        JSON.stringify(Object.values(res)));

      const [m1] = await row(u1);
      check("after the passage: ONE row, on the second edition, same product and same order",
        (await row(u1)).length === 1 && m1.cohort_id === B && m1.rolled_over_from_cohort_id === A1 &&
        m1.rollover_to_cohort_id === null && m1.product_id === plusA1 && m1.source_order_id === o1);
      check("after the passage: access continues, and the MedHelp 60D is CLOSED until the second cycle",
        (await active(u1)) === true && (await has60d(u1)) === false);
      check("running the passage again changes nothing",
        (await tx`select * from apply_promotion_rollovers() where out_user_id = ${u1}`).length === 0);
      const [mp] = await row(up);
      check("launch condition (not Plus): moved one day before its turma closes, no date condition", mp.cohort_id === B);
      check("a waiting Plus student is still on the first edition, untouched",
        (await row(u2))[0].cohort_id === A2 && (await row(u2))[0].rollover_to_cohort_id === B);

      // ── refunds ───────────────────────────────────────────────────────────
      const before = (await tx`select count(*)::int n from user_cohort_memberships where user_id <> ${u1}`)[0].n;
      const r1 = (await tx`select revoke_membership_for_order(${o1}) r`)[0].r;
      const after = (await tx`select count(*)::int n from user_cohort_memberships where user_id <> ${u1}`)[0].n;
      check("refund AFTER the passage removes the access (the row is found on the second edition)",
        r1.result === "revoked" && r1.removed === 1 && (await row(u1)).length === 0 && (await active(u1)) === false);
      check("…and no other student's membership is touched", before === after);

      // duplicate payment: two paid orders for the same turma; refunding one keeps the access
      const ud = await user("ud");
      const od1 = await order(ud, A4, await individual(A4));
      const od2 = await order(ud, A4, await individual(A4));
      await member(ud, A4, { product_id: await individual(A4), source_order_id: od2 });
      const rd = (await tx`select revoke_membership_for_order(${od2}) r`)[0].r;
      const [md] = await row(ud);
      check("refund of a duplicate payment keeps the access and re-links it to the order that stands",
        rd.result === "kept" && md && md.source_order_id === od1);

      // Plus refunded while a single-edition order of the same turma stands: the access to the
      // first edition stays, the second edition does NOT (the remaining order never paid for it).
      const ux1 = await user("ux1");
      const oxPlus = await order(ux1, A4, plusA4);
      const oxInd = await order(ux1, A4, await individual(A4));
      await member(ux1, A4, { product_id: plusA4, rollover_to_cohort_id: B, source_order_id: oxPlus });
      const rx1 = (await tx`select revoke_membership_for_order(${oxPlus}) r`)[0].r;
      const [mx1] = await row(ux1);
      check("Plus refunded, single-edition order stands: first edition kept, the passage to the second is REMOVED",
        rx1.result === "kept" && mx1.cohort_id === A4 && mx1.rollover_to_cohort_id === null &&
        mx1.product_id === (await individual(A4)) && mx1.source_order_id === oxInd);

      // same, but the Plus row had already passed to the second edition: it is removed
      const ux2 = await user("ux2");
      const oyPlus = await order(ux2, A1, plusA1);
      await order(ux2, A1, await individual(A1));
      await member(ux2, B, { product_id: plusA1, rolled_over_from_cohort_id: A1, source_order_id: oyPlus });
      const rx2 = (await tx`select revoke_membership_for_order(${oyPlus}) r`)[0].r;
      check("Plus refunded AFTER the passage, single-edition order of the first turma stands: the second edition is removed",
        rx2.removed === 1 && (await row(ux2)).length === 0);

      // the single-edition order refunded while the Plus order stands: nothing is lost
      const ux3 = await user("ux3");
      const ozPlus = await order(ux3, A4, plusA4);
      const ozInd = await order(ux3, A4, await individual(A4));
      await member(ux3, A4, { product_id: plusA4, rollover_to_cohort_id: B, source_order_id: ozPlus });
      await tx`select revoke_membership_for_order(${ozInd})`;
      const [mx3] = await row(ux3);
      check("single-edition duplicate refunded while the Plus order stands: the Plus membership is intact",
        mx3.product_id === plusA4 && mx3.rollover_to_cohort_id === B && mx3.source_order_id === ozPlus);

      // the student bought the second edition separately: refunding the first leaves it alone
      const us = await user("us");
      const os1 = await order(us, A4, await individual(A4));
      const os2 = await order(us, B, await individual(B));
      await member(us, A4, { product_id: await individual(A4), source_order_id: os1 });
      await member(us, B, { product_id: await individual(B), source_order_id: os2 });
      const rs = (await tx`select revoke_membership_for_order(${os1}) r`)[0].r;
      const left = await row(us);
      check("refund of one turma never removes another turma paid with another order",
        rs.removed === 1 && left.length === 1 && left[0].cohort_id === B);

      // older membership without source_order_id (granted before the column existed)
      const uo = await user("uo");
      const oo = await order(uo, A4, await individual(A4));
      await member(uo, A4, {});
      const ro = (await tx`select revoke_membership_for_order(${oo}) r`)[0].r;
      check("refund still removes an older membership that carries no order link", ro.removed === 1 && (await row(uo)).length === 0);

      // ── admin upgrade ─────────────────────────────────────────────────────
      const uu = await user("uu");
      const ou = await order(uu, A4, await individual(A4));
      await member(uu, A4, { product_id: await individual(A4), source_order_id: ou });
      const up1 = (await tx`select admin_upgrade_membership_to_plus(${uu}, ${plusA4}::smallint) r`)[0].r;
      const [mu] = await row(uu);
      check("admin upgrade: same row, now Plus with the passage pending, order link kept, no new order",
        (await row(uu)).length === 1 && mu.product_id === plusA4 && mu.rollover_to_cohort_id === B &&
        mu.source_order_id === ou && up1.previous_product_id === (await individual(A4)) &&
        (await tx`select count(*)::int n from orders where user_id = ${uu}`)[0].n === 1);
      const refused = async (uid, product) => {
        let code = null;
        await tx.savepoint(async (sp) => {
          await sp`select admin_upgrade_membership_to_plus(${uid}, ${product}::smallint)`;
        }).catch((e) => { code = e.message; });
        return code;
      };
      check("admin upgrade refused twice / for a student of another turma / for a non-Plus product",
        /ALREADY_HAS_PASSAGE/.test(await refused(uu, plusA4)) &&
        /NOT_IN_FIRST_EDITION/.test(await refused(ui, plusA4)) &&
        /NOT_A_PLUS_PRODUCT/.test(await refused(ui, await individual(A4))));
      check("admin upgrade refused when the student already holds the second edition",
        /ALREADY_IN_SECOND_EDITION/.test(await (async () => {
          const ux = await user("ux");
          await member(ux, A4, {}); await member(ux, B, {});
          return refused(ux, plusA4);
        })()));

      // ── etapa 3: the MedHelp 60D checklist per cycle ──────────────────────
      const ciclos = fs.readFileSync(path.join(root, "schema-patch-medhelp60-ciclos.sql"), "utf8");
      await tx.unsafe(ciclos);
      const uc = await user("uc");
      await member(uc, A1, { product_id: plusA1, rollover_to_cohort_id: B });
      // first cycle: two ticks, stored the way the old code stored them (no cycle yet)
      await tx`insert into medhelp60_checks (user_id, item_key, checked_at) values
               (${uc}, 'formula:1', now() - interval '20 days'), (${uc}, 'sim:1', now() - interval '15 days')`;
      await tx`select * from apply_promotion_rollovers(${uc})`;
      // a tick made after the passage by code that predates the patch (cycle 0)
      await tx`insert into medhelp60_checks (user_id, item_key, checked_at) values (${uc}, 'formula:2', now() + interval '1 minute')`;
      await tx.unsafe(ciclos); // the patch files the existing ticks
      const byCycle = async () => Object.fromEntries((await tx`
        select cycle_cohort_id c, array_agg(item_key order by item_key) k from medhelp60_checks where user_id = ${uc} group by 1`)
        .map((r) => [r.c, r.k]));
      let cy = await byCycle();
      check("existing ticks are filed under the turma the student was on when each was made",
        JSON.stringify(cy[A1]) === JSON.stringify(["formula:1", "sim:1"]) && JSON.stringify(cy[B]) === JSON.stringify(["formula:2"]),
        JSON.stringify(cy));
      // second cycle: the same item can be ticked again, as the student, without touching the first
      await as(uc, async () => {
        await tx`set local role authenticated`;
        await tx`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values (${uc}, ${B}, 'formula:1')`;
        await tx`delete from medhelp60_checks where user_id = ${uc} and cycle_cohort_id = ${B} and item_key = 'formula:2'`;
        await tx`reset role`;
      });
      cy = await byCycle();
      check("second cycle starts blank and is ticked on its own; the first cycle's ticks are intact",
        JSON.stringify(cy[A1]) === JSON.stringify(["formula:1", "sim:1"]) && JSON.stringify(cy[B]) === JSON.stringify(["formula:1"]),
        JSON.stringify(cy));
      let otherRefused = false;
      await tx.savepoint(async (sp) => {
        await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: u2, role: "authenticated" })}, true)`;
        await sp`set local role authenticated`;
        await sp`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values (${uc}, ${B}, 'sim:2')`;
      }).catch(() => { otherRefused = true; });
      check("a student still cannot write another student's checklist", otherRefused);

      // ── "X de Y itens" of a finished cycle, consolidated at the passage (Karina 2026-11-28) ──
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-medhelp60-totais-ciclo.sql"), "utf8"));
      const setItems = (keys) => tx`update medhelp60_edition_items set item_keys = ${tx.json(keys)}, updated_at = now()`;
      await setItems(["formula:1", "formula:2", "memore:5", "sim:1", "sim-correcao:1"]);
      const ut = await user("ut");
      await member(ut, A1, { product_id: plusA1, rollover_to_cohort_id: B });
      // formula:99 was ticked and its material removed before the cycle closed: not an item of the edition any more
      await tx`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values
               (${ut}, ${A1}, 'formula:1'), (${ut}, ${A1}, 'sim:1'), (${ut}, ${A1}, 'formula:99')`;
      await tx`select * from apply_promotion_rollovers(${ut})`;
      const totals = async () => (await tx`select * from medhelp60_cycle_totals where user_id = ${ut}`);
      let tt = await totals();
      const shape = (r) => r && [r.formula_ticked, r.formula_total, r.memore_ticked, r.memore_total, r.simulados_ticked, r.simulados_total, r.correcoes_ticked, r.correcoes_total].join(",");
      check("the passage consolidates the cycle that ended: ticked and total per kind, under the first turma",
        tt.length === 1 && Number(tt[0].cycle_cohort_id) === A1 && shape(tt[0]) === "1,2,0,1,1,1,0,1", JSON.stringify(tt));
      // afterwards the 60D is updated (items added and removed) and the student ticks in the second cycle
      await setItems(["formula:1", "formula:3", "formula:4", "memore:5", "memore:6", "sim:1", "sim:2", "sim-correcao:1", "sim-correcao:2"]);
      await tx`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values (${ut}, ${B}, 'formula:3'), (${ut}, ${B}, 'sim:2')`;
      await tx`update user_cohort_memberships set joined_at = joined_at where user_id = ${ut}`;
      tt = await totals();
      check("the consolidated totals never move when the 60D is updated later or the second cycle is ticked",
        tt.length === 1 && shape(tt[0]) === "1,2,0,1,1,1,0,1", JSON.stringify(tt));
      let foreign = 0;
      await as(u2, async () => {
        await tx`set local role authenticated`;
        foreign = (await tx`select count(*)::int n from medhelp60_cycle_totals`)[0].n;
        await tx`reset role`;
      });
      check("a student reads only their own consolidated totals", foreign === 0, String(foreign));

      const grants = await tx`
        select p.proname, has_function_privilege('anon', p.oid, 'execute') anon,
               has_function_privilege('authenticated', p.oid, 'execute') auth
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname in
          ('membership_is_open','plus_passages_waiting','revoke_membership_for_order','admin_upgrade_membership_to_plus','apply_promotion_rollovers')`;
      check("the passage, refund and upgrade functions are not callable from the browser",
        grants.length === 5 && grants.every((g) => !g.anon && !g.auth));

      const failed = results.filter((r) => !r).length;
      console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
      if (failed) process.exitCode = 1;
      throw new Rollback();
    });
  } catch (e) {
    if (e instanceof Rollback) console.log("ROLLED BACK — nothing was kept");
    else { console.error(e); process.exitCode = 1; }
  } finally {
    await sql.end();
  }
})();
