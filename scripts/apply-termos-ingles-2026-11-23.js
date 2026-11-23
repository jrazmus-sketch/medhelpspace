#!/usr/bin/env node
'use strict';
/**
 * Termos em inglês → português (Karina's e-mail of 23/11/2026, 17h35 BRT): her 210 selected terms, reviewed occurrence
 * by occurrence. This script only WRITES what parsed/reorganizacao/sync/ingles/edits.json holds (gitignored, built by
 * decide.py + build_edits.py from a read-only export of production): one entry per database field, with the exact text
 * the field had (`old`) and the text it gets (`new`).
 *
 *   node scripts/apply-termos-ingles-2026-11-23.js --db <url> [--lenient] [--apply]
 *   node scripts/apply-termos-ingles-2026-11-23.js --prod [--apply]
 * Without --apply everything runs and is rolled back. ONE transaction.
 *
 * Rules:
 *  - a field is rewritten ONLY when it still holds exactly the text the review was made on; any difference aborts the
 *    whole run (with --lenient, for a local database whose content differs from production, that field is skipped);
 *  - only quiz_questions.question / .answers[i].text / .answers[i].feedback / .explanation_html and lessons.body_html are
 *    written, plus the mirror of the Simulado 100Q comment in simulado_questions (the free funnel reads that copy);
 *  - official statements and alternatives (Questões Revalida, Pegada INEP), MedVoice, AudioCards, Flashcards and
 *    MemoreCards are never in edits.json;
 *  - answers keep their number, order and `correct` flags (checked against the backup inside the transaction).
 * Backup: quiz_questions_bk_ingles_20261123, lessons_bk_ingles_20261123, simulado_questions_bk_ingles_20261123.
 * Rollback: scripts/rollback-termos-ingles-2026-11-23.sql. Refuses to run twice (the backup tables exist).
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const postgres = require(path.join(ROOT, 'node_modules', 'postgres'));

const has = (k) => process.argv.includes(k);
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
let URL = arg('--db', null);
if (has('--prod')) {
  for (const line of fs.readFileSync(path.join(ROOT, 'app', '.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^DATABASE_URL=(.*)$/); if (m) URL = m[1].trim().replace(/^["']|["']$/g, '');
  }
}
if (!URL) { console.error('use --db <url> or --prod'); process.exit(2); }
const APPLY = has('--apply');
const LENIENT = has('--lenient');
if (LENIENT && has('--prod')) { console.error('--lenient is not allowed on production'); process.exit(2); }
const TAG = 'ingles_20261123';
const MIRROR = { from: 'biópsia core para arquitetura', to: 'biópsia por agulha grossa para arquitetura' };

(async () => {
  const edits = JSON.parse(fs.readFileSync(path.join(ROOT, 'parsed', 'reorganizacao', 'sync', 'ingles', 'edits.json'), 'utf8'));
  const qEdits = edits.filter((e) => e.ref[0] === 'quiz_questions');
  const lEdits = edits.filter((e) => e.ref[0] === 'lessons');
  if (qEdits.length + lEdits.length !== edits.length) throw new Error('unexpected table in edits.json');
  for (const e of edits) {
    const f = e.ref[2];
    const ok = e.ref[0] === 'lessons' ? f === 'body_html'
      : (f === 'question' || f === 'explanation_html' || (f === 'answers' && Number.isInteger(e.ref[3]) && (e.ref[4] === 'text' || e.ref[4] === 'feedback')));
    if (!ok || e.old === e.new || typeof e.old !== 'string' || typeof e.new !== 'string') throw new Error(`bad edit ${JSON.stringify(e.ref)}`);
  }
  const qIds = [...new Set(qEdits.map((e) => String(e.ref[1])))];
  const lIds = [...new Set(lEdits.map((e) => String(e.ref[1])))];

  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const checks = [];
  const check = (name, ok, detail = '') => { checks.push({ name, ok }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };
  let done = 0; const skipped = [];
  try {
    await sql.begin(async (tx) => {
      const [{ n: bk }] = await tx`select count(*)::int n from information_schema.tables where table_schema = 'public' and table_name in ${tx([`quiz_questions_bk_${TAG}`, `lessons_bk_${TAG}`, `simulado_questions_bk_${TAG}`])}`;
      if (bk) throw new Error('the backup tables already exist: this publication was already applied on this database');

      // AudioCard transcripts are generated from the Flashcards and must never be written here.
      const [{ n: ac }] = await tx`select count(*)::int n from lessons l join pages p on p.id = l.page_id join tracks t on t.id = p.track_id where l.id = any(${lIds}::bigint[]) and t.slug in ('audiocards', 'medvoice', 'flashcards')`;
      check('no MedVoice / AudioCards / Flashcards lesson is in the list', ac === 0, `${ac}`);

      await tx.unsafe(`create table public.quiz_questions_bk_${TAG} as select id, question, answers, explanation_html from public.quiz_questions where id = any($1::bigint[])`, [qIds]);
      await tx.unsafe(`create table public.lessons_bk_${TAG} as select id, body_html from public.lessons where id = any($1::bigint[])`, [lIds]);
      await tx.unsafe(`create table public.simulado_questions_bk_${TAG} as select * from public.simulado_questions where set_version = 2 and (comentario like $1 or distratores like $1 or conceito_chave like $1)`, [`%${MIRROR.from}%`]);
      for (const t of [`quiz_questions_bk_${TAG}`, `lessons_bk_${TAG}`, `simulado_questions_bk_${TAG}`]) {
        await tx.unsafe(`alter table public.${t} enable row level security`);
        await tx.unsafe(`revoke all on public.${t} from anon, authenticated`);
      }

      // ---- lessons
      for (const e of lEdits) {
        const r = await tx`update lessons set body_html = ${e.new} where id = ${e.ref[1]} and body_html = ${e.old} returning id`;
        if (r.length === 1) done++; else if (LENIENT) skipped.push(e.ref); else throw new Error(`lesson ${e.ref[1]}: the text is not the reviewed one`);
      }
      // ---- questions (several fields of the same row: one row at a time, answers rebuilt from the current value)
      const byQ = new Map();
      for (const e of qEdits) { const k = String(e.ref[1]); if (!byQ.has(k)) byQ.set(k, []); byQ.get(k).push(e); }
      let mirrorExpected = 0;
      for (const [id, list] of byQ) {
        const [row] = await tx`select id, page_id, question, answers, explanation_html from quiz_questions where id = ${id} for update`;
        const bad = (e) => { if (LENIENT) { skipped.push(e.ref); return true; } throw new Error(`question ${id} ${e.ref.slice(2).join('.')}: the text is not the reviewed one`); };
        if (!row) { list.forEach(bad); continue; }
        let { question, explanation_html: expl } = row;
        const answers = JSON.parse(JSON.stringify(row.answers));
        let changed = false;
        for (const e of list) {
          const f = e.ref[2];
          if (f === 'question') { if (question !== e.old) { bad(e); continue; } question = e.new; }
          else if (f === 'explanation_html') {
            if (expl !== e.old) { bad(e); continue; }
            if (e.old.includes(MIRROR.from)) mirrorExpected++;
            expl = e.new;
          } else {
            const a = answers[e.ref[3]];
            if (!a || (a[e.ref[4]] || '') !== e.old) { bad(e); continue; }
            a[e.ref[4]] = e.new;
          }
          changed = true; done++;
        }
        if (changed) await tx`update quiz_questions set question = ${question}, answers = ${tx.json(answers)}, explanation_html = ${expl} where id = ${id}`;
      }
      // ---- mirror of the Simulado 100Q (free funnel copy)
      let mirrored = 0;
      if (mirrorExpected) {
        for (const col of ['comentario', 'distratores', 'conceito_chave']) {
          const r = await tx.unsafe(`update public.simulado_questions set ${col} = replace(${col}, $1, $2) where set_version = 2 and ${col} like $3 returning id`, [MIRROR.from, MIRROR.to, `%${MIRROR.from}%`]);
          mirrored += r.length;
        }
      }
      check('Simulado 100Q: the free-funnel copy got the same change', mirrored === mirrorExpected, `${mirrored} of ${mirrorExpected}`);

      // ---- checks
      check(LENIENT ? 'fields written (lenient: the others differ from production on this database)' : 'every field of the list was written', LENIENT ? done > 0 : done === edits.length, `${done} of ${edits.length}, skipped ${skipped.length}`);
      const [{ n: qChanged }] = await tx.unsafe(`select count(*)::int n from public.quiz_questions q join public.quiz_questions_bk_${TAG} b on b.id = q.id where (q.question, q.answers::text, q.explanation_html) is distinct from (b.question, b.answers::text, b.explanation_html)`);
      const [{ n: lChanged }] = await tx.unsafe(`select count(*)::int n from public.lessons l join public.lessons_bk_${TAG} b on b.id = l.id where l.body_html is distinct from b.body_html`);
      check('rows changed = rows of the list', LENIENT ? (qChanged <= qIds.length && lChanged <= lIds.length) : (qChanged === qIds.length && lChanged === lIds.length), `questions ${qChanged}/${qIds.length}, lessons ${lChanged}/${lIds.length}`);
      const [{ n: gab }] = await tx.unsafe(`
        select count(*)::int n from public.quiz_questions q join public.quiz_questions_bk_${TAG} b on b.id = q.id
        where jsonb_array_length(q.answers) <> jsonb_array_length(b.answers)
           or (select jsonb_agg(a->'correct') from jsonb_array_elements(q.answers) a) is distinct from (select jsonb_agg(a->'correct') from jsonb_array_elements(b.answers) a)
           or (select jsonb_agg(a - 'text' - 'feedback') from jsonb_array_elements(q.answers) a) is distinct from (select jsonb_agg(a - 'text' - 'feedback') from jsonb_array_elements(b.answers) a)`);
      check('answers: same number, order, correct flags and other keys', gab === 0, `${gab} different`);
      // keeps only the real tags (and any stray '<' of the text, e.g. "< 1,5"), so a term in the text never counts as structure
      const strip = `regexp_replace(%s, '[^<]*(</?[a-zA-Z][^<>]*>|<)?', '\\1', 'g')`;
      const [{ n: tagsQ }] = await tx.unsafe(`select count(*)::int n from public.quiz_questions q join public.quiz_questions_bk_${TAG} b on b.id = q.id where ${strip.replace('%s', 'q.question')} is distinct from ${strip.replace('%s', 'b.question')} or ${strip.replace('%s', 'q.explanation_html')} is distinct from ${strip.replace('%s', 'b.explanation_html')} or ${strip.replace('%s', 'q.answers::text')} is distinct from ${strip.replace('%s', 'b.answers::text')}`);
      const [{ n: tagsL }] = await tx.unsafe(`select count(*)::int n from public.lessons l join public.lessons_bk_${TAG} b on b.id = l.id where ${strip.replace('%s', 'l.body_html')} is distinct from ${strip.replace('%s', 'b.body_html')}`);
      check('HTML structure (tags) identical before and after', tagsQ === 0 && tagsL === 0, `questions ${tagsQ}, lessons ${tagsL}`);
      const [{ n: guard }] = await tx.unsafe(`select count(*)::int n from public.lessons l join public.lessons_bk_${TAG} b on b.id = l.id join public.pages p on p.id = l.page_id where p.track_id is not null`);
      check('no lesson of a track (MedVoice/AudioCards/Flashcards) was written', guard === 0, `${guard}`);

      if (checks.some((c) => !c.ok)) throw new Error('a check failed');
      if (!APPLY) throw new Error('__dry_run__');
    });
    console.log(`\nAPPLIED: ${done} fields.`);
  } catch (e) {
    if (e.message === '__dry_run__') console.log(`\nDRY RUN (rolled back): ${done} fields would be written${skipped.length ? `, ${skipped.length} skipped` : ''}.`);
    else { console.error(`\nABORTED, nothing written: ${e.message}`); process.exitCode = 1; }
  } finally { await sql.end(); }
})();
