#!/usr/bin/env node
// Correção de gabarito de questão oficial em todas as cópias (Karina 2026-12-11, message 1a26770f767ffb01, answer 3
// SIM): scenarios for schema-patch-gabarito-copias.sql through the real publication (content_draft_publish).
// ONE transaction, ROLLED BACK at the end: nothing stays.
// LOCAL HOSTS ONLY (local Supabase 55322 or the production copy 56322) — refuses any other host. Never --prod.
//
//   node scripts/gabarito-copias-cenarios.js [--db postgresql://postgres:postgres@127.0.0.1:55322/postgres]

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
const letters = (answers) => answers.map((a, i) => (a.correct ? String.fromCharCode(65 + i) : "")).join("");
// Moves the key to the next alternative (the letters written in the texts stay where they are).
const flipKey = (answers) => {
  const i = answers.findIndex((a) => a.correct);
  const j = (i + 1) % answers.length;
  return answers.map((a, k) => ({ ...a, correct: k === j }));
};

(async () => {
  try {
    await sql.begin(async (t) => {
      const [{ id: editor }] = await t`select id from auth.users order by created_at limit 1`;
      const [{ id: student }] = await t`select id from auth.users order by created_at offset 1 limit 1`;
      const snap = async (pid) => (await t`select content_page_snapshot(${pid}) s`)[0].s;
      const draft = async (pid, payload) => {
        await t`delete from content_drafts where page_id = ${pid}`;
        await t`insert into content_drafts (page_id, payload, base, revision, created_by, updated_by)
                values (${pid}, ${t.json(payload)}, content_page_snapshot(${pid}), 1, ${editor}, ${editor})`;
      };
      // The publication, in a savepoint: { r } when it returned, { err } when the database refused it (rolled back).
      const publish = async (pid, decisions = null) => {
        try {
          return await t.savepoint(async (s) => ({
            r: (await s`select content_draft_publish(${pid}, 1, ${editor}, null, ${decisions ? s.json(decisions) : null}) r`)[0].r,
          }));
        } catch (e) { return { err: e }; }
      };
      const clean = async (pid) =>
        (await t`select not exists (select 1 from quiz_questions q where q.page_id = ${pid} and cardinality(quiz_answer_letter_mismatches(q.answers)) > 0) ok`)[0].ok;

      // Fixture: an official question with exactly two copies on two different pages, no draft on either.
      const pairs = await t`
        select a.id as src_id, a.page_id as src_page, b.id as copy_id, b.page_id as copy_page, a.exam_question_id as eid
          from quiz_questions a join quiz_questions b on b.exam_question_id = a.exam_question_id and b.id <> a.id
          join pages pa on pa.id = a.page_id join pages pb on pb.id = b.page_id
         where a.exam_question_id is not null and a.page_id <> b.page_id
           and (select count(*) from quiz_questions c where c.exam_question_id = a.exam_question_id) = 2
           and pa.status = 'publish' and pa.view = 'quiz'
           and not exists (select 1 from content_drafts d where d.page_id in (a.page_id, b.page_id))
           and quiz_answer_texts(a.answers) = quiz_answer_texts(b.answers)
         order by (pb.status = 'draft') desc, a.id limit 40`;
      let fx = null;
      for (const p of pairs) if ((await clean(p.src_page)) && (await clean(p.copy_page))) { fx = p; break; }
      // Only the log rows written by this run are read: earlier tests may have logged these questions already.
      const [{ m: logStart }] = await t`select coalesce(max(id), 0) m from quiz_answer_key_changes`;
      check(!!fx, "fixture: an official question with two copies on two pages", fx && { src: fx.src_id, copy: fx.copy_id });
      const [copyPage] = await t`select status, title from pages where id = ${fx.copy_page}`;

      // ── K1: the editor sees the copies, the answers of every copy, and no block ──
      await t`insert into quiz_attempts (user_id, question_id, page_id, is_correct) values (${student}, ${fx.copy_id}, ${fx.copy_page}, true)`;
      const copyBefore = (await t`select * from quiz_questions where id = ${fx.copy_id}`)[0];
      const srcBase = await snap(fx.src_page);
      const target = srcBase.questions.find((q) => Number(q.id) === Number(fx.src_id));
      const newAnswers = flipKey(target.answers);
      await draft(fx.src_page, { ...srcBase, questions: srcBase.questions.map((q) => (Number(q.id) === Number(fx.src_id) ? { ...q, answers: newAnswers } : q)) });
      const [kc] = (await t`select content_draft_key_changes(${fx.src_page}) k`)[0].k;
      const own = (await t`select count(*)::int n from quiz_attempts where question_id = ${fx.src_id}`)[0].n;
      const all = (await t`select count(*)::int n from quiz_attempts a join quiz_questions q on q.id = a.question_id where q.exam_question_id = ${fx.eid}`)[0].n;
      check(kc && kc.official === true && kc.answers_recorded === all && kc.answers_recorded_here === own,
        "K1 answers of every copy counted (the kind is asked when any copy was answered)", { all, own, kc: kc && { a: kc.answers_recorded, h: kc.answers_recorded_here } });
      check(kc.copies.length === 1 && Number(kc.copies[0].question_id) === Number(fx.copy_id) && kc.copies[0].blocked === null
        && kc.copies[0].page_status === copyPage.status && kc.copies[0].answers_recorded >= 1,
        "K1 the other copy listed with its page, status and answers; nothing blocks", kc.copies[0]);

      // ── K2: without the kind (a copy was answered) the publication asks for it ──
      {
        const { r } = await publish(fx.src_page, { [fx.src_id]: { mode: "same", reason: "Gabarito cadastrado errado" } });
        check(r && r.ok === false && r.error === "KEY_CHANGE_UNCONFIRMED", "K2 kind required because a copy has answers", r && r.error);
      }

      // ── K3: published once → every copy corrected, same records, logged per copy ──
      await t`savepoint k3`;
      {
        const reviewsBefore = await t`select * from review_schedule where item_type = 'quiz_question' and item_id = ${fx.copy_id} order by id`;
        const linksBefore = await t`select * from topic_question_links where question_id = ${fx.copy_id} order by topic_id`;
        const attemptsBefore = await t`select id, is_correct from quiz_attempts where question_id in (${fx.src_id}, ${fx.copy_id}) order by id`;
        const { r, err } = await publish(fx.src_page, { [fx.src_id]: { mode: "same", kind: "correcao_cadastro", reason: "Gabarito cadastrado errado" } });
        check(r && r.ok === true, "K3 published", r ? r.error : err && err.message);
        const src = (await t`select * from quiz_questions where id = ${fx.src_id}`)[0];
        const copy = (await t`select * from quiz_questions where id = ${fx.copy_id}`)[0];
        check(letters(src.answers) === letters(newAnswers) && letters(copy.answers) === letters(newAnswers),
          "K3 the copy has the corrected key too", { src: letters(src.answers), copy: letters(copy.answers), before: letters(copyBefore.answers) });
        check(JSON.stringify(copy.answers.map((a) => [a.text, a.feedback])) === JSON.stringify(copyBefore.answers.map((a) => [a.text, a.feedback]))
          && copy.question === copyBefore.question && copy.explanation_html === copyBefore.explanation_html
          && Number(copy.page_id) === Number(copyBefore.page_id) && copy.position === copyBefore.position,
          "K3 only the key of the copy changed (texts, comment, page and position as they were)");
        const [{ status }] = await t`select status from pages where id = ${fx.copy_page}`;
        check(status === copyPage.status, `K3 the copy's page keeps its status (${status})`);
        const reviewsAfter = await t`select * from review_schedule where item_type = 'quiz_question' and item_id = ${fx.copy_id} order by id`;
        const linksAfter = await t`select * from topic_question_links where question_id = ${fx.copy_id} order by topic_id`;
        const attemptsAfter = await t`select id, is_correct from quiz_attempts where question_id in (${fx.src_id}, ${fx.copy_id}) order by id`;
        check(JSON.stringify(reviewsAfter) === JSON.stringify(reviewsBefore) && JSON.stringify(linksAfter) === JSON.stringify(linksBefore)
          && JSON.stringify(attemptsAfter) === JSON.stringify(attemptsBefore),
          "K3 topic links, answers (verdicts not recalculated) and Revisão of the copy unchanged");
        const logs = await t`select * from quiz_answer_key_changes where id > ${logStart} and question_id in (${fx.src_id}, ${fx.copy_id}) order by id`;
        const srcLog = logs.find((l) => Number(l.question_id) === Number(fx.src_id));
        const copyLog = logs.find((l) => Number(l.question_id) === Number(fx.copy_id));
        check(logs.length === 2 && srcLog.propagated_from === null && Number(copyLog.propagated_from) === Number(srcLog.id),
          "K3 one log row per copy, the copy's linked to the correction it comes from");
        check(copyLog.kind === "correcao_cadastro" && copyLog.reason === "Gabarito cadastrado errado" && copyLog.changed_by === editor
          && Number(copyLog.page_id) === Number(fx.copy_page) && copyLog.changed_at && copyLog.answers_recorded >= 1 && srcLog.answers_recorded === own,
          "K3 each row: date and time, author, reason, kind, its page and its own answers", { src: srcLog.answers_recorded, copy: copyLog.answers_recorded });
        const [ver] = await t`select * from content_versions where page_id = ${fx.copy_page} and version = ${copyLog.content_version}`;
        check(ver && ver.source === "gabarito_copia" && ver.published_by === editor
          && JSON.stringify(ver.after_snapshot) !== JSON.stringify(ver.before_snapshot),
          "K3 the copy's page gets a version (before / after) in its history");
        const [{ n: drafts }] = await t`select count(*)::int n from content_drafts where page_id = ${fx.copy_page}`;
        check(drafts === 0, "K3 no draft created on the copy's page");
        // the student who answered the copy before sees the key-update notice there (same rule as any key change)
        const [{ n: notices }] = await t`select count(*)::int n from quiz_answer_key_changes where question_id = ${fx.copy_id} and changed_at >= (select min(created_at) from quiz_attempts where question_id = ${fx.copy_id})`;
        check(notices === 1, "K3 the copy's answers predate a logged key change of that copy (the notice follows)");
      }
      await t`rollback to savepoint k3`;

      // ── K4: a draft open on the copy's page → refused, nothing written ──
      await t`savepoint k4`;
      {
        const copyBase = await snap(fx.copy_page);
        await t`insert into content_drafts (page_id, payload, base, revision, created_by, updated_by)
                values (${fx.copy_page}, ${t.json(copyBase)}, ${t.json(copyBase)}, 1, ${editor}, ${editor})`;
        const [k] = (await t`select content_draft_key_changes(${fx.src_page}) k`)[0].k;
        check(k.copies[0].blocked === "draft", "K4 the editor is told before publishing: a draft is open on the copy's page");
        const { r, err } = await publish(fx.src_page, { [fx.src_id]: { mode: "same", kind: "correcao_cadastro", reason: "teste" } });
        const detail = err && err.detail ? JSON.parse(err.detail) : null;
        check(!r && err && err.message === "KEY_COPIES_BLOCKED" && detail && detail[0].reason === "draft" && Number(detail[0].page_id) === Number(fx.copy_page),
          "K4 publication refused (KEY_COPIES_BLOCKED, the page named)", err && err.message);
        const src = (await t`select answers from quiz_questions where id = ${fx.src_id}`)[0];
        const copy = (await t`select answers from quiz_questions where id = ${fx.copy_id}`)[0];
        const [{ n: logs }] = await t`select count(*)::int n from quiz_answer_key_changes where id > ${logStart} and question_id in (${fx.src_id}, ${fx.copy_id})`;
        const [{ n: srcDraft }] = await t`select count(*)::int n from content_drafts where page_id = ${fx.src_page}`;
        check(letters(src.answers) === letters(target.answers) && letters(copy.answers) === letters(copyBefore.answers) && logs === 0 && srcDraft === 1,
          "K4 nothing written: both keys as before, no log, the editor's draft kept");
      }
      await t`rollback to savepoint k4`;

      // ── K5: two copies on the SAME page: both must be corrected in the draft ──
      await t`savepoint k5`;
      {
        const [same] = await t`select exam_question_id eid, page_id, array_agg(id order by id) ids from quiz_questions
            where exam_question_id is not null group by 1, 2 having count(*) > 1 limit 1`;
        if (same && (await clean(same.page_id))) {
          const [a, b] = same.ids.map(Number);
          // every other copy gets the same alternatives here (rolled back), so only the same-page rule is exercised
          // (a divergent transcription blocks on its own — K8)
          await t`update quiz_questions set answers = (select answers from quiz_questions where id = ${a}) where exam_question_id = ${same.eid} and id <> ${a}`;
          const base = await snap(same.page_id);
          const qa = base.questions.find((q) => Number(q.id) === a);
          const flipped = flipKey(qa.answers);
          await draft(same.page_id, { ...base, questions: base.questions.map((q) => (Number(q.id) === a ? { ...q, answers: flipped } : q)) });
          const k = (await t`select content_draft_key_changes(${same.page_id}) k`)[0].k.find((x) => Number(x.question_id) === a);
          const sp = k.copies.find((c) => Number(c.question_id) === b);
          check(sp && sp.blocked === "same_page", "K5 only one of the two copies corrected on the page: shown as blocked");
          const one = await publish(same.page_id, { [a]: { mode: "same", kind: "correcao_cadastro", reason: "teste" } });
          check(!one.r && one.err && one.err.message === "KEY_COPIES_BLOCKED", "K5 and refused at publication");
          await draft(same.page_id, { ...base, questions: base.questions.map((q) => ([a, b].includes(Number(q.id)) ? { ...q, answers: flipKey(q.answers) } : q)) });
          const k2 = (await t`select content_draft_key_changes(${same.page_id}) k`)[0].k;
          check(k2.every((x) => x.copies.every((c) => c.blocked === null)), "K5 both corrected in the draft: nothing blocks", k2.flatMap((x) => x.copies.map((c) => [x.question_id, c.question_id, c.blocked])));
          const dec = Object.fromEntries([a, b].map((id) => [id, { mode: "same", kind: "correcao_cadastro", reason: "teste" }]));
          const both = await publish(same.page_id, dec);
          const [{ n: prop }] = await t`select count(*)::int n from quiz_answer_key_changes where id > ${logStart} and question_id in (${a}, ${b}) and propagated_from is not null`;
          check(both.r && both.r.ok === true && prop === 0, "K5 published; no extra correction (both already corrected)", both.r ? both.r.error : both.err?.message);
        } else check(true, "K5 skipped: no page with two copies of one official question here");
      }
      await t`rollback to savepoint k5`;

      // ── K6: a question that is not official, and an annulment: nothing propagated ──
      await t`savepoint k6`;
      {
        const [plain] = await t`select q.page_id from quiz_questions q join pages p on p.id = q.page_id
            where q.exam_question_id is null and p.status = 'publish' and p.slug like 'pegada-inep-%'
              and not exists (select 1 from content_drafts d where d.page_id = q.page_id)
              and not exists (select 1 from quiz_questions x where x.page_id = q.page_id and cardinality(quiz_answer_letter_mismatches(x.answers)) > 0)
            limit 1`;
        const base = await snap(plain.page_id);
        const q0 = base.questions[0];
        await draft(plain.page_id, { ...base, questions: base.questions.map((q, i) => (i === 0 ? { ...q, answers: flipKey(q.answers) } : q)) });
        const k = (await t`select content_draft_key_changes(${plain.page_id}) k`)[0].k[0];
        const { r } = await publish(plain.page_id, { [q0.id]: { mode: "same", kind: "correcao_cadastro", reason: "teste" } });
        const [{ n: prop }] = await t`select count(*)::int n from quiz_answer_key_changes where id > ${logStart} and propagated_from is not null`;
        check(r && r.ok === true && k.copies.length === 0 && prop === 0, "K6 a question that is not official: no copies, nothing propagated");

        const [{ n: before }] = await t`select count(*)::int n from quiz_answer_key_changes`;
        const sb = await snap(fx.src_page);
        await draft(fx.src_page, { ...sb, questions: sb.questions.map((q) => (Number(q.id) === Number(fx.src_id) ? { ...q, annulled: true } : q)) });
        const an = await publish(fx.src_page, { [`a${fx.src_id}`]: { mode: "same", reason: "Anulada pelo Inep" } });
        const [{ n: after }] = await t`select count(*)::int n from quiz_answer_key_changes`;
        check(an.r && an.r.ok === true && after === before + 1, "K6 an annulment: one row (the mark is on the shared registration), nothing propagated", an.r ? an.r.error : an.err?.message);
      }
      await t`rollback to savepoint k6`;

      // ── K8: the copy's alternatives must match in number, ORDER and TEXT (Karina 2026-12-13) ──
      {
        const run = async (label, change, expectBlocked) => {
          await t`savepoint k8`;
          const copyAnswers = change(copyBefore.answers.map((a) => ({ ...a })));
          await t`update quiz_questions set answers = ${t.json(copyAnswers)} where id = ${fx.copy_id}`;
          const [k] = (await t`select content_draft_key_changes(${fx.src_page}) k`)[0].k;
          const { r, err } = await publish(fx.src_page, { [fx.src_id]: { mode: "same", kind: "correcao_cadastro", reason: "teste" } });
          const copy = (await t`select answers from quiz_questions where id = ${fx.copy_id}`)[0];
          const [{ n: logs }] = await t`select count(*)::int n from quiz_answer_key_changes where id > ${logStart} and question_id in (${fx.src_id}, ${fx.copy_id})`;
          if (expectBlocked) {
            const detail = err && err.detail ? JSON.parse(err.detail) : null;
            check(k.copies[0].blocked === "alternatives" && !r && err && err.message === "KEY_COPIES_BLOCKED" && detail && detail[0].reason === "alternatives"
              && letters(copy.answers) === letters(copyAnswers) && logs === 0,
              `K8 ${label}: shown as blocked, publication refused, nothing written`, { blocked: k.copies[0].blocked, err: err && err.message });
          } else {
            check(k.copies[0].blocked === null && r && r.ok === true && letters(copy.answers) === letters(newAnswers)
              && JSON.stringify(copy.answers.map((a) => a.text)) === JSON.stringify(copyAnswers.map((a) => a.text)),
              `K8 ${label}: not a divergence — corrected, its texts kept as written`, { blocked: k.copies[0].blocked, r: r && r.error, err: err && err.message });
          }
          await t`rollback to savepoint k8`;
        };
        const last = copyBefore.answers.length - 1;
        await run("one alternative's text differs (a word changed)", (a) => { a[last].text = a[last].text.replace(/(^|>)([^<]*?[A-Za-zÀ-ú]{5,})/, "$1$2 divergente"); return a; }, true);
        await run("same texts in another order", (a) => { const x = a[0].text; a[0].text = a[1].text; a[1].text = x; return a; }, true);
        await run("one alternative missing", (a) => a.slice(0, last), true);
        await run("only presentation differs (HTML, case, spaces, final period)", (a) => a.map((x) => ({ ...x, text: `<p>${x.text.toUpperCase().replace(/\s+/g, "  ")}.</p>` })), false);
      }

      // ── K7: the rollback file runs and restores the previous behaviour ──
      {
        const rb = fs.readFileSync(path.join(__dirname, "..", "schema-patch-gabarito-copias-rollback.sql"), "utf8")
          .replace(/^\s*BEGIN;\s*$/m, "").replace(/^\s*COMMIT;\s*$/m, "");
        let ok = null;
        try {
          await t.savepoint(async (s) => {
            await s.unsafe(rb);
            const [{ n }] = await s`select count(*)::int n from pg_trigger where tgname like 'quiz_answer_key_changes_%'`;
            await s`delete from content_drafts where page_id = ${fx.src_page}`;
            await s`insert into content_drafts (page_id, payload, base, revision, created_by, updated_by)
                    values (${fx.src_page}, ${s.json({ ...srcBase, questions: srcBase.questions.map((q) => (Number(q.id) === Number(fx.src_id) ? { ...q, answers: newAnswers } : q)) })}, content_page_snapshot(${fx.src_page}), 1, ${editor}, ${editor})`;
            const [k] = (await s`select content_draft_key_changes(${fx.src_page}) k`)[0].k;
            const [{ f }] = await s`select to_regprocedure('public.quiz_answer_texts(jsonb)') is null f`;
            if (n !== 0 || "copies" in k || !f) throw new Error(`rollback incomplete ${n} ${Object.keys(k)}`);
            throw new Rollback();
          });
        } catch (e) { ok = e instanceof Rollback ? null : e.message; }
        check(ok === null, "K7 rollback: triggers removed, the editor's list back to the earlier shape", ok);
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
