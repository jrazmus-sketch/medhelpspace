#!/usr/bin/env node
// Content preview — Etapa 6 (version history and restore): scenarios for content_version_restore_to_draft followed by
// the normal publication (content_draft_publish). Karina's approved plan, authorized for the TEST ENVIRONMENT only
// (2026-12-12). ONE transaction, ROLLED BACK at the end: nothing stays.
// LOCAL HOSTS ONLY (local Supabase 55322 or the production copy 56322) — refuses any other host. Never --prod.
//
//   node scripts/previa-etapa6-cenarios.js [--db postgresql://postgres:postgres@127.0.0.1:55322/postgres]
//
// Needs schema-patch-previa-conteudo-etapa1/3 and schema-patch-previa-conteudo-etapa6 installed.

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
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

class Rollback extends Error {}

(async () => {
  try {
    await sql.begin(async (t) => {
      const [{ id: userId }] = await t`select id from auth.users order by created_at limit 1`;
      const [{ id: user2 }] = await t`select id from auth.users order by created_at offset 1 limit 1`;

      // ── pages (found by their properties, not by id: ids differ between databases) ──
      const [lessonPage] = await t`
        select p.id from pages p
         where p.type = 'text-lesson' and p.track_id = 1 and p.status = 'publish'
           and (select count(*) from lessons l where l.page_id = p.id) >= 6
           and not exists (select 1 from content_drafts d where d.page_id = p.id)
         order by (select count(*) from lesson_completions c where c.page_id = p.id) desc, p.id limit 1`;
      const [plainPage] = await t`
        select p.id from pages p
         where p.type = 'plain-content' and p.view = 'revalida-up' and p.status = 'publish'
           and exists (select 1 from lesson_completions c where c.page_id = p.id)
           and not exists (select 1 from content_drafts d where d.page_id = p.id)
           and not exists (select 1 from content_versions v where v.page_id = p.id)
         order by p.id limit 1`;
      const [nonOff] = await t`
        select p.id from pages p where p.slug like 'pegada-inep-%' and p.status = 'publish'
           and (select count(*) from quiz_questions q where q.page_id = p.id and q.exam_question_id is null) >= 5
           and not exists (select 1 from quiz_questions q where q.page_id = p.id and cardinality(quiz_answer_letter_mismatches(q.answers)) > 0)
           and not exists (select 1 from content_drafts d where d.page_id = p.id)
         order by p.id limit 1`;
      const [off] = await t`
        select p.id from pages p where p.view = 'quiz' and p.status = 'publish'
           and (select count(*) from quiz_questions q where q.page_id = p.id) >= 3
           and not exists (select 1 from quiz_questions q where q.page_id = p.id and q.exam_question_id is null)
           and not exists (select 1 from quiz_questions q where q.page_id = p.id and cardinality(quiz_answer_letter_mismatches(q.answers)) > 0)
           and not exists (select 1 from content_drafts d where d.page_id = p.id)
         order by p.id limit 1`;
      const [hub] = await t`select id from pages where type = 'blurb-nav-hub' order by id limit 1`;
      const [audioCards] = await t`select id from pages where type in ('text-lesson', 'audio-lesson') and track_id = 2 order by id limit 1`;
      const [flash] = await t`select id from pages where type = 'h5p-quiz' and track_id = 3 order by id limit 1`;
      const [{ id: archiveId }] = await t`select id from pages where slug = 'questoes-arquivadas'`;

      // ── helpers ──
      const snap = async (pid) => (await t`select content_page_snapshot(${pid}) s`)[0].s;
      const draft = async (pid, payload) => {
        await t`delete from content_drafts where page_id = ${pid}`;
        await t`insert into content_drafts (page_id, payload, base, revision, created_by, updated_by)
                values (${pid}, ${t.json(payload)}, content_page_snapshot(${pid}), 1, ${userId}, ${userId})`;
      };
      const publish = async (pid, decisions = null) =>
        (await t`select content_draft_publish(${pid}, 1, ${userId}, null, ${decisions ? t.json(decisions) : null}) r`)[0].r;
      const restore = async (pid, version, dry = false) =>
        (await t`select content_version_restore_to_draft(${pid}, ${version}, ${userId}, ${dry}) r`)[0].r;
      const versions = async (pid) => t`select version, source, restored_from, published_by, before_snapshot, after_snapshot, retired_lesson_ids
                                         from content_versions where page_id = ${pid} order by version`;
      const maxVersion = async (pid) => (await t`select coalesce(max(version), 0)::int v from content_versions where page_id = ${pid}`)[0].v;
      const lessonRecords = async (ids) => ({
        completions: await t`select user_id, lesson_id, page_id, completed_at from lesson_completions where lesson_id = any(${ids}) order by user_id, lesson_id`,
        progress: await t`select user_id, lesson_id, position_seconds, updated_at from lesson_progress where lesson_id = any(${ids}) order by user_id, lesson_id`,
        plan: await t`select lesson_id, page_id from study_plan_medvoice_lessons where lesson_id = any(${ids}) order by lesson_id`,
        planUp: await t`select lesson_id, page_id from study_plan_revalida_up_pages where lesson_id = any(${ids}) order by lesson_id`,
      });
      const questionRecords = async (ids) => ({
        attempts: await t`select id, user_id, question_id, is_correct, created_at from quiz_attempts where question_id = any(${ids}) order by id`,
        review: await t`select user_id, item_type, item_id, ease_factor, interval_days, repetitions, due_date, suspended from review_schedule
                         where item_type = 'quiz_question' and item_id = any(${ids}) order by user_id, item_id`,
      });
      const attempt = async (qid, pid, ok, uid = userId) =>
        t`insert into quiz_attempts (user_id, question_id, page_id, is_correct) values (${uid}, ${qid}, ${pid}, ${ok})`;
      const flipKey = (answers) => {
        const i = answers.findIndex((a) => a.correct);
        const j = (i + 1) % answers.length;
        return answers.map((a, k) => ({ ...a, correct: k === j }));
      };
      const relabel = (answers) => answers.map((a, i) => ({ ...a, text: a.text.replace(/\(([A-J])\)/, `(${String.fromCharCode(65 + i)})`) }));
      const history = async (pid) => {            // what the history page lists: newest first, with "current" on the newest
        const rows = await t`select version, source, restored_from, published_at from content_versions where page_id = ${pid} order by version desc`;
        if (!rows.length) return { rows, current: false };
        const [{ cur }] = await t`select (after_snapshot = content_page_snapshot(page_id)) cur from content_versions
                                   where page_id = ${pid} and version = ${rows[0].version}`;
        return { rows, current: cur };
      };

      // ── R0: the SQL twin of isDraftEligible ──
      {
        const el = async (type, track, slug) => (await t`select content_page_draft_eligible(${type}, ${track}, ${slug}) e`)[0].e;
        check(await el("plain-content", null, "x") === true && await el("text-lesson", 1, "x") === true && await el("audio-lesson", null, "x") === true
          && await el("h5p-quiz", null, "x") === true, "R0 plain-content, text/audio lessons and question pages are eligible");
        check(await el("text-lesson", 2, "x") === false && await el("audio-lesson", 2, "x") === false && await el("h5p-quiz", 3, "retirados-x") === false
          && await el("h5p-quiz", null, "questoes-arquivadas") === false && await el("h5p-quiz", null, "retirados-x") === false
          && await el("blurb-nav-hub", null, "x") === false, "R0 AudioCards, retirados decks, arquivo, retirados and hubs are not");
        check(await el("h5p-quiz", 3, "x") === true, "R0 Flashcards decks are eligible (Etapa 4)");
      }

      // ── R1: a lesson page published twice; the history; restore → draft → publish ──
      const L = lessonPage.id;
      await t`savepoint r1`;
      {
        const n0 = await maxVersion(L);
        const s0 = await snap(L);
        const ids0 = s0.lessons.map((l) => Number(l.id));
        const rec0 = await lessonRecords(ids0);
        check(rec0.completions.length > 0, "R1 the page has students' completions to protect", rec0.completions.length);
        const last = s0.lessons[s0.lessons.length - 1];

        // version A: a lesson edited, the last lesson removed (→ retirados), a note on the page
        const A = { ...s0, page: { ...s0.page, notes: "nota da versão A" },
          lessons: s0.lessons.slice(0, -1).map((l, i) => (i === 0 ? { ...l, title: l.title + " (A)", body_html: l.body_html + "<p>texto A</p>" } : l)) };
        await draft(L, A);
        const pa = await publish(L);
        check(pa.ok === true && pa.version === n0 + 1 && pa.retired.map(Number).includes(Number(last.id)), "R1 version A published, the last lesson retired", pa.error);
        const sA = await snap(L);
        const recA = await lessonRecords(ids0);   // the plan views follow where a lesson lives (retired → off the page)
        const records = (r) => ({ completions: r.completions, progress: r.progress });

        // version B: another lesson edited, the first two swapped
        const B = { ...sA, lessons: [sA.lessons[1], { ...sA.lessons[0], body_html: sA.lessons[0].body_html + "<p>texto B</p>" }, ...sA.lessons.slice(2)] };
        await draft(L, B);
        const pb = await publish(L);
        check(pb.ok === true && pb.version === n0 + 2, "R1 version B published", pb.error);
        const sB = await snap(L);

        const vs = await versions(L);
        const h = await history(L);
        check(vs.length === n0 + 2 && h.rows[0].version === n0 + 2 && h.rows[1].version === n0 + 1, "R1 the history lists the versions newest first", h.rows.map((r) => r.version));
        check(h.current === true, "R1 the newest version is marked as the one published now");
        check(vs[n0].source === "editor" && vs[n0].restored_from === null && vs[n0 + 1].source === "editor", "R1 editor publications recorded as 'editor'");
        check(same(vs[n0].after_snapshot, sA) && same(vs[n0 + 1].after_snapshot, sB), "R1 a version's after_snapshot is the page as that publication published it");
        check(same(vs[n0].before_snapshot, s0), "R1 version A's before_snapshot is the page as it was");

        // dry run: writes nothing, reports the adjustments, hands back the draft payload
        const draftsBefore = (await t`select count(*)::int n from content_drafts`)[0].n;
        const dry = await restore(L, n0 + 1, true);
        check(dry.ok === true && dry.dry_run === true && dry.revision === null && dry.payload && dry.restored_from === n0 + 1, "R1 dry run reports and returns the payload", dry.error);
        check((await t`select count(*)::int n from content_drafts`)[0].n === draftsBefore, "R1 dry run wrote no draft");
        check(same(dry.payload.lessons, sA.lessons) && dry.payload.page.notes === "nota da versão A", "R1 the payload is version A (the page as A published it)");

        // restore A (the current page is B)
        const r = await restore(L, n0 + 1);
        check(r.ok === true && r.revision === 1 && r.dry_run === false && r.payload == null, "R1 restore of version A created the draft", r.error);
        const [d] = await t`select payload, base, revision, created_by from content_drafts where page_id = ${L}`;
        check(d && d.payload.restored_from === n0 + 1 && same(d.base, sB) && d.created_by === userId, "R1 draft marked restored_from = A, base = the page as published now, author recorded");
        check(same(await snap(L), sB), "R1 the published page is untouched by the restore");
        const again = await restore(L, n0 + 1);
        check(again.ok === false && again.error === "DRAFT_EXISTS", "R1 a second restore with a draft open is refused (DRAFT_EXISTS)", again.error);
        check((await t`select revision, payload from content_drafts where page_id = ${L}`)[0].payload.restored_from === n0 + 1, "R1 the refusal left the draft as it was");

        const pr = await publish(L);
        check(pr.ok === true && pr.version === n0 + 3, "R1 the restore draft publishes through the normal function", pr.error);
        const vr = (await versions(L))[n0 + 2];
        check(vr.source === "restore" && vr.restored_from === n0 + 1 && vr.published_by === userId, "R1 recorded as source 'restore', restored_from = A, author kept");
        check(same(vr.before_snapshot, sB) && same(vr.after_snapshot, sA), "R1 before = B, after = A");
        const sNow = await snap(L);
        check(same(sNow, sA), "R1 the page is exactly version A again (text, order, notes)");
        const recNow = await lessonRecords(ids0);
        check(same(records(recNow), records(rec0)) && same(recNow.plan, recA.plan) && same(recNow.planUp, recA.planUp),
          "R1 completions and progress unchanged; Meu Plano links as after version A (same lesson ids)");
        check((await t`select count(*)::int n from lessons where id = any(${ids0})`)[0].n === ids0.length, "R1 no lesson row deleted");

        // the restore is itself a version, so it can be undone: restore B again
        const rb = await restore(L, n0 + 2);
        check(rb.ok === true, "R1 the restore can be undone by restoring B", rb.error);
        const pb2 = await publish(L);
        check(pb2.ok === true && same(await snap(L), sB), "R1 undone: the page is B again", pb2.error);
        const recUndo = await lessonRecords(ids0);
        check(same(records(recUndo), records(rec0)) && same(recUndo.plan, recA.plan), "R1 study records still unchanged after the undo");

        // nothing to restore: the newest version IS the page
        const newest = (await maxVersion(L));
        const sameRes = await restore(L, newest);
        check(sameRes.ok === false && sameRes.error === "SAME_AS_PUBLISHED", "R1 restoring what is already published is refused", sameRes.error);
        check((await restore(L, 99999)).error === "NO_VERSION" && (await restore(L, -1)).error === "NO_VERSION", "R1 an unknown version is NO_VERSION");

        // the original (version 0 = before the first recorded publication)
        const orig = await restore(L, 0, true);
        const first = (await versions(L))[0];
        check(orig.ok === true && orig.state === "original" && orig.version === first.version && same(orig.payload.lessons.map((l) => l.id), first.before_snapshot.lessons.map((l) => l.id)),
          "R1 version 0 is the page before the first recorded publication", orig.error);
        check(orig.ok === true && orig.lessons_returning.map((x) => Number(x.id)).includes(Number(last.id)) === (n0 === 0 || first.before_snapshot.lessons.some((l) => Number(l.id) === Number(last.id))),
          "R1 a lesson retired since comes back from the retirados page with its id (reported)");
        const real0 = await restore(L, 0);
        check(real0.ok === true, "R1 restore of the original creates the draft", real0.error);
        const p0 = await publish(L);
        const vz = (await versions(L)).slice(-1)[0];
        check(p0.ok === true && vz.source === "restore" && vz.restored_from === 0, "R1 restored_from = 0 marks the original", p0.error);
        const sOrig = await snap(L);
        check(same(sOrig.lessons, first.before_snapshot.lessons) && same(sOrig.page, first.before_snapshot.page), "R1 the original text is back byte for byte");
        const [{ n: backOnPage }] = await t`select count(*)::int n from lessons where id = ${last.id} and page_id = ${L}`;
        check(backOnPage === 1, "R1 the retired lesson is back on the page with the SAME id");
        check(same((await lessonRecords(ids0)), rec0), "R1 completions, progress and plan links unchanged after the original is back");
      }
      await t`rollback to savepoint r1`;

      // ── R2: a lesson of the version that no longer exists / lives on another page ──
      await t`savepoint r2`;
      {
        const n0 = await maxVersion(L);
        const s0 = await snap(L);
        const [l1, l2, l3] = s0.lessons;
        await draft(L, { ...s0, lessons: s0.lessons.map((l, i) => (i === 0 ? { ...l, title: l.title + " (v)" } : l)) });
        const p = await publish(L);
        check(p.ok === true, "R2 a version to restore later is published", p.error);
        const keep = await snap(L);
        // l2's row is gone (a legacy hard delete); l3 now belongs to another page
        const [otherPage] = await t`select id from pages where id <> ${L} and type = 'plain-content' order by id limit 1`;
        const otherPos = (await t`select coalesce(max(position), 0)::int + 1 p from lessons where page_id = ${otherPage.id}`)[0].p;
        await t`delete from lessons where id = ${l2.id}`;
        await t`update lessons set page_id = ${otherPage.id}, position = ${otherPos} where id = ${l3.id}`;
        // the page now differs from the version (2 lessons are not on it): restore the version
        const dry = await restore(L, n0 + 1, true);
        check(dry.ok === true && dry.lessons_recreated.length === 2 && dry.lessons_recreated.map((x) => x.title).includes(l2.title)
          && dry.lessons_recreated.map((x) => x.title).includes(l3.title), "R2 lessons with no row here are restored as NEW lessons (reported by title)", dry.lessons_recreated);
        check(dry.payload.lessons.filter((l) => l.id === null).length === 2, "R2 the draft payload carries them without an id");
        const r = await restore(L, n0 + 1);
        const pr = await publish(L);
        check(r.ok === true && pr.ok === true, "R2 restore + publish succeed (no 'does not belong to page' failure)", pr.error);
        const sNow = await snap(L);
        check(sNow.lessons.length === keep.lessons.length && sNow.lessons.filter((l) => l.title === l2.title).length === 1
          && sNow.lessons.filter((l) => l.title === l3.title).length === 1, "R2 the page has all the lessons of the version again");
        check((await t`select page_id from lessons where id = ${l3.id}`)[0].page_id === otherPage.id, "R2 the lesson that lives on another page was not moved");
        check(Number(sNow.lessons[0].id) === Number(l1.id), "R2 the lessons that exist keep their ids");
      }
      await t`rollback to savepoint r2`;

      // ── R3: refusals decided by the version's metadata and the page's kind ──
      await t`savepoint r3`;
      {
        const s0 = await snap(L);
        const n0 = await maxVersion(L);
        const mk = async (version, before, after) => t`insert into content_versions (page_id, version, before_snapshot, after_snapshot, retired_lesson_ids, source, published_by)
                                                       values (${L}, ${version}, ${t.json(before)}, ${t.json(after)}, '{}', 'editor', ${userId})`;
        await mk(n0 + 1, s0, { ...s0, page: { ...s0.page, track_id: 2 } });
        const r1 = await restore(L, n0 + 1);
        check(r1.ok === false && r1.error === "VERSION_NOT_RESTORABLE", "R3 a version that would move the page to the AudioCards track is refused", r1.error);
        await mk(n0 + 2, s0, { ...s0, questions: [] });
        check((await restore(L, n0 + 2)).error === "VERSION_NOT_RESTORABLE", "R3 a version of another kind of page (has questions) is refused");
        const Qp = nonOff.id;
        const q0 = await snap(Qp);
        const nq = await maxVersion(Qp);
        for (const [i, slug, track] of [[1, "questoes-arquivadas", null], [2, "retirados-algo", null], [3, q0.page.slug, 3]]) {
          await t`insert into content_versions (page_id, version, before_snapshot, after_snapshot, retired_lesson_ids, source, published_by)
                  values (${Qp}, ${nq + i}, ${t.json(q0)}, ${t.json({ ...q0, page: { ...q0.page, slug, track_id: track } })}, '{}', 'editor', ${userId})`;
          check((await restore(Qp, nq + i)).error === "VERSION_NOT_RESTORABLE", `R3 a question page version with slug "${slug}" / track ${track} is refused`);
        }
        await t`insert into content_versions (page_id, version, before_snapshot, after_snapshot, retired_lesson_ids, source, published_by)
                values (${Qp}, ${nq + 4}, ${t.json(q0)}, ${t.json({ page: q0.page, lessons: q0.lessons })}, '{}', 'editor', ${userId})`;
        check((await restore(Qp, nq + 4)).error === "VERSION_NOT_RESTORABLE", "R3 a version of a question page that has no questions key is refused");
        check((await t`select count(*)::int n from content_drafts where page_id in (${L}, ${Qp})`)[0].n === 0, "R3 no refusal left a draft");
        if (flash?.id) check((await restore(flash.id, 1)).error !== "NOT_ELIGIBLE", "R3 a Flashcards deck is eligible since Etapa 4 (its restore is proved in previa-etapa4-cenarios F8)");
        for (const [label, pid] of [["hub", hub?.id], ["AudioCards", audioCards?.id], ["arquivo", archiveId]]) {
          if (pid) check((await restore(pid, 1)).error === "NOT_ELIGIBLE", `R3 a ${label} page is NOT_ELIGIBLE`);
        }
      }
      await t`rollback to savepoint r3`;

      // ── R4: a single-body page (Revalida Up) with students' completions, never published by the editor before ──
      await t`savepoint r4`;
      if (plainPage) {
        const P = plainPage.id;
        const s0 = await snap(P);
        const ids = s0.lessons.map((l) => Number(l.id));
        const rec = await lessonRecords(ids);
        check(rec.completions.length > 0, "R4 the single lesson has completions", rec.completions.length);
        await draft(P, { ...s0, lessons: s0.lessons.map((l, i) => (i === 0 ? { ...l, body_html: l.body_html + "<p>acrescentado</p>" } : l)) });
        const p1 = await publish(P);
        check(p1.ok === true && p1.version === 1, "R4 first publication by the editor is version 1", p1.error);
        const sA = await snap(P);
        await draft(P, { ...sA, lessons: sA.lessons.map((l, i) => (i === 0 ? { ...l, body_html: "<p>texto novo</p>" } : l)) });
        check((await publish(P)).ok === true, "R4 version 2 published");
        // version 1 = the page as publication 1 published it
        const r1 = await restore(P, 1);
        const p2 = await publish(P);
        check(r1.ok === true && p2.ok === true && same(await snap(P), sA), "R4 version 1 restored: the body is exactly what publication 1 published", p2.error);
        // the original = before the first recorded publication
        const r0 = await restore(P, 0);
        const p3 = await publish(P);
        const last = (await versions(P)).slice(-1)[0];
        check(r0.ok === true && p3.ok === true && same(await snap(P), s0), "R4 the original body is back byte for byte", p3.error);
        check(last.source === "restore" && last.restored_from === 0 && same(last.after_snapshot, s0), "R4 recorded as a restore of the original (restored_from = 0)");
        check(same(await lessonRecords(ids), rec), "R4 the completions and the plan link of the single lesson are untouched");
      } else check(false, "R4 no Revalida Up page with completions and no versions found");
      await t`rollback to savepoint r4`;

      // ── R5: a Questões page — questions archived / removed since the version never come back ──
      await t`savepoint r5`;
      {
        const Q = nonOff.id;
        const n0 = await maxVersion(Q);
        const s0 = await snap(Q);
        const [q1, q2, q3, q4, q5] = s0.questions;
        // study records on the questions that will leave and on one that stays
        await t`delete from quiz_attempts where question_id in (${q2.id}, ${q3.id})`;
        await attempt(q2.id, Q, true);
        await attempt(q2.id, Q, false, user2);
        await t`insert into review_schedule (user_id, item_type, item_id, due_date) values (${userId}, 'quiz_question', ${q2.id}, current_date) on conflict do nothing`;
        await attempt(q4.id, Q, true);
        const idsAll = s0.questions.map((q) => Number(q.id));

        // version A: an explanation fixed (no key change)
        await draft(Q, { ...s0, questions: s0.questions.map((q, i) => (i === 0 ? { ...q, explanation_html: (q.explanation_html ?? "") + "<p>revisado</p>" } : q)) });
        const pa = await publish(Q);
        check(pa.ok === true && pa.version === n0 + 1, "R5 version A published", pa.error);
        const sA = await snap(Q);

        // version B: q2 (answered → arquivo) and q3 (unanswered → deleted) removed
        await draft(Q, { ...sA, questions: sA.questions
          .filter((q) => ![Number(q2.id), Number(q3.id)].includes(Number(q.id)))
          .map((q) => (Number(q.id) === Number(q5.id) ? { ...q, explanation_html: (q.explanation_html ?? "") + "<p>só na B</p>" } : q)) });
        const pb = await publish(Q);
        check(pb.ok === true && pb.questions_archived.map(Number).includes(Number(q2.id)) && pb.questions_removed.map(Number).includes(Number(q3.id)),
          "R5 version B removed an answered question (archived) and an unanswered one (deleted)", pb.error);
        const sB = await snap(Q);
        const recB = await questionRecords(idsAll);
        const attemptsQ2 = (await t`select count(*)::int n from quiz_attempts where question_id = ${q2.id}`)[0].n;

        // dry run: A has q2 and q3 that are no longer on the page
        const dry = await restore(Q, n0 + 1, true);
        const sk = dry.questions_skipped ?? [];
        check(dry.ok === true && sk.length === 2, "R5 the two questions that left are reported, not restored", sk.map((x) => `${x.position}:${x.where}`).join(","));
        check(sk.find((x) => Number(x.id) === Number(q2.id))?.where === "archived" && sk.find((x) => Number(x.id) === Number(q3.id))?.where === "removed",
          "R5 …saying where each one is (archived with its answers / deleted)");
        check(dry.payload.questions.length === sB.questions.length && !dry.payload.questions.some((q) => [Number(q2.id), Number(q3.id)].includes(Number(q.id))),
          "R5 the draft payload leaves them out");

        const r = await restore(Q, n0 + 1);
        const pr = await publish(Q);
        check(r.ok === true && pr.ok === true && (pr.questions_archived ?? []).length === 0 && (pr.questions_removed ?? []).length === 0,
          "R5 restore + publish: no question archived or removed by the restore itself", pr.error);
        const sNow = await snap(Q);
        check(same(sNow.questions.map((q) => q.id), sB.questions.map((q) => q.id)), "R5 the page keeps the questions it has now (same ids, same order)");
        check(sNow.questions.find((q) => Number(q.id) === Number(q5.id)).explanation_html === sA.questions.find((q) => Number(q.id) === Number(q5.id)).explanation_html,
          "R5 the restored wording of a question that stays is back, in place");
        check((await t`select page_id from quiz_questions where id = ${q2.id}`)[0].page_id === archiveId, "R5 the archived answered question stays in the arquivo (not resurrected)");
        check((await t`select count(*)::int n from quiz_questions where id = ${q3.id}`)[0].n === 0 && (await t`select count(*)::int n from quiz_questions where page_id = ${Q}`)[0].n === sB.questions.length,
          "R5 the deleted question was not invented again");
        check((await t`select count(*)::int n from quiz_attempts where question_id = ${q2.id}`)[0].n === attemptsQ2, "R5 its answers are still where they were");
        check(same(await questionRecords(idsAll), recB), "R5 quiz_attempts and Revisão rows unchanged by the restore");
        const vr = (await versions(Q)).slice(-1)[0];
        check(vr.source === "restore" && vr.restored_from === n0 + 1, "R5 recorded as a restore", vr.source);
      }
      await t`rollback to savepoint r5`;

      // ── R6: answer key — the restore never decides it; the publication dialog's confirmation applies ──
      await t`savepoint r6`;
      {
        const Q = nonOff.id;
        const n0 = await maxVersion(Q);
        const s0 = await snap(Q);
        const target = s0.questions[3];
        await t`delete from quiz_attempts where question_id = ${target.id}`;
        await attempt(target.id, Q, true);
        await attempt(target.id, Q, false, user2);
        const rec = await questionRecords([Number(target.id)]);
        // A: the page as it is (a no-op wording edit makes it a recorded version)
        await draft(Q, { ...s0, questions: s0.questions.map((q, i) => (i === 0 ? { ...q, explanation_html: (q.explanation_html ?? "") + " " } : q)) });
        check((await publish(Q)).ok === true, "R6 version A published (key as registered)");
        const sA = await snap(Q);
        // B: the key of an ANSWERED question corrected, confirmed
        await draft(Q, { ...sA, questions: sA.questions.map((q) => (Number(q.id) === Number(target.id) ? { ...q, answers: flipKey(q.answers) } : q)) });
        const pb = await publish(Q, { [target.id]: { mode: "same", kind: "correcao_cadastro", reason: "Gabarito cadastrado errado" } });
        check(pb.ok === true && pb.key_changes === 1, "R6 version B: key corrected on an answered question, confirmed", pb.error);
        const sB = await snap(Q);
        // restore A: the old key comes back as a DRAFT only
        const r = await restore(Q, n0 + 1);
        check(r.ok === true, "R6 restore of A creates the draft (the old key is in it)", r.error);
        check(same(await snap(Q), sB), "R6 the published page still has the corrected key");
        const kc = (await t`select content_draft_key_changes(${Q}) k`)[0].k;
        check(kc.length === 1 && Number(kc[0].question_id) === Number(target.id) && kc[0].answers_recorded === 2, "R6 the publication would list the key change with the answers recorded", kc[0]?.answers_recorded);
        const refused = await publish(Q);
        check(refused.ok === false && refused.error === "KEY_CHANGE_UNCONFIRMED", "R6 publishing the restore WITHOUT confirming the key is refused", refused.error);
        check((await t`select count(*)::int n from content_drafts where page_id = ${Q}`)[0].n === 1, "R6 refused: the draft stays");
        const noReason = await publish(Q, { [target.id]: { mode: "same", kind: "correcao_cadastro" } });
        check(noReason.ok === false && noReason.error === "KEY_CHANGE_UNCONFIRMED", "R6 a reason is still required", noReason.error);
        const ok = await publish(Q, { [target.id]: { mode: "same", kind: "retificacao_inep", reason: "Restauração da versão anterior do gabarito" } });
        check(ok.ok === true && ok.key_changes === 1, "R6 confirmed (kind + reason): published", ok.error);
        const [log] = await t`select kind, reason, answers_recorded, content_version from quiz_answer_key_changes where question_id = ${target.id} order by id desc limit 1`;
        check(log?.kind === "retificacao_inep" && log.reason.startsWith("Restauração") && log.answers_recorded === 2 && log.content_version === (await maxVersion(Q)),
          "R6 the key change is logged with kind, reason, answers and the restore's version", log);
        check(same(await questionRecords([Number(target.id)]), rec), "R6 past answers untouched (no recalculation)");
        check(same(await snap(Q), sA), "R6 the page is version A again, same ids");
      }
      await t`rollback to savepoint r6`;

      // ── R7: nothing of the version's questions is on the page any more ──
      await t`savepoint r7`;
      {
        const Q = nonOff.id;
        const s0 = await snap(Q);
        const n0 = await maxVersion(Q);
        const ghosts = s0.questions.slice(0, 2).map((q, i) => ({ ...q, id: 900000000 + i }));
        await t`insert into content_versions (page_id, version, before_snapshot, after_snapshot, retired_lesson_ids, source, published_by)
                values (${Q}, ${n0 + 1}, ${t.json(s0)}, ${t.json({ ...s0, questions: ghosts })}, '{}', 'editor', ${userId})`;
        const r = await restore(Q, n0 + 1);
        check(r.ok === false && r.error === "NOTHING_RESTORABLE" && r.questions_skipped.length === 2, "R7 a version none of whose questions is on the page is refused (the page would be emptied)", r.error);
        check((await t`select count(*)::int n from content_drafts where page_id = ${Q}`)[0].n === 0, "R7 refused: no draft");
      }
      await t`rollback to savepoint r7`;

      // ── R8: an official question — same record, never a new question; the restore only proposes ──
      await t`savepoint r8`;
      if (off) {
        const O = off.id;
        const n0 = await maxVersion(O);
        const s0 = await snap(O);
        const target = s0.questions[0];
        const [{ eq }] = await t`select exam_question_id eq from quiz_questions where id = ${target.id}`;
        await attempt(target.id, O, true);
        await draft(O, { ...s0, questions: s0.questions.map((q, i) => (i === 0 ? { ...q, explanation_html: (q.explanation_html ?? "") + " " } : q)) });
        check((await publish(O)).ok === true, "R8 official page: version A published");
        const sA = await snap(O);
        await draft(O, { ...sA, questions: sA.questions.map((q, i) => (i === 0 ? { ...q, answers: flipKey(q.answers) } : q)) });
        const pb = await publish(O, { [target.id]: { mode: "same", kind: "retificacao_inep", reason: "Gabarito definitivo do Inep" } });
        check(pb.ok === true, "R8 official page: key corrected in version B", pb.error);
        const r = await restore(O, n0 + 1);
        check(r.ok === true, "R8 restore of A (the old key) as a draft", r.error);
        const asNew = await publish(O, { [target.id]: { mode: "new", reason: "tentativa" } });
        check(asNew.ok === false && asNew.error === "KEY_CHANGE_OFFICIAL_SAME_RECORD", "R8 an official question can never be restored as a NEW question", asNew.error);
        const ok = await publish(O, { [target.id]: { mode: "same", kind: "retificacao_inep", reason: "Restauração do gabarito anterior" } });
        check(ok.ok === true, "R8 confirmed in the same record: published", ok.error);
        const [row] = await t`select id, page_id, exam_question_id from quiz_questions where id = ${target.id}`;
        check(Number(row.page_id) === Number(O) && row.exam_question_id === eq, "R8 same id, same page, same official registration");
      } else check(false, "R8 no official page found locally");
      await t`rollback to savepoint r8`;

      // ── R9: the privilege model — server only ──
      {
        const [{ n }] = await t`
          select count(*)::int n from information_schema.routine_privileges
           where routine_name in ('content_version_restore_to_draft', 'content_page_draft_eligible')
             and grantee in ('anon', 'authenticated', 'PUBLIC')`;
        check(n === 0, "R9 the restore functions are granted to no browser role", n);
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
