#!/usr/bin/env node
'use strict';
/**
 * Revalida 2025.1 Q76 — alternative D of the record on the UNPUBLISHED page "Neoplasias em Dermatologia" corrected to
 * "(D) carcinoma espinocelular." in the same record (Karina's e-mail of 11/12/2026, 16h49 BRT, thread 1a2610761e9f7009,
 * answer 2: "SIM. Autorizo a correção da alternativa D na página Neoplasias em Dermatologia para: “(D) carcinoma
 * espinocelular.” Realize a correção no mesmo registro …"). The page stays a draft: this is not a publication.
 *
 *   node scripts/apply-q76-2025-1-alternativa-d-2026-12-11.js --db <url> [--apply]   # local / rehearsal
 *   node scripts/apply-q76-2025-1-alternativa-d-2026-12-11.js --prod [--apply]        # production
 * Without --apply everything runs and is rolled back.
 *
 * The record is found by natural key (page slug + official edition/number), never by id. Checks: the alternative is
 * still the transcription error "(C) carcinoma basocelular." (else nothing is written); only answers[3].text changes —
 * statement, image, the other three alternatives, every "correct" flag (key stays A, melanoma), every feedback (D's
 * already explains carcinoma espinocelular), comment, position, page, page status, exam link, answers and Revisão rows
 * are identical before and after; one row written. No DDL.
 * Rollback: parsed/previa-etapa3-ajustes/rollback-q76-<db>.sql (written before the change, by natural key).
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
  for (const line of fs.readFileSync(path.join(ROOT, 'app', '.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^DATABASE_URL=(.*)$/); if (m) URL = m[1].trim().replace(/^["']|["']$/g, '');
  }
}
if (!URL) { console.error('use --db <url> or --prod'); process.exit(2); }
const APPLY = has('--apply');
const local = /@(127\.0\.0\.1|localhost)[:/]/.test(URL);
const DBNAME = PROD ? 'prod' : local ? (URL.includes(':56322') ? 'rehearsal' : 'local') : 'other';
// Evidence goes to the main checkout's (gitignored) parsed/ folder when run from a worktree.
const OUT = process.env.EVIDENCE_DIR || path.join(ROOT, 'parsed', 'previa-etapa3-ajustes');
fs.mkdirSync(OUT, { recursive: true });

const OLD = '<div><strong>&nbsp;(C) carcinoma basocelular.</strong><br>&nbsp;</div>';
const NEW = '<div><strong>&nbsp;(D) carcinoma espinocelular.</strong><br>&nbsp;</div>';

class Rollback extends Error {}
const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail }); if (!ok) throw new Error(`check failed: ${name} ${detail}`); };

async function snapshot(t, id) {
  const [q] = await t`SELECT q.id, q.page_id, q.position, q.question, q.answers, q.media_url, q.explanation_html,
      q.exam_question_id, p.status AS page_status, p.slug,
      (SELECT count(*)::int FROM quiz_attempts a WHERE a.question_id = q.id) AS attempts,
      (SELECT count(*)::int FROM review_schedule r WHERE r.item_type = 'quiz' AND r.item_id = q.id) AS reviews,
      (SELECT count(*)::int FROM topic_question_links l WHERE l.question_id = q.id) AS topic_links
    FROM quiz_questions q JOIN pages p ON p.id = q.page_id WHERE q.id = ${id}`;
  return q;
}

(async () => {
  try {
    await sql.begin(async (t) => {
      await t`SET LOCAL lock_timeout = '3s'`;
      const rows = await t`SELECT q.id FROM quiz_questions q JOIN pages p ON p.id = q.page_id
          JOIN exam_questions e ON e.id = q.exam_question_id
         WHERE p.slug = 'neoplasias-em-dermatologia' AND e.edition = '2025.1' AND e.number = 76`;
      check('one record of 2025.1 Q76 on neoplasias-em-dermatologia', rows.length === 1, `found ${rows.length}`);
      const id = rows[0].id;
      const before = await snapshot(t, id);
      check('page is a draft', before.page_status === 'draft', before.page_status);
      check('4 alternatives', before.answers.length === 4);
      check('alternative D is still the transcription error', before.answers[3].text === OLD, before.answers[3].text);
      check('key is A only', before.answers.map((a) => a.correct).join() === 'true,false,false,false');
      check('D feedback explains carcinoma espinocelular', /^Carcinoma espinocelular\./.test(before.answers[3].feedback || ''));

      fs.writeFileSync(path.join(OUT, `rollback-q76-${DBNAME}.sql`),
        `-- Rollback of apply-q76-2025-1-alternativa-d-2026-12-11.js on ${DBNAME} (by natural key)\nBEGIN;\n` +
        `UPDATE quiz_questions q SET answers = jsonb_set(q.answers, '{3,text}', to_jsonb(${pgLit(OLD)}::text))\n` +
        `  FROM pages p, exam_questions e WHERE p.id = q.page_id AND e.id = q.exam_question_id\n` +
        `   AND p.slug = 'neoplasias-em-dermatologia' AND e.edition = '2025.1' AND e.number = 76\n` +
        `   AND q.answers -> 3 ->> 'text' = ${pgLit(NEW)};\nCOMMIT;\n`);

      const upd = await t`UPDATE quiz_questions SET answers = jsonb_set(answers, '{3,text}', to_jsonb(${NEW}::text))
         WHERE id = ${id} AND answers -> 3 ->> 'text' = ${OLD}`;
      check('one row written', upd.count === 1, String(upd.count));

      const after = await snapshot(t, id);
      check('alternative D now reads (D) carcinoma espinocelular.', after.answers[3].text === NEW);
      for (const i of [0, 1, 2]) check(`alternative ${'ABC'[i]} unchanged`, JSON.stringify(after.answers[i]) === JSON.stringify(before.answers[i]));
      check('D correct flag + feedback unchanged', after.answers[3].correct === false && after.answers[3].feedback === before.answers[3].feedback);
      for (const k of ['page_id', 'position', 'question', 'media_url', 'explanation_html', 'exam_question_id', 'page_status', 'slug', 'attempts', 'reviews', 'topic_links']) {
        check(`${k} unchanged`, JSON.stringify(after[k]) === JSON.stringify(before[k]));
      }
      console.log(JSON.stringify({ db: DBNAME, record: Number(id), before: before.answers[3].text, after: after.answers[3].text, attempts: after.attempts, reviews: after.reviews }, null, 1));
      if (!APPLY) throw new Rollback();
    });
    console.log(`${checks.length} checks passed — APPLIED on ${DBNAME}`);
  } catch (e) {
    if (e instanceof Rollback) console.log(`${checks.length} checks passed — DRY RUN on ${DBNAME}, rolled back`);
    else { console.error(e.message); process.exitCode = 1; }
  } finally {
    fs.writeFileSync(path.join(OUT, `checks-q76-${DBNAME}${APPLY ? '' : '-dry'}.json`), JSON.stringify(checks, null, 1));
    await sql.end();
  }
})();

function pgLit(s) { return `'${s.replace(/'/g, "''")}'`; }
