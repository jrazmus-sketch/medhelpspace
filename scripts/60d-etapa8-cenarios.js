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
//    and the seven functions the patch replaces.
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
];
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
      check("before: the Etapa 8 objects are absent (two triggers and four new functions)",
        !(await has(`select 1 from pg_proc where proname in ('medhelp60_module_open', 'medhelp60_without_official_exam_date', 'record_releases_on_exam_unconfirmed', 'medhelp60_clear_reconfirmed_mark')`))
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

          // ── D5. observation for the report (NOT a rule change: Karina asked for the situation + recommendation) ──
          // uU was upgraded during access (MedHelp 60D open on its date, no release recorded). The exam is then
          // postponed with a new FORECAST date that moves the opening into the future.
          const before5 = await access(uU);
          await tx`update cohorts set date_confirmed = false where id = ${Y}`;
          await tx`update cohorts set test_date = br_today() + 90 where id = ${Y}`;
          const after5 = await access(uU);
          note(`D5 upgraded student (completo, opened as 60D, no release recorded): before postponement ${before5}, after the opening moved 30 days ahead ${after5}`);
          check("D5 (documented, no change made): today the upgraded student's MedHelp 60D re-locks when the opening moves into the future",
            before5 === "true/true/false" && after5 === "true/false/false", `${before5} → ${after5}`);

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

          throw new Undo();
        });
      } catch (e) {
        if (!(e instanceof Undo)) throw e;
      }

      // ── 4. rollback ─────────────────────────────────────────────────────
      await tx.unsafe(strip(ROLLBACK));
      const back = await snapshot();
      const dd = REPLACED.filter((f) => back.defs[f] !== before.defs[f]);
      check(`the rollback restores the seven function bodies exactly${hadPatch ? " (as the rollback file writes them)" : " (as they were before the patch)"}`,
        dd.length === 0, dd.join(", "));
      check("…and removes the two triggers and the four new functions",
        !(await has(`select 1 from pg_proc where proname in ('medhelp60_module_open', 'medhelp60_without_official_exam_date', 'record_releases_on_exam_unconfirmed', 'medhelp60_clear_reconfirmed_mark')`))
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
