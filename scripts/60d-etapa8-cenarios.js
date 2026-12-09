// MedHelp 60D independente — ETAPA 8 (Karina's decisions 1 and 4, 2026-12-09): proof on a TEST database, inside ONE
// transaction that is ALWAYS rolled back.
//
//   node scripts/60d-etapa8-cenarios.js                 the local Supabase (55322)
//   node scripts/60d-etapa8-cenarios.js --db <url>      another LOCAL copy — LOCAL HOSTS ONLY
//
// There is no --prod: rehearsals never run on production (Karina 2026-11-29). Requires the Etapa 1, 2, 3, 6 and 7
// patches. If the Etapa 8 patch is already in the database it is rolled back inside the transaction first, to measure
// "before".
//
// 1. Snapshot every existing student (the database's access answers AS each student, viewer_access, progress, orders)
//    and the nine functions the patch replaces.
// 2. Apply the patch (twice: idempotent), snapshot again: identical.
// 3. Scenarios with their own turmas, products, orders and students (zz-60d-et8-), inside a savepoint that is undone.
// 4. Apply the rollback, snapshot again: identical to step 1 (function bodies included).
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
const note = (text) => console.log(`info ${text}`);
const PREFIX = "zz-60d-et8-";
const PATCH = "schema-patch-60d-etapa8-decisoes.sql";
const ROLLBACK = "schema-patch-60d-etapa8-decisoes-rollback.sql";
const REPLACED = [
  "public.medhelp60_membership_is_open(smallint,date)",
  "public.record_module_releases_on_unlock_move()",
  "public.user_has_module_access(smallint)",
  "public.viewer_access()",
  "public.viewer_medhelp60_can_open_page(bigint)",
  "public.medhelp60_enrollment_phase(uuid,smallint,date)",
  "public.admin_upgrade_medhelp60_to_completo(uuid,smallint,uuid,text,uuid)",
  "public.medhelp60_product_sellable(smallint,timestamptz)",
  "public.revalida_products_medhelp60_guard()",
];
const NEW_FNS = "('medhelp60_module_open', 'medhelp60_without_official_exam_date', 'record_releases_on_exam_unconfirmed', " +
  "'medhelp60_clear_reconfirmed_mark', 'medhelp60_independente_row', 'medhelp60_sales_suspended_no_official_date')";
const PROGRESS = {
  medhelp60_checks: "cycle_cohort_id, item_key",
  lesson_completions: "lesson_id, page_id, completed_at",
  lesson_progress: "lesson_id, position_seconds",
  quiz_attempts: "id, question_id, page_id, is_correct, created_at",
  review_schedule: "item_type, item_id, ease_factor, interval_days, repetitions, due_date, last_reviewed_at, lapses, suspended",
  study_plans: "daily_minutes, available_days, recurring_off_days, weekly_hours, include_60d, preferred_content_types",
};
class Undo extends Error {}

