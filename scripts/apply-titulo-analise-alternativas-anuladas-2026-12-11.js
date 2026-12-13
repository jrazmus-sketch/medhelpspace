#!/usr/bin/env node
'use strict';
/**
 * Annulled Revalida 2024.2 Q37 and 2022.2 Q61 — comment heading "Análise das alternativas incorretas:" changed to
 * "Análise das alternativas:" (Karina's e-mail of 11/12/2026, 20h29 BRT, thread 1a2610761e9f7009, answer 4: "Gostaria
 * que, nessas duas questões anuladas, o título fosse alterado para: Análise das alternativas … Preserve integralmente o
 * conteúdo médico dos comentários. A solicitação refere-se somente à alteração do título."). Non-annulled questions keep
 * the current wording. TEST ENVIRONMENT ONLY until she authorizes production.
 *
 *   node scripts/apply-titulo-analise-alternativas-anuladas-2026-12-11.js --db <url> [--apply]   # local / rehearsal
 *   node scripts/apply-titulo-analise-alternativas-anuladas-2026-12-11.js --prod [--apply]        # production
 * Without --apply everything runs and is rolled back.
 *
 * Records are found by natural key (page slug + official edition/number), never by id. Checks per record: the official
 * question is annulled; the old heading occurs exactly once; only that heading changes (the comment with the heading
 * swapped back is byte-identical to the original); statement, alternatives, keys, feedbacks, image, position, page,
 * page status, exam link, answers, Revisão rows and topic links unchanged; one row written each. No DDL.
 * Rollback: parsed/previa-etapa3-ajustes/rollback-titulo-anuladas-<db>.sql (written before the change, by natural key).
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
const OUT = process.env.EVIDENCE_DIR || path.join(ROOT, 'parsed', 'previa-etapa3-ajustes');
fs.mkdirSync(OUT, { recursive: true });

const OLD = '<h4>Análise das alternativas incorretas:</h4>';
const NEW = '<h4>Análise das alternativas:</h4>';
const TARGETS = [
  { slug: 'trauma-atendimento-inicial-e-vias-aereas', edition: '2024.2', number: 37 },
  { slug: 'transtorno-alimentares', edition: '2022.2', number: 61 },
];

class Rollback extends Error {}
const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail }); if (!ok) throw new Error(`check failed: ${name} ${detail}`); };
const count = (s, sub) => s.split(sub).length - 1;

async function snapshot(t, id) {
  const [q] = await t`SELECT q.id, q.page_id, q.position, q.question, q.answers, q.media_url, q.explanation_html,
      q.exam_question_id, p.status AS page_status, p.slug, e.annulled,
      (SELECT count(*)::int FROM quiz_attempts a WHERE a.question_id = q.id) AS attempts,
      (SELECT count(*)::int FROM review_schedule r WHERE r.item_type = 'quiz_question' AND r.item_id = q.id) AS reviews,
      (SELECT count(*)::int FROM topic_question_links l WHERE l.question_id = q.id) AS topic_links
    FROM quiz_questions q JOIN pages p ON p.id = q.page_id JOIN exam_questions e ON e.id = q.exam_question_id
   WHERE q.id = ${id}`;
  return q;
}

(async () => {
  const report = [];
  try {
    await sql.begin(async (t) => {
      await t`SET LOCAL lock_timeout = '3s'`;
      let rollback = `-- Rollback of apply-titulo-analise-alternativas-anuladas-2026-12-11.js on ${DBNAME} (by natural key)\nBEGIN;\n`;
      const found = [];
      for (const tg of TARGETS) {
        const label = `${tg.edition} Q${tg.number}`;
        const rows = await t`SELECT q.id FROM quiz_questions q JOIN pages p ON p.id = q.page_id
            JOIN exam_questions e ON e.id = q.exam_question_id
           WHERE p.slug = ${tg.slug} AND e.edition = ${tg.edition} AND e.number = ${tg.number}`;
        check(`one record of ${label} on ${tg.slug}`, rows.length === 1, `found ${rows.length}`);
        const copies = await t`SELECT count(*)::int AS n FROM quiz_questions q JOIN exam_questions e ON e.id = q.exam_question_id
           WHERE e.edition = ${tg.edition} AND e.number = ${tg.number}`;
        check(`${label} has a single copy on the platform`, copies[0].n === 1, String(copies[0].n));
        const before = await snapshot(t, rows[0].id);
        check(`${label} is annulled`, before.annulled === true);
        check(`${label} old heading occurs once`, count(before.explanation_html, OLD) === 1, String(count(before.explanation_html, OLD)));
        check(`${label} new heading not present yet`, count(before.explanation_html, NEW) === 0);
        found.push({ tg, label, id: rows[0].id, before });
        rollback += `UPDATE quiz_questions q SET explanation_html = replace(q.explanation_html, ${pgLit(NEW)}, ${pgLit(OLD)})\n` +
          `  FROM pages p, exam_questions e WHERE p.id = q.page_id AND e.id = q.exam_question_id\n` +
          `   AND p.slug = ${pgLit(tg.slug)} AND e.edition = ${pgLit(tg.edition)} AND e.number = ${tg.number}\n` +
          `   AND q.explanation_html LIKE ${pgLit('%' + NEW + '%')};\n`;
      }
      fs.writeFileSync(path.join(OUT, `rollback-titulo-anuladas-${DBNAME}.sql`), rollback + 'COMMIT;\n');

      for (const f of found) {
        const upd = await t`UPDATE quiz_questions SET explanation_html = replace(explanation_html, ${OLD}, ${NEW})
           WHERE id = ${f.id} AND explanation_html LIKE ${'%' + OLD + '%'}`;
        check(`${f.label} one row written`, upd.count === 1, String(upd.count));
        const after = await snapshot(t, f.id);
        check(`${f.label} heading now "Análise das alternativas:"`, count(after.explanation_html, NEW) === 1 && count(after.explanation_html, OLD) === 0);
        check(`${f.label} rest of the comment byte-identical`, after.explanation_html.replace(NEW, OLD) === f.before.explanation_html);
        for (const k of ['page_id', 'position', 'question', 'answers', 'media_url', 'exam_question_id', 'page_status', 'slug', 'annulled', 'attempts', 'reviews', 'topic_links']) {
          check(`${f.label} ${k} unchanged`, JSON.stringify(after[k]) === JSON.stringify(f.before[k]));
        }
        report.push({ question: f.label, page: f.tg.slug, record: Number(f.id), attempts: after.attempts, reviews: after.reviews,
          length_before: f.before.explanation_html.length, length_after: after.explanation_html.length });
      }
      console.log(JSON.stringify({ db: DBNAME, records: report }, null, 1));
      if (!APPLY) throw new Rollback();
    });
    console.log(`${checks.length} checks passed — APPLIED on ${DBNAME}`);
  } catch (e) {
    if (e instanceof Rollback) console.log(`${checks.length} checks passed — DRY RUN on ${DBNAME}, rolled back`);
    else { console.error(e.message); process.exitCode = 1; }
  } finally {
    fs.writeFileSync(path.join(OUT, `checks-titulo-anuladas-${DBNAME}${APPLY ? '' : '-dry'}.json`), JSON.stringify(checks, null, 1));
    await sql.end();
  }
})();

function pgLit(s) { return `'${s.replace(/'/g, "''")}'`; }
