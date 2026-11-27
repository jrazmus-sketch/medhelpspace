// MedHelp 60D — updating the materials between two cycles without touching the history
// (Karina 2026-11-27), played out on a real database inside ONE transaction that is ALWAYS
// rolled back.
//
//   node scripts/medhelp60-atualizacao-cenarios.js --db <url>   (default: the local Supabase)
//   node scripts/medhelp60-atualizacao-cenarios.js --prod       (read/write inside a rolled-back tx)
//
// It applies schema-patch-questoes-arquivo-historico-60d.sql on top of whatever the database has,
// creates its own simulado page, questions, turmas and students (prefixed zz-), runs the
// scenarios, and rolls everything back.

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
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-questoes-arquivo-historico-60d.sql"), "utf8"));

      const realBefore = await tx`select count(*)::int n, coalesce(sum(answered),0)::int a, coalesce(sum(correct),0)::int c from medhelp60_simulado_results`;
      const attemptsBefore = (await tx`select count(*)::int n from quiz_attempts`)[0].n;

      const [{ id: arch }] = await tx`select id from pages where slug = 'questoes-arquivadas'`;
      const [{ id: pageId }] = await tx`
        insert into pages (id, slug, title, type, status, view, content_module_id)
        values ((select max(id) + 1 from pages), 'simulado-100q-99', 'Simulado 99', 'h5p-quiz', 'publish', 'simulados', 1)
        returning id`;
      const addQuestions = async (n, from = 1, label = "v1") => {
        const ids = [];
        for (let i = 0; i < n; i++) {
          const [q] = await tx`
            insert into quiz_questions (page_id, position, question, answers)
            values (${pageId}, ${from + i}, ${"zz " + label + " q" + (from + i)}, ${tx.json([{ text: "a", correct: true, feedback: "" }, { text: "b", correct: false, feedback: "" }])})
            returning id`;
          ids.push(q.id);
        }
        return ids;
      };
      const user = async (name) =>
        (await tx`
          insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
          values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                  ${"zz-" + name + "@cenario.test"}, now(), now())
          returning id`)[0].id;
      const answer = async (uid, qid, ok, at = null) =>
        tx`insert into quiz_attempts (user_id, question_id, page_id, is_correct, created_at)
           values (${uid}, ${qid}, (select page_id from quiz_questions where id = ${qid}), ${ok}, coalesce(${at}::timestamptz, clock_timestamp()))`;
      const record = (uid, cycle, since = null) =>
        tx`select medhelp60_record_simulado_result(${uid}, ${cycle}::smallint, ${since}::timestamptz, ${pageId})`;
      const results_ = (uid) =>
        tx`select cycle_cohort_id c, title, total_questions t, answered a, correct k, frozen_at is not null frozen
             from medhelp60_simulado_results where user_id = ${uid} order by id`;

      const v1 = await addQuestions(10);
      const ana = await user("ana");
      const CYCLE1 = 901, CYCLE2 = 902;

      // ── 1. the result is written down at each answer ──────────────────────
      for (let i = 0; i < 10; i++) { await answer(ana, v1[i], i < 7); }
      await record(ana, CYCLE1);
      let r = await results_(ana);
      check("1. result of the first cycle is recorded (7 of 10)", r.length === 1 && r[0].a === 10 && r[0].k === 7 && r[0].t === 10, JSON.stringify(r[0]));

      // ── 2. editing a question / its answer key does not move the record ────
      await tx`update quiz_questions set question = 'zz texto novo', answers = ${tx.json([{ text: "a", correct: false, feedback: "" }, { text: "b", correct: true, feedback: "" }])} where id = ${v1[0]}`;
      r = await results_(ana);
      const [{ ok0 }] = await tx`select is_correct ok0 from quiz_attempts where user_id = ${ana} and question_id = ${v1[0]}`;
      check("2. question text and answer key edited: recorded result and the saved answer unchanged", r[0].a === 10 && r[0].k === 7 && ok0 === true);

      // ── 3. adding questions later does not change a finished cycle ─────────
      const extra = await addQuestions(2, 11);
      r = await results_(ana);
      check("3. two questions added afterwards: first-cycle record still 7 of 10", r[0].t === 10 && r[0].a === 10 && r[0].k === 7);

      // ── 4. a plain delete of an answered question is refused ───────────────
      let refused = false;
      try { await tx.savepoint(async (sp) => { await sp`delete from quiz_questions where id = ${v1[1]}`; }); }
      catch (e) { refused = /QUESTION_HAS_ANSWERS/.test(e.message); }
      check("4. deleting an answered question directly is refused", refused);
      refused = false;
      try { await tx.savepoint(async (sp) => { await sp`delete from pages where id = ${pageId}`; }); }
      catch (e) { refused = /QUESTION_HAS_ANSWERS/.test(e.message); }
      check("5. deleting the whole simulado page with answers is refused", refused);

      // ── 6. removing ONE question: archived with its answer, unanswered one deleted ──
      let out = await tx`select * from archive_or_delete_quiz_questions(${[v1[9], extra[1]]}::bigint[])`;
      const byId = new Map(out.map((o) => [String(o.out_question_id), o.out_result]));
      const [q9] = await tx`select page_id, archived_from_page_id from quiz_questions where id = ${v1[9]}`;
      const [{ n: a9 }] = await tx`select count(*)::int n from quiz_attempts where question_id = ${v1[9]} and page_id = ${arch}`;
      const [{ n: gone }] = await tx`select count(*)::int n from quiz_questions where id = ${extra[1]}`;
      check("6. answered question archived with its answer; unanswered one deleted",
        byId.get(String(v1[9])) === "archived" && byId.get(String(extra[1])) === "deleted" &&
        String(q9.page_id) === String(arch) && String(q9.archived_from_page_id) === String(pageId) && a9 === 1 && gone === 0);
      r = await results_(ana);
      check("7. first-cycle record untouched by the removal, and not closed (the simulado still exists)", r.length === 1 && r[0].a === 10 && r[0].k === 7 && r[0].t === 10 && !r[0].frozen);

      // ── 8. a question the student chose to review leaves the Revisão when removed ──
      await tx`insert into review_schedule (user_id, item_type, item_id, due_date) values (${ana}, 'quiz_question', ${v1[8]}, current_date)`;
      await tx`select * from archive_or_delete_quiz_questions(${[v1[8]]}::bigint[])`;
      const [rv] = await tx`select suspended from review_schedule where user_id = ${ana} and item_type = 'quiz_question' and item_id = ${v1[8]}`;
      check("8. removed question: its Revisão row is suspended, not deleted", rv && rv.suspended === true);

      // ── 9. second cycle: answers again, new record, first one intact ───────
      const passage = (await tx`select clock_timestamp() t`)[0].t;
      const live = (await tx`select id from quiz_questions where page_id = ${pageId} order by position`).map((q) => q.id);
      for (let i = 0; i < live.length; i++) await answer(ana, live[i], i < 2);
      await record(ana, CYCLE2, passage);
      r = await results_(ana);
      check("9. second cycle has its own record; the first is unchanged",
        r.length === 2 && r[0].c === CYCLE1 && r[0].a === 10 && r[0].k === 7 && r[1].c === CYCLE2 && r[1].a === live.length && r[1].k === 2 && r[1].t === live.length,
        JSON.stringify(r));
      const [{ n: kept }] = await tx`select count(*)::int n from quiz_attempts where user_id = ${ana}`;
      check("10. no answer was overwritten: every answer of both cycles is on file", kept === 10 + live.length, `${kept} answers`);

      // ── 11. the simulado is WHOLLY replaced while a student is in the middle ──
      const bia = await user("bia");
      for (let i = 0; i < 3; i++) await answer(bia, live[i], true);
      await record(bia, CYCLE2);
      out = await tx`select * from archive_or_delete_quiz_questions(${live}::bigint[])`;
      const v2 = await addQuestions(5, 1, "v2");
      r = await results_(ana);
      check("11. whole replacement: both cycles of the old version kept and marked as the previous version",
        r.length === 2 && r.every((x) => x.frozen) && r[0].k === 7 && r[1].k === 2);
      let rb = await results_(bia);
      check("12. student in the middle of the old version: partial result kept (3 answered), closed", rb.length === 1 && rb[0].a === 3 && rb[0].frozen);
      for (let i = 0; i < 5; i++) await answer(bia, v2[i], i === 0);
      await record(bia, CYCLE2);
      rb = await results_(bia);
      check("13. the same student starts the new version from zero, with its own record",
        rb.length === 2 && rb[0].frozen && rb[0].a === 3 && !rb[1].frozen && rb[1].a === 5 && rb[1].k === 1 && rb[1].t === 5, JSON.stringify(rb));
      const [{ n: old }] = await tx`select count(*)::int n from quiz_attempts a join quiz_questions q on q.id = a.question_id where q.archived_from_page_id = ${pageId}`;
      check("14. every answer to the replaced version is on file in the archive", old === 10 + live.length + 3, `${old} answers`);

      // ── 15. a result is the student's own; other students' rows untouched ──
      const [{ n: mine }] = await tx`select count(*)::int n from medhelp60_simulado_results where user_id not in (${ana}, ${bia})`;
      check("15. real students' recorded results untouched by all of this", mine === realBefore[0].n);
      const now = await tx`select coalesce(sum(answered),0)::int a, coalesce(sum(correct),0)::int c from medhelp60_simulado_results where user_id not in (${ana}, ${bia})`;
      check("16. real totals identical", now[0].a === realBefore[0].a && now[0].c === realBefore[0].c);
      const attemptsNow = (await tx`select count(*)::int n from quiz_attempts where user_id not in (${ana}, ${bia})`)[0].n;
      check("17. no real answer was deleted or moved out", attemptsNow === attemptsBefore);

      // ── 18. deleting a STUDENT still works (answers go with the account) ──
      let delOk = true;
      try { await tx.savepoint(async (sp) => { await sp`delete from auth.users where id = ${bia}`; }); } catch { delOk = false; }
      const [{ n: left }] = await tx`select count(*)::int n from quiz_questions where page_id = ${pageId}`;
      check("18. deleting a student account still works and leaves the questions", delOk && left === 5);

      console.log("\nReal Simulados 100Q on this database:");
      for (const s of await tx`
        select p.slug, (select count(*) from quiz_questions q where q.page_id = p.id)::int q,
               (select count(*) from medhelp60_simulado_results r where r.page_id = p.id)::int results
          from pages p where p.slug like 'simulado-100q-%' and p.slug <> 'simulado-100q-99' order by p.slug`)
        console.log(`  ${s.slug}: ${s.q} questões, ${s.results} resultado(s) registrado(s)`);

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
