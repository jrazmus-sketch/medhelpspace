#!/usr/bin/env node
'use strict';
/**
 * DPOC — two official questions aligned with GOLD 2027 (Karina's e-mail of 10/12/2026, 15h26 BRT, thread
 * 1a2613539a52c2a8). Her definitive file replaces, IN PLACE, the Comentário, PEGA REVALIDA and Resumo-chave
 * (quiz_questions.explanation_html) of Revalida 2020 Q59 and Revalida 2025.1 Q26 (Pneumologia › DPOC).
 *
 *   node scripts/apply-dpoc-q59-q26-2026-12-10.js --db <url> [--apply] [--report f.json]   # local / rehearsal
 *   node scripts/apply-dpoc-q59-q26-2026-12-10.js --prod [--apply] [--report f.json]        # production
 * Without --apply everything runs and is rolled back. Input: parsed/dpoc-q59-q26-2026-12-10/delivery.json
 * (build_delivery.py, her text word for word).
 *
 * Rows are found by natural key (exam edition + number → the record on the Questões page `dpoc`), never by id.
 * ONLY explanation_html of those two rows is written: statement, alternatives, answer key, image, position, page,
 * exam link, attempts and Revisão rows are proven unchanged. The other three DPOC questions (2021 Q75, 2022.1 Q61,
 * 2025.1 Q21) and every other table are not touched. No DDL, no lock beyond the two rows.
 * Rollback: parsed/dpoc-q59-q26-2026-12-10/rollback-<db>.sql, written from the rows as they were before.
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

const D = path.join(ROOT, 'parsed', 'dpoc-q59-q26-2026-12-10');
const delivery = JSON.parse(fs.readFileSync(path.join(D, 'delivery.json'), 'utf8'));
const TARGETS = delivery.questions.map((q) => `${q.edition} Q${q.number}`);
const UNTOUCHED = [['2021', 75], ['2022.1', 61], ['2025.1', 21]];
const PAGE_SLUG = 'dpoc';

const md5 = (s) => crypto.createHash('md5').update(String(s ?? '')).digest('hex');
const text = (h) => String(h ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const stemParas = (h) => [...String(h).matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => text(m[1]));
const sqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;

const checks = [];
const ok = (cond, label, detail) => { checks.push({ ok: !!cond, label, detail: detail ?? null }); if (!cond) throw new Error(`CHECK FAILED: ${label}${detail ? ` — ${detail}` : ''}`); };

(async () => {
  if (delivery.questions.length !== 2) throw new Error('delivery.json must hold the two questions');
  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const report = { db: DBNAME, apply: APPLY, at: new Date().toISOString(), targets: TARGETS, checks };
  try {
    await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '3s'`;
      await tx`set local statement_timeout = '20s'`;
      const find = async (edition, number) => tx`
        select q.id, q.page_id, q.position, q.question, q.answers, q.media_url, q.explanation_html, q.exam_question_id,
               p.slug, p.view, p.status
          from exam_questions eq
          join quiz_questions q on q.exam_question_id = eq.id
          join pages p on p.id = q.page_id
         where eq.edition = ${edition} and eq.number = ${number}`;
      const counts = async (ids) => (await tx`
        select (select count(*) from quiz_attempts where question_id = any(${ids}))::int attempts,
               (select count(*) from review_schedule where item_type = 'quiz_question' and item_id = any(${ids}))::int reviews`)[0];

      // Before: exactly one published record each, on the Questões page `dpoc`.
      const before = [];
      for (const q of delivery.questions) {
        const rows = await find(q.edition, q.number);
        ok(rows.length === 1, `${q.edition} Q${q.number}: exactly one record`, `found ${rows.length}`);
        const r = rows[0];
        ok(r.slug === PAGE_SLUG && r.view === 'quiz' && r.status === 'publish',
          `${q.edition} Q${q.number}: on the published Questões page "${PAGE_SLUG}"`, `${r.slug}/${r.view}/${r.status}`);
        // Her file matches the published statement, alternatives and answer key (none of which is written).
        ok(JSON.stringify(stemParas(r.question)) === JSON.stringify(q.stem_paragraphs),
          `${q.edition} Q${q.number}: statement in her file = published statement`);
        const opts = r.answers.map((a) => text(a.text));
        ok(JSON.stringify(opts) === JSON.stringify(q.options), `${q.edition} Q${q.number}: alternatives = published`);
        const key = 'ABCD'[r.answers.findIndex((a) => a.correct)];
        ok(key === q.correct_letter && r.answers.filter((a) => a.correct).length === 1,
          `${q.edition} Q${q.number}: answer key ${key} = her file (${q.correct_letter})`);
        before.push({ q, r });
      }
      const ids = before.map((b) => b.r.id);
      const others = [];
      for (const [ed, n] of UNTOUCHED) {
        const rows = await find(ed, n);
        ok(rows.length === 1, `${ed} Q${n}: one record (must stay untouched)`);
        others.push(rows[0]);
      }
      const otherSig = others.map((r) => md5(JSON.stringify([r.question, r.answers, r.media_url, r.explanation_html, r.position, r.page_id])));
      const cBefore = await counts(ids);
      report.before = before.map(({ q, r }) => ({ q: `${q.edition} Q${q.number}`, id: r.id, explanation_md5: md5(r.explanation_html) }));

      // Rollback file from the rows as they are now (only once per database: never overwritten by a re-run).
      const rb = path.join(D, `rollback-${DBNAME}.sql`);
      const already = before.every(({ q, r }) => r.explanation_html === q.explanation_html);
      if (!already && !fs.existsSync(rb)) {
        fs.writeFileSync(rb, '-- Restores the comment of the two DPOC questions as published before 10/12/2026 (by natural key).\nbegin;\n' +
          before.map(({ q, r }) => `update quiz_questions set explanation_html = ${sqlStr(r.explanation_html)}\n  where id = (select q.id from quiz_questions q join exam_questions eq on eq.id = q.exam_question_id join pages p on p.id = q.page_id where eq.edition = ${sqlStr(q.edition)} and eq.number = ${q.number} and p.slug = '${PAGE_SLUG}');`).join('\n') +
          '\ncommit;\n');
      }

      // The update: explanation_html only, same rows.
      for (const { q, r } of before) {
        const upd = await tx`update quiz_questions set explanation_html = ${q.explanation_html} where id = ${r.id} returning id`;
        ok(upd.length === 1, `${q.edition} Q${q.number}: comment replaced in the same record (id ${r.id})`);
      }

      // After.
      for (const { q, r } of before) {
        const [a] = await find(q.edition, q.number);
        ok(a.id === r.id, `${q.edition} Q${q.number}: same identifier`);
        ok(a.explanation_html === q.explanation_html, `${q.edition} Q${q.number}: comment = her definitive version`);
        ok(a.question === r.question && JSON.stringify(a.answers) === JSON.stringify(r.answers) && a.media_url === r.media_url,
          `${q.edition} Q${q.number}: statement, alternatives, answer key and image unchanged`);
        ok(a.page_id === r.page_id && a.position === r.position && a.exam_question_id === r.exam_question_id,
          `${q.edition} Q${q.number}: page, position and exam link unchanged`);
        const h = a.explanation_html;
        ok((h.match(/<h4>Comentário:<\/h4>/g) || []).length === 1 && (h.match(/<h4>PEGA REVALIDA:<\/h4>/g) || []).length === 1 &&
          (h.match(/<h4>Resumo-chave:<\/h4>/g) || []).length === 1, `${q.edition} Q${q.number}: each block once (no duplicate)`);
        const newText = text(h);
        const oldParas = stemParas(r.explanation_html).filter((p) => p.length > 40);
        const kept = oldParas.filter((p) => newText.includes(p));
        ok(oldParas.length > 0 && kept.length === 0, `${q.edition} Q${q.number}: no paragraph of the previous comment remains`,
          `${oldParas.length} previous paragraphs, ${kept.length} kept`);
      }
      const after = await Promise.all(UNTOUCHED.map(([ed, n]) => find(ed, n)));
      const afterSig = after.map(([r]) => md5(JSON.stringify([r.question, r.answers, r.media_url, r.explanation_html, r.position, r.page_id])));
      ok(JSON.stringify(afterSig) === JSON.stringify(otherSig), 'other DPOC questions (2021 Q75, 2022.1 Q61, 2025.1 Q21) unchanged');
      const cAfter = await counts(ids);
      ok(cAfter.attempts === cBefore.attempts && cAfter.reviews === cBefore.reviews,
        'answer history and Revisão rows of the two questions unchanged', JSON.stringify(cAfter));
      report.history = cAfter;
      report.after = before.map(({ q, r }) => ({ q: `${q.edition} Q${q.number}`, id: r.id, explanation_md5: md5(q.explanation_html) }));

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
