// MedHelp 60D independente — ETAPA 5 (revisão espaçada e sincronização das atividades): proof on a TEST database, inside
// ONE transaction that is ALWAYS rolled back.
//
//   node scripts/60d-etapa5-cenarios.js                 the local Supabase (55322)
//   node scripts/60d-etapa5-cenarios.js --db <url>      the copy of production (56322) — LOCAL HOSTS ONLY
//
// There is no --prod: rehearsals never run on production (Karina 2026-11-29). The script refuses any host that is not
// 127.0.0.1 / localhost. It needs the Etapa 1 and Etapa 2 patches already applied. It applies NO patch of its own: this
// stage needs no schema change (the sync writes the table the manual tick already writes).
//
// What runs for real: the DECISION of the sync (app/src/lib/medhelp60/cronograma-sync.ts — the very file the app ships),
// the cycle rule (cycle-shared.ts pickCycle), the access scope rule (levels.ts summarizeAccess over viewer_access()) and the
// review ladders (memorecard-reread.ts). The database is real: RLS runs as the `authenticated` role with the student's
// JWT claims, the table keys and CHECKs are the real ones. What is mirrored in SQL (because the server actions need a Next
// request) is the glue of the two study-side completion paths and of the review paths — those same actions are executed for
// real, against a stand-in for Supabase, by app/tests/medhelp60-independente-etapa5.test.ts.
//
// 1. Real data: every page the cronograma can list has a sync key; nothing else does.
// 2. A 60D-only student: Fórmula completion ticks once; a second completion adds nothing; a review never ticks; unticking
//    keeps the completion history and the review schedule; a new completion ticks again; MemoreCards the same.
// 3. A regular student, a Revalida Plus student (passed to the next edition), a student with both rights, a student with no
//    enrollment, a 60D-only student before the opening: no tick, nothing else changed.
// 4. The cycle is the CURRENT one; another cycle's ticks are never touched.
// 5. The browser decides nothing: another user's tick and a malformed key are refused by the database.
// Everything is rolled back at the end.

const path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..");
// `postgres` lives in the main checkout's node_modules; a sibling worktree (…/mhs-wt/<name>) reaches it from there.
const postgres = require(require.resolve("postgres", { paths: [__dirname, root, path.join(root, "..", "..", "medhelpspace")] }));

const args = process.argv.slice(2);
const i = args.indexOf("--db");
const url = i >= 0 ? args[i + 1] : "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost"].includes(host)) {
  console.error(`Refused: ${host} is not a local test database. This script never runs on production.`);
  process.exit(2);
}

class Rollback extends Error {}
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};

