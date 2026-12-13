#!/usr/bin/env node
'use strict';
/**
 * Revalida 2020 Q86 (Puerpério, annulled by Inep) — " · Anulada" added to the title line, the platform's annulled
 * mark. Karina, e-mail 1a26da3d78177530 (13/12/2026 04:22Z, thread 1a2610761e9f7009), item 1: "SIM ... autorizo
 * acrescentar “· Anulada” ao título da questão 86 do Revalida 2020 ... Realize exclusivamente essa alteração no título".
 *
 *   node scripts/apply-titulo-anulada-2020-q86-2026-12-13.js --db <url> [--apply]   # local / rehearsal
 *   node scripts/apply-titulo-anulada-2020-q86-2026-12-13.js --prod [--apply]        # production
 * Without --apply everything runs and is rolled back.
 *
 * Found by natural key (page slug "puerperio" + exam 2020/86, annulled), never by id. Writes only the <h3> title line
 * of quiz_questions.question; proves unchanged: the rest of the statement, alternatives, comment, image, page,
 * position, exam link and annulment, attempts, Revisão rows, topic links. No DDL. One row, lock_timeout 3s.
 * Rollback: rollback-titulo-q86-<db>.sql in EVIDENCE_DIR, written from the row before the change.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const postgres = require(path.join(ROOT, 'node_modules', 'postgres'));

const has = (k) => process.argv.includes(k);
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
let URL = arg('--db', null);
const PROD = has('--prod');
if (PROD) {
  // A worktree's app/.env.local points at the LOCAL database: read the main checkout's (production pooler) instead.
  const envFile = process.env.PROD_ENV_FILE || path.resolve(ROOT, '..', '..', 'medhelpspace', 'app', '.env.local');
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^DATABASE_URL=(.*)$/); if (m) URL = m[1].trim().replace(/^["']|["']$/g, '');
  }
  if (/@(127\.0\.0\.1|localhost)[:/]/.test(URL || '')) { console.error(`--prod resolved to a LOCAL database (${envFile}); refusing`); process.exit(2); }
}
if (!URL) { console.error('use --db <url> or --prod'); process.exit(2); }
const APPLY = has('--apply');
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(URL);
const DBNAME = PROD ? 'prod' : local ? (URL.includes(':56322') ? 'rehearsal' : 'local') : 'other';
const D = process.env.EVIDENCE_DIR || path.resolve(ROOT, '..', '..', 'medhelpspace', 'parsed', 'previa-etapa3-ajustes', 'karina-13-12b');
fs.mkdirSync(D, { recursive: true });

const OLD_H3 = '<h3><strong>Questão 86 · Revalida 2020</strong></h3>';
const NEW_H3 = '<h3><strong>Questão 86 · Revalida 2020 · Anulada</strong></h3>';
const sqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;
const checks = [];
const ok = (cond, label) => { checks.push({ ok: !!cond, label }); if (!cond) throw new Error(`CHECK FAILED: ${label}`); };
class Rollback extends Error {}

(async () => {
  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const report = { db: DBNAME, apply: APPLY, at: new Date().toISOString(), checks };
  try {
    await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '3s'`;
      await tx`set local statement_timeout = '20s'`;
      const snap = async (id) => (await tx`
        select q.id, q.page_id, q.position, q.question, q.answers, q.media_url, q.explanation_html, q.exam_question_id,
               q.archived_at, p.slug, p.status, e.annulled, e.edition, e.number,
               (select coalesce(json_agg(a order by a.id), '[]') from (select id, user_id, is_correct, created_at from quiz_attempts where question_id = q.id) a) attempts,
               (select coalesce(json_agg(r order by r.id), '[]') from review_schedule r where r.item_type = 'quiz_question' and r.item_id = q.id) reviews,
               (select coalesce(json_agg(l order by l.topic_id), '[]') from topic_question_links l where l.question_id = q.id) topic_links
          from quiz_questions q join pages p on p.id = q.page_id join exam_questions e on e.id = q.exam_question_id
         where q.id = ${id}`)[0];
      const rows = await tx`select q.id from quiz_questions q join pages p on p.id = q.page_id
         join exam_questions e on e.id = q.exam_question_id
        where e.edition = '2020' and e.number = 86`;
      ok(rows.length === 1, `2020 Q86 has a single record on the platform (found ${rows.length})`);
      const id = rows[0].id;
      const before = await snap(id);
      report.record = { id: String(id), page: before.slug, page_status: before.status };
      ok(before.slug === 'puerperio', 'record is on the Puerpério page');
      ok(before.annulled === true, 'exam question 2020/86 is registered as annulled');
      ok(before.archived_at === null, 'record is not archived');
      if (before.question.startsWith(NEW_H3)) { report.already = true; ok(true, 'title already has · Anulada — nothing to do'); return; }
      ok(before.question.startsWith(OLD_H3), 'current title line is exactly “Questão 86 · Revalida 2020”');

      const rb = path.join(D, `rollback-titulo-q86-${DBNAME}.sql`);
      if (!fs.existsSync(rb)) {
        fs.writeFileSync(rb, `-- Rollback: Revalida 2020 Q86 title (record ${id}, page puerperio), written ${report.at}\n` +
          `update quiz_questions set question = ${sqlStr(before.question)} where id = ${id} and question = ${sqlStr(NEW_H3 + before.question.slice(OLD_H3.length))};\n`);
      }
      await tx`update quiz_questions set question = ${NEW_H3} || substr(question, ${OLD_H3.length + 1}) where id = ${id} and question = ${before.question}`;
      const after = await snap(id);
      ok(after.question === NEW_H3 + before.question.slice(OLD_H3.length), 'only the title line changed: “Questão 86 · Revalida 2020 · Anulada”');
      for (const k of ['page_id', 'position', 'media_url', 'explanation_html', 'exam_question_id', 'status', 'annulled', 'archived_at'])
        ok(String(after[k]) === String(before[k]), `${k} unchanged`);
      for (const k of ['answers', 'attempts', 'reviews', 'topic_links'])
        ok(JSON.stringify(after[k]) === JSON.stringify(before[k]), `${k} unchanged`);
      const missing = await tx`select count(*)::int n from exam_questions e join quiz_questions q on q.exam_question_id = e.id
        where e.annulled and substring(q.question from '^<h3>(.*?)</h3>') not ilike '%· Anulada%'`;
      ok(missing[0].n === 0, 'every record of an annulled question now carries · Anulada');
      if (!APPLY) throw new Rollback();
    });
    report.result = APPLY ? 'applied' : 'dry run (rolled back)';
  } catch (e) {
    if (e instanceof Rollback) report.result = 'dry run (rolled back)';
    else { report.result = 'FAILED'; report.error = e.message; process.exitCode = 1; }
  } finally {
    await sql.end();
    fs.writeFileSync(path.join(D, `report-titulo-q86-${DBNAME}${APPLY ? '' : '-dry'}.json`), JSON.stringify(report, null, 1));
    console.log(JSON.stringify({ db: report.db, result: report.result, already: !!report.already, checks: `${checks.filter((c) => c.ok).length}/${checks.length}`, error: report.error }, null, 0));
  }
})();
