// MedHelp 60D independente — ETAPA 1 (fundação de acesso): proof on a TEST database, inside ONE transaction
// that is ALWAYS rolled back.
//
//   node scripts/60d-etapa1-cenarios.js                 the local Supabase (55322)
//   node scripts/60d-etapa1-cenarios.js --db <url>      the copy of production (56322) — LOCAL HOSTS ONLY
//
// There is no --prod: the patch takes locks, and rehearsals never run on production (Karina 2026-11-29).
//
// 1. Snapshot, for EVERY student already in the database, what the two RLS helpers answer
//    (user_has_active_membership, user_has_module_access(60D)) — before the patch.
// 2. Apply schema-patch-60d-etapa1-acesso.sql (if the database does not have it yet), snapshot again:
//    every answer must be identical, and every existing enrollment must be 'completo'.
// 3. Scenarios with its own turmas and students (zz-): levels, the 60D-only rules, the end of access,
//    never re-locked, rollover, admin extension, viewer_access().
// 4. Apply the rollback file and snapshot again: identical to step 1.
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

class Rollback extends Error {}
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};

(async () => {
  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      const as = async (uid) =>
        tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true),
                  set_config('request.jwt.claim.sub', ${uid}, true)`;
      const active = async (uid) => (await as(uid), (await tx`select user_has_active_membership() v`)[0].v);
      const mod = async (uid, m = 1) => (await as(uid), (await tx`select user_has_module_access(${m}::smallint) v`)[0].v);
      const snapshot = async () => {
        const users = await tx`select distinct user_id from user_cohort_memberships where user_id::text not like 'zz%' order by 1`;
        const out = {};
        for (const { user_id } of users) out[user_id] = `${await active(user_id)}/${await mod(user_id)}`;
        return out;
      };
      const diff = (a, b) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]);

      const hasPatch = (await tx`select 1 from information_schema.columns
        where table_name = 'user_cohort_memberships' and column_name = 'access_level'`).length > 0;
      if (hasPatch) {
        console.log("(the database already has the patch: removing it inside the transaction to measure 'before')");
        // The rollback refuses while a 60D enrollment exists (local test students): set them aside in this
        // transaction (it is always rolled back, so they come back untouched).
        const aside = await tx`delete from user_cohort_memberships where access_level = 'medhelp_60d' returning user_id`;
        if (aside.length) console.log(`(${aside.length} existing medhelp_60d enrollment(s) set aside inside the transaction)`);
        await tx.unsafe(strip("schema-patch-60d-etapa1-acesso-rollback.sql"));
      }

      // ── 1–2. before/after for every existing student ─────────────────────
      const before = await snapshot();
      await tx.unsafe(strip("schema-patch-60d-etapa1-acesso.sql"));
      const after = await snapshot();
      const changed = diff(before, after);
      check(`existing students (${Object.keys(before).length}): identical access before and after the patch`,
        changed.length === 0, changed.slice(0, 5).map((u) => `${u}: ${before[u]} → ${after[u]}`).join("; "));
      const [lv] = await tx`select count(*)::int n, count(*) filter (where access_level = 'completo')::int c from user_cohort_memberships`;
      check(`every existing enrollment marked 'completo' explicitly (${lv.c}/${lv.n})`, lv.n === lv.c);
      const [flag] = await tx`select value from site_settings where key = 'medhelp60_independente_ativo'`;
      check("general switch exists and is OFF", flag?.value === "false");

      // ── 3. fixtures ──────────────────────────────────────────────────────
      const [{ today }] = await tx`select br_today()::text today`;
      const cohort = async (slug, exam, { starts = -300, ends = exam + 2 } = {}) => {
        const [c] = await tx`
          insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active)
          values (${slug}, ${slug}, (br_today() + ${exam}::int), true, /* an OFFICIAL exam date: since Etapa 8 (Karina 2026-12-09, decision 1) a 60D-only opening and end need one */
                  now() + (${starts} || ' days')::interval, now() + (${ends} || ' days')::interval, true)
          returning id`;
        await tx`insert into cohort_module_access (cohort_id, content_module_id, unlock_date)
                 select ${c.id}, 1, (br_today() + ${exam}::int - 60) on conflict do nothing`;
        return c.id;
      };
      const user = async (name) =>
        (await tx`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
                  values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                          ${"zz-60d-et1-" + name + "@cenario.test"}, now(), now()) returning id`)[0].id;
      const member = (uid, cohortId, extra = {}) =>
        tx`insert into user_cohort_memberships ${tx({ user_id: uid, cohort_id: cohortId, ...extra })}`;
      const level = async (uid) => (await tx`select access_level from user_cohort_memberships where user_id = ${uid}`)[0]?.access_level ?? null;
      const individual = async (c) => (await tx`select id from revalida_products where kind = 'revalida' and first_cohort_id = ${c}`)[0]?.id;

      const E = await cohort("zz-e-aberto", 30);        // 60D open (unlocked 30 days ago)
      const F = await cohort("zz-f-antes", 90);         // 60D opens in 30 days
      const G = await cohort("zz-g-dia-prova", 0);      // exam is TODAY
      const H = await cohort("zz-h-pos-prova", -1, { ends: 5 }); // exam was yesterday (turma access still open)
      const K = await cohort("zz-k-proxima", 200);

      // ── levels ───────────────────────────────────────────────────────────
      const uProd = await user("prod");
      const prodE = await individual(E);
      if (prodE) {
        await member(uProd, E, { product_id: prodE });
        check("enrollment with a Revalida product → 'completo' (derived from the product)", (await level(uProd)) === "completo");
        await tx`update user_cohort_memberships set access_level = 'medhelp_60d' where user_id = ${uProd}`;
        check("…a hand-written level cannot contradict the product (stays 'completo')", (await level(uProd)) === "completo");
      } else {
        check("individual product of the test turma exists (cohort trigger)", false);
      }

      const uNull = await user("sem-nivel");
      await member(uNull, E);
      check("enrollment with no product and no level → NULL", (await level(uNull)) === null);
      check("…NULL level gives NO access (fail-safe): not the full preparation", (await active(uNull)) === false);
      check("…and not the MedHelp 60D", (await mod(uNull)) === false);
      const noLevel = await tx`select user_id from memberships_without_access_level() where user_id = ${uNull}`;
      check("…and is listed for the admin alert", noLevel.length === 1);

      const uAdm = await user("admin-completo");
      await member(uAdm, E, { access_level: "completo" });
      check("admin assignment with explicit 'completo' (no product) → full preparation + open 60D",
        (await active(uAdm)) === true && (await mod(uAdm)) === true);

      // ── 60D-only ─────────────────────────────────────────────────────────
      const g = await user("60d-aberto");
      await member(g, E, { access_level: "medhelp_60d" });
      check("60D-only, after the opening: MedHelp 60D OPEN", (await mod(g)) === true);
      check("60D-only: the full preparation stays CLOSED (non-module content)", (await active(g)) === false);
      await as(g);
      check("60D-only: user_has_medhelp60_enrollment() = true", (await tx`select user_has_medhelp60_enrollment() v`)[0].v === true);

      const [m2] = await tx`insert into content_modules (slug, name, unlock_offset_days) values ('zz-outro-modulo', 'zz', 0) returning id`;
      await tx`insert into cohort_module_access (cohort_id, content_module_id, unlock_date) values (${E}, ${m2.id}, br_today() - 1)`;
      check("60D-only: ANY other date-gated module stays closed", (await mod(g, m2.id)) === false);
      check("…while a 'completo' student of the same turma has it", (await mod(uAdm, m2.id)) === true);

      const h = await user("60d-antes");
      await member(h, F, { access_level: "medhelp_60d" });
      check("60D-only, BEFORE the opening: enrollment open (waiting screen), MedHelp 60D CLOSED",
        (await as(h), (await tx`select user_has_medhelp60_enrollment() v`)[0].v) === true && (await mod(h)) === false);

      const gd = await user("60d-dia-prova");
      await member(gd, G, { access_level: "medhelp_60d" });
      check("60D-only, ON the exam day: still open (inclusive, Brasília day)", (await mod(gd)) === true);

      const hp = await user("60d-pos-prova");
      await member(hp, H, { access_level: "medhelp_60d" });
      check("60D-only, the day AFTER the exam: closed (even though the turma's period is still open)", (await mod(hp)) === false);
      const hr = await user("reg-pos-prova");
      await member(hr, H, { access_level: "completo" });
      check("…a regular student of that turma keeps the turma's period (unchanged rule)", (await active(hr)) === true && (await mod(hr)) === true);
      await tx`update user_cohort_memberships set access_extended_until = br_today() where user_id = ${hp}`;
      check("60D-only with an administrative extension through today: open", (await mod(hp)) === true);
      await tx`update user_cohort_memberships set access_extended_until = br_today() - 1 where user_id = ${hp}`;
      check("…extension that ended yesterday: closed", (await mod(hp)) === false);

      // viewer_access()
      await as(g);
      const va = await tx`select * from viewer_access()`;
      const [tdE] = await tx`select test_date::text t from cohorts where id = ${E}`;
      check("viewer_access(): one row, level, open, 60D open, access ends on the exam day",
        va.length === 1 && va[0].access_level === "medhelp_60d" && va[0].is_open === true && va[0].medhelp60_open === true &&
        String(va[0].access_ends_on.toISOString?.() ?? va[0].access_ends_on).slice(0, 10) === tdE.t,
        JSON.stringify(va[0]));
      await as(uNull);
      check("viewer_access(): a row without a level is not returned", (await tx`select * from viewer_access()`).length === 0);

      // ── never re-locked — MedHelp 60D independente ONLY (Karina 18:25Z, decision 4) ──
      const r = await user("reg-liberado");
      await member(r, E, { access_level: "completo" });
      const before60 = [await mod(r), await mod(g)];
      await tx`update cohorts set test_date = br_today() + 90 where id = ${E}`; // unlock moves 30 days into the future
      const [ua] = await tx`select unlock_date::text d from cohort_module_access where cohort_id = ${E} and content_module_id = 1`;
      check("exam postponed after the opening: unlock date moved into the future", ua.d > today, ua.d);
      // Regular / Revalida Plus behaviour is NOT changed in this demand: it closes again exactly as today
      // (registered as a separate issue, Karina 2026-12-08).
      check("…regular student: UNCHANGED (closes again exactly as today — separate issue, not authorized here)",
        before60[0] === true && (await mod(r)) === false);
      check("…60D-only student already released: STAYS OPEN", before60[1] === true && (await mod(g)) === true);
      const [{ n: rel }] = await tx`select count(*)::int n from module_access_releases where cohort_id = ${E} and content_module_id = 1`;
      const [{ n: withLevel }] = await tx`select count(*)::int n from user_cohort_memberships where cohort_id = ${E} and access_level = 'medhelp_60d'`;
      const [{ n: relReg }] = await tx`select count(*)::int n from module_access_releases r join user_cohort_memberships m
                                        on m.user_id = r.user_id and m.cohort_id = r.cohort_id where r.cohort_id = ${E} and m.access_level <> 'medhelp_60d'`;
      check("…only the 60D-only enrollments of the turma are recorded, once each (none for 'completo')",
        rel === withLevel && relReg === 0, `${rel}/${withLevel}, completo ${relReg}`);
      const late = await user("entrou-depois");
      await member(late, E, { access_level: "medhelp_60d" });
      check("…a student who joins AFTER the postponement waits for the new opening", (await mod(late)) === false);
      await tx`update cohorts set test_date = br_today() + 100 where id = ${E}`;
      const [{ n: rel2 }] = await tx`select count(*)::int n from module_access_releases where cohort_id = ${E} and content_module_id = 1`;
      check("…a second change of a date already in the future records nothing new", rel2 === rel);
      check("…60D-only access now ends on the NEW exam date (follows the official date)",
        (await as(g), (await tx`select access_ends_on::text d from viewer_access()`)[0].d) ===
          (await tx`select test_date::text d from cohorts where id = ${E}`)[0].d);

      const [{ n: relF0 }] = await tx`select count(*)::int n from module_access_releases where cohort_id = ${F}`;
      await tx`update cohorts set test_date = br_today() + 120 where id = ${F}`;
      const [{ n: relF1 }] = await tx`select count(*)::int n from module_access_releases where cohort_id = ${F}`;
      check("postponement BEFORE the opening: nothing recorded, still closed", relF0 === 0 && relF1 === 0 && (await mod(h)) === false);

      await tx`update cohorts set test_date = br_today() - 1 where id = ${G}`;
      check("exam brought forward to yesterday: 60D-only access ends (follows the official date)", (await mod(gd)) === false);
      await tx`update user_cohort_memberships set access_extended_until = br_today() + 3 where user_id = ${gd}`;
      check("…administrative extension reopens it", (await mod(gd)) === true);

      // a release never outlives its enrollment, and never overrides a revocation
      const relOf = async (uid) => (await tx`select count(*)::int n from module_access_releases where user_id = ${uid}`)[0].n;
      const rv = await user("60d-revogado");
      await member(rv, E, { access_level: "medhelp_60d" });
      await tx`insert into module_access_releases (user_id, cohort_id, content_module_id, released_on)
               values (${rv}, ${E}, 1, br_today() - 30)`;
      check("(released 60D-only student, before the revocation: open)", (await mod(rv)) === true);
      await tx`delete from user_cohort_memberships where user_id = ${rv} and cohort_id = ${E}`; // refund / chargeback / cancellation
      check("revocation (enrollment removed): access closed AND the release deleted with it",
        (await mod(rv)) === false && (await relOf(rv)) === 0);
      await member(rv, E, { access_level: "medhelp_60d" });
      check("…buying again after the postponement: waits for the NEW opening (same rule as every new buyer)", (await mod(rv)) === false);
      check("…a 60D-only student moved to another turma: the old release is deleted and does not open the new one",
        await (async () => {
          await tx`update user_cohort_memberships set cohort_id = ${K} where user_id = ${g} and cohort_id = ${E}`;
          return (await mod(g)) === false && (await relOf(g)) === 0;
        })());

      // ── 4. rollback restores the 'before' answers ─────────────────────────
      const refused = await (async () => {
        try {
          await tx.savepoint(async (sp) => sp.unsafe(strip("schema-patch-60d-etapa1-acesso-rollback.sql")));
          return null;
        } catch (e) {
          return String(e.message);
        }
      })();
      check("rollback REFUSED while a MedHelp 60D enrollment exists (it would turn it into the full preparation)",
        /ROLLBACK_REFUSED/.test(refused ?? ""), refused ?? "it ran");
      await tx`delete from user_cohort_memberships where user_id in (select id from auth.users where email like 'zz-60d-et1-%@cenario.test')`;
      await tx.unsafe(strip("schema-patch-60d-etapa1-acesso-rollback.sql"));
      const rolled = await snapshot();
      const changed2 = diff(before, rolled);
      check("rollback: every existing student back to exactly the 'before' answers", changed2.length === 0, changed2.slice(0, 5).map((u) => `${u}: ${before[u]} → ${rolled[u]}`).join("; "));
      const [col] = await tx`select count(*)::int n from information_schema.columns where table_name = 'user_cohort_memberships' and column_name in ('access_level','access_extended_until')`;
      check("rollback: columns removed", col.n === 0);

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) {
      console.error(e);
      results.push(false);
    }
  } finally {
    await sql.end();
  }
  const failed = results.filter((x) => !x).length;
  console.log(`\n${results.length - failed}/${results.length} ok — everything rolled back`);
  process.exit(failed ? 1 : 0);
})();
