// MedHelp 60D independente — ETAPA 7 (arquitetura do upgrade): proof on a TEST database, inside ONE transaction that
// is ALWAYS rolled back.
//
//   node scripts/60d-etapa7-cenarios.js                 the local Supabase (55322)
//   node scripts/60d-etapa7-cenarios.js --db <url>      another LOCAL copy — LOCAL HOSTS ONLY
//
// There is no --prod: rehearsals never run on production (Karina 2026-11-29). Requires the Etapa 1 and 3 patches.
// If the Etapa 7 patch is already in the database it is rolled back inside the transaction first, to measure
// "before" (that rollback is refused while upgrades are recorded: remove the screen data first with
// `node scripts/60d-etapa7-dados-locais.js --remover`).
//
// 1. Snapshot every existing student: enrollments, orders, progress, review, availability, the database's own
//    access answers AS each student, and the three functions the patch replaces.
// 2. Apply the patch (twice: idempotent), snapshot again: identical.
// 3. Scenarios with their own turmas, products, orders and students (zz-60d-et7-).
// 4. Remove the scenario data, apply the rollback, snapshot again: identical to step 1.
// Everything is rolled back at the end.

const fs = require("fs");
const path = require("path");
const postgres = require("postgres");

const args = process.argv.slice(2);
const root = path.join(__dirname, "..");
const i = args.indexOf("--db");
const url = i >= 0 ? args[i + 1] : "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost"].includes(host)) {
  console.error(`Refused: ${host} is not a local test database. This script never runs on production.`);
  process.exit(2);
}

