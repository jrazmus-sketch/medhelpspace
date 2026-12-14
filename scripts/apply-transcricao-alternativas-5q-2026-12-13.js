#!/usr/bin/env node
'use strict';
/**
 * Transcription corrections of the alternatives of five official questions (six records), Karina e-mail
 * 1a2708127ef75463 (13/12/2026 17:43Z, thread 1a2610761e9f7009), item 1, authorized for production in item 6
 * after test-env validation, backup, integrity checks and a rollback procedure.
 *
 *   2020 Q77     record on etica-medica (pos 1)            B      ← text of atencao-ao-idoso (pos 2), = caderno
 *   2021 Q17     record on tec (pos 2)                     B      ← text of hipertensao-intracraniana (pos 1), = caderno
 *   2023.1 Q47   record on doencas-hepatobiliares (pos 7)  A–D    ← text of questoes-copias-despublicadas (pos 3), = caderno
 *   2023.1 Q47   record on questoes-copias-despublicadas (pos 4)  D ← same reference
 *   2024.2 Q66   record on diabetes (pos 7)                D      ← text of doenca-renal-cronica (pos 4), = caderno
 *   2025.1 Q1    record on bradiarritmias-copy (pos 2)     D      ← the stray "✅" removed (= bradiarritmias pos 2)
 *
 * The references were checked word for word against the Inep cadernos (parsed/previa-etapa3-ajustes/karina-13-12b/inep)
 * before this script was written. Only the `text` of the named alternatives changes: `correct` and `feedback` of every
 * alternative, the statement, image, comment, page, position, exam link, attempts, Revisão rows and topic links are
 * proved unchanged; no page is published or unpublished. Rows are found by natural key (page slug + exam + position),
 * never by id. No DDL; lock_timeout 3s.
 *
 *   node scripts/apply-transcricao-alternativas-5q-2026-12-13.js --db <url> [--apply]   # local / copy
 *   node scripts/apply-transcricao-alternativas-5q-2026-12-13.js --prod --apply           # production (no prod dry run)
 * Without --apply everything runs and is rolled back (test env only: --prod requires --apply, permanent rule 29/11).
 * Rollback: rollback-transcricao-5q-<db>.sql in EVIDENCE_DIR, written from the rows before the change.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const MAIN = path.resolve(ROOT, '..', '..', 'medhelpspace');
const pgPath = [path.join(ROOT, 'node_modules', 'postgres'), path.join(MAIN, 'node_modules', 'postgres')].find((p) => fs.existsSync(p));
const postgres = require(pgPath);

const has = (k) => process.argv.includes(k);
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
let URL = arg('--db', null);
const PROD = has('--prod');
const APPLY = has('--apply');
if (PROD) {
  if (!APPLY) { console.error('no dry run on production (permanent rule 2026-11-29): rehearse with --db on the copy'); process.exit(2); }
  const envFile = process.env.PROD_ENV_FILE || path.join(MAIN, 'app', '.env.local');
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^DATABASE_URL=(.*)$/); if (m) URL = m[1].trim().replace(/^["']|["']$/g, '');
  }
  if (/@(127\.0\.0\.1|localhost)[:/]/.test(URL || '')) { console.error(`--prod resolved to a LOCAL database (${envFile}); refusing`); process.exit(2); }
}
if (!URL) { console.error('use --db <url> or --prod --apply'); process.exit(2); }
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(URL);
if (!PROD && !local) { console.error('--db must be a local database'); process.exit(2); }
const DBNAME = PROD ? 'prod' : URL.includes(':56322') ? 'rehearsal' : 'local';
const D = process.env.EVIDENCE_DIR || path.join(MAIN, 'parsed', 'transcricao-5q-2026-12-13');
fs.mkdirSync(D, { recursive: true });

const PLAN = [
  { ed: '2020', n: 77, target: ['etica-medica', 1], ref: ['atencao-ao-idoso', 2], letters: 'B' },
  { ed: '2021', n: 17, target: ['tec', 2], ref: ['hipertensao-intracraniana', 1], letters: 'B' },
  { ed: '2023.1', n: 47, target: ['doencas-hepatobiliares', 7], ref: ['questoes-copias-despublicadas', 3], letters: 'ABCD' },
  { ed: '2023.1', n: 47, target: ['questoes-copias-despublicadas', 4], ref: ['questoes-copias-despublicadas', 3], letters: 'D' },
  { ed: '2024.2', n: 66, target: ['diabetes', 7], ref: ['doenca-renal-cronica', 4], letters: 'D' },
  { ed: '2025.1', n: 1, target: ['bradiarritmias-copy', 2], ref: ['bradiarritmias', 2], letters: 'D', stripCheck: true },
];
const sqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;
const checks = [];
const ok = (cond, label) => { checks.push({ ok: !!cond, label }); if (!cond) throw new Error(`CHECK FAILED: ${label}`); };
class Rollback extends Error {}

(async () => {
  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const report = { db: DBNAME, apply: APPLY, at: new Date().toISOString(), email: '1a2708127ef75463', records: [], checks };
  try {
    await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '3s'`;
      await tx`set local statement_timeout = '30s'`;
      const find = async (ed, n, [slug, pos]) => {
        const r = await tx`select q.id from quiz_questions q join pages p on p.id = q.page_id join exam_questions e on e.id = q.exam_question_id
          where e.edition = ${ed} and e.number = ${n} and p.slug = ${slug} and q.position = ${pos} and q.archived_at is null`;
        ok(r.length === 1, `${ed} Q${n} has exactly one record on ${slug} at position ${pos} (found ${r.length})`);
        return r[0].id;
      };
      const snap = async (id) => (await tx`
        select q.id, q.page_id, q.position, q.question, q.answers, q.media_url, q.explanation_html, q.exam_question_id,
               q.archived_at, p.slug, p.status, e.annulled, e.topic_id,
               (select coalesce(json_agg(a order by a.id), '[]') from (select id, user_id, is_correct, created_at from quiz_attempts where question_id = q.id) a) attempts,
               (select coalesce(json_agg(r order by r.id), '[]') from review_schedule r where r.item_type = 'quiz_question' and r.item_id = q.id) reviews,
               (select coalesce(json_agg(l order by l.topic_id), '[]') from topic_question_links l where l.question_id = q.id) topic_links
          from quiz_questions q join pages p on p.id = q.page_id join exam_questions e on e.id = q.exam_question_id where q.id = ${id}`)[0];
      const pagesBefore = await tx`select id, status, updated_at from pages where slug in ${tx(PLAN.map((p) => p.target[0]))} order by id`;
      const incBefore = await tx`select topic_id, incidence, tier_by_current_rule from topic_incidence_live order by topic_id`;
      const rollback = [`-- Rollback: transcription corrections of 5 official questions (Karina 13/12/2026), db ${DBNAME}, written ${report.at}`];
      const done = [];
      for (const p of PLAN) {
        const id = await find(p.ed, p.n, p.target);
        const refId = await find(p.ed, p.n, p.ref);
        const before = await snap(id);
        const ref = await snap(refId);
        ok(before.answers.length === 4 && ref.answers.length === 4, `${p.ed} Q${p.n}: four alternatives in record and reference`);
        const next = before.answers.map((a, i) => {
          if (!p.letters.includes('ABCD'[i])) return a;
          return { ...a, text: ref.answers[i].text };
        });
        const changedLetters = [...p.letters].filter((L) => before.answers['ABCD'.indexOf(L)].text !== ref.answers['ABCD'.indexOf(L)].text);
        if (p.stripCheck) {
          const d = before.answers[3].text;
          ok(d.replace(/\s*✅/g, '') === ref.answers[3].text, `${p.ed} Q${p.n}: alternative D differs from the original only by the "✅" mark`);
        }
        for (let i = 0; i < 4; i++) ok(before.answers[i].correct === ref.answers[i].correct, `${p.ed} Q${p.n} ${'ABCD'[i]}: same key in record and reference`);
        const rec = { edition: p.ed, number: p.n, page: p.target[0], page_status: before.status, letters: p.letters, changed: changedLetters, reference_page: p.ref[0],
          attempts: before.attempts.length, reviews: before.reviews.length };
        report.records.push(rec);
        if (changedLetters.length === 0) { rec.already = true; ok(true, `${p.ed} Q${p.n} on ${p.target[0]}: already equal to the original — nothing to do`); continue; }
        rollback.push(`update quiz_questions set answers = ${sqlStr(JSON.stringify(before.answers))}::jsonb where id = ${id} and answers = ${sqlStr(JSON.stringify(next))}::jsonb; -- ${p.ed} Q${p.n} ${p.target[0]}`);
        await tx`update quiz_questions set answers = ${tx.json(next)} where id = ${id} and answers = ${tx.json(before.answers)}`;
        const after = await snap(id);
        ok(JSON.stringify(after.answers) === JSON.stringify(next), `${p.ed} Q${p.n} on ${p.target[0]}: alternatives ${changedLetters.join(', ')} now the caderno text`);
        for (let i = 0; i < 4; i++) {
          ok(after.answers[i].correct === before.answers[i].correct && after.answers[i].feedback === before.answers[i].feedback, `${p.ed} Q${p.n} ${'ABCD'[i]}: key and feedback unchanged`);
          if (!p.letters.includes('ABCD'[i])) ok(after.answers[i].text === before.answers[i].text, `${p.ed} Q${p.n} ${'ABCD'[i]}: text unchanged (not in the authorization)`);
        }
        for (const k of ['page_id', 'position', 'question', 'media_url', 'explanation_html', 'exam_question_id', 'status', 'annulled', 'archived_at', 'topic_id'])
          ok(String(after[k]) === String(before[k]), `${p.ed} Q${p.n} on ${p.target[0]}: ${k} unchanged`);
        for (const k of ['attempts', 'reviews', 'topic_links'])
          ok(JSON.stringify(after[k]) === JSON.stringify(before[k]), `${p.ed} Q${p.n} on ${p.target[0]}: ${k} unchanged`);
        done.push(id);
      }
      // No divergence left: every copy of each of the five questions has the same alternatives (text and key).
      for (const [ed, n] of [['2020', 77], ['2021', 17], ['2023.1', 47], ['2024.2', 66], ['2025.1', 1]]) {
        const all = await tx`select q.answers from quiz_questions q join exam_questions e on e.id = q.exam_question_id where e.edition = ${ed} and e.number = ${n} and q.archived_at is null`;
        ok(new Set(all.map((r) => JSON.stringify(r.answers))).size === 1, `${ed} Q${n}: all ${all.length} copies now have identical alternatives`);
        ok(!all.some((r) => JSON.stringify(r.answers).includes('✅')), `${ed} Q${n}: no ✅ in any alternative`);
      }
      const pagesAfter = await tx`select id, status, updated_at from pages where slug in ${tx(PLAN.map((p) => p.target[0]))} order by id`;
      ok(JSON.stringify(pagesAfter) === JSON.stringify(pagesBefore), 'pages untouched (status published / not published, updated_at)');
      const incAfter = await tx`select topic_id, incidence, tier_by_current_rule from topic_incidence_live order by topic_id`;
      ok(JSON.stringify(incAfter) === JSON.stringify(incBefore), 'incidence, ranking and priority bands unchanged');
      if (done.length) {
        const rb = path.join(D, `rollback-transcricao-5q-${DBNAME}.sql`);
        if (!fs.existsSync(rb) || !APPLY) fs.writeFileSync(rb, rollback.join('\n') + '\n');
        report.rollback = rb;
      }
      if (!APPLY) throw new Rollback();
    });
    report.result = APPLY ? 'applied' : 'dry run (rolled back)';
  } catch (e) {
    if (e instanceof Rollback) report.result = 'dry run (rolled back)';
    else { report.result = 'FAILED'; report.error = e.message; process.exitCode = 1; }
  } finally {
    await sql.end();
    fs.writeFileSync(path.join(D, `report-transcricao-5q-${DBNAME}${APPLY ? '' : '-dry'}.json`), JSON.stringify(report, null, 1));
    console.log(JSON.stringify({ db: report.db, result: report.result, records: report.records.map((r) => `${r.edition}Q${r.number}@${r.page}:${r.already ? 'already' : r.changed.join('')}`), checks: `${checks.filter((c) => c.ok).length}/${checks.length}`, error: report.error }, null, 0));
  }
})();
