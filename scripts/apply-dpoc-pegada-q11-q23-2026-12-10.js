#!/usr/bin/env node
'use strict';
/**
 * DPOC — two Pegada INEP questions aligned with GOLD 2027 (Karina's e-mail of 10/12/2026, 15h54 BRT,
 * "Publicação das duas questões revisadas da Pegada INEP — DPOC GOLD 2027"). Her file replaces, IN PLACE, the
 * Comentário and Conceito-chave (quiz_questions.explanation_html) and the "Por que as outras estão erradas?" texts
 * (answers[].feedback of the wrong alternatives) of:
 *   Simulado 16 Q11 (SES-GO | Questão original 36 | 2024)   — page pegada-inep-16, position 11, key B
 *   Simulado 25 Q23 (UNESP | Questão original 48 | 2023)    — page pegada-inep-25, position 23, key C
 *
 *   node scripts/apply-dpoc-pegada-q11-q23-2026-12-10.js --db <url> [--apply] [--report f.json]   # local / rehearsal
 *   node scripts/apply-dpoc-pegada-q11-q23-2026-12-10.js --prod [--apply] [--report f.json]        # production
 * Without --apply everything runs and is rolled back. Input: parsed/dpoc-pegada-q11-q23-2026-12-10/delivery.json
 * (build_delivery.py, her text word for word).
 *
 * Rows are found by natural key (simulado page slug + position, confirmed by the source line), never by id. Written:
 * explanation_html, and inside answers only the `feedback` of the wrong alternatives — every alternative's text and
 * `correct` flag, the statement, image, page and position are proven unchanged. Every other quiz_questions row
 * (Simulado 6 Q1 HCPA 2022 and Simulado 22 Q5 HCPA 2021 named explicitly) keeps the same signature. Answer, run,
 * Revisão, flag, completion and plan rows of the two questions/pages are proven unchanged. No DDL.
 * Rollback: parsed/dpoc-pegada-q11-q23-2026-12-10/rollback-<db>.sql, written from the rows as they were before.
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

const D = path.join(ROOT, 'parsed', 'dpoc-pegada-q11-q23-2026-12-10');
const delivery = JSON.parse(fs.readFileSync(path.join(D, 'delivery.json'), 'utf8'));
const TARGETS = delivery.questions.map((q) => `Simulado ${q.simulado} Q${q.position}`);
// Karina: these two DPOC questions of the Pegada INEP stay exactly as they are.
const CONTROLS = [['pegada-inep-6', 1, 'HCPA', '2022'], ['pegada-inep-22', 5, 'HCPA', '2021']];
const LETTERS = 'ABCDE';

const md5 = (s) => crypto.createHash('md5').update(String(s ?? '')).digest('hex');
const text = (h) => String(h ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const paras = (h) => [...String(h).matchAll(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => text(m[2]));
const sqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;
const sig = (r) => md5(JSON.stringify([r.question, r.answers, r.media_url, r.explanation_html, r.position, r.page_id,
  r.exam_question_id, r.archived_at]));
// Statement = the <p> after the "Questão N" heading and the source line.
const stemOf = (h) => paras(String(h).replace(/<h3>[\s\S]*?<\/h3>/, '').replace(/<p class="quiz-source">[\s\S]*?<\/p>/, ''));
const sourceOf = (h) => text((String(h).match(/<p class="quiz-source">([\s\S]*?)<\/p>/) || [])[1]);

const checks = [];
const ok = (cond, label, detail) => { checks.push({ ok: !!cond, label, detail: detail ?? null }); if (!cond) throw new Error(`CHECK FAILED: ${label}${detail ? ` — ${detail}` : ''}`); };

// History rows: count + content hash, so "unchanged" means byte-identical, not just the same number.
const HISTORY = [
  ['quiz_attempts', 'question_id'], ['simulado_review_flags', 'question_id'], ['topic_question_links', 'question_id'],
  ['review_schedule', 'item_id', "item_type = 'quiz_question'"],
  ['quiz_attempts', 'page_id', null, 'page'], ['quiz_runs', 'page_id', null, 'page'],
  ['lesson_completions', 'page_id', null, 'page'], ['study_plan_simulado_pages', 'page_id', null, 'page'],
  ['medhelp60_simulado_results', 'page_id', null, 'page'],
];

(async () => {
  if (delivery.questions.length !== 2) throw new Error('delivery.json must hold the two questions');
  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const report = { db: DBNAME, apply: APPLY, at: new Date().toISOString(), targets: TARGETS, checks };
  try {
    await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '3s'`;
      await tx`set local statement_timeout = '20s'`;
      const find = async (slug, position) => tx`
        select q.id, q.page_id, q.position, q.question, q.answers, q.media_url, q.explanation_html, q.exam_question_id,
               q.archived_at, p.slug, p.title, p.view, p.status
          from quiz_questions q join pages p on p.id = q.page_id
         where p.slug = ${slug} and q.position = ${position}`;
      const history = async (qids, pids) => {
        const out = {};
        for (const [table, col, where, kind] of HISTORY) {
          const ids = kind === 'page' ? pids : qids;
          const [r] = await tx.unsafe(
            `select count(*)::int n, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) h
               from ${table} t where ${col} = any($1::bigint[])${where ? ` and ${where}` : ''}`, [ids]);
          out[`${table}.${col}`] = r;
        }
        return out;
      };
      const othersSig = async (ids) => (await tx`
        select count(*)::int n, md5(string_agg(md5(row(q.*)::text), '' order by q.id)) h
          from quiz_questions q where q.id <> all(${ids})`)[0];
      const pageShape = async (pid) => (await tx`
        select count(*)::int n, array_agg(position order by position) pos from quiz_questions where page_id = ${pid}`)[0];

      // Before: exactly one record each, on the published Pegada INEP simulado, matching her file.
      const before = [];
      for (const q of delivery.questions) {
        const tag = `Simulado ${q.simulado} Q${q.position}`;
        const rows = await find(q.slug, q.position);
        ok(rows.length === 1, `${tag}: exactly one record (${q.slug}, position ${q.position})`, `found ${rows.length}`);
        const r = rows[0];
        ok(r.view === 'simulados' && r.status === 'publish' && r.title === `Simulado ${q.simulado}` && !r.archived_at,
          `${tag}: on the published Pegada INEP page "${r.title}"`, `${r.slug}/${r.view}/${r.status}`);
        ok(sourceOf(r.question) === q.source, `${tag}: source line = her file`, sourceOf(r.question));
        ok(JSON.stringify(stemOf(r.question)) === JSON.stringify(q.stem_paragraphs), `${tag}: statement in her file = published statement`);
        ok(JSON.stringify(r.answers.map((a) => text(a.text))) === JSON.stringify(q.options), `${tag}: alternatives = published`);
        const key = LETTERS[r.answers.findIndex((a) => a.correct)];
        ok(key === q.correct_letter && r.answers.filter((a) => a.correct).length === 1,
          `${tag}: answer key ${key} = her file (${q.correct_letter})`);
        const wrong = r.answers.map((a, i) => (a.correct ? null : LETTERS[i])).filter(Boolean);
        ok(JSON.stringify(wrong) === JSON.stringify(Object.keys(q.feedback).sort()), `${tag}: her file explains every wrong alternative`, wrong.join(','));
        before.push({ q, r, tag, shape: await pageShape(r.page_id) });
      }
      const ids = before.map((b) => b.r.id);
      const pids = before.map((b) => b.r.page_id);
      const controls = [];
      for (const [slug, pos, inst, year] of CONTROLS) {
        const rows = await find(slug, pos);
        ok(rows.length === 1 && sourceOf(rows[0].question).startsWith(inst) && sourceOf(rows[0].question).endsWith(year),
          `${slug} Q${pos} (${inst} ${year}): one record, must stay untouched`, rows[0] && sourceOf(rows[0].question));
        controls.push(rows[0]);
      }
      const ctrlBefore = controls.map(sig);
      const othersBefore = await othersSig(ids);
      const hBefore = await history(ids, pids);
      report.before = before.map(({ tag, r }) => ({ q: tag, id: r.id, page_id: r.page_id, explanation_md5: md5(r.explanation_html), answers_md5: md5(JSON.stringify(r.answers)) }));

      // Rollback file from the rows as they are now (only once per database: never overwritten by a re-run).
      const newAnswers = (q, r) => r.answers.map((a, i) => (a.correct ? a : { ...a, feedback: q.feedback[LETTERS[i]] }));
      const rb = path.join(D, `rollback-${DBNAME}.sql`);
      const already = before.every(({ q, r }) => r.explanation_html === q.explanation_html &&
        JSON.stringify(r.answers) === JSON.stringify(newAnswers(q, r)));
      if (!already && !fs.existsSync(rb)) {
        fs.writeFileSync(rb, '-- Restores Comentário, Conceito-chave and the wrong-alternative feedback of Pegada INEP Simulado 16 Q11 and Simulado 25 Q23 as published before 10/12/2026 (by natural key).\nbegin;\n' +
          before.map(({ q, r }) => `update quiz_questions set explanation_html = ${sqlStr(r.explanation_html)}, answers = ${sqlStr(JSON.stringify(r.answers))}::jsonb\n  where id = (select q.id from quiz_questions q join pages p on p.id = q.page_id where p.slug = ${sqlStr(q.slug)} and q.position = ${q.position});`).join('\n') +
          '\ncommit;\n');
      }

      // The update: explanation_html + wrong-alternative feedback, same rows.
      for (const { q, r, tag } of before) {
        const upd = await tx`update quiz_questions set explanation_html = ${q.explanation_html}, answers = ${tx.json(newAnswers(q, r))}
                              where id = ${r.id} returning id`;
        ok(upd.length === 1, `${tag}: explanation replaced in the same record (id ${r.id})`);
      }

      // After.
      for (const { q, r, tag, shape } of before) {
        const [a] = await find(q.slug, q.position);
        ok(a.id === r.id, `${tag}: same identifier`);
        ok(a.explanation_html === q.explanation_html, `${tag}: Comentário + Conceito-chave = her revised version`);
        ok(JSON.stringify(paras(a.explanation_html)) === JSON.stringify([...q.doc_text.comment, q.doc_text.conceito]),
          `${tag}: every paragraph of her Comentário and Conceito-chave, in order, word for word`);
        a.answers.forEach((x, i) => {
          if (!x.correct) ok(x.feedback === q.feedback[LETTERS[i]], `${tag}: (${LETTERS[i]}) "Por que está errada" = her revised text`);
        });
        ok(JSON.stringify(a.answers.map((x) => [x.text, x.correct])) === JSON.stringify(r.answers.map((x) => [x.text, x.correct])),
          `${tag}: alternatives and answer key unchanged`);
        const ck = r.answers.find((x) => x.correct);
        ok(a.answers.find((x) => x.correct).feedback === ck.feedback, `${tag}: correct alternative untouched`);
        ok(a.question === r.question && a.media_url === r.media_url, `${tag}: statement and source line unchanged`);
        ok(a.page_id === r.page_id && a.position === r.position && a.exam_question_id === r.exam_question_id && !a.archived_at,
          `${tag}: page, position and links unchanged`);
        ok(JSON.stringify(await pageShape(r.page_id)) === JSON.stringify(shape), `${tag}: simulado still has the same ${shape.n} questions in the same positions (no duplicate)`);
        const h = a.explanation_html;
        ok((h.match(/<h4>Comentário<\/h4>/g) || []).length === 1 && (h.match(/<h4>Conceito-chave<\/h4>/g) || []).length === 1,
          `${tag}: each block once (no duplicate)`);
        const newText = text(h);
        const oldParas = paras(r.explanation_html);
        const kept = oldParas.filter((p) => newText.includes(p));
        ok(oldParas.length > 0 && kept.length === 0, `${tag}: no sentence block of the previous Comentário / Conceito-chave remains`,
          `${oldParas.length} previous, ${kept.length} kept`);
        const same = r.answers.map((x, i) => (!x.correct && x.feedback === q.feedback[LETTERS[i]] ? LETTERS[i] : null)).filter(Boolean);
        report[`unchanged_feedback_${q.slug}`] = same; // her revised text equal to the previous one, letter by letter
      }
      ok(JSON.stringify(controls.length && (await Promise.all(CONTROLS.map(([s, p]) => find(s, p)))).map(([r]) => sig(r))) === JSON.stringify(ctrlBefore),
        'Simulado 6 Q1 (HCPA 2022) and Simulado 22 Q5 (HCPA 2021) unchanged');
      const othersAfter = await othersSig(ids);
      ok(othersAfter.n === othersBefore.n && othersAfter.h === othersBefore.h, `every other question on the platform unchanged (${othersAfter.n} rows)`);
      const dup = await tx`select count(*)::int n from quiz_questions where explanation_html = any(${before.map((b) => b.q.explanation_html)})`;
      ok(dup[0].n === 2, 'the revised explanations exist exactly once each (no duplicate record)', `${dup[0].n}`);
      const hAfter = await history(ids, pids);
      ok(JSON.stringify(hAfter) === JSON.stringify(hBefore), 'answers, runs, Revisão, flags, completions and plan rows unchanged (count + content)', JSON.stringify(Object.fromEntries(Object.entries(hAfter).map(([k, v]) => [k, v.n]))));
      report.history = hAfter;
      report.after = before.map(({ q, r, tag }) => ({ q: tag, id: r.id, explanation_md5: md5(q.explanation_html) }));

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
