// MedHelp 60D independente — ETAPA 2 (permissões e segurança): proof on a TEST database, inside ONE transaction
// that is ALWAYS rolled back.
//
//   node scripts/60d-etapa2-cenarios.js                 the local Supabase (55322)
//   node scripts/60d-etapa2-cenarios.js --db <url>      the copy of production (56322) — LOCAL HOSTS ONLY
//
// There is no --prod: rehearsals never run on production (Karina 2026-11-29). The script refuses any host that is not
// 127.0.0.1 / localhost. It needs the Etapa 1 patch already applied (access_level, viewer_access()…).
//
// 1. Snapshot, for EVERY student already in the database, what the RLS helpers answer (user_has_active_membership,
//    user_has_module_access(60D), viewer_access()) — before Etapa 2's patch.
// 2. Apply schema-patch-60d-etapa2-permissoes.sql, snapshot again: identical (the patch is additive).
// 3. Parity: the SQL scope / allow-list equal the TypeScript mirror (app/src/lib/access/content-scope.ts) for EVERY page
//    and question in the database.
// 4. Scenarios with its own turmas and students (zz-60d-et2-): before the opening, after, after the end, extension,
//    exam postponed after the opening, full + 60D in different editions, Revisão allow-list, general switch on/off,
//    cron recipients, admin alert.
// 5. Apply the rollback file and snapshot again: identical to step 1.
// Everything is rolled back at the end.

const fs = require("fs");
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

const load = (rel) => import(pathToFileURL(path.join(root, "app", "src", rel)).href);