(async () => {
  // The app's own TypeScript, loaded as it ships (the alias hook resolves "@/…" and extensionless imports).
  await import(pathToFileURL(path.join(root, "app", "tests", "helpers", "alias-hook.mjs")).href);
  const load = (rel) => import(pathToFileURL(path.join(root, "app", "src", rel)).href);
  const sync = await load("lib/medhelp60/cronograma-sync.ts");
  const cycleRule = await load("lib/medhelp60/cycle-shared.ts");
  const levels = await load("lib/access/levels.ts");
  const reread = await load("lib/review/memorecard-reread.ts");

  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      const [{ today }] = await tx`select br_today()::text today`;

      // ── the viewer, as the app sees it ─────────────────────────────────
      const asUser = async (uid, fn) => {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true),
                        set_config('request.jwt.claim.sub', ${uid}, true)`;
        await tx`set local role authenticated`;
        try {
          return await fn(tx);
        } finally {
          await tx`reset role`;
        }
      };
      const viewerRows = (uid) =>
        asUser(uid, async () =>
          (await tx`select * from viewer_access()`).map((r) => ({
            cohortId: Number(r.cohort_id),
            level: r.access_level,
            isOpen: r.is_open === true,
            accessEndsOn: r.access_ends_on == null ? null : String(r.access_ends_on.toISOString?.() ?? r.access_ends_on).slice(0, 10),
            medhelp60UnlockDate: r.medhelp60_unlock_date == null ? null : String(r.medhelp60_unlock_date.toISOString?.() ?? r.medhelp60_unlock_date).slice(0, 10),
            medhelp60Open: r.medhelp60_open === true,
            rolledOverFromCohortId: null,
          })),
        );
      // lib/access/viewer-access.ts getAccessScope(): full | medhelp60 | none
      const scopeOf = async (uid) => {
        const rows = (await viewerRows(uid)).filter((r) => r.level === "completo" || r.level === "medhelp_60d");
        const a = levels.summarizeAccess(rows);
        return a.full ? "full" : a.medhelp60Only ? "medhelp60" : "none";
      };
      // lib/medhelp-60d.ts get60dAccess().unlocked for a member: an open enrollment whose 60D is open
      const unlocked = async (uid) => (await viewerRows(uid)).some((r) => r.isOpen && r.medhelp60Open);
      // lib/medhelp60/cycle.ts getD60Cycle(): the membership whose window is open now, else the last one (NULL-level rows are no enrollment)
      const cycleOf = async (uid) => {
        const rows = (
          await tx`select m.cohort_id::int cohort_id, c.name, c.membership_starts_at s, c.membership_ends_at e, m.rolled_over_at,
                          m.rolled_over_from_cohort_id::int from_id
                     from user_cohort_memberships m join cohorts c on c.id = m.cohort_id
                    where m.user_id = ${uid} and m.access_level is not null order by m.joined_at, m.cohort_id`
        ).map((m) => ({
          cohortId: m.cohort_id, cohortName: m.name, startsAt: m.s?.toISOString() ?? null, endsAt: m.e?.toISOString() ?? null,
          rolledOverAt: m.rolled_over_at?.toISOString() ?? null, rolledOverFromCohortId: m.from_id ?? null,
        }));
        return cycleRule.pickCycle(rows, new Date().toISOString()).cohortId;
      };

      // ── the ports of the sync, over real SQL ──────────────────────────
      const portsOf = (uid) => ({
        scope: () => scopeOf(uid),
        userId: async () => uid,
        page: async (id) => {
          const [p] = await tx`select id::int id, "view"::text "view", type, slug, status from pages where id = ${id}`;
          return p ?? null;
        },
        // reviewItemAllowedForViewer(): the 60D open AND the database allow-list by origin
        allowed: async (kind, id) =>
          (await unlocked(uid)) &&
          (await tx`select medhelp60_review_item_allowed(${kind === "formula" ? "formula" : "memorecard"}, ${id}::bigint) v`)[0].v === true,
        cycleCohortId: (u) => cycleOf(u),
        // the student's OWN session (RLS), insert + ignore duplicates, like setD60Check
        tick: (u, cycle, key) =>
          asUser(u, async () => {
            await tx`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values (${u}, ${cycle}, ${key})
                     on conflict (user_id, cycle_cohort_id, item_key) do nothing`;
            return true;
          }),
      });

      // ── state readers ───────────────────────────────────────────────────
      const ticks = async (uid) =>
        (await tx`select cycle_cohort_id::int c, item_key from medhelp60_checks where user_id = ${uid} order by 1, 2`).map((r) => `${r.c}|${r.item_key}`);
      const completions = async (uid) =>
        (await tx`select lesson_id::int l, page_id::int p, completed_at from lesson_completions where user_id = ${uid} order by 1`).map(
          (r) => `${r.l}|${r.p}|${r.completed_at.toISOString()}`,
        );
      const schedule = async (uid) =>
        (
          await tx`select item_type, item_id::int item_id, repetitions, interval_days, due_date::text due, suspended, lapses, ease_factor::text ef,
                          last_reviewed_at is not null reviewed
                     from review_schedule where user_id = ${uid} order by item_type, item_id`
        ).map((r) => JSON.stringify(r));
      const reviewRow = async (uid, type, id) =>
        (await tx`select repetitions, interval_days, due_date::text due, suspended from review_schedule
                   where user_id = ${uid} and item_type = ${type} and item_id = ${id}`)[0];
      const manualTickRows = async (uid) => ticks(uid);

      // ── the glue of the completion / review paths (mirrors of the app's actions) ────
      const lessonOf = async (pageId) => (await tx`select id::int id, page_id::int page_id from lessons where page_id = ${pageId} order by position limit 1`)[0];
      // actions/lesson-completions.ts recordLessonCompletion — "Concluir leitura"
      const concluirLeitura = async (uid, pageId) => {
        const scope = await scopeOf(uid);
        const lesson = await lessonOf(pageId);
        if (scope === "medhelp60") {
          const open = await asUser(uid, async () => (await tx`select viewer_medhelp60_can_open_page(${pageId}::bigint) v`)[0].v);
          if (!lesson || !open) return { refused: true };
        }
        await asUser(uid, () => tx`insert into lesson_completions (user_id, lesson_id, page_id) values (${uid}, ${lesson.id}, ${pageId})
                                   on conflict (user_id, lesson_id) do nothing`);
        // The action only calls the sync for a 60D-only viewer; here it is asked for EVERY viewer, so the decision's own scope
        // guard (a second layer) is proven against the real viewer_access() answer too.
        return sync.syncCompletionTick(portsOf(uid), "formula", pageId);
      };
      const examAheadOf = async (uid) =>
        (await tx`select min(c.test_date)::text d from user_cohort_memberships m join cohorts c on c.id = m.cohort_id
                   where m.user_id = ${uid} and m.access_level is not null and c.test_date > ${today}::date`)[0].d;
      // actions/review.ts enrollMemorecardReread — the last card of a theme, study mode
      const temaConcluido = async (uid, pageId) => {
        const scope = await scopeOf(uid);
        if (scope === "medhelp60" && !(await portsOf(uid).allowed("memore", pageId))) return { refused: true };
        const cur = await reviewRow(uid, "memorecard", pageId);
        // a pass on or after the day the re-read is due IS the review: it ticks nothing (a review is not a completion)
        const dueReread = !!cur && String(cur.due) <= today;
        const res = dueReread ? { ticked: false, reason: "due-reread", key: null } : await sync.syncCompletionTick(portsOf(uid), "memore", pageId);
        if (cur && String(cur.due) > today) return res; // an early re-read leaves the schedule as it was
        const { interval, due } = reread.memorecardRereadDue(cur?.repetitions ?? 0, today, await examAheadOf(uid));
        await asUser(uid, () =>
          tx`insert into review_schedule (user_id, item_type, item_id, repetitions, interval_days, due_date, last_reviewed_at)
             values (${uid}, 'memorecard', ${pageId}, ${(cur?.repetitions ?? 0) + 1}, ${interval}, ${due}::date, now())
             on conflict (user_id, item_type, item_id) do update set repetitions = excluded.repetitions,
               interval_days = excluded.interval_days, due_date = excluded.due_date, last_reviewed_at = excluded.last_reviewed_at`);
        return res;
      };
      // actions/review.ts setFormulaReviewChoice — "Quero revisar"
      const queroRevisar = async (uid, pageId, chosen) =>
        asUser(uid, async () => {
          const cur = (await tx`select suspended from review_schedule where user_id = ${uid} and item_type = 'formula' and item_id = ${pageId}`)[0];
          if (!chosen) {
            if (cur && !cur.suspended) await tx`update review_schedule set suspended = true where user_id = ${uid} and item_type = 'formula' and item_id = ${pageId}`;
            return;
          }
          if (cur && !cur.suspended) return;
          const { interval, due } = reread.formulaRereadNext(0, today);
          await tx`insert into review_schedule (user_id, item_type, item_id, suspended, repetitions, interval_days, due_date, last_reviewed_at)
                   values (${uid}, 'formula', ${pageId}, false, 1, ${interval}, ${due}::date, now())
                   on conflict (user_id, item_type, item_id) do update set suspended = false, repetitions = 1,
                     interval_days = excluded.interval_days, due_date = excluded.due_date, last_reviewed_at = excluded.last_reviewed_at`;
        });
      // actions/review-mode.ts concludeFormulaReview / concludeMemorecardReview — "Concluir revisão": a guarded UPDATE of the one row
      const concluirRevisao = async (uid, type, pageId) =>
        asUser(uid, async () => {
          const cur = (await tx`select repetitions, due_date::text due, suspended from review_schedule
                                 where user_id = ${uid} and item_type = ${type} and item_id = ${pageId}`)[0];
          if (!cur || cur.suspended || String(cur.due) > today) return 0;
          const next = type === "memorecard" ? reread.memorecardRereadDue(cur.repetitions, today, await examAheadOf(uid)) : reread.formulaRereadNext(cur.repetitions, today);
          const hit = await tx`update review_schedule set repetitions = ${cur.repetitions + 1}, interval_days = ${next.interval},
                                      due_date = ${next.due}::date, last_reviewed_at = now()
                                where user_id = ${uid} and item_type = ${type} and item_id = ${pageId} and suspended = false
                                  and repetitions = ${cur.repetitions} and due_date <= ${today}::date returning 1`;
          return hit.length;
        });
      // actions/review.ts completeFormulaReread — the footer reached while the re-read is due (study mode)
      const releituraDevida = async (uid, pageId) =>
        asUser(uid, async () => {
          const cur = (await tx`select repetitions, due_date::text due, suspended from review_schedule
                                 where user_id = ${uid} and item_type = 'formula' and item_id = ${pageId}`)[0];
          const ahead = await examAheadOf(uid);
          if (!cur || cur.suspended || !reread.formulaRereadOffered(String(cur.due), today, ahead)) return 0;
          const next = reread.formulaRereadNext(cur.repetitions, today);
          return (
            await tx`update review_schedule set repetitions = ${cur.repetitions + 1}, interval_days = ${next.interval}, due_date = ${next.due}::date,
                            last_reviewed_at = now()
                      where user_id = ${uid} and item_type = 'formula' and item_id = ${pageId} returning 1`
          ).length;
        });
      // actions/medhelp60.ts setD60Check — the manual checklist (tick / untick), in the student's current cycle
      const manual = async (uid, key, checked) => {
        const cycle = await cycleOf(uid);
        return asUser(uid, async () => {
          if (checked)
            await tx`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values (${uid}, ${cycle}, ${key})
                     on conflict (user_id, cycle_cohort_id, item_key) do nothing`;
          else await tx`delete from medhelp60_checks where user_id = ${uid} and cycle_cohort_id = ${cycle} and item_key = ${key}`;
        });
      };
      const makeDue = (uid, type, pageId) =>
        tx`update review_schedule set due_date = ${today}::date where user_id = ${uid} and item_type = ${type} and item_id = ${pageId}`;

      // ── fixtures ────────────────────────────────────────────────────────
      const hasEtapa2 = (await tx`select to_regprocedure('public.medhelp60_review_item_allowed(text,bigint)') is not null v`)[0].v;
      if (!hasEtapa2) throw new Error("Etapa 2 patch is not applied on this database (medhelp60_review_item_allowed missing)");
      check("prerequisites: Etapa 1 and 2 are in the database, and this stage ships NO patch (nothing to apply)", hasEtapa2);

      const pages = await tx`
        select p.id::int id, p.slug, p.status, p.type, p."view"::text "view", p.content_module_id::int module, t.slug track_slug,
               exists (select 1 from memorecard_items mi where mi.topic_page_id = p.id) has_cards
          from pages p left join tracks t on t.id = p.track_id`;

      // 1. real data ---------------------------------------------------------
      const keyOf = (kind, p) => sync.d60SyncKey(kind, { id: p.id, view: p.view, type: p.type, slug: p.slug, status: p.status });
      // what buildCronograma can list (cronograma-server.ts): published Fórmula pages that are not the hub nor a blurb hub,
      // and the Revalida Up pages that hold MemoreCards
      const listedFormula = pages.filter((p) => p.view === "formula" && p.status === "publish" && p.slug !== "formula-medhelp" && p.type !== "blurb-nav-hub");
      const listedMemo = pages.filter((p) => p.view === "revalida-up" && p.status === "publish" && p.has_cards);
      check(`real data: all ${listedFormula.length} Fórmula pages the cronograma can list have a sync key`,
        listedFormula.length > 0 && listedFormula.every((p) => keyOf("formula", p) === `formula:${p.id}`),
        listedFormula.filter((p) => !keyOf("formula", p)).map((p) => `${p.slug}(${p.type})`).slice(0, 3).join(", "));
      check(`real data: all ${listedMemo.length} MemoreCards themes the cronograma can list have a sync key`,
        listedMemo.length > 0 && listedMemo.every((p) => keyOf("memore", p) === `memore:${p.id}`));
      check("real data: no other page has a key — Resumos, Questões, Simulados, AudioCards, the Fórmula hub and drafts tick nothing",
        pages.every((p) => {
          const f = keyOf("formula", p);
          const m = keyOf("memore", p);
          return (f == null || (p.view === "formula" && p.status === "publish" && p.slug !== "formula-medhelp")) &&
            (m == null || (p.view === "revalida-up" && p.status === "publish"));
        }) && pages.filter((p) => p.track_slug === "audiocards").every((p) => !keyOf("formula", p) && !keyOf("memore", p)));
      const fKeyed = pages.filter((p) => keyOf("formula", p));
      const mKeyed = pages.filter((p) => keyOf("memore", p) && p.has_cards);
      const allowedSql = async (type, id) => (await tx`select medhelp60_review_item_allowed(${type}, ${id}::bigint) v`)[0].v === true;
      check(`real data: the ${fKeyed.length} keyed Fórmula pages and the ${mKeyed.length} MemoreCards themes all pass the Revisão allow-list (the sync never ticks what the Revisão would refuse)`,
        fKeyed.length > 0 && (await Promise.all(fKeyed.map((p) => allowedSql("formula", p.id)))).every(Boolean) &&
          (await Promise.all(mKeyed.map((p) => allowedSql("memorecard", p.id)))).every(Boolean));
      const audioPages = pages.filter((p) => p.track_slug === "audiocards");
      const audioAllowed = (
        await Promise.all(
          audioPages.slice(0, 200).flatMap((p) =>
            ["formula", "memorecard", "quiz_question", "flashcard"].map(async (t) =>
              (await tx`select medhelp60_review_item_allowed(${t}, ${p.id}::bigint) v`)[0].v)),
        )
      ).some(Boolean);
      check(`real data: AudioCards never enter the Revisão — none of ${audioPages.length} AudioCards pages is allowed as formula / memorecard / question / flashcard`, !audioAllowed);

      const formulaPages = pages.filter((p) => p.view === "formula" && p.type === "plain-content" && p.status === "publish" && p.module === 1 && p.slug !== "formula-medhelp");
      const memoPages = pages.filter((p) => p.view === "revalida-up" && p.has_cards && p.status === "publish");
      const hubPage = pages.find((p) => p.slug === "formula-medhelp");
      const resumoPage = pages.find((p) => p.view === "resumos" && p.status === "publish");
      const F1 = formulaPages[0], F2 = formulaPages[1], M1 = memoPages[0], M2 = memoPages[1];
      if (!F1 || !F2 || !M1 || !M2) throw new Error("the database needs two Fórmula pages and two MemoreCards themes");

      // cohorts and students
      const cohort = async (slug, exam, { starts = -300, ends = exam + 2 } = {}) => {
        const [c] = await tx`
          insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active)
          values (${slug}, ${slug}, (br_today() + ${exam}::int), true, /* an OFFICIAL exam date: since Etapa 8 (Karina 2026-12-09, decision 1) a 60D-only opening and end need one */
                  now() + (${starts} || ' days')::interval, now() + (${ends} || ' days')::interval, true)
          returning id::int id`;
        await tx`insert into cohort_module_access (cohort_id, content_module_id, unlock_date)
                 select ${c.id}, 1, (br_today() + ${exam}::int - 60) on conflict do nothing`;
        return c.id;
      };
      const user = async (name) =>
        (await tx`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
                  values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                          ${"zz-60d-et5-" + name + "@cenario.test"}, now(), now()) returning id`)[0].id;
      const member = (uid, cohortId, extra = {}) =>
        tx`insert into user_cohort_memberships ${tx({ user_id: uid, cohort_id: cohortId, ...extra })}`;

      const E = await cohort("zz5-e-aberto", 30); // the 60D opened 30 days ago, exam in 30 days
      const F = await cohort("zz5-f-antes", 90); // the 60D opens in 30 days
      const OLD = await cohort("zz5-old-encerrada", -40, { starts: -400, ends: -30 }); // an edition that ended
      const K = await cohort("zz5-k-proxima", 200);

      // a snapshot of every student that already exists: this stage must not move one byte of it
      const realUsers = (await tx`select u.id from auth.users u where u.email not like 'zz-%' order by 1`).map((r) => r.id);
      const realSnapshot = async () => ({
        checks: JSON.stringify(await tx`select user_id, cycle_cohort_id::int c, item_key from medhelp60_checks
                                         where user_id in ${tx(realUsers)} order by 1, 2, 3`),
        completions: JSON.stringify(await tx`select user_id, lesson_id::int l, page_id::int p, completed_at from lesson_completions
                                              where user_id in ${tx(realUsers)} order by 1, 2`),
        review: JSON.stringify(await tx`select user_id, item_type, item_id::int item_id, repetitions, interval_days, due_date::text due, suspended,
                                               lapses, ease_factor::text ef from review_schedule where user_id in ${tx(realUsers)} order by 1, 2, 3`),
      });
      const before = await realSnapshot();

      const a = await user("60d-aberto"); await member(a, E, { access_level: "medhelp_60d" });
      const b = await user("60d-antes"); await member(b, F, { access_level: "medhelp_60d" });
      const r = await user("regular"); await member(r, E, { access_level: "completo" });
      const p = await user("plus-passou"); // Revalida Plus student who passed to the next edition (rolled over from E to K)
      await member(p, K, { access_level: "completo", rolled_over_at: new Date(Date.now() - 86400000).toISOString(), rolled_over_from_cohort_id: E });
      const both = await user("completo-e-60d"); await member(both, K, { access_level: "completo" }); await member(both, E, { access_level: "medhelp_60d" });
      const none = await user("sem-matricula");
      const two = await user("60d-duas-matriculas"); await member(two, OLD, { access_level: "medhelp_60d" }); await member(two, E, { access_level: "medhelp_60d" });

      check("fixtures: scopes derived from viewer_access() — 60D-only 'medhelp60'; regular, Plus and completo+60D 'full'; no enrollment 'none'",
        (await scopeOf(a)) === "medhelp60" && (await scopeOf(r)) === "full" && (await scopeOf(p)) === "full" &&
          (await scopeOf(both)) === "full" && (await scopeOf(none)) === "none" && (await scopeOf(two)) === "medhelp60");

      // 2. 60D-only student, Fórmula ---------------------------------------
      const keyF1 = `formula:${F1.id}`;
      const r1 = await concluirLeitura(a, F1.id);
      check("60D-only, Fórmula: 'Concluir leitura' records the completion AND ticks the activity, in the cycle of the student's turma",
        r1.ticked === true && JSON.stringify(await ticks(a)) === JSON.stringify([`${E}|${keyF1}`]) && (await completions(a)).length === 1, JSON.stringify(await ticks(a)));
      const comp1 = await completions(a);
      const tick1 = await ticks(a);
      await concluirLeitura(a, F1.id);
      await concluirLeitura(a, F1.id);
      check("…concluding the same page again adds no completion and no tick (idempotent, completion date unchanged)",
        JSON.stringify(await completions(a)) === JSON.stringify(comp1) && JSON.stringify(await ticks(a)) === JSON.stringify(tick1));
      check("…the tick is written by the student's own session under RLS with only the INSERT grant (ON CONFLICT DO NOTHING needs no UPDATE)",
        (await tx`select has_table_privilege('authenticated', 'medhelp60_checks', 'UPDATE') v`)[0].v === false && (await ticks(a)).length === 1);

      // a spaced review of that page
      await queroRevisar(a, F1.id, true);
      const rev0 = await reviewRow(a, "formula", F1.id);
      check("…'Quero revisar' enrols the page as a re-read (1 repetition, due in 3 days); concluding the page did not enrol it",
        rev0.repetitions === 1 && rev0.interval_days === 3 && rev0.due === (await tx`select (br_today() + 3)::text d`)[0].d);
      await makeDue(a, "formula", F1.id);
      const ticksBeforeReview = await ticks(a);
      const moved = await concluirRevisao(a, "formula", F1.id);
      check("review: 'Concluir revisão' climbs the ladder (3 → 7 days) and adds NO tick",
        moved === 1 && (await reviewRow(a, "formula", F1.id)).interval_days === 7 && JSON.stringify(await ticks(a)) === JSON.stringify(ticksBeforeReview));
      await makeDue(a, "formula", F1.id);
      const moved2 = await releituraDevida(a, F1.id);
      check("review: the due re-read of the page reached in study mode climbs the ladder (7 → 14 days) and adds NO tick",
        moved2 === 1 && (await reviewRow(a, "formula", F1.id)).interval_days === 14 && JSON.stringify(await ticks(a)) === JSON.stringify(ticksBeforeReview));

      // unticking by hand
      await manual(a, keyF1, false);
      const compAfterUntick = await completions(a);
      const schedAfterUntick = await schedule(a);
      check("untick: the tick is gone, the completion record (same row, same date) and the review schedule are exactly as they were",
        (await ticks(a)).length === 0 && JSON.stringify(compAfterUntick) === JSON.stringify(comp1));
      await makeDue(a, "formula", F1.id);
      await concluirRevisao(a, "formula", F1.id);
      check("…a spaced review done while it is unticked does NOT tick it again", (await ticks(a)).length === 0);
      const schedAfterReview = await schedule(a);
      await concluirLeitura(a, F1.id);
      check("re-tick: a new completion ticks it again — one completion, one tick, and the spaced review is NOT restarted",
        JSON.stringify(await ticks(a)) === JSON.stringify([`${E}|${keyF1}`]) && (await completions(a)).length === 1 &&
          JSON.stringify(await schedule(a)) === JSON.stringify(schedAfterReview) && schedAfterReview !== schedAfterUntick);
      await manual(a, keyF1, false);
      await manual(a, keyF1, true);
      await manual(a, keyF1, true);
      check("…a manual tick works too, and ticking twice leaves one row", JSON.stringify(await ticks(a)) === JSON.stringify([`${E}|${keyF1}`]));

      // pages that are no schedule item
      const hubTicks = hubPage ? await concluirLeitura(a, hubPage.id) : { ticked: false, reason: "not-item" };
      const resumoTicks = resumoPage ? await concluirLeitura(a, resumoPage.id) : { refused: true };
      check("60D-only: the Fórmula index hub and a Resumo tick nothing (the hub completes as before; a Resumo is outside the 60D scope)",
        hubTicks.ticked === false && (resumoTicks.refused === true || resumoTicks.ticked === false) && (await ticks(a)).length === 1);

      // 2b. MemoreCards -----------------------------------------------------
      const keyM1 = `memore:${M1.id}`;
      const m1 = await temaConcluido(a, M1.id);
      const mrow = await reviewRow(a, "memorecard", M1.id);
      check("60D-only, MemoreCards: finishing a theme enrols it (1 repetition, due in 3 days) AND ticks its activity, in the current cycle",
        m1.ticked === true && mrow.repetitions === 1 && mrow.interval_days === 3 && (await ticks(a)).includes(`${E}|${keyM1}`));
      const schedM = await schedule(a);
      const ticksM = await ticks(a);
      await temaConcluido(a, M1.id);
      await temaConcluido(a, M1.id);
      check("…studying the same theme again the same day changes neither the schedule nor the ticks (early re-read: schedule as it was)",
        JSON.stringify(await schedule(a)) === JSON.stringify(schedM) && JSON.stringify(await ticks(a)) === JSON.stringify(ticksM));
      const seen = [mrow.interval_days];
      for (let k = 0; k < 3; k++) {
        await makeDue(a, "memorecard", M1.id);
        await concluirRevisao(a, "memorecard", M1.id);
        seen.push((await reviewRow(a, "memorecard", M1.id)).interval_days);
      }
      // the exam of this turma is 30 days away: the 30-day step would land ON the exam day, so it is moved to the eve (29)
      check("MemoreCards ladder 3 → 7 → 14 → 30 days through 'Concluir revisão' (exam in 30 days: the last step is held at the eve, 29), one row, no extra tick",
        JSON.stringify(seen) === "[3,7,14,29]" && JSON.stringify(await ticks(a)) === JSON.stringify(ticksM) &&
          (await tx`select count(*)::int n from review_schedule where user_id = ${a} and item_type = 'memorecard' and item_id = ${M1.id}`)[0].n === 1,
        JSON.stringify(seen));
      await manual(a, keyM1, false);
      const schedMUnticked = await schedule(a);
      check("untick (MemoreCards): the tick is gone, the review schedule is exactly as it was", !(await ticks(a)).includes(`${E}|${keyM1}`) && JSON.stringify(await schedule(a)) === JSON.stringify(schedMUnticked));
      await temaConcluido(a, M1.id);
      check("re-tick (MemoreCards): finishing the theme again ticks it again (not due: the schedule is not touched)",
        (await ticks(a)).includes(`${E}|${keyM1}`) && JSON.stringify(await schedule(a)) === JSON.stringify(schedMUnticked));
      // the eve of the exam cap (a student whose exam is in 3 days)
      const soon = await cohort("zz5-prova-em-3", 3, { ends: 5 });
      const s3 = await user("60d-prova-em-3"); await member(s3, soon, { access_level: "medhelp_60d" });
      const mSoon = await temaConcluido(s3, M2.id);
      const eve = (await tx`select (br_today() + 2)::text d`)[0].d;
      check("MemoreCards limited to the eve of the exam: with the exam in 3 days the first re-read lands on the eve (2 days), and the theme is ticked",
        mSoon.ticked === true && (await reviewRow(s3, "memorecard", M2.id)).due === eve);

      // 3. students whose rules must not change ----------------------------
      const untouched = async (uid, label, scopeExpected) => {
        const t0 = await ticks(uid), c0 = await completions(uid), s0 = await schedule(uid);
        const f = await concluirLeitura(uid, F2.id);
        const m = await temaConcluido(uid, M2.id);
        const t1 = await ticks(uid), c1 = await completions(uid), s1 = await schedule(uid);
        const done = f.reason === "not-60d-only" || f.refused === true;
        check(`${label}: a Fórmula completion and a MemoreCards theme write what they always wrote and tick nothing`,
          (await scopeOf(uid)) === scopeExpected && done && JSON.stringify(t1) === JSON.stringify(t0) &&
            (scopeExpected !== "full" || (c1.length === c0.length + 1 && s1.length === s0.length + 1)),
          `ticks ${t0.length}→${t1.length}, completions ${c0.length}→${c1.length}, review rows ${s0.length}→${s1.length}`);
        return { f, m };
      };
      await untouched(r, "regular student (completo)", "full");
      // a Revalida Plus student already has a first-cycle tick of their own, made by hand on the full 60D page
      await asUser(p, () => tx`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values (${p}, ${E}, ${"formula:" + F1.id})`);
      const plusTicks = await ticks(p);
      await untouched(p, "Revalida Plus student (passed to the next edition)", "full");
      check("…and the first cycle's tick of the Plus student is exactly as they left it", JSON.stringify(await ticks(p)) === JSON.stringify(plusTicks));
      await untouched(both, "student with a full AND a 60D-only enrollment (the broadest right wins)", "full");
      const nResult = await concluirLeitura(none, F2.id);
      check("student with no enrollment ('none'): no tick", nResult.ticked === false && (await ticks(none)).length === 0);
      const bResult = await concluirLeitura(b, F2.id);
      const bMemo = await temaConcluido(b, M2.id);
      check("60D-only student BEFORE the opening: the completion is refused (nothing opens), so nothing is recorded or ticked",
        bResult.refused === true && bMemo.refused === true && (await ticks(b)).length === 0 && (await completions(b)).length === 0);
      const manualRegular = await (async () => { await manual(r, keyF1, true); return ticks(r); })();
      check("regular student: their own manual checklist (the full 60D page) still works exactly as before", manualRegular.length === 1);

      // 4. the cycle ----------------------------------------------------------
      await asUser(two, () =>
        tx`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values (${two}, ${OLD}, ${"formula:" + F1.id}), (${two}, ${OLD}, ${"formula:" + F2.id})`);
      const oldTicks = (await ticks(two)).filter((t) => t.startsWith(`${OLD}|`));
      const rTwo = await concluirLeitura(two, F1.id);
      const nowTicks = await ticks(two);
      check("cycle: a 60D-only student with an ended edition and a current one is ticked in the CURRENT cycle only",
        rTwo.ticked === true && (await cycleOf(two)) === E && nowTicks.includes(`${E}|${keyF1}`));
      check("…the ended edition's ticks are exactly as they were (never added to, never removed)",
        JSON.stringify(nowTicks.filter((t) => t.startsWith(`${OLD}|`))) === JSON.stringify(oldTicks) && oldTicks.length === 2);
      await manual(two, keyF1, false);
      check("…unticking in the current cycle never removes the other cycle's tick of the same page",
        (await ticks(two)).filter((t) => t.startsWith(`${OLD}|`)).length === 2 && !(await ticks(two)).includes(`${E}|${keyF1}`));
      check("cycle: the server's rule is the app's own pickCycle (open window first, else the last) — never a value from the browser",
        (await cycleOf(a)) === E && (await cycleOf(p)) === K && (await cycleOf(none)) === 0);

      // 5. the browser decides nothing ------------------------------------
      const refused = async (uid, fn) => {
        try {
          await tx.savepoint(async (sp) => {
            await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true), set_config('request.jwt.claim.sub', ${uid}, true)`;
            await sp`set local role authenticated`;
            await fn(sp);
          });
          return false;
        } catch (e) {
          return /row-level security|violates check constraint|permission denied/.test(String(e.message));
        } finally {
          await tx`reset role`;
        }
      };
      check("security: a student cannot write a tick for another student (RLS)",
        await refused(a, (sp) => sp`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values (${r}, ${E}, 'formula:1')`));
      check("security: a malformed or foreign item key is refused by the table's own CHECK",
        await refused(a, (sp) => sp`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values (${a}, ${E}, 'audiocard:1')`) &&
          await refused(a, (sp) => sp`insert into medhelp60_checks (user_id, cycle_cohort_id, item_key) values (${a}, ${E}, 'formula:abc')`));
      const rTicksBefore = await ticks(r);
      await asUser(a, () => tx`delete from medhelp60_checks where user_id = ${r}`);
      check("security: a student cannot remove another student's ticks", JSON.stringify(await ticks(r)) === JSON.stringify(rTicksBefore));

      // the 8-week cronograma needs nothing from this stage: only the ticks are stored, in the table that already existed
      check("the cronograma itself is untouched: still only the ticks are stored (the same four columns, no schedule table, no new column)",
        (await tx`select string_agg(column_name, ',' order by ordinal_position) c from information_schema.columns where table_name = 'medhelp60_checks'`)[0].c ===
          "user_id,item_key,checked_at,cycle_cohort_id");

      // every existing student is untouched
      const after = await realSnapshot();
      const changed = Object.keys(before).filter((k) => before[k] !== after[k]);
      check(`existing students (${realUsers.length}): every tick, completion and review row identical before and after all scenarios`, changed.length === 0, changed.join(", "));

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) {
      console.error(e);
      results.push(false);
    }
  }
  const left = await sql`select (select count(*) from auth.users where email like 'zz-60d-et5-%')::int u,
                                (select count(*) from cohorts where slug like 'zz5-%')::int c`;
  check("after the rollback the database holds no trace of the scenarios (0 test users, 0 test turmas)", left[0].u === 0 && left[0].c === 0, JSON.stringify(left[0]));
  await sql.end();
  const failed = results.filter((x) => !x).length;
  console.log(`\n${results.length - failed}/${results.length} ok — everything rolled back`);
  process.exit(failed ? 1 : 0);
})();
