#!/usr/bin/env node
'use strict';
/**
 * Annulled Revalida 2024.2 Q37 and 2022.2 Q61 — Karina's revised versions (e-mail 1a26d465fa8913c6, 13/12/2026 02:40Z,
 * thread 1a2610761e9f7009, Parte 1 answers 3 SIM and 4 NÃO: "utilize integralmente os conteúdos revisados que estou
 * encaminhando, sem realizar alterações adicionais por conta própria"). Replaces the heading-only script of 11/12
 * (apply-titulo-analise-alternativas-anuladas-2026-12-11.js), which never ran on production.
 *
 *   node scripts/apply-anuladas-q37-q61-karina-2026-12-13.js --db <url> [--apply]   # local / rehearsal
 *   node scripts/apply-anuladas-q37-q61-karina-2026-12-13.js --prod [--apply]        # production
 * Without --apply everything runs and is rolled back. Input: parsed/previa-etapa3-ajustes/karina-13-12/delivery.json
 * (build_delivery.py — her text word for word).
 *
 * Written, in the SAME records (found by natural key: page slug + official edition/number, never by id):
 *   - explanation_html of both (comment, analysis of the alternatives, PEGA REVALIDA, Resumo-chave);
 *   - Q37's title line only: " · Anulada" added, the platform's annulled mark (Q61 already has it).
 * Proven unchanged: statement text (= her file), alternatives (= her file), the internal key, feedbacks, image, page,
 * position, page status, exam link and its annulment, answers, Revisão rows and holds, topic links, Meu Plano links.
 * Each question has a single record on the platform (checked), so every copy stays coherent. No DDL.
 * Rollback: parsed/previa-etapa3-ajustes/karina-13-12/rollback-<db>.sql, written once from the rows before the change.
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
// The delivery lives in the main checkout's parsed/ folder (not in git); EVIDENCE_DIR overrides.
const D = process.env.EVIDENCE_DIR || path.resolve(ROOT, '..', '..', 'medhelpspace', 'parsed', 'previa-etapa3-ajustes', 'karina-13-12');
const delivery = JSON.parse(fs.readFileSync(path.join(D, 'delivery.json'), 'utf8'));
const SLUG = { '2024.2/37': 'trauma-atendimento-inicial-e-vias-aereas', '2022.2/61': 'transtorno-alimentares' };

const text = (h) => String(h ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const paras = (h) => [...String(h).matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => text(m[1]));
const h3 = (h) => (String(h).match(/^<h3>[\s\S]*?<\/h3>/) || [null])[0];
const sqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;
const checks = [];
const ok = (cond, label, detail) => { checks.push({ ok: !!cond, label, detail: detail ?? null }); if (!cond) throw new Error(`CHECK FAILED: ${label}${detail ? ` — ${detail}` : ''}`); };
class Rollback extends Error {}

(async () => {
  ok(delivery.questions.length === 2, 'delivery holds the two questions');
  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const report = { db: DBNAME, apply: APPLY, at: new Date().toISOString(), checks, records: [] };
  try {
    await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '3s'`;
      await tx`set local statement_timeout = '20s'`;
      const snap = async (id) => (await tx`
        select q.id, q.page_id, q.position, q.question, q.answers, q.media_url, q.explanation_html, q.exam_question_id,
               p.slug, p.status, e.annulled, e.edition, e.number,
               (select coalesce(json_agg(a order by a.id), '[]') from (select id, user_id, is_correct, created_at from quiz_attempts where question_id = q.id) a) attempts,
               (select coalesce(json_agg(r order by r.id), '[]') from review_schedule r where r.item_type = 'quiz_question' and r.item_id = q.id) reviews,
               (select coalesce(json_agg(l order by l.topic_id), '[]') from topic_question_links l where l.question_id = q.id) topic_links
          from quiz_questions q join pages p on p.id = q.page_id join exam_questions e on e.id = q.exam_question_id
         where q.id = ${id}`)[0];
      const holds = async (ids) => {
        // Revisão holds of annulled questions (schema-patch-anuladas-contabilizacao.sql; absent before it is applied)
        const [{ r }] = await tx`select to_regclass('public.review_schedule_annulment_holds') is not null r`;
        if (!r) return null;
        return tx`select h.* from review_schedule_annulment_holds h join quiz_questions q on q.exam_question_id = h.exam_question_id
           where q.id = any(${ids}) order by h.schedule_id`;
      };

      const found = [];
      for (const q of delivery.questions) {
        const label = `${q.edition} Q${q.number}`;
        const slug = SLUG[`${q.edition}/${q.number}`];
        const rows = await tx`select q.id from quiz_questions q join pages p on p.id = q.page_id
            join exam_questions e on e.id = q.exam_question_id
           where p.slug = ${slug} and e.edition = ${q.edition} and e.number = ${q.number}`;
        ok(rows.length === 1, `${label}: one record on "${slug}"`, `found ${rows.length}`);
        const [{ n }] = await tx`select count(*)::int n from quiz_questions q join exam_questions e on e.id = q.exam_question_id
           where e.edition = ${q.edition} and e.number = ${q.number}`;
        ok(n === 1, `${label}: a single copy on the platform (all copies coherent)`, String(n));
        const before = await snap(rows[0].id);
        ok(before.annulled === true, `${label}: annulled by Inep (kept)`);
        ok(JSON.stringify(paras(before.question)) === JSON.stringify(q.stem_paragraphs), `${label}: statement in her file = published statement`);
        ok(JSON.stringify(before.answers.map((a) => text(a.text))) === JSON.stringify(q.options), `${label}: alternatives in her file = published`);
        found.push({ q, label, slug, before });
      }

      // Rollback file from the rows as they are now — written once per database, never overwritten by a re-run.
      const rb = path.join(D, `rollback-${DBNAME}.sql`);
      const already = found.every((f) => f.before.explanation_html === f.q.explanation_html && h3(f.before.question) === f.q.title_h3);
      if (!already && !fs.existsSync(rb)) {
        fs.writeFileSync(rb, `-- Restores annulled 2024.2 Q37 and 2022.2 Q61 as they were before Karina's 13/12/2026 versions (${DBNAME}, by natural key).\nbegin;\n` +
          found.map((f) => `update quiz_questions set question = ${sqlStr(f.before.question)}, explanation_html = ${sqlStr(f.before.explanation_html)}\n` +
            ` where id = (select q.id from quiz_questions q join pages p on p.id = q.page_id join exam_questions e on e.id = q.exam_question_id\n` +
            `             where p.slug = ${sqlStr(f.slug)} and e.edition = ${sqlStr(f.q.edition)} and e.number = ${f.q.number});`).join('\n') + '\ncommit;\n');
      }
      const ids = found.map((f) => f.before.id);
      const holdsBefore = await holds(ids);

      for (const f of found) {
        const oldTitle = h3(f.before.question);
        ok(oldTitle && f.before.question.split(oldTitle).length === 2, `${f.label}: title line found once`);
        const question = f.before.question.replace(oldTitle, f.q.title_h3);
        const upd = await tx`update quiz_questions set question = ${question}, explanation_html = ${f.q.explanation_html}
           where id = ${f.before.id} returning id`;
        ok(upd.length === 1, `${f.label}: replaced in the same record (one row)`);
        const a = await snap(f.before.id);
        ok(a.explanation_html === f.q.explanation_html, `${f.label}: comment = her revised version`);
        ok(h3(a.question) === f.q.title_h3 && a.question.slice(f.q.title_h3.length) === f.before.question.slice(oldTitle.length),
          `${f.label}: title "${text(f.q.title_h3)}", statement text unchanged`);
        for (const k of ['answers', 'media_url', 'page_id', 'position', 'exam_question_id', 'slug', 'status', 'annulled', 'attempts', 'reviews', 'topic_links']) {
          ok(JSON.stringify(a[k]) === JSON.stringify(f.before[k]), `${f.label}: ${k} unchanged`);
        }
        const hx = a.explanation_html;
        for (const hd of ['Comentário:', 'Análise das alternativas:', 'PEGA REVALIDA:', 'Resumo-chave:']) {
          ok(hx.split(`<h4>${hd}</h4>`).length === 2, `${f.label}: "${hd}" once`);
        }
        ok(!/refer[êe]ncias?\s+bibliogr/i.test(hx), `${f.label}: no bibliographic references published`);
        ok(!/alternativas incorretas/i.test(hx), `${f.label}: heading "Análise das alternativas" (not "incorretas")`);
        report.records.push({ question: f.label, page: f.slug, record: Number(f.before.id), attempts: a.attempts.length,
          reviews: a.reviews.length, explanation_length_before: f.before.explanation_html.length, explanation_length_after: hx.length });
      }
      ok(JSON.stringify(await holds(ids)) === JSON.stringify(holdsBefore), 'Revisão holds of the two questions unchanged');
      if (!APPLY) throw new Rollback();
    });
    console.log(`${checks.length} checks passed — APPLIED on ${DBNAME}`);
  } catch (e) {
    if (e instanceof Rollback) console.log(`${checks.length} checks passed — DRY RUN on ${DBNAME}, rolled back`);
    else { console.error(e.message); process.exitCode = 1; }
  } finally {
    report.result = process.exitCode ? 'failed' : APPLY ? 'applied' : 'dry-run';
    fs.writeFileSync(path.join(D, `report-${DBNAME}${APPLY ? '' : '-dry'}.json`), JSON.stringify(report, null, 1));
    await sql.end();
  }
})();