(async () => {
  const scope = await load("lib/access/content-scope.ts");
  const levels = await load("lib/access/levels.ts");
  const reviewPure = await load("lib/review/medhelp60-review.ts");

  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      const as = async (uid) =>
        tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true),
                  set_config('request.jwt.claim.sub', ${uid}, true)`;
      const active = async (uid) => (await as(uid), (await tx`select user_has_active_membership() v`)[0].v);
      const mod = async (uid, m = 1) => (await as(uid), (await tx`select user_has_module_access(${m}::smallint) v`)[0].v);
      const viewerRows = async (uid) => {
        await as(uid);
        return (await tx`select * from viewer_access()`).map((r) => ({
          cohort_id: Number(r.cohort_id),
          access_level: r.access_level,
          is_open: r.is_open,
          access_ends_on: r.access_ends_on == null ? null : String(r.access_ends_on.toISOString?.() ?? r.access_ends_on).slice(0, 10),
          medhelp60_unlock_date: r.medhelp60_unlock_date == null ? null : String(r.medhelp60_unlock_date.toISOString?.() ?? r.medhelp60_unlock_date).slice(0, 10),
          medhelp60_open: r.medhelp60_open,
        }));
      };
      // The same derivation lib/access/viewer-access.ts applies to viewer_access(): scope = full | medhelp60 | none.
      const scopeOf = async (uid) => {
        const rows = (await viewerRows(uid))
          .filter((r) => r.access_level === "completo" || r.access_level === "medhelp_60d")
          .map((r) => ({
            cohortId: r.cohort_id,
            level: r.access_level,
            isOpen: r.is_open === true,
            accessEndsOn: r.access_ends_on,
            medhelp60UnlockDate: r.medhelp60_unlock_date,
            medhelp60Open: r.medhelp60_open === true,
            rolledOverFromCohortId: null,
          }));
        const a = levels.summarizeAccess(rows);
        return a.full ? "full" : a.medhelp60Only ? "medhelp60" : "none";
      };
      const canOpen = async (uid, pageId) =>
        (await as(uid), (await tx`select viewer_medhelp60_can_open_page(${pageId}::bigint) v`)[0].v);

      const realUsers = async () =>
        tx`select distinct m.user_id from user_cohort_memberships m
            join auth.users u on u.id = m.user_id
           where u.email not like 'zz-%' order by 1`;
      const snapshot = async () => {
        const out = {};
        for (const { user_id } of await realUsers()) {
          out[user_id] = JSON.stringify([await active(user_id), await mod(user_id), await viewerRows(user_id)]);
        }
        return out;
      };
      const diff = (a, b) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]);

      const fnExists = async (sig) => (await tx`select to_regprocedure(${sig}) is not null v`)[0].v;
      const NEW_FUNCTIONS = [
        "public.medhelp60_page_in_scope(bigint)",
        "public.viewer_medhelp60_can_open_page(bigint)",
        "public.medhelp60_review_item_allowed(text,bigint)",
        "public.medhelp60_review_schedule_rows(uuid)",
      ];

      const hasEtapa1 = await fnExists("public.viewer_access()");
      if (!hasEtapa1) throw new Error("Etapa 1 patch is not applied on this database (viewer_access() missing)");
      if (await fnExists(NEW_FUNCTIONS[0])) {
        console.log("(the database already has the Etapa 2 patch: removing it inside the transaction to measure 'before')");
        // The rollback refuses while a 60D enrollment exists (local test students): set them aside in this
        // transaction (it is always rolled back, so they come back untouched).
        const aside = await tx`delete from user_cohort_memberships where access_level = 'medhelp_60d' returning user_id`;
        if (aside.length) console.log(`(${aside.length} existing medhelp_60d enrollment(s) set aside inside the transaction)`);
        await tx.unsafe(strip("schema-patch-60d-etapa2-permissoes-rollback.sql"));
      }

      // ── 1–2. before / after for every existing student ───────────────────
      const before = await snapshot();
      check(`before the patch: none of the ${NEW_FUNCTIONS.length} new functions exists`,
        (await Promise.all(NEW_FUNCTIONS.map(fnExists))).every((x) => x === false));
      await tx.unsafe(strip("schema-patch-60d-etapa2-permissoes.sql"));
      const after = await snapshot();
      const changed = diff(before, after);
      check(`existing students (${Object.keys(before).length}): active / module / viewer_access() identical before and after the patch`,
        changed.length === 0, changed.slice(0, 5).map((u) => `${u}`).join("; "));
      check("the patch is additive: re-applying it changes nothing (idempotent)", await (async () => {
        await tx.unsafe(strip("schema-patch-60d-etapa2-permissoes.sql"));
        return diff(after, await snapshot()).length === 0;
      })());

      // grants: nothing the browser could call except the viewer-bound function
      const can = async (role, sig) => (await tx`select has_function_privilege(${role}, ${sig}, 'EXECUTE') v`)[0].v;
      check("grants: scope / allow-list / rows functions are NOT executable by anon or authenticated (service_role only)",
        (await Promise.all(
          [NEW_FUNCTIONS[0], NEW_FUNCTIONS[2], NEW_FUNCTIONS[3]].flatMap((f) => [can("anon", f), can("authenticated", f)]),
        )).every((x) => x === false) &&
          (await Promise.all([NEW_FUNCTIONS[0], NEW_FUNCTIONS[2], NEW_FUNCTIONS[3]].map((f) => can("service_role", f)))).every(Boolean));
      check("grants: viewer_medhelp60_can_open_page() is executable by authenticated and service_role, NOT by anon",
        (await can("authenticated", NEW_FUNCTIONS[1])) && (await can("service_role", NEW_FUNCTIONS[1])) && !(await can("anon", NEW_FUNCTIONS[1])));

      // ── 3. parity SQL ⇄ TypeScript for every page and question ───────────
      const pages = await tx`
        select p.id::int id, p.slug, p.status, p.view::text "view", p.content_module_id::int module, t.slug track_slug,
               medhelp60_page_in_scope(p.id) sql_scope,
               medhelp60_review_item_allowed('formula', p.id) sql_formula,
               medhelp60_review_item_allowed('memorecard', p.id) sql_memorecard,
               exists (select 1 from memorecard_items mi where mi.topic_page_id = p.id) has_cards
          from pages p left join tracks t on t.id = p.track_id`;
      const tsPage = (p) => ({ status: p.status, content_module_id: p.module, track_slug: p.track_slug });
      const scopeMismatch = pages.filter((p) => scope.isMedhelp60ScopePage(tsPage(p)) !== p.sql_scope);
      check(`scope parity: SQL = TypeScript for all ${pages.length} pages`, scopeMismatch.length === 0,
        scopeMismatch.slice(0, 3).map((p) => p.slug).join(", "));
      const inScope = pages.filter((p) => p.sql_scope);
      check("scope: module 1 pages (published) and AudioCards pages (published) are in scope",
        inScope.length > 0 &&
          pages.filter((p) => p.status === "publish" && (p.module === 1 || p.track_slug === "audiocards")).every((p) => p.sql_scope),
        `${inScope.length} pages`);
      check("scope: nothing in scope outside module 1 / AudioCards, and no draft", inScope.every((p) => p.status === "publish" && (p.module === 1 || p.track_slug === "audiocards")));
      check("scope: Revalida Up, Questões, Resumos, Flashcards, MedVoice, ordinary simulados are NOT in scope",
        pages.filter((p) => p.module !== 1 && p.track_slug !== "audiocards").every((p) => !p.sql_scope));
      check("scope: the 7 Simulados 100Q (view simulados, module 1) are in scope",
        pages.filter((p) => p.view === "simulados" && p.module === 1 && p.status === "publish").every((p) => p.sql_scope));

      const asReviewPage = (p) => ({ slug: p.slug, status: p.status, view: p.view, content_module_id: p.module });
      const fMis = pages.filter((p) => scope.isMedhelp60ReviewItemAllowed({ itemType: "formula", page: asReviewPage(p) }) !== p.sql_formula);
      const mMis = pages.filter((p) => scope.isMedhelp60ReviewItemAllowed({ itemType: "memorecard", page: asReviewPage(p), hasCards: p.has_cards }) !== p.sql_memorecard);
      check(`review allow-list parity (formula): SQL = TypeScript for all ${pages.length} pages`, fMis.length === 0, fMis.slice(0, 3).map((p) => p.slug).join(", "));
      check(`review allow-list parity (memorecard): SQL = TypeScript for all ${pages.length} pages`, mMis.length === 0, mMis.slice(0, 3).map((p) => p.slug).join(", "));
      const questions = await tx`
        select q.id::int id, p.slug, p.status, p.view::text "view", p.content_module_id::int module,
               medhelp60_review_item_allowed('quiz_question', q.id) allowed
          from quiz_questions q join pages p on p.id = q.page_id`;
      const qMis = questions.filter((q) => scope.isMedhelp60ReviewItemAllowed({ itemType: "quiz_question", page: asReviewPage(q) }) !== q.allowed);
      check(`review allow-list parity (quiz_question): SQL = TypeScript for all ${questions.length} questions`, qMis.length === 0, qMis.slice(0, 3).map((q) => q.id).join(", "));
      const allowedQuestions = questions.filter((q) => q.allowed);
      check("review allow-list: only questions of a Simulado 100Q (view simulados + module 1, published) are allowed",
        allowedQuestions.length > 0 && allowedQuestions.every((q) => q.view === "simulados" && q.module === 1 && q.status === "publish"),
        `${allowedQuestions.length} questions`);
      check("review allow-list: a regular quiz question and a regular simulado question are NOT allowed",
        questions.filter((q) => q.view === "quiz" || (q.view === "simulados" && q.module !== 1)).every((q) => !q.allowed));
      const flashIds = await tx`select id::int id from flashcard_items limit 3`;
      check("review allow-list: flashcards, clinact_case, '', NULL and unknown types are refused (any id)",
        (await tx`select medhelp60_review_item_allowed('flashcard', ${flashIds[0]?.id ?? 1}::bigint) a,
                         medhelp60_review_item_allowed('clinact_case', 1) b, medhelp60_review_item_allowed('', 1) c,
                         medhelp60_review_item_allowed(null, 1) d, medhelp60_review_item_allowed('whatever', 1) e`)
          .every((r) => !r.a && !r.b && !r.c && !r.d && !r.e));
      const formulaPage = pages.find((p) => p.sql_formula);
      const memoPage = pages.find((p) => p.sql_memorecard && p.view === "revalida-up");
      check("review allow-list: a Fórmula MedHelp page and a MemoreCards (Revalida Up with cards) are allowed",
        !!formulaPage && !!memoPage, `${formulaPage?.slug} / ${memoPage?.slug}`);
      check("review allow-list: a Revalida Up page WITHOUT cards is not a MemoreCards deck",
        pages.filter((p) => p.view === "revalida-up" && !p.has_cards).every((p) => !p.sql_memorecard));

      // ── 4. fixtures ──────────────────────────────────────────────────────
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
                          ${"zz-60d-et2-" + name + "@cenario.test"}, now(), now()) returning id`)[0].id;
      const member = (uid, cohortId, extra = {}) =>
        tx`insert into user_cohort_memberships ${tx({ user_id: uid, cohort_id: cohortId, ...extra })}`;

      const E = await cohort("zz2-e-aberto", 30);          // 60D open (unlocked 30 days ago)
      const F = await cohort("zz2-f-antes", 90);           // 60D opens in 30 days
      const G = await cohort("zz2-g-dia-prova", 0);        // exam is TODAY
      const H = await cohort("zz2-h-pos-prova", -1, { ends: 5 }); // exam was yesterday (turma window still open)
      const K = await cohort("zz2-k-proxima", 200);

      const pagePublishModule1 = pages.find((p) => p.status === "publish" && p.module === 1);
      const pageAudio = pages.find((p) => p.status === "publish" && p.track_slug === "audiocards");
      const pageOrdinary = pages.find((p) => p.status === "publish" && p.module == null && p.track_slug == null && p.view === "quiz")
        ?? pages.find((p) => p.status === "publish" && p.module == null && p.track_slug == null);
      const pageDraft = pages.find((p) => p.status !== "publish" && p.module === 1);
      const scopePagesPublished = pages.filter((p) => p.sql_scope);
      // How many of ALL pages the student may open (one query: the same function the app calls, once per page).
      const openCount = async (uid) =>
        (await as(uid), (await tx`select count(*)::int n from pages where viewer_medhelp60_can_open_page(id)`)[0].n);

      // 60D-only, after the opening: EVERY published module-1 page and EVERY AudioCards page opens; nothing else.
      const a = await user("60d-aberto");
      await member(a, E, { access_level: "medhelp_60d" });
      check("60D-only after the opening: a module-1 page and an AudioCards page open; an ordinary page and a draft do not",
        (await canOpen(a, pagePublishModule1.id)) === true && (await canOpen(a, pageAudio.id)) === true &&
          (await canOpen(a, pageOrdinary.id)) === false && (pageDraft ? (await canOpen(a, pageDraft.id)) === false : true));
      await as(a);
      const [{ n: wrong }] = await tx`select count(*)::int n from pages
                                       where viewer_medhelp60_can_open_page(id) is distinct from medhelp60_page_in_scope(id)`;
      check(`60D-only after the opening: of ALL ${pages.length} pages, exactly the ${scopePagesPublished.length} in scope open (every module-1 and every AudioCards page, nothing else)`,
        wrong === 0, `${wrong} differences`);
      check("60D-only: a page id that does not exist is refused (fail closed)", (await canOpen(a, 999999999)) === false);
      check("60D-only: scope derived from viewer_access() is 'medhelp60'", (await scopeOf(a)) === "medhelp60");

      // before the opening: nothing opens, AudioCards included
      const b = await user("60d-antes");
      await member(b, F, { access_level: "medhelp_60d" });
      check("60D-only BEFORE the opening: no page opens (module pages and AudioCards included)", (await openCount(b)) === 0);
      check("…the enrollment is open (waiting screen) → scope 'medhelp60', but nothing of the content", (await scopeOf(b)) === "medhelp60");
      check("…AudioCards specifically closed before the opening", (await canOpen(b, pageAudio.id)) === false);

      // exam day / after the end / extension
      const gd = await user("60d-dia-prova");
      await member(gd, G, { access_level: "medhelp_60d" });
      check("60D-only ON the exam day: still open (inclusive)", (await canOpen(gd, pagePublishModule1.id)) === true);
      const c = await user("60d-pos-prova");
      await member(c, H, { access_level: "medhelp_60d" });
      check("60D-only the day AFTER the exam: no page opens (even AudioCards), scope 'none'",
        (await openCount(c)) === 0 && (await scopeOf(c)) === "none");
      await tx`update user_cohort_memberships set access_extended_until = br_today() where user_id = ${c}`;
      check("…administrative extension through today: opens again", (await canOpen(c, pagePublishModule1.id)) === true && (await canOpen(c, pageAudio.id)) === true);
      await tx`update user_cohort_memberships set access_extended_until = br_today() - 1 where user_id = ${c}`;
      check("…extension that ended yesterday: closed", (await openCount(c)) === 0);
      await tx`update user_cohort_memberships set access_extended_until = null where user_id = ${c}`;

      // exam postponed AFTER the opening: stays open (recorded release); a student who joins later waits
      const d = await user("60d-liberado");
      await member(d, E, { access_level: "medhelp_60d" });
      check("(released student before the postponement: open)", (await canOpen(d, pagePublishModule1.id)) === true);
      await tx`update cohorts set test_date = br_today() + 90 where id = ${E}`;
      const [ua] = await tx`select unlock_date::text d from cohort_module_access where cohort_id = ${E} and content_module_id = 1`;
      check("exam postponed after the opening: the unlock date moved into the future", ua.d > today, ua.d);
      check("…60D-only already released: pages STAY OPEN (module 1 and AudioCards)",
        (await canOpen(d, pagePublishModule1.id)) === true && (await canOpen(d, pageAudio.id)) === true &&
          (await canOpen(a, pagePublishModule1.id)) === true);
      const late = await user("60d-entrou-depois");
      await member(late, E, { access_level: "medhelp_60d" });
      check("…a student who joins AFTER the postponement waits for the new opening (no page opens)", (await openCount(late)) === 0);
      await tx`update cohorts set test_date = br_today() - 1 where id = ${E}`;
      check("exam brought forward to yesterday: access ends (follows the official date)", (await openCount(a)) === 0);
      await tx`update cohorts set test_date = br_today() + 30 where id = ${E}`;

      // completo in one edition + 60D-only in another: the full right is kept
      const m = await user("completo-e-60d");
      await member(m, K, { access_level: "completo" });
      await member(m, E, { access_level: "medhelp_60d" });
      await tx`update cohorts set test_date = br_today() + 30 where id = ${E}`;
      check("completo (edition K) + 60D-only (edition E): the full preparation is preserved (user_has_active_membership)", (await active(m)) === true);
      check("…scope derived from viewer_access() is 'full' (the broadest right wins)", (await scopeOf(m)) === "full");
      const mc = await user("completo-puro");
      await member(mc, E, { access_level: "completo" });
      check("a 'completo' student is 'full' and unaffected: full preparation + module 1 open",
        (await scopeOf(mc)) === "full" && (await active(mc)) === true && (await mod(mc)) === true);
      check("…and the 60D-only function says no to a 'completo'-only student (the app never asks it of a full viewer)",
        (await canOpen(mc, pagePublishModule1.id)) === false);
      const un = await user("sem-nivel");
      await member(un, E);
      check("an enrollment with no level: scope 'none', no page opens", (await scopeOf(un)) === "none" && (await openCount(un)) === 0);
      const noLevel = await tx`select user_id from memberships_without_access_level() where user_id = ${un}`;
      check("…and it is listed by memberships_without_access_level() (the admin alert / bell source)", noLevel.length === 1);
      const [{ n: withoutLevel }] = await tx`select count(*)::int n from memberships_without_access_level()`;
      check("…the alert counts it", withoutLevel >= 1, `${withoutLevel}`);
      await tx`update user_cohort_memberships set access_level = 'completo' where user_id = ${un}`;
      check("…once a level is set it leaves the alert", (await tx`select 1 from memberships_without_access_level() where user_id = ${un}`).length === 0);

      // ── Revisão allow-list on real review_schedule rows ──────────────────
      const q100 = allowedQuestions[0];
      const qOrdinary = questions.find((q) => !q.allowed);
      const sched = async (uid, itemType, itemId, extra = {}) =>
        tx`insert into review_schedule ${tx({ user_id: uid, item_type: itemType, item_id: itemId, due_date: today, repetitions: 0, interval_days: 1, ...extra })}`;
      const r = await user("60d-revisao");
      await member(r, E, { access_level: "medhelp_60d" });
      await sched(r, "formula", formulaPage.id);
      await sched(r, "memorecard", memoPage.id);
      await sched(r, "quiz_question", q100.id);
      await sched(r, "quiz_question", qOrdinary.id);          // left over from an earlier life as a full student
      if (flashIds[0]) await sched(r, "flashcard", flashIds[0].id);
      const rows = await tx`select item_type, item_id::int item_id, suspended, due_date::text due_date, repetitions, interval_days,
                                   last_reviewed_at, ease_factor, lapses, specialty_id
                              from medhelp60_review_schedule_rows(${r}::uuid) order by item_type, item_id`;
      check("Revisão rows of a 60D-only student: Fórmula + MemoreCards + the 100Q question — NOT the flashcard, NOT the ordinary question",
        rows.length === 3 &&
          rows.some((x) => x.item_type === "formula") && rows.some((x) => x.item_type === "memorecard") &&
          rows.some((x) => x.item_type === "quiz_question" && x.item_id === q100.id) &&
          !rows.some((x) => x.item_type === "flashcard") && !rows.some((x) => x.item_id === qOrdinary.id && x.item_type === "quiz_question"),
        rows.map((x) => `${x.item_type}:${x.item_id}`).join(", "));
      const counts = reviewPure.reviewCountsFrom(rows.map((x) => ({ ...x, item_id: Number(x.item_id) })), today);
      check("…the counters computed from those rows count exactly the 3 allowed items (the 2 others never appear)",
        counts.dueTotal === 3 && counts.dueFlashcards === 0, JSON.stringify(counts));
      const allRows = (await tx`select count(*)::int n from review_schedule where user_id = ${r}`)[0].n;
      check("…the leftover rows still exist in the table (never deleted), they are just never read", allRows === 5, `${allRows} rows`);
      check("…a user with no review rows gets an empty list", (await tx`select count(*)::int n from medhelp60_review_schedule_rows(${a}::uuid)`)[0].n === 0);

      // ── the general switch changes nothing ───────────────────────────────
      const matrix = async () => {
        const out = {};
        for (const [name, uid] of Object.entries({ a, b, c, d, gd, late, m, mc, un })) {
          out[name] = JSON.stringify([
            await active(uid), await mod(uid), await scopeOf(uid),
            await canOpen(uid, pagePublishModule1.id), await canOpen(uid, pageAudio.id), await canOpen(uid, pageOrdinary.id),
          ]);
        }
        return out;
      };
      const [setting] = await tx`select value from site_settings where key = 'medhelp60_independente_ativo'`;
      await tx`insert into site_settings (key, value) values ('medhelp60_independente_ativo', 'false')
               on conflict (key) do update set value = 'false'`;
      const swOff = await matrix();
      await tx`update site_settings set value = 'true' where key = 'medhelp60_independente_ativo'`;
      const swOn = await matrix();
      await tx`update site_settings set value = 'false' where key = 'medhelp60_independente_ativo'`;
      check(`general switch (found '${setting?.value ?? "absent"}'): ON and OFF give the same answers for ${Object.keys(swOff).length} students × 6 questions`,
        diff(swOff, swOn).length === 0, diff(swOff, swOn).join(","));
      const fnBodies = (await tx`select prosrc from pg_proc where proname = any(${NEW_FUNCTIONS.map((f) => f.split(".")[1].split("(")[0])})`)
        .map((x) => x.prosrc).join("\n");
      check("the new functions never read the commercial switch (medhelp60_independente_ativo)", !/independente_ativo/i.test(fnBodies));

      // ── cron recipients: regular students identical ──────────────────────
      const activeNow = async (completoOnly) => {
        const rows = completoOnly
          ? await tx`select distinct m.user_id::text uid from user_cohort_memberships m join cohorts c on c.id = m.cohort_id
                      join auth.users u on u.id = m.user_id
                      where m.access_level = 'completo' and c.membership_starts_at <= now() and c.membership_ends_at >= now()
                        and u.email not like 'zz-%'`
          : await tx`select distinct m.user_id::text uid from user_cohort_memberships m join cohorts c on c.id = m.cohort_id
                      join auth.users u on u.id = m.user_id
                      where c.membership_starts_at <= now() and c.membership_ends_at >= now()
                        and u.email not like 'zz-%'`;
        return rows.map((x) => x.uid).sort();
      };
      // A REGULAR student = every enrollment is 'completo' (every student that existed before the project is one).
      const regular = new Set(
        (await tx`select u.id::text uid from auth.users u
                   where u.email not like 'zz-%' and exists (select 1 from user_cohort_memberships m where m.user_id = u.id)
                     and not exists (select 1 from user_cohort_memberships m where m.user_id = u.id and m.access_level is distinct from 'completo')`)
          .map((x) => x.uid),
      );
      const everyone = await activeNow(false);
      const completoOnly = await activeNow(true);
      const left = everyone.filter((u) => !completoOnly.includes(u));
      check(`cron (weekly / daily / missed / milestones / review-due): the ${everyone.filter((u) => regular.has(u)).length} regular students in a live window are EXACTLY the same recipients`,
        JSON.stringify(everyone.filter((u) => regular.has(u))) === JSON.stringify(completoOnly.filter((u) => regular.has(u))) &&
          completoOnly.every((u) => everyone.includes(u)),
        `${everyone.length} in a window, ${completoOnly.length} recipients`);
      check("…the only students the filter drops are non-regular ones (60D-only / no level), never a regular student",
        left.every((u) => !regular.has(u)), `${left.length} dropped`);
      const inWindow = async (uid, completo) =>
        (await tx`select 1 from user_cohort_memberships m join cohorts c on c.id = m.cohort_id
                   where m.user_id = ${uid} and (${completo}::bool = false or m.access_level = 'completo')
                     and c.membership_starts_at <= now() and c.membership_ends_at >= now()`).length > 0;
      check("cron: a 60D-only student in a live window is a recipient of nothing (excluded)", (await inWindow(a, false)) === true && (await inWindow(a, true)) === false);
      check("cron: a student with completo + 60D-only rows stays a recipient through the completo row", (await inWindow(m, true)) === true);
      const expiry = async (cohortId, completo) =>
        (await tx`select user_id::text uid from user_cohort_memberships m
                   where cohort_id = ${cohortId} and rollover_to_cohort_id is null
                     and (${completo}::bool = false or access_level = 'completo') order by 1`).map((x) => x.uid);
      const realCohorts = await tx`select distinct c.id from cohorts c join user_cohort_memberships m on m.cohort_id = c.id
                                    join auth.users u on u.id = m.user_id where u.email not like 'zz-%' and c.slug not like 'zz%'`;
      let expiryDiff = 0;
      for (const { id } of realCohorts) {
        const x = await tx`select m.user_id::text uid from user_cohort_memberships m join auth.users u on u.id = m.user_id
                            where m.cohort_id = ${id} and m.rollover_to_cohort_id is null and u.email not like 'zz-%' order by 1`;
        const y = await tx`select m.user_id::text uid from user_cohort_memberships m join auth.users u on u.id = m.user_id
                            where m.cohort_id = ${id} and m.rollover_to_cohort_id is null and u.email not like 'zz-%'
                              and m.access_level = 'completo' order by 1`;
        // Only a non-regular member (60D-only / no level) may be missing from the filtered list.
        const yIds = new Set(y.map((r) => r.uid));
        if (y.some((r) => !x.some((q) => q.uid === r.uid)) || x.some((r) => !yIds.has(r.uid) && regular.has(r.uid))) expiryDiff++;
      }
      check(`cron expiry emails: in all ${realCohorts.length} real turmas every regular member is still a recipient with the 'completo' filter`, expiryDiff === 0);
      check("cron expiry emails: a 60D-only member of a turma is left out (their access ends by its own rule)",
        !(await expiry(E, true)).includes(a) && (await expiry(E, false)).includes(a));

      // ── 5. rollback restores the 'before' answers ─────────────────────────
      const refused = await (async () => {
        try {
          await tx.savepoint(async (sp) => sp.unsafe(strip("schema-patch-60d-etapa2-permissoes-rollback.sql")));
          return null;
        } catch (e) {
          return String(e.message);
        }
      })();
      check("rollback REFUSED while a MedHelp 60D enrollment exists (a reversal keeps the Etapa 2 gates)",
        /ROLLBACK_REFUSED/.test(refused ?? ""), refused ?? "it ran");
      await tx`delete from user_cohort_memberships where access_level = 'medhelp_60d'`;
      await tx`delete from review_schedule where user_id in (select id from auth.users where email like 'zz-60d-et2-%@cenario.test')`;
      await tx`delete from user_cohort_memberships where user_id in (select id from auth.users where email like 'zz-60d-et2-%@cenario.test')`;
      await tx.unsafe(strip("schema-patch-60d-etapa2-permissoes-rollback.sql"));
      const rolled = await snapshot();
      const changed2 = diff(before, rolled);
      check("rollback: every existing student back to exactly the 'before' answers", changed2.length === 0, changed2.slice(0, 5).join("; "));
      check("rollback: the 4 new functions are gone",
        (await Promise.all(NEW_FUNCTIONS.map(fnExists))).every((x) => x === false));
      check("rollback: Etapa 1 is untouched (access_level column, viewer_access(), memberships_without_access_level())",
        (await tx`select count(*)::int n from information_schema.columns where table_name = 'user_cohort_memberships' and column_name in ('access_level','access_extended_until')`)[0].n === 2 &&
          (await fnExists("public.viewer_access()")) && (await fnExists("public.memberships_without_access_level()")));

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