const strip = (file) =>
  fs
    .readFileSync(path.join(root, file), "utf8")
    .replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "")
    .replace(/^\s*NOTIFY .*$/gim, "");

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? " — " + detail : ""}`);
};
const PREFIX = "zz-60d-et7-";
const PATCH = "schema-patch-60d-etapa7-upgrade.sql";
const ROLLBACK = "schema-patch-60d-etapa7-upgrade-rollback.sql";
const REPLACED = [
  "public.ucm_derive_access_level()",
  "public.revoke_membership_for_order(uuid)",
  "public.admin_upgrade_membership_to_plus(uuid,smallint)",
  "public.ucm_drop_module_releases()",
  "public.user_has_module_access(smallint)",
  "public.viewer_access()",
];
// Every record of a student that an upgrade must keep (Karina §6): history, completed activities, cronograma,
// simulado results, Fórmula, MemoreCards, spaced review, availability.
const PROGRESS = {
  medhelp60_checks: "cycle_cohort_id, item_key",
  lesson_completions: "lesson_id, page_id, completed_at",
  lesson_progress: "lesson_id, position_seconds",
  quiz_attempts: "id, question_id, page_id, is_correct, created_at",
  review_schedule: "item_type, item_id, ease_factor, interval_days, repetitions, due_date, last_reviewed_at, lapses, suspended",
  study_plans: "daily_minutes, available_days, recurring_off_days, weekly_hours, include_60d, preferred_content_types",
};

(async () => {
  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      // ── helpers ─────────────────────────────────────────────────────────
      const as = (uid) =>
        tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true),
                  set_config('request.jwt.claim.sub', ${uid}, true)`;
      const asServer = () =>
        tx`select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true)`;
      const fails = async (fn) => {
        try {
          await tx.savepoint(async (sp) => fn(sp));
          return null;
        } catch (e) {
          return String(e.message);
        }
      };
      /** The database's own access answers AS this student (what RLS and the app read). */
      const access = async (uid) =>
        tx.savepoint(async (sp) => {
          await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true),
                          set_config('request.jwt.claim.sub', ${uid}, true)`;
          await sp`set local role authenticated`;
          const [r] = await sp`select public.user_has_active_membership() full_prep,
                                      public.user_has_module_access(public.medhelp60_module_id()) m60,
                                      public.user_has_medhelp60_enrollment() only60`;
          await sp`reset role`;
          await sp`select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true)`;
          return `${r.full_prep}/${r.m60}/${r.only60}`;
        });
      const progressOf = async (uid) => {
        const out = {};
        for (const [t, cols] of Object.entries(PROGRESS)) {
          const [h] = await tx.unsafe(
            `select coalesce(md5(string_agg(x::text, '|' order by x::text)), '-') h from (select ${cols} from ${t} where user_id = $1) x`, [uid]);
          out[t] = h.h;
        }
        return JSON.stringify(out);
      };
      const ordersOf = async (uid) =>
        JSON.stringify(await tx`select id::text, status, amount_cents, base_amount_cents, discount_cents, product_id, cohort_id,
                                       md5(coalesce(product_snapshot::text, '')) snap
                                  from orders where user_id = ${uid} order by id`);
      const rowOf = async (uid, c) =>
        (await tx`select cohort_id, access_level, product_id, source_order_id::text src, joined_at, rollover_to_cohort_id,
                         access_extended_until::text ext
                    from user_cohort_memberships where user_id = ${uid} and cohort_id = ${c}`)[0] ?? null;

      const snapshot = async () => {
        const members = await tx`
          select m.user_id::text || ':' || m.cohort_id k,
                 coalesce(m.access_level, '-') || '/' || coalesce(m.product_id::text, '-') || '/' || coalesce(m.source_order_id::text, '-')
                   || '/' || coalesce(m.rollover_to_cohort_id::text, '-') || '/' || m.joined_at::text v
            from user_cohort_memberships m order by 1`;
        const users = [...new Set((await tx`select user_id::text u from user_cohort_memberships order by 1`).map((r) => r.u))];
        const per = {};
        for (const u of users) per[u] = `${await access(u)}|${await progressOf(u)}|${await ordersOf(u)}`;
        const [ord] = await tx`select count(*)::int n, md5(string_agg(id::text || status || amount_cents, ',' order by id)) h from orders`;
        const defs = {};
        for (const f of REPLACED) defs[f] = (await tx`select pg_get_functiondef(${f}::regprocedure) d`)[0].d.replace(/\r/g, "");
        return {
          members: Object.fromEntries(members.map((m) => [m.k, m.v])),
          per,
          orders: `${ord.n}:${ord.h}`,
          defs,
        };
      };
      const diffKeys = (a, b) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]);

      // ── 0. prerequisites ────────────────────────────────────────────────
      const has = async (q) => (await tx.unsafe(q)).length > 0;
      if (!(await has(`select 1 from information_schema.columns where table_name = 'user_cohort_memberships' and column_name = 'access_level'`)))
        throw new Error("the Etapa 1 patch is not in this database");
      if (!(await has(`select 1 from pg_proc where proname = 'medhelp60_purchase_block'`)))
        throw new Error("the Etapa 3 patch is not in this database");
      if (await has(`select 1 from pg_class where relname = 'medhelp60_upgrades'`)) {
        console.log("(the database already has the Etapa 7 patch: removing it inside the transaction to measure 'before')");
        await tx.unsafe(strip(ROLLBACK));
      }

      // ── 1–2. before / after the patch ───────────────────────────────────
      const before = await snapshot();
      await tx.unsafe(strip(PATCH));
      await tx.unsafe(strip(PATCH)); // idempotent
      const after = await snapshot();
      const dm = diffKeys(before.members, after.members);
      check(`existing enrollments (${Object.keys(before.members).length}): level, product, order, passage and date identical after the patch`,
        dm.length === 0, dm.slice(0, 5).join("; "));
      const dpz = diffKeys(before.per, after.per);
      check(`existing students (${Object.keys(before.per).length}): access answers, progress, review, availability and orders identical after the patch`,
        dpz.length === 0, dpz.slice(0, 3).join("; "));
      check("existing orders identical after the patch (count, status, amount)", before.orders === after.orders);
      check("the patch applies twice without error (idempotent)", true);

      // ── grants ──────────────────────────────────────────────────────────
      const [g] = await tx`select
          has_function_privilege('authenticated', 'public.admin_upgrade_medhelp60_to_completo(uuid,smallint,uuid,text,uuid)', 'EXECUTE') a1,
          has_function_privilege('anon', 'public.admin_upgrade_medhelp60_to_completo(uuid,smallint,uuid,text,uuid)', 'EXECUTE') a2,
          has_function_privilege('authenticated', 'public.admin_undo_medhelp60_upgrade(uuid,smallint,uuid,text)', 'EXECUTE') a3,
          has_function_privilege('authenticated', 'public.medhelp60_upgrade_back_to_60d(bigint,uuid)', 'EXECUTE') a4,
          has_function_privilege('service_role', 'public.admin_upgrade_medhelp60_to_completo(uuid,smallint,uuid,text,uuid)', 'EXECUTE') s1,
          has_table_privilege('authenticated', 'public.medhelp60_upgrades', 'SELECT') t1,
          has_table_privilege('anon', 'public.medhelp60_upgrades', 'SELECT') t2,
          has_table_privilege('service_role', 'public.medhelp60_upgrades', 'SELECT') t3,
          has_table_privilege('service_role', 'public.medhelp60_upgrades', 'INSERT') t4,
          has_table_privilege('service_role', 'public.medhelp60_upgrades', 'UPDATE') t5,
          has_table_privilege('service_role', 'public.medhelp60_upgrades', 'DELETE') t6,
          (select relrowsecurity from pg_class where oid = 'public.medhelp60_upgrades'::regclass) rls`;
      check("server only: the browser roles cannot run the upgrade / undo nor read the records",
        !g.a1 && !g.a2 && !g.a3 && !g.a4 && !g.t1 && !g.t2 && g.rls, JSON.stringify(g));
      check("the service role (admin screen) runs the functions and only READS the records; every write goes through them",
        g.s1 && g.t3 && !g.t4 && !g.t5 && !g.t6, JSON.stringify(g));

      // ── 3. fixtures ─────────────────────────────────────────────────────
      await asServer();
      // A turma whose exam is `exam` days away; its MedHelp 60D opens at exam - 60.
      const cohort = async (name, exam, endsInDays = exam + 2) => {
        const [c] = await tx`
          insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active)
          values (${PREFIX + name}, ${PREFIX + name}, (br_today() + ${exam}::int), true,
                  now() - interval '300 days', now() + (${endsInDays}::int * interval '1 day'), true)
          returning id`;
        await tx`insert into cohort_module_access (cohort_id, content_module_id, unlock_date)
                 select ${c.id}, medhelp60_module_id(), (br_today() + ${exam}::int - 60)
                 on conflict (cohort_id, content_module_id) do update set unlock_date = excluded.unlock_date`;
        // (the turma trigger may have created the row already: the upsert above sets the date either way)
        return c.id;
      };
      const user = async (name, role = null) => {
        const [u] = await tx`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
                  values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                          ${PREFIX + name + "@cenario.test"}, now(), now()) returning id`;
        await tx`insert into profiles (id, email) values (${u.id}, ${PREFIX + name + "@cenario.test"}) on conflict (id) do nothing`;
        if (role) await tx`update profiles set role = ${role} where id = ${u.id}`;
        return u.id;
      };
      const product60 = async (cohortId) =>
        (await tx`insert into revalida_products ${tx({
          slug: `${PREFIX}60d-${cohortId}`, kind: "medhelp_60d", name: "MedHelp 60D", first_cohort_id: cohortId,
          price_cents: 109700, status: "published",
        })} returning id`)[0].id;
      const regularOf = async (cohortId) =>
        (await tx`select id from revalida_products where kind = 'revalida' and first_cohort_id = ${cohortId}`)[0].id;
      // Written with its final status (at most ONE pending Pix and ONE pending card per student and turma exist).
      const order = async (uid, cohortId, pid, kind = "medhelp_60d", status = "paid", method = "credit_card") => {
        const [o] = await tx`insert into orders ${tx({
          user_id: uid, cohort_id: cohortId, amount_cents: 89700, base_amount_cents: 89700, payment_method: method,
          status, product_id: pid, internal_test: true,
          product_snapshot: { v: 1, product: { id: pid, kind } },
        })} returning id`;
        return o.id;
      };
      /** A real MedHelp 60D purchase: a paid 60D order and the enrollment it creates (level derived by the database). */
      const buy60 = async (uid, cohortId, pid, { bypassSaleGuard = false } = {}) => {
        // An edition whose exam / access already ended is no longer on sale: its order is written as it would have
        // been while on sale (the guard is switched off for that insert only, inside this rolled-back transaction).
        if (bypassSaleGuard) await tx`alter table orders disable trigger orders_medhelp60_guard_trg`;
        const oid = await order(uid, cohortId, pid);
        if (bypassSaleGuard) await tx`alter table orders enable trigger orders_medhelp60_guard_trg`;
        await tx`insert into user_cohort_memberships ${tx({ user_id: uid, cohort_id: cohortId, source_order_id: oid })}`;
        return oid;
      };
      const upgrade = (sp, uid, c, actor, reason = "Upgrade autorizado (teste)", upOrder = null) =>
        sp`select admin_upgrade_medhelp60_to_completo(${uid}::uuid, ${c}::smallint, ${actor}::uuid, ${reason}, ${upOrder}::uuid) r`;
      const undo = (sp, uid, c, actor, reason = "Desfeito (teste)") =>
        sp`select admin_undo_medhelp60_upgrade(${uid}::uuid, ${c}::smallint, ${actor}::uuid, ${reason}) r`;
      const revoke = async (oid) => {
        await tx`update orders set status = 'refunded' where id = ${oid}`; // the refund route / webhook flips it first
        return (await tx`select revoke_membership_for_order(${oid}::uuid) r`)[0].r;
      };
      const rec = async (uid, c) =>
        (await tx`select * from medhelp60_upgrades where user_id = ${uid} and cohort_id = ${c} order by id desc limit 1`)[0] ?? null;
      const audits = async (uid, action) =>
        (await tx`select count(*)::int n from admin_audit_log where target_user_id = ${uid} and action = ${action}`)[0].n;

      // Editions: X = 60D opens in 30 days (pre-sale), Y = 60D open (exam in 30 days), Z = another edition (exam in
      // 200 days), W = an old edition whose access ended.
      const X = await cohort("x-antes", 90);
      const Y = await cohort("y-aberto", 30);
      const Z = await cohort("z-outra", 200);
      const W = await cohort("w-antiga", -30, -10);
      await tx`update site_settings set value = 'true' where key = 'medhelp60_independente_ativo'`;
      const PX = await product60(X);
      const PY = await product60(Y);
      const PZ = await product60(Z);
      await tx`update revalida_products set sales_authorized = true where id in (${PX}, ${PY}, ${PZ})`;
      const regY = await regularOf(Y);
      const regW = await regularOf(W);

      const uSuper = await user("super", "super_admin");
      const uBilling = await user("billing", "billing_admin");
      const uSupport = await user("support", "support_admin");
      const uMember = await user("membro");

      // Real study material for the progress fixtures.
      const [mat] = await tx`select
          (select p.id from pages p where p.status = 'publish' and p."view" = 'formula' and p.type = 'plain-content'
             and exists (select 1 from lessons l where l.page_id = p.id) order by p.id limit 1) formula,
          (select p.id from pages p where p.status = 'publish' and p."view" = 'revalida-up' order by p.id limit 1) ru,
          (select q.id from quiz_questions q join pages p on p.id = q.page_id where p.status = 'publish' and p."view" = 'simulados'
             and p.content_module_id = medhelp60_module_id() order by q.id limit 1) simq`;
      const F = Number(mat.formula);
      const RU = Number(mat.ru);
      const [{ lid }] = await tx`select id lid from lessons where page_id = ${F} order by position, id limit 1`;
      const [simPage] = mat.simq ? await tx`select page_id from quiz_questions where id = ${mat.simq}` : [null];
      const progress = async (uid, c) => {
        await tx`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values
                   (${uid}, ${c}, ${"formula:" + F}), (${uid}, ${c}, ${"memore:" + RU})`;
        await tx`insert into lesson_completions (user_id, lesson_id, page_id) values (${uid}, ${lid}, ${F})`;
        await tx`insert into review_schedule (user_id, item_type, item_id, repetitions, interval_days, due_date) values
                   (${uid}, 'formula', ${F}, 1, 3, br_today() + 3), (${uid}, 'memorecard', ${RU}, 1, 3, br_today() + 3)`;
        await tx`insert into study_plans (user_id, daily_minutes, available_days, recurring_off_days) values (${uid}, 120, 62, 0)`;
        if (mat.simq) {
          await tx`insert into quiz_attempts (user_id, question_id, page_id, is_correct) values (${uid}, ${mat.simq}, ${simPage.page_id}, false)`;
        }
      };

      // ── A. who may run it ───────────────────────────────────────────────
      const uA = await user("antes");
      const oA = await buy60(uA, X, PX);
      check("fixture: a 60D purchase gives ONE enrollment at level medhelp_60d with its product and order",
        (await rowOf(uA, X))?.access_level === "medhelp_60d" && (await rowOf(uA, X))?.product_id === PX && (await rowOf(uA, X))?.src === oA);
      for (const [who, actor] of [["billing_admin", uBilling], ["support_admin", uSupport], ["member", uMember]]) {
        check(`a ${who} cannot run the upgrade (FORBIDDEN, decided by the database)`,
          /FORBIDDEN/.test((await fails((sp) => upgrade(sp, uA, X, actor))) ?? ""));
      }
      check("an upgrade without a reason is refused (REASON_REQUIRED)",
        /REASON_REQUIRED/.test((await fails((sp) => upgrade(sp, uA, X, uSuper, "  "))) ?? ""));
      check("nothing was written by the refused attempts",
        (await rowOf(uA, X))?.access_level === "medhelp_60d" && (await rec(uA, X)) === null && (await audits(uA, "membership_upgrade_medhelp60")) === 0);

      // ── B. upgrade BEFORE the opening of the intensive ──────────────────
      const rowA0 = await rowOf(uA, X);
      const ordA0 = await ordersOf(uA);
      check("before the opening, 60D-only: no full preparation, MedHelp 60D still closed", (await access(uA)) === "false/false/true");
      const [rA] = await upgrade(tx, uA, X, uSuper, "Aluno pediu a preparação completa antes da abertura");
      const rowA1 = await rowOf(uA, X);
      check("upgrade before the opening: the SAME enrollment (same edition, same date of enrollment) becomes 'completo'",
        rowA1.access_level === "completo" && String(rowA1.joined_at) === String(rowA0.joined_at)
        && (await tx`select count(*)::int n from user_cohort_memberships where user_id = ${uA}`)[0].n === 1, JSON.stringify(rowA1));
      check("…the enrollment keeps the 60D product and the 60D order it was bought with (commercial conditions as contracted)",
        rowA1.product_id === PX && rowA1.src === oA);
      check("…no order is created or changed (values, products, conditions)", (await ordersOf(uA)) === ordA0);
      check("…the full preparation is released now; the MedHelp 60D module opens on its date, as for a regular student",
        (await access(uA)) === "true/false/false", await access(uA));
      const recA = await rec(uA, X);
      check("…a record: student, edition, origin order and product, phase 'before_opening', who, why, the enrollment before",
        recA.status === "active" && recA.origin_order_id === oA && recA.origin_product_id === PX && recA.phase_at_upgrade === "before_opening"
        && recA.performed_by === uSuper && /antes da abertura/.test(recA.reason) && recA.membership_before.row.access_level === "medhelp_60d"
        && rA.r.upgrade_id === Number(recA.id));
      check("…and the panel's history (admin_audit_log) in the same transaction", (await audits(uA, "membership_upgrade_medhelp60")) === 1);
      check("a second upgrade of the same enrollment is refused (ALREADY_UPGRADED)",
        /ALREADY_UPGRADED/.test((await fails((sp) => upgrade(sp, uA, X, uSuper))) ?? ""));

      // ── C/D. upgrade DURING access, progress preserved ──────────────────
      const uD = await user("durante");
      const oD = await buy60(uD, Y, PY);
      await progress(uD, Y);
      // A never-re-lock release (the opening had come, then the exam was postponed) — must survive an undo.
      await tx`insert into module_access_releases (user_id, cohort_id, content_module_id, released_on, reason)
               values (${uD}, ${Y}, medhelp60_module_id(), br_today() - 5, 'teste')`;
      const progD0 = await progressOf(uD);
      const relBefore = JSON.stringify(await tx`select content_module_id, released_on::text, reason from module_access_releases where user_id = ${uD}`);
      const ordD0 = await ordersOf(uD);
      check("during access, 60D-only: MedHelp 60D open, full preparation closed", (await access(uD)) === "false/true/true");
      await upgrade(tx, uD, Y, uSuper, "Upgrade durante o período de acesso");
      check("upgrade during access: full preparation AND MedHelp 60D open", (await access(uD)) === "true/true/false", await access(uD));
      check("…phase recorded 'during_access'", (await rec(uD, Y)).phase_at_upgrade === "during_access");
      check("…progress preserved: cronograma ticks, completed activities, simulado results, Fórmula, MemoreCards, spaced review, availability",
        (await progressOf(uD)) === progD0);
      check("…orders untouched", (await ordersOf(uD)) === ordD0);
      check("…the cronograma ticks stay in the same cycle (the edition), so the regular 60D page and Meu Plano read them",
        (await tx`select count(*)::int n from medhelp60_checks where user_id = ${uD} and cycle_cohort_id = ${Y}`)[0].n === 2);
      check("…an intensive MemoreCards / Fórmula tick creates NO completion of the regular content of the theme (Revalida Up page not concluded)",
        (await tx`select count(*)::int n from lesson_completions lc join lessons l on l.id = lc.lesson_id
                   where lc.user_id = ${uD} and l.page_id = ${RU}`)[0].n === 0);
      check("…Meu Plano finds the enrollment (level set) and the exam date of the edition",
        (await tx`select count(*)::int n from user_cohort_memberships m join cohorts c on c.id = m.cohort_id
                   where m.user_id = ${uD} and m.access_level is not null and c.test_date is not null`)[0].n === 1);

      // ── D2. a never-re-lock release survives the upgrade (Etapa 7 §8) ──────
      // The 60D was open, the exam was postponed (the unlock date moved into the future, the release recorded),
      // then the student is upgraded: the MedHelp 60D they already had stays open.
      const CPost = await cohort("p-adiado", 30);
      const PPost = await product60(CPost);
      await tx`update revalida_products set sales_authorized = true where id = ${PPost}`;
      const uPost = await user("adiado");
      await buy60(uPost, CPost, PPost);
      check("postponement fixture: 60D-only, MedHelp 60D open", (await access(uPost)) === "false/true/true", await access(uPost));
      await tx`update cohort_module_access set unlock_date = br_today() + 20 where cohort_id = ${CPost} and content_module_id = medhelp60_module_id()`;
      const relPost = async () => (await tx`select count(*)::int n from module_access_releases where user_id = ${uPost} and cohort_id = ${CPost}`)[0].n;
      check("…the postponement records the release and the 60D stays open", (await relPost()) === 1 && (await access(uPost)) === "false/true/true",
        `${await relPost()} ${await access(uPost)}`);
      await upgrade(tx, uPost, CPost, uSuper, "Upgrade depois do adiamento");
      check("upgrade after a postponement: phase 'during_access'", (await rec(uPost, CPost)).phase_at_upgrade === "during_access");
      check("…the release survives the level change and the MedHelp 60D stays open with the full preparation",
        (await relPost()) === 1 && (await access(uPost)) === "true/true/false", `${await relPost()} ${await access(uPost)}`);
      const viewerPost = await tx.savepoint(async (sp) => {
        await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uPost, role: "authenticated" })}, true),
                        set_config('request.jwt.claim.sub', ${uPost}, true)`;
        await sp`set local role authenticated`;
        const [r] = await sp`select medhelp60_open from public.viewer_access() where cohort_id = ${CPost}`;
        await sp`reset role`;
        await sp`select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true)`;
        return r?.medhelp60_open;
      });
      check("…and the app's answer (viewer_access.medhelp60_open, read by get60dAccess) agrees", viewerPost === true, String(viewerPost));
      const uRP = await user("regular-adiado");
      await tx`insert into user_cohort_memberships ${tx({ user_id: uRP, cohort_id: CPost, product_id: await regularOf(CPost), access_level: "completo" })}`;
      check("a regular full-preparation student of the postponed edition: no release, MedHelp 60D closed until the new date (unchanged)",
        (await tx`select count(*)::int n from module_access_releases where user_id = ${uRP}`)[0].n === 0
        && (await access(uRP)) === "true/false/false", await access(uRP));

      // ── E. the rule stays: only an active upgrade makes a 60D-order row 'completo' ──
      const uW = await user("escritor");
      await buy60(uW, Y, PY);
      await tx`update user_cohort_memberships set access_level = 'completo' where user_id = ${uW} and cohort_id = ${Y}`;
      await tx`update user_cohort_memberships set product_id = ${regY}, access_level = 'completo' where user_id = ${uW} and cohort_id = ${Y}`;
      check("a writer that sets 'completo' (or another product) on a 60D-order row without an upgrade is overridden (Etapa 3 rule)",
        (await rowOf(uW, Y)).access_level === "medhelp_60d" && (await rowOf(uW, Y)).product_id === PY);
      check("the record cannot be rewritten (reason) while active",
        /MEDHELP60_UPGRADE_IMMUTABLE/.test((await fails((sp) => sp`update medhelp60_upgrades set reason = 'outro' where user_id = ${uD}`)) ?? ""));

      // ── F. refusals ─────────────────────────────────────────────────────
      const uR = await user("regular");
      await tx`insert into user_cohort_memberships ${tx({ user_id: uR, cohort_id: Y, product_id: regY })}`;
      check("a regular student is not a 60D enrollment (NOT_A_MEDHELP60_ENROLLMENT)",
        /NOT_A_MEDHELP60_ENROLLMENT/.test((await fails((sp) => upgrade(sp, uR, Y, uSuper))) ?? ""));
      check("no enrollment in that edition (NOT_FOUND) — an upgrade never creates an enrollment in another edition",
        /NOT_FOUND/.test((await fails((sp) => upgrade(sp, uD, Z, uSuper))) ?? ""));
      const uN = await user("sem-pedido");
      await tx`insert into user_cohort_memberships ${tx({ user_id: uN, cohort_id: Y, access_level: "medhelp_60d" })}`;
      check("a 60D enrollment with no paid 60D order behind it is refused (ORIGIN_ORDER_NOT_PAID)",
        /ORIGIN_ORDER_NOT_PAID/.test((await fails((sp) => upgrade(sp, uN, Y, uSuper))) ?? ""));
      const uP = await user("passagem");
      await buy60(uP, Y, PY);
      await tx`update user_cohort_memberships set rollover_to_cohort_id = ${Z} where user_id = ${uP}`;
      check("an enrollment with a passage programmed is refused (HAS_PASSAGE)",
        /HAS_PASSAGE/.test((await fails((sp) => upgrade(sp, uP, Y, uSuper))) ?? ""));
      const E = await cohort("e-prova-passou", -1, 5); // exam yesterday, turma open 5 more days
      const PE = await product60(E);
      await tx`update revalida_products set sales_authorized = true where id = ${PE}`;
      const uE = await user("encerrado");
      await buy60(uE, E, PE, { bypassSaleGuard: true });
      check("after the 60D access ended (exam held) the upgrade is refused (MEDHELP60_ENROLLMENT_ENDED)",
        /MEDHELP60_ENROLLMENT_ENDED/.test((await fails((sp) => upgrade(sp, uE, E, uSuper))) ?? ""));
      const T = await cohort("t-turma-fechada", 20, -1); // exam ahead, turma access period already over
      const PT = await product60(T);
      await tx`update revalida_products set sales_authorized = true where id = ${PT}`;
      const uT = await user("turma-fechada");
      await buy60(uT, T, PT, { bypassSaleGuard: true });
      check("an edition whose access period ended is refused (EDITION_ENDED)",
        /EDITION_ENDED/.test((await fails((sp) => upgrade(sp, uT, T, uSuper))) ?? ""));
      const uO = await user("outra-matricula");
      await buy60(uO, Y, PY);
      await tx`insert into user_cohort_memberships ${tx({ user_id: uO, cohort_id: Z, access_level: "completo" })}`;
      check("one student, one enrollment: another enrollment in force refuses the upgrade (OTHER_ENROLLMENT_IN_FORCE)",
        /OTHER_ENROLLMENT_IN_FORCE/.test((await fails((sp) => upgrade(sp, uO, Y, uSuper))) ?? ""));
      // The optional upgrade order: paid, the student's own, this edition, not a 60D order, used once.
      const uQ = await user("pedido-upgrade");
      const oQ = await buy60(uQ, Y, PY);
      const pendingQ = await order(uQ, Y, regY, "revalida", "pending");
      const otherUser = await order(uR, Y, regY, "revalida");
      const otherEdition = await order(uQ, Z, await regularOf(Z), "revalida");
      for (const [label, oid] of [["a pending order", pendingQ], ["another student's order", otherUser],
        ["an order of another edition", otherEdition], ["the 60D order itself", oQ]]) {
        check(`upgrade order: ${label} is refused (UPGRADE_ORDER_INVALID)`,
          /UPGRADE_ORDER_INVALID/.test((await fails((sp) => upgrade(sp, uQ, Y, uSuper, "x".repeat(5), oid))) ?? ""));
      }

      // ── H. administrative undo ──────────────────────────────────────────
      check("billing_admin cannot undo (FORBIDDEN)", /FORBIDDEN/.test((await fails((sp) => undo(sp, uD, Y, uBilling))) ?? ""));
      await undo(tx, uD, Y, uSuper, "Aluno desistiu do upgrade");
      check("undo: the same enrollment goes back to MedHelp 60D independente, same product and order",
        (await rowOf(uD, Y)).access_level === "medhelp_60d" && (await rowOf(uD, Y)).product_id === PY && (await rowOf(uD, Y)).src === oD);
      check("…access back to exactly the 60D (no full preparation)", (await access(uD)) === "false/true/true", await access(uD));
      check("…progress, review and availability identical; orders untouched", (await progressOf(uD)) === progD0 && (await ordersOf(uD)) === ordD0);
      check("…the never-re-lock release it had before the upgrade is back",
        JSON.stringify(await tx`select content_module_id, released_on::text, reason from module_access_releases where user_id = ${uD}`) === relBefore
        && relBefore !== "[]");
      const recD = await rec(uD, Y);
      check("…the record is closed 'undone' (who, when, why) and kept; audit written",
        recD.status === "undone" && recD.closed_reason === "admin_undo" && recD.closed_by === uSuper && recD.closed_at != null
        && (await audits(uD, "membership_upgrade_medhelp60_undone")) === 1);
      check("a closed record is history: it cannot be changed",
        /MEDHELP60_UPGRADE_CLOSED/.test((await fails((sp) => sp`update medhelp60_upgrades set status = 'active', closed_at = null, closed_reason = null where id = ${recD.id}`)) ?? ""));
      await upgrade(tx, uD, Y, uSuper, "Novo upgrade depois de desfeito");
      check("the student can be upgraded again later (a new record; the old one stays)",
        (await rowOf(uD, Y)).access_level === "completo"
        && (await tx`select count(*)::int n from medhelp60_upgrades where user_id = ${uD}`)[0].n === 2);

      // ── I. refund / cancellation after the upgrade (no upgrade order) ───
      const others0 = JSON.stringify(await tx`select user_id::text, cohort_id, access_level from user_cohort_memberships
                                               where user_id <> ${uA} order by 1, 2`);
      const ordA1 = await ordersOf(uA);
      const r1 = await revoke(oA);
      check("refund of the 60D order after an upgrade that stood on it alone: the enrollment is removed",
        r1.result === "revoked" && r1.removed === 1 && (await rowOf(uA, X)) === null && (await access(uA)) === "false/false/false", JSON.stringify(r1));
      const recA2 = await rec(uA, X);
      check("…the upgrade is closed 'revoked' (origin_order_revoked, by that order) and KEPT as history; audit written",
        recA2.status === "revoked" && recA2.closed_reason === "origin_order_revoked" && recA2.closed_by_order_id === oA
        && (await audits(uA, "membership_upgrade_medhelp60_closed")) === 1);
      check("…the order keeps its value and product (only its status was set by the refund)",
        (await ordersOf(uA)) === ordA1.replace('"status":"paid"', '"status":"refunded"'));
      check("…no other student's enrollment was touched",
        JSON.stringify(await tx`select user_id::text, cohort_id, access_level from user_cohort_memberships where user_id <> ${uA} order by 1, 2`) === others0);
      check("a replayed upgrade of a removed enrollment is refused (NOT_FOUND)",
        /NOT_FOUND/.test((await fails((sp) => upgrade(sp, uA, X, uSuper))) ?? ""));

      // ── J/K. two orders: the 60D order and the upgrade's own order ──────
      const oQ2 = await order(uQ, Y, regY, "revalida"); // a paid order of the student for this edition (no rule creates one today)
      await upgrade(tx, uQ, Y, uSuper, "Upgrade com pedido próprio", oQ2);
      check("upgrade linked to its own paid order", (await rec(uQ, Y)).upgrade_order_id === oQ2 && (await rowOf(uQ, Y)).access_level === "completo");
      await undo(tx, uQ, Y, uSuper, "Desfeito para testar o pedido");
      check("an order that already paid for an upgrade cannot pay for another one (UPGRADE_ORDER_IN_USE)",
        /UPGRADE_ORDER_IN_USE/.test((await fails((sp) => upgrade(sp, uQ, Y, uSuper, "xxxx", oQ2))) ?? ""));
      const oQ3 = await order(uQ, Y, regY, "revalida");
      await upgrade(tx, uQ, Y, uSuper, "Upgrade com outro pedido próprio", oQ3);
      const progQ0 = await progressOf(uQ);
      const rJ = await revoke(oQ3); // chargeback of the upgrade order
      check("chargeback of the upgrade's own order: back to the 60D enrollment the 60D order still pays for (same row)",
        rJ.result === "downgraded" && (await rowOf(uQ, Y)).access_level === "medhelp_60d" && (await rowOf(uQ, Y)).src === oQ
        && (await access(uQ)) === "false/true/true", JSON.stringify(rJ));
      check("…progress identical; the upgrade closed 'upgrade_order_revoked'",
        (await progressOf(uQ)) === progQ0 && (await rec(uQ, Y)).closed_reason === "upgrade_order_revoked");
      check("…the 60D order is still paid and untouched",
        (await tx`select status from orders where id = ${oQ}`)[0].status === "paid");
      check("a refund of an order whose upgrade is already closed changes nothing",
        (await revoke(oQ2)).result === "upgrade_already_closed" && (await rowOf(uQ, Y)).access_level === "medhelp_60d");
      // Now the reverse: 60D order charged back while the upgrade's own order is paid.
      const uK = await user("dois-pedidos");
      const oK1 = await buy60(uK, Y, PY);
      const oK2 = await order(uK, Y, regY, "revalida");
      await upgrade(tx, uK, Y, uSuper, "Upgrade com pedido próprio", oK2);
      const rK1 = await revoke(oK1);
      check("chargeback of the 60D order while the upgrade's own order is paid: the full preparation stays (paid by that order)",
        rK1.result === "kept" && rK1.kept_by_order_id === oK2 && (await rowOf(uK, Y)).access_level === "completo"
        && (await rowOf(uK, Y)).src === oK2 && (await access(uK)) === "true/true/false", JSON.stringify(rK1));
      const rK2 = await revoke(oK2);
      check("…then the refund of that order too: nothing pays for the enrollment any more → removed, upgrade closed",
        rK2.result === "revoked" && (await rowOf(uK, Y)) === null && (await rec(uK, Y)).status === "revoked", JSON.stringify(rK2));

      // ── L. duplicate paid 60D orders (Etapa 3 rule kept under an upgrade) ──
      const uL = await user("duplicado");
      // Two pending orders (a card attempt and a Pix QR), both paid: finalize grants one and holds the other.
      const oL1 = await order(uL, Y, PY, "medhelp_60d", "pending");
      const oL2 = await order(uL, Y, PY, "medhelp_60d", "pending", "pix");
      await tx`update orders set status = 'paid' where id in (${oL1}, ${oL2})`;
      await tx`insert into user_cohort_memberships ${tx({ user_id: uL, cohort_id: Y, source_order_id: oL1 })}`;
      await upgrade(tx, uL, Y, uSuper, "Upgrade de aluno com pagamento duplicado");
      const rL = await revoke(oL1);
      check("refund of one of two paid 60D orders: the other keeps the enrollment, still upgraded",
        rL.result === "kept" && (await rowOf(uL, Y)).access_level === "completo" && (await rowOf(uL, Y)).src === oL2
        && (await rec(uL, Y)).status === "active", JSON.stringify(rL));

      // ── M. rights from other valid enrollments / other editions ────────
      const uM = await user("outras");
      const oMW = await order(uM, W, regW, "revalida");
      await tx`insert into user_cohort_memberships ${tx({ user_id: uM, cohort_id: W, source_order_id: oMW, product_id: regW })}`;
      const oMY = await buy60(uM, Y, PY);
      await upgrade(tx, uM, Y, uSuper, "Aluno de edição anterior");
      const wRow = JSON.stringify(await rowOf(uM, W));
      check("an ENDED enrollment of an older edition does not block the upgrade and is untouched by it",
        (await rowOf(uM, Y)).access_level === "completo" && wRow.includes('"access_level":"completo"'));
      await revoke(oMW);
      check("refund of the OLD edition's order never touches the upgraded enrollment",
        (await rowOf(uM, Y)).access_level === "completo" && (await rec(uM, Y)).status === "active");
      await tx`update orders set status = 'paid' where id = ${oMW}`;
      await tx`insert into user_cohort_memberships ${tx({ user_id: uM, cohort_id: W, source_order_id: oMW, product_id: regW })}`;
      await revoke(oMY);
      check("refund of the 60D order never touches the enrollment of the other edition",
        (await rowOf(uM, Y)) === null && JSON.stringify(await rowOf(uM, W)).includes('"access_level":"completo"'));
      check("the upgrade gives the full preparation of ITS edition only (no row created in another edition)",
        (await tx`select count(*)::int n from user_cohort_memberships where user_id = ${uD}`)[0].n === 1);

      // ── O. duplicate purchases after the upgrade ────────────────────────
      check("after the upgrade, a new 60D purchase of the same edition is blocked (MEDHELP60_HAS_FULL_PREPARATION)",
        (await tx`select medhelp60_purchase_block(${uD}::uuid, ${PY}::smallint) v`)[0].v === "MEDHELP60_HAS_FULL_PREPARATION");
      check("…and the database refuses the order itself",
        /MEDHELP60_HAS_FULL_PREPARATION/.test((await fails((sp) => sp`insert into orders ${sp({
          user_id: uD, cohort_id: Y, amount_cents: 89700, base_amount_cents: 89700, payment_method: "pix", status: "pending",
          product_id: PY, internal_test: true, product_snapshot: { v: 1, product: { id: PY, kind: "medhelp_60d" } },
        })}`)) ?? ""));

      // ── P. Revalida Plus rules ──────────────────────────────────────────
      const plusP = (await tx`select id, first_cohort_id from revalida_products where kind = 'revalida_plus' order by id limit 1`)[0];
      if (plusP) {
        const P60f = (await tx`select id from revalida_products where kind = 'medhelp_60d' and first_cohort_id = ${plusP.first_cohort_id}`)[0]?.id
          ?? (await product60(plusP.first_cohort_id));
        // A 60D is sold only with an official exam date (Etapa 8 §4, Karina 2026-12-09): the Plus's first edition is marked
        // official inside this rolled-back transaction, before the product is authorized.
        await tx`update cohorts set date_confirmed = true where id = ${plusP.first_cohort_id}`;
        await tx`update revalida_products set sales_authorized = true where id = ${P60f}`;
        const u60p = await user("plus-60d");
        const o60p = await order(u60p, plusP.first_cohort_id, P60f);
        await tx`insert into user_cohort_memberships ${tx({ user_id: u60p, cohort_id: plusP.first_cohort_id, source_order_id: o60p })}`;
        check("Revalida Plus upgrade of a 60D enrollment is refused (MEDHELP60_ENROLLMENT) — it would get a passage to another edition",
          /MEDHELP60_ENROLLMENT/.test((await fails((sp) => sp`select admin_upgrade_membership_to_plus(${u60p}::uuid, ${plusP.id}::smallint)`)) ?? ""));
        await upgrade(tx, u60p, plusP.first_cohort_id, uSuper, "Upgrade para teste do Plus");
        check("…also once upgraded to the full preparation (MEDHELP60_ENROLLMENT)",
          /MEDHELP60_ENROLLMENT/.test((await fails((sp) => sp`select admin_upgrade_membership_to_plus(${u60p}::uuid, ${plusP.id}::smallint)`)) ?? ""));
        const uPl = await user("plus-regular");
        await tx`insert into user_cohort_memberships ${tx({ user_id: uPl, cohort_id: plusP.first_cohort_id, access_level: "completo" })}`;
        await tx`select admin_upgrade_membership_to_plus(${uPl}::uuid, ${plusP.id}::smallint)`;
        const pl = await rowOf(uPl, plusP.first_cohort_id);
        check("Revalida Plus upgrade of an ordinary enrollment: exactly as before (Plus product + passage, level completo)",
          pl.product_id === plusP.id && pl.rollover_to_cohort_id != null && pl.access_level === "completo");
        const oPl = await order(uPl, plusP.first_cohort_id, plusP.id, "revalida_plus");
        await tx`update user_cohort_memberships set source_order_id = ${oPl} where user_id = ${uPl}`;
        const rPl = await revoke(oPl);
        check("refund of a Revalida Plus order: unchanged rule (enrollment removed)", rPl.result === "revoked" && (await rowOf(uPl, plusP.first_cohort_id)) === null);
      } else {
        check("(no Revalida Plus product in this database: Plus checks skipped)", true);
      }

      // ── Q. an enrollment removed by other means closes its upgrade ──────
      await tx`delete from user_cohort_memberships where user_id = ${uL} and cohort_id = ${Y}`;
      check("an enrollment removed by an admin closes its upgrade ('membership_removed')",
        (await rec(uL, Y)).status === "revoked" && (await rec(uL, Y)).closed_reason === "membership_removed");
      await tx`insert into user_cohort_memberships ${tx({ user_id: uL, cohort_id: Y, source_order_id: oL2 })}`;
      check("…so a later enrollment of the same edition is never upgraded by the old record", (await rowOf(uL, Y)).access_level === "medhelp_60d");

      // ── R. final audit (Karina 2026-12-09) ──────────────────────────────
      // What the first rounds left open: refunds in the opposite order, the extension of the access through every way
      // back to the 60D, the never-re-lock release on the upgrade-order refund path, what the database accepts TODAY as
      // the upgrade order (documented, not changed), and the undo's own refusals.
      /** A refund replayed or not: an error stays inside its savepoint, so the transaction lives on. */
      const faRefund = async (oid) => {
        try {
          return {
            r: await tx.savepoint(async (sp) => {
              await sp`update orders set status = 'refunded' where id = ${oid}`;
              return (await sp`select revoke_membership_for_order(${oid}::uuid) r`)[0].r;
            }),
          };
        } catch (e) {
          return { err: String(e.message) };
        }
      };
      /** viewer_access() AS this student: what the app reads (get60dAccess). */
      const faViewer = (uid, c) =>
        tx.savepoint(async (sp) => {
          await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true),
                          set_config('request.jwt.claim.sub', ${uid}, true)`;
          await sp`set local role authenticated`;
          const [r] = await sp`select access_level, is_open, access_ends_on::text ends_on, medhelp60_unlock_date::text unlock_on, medhelp60_open
                                 from public.viewer_access() where cohort_id = ${c}`;
          await sp`reset role`;
          await sp`select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true)`;
          return r ?? null;
        });
      const faReleases = async (uid, c) =>
        JSON.stringify(await tx`select content_module_id, released_on::text, recorded_at::text, reason from module_access_releases
                                 where user_id = ${uid} and cohort_id = ${c} order by content_module_id`);

      // R1. refunds in the opposite order: the upgrade's own order first, then the 60D order
      const faU1 = await user("aud-reembolso-inverso");
      const faO1 = await buy60(faU1, Y, PY);
      await progress(faU1, Y);
      const faProg1 = await progressOf(faU1);
      const faRow1 = JSON.stringify(await rowOf(faU1, Y));
      const faUp1 = await order(faU1, Y, regY, "revalida");
      await upgrade(tx, faU1, Y, uSuper, "Upgrade com pedido próprio (auditoria final)", faUp1);
      check("R1. fixture: a 60D student upgraded WITH its own paid order (full preparation, the record links the order)",
        (await rowOf(faU1, Y)).access_level === "completo" && (await rec(faU1, Y)).upgrade_order_id === faUp1 && (await access(faU1)) === "true/true/false");
      const faR1a = await faRefund(faUp1);
      check("R1. refund of the UPGRADE order first: the SAME enrollment row, back at medhelp_60d, exactly as before the upgrade",
        !faR1a.err && faR1a.r.result === "downgraded" && JSON.stringify(await rowOf(faU1, Y)) === faRow1
        && (await access(faU1)) === "false/true/true", JSON.stringify(faR1a) + " " + JSON.stringify(await rowOf(faU1, Y)));
      const faRec1 = await rec(faU1, Y);
      check("R1. …the upgrade is closed 'revoked' (upgrade_order_revoked, by that order), the 60D order is still paid, progress identical",
        faRec1.status === "revoked" && faRec1.closed_reason === "upgrade_order_revoked" && faRec1.closed_by_order_id === faUp1
        && (await tx`select status from orders where id = ${faO1}`)[0].status === "paid" && (await progressOf(faU1)) === faProg1);
      const faR1b = await faRefund(faO1);
      check("R1. then the refund of the 60D order: the enrollment is removed, no access left",
        !faR1b.err && faR1b.r.result === "revoked" && faR1b.r.removed === 1 && (await rowOf(faU1, Y)) === null
        && (await access(faU1)) === "false/false/false", JSON.stringify(faR1b));
      check("R1. …the upgrade record is closed (none active) and keeps the closing it already had: history is not rewritten; one closing in the audit log",
        (await tx`select count(*)::int n from medhelp60_upgrades where user_id = ${faU1} and status = 'active'`)[0].n === 0
        && (await tx`select count(*)::int n from medhelp60_upgrades where user_id = ${faU1}`)[0].n === 1
        && (await rec(faU1, Y)).closed_reason === "upgrade_order_revoked" && (await audits(faU1, "membership_upgrade_medhelp60_closed")) === 1);
      check("R1. …the student's own records (cronograma ticks, completions, review, availability, simulado) stay after the enrollment is gone",
        (await progressOf(faU1)) === faProg1);
      const faRecFinal1 = JSON.stringify(await rec(faU1, Y));
      const faRe1a = await faRefund(faUp1);
      const faRe1b = await faRefund(faO1);
      check("R1. replaying each refund: no error; the upgrade order answers upgrade_already_closed, the 60D order removes 0",
        !faRe1a.err && !faRe1b.err && faRe1a.r.result === "upgrade_already_closed" && faRe1a.r.removed === 0
        && faRe1b.r.result === "revoked" && faRe1b.r.removed === 0, JSON.stringify([faRe1a, faRe1b]));
      check("R1. …nothing changed: still no enrollment, the same record, no second audit line, and the transaction is still usable",
        (await rowOf(faU1, Y)) === null && JSON.stringify(await rec(faU1, Y)) === faRecFinal1
        && (await audits(faU1, "membership_upgrade_medhelp60_closed")) === 1 && (await tx`select 1 ok`)[0].ok === 1);

      // R2. the extension of the access (access_extended_until) survives every way up and back
      const faXE = await cohort("aud-prova-passou-prorrogada", -5, 25); // exam 5 days ago, turma open 25 more days
      const faPXE = await product60(faXE);
      await tx`update revalida_products set sales_authorized = true where id = ${faPXE}`;
      const faRegXE = await regularOf(faXE);
      const faExt = (await tx`select (br_today() + 10)::text d`)[0].d;
      const faS0 = await user("aud-sem-prorrogacao");
      await buy60(faS0, faXE, faPXE, { bypassSaleGuard: true });
      const faV0 = await faViewer(faS0, faXE);
      check("R2. control: the exam day passed and NO extension: the 60D enrollment is closed, and the upgrade is refused (MEDHELP60_ENROLLMENT_ENDED)",
        faV0?.is_open === false && /MEDHELP60_ENROLLMENT_ENDED/.test((await fails((sp) => upgrade(sp, faS0, faXE, uSuper))) ?? ""), JSON.stringify(faV0));
      const faS1 = await user("aud-prorrogado-desfeito");
      await buy60(faS1, faXE, faPXE, { bypassSaleGuard: true });
      await tx`update user_cohort_memberships set access_extended_until = ${faExt} where user_id = ${faS1} and cohort_id = ${faXE}`;
      const faV1 = await faViewer(faS1, faXE);
      check("R2. fixture: the exam day passed, the extension is in the future: the extension alone keeps the 60D open",
        faV1?.access_level === "medhelp_60d" && faV1.is_open === true && faV1.ends_on === faExt && faV1.medhelp60_open === true
        && (await rowOf(faS1, faXE)).ext === faExt, JSON.stringify(faV1));
      await upgrade(tx, faS1, faXE, uSuper, "Upgrade de aluno prorrogado (auditoria final)");
      check("R2. after the UPGRADE: access_extended_until unchanged (level completo)",
        (await rowOf(faS1, faXE)).access_level === "completo" && (await rowOf(faS1, faXE)).ext === faExt, JSON.stringify(await rowOf(faS1, faXE)));
      check("R2. …the record keeps the extension in the enrollment as it was (so an undo restores it exactly)",
        (await rec(faS1, faXE)).membership_before.row.access_extended_until === faExt);
      await undo(tx, faS1, faXE, uSuper, "Desfeito (auditoria final)");
      const faV1u = await faViewer(faS1, faXE);
      check("R2. after the UNDO: access_extended_until unchanged, back at medhelp_60d, still OPEN through the extension (viewer_access)",
        (await rowOf(faS1, faXE)).access_level === "medhelp_60d" && (await rowOf(faS1, faXE)).ext === faExt
        && faV1u?.access_level === "medhelp_60d" && faV1u.is_open === true && faV1u.ends_on === faExt && faV1u.medhelp60_open === true
        && (await access(faS1)) === "false/true/true", JSON.stringify(faV1u));
      const faS2 = await user("aud-prorrogado-reembolso");
      const faO2 = await buy60(faS2, faXE, faPXE, { bypassSaleGuard: true });
      await tx`update user_cohort_memberships set access_extended_until = ${faExt} where user_id = ${faS2} and cohort_id = ${faXE}`;
      const faUp2 = await order(faS2, faXE, faRegXE, "revalida");
      await upgrade(tx, faS2, faXE, uSuper, "Upgrade com pedido próprio de aluno prorrogado", faUp2);
      check("R2. upgraded with its own order: access_extended_until unchanged",
        (await rowOf(faS2, faXE)).access_level === "completo" && (await rowOf(faS2, faXE)).ext === faExt);
      const faR2 = await faRefund(faUp2);
      const faV2 = await faViewer(faS2, faXE);
      check("R2. after the refund of the UPGRADE order (downgrade): access_extended_until unchanged, same 60D order, still OPEN through the extension",
        !faR2.err && faR2.r.result === "downgraded" && (await rowOf(faS2, faXE)).access_level === "medhelp_60d"
        && (await rowOf(faS2, faXE)).ext === faExt && (await rowOf(faS2, faXE)).src === faO2
        && faV2?.is_open === true && faV2.ends_on === faExt && faV2.medhelp60_open === true && (await access(faS2)) === "false/true/true",
        JSON.stringify([faR2, faV2]));
      await tx`update user_cohort_memberships set access_extended_until = br_today() - 1 where user_id = ${faS2} and cohort_id = ${faXE}`;
      check("R2. …and it is the extension that keeps it open: moved to the past, the same row is closed (the exam day already passed)",
        (await faViewer(faS2, faXE))?.is_open === false && (await access(faS2)) === "false/false/false");

      // R3. a never-re-lock release comes back on the upgrade-order refund path
      const faXR = await cohort("aud-adiado-reembolso", 30); // the 60D is open now; the exam is postponed below
      const faPXR = await product60(faXR);
      await tx`update revalida_products set sales_authorized = true where id = ${faPXR}`;
      const faRegXR = await regularOf(faXR);
      const faS3 = await user("aud-liberacao-reembolso");
      const faS3b = await user("aud-liberacao-apagada");
      const faO3 = await buy60(faS3, faXR, faPXR);
      await buy60(faS3b, faXR, faPXR);
      await tx`update cohort_module_access set unlock_date = br_today() + 20 where cohort_id = ${faXR} and content_module_id = medhelp60_module_id()`;
      const faRel3 = await faReleases(faS3, faXR);
      const faV3a = await faViewer(faS3, faXR);
      check("R3. fixture: the postponement recorded the release; the unlock date is in the future and the 60D stays open only because of it",
        JSON.parse(faRel3).length === 1 && faV3a?.medhelp60_open === true && faV3a.unlock_on > (await tx`select br_today()::text d`)[0].d,
        faRel3 + " " + JSON.stringify(faV3a));
      const faUp3 = await order(faS3, faXR, faRegXR, "revalida");
      await upgrade(tx, faS3, faXR, uSuper, "Upgrade com pedido próprio depois do adiamento", faUp3);
      check("R3. upgraded with its own order: the release survives the level change", (await faReleases(faS3, faXR)) === faRel3);
      const faR3 = await faRefund(faUp3);
      const faV3 = await faViewer(faS3, faXR);
      check("R3. refund of the UPGRADE order: the release row is back, identical, and the MedHelp 60D is open (viewer_access.medhelp60_open)",
        !faR3.err && faR3.r.result === "downgraded" && (await rowOf(faS3, faXR)).access_level === "medhelp_60d" && (await rowOf(faS3, faXR)).src === faO3
        && (await faReleases(faS3, faXR)) === faRel3 && faV3?.medhelp60_open === true && (await access(faS3)) === "false/true/true",
        JSON.stringify([faR3, faV3, await faReleases(faS3, faXR)]));
      // Belt and braces: even if the release row was gone while upgraded, the record puts it back on the same path.
      const faRel3b = await faReleases(faS3b, faXR);
      const faUp3b = await order(faS3b, faXR, faRegXR, "revalida");
      await upgrade(tx, faS3b, faXR, uSuper, "Upgrade com pedido próprio (liberação apagada)", faUp3b);
      await tx`delete from module_access_releases where user_id = ${faS3b} and cohort_id = ${faXR}`;
      check("R3. fixture: with the release row deleted while upgraded, the full preparation has no 60D until the new date",
        (await faReleases(faS3b, faXR)) === "[]" && (await faViewer(faS3b, faXR))?.medhelp60_open === false && (await access(faS3b)) === "true/false/false",
        await access(faS3b));
      const faR3b = await faRefund(faUp3b);
      check("R3. …and the refund of the upgrade order restores the release from the record, identical, and the 60D is open again",
        !faR3b.err && faR3b.r.result === "downgraded" && JSON.parse(faRel3b).length === 1 && (await faReleases(faS3b, faXR)) === faRel3b
        && (await faViewer(faS3b, faXR))?.medhelp60_open === true && (await access(faS3b)) === "false/true/true",
        JSON.stringify([faR3b, await faReleases(faS3b, faXR)]));

      // R4. which order the database accepts as the upgrade order TODAY (current behaviour, the SQL is not changed)
      const faU4 = await user("aud-pedido-elegivel");
      await buy60(faU4, Y, PY);
      const faRow4 = JSON.stringify(await rowOf(faU4, Y));
      const faRefunded = await order(faU4, Y, regY, "revalida", "refunded");
      check("R4a. a refunded order of the same student and edition is refused as the upgrade order (UPGRADE_ORDER_INVALID); nothing written",
        /UPGRADE_ORDER_INVALID/.test((await fails((sp) => upgrade(sp, faU4, Y, uSuper, "Pedido reembolsado", faRefunded))) ?? "")
        && JSON.stringify(await rowOf(faU4, Y)) === faRow4 && (await rec(faU4, Y)) === null);
      const faU4b = await user("aud-pedido-em-uso");
      await buy60(faU4b, Y, PY);
      const faUsed = await order(faU4b, Y, regY, "revalida"); // paid, the student's own, this edition…
      await tx`insert into user_cohort_memberships ${tx({ user_id: faU4b, cohort_id: W, source_order_id: faUsed, product_id: regW })}`; // …and the source of another (ended) enrollment
      check("R4b. an order already the source_order_id of another enrollment is refused as the upgrade order (UPGRADE_ORDER_IN_USE); nothing written",
        /UPGRADE_ORDER_IN_USE/.test((await fails((sp) => upgrade(sp, faU4b, Y, uSuper, "Pedido em uso", faUsed))) ?? "")
        && (await rowOf(faU4b, Y)).access_level === "medhelp_60d" && (await rec(faU4b, Y)) === null);
      const faPlus = (await tx`insert into revalida_products (slug, kind, name, first_cohort_id, second_cohort_id)
                               values (${PREFIX + "aud-plus-y-z"}, 'revalida_plus', ${PREFIX + "aud-plus-y-z"}, ${Y}, ${Z}) returning id`)[0].id;
      const faOPlus = await order(faU4, Y, faPlus, "revalida_plus");
      const faMsg4c = await fails((sp) => upgrade(sp, faU4, Y, uSuper, "Pedido Revalida Plus como pedido do upgrade", faOPlus));
      const faRec4c = await rec(faU4, Y);
      check("R4c. current rule (for Karina's decision): a paid Revalida Plus order of the same edition IS accepted as the upgrade order",
        faMsg4c === null && faRec4c?.upgrade_order_id === faOPlus && faRec4c.status === "active", faMsg4c ?? "");
      check("R4c. …and it only pays for the level: the row keeps the 60D product and order and gets NO passage to another edition",
        (await rowOf(faU4, Y)).access_level === "completo" && (await rowOf(faU4, Y)).product_id === PY && (await rowOf(faU4, Y)).rollover_to_cohort_id === null);
      const faR4c = await faRefund(faOPlus);
      check("R4c. …its refund is an upgrade-order refund: back to the same 60D enrollment row, as before",
        !faR4c.err && faR4c.r.result === "downgraded" && JSON.stringify(await rowOf(faU4, Y)) === faRow4, JSON.stringify(faR4c));
      const [faLegacy] = await tx`insert into orders ${tx({
        user_id: faU4, cohort_id: Y, amount_cents: 89700, base_amount_cents: 89700, payment_method: "credit_card", status: "paid",
        internal_test: true, // a legacy turma order: no product, no snapshot
      })} returning id`;
      const faMsg4d = await fails((sp) => upgrade(sp, faU4, Y, uSuper, "Pedido legado sem produto como pedido do upgrade", faLegacy.id));
      const faRec4d = await rec(faU4, Y);
      check("R4d. current rule (for Karina's decision): a paid legacy order of the same edition with NO product IS accepted as the upgrade order",
        faMsg4d === null && faRec4d?.upgrade_order_id === faLegacy.id && faRec4d.status === "active" && (await rowOf(faU4, Y)).access_level === "completo",
        faMsg4d ?? "");

      // R5. the undo's own refusals, decided by the database
      const faU5 = await user("aud-desfazer-recusado");
      await buy60(faU5, Y, PY);
      await upgrade(tx, faU5, Y, uSuper, "Upgrade para testar as recusas do desfazer");
      for (const [who, actor] of [["support_admin", uSupport], ["member", uMember]]) {
        check(`R5. a ${who} cannot undo (FORBIDDEN, decided by the database)`,
          /FORBIDDEN/.test((await fails((sp) => undo(sp, faU5, Y, actor))) ?? ""));
      }
      check("R5. an unknown actor cannot undo (FORBIDDEN)",
        /FORBIDDEN/.test((await fails((sp) => undo(sp, faU5, Y, "00000000-0000-0000-0000-000000000000"))) ?? ""));
      for (const [label, reason] of [["blank", "  "], ["empty", ""], ["null", null], ["too short (2 characters)", "ab"], ["too long (501 characters)", "x".repeat(501)]]) {
        check(`R5. an undo with a ${label} reason is refused (REASON_REQUIRED)`,
          /REASON_REQUIRED/.test((await fails((sp) => undo(sp, faU5, Y, uSuper, reason))) ?? ""));
      }
      check("R5. nothing was written by the refused attempts: still upgraded, record active, no undo in the audit log",
        (await rowOf(faU5, Y)).access_level === "completo" && (await rec(faU5, Y)).status === "active"
        && (await audits(faU5, "membership_upgrade_medhelp60_undone")) === 0);
      check("R5. no upgrade to undo (NO_ACTIVE_UPGRADE): the 60D enrollment of another student, never upgraded",
        /NO_ACTIVE_UPGRADE/.test((await fails((sp) => undo(sp, faS0, faXE, uSuper))) ?? ""));
      await undo(tx, faU5, Y, uSuper, "Desfeito com motivo válido (auditoria final)");
      check("R5. …and the same undo with a valid reason, by the super_admin, works",
        (await rowOf(faU5, Y)).access_level === "medhelp_60d" && (await rec(faU5, Y)).status === "undone"
        && (await audits(faU5, "membership_upgrade_medhelp60_undone")) === 1);

      // ── S. reversal: every rollback file refuses once an upgrade exists ──
      check("the Etapa 7 rollback REFUSES once an upgrade was recorded",
        /ROLLBACK_REFUSED/.test((await fails((sp) => sp.unsafe(strip(ROLLBACK)))) ?? ""));
      check("the Etapa 3 rollback REFUSES (60D orders exist)",
        /ROLLBACK_REFUSED/.test((await fails((sp) => sp.unsafe(strip("schema-patch-60d-etapa3-catalogo-rollback.sql")))) ?? ""));
      // With ONLY an upgraded enrollment left (level 'completo'), the Etapa 1 and 2 rollbacks still refuse.
      for (const f of ["schema-patch-60d-etapa1-acesso-rollback.sql", "schema-patch-60d-etapa2-permissoes-rollback.sql"]) {
        const msg = await fails(async (sp) => {
          await sp`delete from user_cohort_memberships where access_level = 'medhelp_60d'`;
          await sp`delete from user_cohort_memberships m using revalida_products p
                    where p.id = m.product_id and p.kind = 'medhelp_60d' and m.user_id <> ${uD}`;
          const [{ n }] = await sp`select count(*)::int n from user_cohort_memberships where access_level = 'medhelp_60d'`;
          if (n !== 0) throw new Error("fixture: 60D-level rows remain");
          await sp.unsafe(strip(f));
        });
        check(`${f.replace("schema-patch-60d-", "").replace("-rollback.sql", "")} rollback REFUSES with only an upgraded enrollment (level completo, 60D product)`,
          /ROLLBACK_REFUSED: enrollments of a MedHelp 60D product/.test(msg ?? ""), msg ?? "ran");
      }
      check("reversal keeps Etapa 1 + 2: access level, viewer_access, page scope and review allow-list intact",
        (await tx`select (to_regprocedure('public.viewer_access()') is not null
                     and to_regprocedure('public.viewer_medhelp60_can_open_page(bigint)') is not null
                     and to_regprocedure('public.medhelp60_review_item_allowed(text,bigint)') is not null) v`)[0].v === true);

      // ── 4. remove the scenario data, roll back, compare ─────────────────
      const zzUsers = tx`select id from auth.users where email like ${PREFIX + "%"}`;
      await tx`delete from user_cohort_memberships where user_id in (${zzUsers})`;
      await tx`delete from medhelp60_upgrades where user_id in (${zzUsers})`;
      for (const t of Object.keys(PROGRESS)) await tx.unsafe(`delete from ${t} where user_id in (select id from auth.users where email like $1)`, [PREFIX + "%"]);
      await tx`delete from module_access_releases where user_id in (${zzUsers})`;
      await tx`delete from admin_audit_log where target_user_id in (${zzUsers})`;
      await tx`alter table orders disable trigger user`;
      await tx`delete from orders where user_id in (${zzUsers})`;
      await tx`alter table orders enable trigger user`;
      await tx`delete from revalida_products where slug like ${PREFIX + "%"}`;
      await tx`delete from cohort_module_access where cohort_id in (select id from cohorts where slug like ${PREFIX + "%"})`;
      await tx`delete from cohorts where slug like ${PREFIX + "%"}`;
      await tx`update site_settings set value = 'false' where key = 'medhelp60_independente_ativo'`;
      await tx.unsafe(strip(ROLLBACK));
      const back = await snapshot();
      const bm = diffKeys(before.members, back.members);
      const bp = diffKeys(before.per, back.per);
      const bd = REPLACED.filter((f) => before.defs[f] !== back.defs[f]);
      check("after the rollback: every existing enrollment identical to before", bm.length === 0, bm.slice(0, 5).join("; "));
      check("after the rollback: every existing student's access, progress and orders identical to before", bp.length === 0, bp.slice(0, 3).join("; "));
      check("after the rollback: orders identical to before", back.orders === before.orders);
      check(`after the rollback: the ${REPLACED.length} replaced functions identical to before (text, line endings normalized)`, bd.length === 0, bd.join(", "));
      check("after the rollback: no table, function or trigger of the patch remains",
        (await tx`select 1 from pg_class where relname = 'medhelp60_upgrades'`).length === 0
        && (await tx`select 1 from pg_proc where proname in ('admin_upgrade_medhelp60_to_completo', 'admin_undo_medhelp60_upgrade',
                     'medhelp60_upgrade_back_to_60d', 'medhelp60_enrollment_phase', 'ucm_close_medhelp60_upgrade', 'medhelp60_upgrades_guard')`).length === 0
        && (await tx`select 1 from pg_trigger where tgname = 'ucm_close_medhelp60_upgrade_trg'`).length === 0);

      throw new RollbackSignal();
    });
  } catch (e) {
    if (!(e instanceof RollbackSignal)) {
      console.error("ERROR", e.message);
      results.push(false);
    }
  } finally {
    await sql.end();
  }
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} passed${results.length === passed ? "" : " — FAILURES ABOVE"} (everything rolled back)`);
  process.exit(passed === results.length ? 0 : 1);
})();

class RollbackSignal extends Error {}