(async () => {
  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      // ── helpers ─────────────────────────────────────────────────────────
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
      /** The database's own answers AS this student: full prep / MedHelp 60D module / 60D-only, and viewer_access(). */
      const view = async (uid) =>
        tx.savepoint(async (sp) => {
          await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true),
                          set_config('request.jwt.claim.sub', ${uid}, true)`;
          await sp`set local role authenticated`;
          const [r] = await sp`select public.user_has_active_membership() full_prep,
                                      public.user_has_module_access(public.medhelp60_module_id()) m60,
                                      public.user_has_medhelp60_enrollment() only60`;
          const va = await sp`select cohort_id, access_level, is_open, access_ends_on::text ends, medhelp60_unlock_date::text unlock,
                                     medhelp60_open from public.viewer_access() order by cohort_id`;
          await sp`reset role`;
          await sp`select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true)`;
          return { access: `${r.full_prep}/${r.m60}/${r.only60}`, va };
        });
      const access = async (uid) => (await view(uid)).access;
      const va = async (uid, c) => (await view(uid)).va.find((x) => x.cohort_id === c) ?? null;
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
        JSON.stringify(await tx`select id::text, status, amount_cents, product_id, cohort_id from orders where user_id = ${uid} order by id`);

      const snapshot = async () => {
        const members = await tx`
          select m.user_id::text || ':' || m.cohort_id k,
                 coalesce(m.access_level, '-') || '/' || coalesce(m.product_id::text, '-') || '/' || coalesce(m.source_order_id::text, '-')
                   || '/' || coalesce(m.access_extended_until::text, '-') || '/' || m.joined_at::text v
            from user_cohort_memberships m order by 1`;
        const users = [...new Set((await tx`select user_id::text u from user_cohort_memberships order by 1`).map((r) => r.u))];
        const per = {};
        for (const u of users) {
          const v = await view(u);
          per[u] = `${v.access}|${JSON.stringify(v.va)}|${await progressOf(u)}|${await ordersOf(u)}`;
        }
        const [ord] = await tx`select count(*)::int n, md5(string_agg(id::text || status || amount_cents, ',' order by id)) h from orders`;
        const [rel] = await tx`select count(*)::int n, md5(coalesce(string_agg(user_id::text || cohort_id || released_on || coalesce(reason, ''), ',' order by 1), '')) h
                                 from module_access_releases`;
        const defs = {};
        for (const f of REPLACED) defs[f] = (await tx`select pg_get_functiondef(${f}::regprocedure) d`)[0].d.replace(/\r/g, "");
        return {
          members: Object.fromEntries(members.map((m) => [m.k, m.v])),
          per,
          orders: `${ord.n}:${ord.h}`,
          releases: `${rel.n}:${rel.h}`,
          defs,
        };
      };
      const diffKeys = (a, b) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]);
      const has = async (q) => (await tx.unsafe(q)).length > 0;

      // ── 0. prerequisites ────────────────────────────────────────────────
      if (!(await has(`select 1 from pg_class where relname = 'medhelp60_upgrades'`)))
        throw new Error("the Etapa 7 patch is not in this database");
      const hadPatch = await has(`select 1 from pg_proc where proname = 'medhelp60_module_open'`);
      if (hadPatch) {
        console.log("(the database already has the Etapa 8 patch: removing it inside the transaction to measure 'before')");
        await tx.unsafe(strip(ROLLBACK));
      }
      check("before: the Etapa 8 objects are absent (two triggers, six new functions, the two suspension columns)",
        !(await has(`select 1 from pg_proc where proname in ${NEW_FNS}`))
        && !(await has(`select 1 from information_schema.columns where table_name = 'revalida_products' and column_name in ('sales_suspended_reason', 'sales_suspended_at')`))
        && !(await has(`select 1 from pg_trigger where tgname in ('cohorts_medhelp60_exam_unconfirmed_trg', 'cohorts_medhelp60_reconfirmed_clear_trg')`)));

      // ── 1–2. before / after the patch ───────────────────────────────────
      const before = await snapshot();
      // Editions today with a 60D independente enrollment and an exam date that is NOT official: the only ones whose
      // answers the patch may change (decision 1). Listed, then excluded from the "identical" comparison.
      const affected = (await tx`select m.user_id::text u from user_cohort_memberships m join cohorts c on c.id = m.cohort_id
                                   where m.access_level = 'medhelp_60d' and c.date_confirmed is not true`).map((r) => r.u);
      await tx.unsafe(strip(PATCH));
      await tx.unsafe(strip(PATCH)); // idempotent
      const after = await snapshot();
      const dm = diffKeys(before.members, after.members);
      check(`existing enrollments (${Object.keys(before.members).length}): level, product, order, extension and date identical after the patch`,
        dm.length === 0, dm.slice(0, 5).join("; "));
      const dpz = diffKeys(before.per, after.per).filter((u) => !affected.includes(u));
      check(`existing students (${Object.keys(before.per).length}, ${affected.length} with a 60D independente enrollment in an edition without an official date): access answers, viewer_access, progress and orders identical after the patch`,
        dpz.length === 0, dpz.slice(0, 3).map((u) => `${u}: ${before.per[u]?.slice(0, 160)} → ${after.per[u]?.slice(0, 160)}`).join("; "));
      check("existing orders identical after the patch (count, status, amount)", before.orders === after.orders);
      check("existing releases identical after the patch (nothing recorded or removed by applying it)", before.releases === after.releases);
      check("the patch applies twice without error (idempotent)", true);

      // ── grants ──────────────────────────────────────────────────────────
      const [g] = await tx`select
          has_function_privilege('authenticated', 'public.medhelp60_module_open(uuid,smallint)', 'EXECUTE') a1,
          has_function_privilege('anon', 'public.medhelp60_module_open(uuid,smallint)', 'EXECUTE') a2,
          has_function_privilege('authenticated', 'public.medhelp60_without_official_exam_date()', 'EXECUTE') a3,
          has_function_privilege('anon', 'public.medhelp60_without_official_exam_date()', 'EXECUTE') a4,
          has_function_privilege('authenticated', 'public.record_releases_on_exam_unconfirmed()', 'EXECUTE') a5,
          has_function_privilege('authenticated', 'public.admin_upgrade_medhelp60_to_completo(uuid,smallint,uuid,text,uuid)', 'EXECUTE') a6,
          has_function_privilege('anon', 'public.viewer_access()', 'EXECUTE') a7,
          has_function_privilege('service_role', 'public.medhelp60_module_open(uuid,smallint)', 'EXECUTE') s1,
          has_function_privilege('service_role', 'public.medhelp60_without_official_exam_date()', 'EXECUTE') s2,
          has_function_privilege('authenticated', 'public.viewer_access()', 'EXECUTE') v1,
          has_function_privilege('authenticated', 'public.viewer_medhelp60_can_open_page(bigint)', 'EXECUTE') v2`;
      check("server only: the browser roles cannot run the new functions nor the upgrade; anon cannot read viewer_access",
        !g.a1 && !g.a2 && !g.a3 && !g.a4 && !g.a5 && !g.a6 && !g.a7, JSON.stringify(g));
      check("the service role runs the opening rule and the admin alert; a student still reads viewer_access and the page gate",
        g.s1 && g.s2 && g.v1 && g.v2, JSON.stringify(g));

      // ── 3. scenarios (undone at the end of the savepoint) ───────────────
      try {
        await tx.savepoint(async () => {
          await asServer();
          const cohort = async (name, exam, endsInDays = exam + 2) => {
            const [c] = await tx`
              insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active)
              values (${PREFIX + name}, ${PREFIX + name}, (br_today() + ${exam}::int), true,
                      now() - interval '300 days', now() + (${endsInDays}::int * interval '1 day'), true)
              returning id`;
            await tx`insert into cohort_module_access (cohort_id, content_module_id, unlock_date)
                     select ${c.id}, medhelp60_module_id(), (br_today() + ${exam}::int - 60)
                     on conflict (cohort_id, content_module_id) do update set unlock_date = excluded.unlock_date`;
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
          const order = async (uid, cohortId, pid, snapshotKind, status = "paid") => {
            const [o] = await tx`insert into orders ${tx({
              user_id: uid, cohort_id: cohortId, amount_cents: 89700, base_amount_cents: 89700, payment_method: "credit_card",
              status, product_id: pid, internal_test: true,
              product_snapshot: snapshotKind === undefined ? { v: 1, product: { id: pid, kind: "medhelp_60d" } }
                : snapshotKind === null ? null : { v: 1, product: { id: pid, kind: snapshotKind } },
            })} returning id`;
            return o.id;
          };
          const buy60 = async (uid, cohortId, pid) => {
            const oid = await order(uid, cohortId, pid);
            await tx`insert into user_cohort_memberships ${tx({ user_id: uid, cohort_id: cohortId, source_order_id: oid })}`;
            return oid;
          };
          const releasesOf = async (uid, c) =>
            tx`select released_on::text d, reason from module_access_releases where user_id = ${uid} and cohort_id = ${c}`;
          const unlockOf = async (c) =>
            (await tx`select unlock_date::text d from cohort_module_access where cohort_id = ${c} and content_module_id = medhelp60_module_id()`)[0].d;
          const day = async (n) => (await tx`select (br_today() + ${n}::int)::text d`)[0].d;
          const phase = async (uid, c) =>
            (await tx`select medhelp60_enrollment_phase(${uid}::uuid, ${c}::smallint, m.access_extended_until) p
                        from user_cohort_memberships m where m.user_id = ${uid} and m.cohort_id = ${c}`)[0].p;
          const alertRow = async (c) =>
            (await tx`select released, waiting from medhelp60_without_official_exam_date() where cohort_id = ${c}`)[0] ?? null;

          await tx`update site_settings set value = 'true' where key = 'medhelp60_independente_ativo'`;
          // P = MedHelp 60D open (exam in 30 days); Q = opening still to come (exam in 90 days, opening in 30).
          const P = await cohort("p-aberto", 30);
          const Q = await cohort("q-antes", 90);
          const PP = await product60(P);
          const PQ = await product60(Q);
          await tx`update revalida_products set sales_authorized = true where id in (${PP}, ${PQ})`;
          const uSuper = await user("super", "super_admin");

          const uR = await user("liberado");
          await buy60(uR, P, PP);
          const uW = await user("aguardando");
          await buy60(uW, Q, PQ);
          // A regular student of the same edition (full preparation): must not change at all (decision 1 = 60D only).
          const uReg = await user("regular");
          await tx`insert into user_cohort_memberships ${tx({ user_id: uReg, cohort_id: P, access_level: "completo" })}`;
          const oldUnlockP = await unlockOf(P);
          const oldUnlockQ = await unlockOf(Q);

          check("fixture: official date, 60D open → the released student reads the module; the waiting one does not; the regular one reads both",
            (await access(uR)) === "false/true/true" && (await access(uW)) === "false/false/true" && (await access(uReg)) === "true/true/false",
            `${await access(uR)} ${await access(uW)} ${await access(uReg)}`);
          const regBefore = JSON.stringify(await view(uReg));

          // ── D1-a. the exam is postponed WITHOUT a new official date ─────
          await tx`update cohorts set date_confirmed = false where id in (${P}, ${Q})`;
          const relR = await releasesOf(uR, P);
          check("D1: unticking 'data confirmada' records a release for the 60D independente student whose MedHelp 60D had opened (reason exam_date_unconfirmed, the old opening day)",
            relR.length === 1 && relR[0].reason === "exam_date_unconfirmed" && relR[0].d === oldUnlockP, JSON.stringify(relR));
          check("D1: …the student keeps the MedHelp 60D open", (await access(uR)) === "false/true/true", await access(uR));
          check("D1: …no release for the student still waiting, nor for the regular student (decision 1 = 60D independente only)",
            (await releasesOf(uW, Q)).length === 0 && (await releasesOf(uReg, P)).length === 0);
          check("D1: the regular student of the same edition answers exactly as before", JSON.stringify(await view(uReg)) === regBefore);

          // The old exam day passes while no new official date exists.
          await tx`update cohorts set test_date = br_today() - 1 where id = ${P}`;
          const vR = await va(uR, P);
          check("D1: after the OLD exam day, with no official date, the access does NOT end (open, MedHelp 60D readable)",
            (await access(uR)) === "false/true/true" && vR.is_open === true && vR.medhelp60_open === true, JSON.stringify(vR));
          check("D1: …viewer_access gives NO end day while the date is not official (the end warnings never use an invalid date)",
            vR.ends === null, JSON.stringify(vR));
          check("D1: …the enrollment phase is 'during_access' (not 'ended')", (await phase(uR, P)) === "during_access");

          // The waiting student: the OLD forecast opening day arrives while the date is not official.
          await tx`update cohort_module_access set unlock_date = br_today() - 1 where cohort_id = ${Q} and content_module_id = medhelp60_module_id()`;
          const vW = await va(uW, Q);
          check("D1: a student still waiting is NOT released on the old forecast (opening day passed, date not official)",
            (await access(uW)) === "false/false/true" && vW.medhelp60_open === false && vW.is_open === true, JSON.stringify(vW));
          check("D1: …phase 'before_opening'", (await phase(uW, Q)) === "before_opening");
          check("D1: …the student's page gate stays closed",
            !(await tx.savepoint(async (sp) => {
              await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uW, role: "authenticated" })}, true),
                              set_config('request.jwt.claim.sub', ${uW}, true)`;
              await sp`set local role authenticated`;
              const [r] = await sp`select bool_or(public.viewer_medhelp60_can_open_page(p.id)) ok from pages p
                                     where p.content_module_id = medhelp60_module_id() and p.status = 'publish'`;
              await sp`reset role`;
              return r.ok === true;
            })));

          // ── D1-e. the admin alert ───────────────────────────────────────
          const aP = await alertRow(P);
          const aQ = await alertRow(Q);
          check("D1: the admin alert lists both editions: P (1 released, 0 waiting), Q (0 released, 1 waiting)",
            aP?.released === 1 && aP?.waiting === 0 && aQ?.released === 0 && aQ?.waiting === 1, JSON.stringify({ aP, aQ }));

          // ── D1-b. a new OFFICIAL date ───────────────────────────────────
          await tx`update cohorts set test_date = br_today() + 7, date_confirmed = true where id = ${P}`;
          const vR2 = await va(uR, P);
          check("D1: new official date → the access ends on the NEW exam day (inclusive); MedHelp 60D still open",
            vR2.ends === (await day(7)) && vR2.medhelp60_open === true && (await access(uR)) === "false/true/true", JSON.stringify(vR2));
          await tx`update user_cohort_memberships set access_extended_until = br_today() + 12 where user_id = ${uR} and cohort_id = ${P}`;
          check("D1: …an administrative extension later than the exam is respected (end = extension)",
            (await va(uR, P)).ends === (await day(12)));
          check("D1: the alert no longer lists P once its date is official", (await alertRow(P)) === null);
          // The new official exam day passes (extension removed): the access ends.
          await tx`update user_cohort_memberships set access_extended_until = null where user_id = ${uR} and cohort_id = ${P}`;
          await tx`update cohorts set test_date = br_today() - 1 where id = ${P}`;
          check("D1: once the NEW official exam day has passed, the access ends (phase 'ended', module closed)",
            (await phase(uR, P)) === "ended" && (await access(uR)) === "false/false/false", `${await phase(uR, P)} ${await access(uR)}`);

          // While still unofficial, the administrator moves the FORECAST (opening 10 days away): the old forecast opening had
          // "arrived" but opened nothing, so nobody is recorded (the Etapa 1 rule would have released the waiting student).
          await tx`update cohorts set test_date = br_today() + 70 where id = ${Q}`;
          check("D1: a new FORECAST (date still not official) moves the opening ahead → no release, the waiting student stays closed",
            (await releasesOf(uW, Q)).length === 0 && (await access(uW)) === "false/false/true", `${JSON.stringify(await releasesOf(uW, Q))} ${await access(uW)}`);
          await tx`update cohort_module_access set unlock_date = br_today() - 1 where cohort_id = ${Q} and content_module_id = medhelp60_module_id()`;
          // Q gets its official date: opening 20 days away → still waiting; then the opening day arrives → open.
          await tx`update cohorts set test_date = br_today() + 80, date_confirmed = true where id = ${Q}`;
          check("D1: Q gets a new official date (opening recomputed 20 days away) → the waiting student stays closed",
            (await unlockOf(Q)) === (await day(20)) && (await access(uW)) === "false/false/true", `${await unlockOf(Q)} ${await access(uW)}`);
          await tx`update cohort_module_access set unlock_date = br_today() where cohort_id = ${Q} and content_module_id = medhelp60_module_id()`;
          check("D1: …no release was recorded by the re-confirmation (the old forecast opening had opened nothing)",
            (await releasesOf(uW, Q)).length === 0, JSON.stringify(await releasesOf(uW, Q)));
          check("D1: …and opens on the official opening day", (await access(uW)) === "false/true/true", await access(uW));
          check("D1: the one-statement mark is cleared after the statement", (await tx`select coalesce(current_setting('medhelp60.reconfirmed_cohorts', true), '') v`)[0].v === "");

          // The Etapa 1 rule still holds with an OFFICIAL date: an opening that had arrived moves into the future → the
          // 60D independente students who had it are recorded and keep it.
          const R = await cohort("r-adiada", 20);
          const PR = await product60(R);
          await tx`update revalida_products set sales_authorized = true where id = ${PR}`;
          const uO = await user("oficial");
          await buy60(uO, R, PR);
          await tx`update cohorts set test_date = br_today() + 90 where id = ${R}`;
          check("Etapa 1 rule kept: official date postponed (opening back in the future) → the open 60D student is recorded and keeps the module",
            (await releasesOf(uO, R)).length === 1 && (await access(uO)) === "false/true/true", `${JSON.stringify(await releasesOf(uO, R))} ${await access(uO)}`);
          note(`old openings: P ${oldUnlockP}, Q ${oldUnlockQ}`);

          // ── D4. the upgrade's payment order ─────────────────────────────
          const Y = await cohort("y-upgrade", 30);
          const Z = await cohort("z-outra", 200);
          const PY = await product60(Y);
          await tx`update revalida_products set sales_authorized = true where id = ${PY}`;
          const regY = await regularOf(Y);
          const regZ = await regularOf(Z);
          const [plus] = await tx`select id from revalida_products where kind = 'revalida_plus' order by id limit 1`;
          const up = (sp, uid, oid) =>
            sp`select admin_upgrade_medhelp60_to_completo(${uid}::uuid, ${Y}::smallint, ${uSuper}::uuid, 'Upgrade (teste)', ${oid}::uuid) r`;

          const uU = await user("upgrade");
          await buy60(uU, Y, PY);
          if (plus) {
            const oPlus = await order(uU, Y, plus.id, "revalida_plus");
            check("D4: a Revalida Plus order is refused as the upgrade's payment (UPGRADE_ORDER_PLUS)",
              /UPGRADE_ORDER_PLUS/.test((await fails((sp) => up(sp, uU, oPlus))) ?? ""));
          } else note("no revalida_plus product in this database: the product route of UPGRADE_ORDER_PLUS is covered by the snapshot case below");
          const oPlusSnap = await order(uU, Y, null, "revalida_plus");
          check("D4: an order without product whose snapshot says Revalida Plus is refused (UPGRADE_ORDER_PLUS)",
            /UPGRADE_ORDER_PLUS/.test((await fails((sp) => up(sp, uU, oPlusSnap))) ?? ""));
          const oNone = await order(uU, Y, null, null);
          check("D4: a legacy order with no product and no snapshot is refused (UPGRADE_ORDER_UNIDENTIFIED)",
            /UPGRADE_ORDER_UNIDENTIFIED/.test((await fails((sp) => up(sp, uU, oNone))) ?? ""));
          const oOther = await order(uU, Y, regZ, "revalida");
          check("D4: a full-preparation order of ANOTHER edition's product is refused (UPGRADE_ORDER_UNIDENTIFIED)",
            /UPGRADE_ORDER_UNIDENTIFIED/.test((await fails((sp) => up(sp, uU, oOther))) ?? ""));
          let o60 = null;
          const o60Err = await fails(async (sp) => {
            const [o] = await sp`insert into orders ${sp({
              user_id: uU, cohort_id: Y, amount_cents: 89700, base_amount_cents: 89700, payment_method: "credit_card",
              status: "paid", product_id: null, internal_test: true, product_snapshot: { v: 1, product: { kind: "medhelp_60d" } },
            })} returning id`;
            o60 = o.id;
          });
          if (o60) check("D4: an order whose snapshot says MedHelp 60D stays refused (UPGRADE_ORDER_INVALID)",
            /UPGRADE_ORDER_INVALID/.test((await fails((sp) => up(sp, uU, o60))) ?? ""));
          else check("D4: an order without product whose snapshot says MedHelp 60D cannot even be written (MEDHELP60_ORDER_WITHOUT_PRODUCT, Etapa 3)",
            /MEDHELP60_ORDER_WITHOUT_PRODUCT/.test(o60Err ?? ""));
          check("D4: nothing was written by the refused attempts",
            (await tx`select access_level from user_cohort_memberships where user_id = ${uU} and cohort_id = ${Y}`)[0].access_level === "medhelp_60d"
            && (await tx`select count(*)::int n from medhelp60_upgrades where user_id = ${uU}`)[0].n === 0);
          const oOk = await order(uU, Y, regY, "revalida");
          const okErr = await fails((sp) => up(sp, uU, oOk));
          check("D4: the full-preparation order of THIS edition is accepted and linked",
            okErr === null && (await tx`select upgrade_order_id::text o from medhelp60_upgrades where user_id = ${uU}`)[0]?.o === oOk, okErr ?? "");
          // The accepted call ran inside a savepoint that was kept: run it for real to continue.
          if (okErr === null && !(await tx`select 1 from medhelp60_upgrades where user_id = ${uU}`).length) await up(tx, uU, oOk);

          const uL = await user("legado");
          await buy60(uL, Y, PY);
          const oLegacy = await order(uL, Y, null, "revalida");
          check("D4: a legacy order with no product whose snapshot says full preparation ('revalida') is accepted",
            (await fails((sp) => up(sp, uL, oLegacy))) === null);

          // ── §8. an account deleted by the administrator: its orders stay manageable and refundable ──
          // deleteMember (actions/admin.ts): the e-mail is copied onto the orders, then the auth user is deleted
          // (profile, enrollments and progress cascade; orders.user_id → NULL). fails() keeps what succeeded (savepoint released).
          const deleteAccount = async (uid) => {
            await tx`update orders set customer_email = ${PREFIX + "apagado@cenario.test"} where user_id = ${uid} and customer_email is null`;
            await tx`delete from auth.users where id = ${uid}`;
          };
          const countRows = async (c) => (await tx`select count(*)::int n from user_cohort_memberships where cohort_id = ${c}`)[0].n;
          const uDel = await user("apagado");
          const oDel = await buy60(uDel, Y, PY);
          const delErr = await fails(() => deleteAccount(uDel));
          const [od] = await tx`select user_id, status, product_id, cohort_id, amount_cents, customer_email from orders where id = ${oDel}`;
          check("§8: a 60D student's account can be deleted; the order stays (user NULL, paid, product, edition, value and e-mail kept)",
            delErr === null && od && od.user_id === null && od.status === "paid" && od.product_id === PY && od.cohort_id === Y
            && od.amount_cents === 89700 && od.customer_email === PREFIX + "apagado@cenario.test", delErr ?? JSON.stringify(od));
          const rowsY = await countRows(Y);
          await tx`update orders set status = 'refunded' where id = ${oDel} and status = 'paid'`;
          const [rv] = await tx`select revoke_membership_for_order(${oDel}::uuid) r`;
          check("§8: …the order is refunded (status 'refunded') and the refund function runs without error and removes nothing",
            (await tx`select status from orders where id = ${oDel}`)[0].status === "refunded" && rv.r.removed === 0, JSON.stringify(rv.r));
          check("§8: …the deleted enrollment is NOT recreated (no row for the order, the edition's enrollments unchanged)",
            (await tx`select count(*)::int n from user_cohort_memberships where source_order_id = ${oDel}`)[0].n === 0 && (await countRows(Y)) === rowsY);
          // An upgraded student (uU: 60D order + linked full-preparation order) deleted, then both orders refunded.
          // The upgrade's own order first: its refund closes the upgrade record and writes the audit row (target = the deleted user).
          const ordersU = (await tx`select id from orders where user_id = ${uU} and status = 'paid' order by (id = ${oOk}) desc, created_at`).map((r) => r.id);
          const delUErr = await fails(() => deleteAccount(uU));
          check("§8: an upgraded student's account can be deleted too (the upgrade record keeps no lock on it)", delUErr === null, delUErr ?? "");
          const rowsY2 = await countRows(Y);
          let refundErr = null;
          for (const id of ordersU) {
            refundErr = refundErr ?? (await fails(async (sp) => {
              await sp`update orders set status = 'refunded' where id = ${id} and status = 'paid'`;
              await sp`select revoke_membership_for_order(${id}::uuid)`;
            }));
          }
          check(`§8: …its ${ordersU.length} paid orders are refunded without error, the upgrade record is closed, no enrollment comes back`,
            refundErr === null && (await countRows(Y)) === rowsY2
            && (await tx`select status from medhelp60_upgrades where upgrade_order_id = ${oOk}`)[0]?.status === "revoked"
            && (await tx`select count(*)::int n from orders where id = any(${ordersU}::uuid[]) and status = 'refunded' and user_id is null`)[0].n === ordersU.length,
            refundErr ?? "");

          // ── Pergunta 1 (Karina 2026-12-09, msg 1a25bc53b8659812): students upgraded from the 60D independente ──
          // Each case has its own edition (official date) and students. upgrade/undo are the administrator's functions;
          // refund = the order flagged by Financeiro / the webhook, then revoke_membership_for_order (the only route).
          const upg = async (uid, c, oid = null) =>
            tx`select admin_upgrade_medhelp60_to_completo(${uid}::uuid, ${c}::smallint, ${uSuper}::uuid, 'Upgrade (teste P1)', ${oid}::uuid)`;
          const undo = async (uid, c) =>
            tx`select admin_undo_medhelp60_upgrade(${uid}::uuid, ${c}::smallint, ${uSuper}::uuid, 'Desfeito (teste P1)')`;
          const refund = async (oid) => {
            await tx`update orders set status = 'refunded' where id = ${oid} and status = 'paid'`;
            return (await tx`select revoke_membership_for_order(${oid}::uuid) r`)[0].r;
          };
          const edition = async (name, exam) => {
            const c = await cohort(name, exam);
            const p = await product60(c);
            await tx`update revalida_products set sales_authorized = true where id = ${p}`;
            return { c, p, reg: await regularOf(c) };
          };
          const regularIn = async (name, c) => {
            const u = await user(name);
            await tx`insert into user_cohort_memberships ${tx({ user_id: u, cohort_id: c, access_level: "completo" })}`;
            return u;
          };
          const fullOrder = async (uid, c, reg) => order(uid, c, reg, "revalida");

          // A. Upgrade AFTER the opening, then the exam is postponed with a new OFFICIAL date (opening 30 days ahead).
          const A = await edition("p1a", 30);
          const uA = await user("p1-a-upgrade-depois");
          await buy60(uA, A.c, A.p);
          await upg(uA, A.c);
          const uARegular = await regularIn("p1-a-regular", A.c);
          check("P1-A: upgrade after the opening → full preparation, MedHelp 60D open", (await access(uA)) === "true/true/false", await access(uA));
          await tx`update cohorts set test_date = br_today() + 90 where id = ${A.c}`;
          const relA = await releasesOf(uA, A.c);
          check("P1-A: official postponement (opening moved 30 days ahead) → a release is recorded for the upgraded student (the old opening day)",
            relA.length === 1 && relA[0].d === (await day(-30)), JSON.stringify(relA));
          check("P1-A: …the upgraded student keeps the MedHelp 60D open (no new lock)", (await access(uA)) === "true/true/false", await access(uA));
          check("P1-A: …the regular student of the same edition is unchanged: no release, MedHelp 60D re-locked until the new opening (general rule kept)",
            (await releasesOf(uARegular, A.c)).length === 0 && (await access(uARegular)) === "true/false/false", await access(uARegular));

          // B. Upgrade AFTER the opening, then the exam is postponed WITHOUT a new official date.
          const B = await edition("p1b", 30);
          const uB = await user("p1-b-sem-data");
          const oB = await buy60(uB, B.c, B.p);
          await upg(uB, B.c);
          const uBRegular = await regularIn("p1-b-regular", B.c);
          await tx`update cohorts set date_confirmed = false where id = ${B.c}`;
          const relB = await releasesOf(uB, B.c);
          check("P1-B: 'data confirmada' unticked → a release (exam_date_unconfirmed) is recorded for the upgraded student",
            relB.length === 1 && relB[0].reason === "exam_date_unconfirmed", JSON.stringify(relB));
          await tx`update cohorts set test_date = br_today() + 90 where id = ${B.c}`;
          check("P1-B: …a new FORECAST moves the opening 30 days ahead → the upgraded student keeps the MedHelp 60D open",
            (await access(uB)) === "true/true/false", await access(uB));
          check("P1-B: …the regular student: no release, re-locked by the forecast as before (general rule kept)",
            (await releasesOf(uBRegular, B.c)).length === 0 && (await access(uBRegular)) === "true/false/false", await access(uBRegular));

          // C. Upgrade BEFORE the opening: nothing is released early; after the real opening a postponement keeps it.
          const C = await edition("p1c", 90);
          const uC = await user("p1-c-upgrade-antes");
          await buy60(uC, C.c, C.p);
          await upg(uC, C.c);
          check("P1-C: upgrade before the opening → MedHelp 60D still closed (no early release)", (await access(uC)) === "true/false/false", await access(uC));
          await tx`update cohorts set test_date = br_today() + 120 where id = ${C.c}`;
          check("P1-C: …an official postponement before the opening records nothing and keeps it closed",
            (await releasesOf(uC, C.c)).length === 0 && (await access(uC)) === "true/false/false", await access(uC));
          await tx`update cohorts set date_confirmed = false where id = ${C.c}`;
          check("P1-C: …unticking the date before the opening records nothing either", (await releasesOf(uC, C.c)).length === 0);
          await tx`update cohorts set date_confirmed = true where id = ${C.c}`;
          await tx`update cohort_module_access set unlock_date = br_today() where cohort_id = ${C.c} and content_module_id = medhelp60_module_id()`;
          check("P1-C: the official opening day arrives → open", (await access(uC)) === "true/true/false", await access(uC));
          await tx`update cohorts set test_date = br_today() + 150 where id = ${C.c}`;
          check("P1-C: …a later official postponement records the release and keeps it open",
            (await releasesOf(uC, C.c)).length === 1 && (await access(uC)) === "true/true/false", `${JSON.stringify(await releasesOf(uC, C.c))} ${await access(uC)}`);

          // D. Postponement BEFORE the upgrade (Etapa 7 §8, kept), then a second postponement after it.
          const D = await edition("p1d", 30);
          const uD = await user("p1-d-adiamento-antes");
          await buy60(uD, D.c, D.p);
          await tx`update cohorts set test_date = br_today() + 90 where id = ${D.c}`;
          await upg(uD, D.c);
          await tx`update cohorts set test_date = br_today() + 120 where id = ${D.c}`;
          check("P1-D: postponed before the upgrade, upgraded, postponed again → one release, MedHelp 60D open throughout",
            (await releasesOf(uD, D.c)).length === 1 && (await access(uD)) === "true/true/false", `${JSON.stringify(await releasesOf(uD, D.c))} ${await access(uD)}`);

          // E. The upgrade is undone (back to the 60D order, still paid): the release recorded during the upgrade stays.
          await undo(uA, A.c);
          check("P1-E: upgrade of A undone → back to the 60D independente, the release kept, MedHelp 60D open",
            (await releasesOf(uA, A.c)).length === 1 && (await access(uA)) === "false/true/true", await access(uA));
          await tx`update cohorts set test_date = br_today() - 1 where id = ${A.c}`;
          await tx`update user_cohort_memberships set access_extended_until = br_today() + 5 where user_id = ${uA} and cohort_id = ${A.c}`;
          check("P1-E: …after the official exam day an administrative extension keeps it open",
            (await access(uA)) === "false/true/true", await access(uA));
          await tx`update user_cohort_memberships set access_extended_until = null where user_id = ${uA} and cohort_id = ${A.c}`;
          check("P1-E: …without the extension the access ends on the official exam day (the release never extends a right)",
            (await access(uA)) === "false/false/false", await access(uA));

          // F. The 60D order refunded while the upgrade has its own paid order: the row and its release stay.
          const F = await edition("p1f", 30);
          const uF = await user("p1-f-estorno-60d");
          const oF60 = await buy60(uF, F.c, F.p);
          const oFUp = await fullOrder(uF, F.c, F.reg);
          await upg(uF, F.c, oFUp);
          await tx`update cohorts set test_date = br_today() + 90 where id = ${F.c}`;
          const rF = await refund(oF60);
          check("P1-F: the 60D order refunded, the upgrade's own order paid → the enrollment stays (handed to that order), release kept, open",
            rF.result === "kept" && (await releasesOf(uF, F.c)).length === 1 && (await access(uF)) === "true/true/false",
            `${JSON.stringify(rF)} ${await access(uF)}`);

          // G. The 60D order refunded with no other paid order: the enrollment, the upgrade and the release go.
          const rG = await refund(oB);
          check("P1-G: the 60D order refunded and nothing else paid → the enrollment goes with its release; no access left",
            rG.result === "revoked" && (await releasesOf(uB, B.c)).length === 0 && (await access(uB)) === "false/false/false",
            `${JSON.stringify(rG)} ${await access(uB)}`);

          // H. The upgrade's order refunded: back to the 60D order (still paid), the release kept.
          const H = await edition("p1h", 30);
          const uH = await user("p1-h-estorno-upgrade");
          await buy60(uH, H.c, H.p);
          const oHUp = await fullOrder(uH, H.c, H.reg);
          await upg(uH, H.c, oHUp);
          await tx`update cohorts set test_date = br_today() + 90 where id = ${H.c}`;
          const rH = await refund(oHUp);
          check("P1-H: the upgrade's own order refunded → back to the 60D independente (60D order still paid), release kept, MedHelp 60D open",
            rH.result === "downgraded" && (await releasesOf(uH, H.c)).length === 1 && (await access(uH)) === "false/true/true",
            `${JSON.stringify(rH)} ${await access(uH)}`);

          // I. Other valid rights: a Revalida Plus row of an edition is untouched (no upgrade → no release).
          const [plusI] = await tx`select id from revalida_products where kind = 'revalida_plus' and first_cohort_id = ${H.c}`;
          const Z2 = await cohort("p1-z2", 400);
          let uPlus = null;
          const plusErr = await fails(async (sp) => {
            const [pp] = plusI ? [plusI] : await sp`insert into revalida_products ${sp({
              slug: `${PREFIX}plus-${H.c}`, kind: "revalida_plus", name: "Plus (teste)", first_cohort_id: H.c, second_cohort_id: Z2,
              price_cents: 199700, status: "draft" })} returning id`;
            uPlus = await user("p1-i-plus");
            await sp`insert into user_cohort_memberships ${sp({ user_id: uPlus, cohort_id: H.c, product_id: pp.id, rollover_to_cohort_id: Z2 })}`;
          });
          if (plusErr === null && uPlus) {
            await tx`update cohorts set test_date = br_today() + 120 where id = ${H.c}`;
            check("P1-I: a Revalida Plus student of the same edition: no release, re-locked by the postponement as before (rule unchanged)",
              (await releasesOf(uPlus, H.c)).length === 0 && (await access(uPlus)) === "true/false/false", await access(uPlus));
          } else note(`P1-I: Plus row not created in this database (${plusErr}); the regular rows of A and B cover the 'completo' rule`);
          check("P1: across these editions, no release exists for any 'completo' row without an active upgrade",
            (await tx`select count(*)::int n from module_access_releases r join user_cohort_memberships m using (user_id, cohort_id)
                       where m.cohort_id in (select id from cohorts where slug like ${PREFIX + "%"}) and m.access_level = 'completo'
                         and not exists (select 1 from medhelp60_upgrades u where u.user_id = m.user_id and u.cohort_id = m.cohort_id and u.status = 'active')`)[0].n === 0);

          // ── Section 4 (same message): no new sale while the exam date is not official ──
          const sellable = async (pid) => (await tx`select medhelp60_product_sellable(${pid}::smallint) v`)[0].v;
          const prodRow = async (pid) =>
            (await tx`select sales_authorized a, sales_suspended_reason r, sales_suspended_at is not null t from revalida_products where id = ${pid}`)[0];
          const suspAlert = async (pid) => (await tx`select * from medhelp60_sales_suspended_no_official_date() where product_id = ${pid}`)[0] ?? null;
          const S = await edition("s4", 30);
          const sOk = await user("s4-antes");
          await buy60(sOk, S.c, S.p);
          const sPend = await user("s4-pendente");
          const oPend = await order(sPend, S.c, S.p, undefined, "pending");
          const sBefore = await access(sOk);
          // A launch campaign that had already ended (started 10 days ago, 7-day minimum, opening already past).
          const [camp] = await tx`insert into revalida_campaigns (name, starts_at, ends_at, status, end_rule, min_duration_days)
            values (${PREFIX + "camp-encerrada"}, now() - interval '10 days', now() - interval '9 days', 'published', 'medhelp60_launch', 7) returning id`;
          await tx`insert into revalida_campaign_products ${tx({ campaign_id: camp.id, product_id: S.p, promo_price_cents: 89700 })}`;
          const campEnd = (await tx`select ends_at::text e from revalida_campaigns where id = ${camp.id}`)[0].e;
          const offer = async () => (await tx`select price_cents, campaign_id from product_offer(${S.p}::smallint, now())`)[0];
          check("§4 fixture: official date, authorized, switch on → sellable; the ended campaign gives the regular price",
            (await sellable(S.p)) === true && (await offer()).price_cents === 109700 && (await offer()).campaign_id === null, JSON.stringify(await offer()));

          await tx`update cohorts set date_confirmed = false where id = ${S.c}`;
          const pr = await prodRow(S.p);
          check("§4: unticking 'data confirmada' withdraws the product's commercial authorization (reason exam_date_unconfirmed) and writes the audit row",
            pr.a === false && pr.r === "exam_date_unconfirmed" && pr.t === true
            && (await tx`select 1 from admin_audit_log where action = 'medhelp60_sales_auto_suspend' and (details->>'product_id')::int = ${S.p}`).length === 1,
            JSON.stringify(pr));
          check("§4: …the product is no longer sellable", (await sellable(S.p)) === false);
          const sNew = await user("s4-nova-compra");
          check("§4: …a new 60D order is refused by the database (MEDHELP60_NOT_FOR_SALE): direct checkout, charge route or any script",
            /MEDHELP60_NOT_FOR_SALE/.test((await fails((sp) => sp`insert into orders ${sp({
              user_id: sNew, cohort_id: S.c, amount_cents: 109700, base_amount_cents: 109700, payment_method: "pix", status: "pending",
              product_id: S.p, internal_test: true, product_snapshot: { v: 1, product: { id: S.p, kind: "medhelp_60d" } } })}`)) ?? ""));
          check("§4: …the admin alert lists the product (sale suspended, exam without official date)",
            (await suspAlert(S.p))?.date_confirmed === false, JSON.stringify(await suspAlert(S.p)));
          check("§4: …the student enrolled before keeps every right (same access answers)", (await access(sOk)) === sBefore, await access(sOk));
          await tx`update orders set status = 'paid' where id = ${oPend}`;
          const pendErr = await fails((sp) => sp`insert into user_cohort_memberships ${sp({ user_id: sPend, cohort_id: S.c, source_order_id: oPend })}`);
          check("§4: …an order created BEFORE the suspension and paid during it is confirmed and enrolled normally (its amount kept)",
            pendErr === null && (await tx`select amount_cents from orders where id = ${oPend}`)[0].amount_cents === 89700
            && (await tx`select access_level from user_cohort_memberships where user_id = ${sPend} and cohort_id = ${S.c}`)[0]?.access_level === "medhelp_60d",
            pendErr ?? "");
          await tx`update cohorts set test_date = br_today() + 90 where id = ${S.c}`;
          check("§4: …the ended campaign is not moved nor reactivated by the postponement (same end, regular price)",
            (await tx`select ends_at::text e from revalida_campaigns where id = ${camp.id}`)[0].e === campEnd && (await offer()).campaign_id === null);

          await tx`update cohorts set date_confirmed = true where id = ${S.c}`;
          check("§4: the new official date alone does NOT resume sales (still not authorized, still not sellable, alert still listed)",
            (await prodRow(S.p)).a === false && (await sellable(S.p)) === false && (await suspAlert(S.p))?.date_confirmed === true);
          const roleErr = await fails(async (sp) => {
            const uSup = await user("s4-suporte", "support_admin");
            await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uSup, role: "authenticated" })}, true),
                            set_config('request.jwt.claim.sub', ${uSup}, true)`;
            await sp`update revalida_products set sales_authorized = true where id = ${S.p}`;
          });
          await asServer();
          check("§4: …a non-super_admin cannot resume them (MEDHELP60_SALES_AUTH_ROLE)", /MEDHELP60_SALES_AUTH_ROLE/.test(roleErr ?? ""), roleErr ?? "");
          await tx`update revalida_products set sales_authorized = true where id = ${S.p}`;
          const pr2 = await prodRow(S.p);
          check("§4: resumed by the super_admin (Karina's authorization) → sellable again, reason cleared, alert gone; the ended campaign stays ended",
            pr2.a === true && pr2.r === null && (await sellable(S.p)) === true && (await suspAlert(S.p)) === null
            && (await offer()).campaign_id === null && (await offer()).price_cents === 109700, JSON.stringify(pr2));
          // Authorized while the date is not official (any order of the two steps): still not sellable until it is official.
          await tx`update cohorts set date_confirmed = false where id = ${S.c}`;
          await tx`update revalida_products set sales_authorized = true where id = ${S.p}`;
          check("§4: authorized again while the date is still not official → still not sellable (the official date is required too)",
            (await sellable(S.p)) === false);
          await tx`update revalida_products set sales_authorized = false where id = ${S.p}`;
          check("§4: a manual suspension records no automatic reason", (await prodRow(S.p)).r === null);
          const [g8] = await tx`select
              has_function_privilege('authenticated', 'public.medhelp60_sales_suspended_no_official_date()', 'EXECUTE') a,
              has_function_privilege('anon', 'public.medhelp60_sales_suspended_no_official_date()', 'EXECUTE') b,
              has_function_privilege('authenticated', 'public.medhelp60_independente_row(uuid,smallint,text)', 'EXECUTE') c,
              has_function_privilege('service_role', 'public.medhelp60_sales_suspended_no_official_date()', 'EXECUTE') s`;
          check("§3/§4: the two new functions are server only", !g8.a && !g8.b && !g8.c && g8.s, JSON.stringify(g8));
          // A regular product of an edition is never touched by unticking its date.
          const regAuth = (await tx`select sales_authorized, status from revalida_products where id = ${S.reg}`)[0];
          check("§4: the edition's regular (full preparation) product is untouched", regAuth.sales_authorized === true, JSON.stringify(regAuth));


          throw new Undo();
        });
      } catch (e) {
        if (!(e instanceof Undo)) throw e;
      }

      // ── 4. rollback ─────────────────────────────────────────────────────
      await tx.unsafe(strip(ROLLBACK));
      const back = await snapshot();
      const dd = REPLACED.filter((f) => back.defs[f] !== before.defs[f]);
      check(`the rollback restores the nine function bodies exactly${hadPatch ? " (as the rollback file writes them)" : " (as they were before the patch)"}`,
        dd.length === 0, dd.join(", "));
      check("…and removes the two triggers, the six new functions and the two suspension columns",
        !(await has(`select 1 from pg_proc where proname in ${NEW_FNS}`))
        && !(await has(`select 1 from information_schema.columns where table_name = 'revalida_products' and column_name in ('sales_suspended_reason', 'sales_suspended_at')`))
        && !(await has(`select 1 from pg_trigger where tgname in ('cohorts_medhelp60_exam_unconfirmed_trg', 'cohorts_medhelp60_reconfirmed_clear_trg')`)));
      const db = diffKeys(before.members, back.members);
      const dpb = diffKeys(before.per, back.per);
      check("after the rollback: enrollments, access answers, progress, orders and releases identical to before the patch",
        db.length === 0 && dpb.length === 0 && before.orders === back.orders && before.releases === back.releases,
        [...db, ...dpb].slice(0, 3).join("; "));

      throw new Undo();
    });
  } catch (e) {
    if (!(e instanceof Undo)) {
      console.error("ERROR", e.message);
      results.push(false);
    }
  } finally {
    await sql.end();
  }
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed — everything rolled back`);
  process.exit(failed ? 1 : 0);
})();
