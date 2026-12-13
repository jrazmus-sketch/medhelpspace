#!/usr/bin/env node
// Questões anuladas pelo Inep — counting rule (Karina 2026-12-11, message 1a26770f767ffb01, answer 2 SIM): scenarios
// for schema-patch-anuladas-contabilizacao.sql. ONE transaction, ROLLED BACK at the end: nothing stays.
// LOCAL HOSTS ONLY (local Supabase 55322 or the production copy 56322) — refuses any other host. Never --prod.
//
//   node scripts/anuladas-contabilizacao-cenarios.js [--db postgresql://postgres:postgres@127.0.0.1:55322/postgres]

const fs = require("fs");
const path = require("path");
const postgres = require(path.resolve(__dirname, "../node_modules/postgres"));

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--db") || "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost"].includes(host)) { console.error("refused: local hosts only"); process.exit(2); }

const sql = postgres(url, { max: 1, onnotice: () => {} });
let pass = 0, fail = 0;
const check = (ok, label, detail) => {
  (ok ? pass++ : fail++);
  console.log(`${ok ? "✔" : "✘"} ${label}${detail !== undefined ? ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})` : ""}`);
};
class Rollback extends Error {}

// Runs fn inside a savepoint and reports the SQLSTATE it raised (null when it did not raise); always rolled back.
async function raises(t, fn) {
  try { await t.savepoint(async (s) => { await fn(s); throw new Rollback(); }); return null; }
  catch (e) { return e instanceof Rollback ? null : (e.code || e.message); }
}

(async () => {
  try {
    await sql.begin(async (t) => {
      const [{ id: uid }] = await t`insert into auth.users (id, email, aud, role, instance_id)
        values (gen_random_uuid(), 'cenario-anuladas@local.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`;

      // Three official questions that are NOT annulled, each with one copy on a published Questões page.
      const valid = await t`
        select q.id, q.page_id, e.id as exam_id from quiz_questions q
          join exam_questions e on e.id = q.exam_question_id join pages p on p.id = q.page_id
         where not e.annulled and p.status = 'publish' and p.view = 'quiz'
           and (select count(*) from quiz_questions c where c.exam_question_id = e.id) = 1
         order by q.id limit 12`;
      const [annulledQ] = await t`
        select q.id, q.page_id, e.id as exam_id from quiz_questions q
          join exam_questions e on e.id = q.exam_question_id join pages p on p.id = q.page_id
         where e.annulled and p.status = 'publish' order by q.id limit 1`;
      check(valid.length === 12 && !!annulledQ, "fixtures: 12 valid official questions + 1 annulled one", { valid: valid.length, annulled: annulledQ?.id });
      const ins = (q, ok, extra = {}) => t`insert into quiz_attempts ${t({ user_id: uid, question_id: q.id, page_id: q.page_id, is_correct: ok, ...extra })}
        returning id, is_correct, annulled, error_category`;

      // ── C1: the database decides, from the registration at the moment of the answer ──
      {
        const [a] = await ins(valid[0], true);
        check(a.annulled === false && a.is_correct === true, "C1 valid question, right: recorded as right, not annulled");
        const [b] = await ins(valid[1], false);
        check(b.annulled === false && b.is_correct === false, "C1 valid question, wrong: recorded as wrong");
        const [c] = await ins(annulledQ, false, { error_category: "conteudo" });
        check(c.annulled === true && c.is_correct === null && c.error_category === null,
          "C1 annulled question, browser sent 'wrong' + an error tag: recorded as annulled, no verdict, no tag", c);
        const [d] = await ins(annulledQ, true);
        check(d.annulled === true && d.is_correct === null, "C1 annulled question, browser sent 'right': recorded as annulled, no verdict");
        const [e] = await ins(valid[2], true, { annulled: true });
        check(e.annulled === false && e.is_correct === true, "C1 a client cannot mark a valid answer as annulled");
        check((await raises(t, (s) => s`insert into quiz_attempts (user_id, question_id, page_id, is_correct) values (${uid}, ${valid[3].id}, ${valid[3].page_id}, null)`)) === "23502",
          "C1 valid question without a verdict: refused (23502)");
      }

      // ── C2: the constraints keep the record coherent on every path ──
      {
        const [r] = await t`select id from quiz_attempts where user_id = ${uid} and annulled limit 1`;
        const [v] = await t`select id from quiz_attempts where user_id = ${uid} and not annulled limit 1`;
        check((await raises(t, (s) => s`update quiz_attempts set is_correct = false where id = ${r.id}`)) === "23514", "C2 annulled answer cannot receive a verdict later (CHECK)");
        check((await raises(t, (s) => s`update quiz_attempts set error_category = 'conteudo' where id = ${r.id}`)) === "23514", "C2 annulled answer cannot receive an error tag (CHECK)");
        check((await raises(t, (s) => s`update quiz_attempts set annulled = true where id = ${v.id}`)) === "23514", "C2 a valid answer cannot be turned into an annulled one (CHECK)");
      }

      // ── C3: answers recorded before the rule are not recalculated ──
      {
        const [old] = await t`select count(*)::int n from quiz_attempts a join quiz_questions q on q.id = a.question_id
            join exam_questions e on e.id = q.exam_question_id where e.annulled and not a.annulled and a.user_id <> ${uid}`;
        // Rows recorded before the rule existed (11/12/2026) are never reclassified; rows recorded since then on an annulled
        // question are annulled by the rule itself, so they are left out.
        const [{ n: nullOld }] = await t`select count(*)::int n from quiz_attempts where user_id <> ${uid} and (annulled or is_correct is null) and created_at < timestamptz '2026-12-11 00:00:00-03'`;
        check(nullOld === 0, "C3 no earlier answer was rewritten (every earlier row keeps its verdict, annulled = false)", { earlier_on_annulled_questions: old.n });
      }

      // ── C4: Karina's example — 10 answered, 1 annulled, 7 right, 2 wrong → 7 / 9 = 77,8% ──
      {
        const [{ id: u2 }] = await t`insert into auth.users (id, email, aud, role, instance_id)
          values (gen_random_uuid(), 'cenario-anuladas-2@local.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`;
        for (let i = 0; i < 9; i++) await t`insert into quiz_attempts (user_id, question_id, page_id, is_correct) values (${u2}, ${valid[i].id}, ${valid[i].page_id}, ${i < 7})`;
        await t`insert into quiz_attempts (user_id, question_id, page_id, is_correct) values (${u2}, ${annulledQ.id}, ${annulledQ.page_id}, true)`;
        const [s] = await t`select count(*)::int studied, count(*) filter (where not annulled)::int valid,
            count(*) filter (where is_correct)::int correct, count(*) filter (where is_correct = false)::int wrong,
            count(*) filter (where annulled)::int annulled from quiz_attempts where user_id = ${u2}`;
        const pct = (s.correct / s.valid * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
        check(s.studied === 10 && s.valid === 9 && s.correct === 7 && s.wrong === 2 && s.annulled === 1 && pct === "77,8",
          "C4 10 studied · 9 valid · 7 right · 2 wrong · 1 annulled → 77,8%", { ...s, pct });
        // a session with only annulled questions has no percentage
        const [o] = await t`select count(*) filter (where not annulled)::int valid from quiz_attempts where user_id = ${u2} and question_id = ${annulledQ.id}`;
        check(o.valid === 0, "C4 a session with only annulled questions: 0 valid answers, no percentage");
      }

      // ── C5: annulled while a student is studying (mid-session): earlier answer kept, next one annulled, Revisão held ──
      {
        const q = valid[4];
        const [first] = await ins(q, false);
        // the wrong answer scheduled a Revisão (as gradeReviewItem would)
        const [rs] = await t`insert into review_schedule (user_id, item_type, item_id, ease_factor, interval_days, repetitions, due_date, lapses, suspended)
          values (${uid}, 'quiz_question', ${q.id}, 2.3, 1, 0, current_date + 1, 1, false) returning *`;
        // a second schedule the student had suspended on their own (must stay as the student left it)
        const q2 = valid[5];
        const [rsOwn] = await t`insert into review_schedule (user_id, item_type, item_id, ease_factor, interval_days, repetitions, due_date, lapses, suspended)
          values (${uid}, 'quiz_question', ${q2.id}, 2.5, 6, 2, current_date + 6, 0, true) returning *`;

        await t`update exam_questions set annulled = true where id in (${q.exam_id}, ${q2.exam_id})`;
        const [after] = await t`select is_correct, annulled from quiz_attempts where id = ${first.id}`;
        check(after.is_correct === false && after.annulled === false, "C5 the answer given before the annulment keeps its verdict (history preserved)");
        const [next] = await ins(q, true);
        check(next.annulled === true && next.is_correct === null, "C5 the next answer after the annulment is recorded as annulled, without asking for a new choice");
        const [held] = await t`select * from review_schedule where id = ${rs.id}`;
        const [hold] = await t`select count(*)::int n from review_schedule_annulment_holds where schedule_id = ${rs.id}`;
        check(held.suspended === true && hold.n === 1, "C5 the pending Revisão of the annulled question is put on hold (no recovery forced)");
        const same = (a, b) => ["ease_factor", "interval_days", "repetitions", "due_date", "lapses", "last_reviewed_at"].every((k) => String(a[k]) === String(b[k]));
        check(same(held, rs), "C5 the schedule itself is kept as it was (interval, ease, lapses, dates)");
        const [ownHold] = await t`select count(*)::int n from review_schedule_annulment_holds where schedule_id = ${rsOwn.id}`;
        check(ownHold.n === 0, "C5 a schedule the student had already suspended is not taken over by the hold");

        // annulment reverted (e.g. a registration error corrected): exactly its own holds lifted
        await t`update exam_questions set annulled = false where id in (${q.exam_id}, ${q2.exam_id})`;
        const [rel] = await t`select * from review_schedule where id = ${rs.id}`;
        const [relOwn] = await t`select suspended from review_schedule where id = ${rsOwn.id}`;
        const [left] = await t`select count(*)::int n from review_schedule_annulment_holds where exam_question_id in (${q.exam_id}, ${q2.exam_id})`;
        check(rel.suspended === false && same(rel, rs) && left.n === 0, "C5 annulment reverted: the hold is lifted and the schedule returns exactly as it was");
        check(relOwn.suspended === true, "C5 annulment reverted: the schedule the student suspended stays suspended");
        const [back] = await ins(q, true);
        check(back.annulled === false && back.is_correct === true, "C5 after the reversal new answers are scored again");
      }

      // ── C6: the questions annulled before the patch already have their schedules on hold ──
      {
        const [{ n }] = await t`select count(*)::int n from review_schedule rs join quiz_questions q on q.id = rs.item_id
            join exam_questions e on e.id = q.exam_question_id
           where rs.item_type = 'quiz_question' and e.annulled and not rs.suspended`;
        check(n === 0, "C6 no active Revisão schedule left on an annulled question", n);
      }

      // ── C7: MedHelp 60D Simulado 100Q — annulled answers counted apart; frozen results untouched ──
      {
        // Locally the Simulado 100Q pages are empty: four copies of official questions are added to Simulado 1 here
        // (rolled back with everything else), as a 60D simulado carries copies of official questions.
        const [pg] = await t`select id from pages where slug = 'simulado-100q-1' and content_module_id = 1 and view = 'simulados'`;
        const src = valid.slice(6, 10);
        const qs = [];
        for (const [i, q] of src.entries()) {
          const [c] = await t`insert into quiz_questions (page_id, position, question, answers, explanation_html, exam_question_id)
              select ${pg.id}, ${9000 + i}, question, answers, explanation_html, exam_question_id from quiz_questions where id = ${q.id}
            returning id, page_id, exam_question_id as exam_id`;
          qs.push(c);
        }
        await ins(qs[0], true); await ins(qs[1], false);
        // the third question is annulled during the simulado; the student's answer to it is recorded as annulled
        await t`update exam_questions set annulled = true where id = ${qs[2].exam_id}`;
        await ins(qs[2], true);
        await t`select medhelp60_record_simulado_result(${uid}, ${0}::smallint, null, ${pg.id})`;
        const [r] = await t`select answered, correct, annulled from medhelp60_simulado_results where user_id = ${uid} and page_id = ${pg.id}`;
        const pct = r && r.answered - r.annulled > 0 ? Math.round((r.correct / (r.answered - r.annulled)) * 1000) / 10 : null;
        check(r && r.answered === 3 && r.correct === 1 && r.annulled === 1 && pct === 50, "C7 3 answered, 1 annulled → 1 right of 2 valid = 50%", { ...r, pct });
        await t`update medhelp60_simulado_results set frozen_at = now() where user_id = ${uid} and page_id = ${pg.id}`;
        await ins(qs[3], true);
        await t`select medhelp60_record_simulado_result(${uid}, ${0}::smallint, null, ${pg.id})`;
        const [frozen] = await t`select answered, correct, annulled from medhelp60_simulado_results where user_id = ${uid} and page_id = ${pg.id} and frozen_at is not null`;
        check(frozen.answered === 3 && frozen.correct === 1 && frozen.annulled === 1, "C7 a frozen (earlier cycle) result is never recalculated", frozen);
        const [{ n: oldRows }] = await t`select count(*)::int n from medhelp60_simulado_results where user_id <> ${uid} and annulled <> 0`;
        check(oldRows === 0, "C7 results recorded before the rule keep annulled = 0 (not recalculated)");
      }

      // ── C8: rollback file refuses while an annulled answer exists; without one it lifts every hold ──
      {
        const rb = fs.readFileSync(path.join(__dirname, "..", "schema-patch-anuladas-contabilizacao-rollback.sql"), "utf8")
          .replace(/^\s*BEGIN;\s*$/m, "").replace(/^\s*COMMIT;\s*$/m, "");
        const err = await raises(t, (s) => s.unsafe(rb));
        check(err === "P0001", "C8 rollback refused while annulled answers are recorded", err);
        const ok = await raises(t, async (s) => {
          await s`delete from quiz_attempts where annulled`; // inside the rolled-back savepoint only
          await s.unsafe(rb);
          const [{ n }] = await s`select count(*)::int n from pg_trigger where tgname in ('quiz_attempts_classify_annulled', 'exam_questions_annulment_review_holds')`;
          const [{ nn }] = await s`select count(*)::int nn from information_schema.columns where table_name = 'quiz_attempts' and column_name = 'is_correct' and is_nullable = 'NO'`;
          if (n !== 0 || nn !== 1) throw new Error(`rollback incomplete ${n} ${nn}`);
        });
        check(ok === null, "C8 without annulled answers the rollback runs: triggers removed, is_correct NOT NULL again, holds lifted", ok);
      }

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) { console.error(e); fail++; }
  } finally {
    await sql.end();
    console.log(`\n${pass} passed, ${fail} failed — rolled back, nothing stays`);
    process.exitCode = fail ? 1 : 0;
  }
})();
