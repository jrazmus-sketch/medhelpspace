#!/usr/bin/env node
// Content preview — Etapa 3 (Questões e Simulados): publication scenarios for content_draft_publish with questions
// (Karina 2026-12-10, message 1a2625f49246b221; her 11/12 conditions, message 1a26323ca7dda842: S10–S15). ONE transaction, ROLLED BACK at the end: nothing stays.
// LOCAL HOSTS ONLY (local Supabase 55322 or the production copy 56322) — refuses any other host. Never --prod.
//
//   node scripts/previa-etapa3-cenarios.js [--db postgresql://postgres:postgres@127.0.0.1:55322/postgres]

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

(async () => {
  try {
    await sql.begin(async (t) => {
      const [{ id: userId }] = await t`select id from auth.users order by created_at limit 1`;
      const [{ id: user2 }] = await t`select id from auth.users order by created_at offset 1 limit 1`;
      const [nonOff] = await t`
        select p.id from pages p where p.slug like 'pegada-inep-%' and p.status = 'publish'
           and (select count(*) from quiz_questions q where q.page_id = p.id and q.exam_question_id is null) >= 5
           and not exists (select 1 from quiz_questions q where q.page_id = p.id and cardinality(quiz_answer_letter_mismatches(q.answers)) > 0)
         order by p.id limit 1`;
      const [off] = await t`
        select p.id from pages p where p.view = 'quiz' and p.status = 'publish'
           and (select count(*) from quiz_questions q where q.page_id = p.id) >= 3
           and not exists (select 1 from quiz_questions q where q.page_id = p.id and q.exam_question_id is null)
           and not exists (select 1 from quiz_questions q where q.page_id = p.id and cardinality(quiz_answer_letter_mismatches(q.answers)) > 0)
         order by p.id limit 1`;
      const [lessonPage] = await t`select id from pages where type = 'plain-content' and status = 'publish' order by id limit 1`;
      const [{ id: archiveId }] = await t`select id from pages where slug = 'questoes-arquivadas'`;

      const snap = async (pid) => (await t`select content_page_snapshot(${pid}) s`)[0].s;
      const qs = async (pid) => t`select id, position, question, answers, exam_question_id from quiz_questions where page_id = ${pid} order by position`;
      const draft = async (pid, payload) => {
        await t`delete from content_drafts where page_id = ${pid}`;
        await t`insert into content_drafts (page_id, payload, base, revision, created_by, updated_by)
                values (${pid}, ${t.json(payload)}, content_page_snapshot(${pid}), 1, ${userId}, ${userId})`;
      };
      const publish = async (pid, decisions = null, acceptLive = null) =>
        (await t`select content_draft_publish(${pid}, 1, ${userId}, ${acceptLive ? t.json(acceptLive) : null}, ${decisions ? t.json(decisions) : null}) r`)[0].r;
      const attempt = async (qid, pid, ok, uid = userId) =>
        t`insert into quiz_attempts (user_id, question_id, page_id, is_correct) values (${uid}, ${qid}, ${pid}, ${ok})`;
      // The letter written in each alternative ("(B) …") follows its new position.
      const relabel = (answers) => answers.map((a, i) => ({ ...a, text: a.text.replace(/\(([A-J])\)/, `(${String.fromCharCode(65 + i)})`) }));
      const flipKey = (answers) => {
        const i = answers.findIndex((a) => a.correct);
        const j = (i + 1) % answers.length;
        return answers.map((a, k) => ({ ...a, correct: k === j }));
      };

      // ── S0a: what counts as a key change (quiz_answer_key_changed) ──
      {
        const A = (texts, ok) => texts.map((t, i) => ({ text: t, correct: i === ok, feedback: "" }));
        const kc = async (b, a) => (await t`select quiz_answer_key_changed(${t.json(b)}, ${t.json(a)}) c`)[0].c;
        check(await kc(A(["x", "y", "z"], 1), A(["y", "x", "z"], 0)) === false, "S0a alternatives reordered, same correct text: not a change");
        check(await kc(A(["x", "y", "z"], 1), A(["x", "y fixed", "z"], 1)) === false, "S0a correct text fixed in its place: not a change");
        check(await kc(A(["x", "y", "z"], 1), A(["x", "y", "z"], 2)) === true, "S0a another alternative marked correct: change");
        check(await kc(A(["x", "y", "z"], 1), A(["x", "z", "y"], 1)) === true, "S0a new correct alternative moved into the old letter: change");
        check(await kc(A(["(A) x", "(B) y", "(C) z"], 1), A(["(A) y", "(B) x", "(C) z"], 0)) === false, "S0a reordered with the written letters rewritten: not a change (11/12)");
        check(await kc(A(["<div><strong>(A) x</strong></div>", "(B) y"], 0), A(["<div><strong>(A) x</strong></div>", "(B) y"], 1)) === true, "S0a key moved to another lettered alternative: change (11/12)");
      }

      // ── S0: the snapshot of a question page carries its questions; a lesson page keeps the Etapa 1 shape ──
      const s0 = await snap(nonOff.id);
      const before = await qs(nonOff.id);
      check(Array.isArray(s0.questions) && s0.questions.length === before.length, "S0 question page snapshot carries its questions", s0.questions?.length);
      const sl = await snap(lessonPage.id);
      check(!("questions" in sl), "S0 lesson page snapshot unchanged (no questions key)");

      // ── S1: reorder, wording fix, alternatives reordered (same key), correct text fixed in place, new question,
      //        removal of an unanswered question — published in place, no key-change confirmation needed ──
      await t`savepoint s1`;
      {
        const base = await snap(nonOff.id);
        const q = base.questions.map((x) => ({ ...x }));
        const [a, b, c, dq, e] = q;
        a.question = a.question + " ";                                            // wording
        b.answers = relabel([...b.answers].reverse());                            // order of alternatives only (letters rewritten)
        const ci = c.answers.findIndex((x) => x.correct);
        c.answers = c.answers.map((x, k) => (k === ci ? { ...x, text: x.text + " (texto revisado)" } : x)); // correct text fixed in place
        const removed = dq;                                                       // unanswered, removed
        const added = { id: null, question: "<p>Questão nova de teste</p>", answers: [{ text: "Sim", correct: true, feedback: "" }, { text: "Não", correct: false, feedback: "" }], media_url: null, explanation_html: null };
        const rest = q.slice(5);
        const payload = { ...base, questions: [e, b, a, c, added, ...rest] };
        await t`delete from quiz_attempts where question_id = ${removed.id}`;    // make sure it is unanswered
        await draft(nonOff.id, payload);
        const kc = (await t`select content_draft_key_changes(${nonOff.id}) k`)[0].k;
        check(kc.length === 0, "S1 reordered alternatives / correct text fixed in place are NOT key changes", kc.length);
        const r = await publish(nonOff.id);
        check(r.ok === true, "S1 published", r.error);
        const after = await qs(nonOff.id);
        const pos = Object.fromEntries(after.map((x) => [x.id, x.position]));
        check(pos[e.id] === 1 && pos[b.id] === 2 && pos[a.id] === 3 && pos[c.id] === 4, "S1 same ids, new order");
        check(!(removed.id in pos) && (await t`select 1 from quiz_questions where id = ${removed.id}`).length === 0, "S1 unanswered removed question deleted (archive function)");
        const ins = after.find((x) => x.position === 5);
        check(ins && !before.some((x) => x.id === ins.id) && ins.question.includes("Questão nova"), "S1 new question inserted at its position");
        check(after.length === before.length, "S1 count = before − 1 removed + 1 new");
        const [{ n: logs }] = await t`select count(*)::int n from quiz_answer_key_changes where page_id = ${nonOff.id}`;
        check(logs === 0, "S1 no key change logged", logs);
        const [{ n: ver }] = await t`select count(*)::int n from content_versions where page_id = ${nonOff.id}`;
        check(ver >= 1, "S1 version recorded");
      }
      await t`rollback to savepoint s1`;

      // ── S2–S3: key change on an ANSWERED question ──
      await t`savepoint s2`;
      {
        const base = await snap(nonOff.id);
        const target = base.questions[0];
        await attempt(target.id, nonOff.id, true);
        await attempt(target.id, nonOff.id, false, user2);
        const attemptsBefore = await t`select id, is_correct, created_at from quiz_attempts where question_id = ${target.id} order by id`;
        const changed = { ...base, questions: base.questions.map((x, i) => (i === 0 ? { ...x, answers: flipKey(x.answers) } : x)) };
        await draft(nonOff.id, changed);
        const kc = (await t`select content_draft_key_changes(${nonOff.id}) k`)[0].k;
        check(kc.length === 1 && kc[0].question_id === Number(target.id) && kc[0].answers_recorded === attemptsBefore.length,
          "S2 key change detected with the answers already recorded", kc[0]?.answers_recorded);
        check(kc[0].previous_key[0].letter !== kc[0].new_key[0].letter, "S2 previous and new key reported", `${kc[0].previous_key[0].letter} → ${kc[0].new_key[0].letter}`);
        const r = await publish(nonOff.id);
        check(r.ok === false && r.error === "KEY_CHANGE_UNCONFIRMED", "S2 publication refused without confirmation", r.error);
        const still = (await t`select answers from quiz_questions where id = ${target.id}`)[0].answers;
        check(JSON.stringify(still) === JSON.stringify(target.answers), "S2 nothing written when refused");
        check((await t`select 1 from content_drafts where page_id = ${nonOff.id}`).length === 1, "S2 draft kept");
        const bad = await publish(nonOff.id, { [target.id]: { mode: "same", reason: "teste" } });
        check(bad.ok === false && bad.error === "KEY_CHANGE_UNCONFIRMED", "S2 'same record' without a kind refused", bad.error);
        const noReason = await publish(nonOff.id, { [target.id]: { mode: "same", kind: "retificacao_inep" } });
        check(noReason.ok === false && noReason.error === "KEY_CHANGE_UNCONFIRMED", "S2 key change without a reason refused (11/12)", noReason.error);
        const blankReason = await publish(nonOff.id, { [target.id]: { mode: "same", kind: "retificacao_inep", reason: "   " } });
        check(blankReason.ok === false && blankReason.error === "KEY_CHANGE_UNCONFIRMED", "S2 blank reason refused (11/12)", blankReason.error);

        // S3: confirmed as an official Inep rectification, same record
        const ok = await publish(nonOff.id, { [target.id]: { mode: "same", kind: "retificacao_inep", reason: "Gabarito definitivo do Inep" } });
        check(ok.ok === true && ok.key_changes === 1, "S3 published as 'Corrigir no mesmo registro'", ok.error);
        const row = (await t`select id, answers from quiz_questions where id = ${target.id} and page_id = ${nonOff.id}`)[0];
        check(!!row && JSON.stringify(row.answers) === JSON.stringify(changed.questions[0].answers), "S3 same id, new key");
        const attemptsAfter = await t`select id, is_correct, created_at from quiz_attempts where question_id = ${target.id} order by id`;
        check(JSON.stringify(attemptsAfter) === JSON.stringify(attemptsBefore), "S3 past answers untouched (no recalculation)");
        const [log] = await t`select * from quiz_answer_key_changes where question_id = ${target.id}`;
        check(log && log.kind === "retificacao_inep" && log.answers_recorded === attemptsBefore.length && log.reason === "Gabarito definitivo do Inep"
          && log.changed_by === userId && log.content_version != null && log.new_question_id == null,
          "S3 change logged: kind, answers recorded, reason, author, version", log && log.kind);
      }
      await t`rollback to savepoint s2`;

      // ── S4: "Publicar como questão nova" on an answered NON-official question ──
      await t`savepoint s4`;
      {
        const base = await snap(nonOff.id);
        const target = base.questions[1];
        // Real data (the production copy) may already hold answers to it: every one must follow it to the arquivo.
        const [{ n: prior4 }] = await t`select count(*)::int n from quiz_attempts where question_id = ${target.id}`;
        await attempt(target.id, nonOff.id, true);
        const changed = { ...base, questions: base.questions.map((x, i) => (i === 1 ? { ...x, question: x.question + " (substituída)", answers: flipKey(x.answers) } : x)) };
        await draft(nonOff.id, changed);
        const r = await publish(nonOff.id, { [target.id]: { mode: "new", reason: "Substituição efetiva" } });
        check(r.ok === true, "S4 published as 'Publicar como questão nova'", r.error);
        const old = (await t`select page_id, archived_from_page_id from quiz_questions where id = ${target.id}`)[0];
        check(Number(old.page_id) === Number(archiveId) && Number(old.archived_from_page_id) === Number(nonOff.id), "S4 previous question archived (not deleted)");
        const [{ n: moved }] = await t`select count(*)::int n from quiz_attempts where question_id = ${target.id} and page_id = ${archiveId}`;
        check(moved === prior4 + 1, "S4 its answers kept with it in the arquivo", moved);
        const [log] = await t`select * from quiz_answer_key_changes where question_id = ${target.id}`;
        const fresh = (await t`select id, position from quiz_questions where id = ${log?.new_question_id ?? 0}`)[0];
        check(log && log.kind === "questao_nova" && fresh && fresh.position === 2, "S4 new question in the same position, logged with both ids");
        const [{ n: freshAttempts }] = await t`select count(*)::int n from quiz_attempts where question_id = ${fresh?.id ?? 0}`;
        check(freshAttempts === 0, "S4 new question starts with no history");
      }
      await t`rollback to savepoint s4`;

      // ── S5: an official Revalida question can never be published as a new question ──
      await t`savepoint s5`;
      if (off) {
        const base = await snap(off.id);
        const target = base.questions[0];
        await attempt(target.id, off.id, true);
        await draft(off.id, { ...base, questions: base.questions.map((x, i) => (i === 0 ? { ...x, answers: flipKey(x.answers) } : x)) });
        const kc = (await t`select content_draft_key_changes(${off.id}) k`)[0].k;
        check(kc[0]?.official === true, "S5 official question flagged");
        const r = await publish(off.id, { [target.id]: { mode: "new", reason: "teste" } });
        check(r.ok === false && r.error === "KEY_CHANGE_OFFICIAL_SAME_RECORD", "S5 'questão nova' refused for an official question", r.error);
        const ok = await publish(off.id, { [target.id]: { mode: "same", kind: "correcao_cadastro", reason: "Gabarito cadastrado incorretamente" } });
        const [{ n: cnt }] = await t`select count(*)::int n from quiz_questions where page_id = ${off.id}`;
        check(ok.ok === true && cnt === base.questions.length, "S5 corrected in the same record: no duplicate");
      } else check(false, "S5 no official page found locally");
      await t`rollback to savepoint s5`;

      // ── S6: an answered question removed from the draft is archived with its answers ──
      await t`savepoint s6`;
      {
        const base = await snap(nonOff.id);
        const target = base.questions[2];
        const [{ n: prior6 }] = await t`select count(*)::int n from quiz_attempts where question_id = ${target.id}`;
        await attempt(target.id, nonOff.id, false);
        await draft(nonOff.id, { ...base, questions: base.questions.filter((_, i) => i !== 2) });
        const r = await publish(nonOff.id);
        check(r.ok === true && r.questions_archived.map(Number).includes(Number(target.id)), "S6 removed answered question archived", r.questions_archived);
        const [{ n }] = await t`select count(*)::int n from quiz_attempts where question_id = ${target.id}`;
        check(n === prior6 + 1, "S6 its answers kept", n);
      }
      await t`rollback to savepoint s6`;

      // ── S7: someone published the page meanwhile → BASE_CHANGED, nothing written ──
      await t`savepoint s7`;
      {
        const base = await snap(nonOff.id);
        await draft(nonOff.id, { ...base, questions: base.questions.map((x, i) => (i === 0 ? { ...x, question: x.question + " draft" } : x)) });
        await t`update quiz_questions set explanation_html = coalesce(explanation_html, '') || ' ' where id = ${base.questions[1].id}`;
        const r = await publish(nonOff.id);
        check(r.ok === false && r.error === "BASE_CHANGED", "S7 publication stops when the published questions changed meanwhile", r.error);
      }
      await t`rollback to savepoint s7`;

      // ── S8: a lesson page publishes exactly as in Etapa 2 ──
      await t`savepoint s8`;
      {
        const base = await snap(lessonPage.id);
        await draft(lessonPage.id, { ...base, page: { ...base.page, title: base.page.title + " (teste)" } });
        const r = await publish(lessonPage.id);
        const [{ title }] = await t`select title from pages where id = ${lessonPage.id}`;
        check(r.ok === true && title.endsWith("(teste)"), "S8 lesson page publishes as before", r.error);
      }
      await t`rollback to savepoint s8`;

      // ── S9: an invalid question (no correct alternative) is refused ──
      await t`savepoint s9`;
      {
        const base = await snap(nonOff.id);
        await draft(nonOff.id, { ...base, questions: base.questions.map((x, i) => (i === 0 ? { ...x, answers: x.answers.map((a) => ({ ...a, correct: false })) } : x)) });
        const r = await publish(nonOff.id);
        check(r.ok === false && r.error === "INVALID_QUESTION", "S9 question without a correct alternative refused", r.error);
      }
      await t`rollback to savepoint s9`;

      // ── S10 (11/12): a key change on an UNANSWERED question also needs a reason; it is logged with it ──
      await t`savepoint s10`;
      {
        const base = await snap(nonOff.id);
        const target = base.questions[3];
        await t`delete from quiz_attempts where question_id = ${target.id}`;
        await draft(nonOff.id, { ...base, questions: base.questions.map((x, i) => (i === 3 ? { ...x, answers: flipKey(x.answers) } : x)) });
        const r = await publish(nonOff.id);
        check(r.ok === false && r.error === "KEY_CHANGE_UNCONFIRMED", "S10 unanswered key change without a reason refused", r.error);
        const ok = await publish(nonOff.id, { [target.id]: { mode: "same", reason: "Gabarito cadastrado como B; correto C" } });
        const [log] = await t`select kind, reason, answers_recorded from quiz_answer_key_changes where question_id = ${target.id} order by id desc limit 1`;
        check(ok.ok === true && log?.kind === "sem_respostas" && log.reason === "Gabarito cadastrado como B; correto C" && log.answers_recorded === 0,
          "S10 published and logged with its reason", log);
      }
      await t`rollback to savepoint s10`;

      // ── S11 (11/12): "Anulada pelo Inep" — same record, exam_questions marked, logged, answers untouched ──
      await t`savepoint s11`;
      if (off) {
        const base = await snap(off.id);
        const target = base.questions[0];
        check(typeof target.annulled === "boolean", "S11 official question snapshot carries the annulled mark", target.annulled);
        const ns = await snap(nonOff.id);
        check(ns.questions.every((x) => !("annulled" in x)), "S11 non-official questions carry no annulled mark");
        const [{ eid, annulled: was }] = await t`select e.id eid, e.annulled from quiz_questions q join exam_questions e on e.id = q.exam_question_id where q.id = ${target.id}`;
        await attempt(target.id, off.id, true);
        await attempt(target.id, off.id, false, user2);
        const attemptsBefore = await t`select id, is_correct, created_at from quiz_attempts where question_id = ${target.id} order by id`;
        await draft(off.id, { ...base, questions: base.questions.map((x, i) => (i === 0 ? { ...x, annulled: !was } : x)) });
        const kc = (await t`select content_draft_key_changes(${off.id}) k`)[0].k;
        check(kc.length === 1 && kc[0].change === "annulment" && kc[0].annulled === !was && kc[0].answers_recorded === attemptsBefore.length,
          "S11 annulment listed for confirmation with the answers recorded", kc[0]);
        const r = await publish(off.id);
        check(r.ok === false && r.error === "KEY_CHANGE_UNCONFIRMED", "S11 annulment without a reason refused", r.error);
        const [{ annulled: still }] = await t`select annulled from exam_questions where id = ${eid}`;
        check(still === was, "S11 nothing written when refused");
        const ok = await publish(off.id, { [`a${target.id}`]: { mode: "same", reason: "Anulada pelo Inep no gabarito definitivo" } });
        check(ok.ok === true, "S11 published with its reason", ok.error);
        const [{ annulled: now }] = await t`select annulled from exam_questions where id = ${eid}`;
        check(now === !was, "S11 exam_questions mark changed, same registration", now);
        const [{ n: sameId }] = await t`select count(*)::int n from quiz_questions where id = ${target.id} and page_id = ${off.id}`;
        check(sameId === 1, "S11 same question record, same page");
        const attemptsAfter = await t`select id, is_correct, created_at from quiz_attempts where question_id = ${target.id} order by id`;
        check(JSON.stringify(attemptsAfter) === JSON.stringify(attemptsBefore), "S11 earlier answers untouched (no recalculation)");
        const [log] = await t`select kind, reason, answers_recorded from quiz_answer_key_changes where question_id = ${target.id} order by id desc limit 1`;
        check(log?.kind === (was ? "anulacao_revertida" : "anulacao_inep") && log.answers_recorded === attemptsBefore.length,
          "S11 logged as an annulment", log);
        const s2 = await snap(off.id);
        check(s2.questions[0].annulled === !was, "S11 the published snapshot shows the new mark");
      } else check(false, "S11 no official page found");
      await t`rollback to savepoint s11`;

      // ── S12 (11/12): an official question keeps the booklet's alternatives ──
      await t`savepoint s12`;
      if (off) {
        const base = await snap(off.id);
        await draft(off.id, { ...base, questions: base.questions.map((x, i) => (i === 0 ? { ...x, answers: x.answers.slice(0, -1) } : x)) });
        const r = await publish(off.id);
        check(r.ok === false && r.error === "OFFICIAL_ALTERNATIVES" && r.position === 1, "S12 removing an alternative of an official question refused", r);
      }
      await t`rollback to savepoint s12`;

      // ── S13 (11/12): the letter written in an alternative must be the letter shown ──
      await t`savepoint s13`;
      {
        const base = await snap(nonOff.id);
        await draft(nonOff.id, { ...base, questions: base.questions.map((x, i) => (i === 1 ? { ...x, answers: [...x.answers].reverse() } : x)) });
        const r = await publish(nonOff.id);
        check(r.ok === false && r.error === "LETTER_MISMATCH" && r.position === 2 && r.letters.length >= 2, "S13 alternatives moved without their letters refused", r);
        if (off) {
          const ob = await snap(off.id);
          await draft(off.id, { ...ob, questions: ob.questions.map((x, i) => (i === 0 ? { ...x, answers: [...x.answers].reverse() } : x)) });
          const r2 = await publish(off.id);
          check(r2.ok === false && r2.error === "LETTER_MISMATCH", "S13 official question reordered (booklet order broken) refused", r2.error);
        }
      }
      await t`rollback to savepoint s13`;

      // ── S14 (11/12): the existing mismatch (2025.1 Q76 on neoplasias-em-dermatologia) blocks a publication of its
      //    page until the transcription is fixed in the draft; fixed → published in place ──
      await t`savepoint s14`;
      {
        const [m] = await t`select q.id, q.page_id from quiz_questions q join pages p on p.id = q.page_id
                             where cardinality(quiz_answer_letter_mismatches(q.answers)) > 0 and p.view = 'quiz' order by q.id limit 1`;
        if (m) {
          const base = await snap(m.page_id);
          const idx = base.questions.findIndex((x) => Number(x.id) === Number(m.id));
          await draft(m.page_id, { ...base, page: { ...base.page, notes: (base.page.notes ?? "") + " " } });
          const r = await publish(m.page_id);
          check(r.ok === false && r.error === "LETTER_MISMATCH" && r.position === idx + 1, "S14 page with the existing mismatch refused until fixed", r);
          const fixed = base.questions.map((x, i) => (i === idx ? { ...x, answers: x.answers.map((a, k) => (k === 3 ? { ...a, text: a.text.replace("(C) carcinoma basocelular.", "(D) carcinoma espinocelular.") } : a)) } : x));
          await draft(m.page_id, { ...base, questions: fixed });
          const ok = await publish(m.page_id);
          const [row] = await t`select answers->3->>'text' d from quiz_questions where id = ${m.id}`;
          check(ok.ok === true && row.d.includes("(D) carcinoma espinocelular."), "S14 transcription fixed in place publishes (no key change)", ok.error);
        } else check(true, "S14 no existing mismatch in this database");
      }
      await t`rollback to savepoint s14`;

      // ── S15: the retired free simulado / 60D mirror is never touched by a publication ──
      {
        const defs = (await t`select pg_get_functiondef('public.content_draft_publish(bigint, integer, uuid, jsonb, jsonb)'::regprocedure) d`)[0].d;
        check(!/simulado_funnel|magnet|lead/i.test(defs), "S15 the publication touches no funnel / free-simulado table");
      }

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) { console.error(e); fail++; }
  }
  await sql.end();
  console.log(`${host}: ${pass}/${pass + fail} checks · rolled back`);
  process.exit(fail ? 1 : 0);
})();
