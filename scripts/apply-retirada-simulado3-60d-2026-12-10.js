#!/usr/bin/env node
'use strict';
/**
 * MedHelp 60D › Simulados 100Q › Simulado 3: the old content is retired (Karina's e-mail of 10/12/2026, 16h33 BRT,
 * "DPOC GOLD 2027 — Atualização de duas questões e retirada dos simulados antigos de 100 questões", item 3).
 *
 *   node scripts/apply-retirada-simulado3-60d-2026-12-10.js --db <url> [--apply] [--report f.json]   # local / rehearsal
 *   node scripts/apply-retirada-simulado3-60d-2026-12-10.js --prod [--apply] [--report f.json]        # production
 * Without --apply everything runs and is rolled back.
 *
 * What it does, in ONE short transaction:
 *  - finds the slot by natural key (pages.slug = 'simulado-100q-3', view 'simulados'), never by id;
 *  - writes a full backup (questions, their answers, Revisão rows, 60D result rows) and a restore SQL, BEFORE changing
 *    anything (parsed/retirada-simulados-2026-12-10/backup-<db>/, written once per database, never overwritten);
 *  - removes the 100 questions ONLY through archive_or_delete_quiz_questions(ids) (Karina 27/11/2026): a question
 *    somebody answered moves, with its answers, to the draft page "questoes-arquivadas" (history kept, out of the
 *    student's view, its Revisão rows suspended); a question nobody answered is deleted; once the slot is empty the
 *    open 60D result rows of the slot are frozen, so they show as "(versão anterior)" and a future Simulado 3 starts
 *    its own rows — the old results never appear as the new simulado's;
 *  - rewrites pages.notes of the slot to "Aguardando conteúdo." like the other six empty slots.
 * Kept as they are: the 7 slots (slug, title, status, view, module, position), the other six slots' content, every
 * other quiz_questions row (Mini Simulados, Pegada INEP, Revalida questions...), every answer row (count + content,
 * apart from page_id of the archived questions' answers), memberships, module access/dates, 60D ticks, the free
 * Flashcards deck, the free simulado's stored data (simulado_questions), topics/incidence. No DDL.
 * Restore: backup-<db>/restore.sql (reinserts the deleted rows with their ids, moves the archived ones back, unfreezes
 * the result rows) — valid while no new Simulado 3 content has been inserted.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = path.join(__dirname, '..');
const postgres = require(path.join(ROOT, 'node_modules', 'postgres'));

const has = (k) => process.argv.includes(k);
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
let URL = arg('--db', null);
const PROD = has('--prod');
if (PROD) {
  for (const line of fs.readFileSync(path.join(ROOT, 'app', '.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^DATABASE_URL=(.*)$/); if (m) URL = m[1].trim().replace(/^["']|["']$/g, '');
  }
}
if (!URL) { console.error('use --db <url> or --prod'); process.exit(2); }
const APPLY = has('--apply');
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(URL);
const DBNAME = PROD ? 'prod' : local ? (URL.includes(':56322') ? 'rehearsal' : 'local') : 'other';

const D = path.join(ROOT, 'parsed', 'retirada-simulados-2026-12-10');
const BK = path.join(D, `backup-${DBNAME}`);
const SLOT = 'simulado-100q-3';
const SLOTS = [1, 2, 3, 4, 5, 6, 7].map((n) => `simulado-100q-${n}`);
const NOTES = 'MedHelp 60D · Simulados 100Q. Aguardando conteúdo.';
const lit = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;

const checks = [];
const ok = (cond, label, detail) => { checks.push({ ok: !!cond, label, detail: detail ?? null }); if (!cond) throw new Error(`CHECK FAILED: ${label}${detail ? ` — ${detail}` : ''}`); };

(async () => {
  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const report = { db: DBNAME, apply: APPLY, at: new Date().toISOString(), checks };
  try {
    await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '3s'`;
      await tx`set local statement_timeout = '30s'`;
      const hash = async (q) => (await tx.unsafe(`select count(*)::int n, md5(coalesce(string_agg(md5(t::text), '' order by md5(t::text)), '')) h from (${q}) t`))[0];

      // ── before ────────────────────────────────────────────────────────────────────────────────────────────────
      const slots = await tx`select id, slug, title, status, view, content_module_id, type, specialty_id, track_id, parent_id, notes
                               from pages where slug = any(${SLOTS}) order by slug`;
      ok(slots.length === 7 && slots.every((p) => p.view === 'simulados'), 'the 7 MedHelp 60D Simulados 100Q slots exist (view simulados)', slots.map((p) => `${p.slug}:${p.status}`).join(' '));
      const slot = slots.find((p) => p.slug === SLOT);
      const [arch] = await tx`select id, status from pages where slug = 'questoes-arquivadas'`;
      ok(arch && arch.status === 'draft', 'archive page "questoes-arquivadas" exists and is a draft (never shown to students)');
      const qs = await tx`select q.*, (select count(*)::int from quiz_attempts a where a.question_id = q.id) n_att
                            from quiz_questions q where q.page_id = ${slot.id} order by q.position for update`;
      const already = qs.length === 0;
      ok(already || qs.length === 100, `Simulado 3 of the 60D holds the old 100 questions`, `${qs.length}`);
      const others = slots.filter((p) => p.slug !== SLOT).map((p) => p.id);
      const otherCounts = await tx`select page_id, count(*)::int n from quiz_questions where page_id = any(${others}) group by 1`;
      report.other_slots_before = otherCounts;
      const ids = qs.map((q) => q.id);
      const answered = qs.filter((q) => q.n_att > 0).map((q) => q.id);
      report.before = { slot_id: slot.id, archive_id: arch.id, questions: qs.length, answered: answered.length,
        attempts: qs.reduce((s, q) => s + q.n_att, 0) };

      // fingerprints of everything that must not move
      const FP = {
        other_questions: `select * from quiz_questions where id <> all('{${ids.join(',')}}'::bigint[])`,
        slots_pages: `select id, slug, title, status, view, content_module_id, type, specialty_id, track_id, parent_id from pages where slug in (${SLOTS.map((s) => `'${s}'`).join(',')})`,
        attempts_identity: `select id, user_id, question_id, is_correct, created_at from quiz_attempts`,
        other_attempts: `select * from quiz_attempts where question_id <> all('{${ids.join(',')}}'::bigint[])`,
        review_other: `select * from review_schedule where not (item_type = 'quiz_question' and item_id = any('{${ids.join(',')}}'::bigint[]))`,
        free_flashcard_deck: `select * from free_flashcard_deck`,
        simulado_questions: `select * from simulado_questions`,
        memberships: `select * from user_cohort_memberships`,
        module_access: `select * from cohort_module_access`,
        medhelp60_checks: `select * from medhelp60_checks`,
        medhelp60_results_other: `select * from medhelp60_simulado_results where page_id <> ${Number(slot.id)}`,
        topics: `select * from topics`,
        lessons: `select * from lessons`,
        lesson_completions: `select * from lesson_completions`,
        quiz_runs: `select * from quiz_runs`,
        study_plan_simulado_pages: `select * from study_plan_simulado_pages where page_id <> ${Number(slot.id)}`,
      };
      const fpBefore = {};
      for (const [k, q] of Object.entries(FP)) fpBefore[k] = await hash(q);

      // ── backup + restore file (once per database) ────────────────────────────────────────────────────────────
      // Full rows as Postgres renders them (to_jsonb keeps timestamps to the microsecond), for the backup and restore.
      const qj = await tx`select to_jsonb(q) j from quiz_questions q where q.id = any(${ids}) order by q.position`;
      const review = await tx`select * from review_schedule where item_type = 'quiz_question' and item_id = any(${ids})`;
      const reviewJ = await tx`select to_jsonb(r) j from review_schedule r where item_type = 'quiz_question' and item_id = any(${ids})`;
      const attempts = await tx`select * from quiz_attempts where question_id = any(${ids})`;
      const results = await tx`select * from medhelp60_simulado_results where page_id = ${slot.id}`;
      if (!already && !fs.existsSync(path.join(BK, 'restore.sql'))) {
        fs.mkdirSync(BK, { recursive: true });
        const strip = (q) => { const { n_att, ...rest } = q; return rest; };
        fs.writeFileSync(path.join(BK, 'quiz_questions.json'), JSON.stringify(qs.map(strip), null, 1));
        fs.writeFileSync(path.join(BK, 'quiz_attempts.json'), JSON.stringify(attempts, null, 1));
        fs.writeFileSync(path.join(BK, 'review_schedule.json'), JSON.stringify(review, null, 1));
        fs.writeFileSync(path.join(BK, 'medhelp60_simulado_results.json'), JSON.stringify(results, null, 1));
        fs.writeFileSync(path.join(BK, 'pages.json'), JSON.stringify(slots, null, 1));
        fs.writeFileSync(path.join(BK, 'quiz_questions.full.json'), JSON.stringify(qj.map((r) => r.j), null, 1));
        const unanswered = new Set(qs.filter((q) => q.n_att === 0).map((q) => String(q.id)));
        const deletedQ = qj.map((r) => r.j).filter((j) => unanswered.has(String(j.id)));
        const deletedR = review.filter((r) => unanswered.has(String(r.item_id)));
        const deletedRJ = reviewJ.map((r) => r.j).filter((j) => unanswered.has(String(j.item_id)));
        const lines = [
          `-- Restores MedHelp 60D Simulado 3 (${SLOT}) as it was before the retirement of ${new Date().toISOString()} (${DBNAME}).`,
          '-- Valid only while no new Simulado 3 content exists. Run in one transaction.',
          'begin;',
          ...deletedQ.map((q) => `insert into quiz_questions overriding system value select * from jsonb_populate_record(null::quiz_questions, ${lit(q)});`),
          ...qs.filter((q) => q.n_att > 0).map((q) => `update quiz_questions set page_id = ${q.page_id}, position = ${q.position}, archived_from_page_id = ${q.archived_from_page_id ?? 'null'}, archived_at = ${q.archived_at ? `'${new Date(q.archived_at).toISOString()}'` : 'null'} where id = ${q.id};`),
          ...attempts.map((a) => `update quiz_attempts set page_id = ${a.page_id ?? 'null'} where id = ${a.id};`),
          ...deletedRJ.map((r) => `insert into review_schedule select * from jsonb_populate_record(null::review_schedule, ${lit(r)});`),
          ...review.filter((r) => !deletedR.includes(r)).map((r) => `update review_schedule set suspended = ${r.suspended} where item_type = 'quiz_question' and item_id = ${r.item_id} and user_id = '${r.user_id}';`),
          ...results.map((r) => `update medhelp60_simulado_results set frozen_at = ${r.frozen_at ? `'${new Date(r.frozen_at).toISOString()}'` : 'null'} where id = ${r.id};`),
          `update pages set notes = ${slot.notes == null ? 'null' : `'${String(slot.notes).replace(/'/g, "''")}'`} where slug = '${SLOT}';`,
          'commit;', '',
        ];
        fs.writeFileSync(path.join(BK, 'restore.sql'), lines.join('\n'));
        report.backup = { dir: BK, questions: qs.length, attempts: attempts.length, review: review.length, results: results.length };
      }
      if (!already) {
        const saved = JSON.parse(fs.readFileSync(path.join(BK, 'quiz_questions.json'), 'utf8'));
        ok(saved.length === qs.length && saved.every((s, i) => String(s.id) === String(qs[i].id) && s.question === qs[i].question),
          'backup written and read back: every question, statement and identifier', `${saved.length} questions`);
      }

      // ── the retirement ──────────────────────────────────────────────────────────────────────────────────────
      let res = [];
      if (!already) res = await tx`select * from archive_or_delete_quiz_questions(${ids}::bigint[])`;
      const nArch = res.filter((r) => r.out_result === 'archived').length;
      const nDel = res.filter((r) => r.out_result === 'deleted').length;
      report.result_rows = { archived: nArch, deleted: nDel };
      if (!already) {
        ok(res.length === ids.length, 'every one of the 100 questions went through archive_or_delete_quiz_questions', `${res.length}`);
        ok(nArch === answered.length && nDel === ids.length - answered.length,
          'answered questions archived with their answers, unanswered ones removed', `${nArch} archived, ${nDel} removed`);
      }
      await tx`update pages set notes = ${NOTES} where slug = ${SLOT}`;

      // ── after ───────────────────────────────────────────────────────────────────────────────────────────────
      const [left] = await tx`select count(*)::int n from quiz_questions where page_id = ${slot.id}`;
      ok(left.n === 0, 'Simulado 3 of the 60D has no old question left', `${left.n}`);
      const slotsAfter = await tx`select id, slug, title, status, view, content_module_id, type, specialty_id, track_id, parent_id, notes from pages where slug = any(${SLOTS}) order by slug`;
      ok(JSON.stringify(slotsAfter.map(({ notes, ...p }) => p)) === JSON.stringify(slots.map(({ notes, ...p }) => p)),
        'the 7 slots keep slug, title, status, view, module, order and place (structure preserved)');
      ok(slotsAfter.find((p) => p.slug === SLOT).notes === NOTES, 'Simulado 3 internal note: "Aguardando conteúdo."');
      const otherAfter = await tx`select page_id, count(*)::int n from quiz_questions where page_id = any(${others}) group by 1`;
      ok(JSON.stringify(otherAfter) === JSON.stringify(otherCounts), 'Simulados 1, 2, 4, 5, 6 and 7 unchanged', JSON.stringify(otherAfter));
      if (!already) {
        const archived = await tx`select id, page_id, archived_from_page_id from quiz_questions where id = any(${answered})`;
        ok(archived.length === answered.length && archived.every((q) => String(q.page_id) === String(arch.id) && String(q.archived_from_page_id) === String(slot.id)),
          'the answered questions are on the draft archive page, marked as coming from Simulado 3');
        const att = await tx`select count(*)::int n, count(*) filter (where page_id = ${arch.id})::int on_arch from quiz_attempts where question_id = any(${answered})`;
        ok(att[0].n === report.before.attempts && att[0].on_arch === att[0].n, 'every answer kept (same rows), now under the archive page', `${att[0].n}`);
        const rs = await tx`select count(*)::int n, count(*) filter (where suspended)::int s from review_schedule where item_type = 'quiz_question' and item_id = any(${answered})`;
        ok(rs[0].n === rs[0].s, 'Revisão rows of the archived questions suspended (kept, not deleted)', `${rs[0].n}`);
      }
      const open = await tx`select count(*)::int n from medhelp60_simulado_results where page_id = ${slot.id} and frozen_at is null`;
      ok(open[0].n === 0, 'no open 60D result row on Simulado 3: the old results are frozen ("versão anterior") and a new simulado starts its own', `${results.length} row(s)`);
      for (const [k, q] of Object.entries(FP)) {
        const a = await hash(q);
        ok(a.n === fpBefore[k].n && a.h === fpBefore[k].h, `unchanged: ${k}`, `${a.n} rows`);
      }
      const [sp] = await tx`select question_ids from study_plan_simulado_pages where page_id = ${slot.id}`;
      ok(sp && sp.question_ids.length === 0, 'Simulado 3 still listed among the simulados (structure kept), with no question (Meu Plano and 60D schedule see it as awaiting content)');
      report.after = { left: left.n };
      if (!APPLY) throw Object.assign(new Error('dry run'), { dry: true });
    });
    report.result = 'APPLIED';
  } catch (e) {
    if (e.dry) report.result = 'DRY RUN — rolled back'; else { report.result = 'FAILED — rolled back'; report.error = e.message; }
  } finally {
    await sql.end();
  }
  for (const c of checks) console.log(`${c.ok ? '✔' : '✘'} ${c.label}${c.detail ? ` (${c.detail})` : ''}`);
  console.log(`${DBNAME}: ${report.result}${report.error ? ` — ${report.error}` : ''} · ${checks.filter((c) => c.ok).length}/${checks.length} checks`);
  const out = arg('--report', null);
  if (out) fs.writeFileSync(out, JSON.stringify(report, null, 1));
  process.exit(report.result.startsWith('FAILED') ? 1 : 0);
})();
