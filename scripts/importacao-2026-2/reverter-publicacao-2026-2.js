#!/usr/bin/env node
// Reversal of the Revalida 2026.2 publication (Karina 2026-12-14, e-mail 1a2722580e4116ef: "procedimento de reversão
// testado"). One transaction:
//   1. the copies of the 2026.2 questions go through archive_or_delete_quiz_questions (the only way a question leaves:
//      an answered one is ARCHIVED with its answers, an unanswered one is deleted);
//   2. the 2026.2 registrations (exam_questions) that no archived copy still points to are deleted (their secondary
//      topics and annulment holds cascade); incidence and tiers are recomputed by the existing triggers;
//   3. the six topics of 2026.2 are removed with their hub card and Questões link (kept if anything else points to
//      them); their section pages stay as DRAFTS, because the import log points to them.
// The import log (content_imports, content_import_pages) and the page versions are history and stay. The figures
// already on the CDN stay (unreferenced). The code and the schema patches are rolled back separately (see the record).
//
//   node scripts/importacao-2026-2/reverter-publicacao-2026-2.js --db postgresql://postgres:postgres@127.0.0.1:56322/postgres [--apply]
//   node scripts/importacao-2026-2/reverter-publicacao-2026-2.js --prod --apply --confirmo-producao
// Without --apply it rolls back at the end (copy only: no rehearsal on production, rule of 29/11).
'use strict';
const path = require('path');
const postgres = require(process.env.PG_MOD || path.join(__dirname, '..', '..', 'node_modules', 'postgres'));

const SLUGS = ['epiglotite-aguda', 'trauma-na-gestante', 'transtornos-da-personalidade', 'sopros-cardiacos-na-infancia',
  'uso-de-substancias-psicoativas-e-reducao-de-danos', 'coqueluche'];
const args = process.argv.slice(2);
const arg = (k) => { const i = args.indexOf(k); return i === -1 ? null : args[i + 1]; };
const apply = args.includes('--apply');
const prod = args.includes('--prod');
let db = arg('--db');
if (prod) {
  if (db) { console.error('--prod and --db are exclusive'); process.exit(2); }
  if (!args.includes('--confirmo-producao') || !apply) { console.error('production: --apply --confirmo-producao only'); process.exit(2); }
  const env = require('fs').readFileSync('C:/Users/jrazm/claudebuilds/medhelpspace/app/.env.local', 'utf8');
  const m = env.match(/^DATABASE_URL=(.*)$/m);
  db = m ? m[1].trim().replace(/^"|"$/g, '') : null;
  if (!db || /127\.0\.0\.1|localhost/.test(db)) { console.error('production DATABASE_URL not found'); process.exit(2); }
} else if (!db || !/@(127\.0\.0\.1|localhost):(55322|56322)\//.test(db)) { console.error('--db must be the local Supabase or the copy (or --prod)'); process.exit(2); }

(async () => {
  const sql = postgres(db, { max: 1, onnotice: () => {}, prepare: !prod });
  const out = { mode: apply ? 'apply' : 'rehearsal (rolled back)' };
  try {
    await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '3s'`;
      const exams = await tx`select id from exam_questions where edition = '2026.2'`;
      const examIds = exams.map((e) => e.id);
      const copies = await tx`select id from quiz_questions where exam_question_id = any(${examIds})`;
      const res = copies.length ? await tx`select out_question_id, out_result from archive_or_delete_quiz_questions(${copies.map((c) => c.id)}::bigint[])` : [];
      out.copies = copies.length;
      out.results = res.reduce((a, r) => ({ ...a, [r.out_result]: (a[r.out_result] || 0) + 1 }), {});
      const kept = await tx`select distinct exam_question_id id from quiz_questions where exam_question_id = any(${examIds})`;
      const keptIds = new Set(kept.map((k) => String(k.id)));
      const del = examIds.filter((id) => !keptIds.has(String(id)));
      if (del.length) await tx`delete from exam_questions where id = any(${del})`;
      out.registrationsDeleted = del.length;
      out.registrationsKeptForArchivedCopies = keptIds.size;
      const topics = await tx`select id, source_page_id from topics where slug = any(${SLUGS})`;
      const tIds = topics.map((t) => t.id), pIds = topics.map((t) => t.source_page_id);
      const used = await tx`select count(*)::int n from exam_questions where topic_id = any(${tIds})`;
      const usedSec = await tx`select count(*)::int n from exam_question_secondary_topics where topic_id = any(${tIds})`;
      const inPages = await tx`select count(*)::int n from quiz_questions where page_id = any(${pIds})`;
      const otherLinks = await tx`select count(*)::int n from topic_content where topic_id = any(${tIds}) and resource_type <> 'quiz'`;
      if (used[0].n || usedSec[0].n || inPages[0].n || otherLinks[0].n) {
        out.topicsKept = { registrations: used[0].n, secondary: usedSec[0].n, sectionQuestions: inPages[0].n, otherLinks: otherLinks[0].n };
      } else if (topics.length) {
        await tx`delete from topic_content where topic_id = any(${tIds})`;
        await tx`delete from nav_items where target_page_id = any(${pIds})`;
        await tx`delete from topics where id = any(${tIds})`;
        // the import log points to the section pages (history): they stay, as drafts (hidden from students)
        await tx`update pages set status = 'draft', updated_at = now() where id = any(${pIds})`;
        out.topicsRemoved = topics.length;
      }
      out.officialAfter = (await tx`select count(*)::int n from exam_questions`)[0].n;
      if (!apply) throw Object.assign(new Error('rehearsal'), { rehearsal: true });
    });
  } catch (e) {
    if (!e.rehearsal) { console.error(e.message); console.log(JSON.stringify(out, null, 2)); await sql.end(); process.exit(1); }
  }
  console.log(JSON.stringify(out, null, 2));
  await sql.end();
})();
