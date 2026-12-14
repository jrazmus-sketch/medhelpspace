#!/usr/bin/env node
// Revalida 2026.2 (Karina 2026-12-12, e-mail "Envio das 100 questões auditadas do Revalida 2026.2"): the six topics of
// her classification matrix that do not exist in the registry, each with its Questões section (published, card on the
// specialty hub) and its Meu Plano link (topic_content 'quiz'). Nothing else: no Resumo, Flashcards, AudioCards or
// MedVoice link (she asked that those resources stay unchanged). The questions themselves come in through Importação I1.
//
// --db must be a database on this machine (the local Supabase or the copy of production), or --prod.
// Production: authorized by Karina 2026-12-14 (e-mail 1a2722580e4116ef, items 2 and 4), --prod --apply --confirmo-producao
// only; it reads DATABASE_URL from the main checkout's app/.env.local. A rolled-back rehearsal is refused on production
// (rule of 29/11: rehearse on the copy only).
//
//   node scripts/importacao-2026-2/criar-temas-2026-2.js --db postgresql://postgres:postgres@127.0.0.1:56322/postgres [--apply]
//   node scripts/importacao-2026-2/criar-temas-2026-2.js --db … --rollback
//   node scripts/importacao-2026-2/criar-temas-2026-2.js --prod --apply --confirmo-producao
//
// Without --apply it runs inside a transaction and rolls back (a rehearsal: allowed on this machine only, like the rest).
'use strict';
const path = require('path');
const postgres = require(process.env.PG_MOD || path.join(__dirname, '..', '..', 'node_modules', 'postgres'));

const TAG = 'rv20262_temas';
const NOTE = 'Revalida 2026.2 (Karina 12/12/2026)';
const NEW_TOPICS = [
  { name: 'Epiglotite Aguda', slug: 'epiglotite-aguda', spec: 'pediatria', questions: ['2026.2 Q2'] },
  { name: 'Trauma na Gestante', slug: 'trauma-na-gestante', spec: 'obstetricia', questions: ['2026.2 Q3'] },
  { name: 'Transtornos da Personalidade', slug: 'transtornos-da-personalidade', spec: 'psiquiatria', questions: ['2026.2 Q28'] },
  { name: 'Sopros Cardíacos na Infância', slug: 'sopros-cardiacos-na-infancia', spec: 'pediatria', questions: ['2026.2 Q30'] },
  { name: 'Uso de Substâncias Psicoativas e Redução de Danos', slug: 'uso-de-substancias-psicoativas-e-reducao-de-danos', spec: 'psiquiatria', questions: ['2026.2 Q71'] },
  { name: 'Coqueluche', slug: 'coqueluche', spec: 'pediatria', questions: ['2026.2 Q92'] },
];

const args = process.argv.slice(2);
const arg = (k) => { const i = args.indexOf(k); return i === -1 ? null : args[i + 1]; };
const apply = args.includes('--apply');
const rollback = args.includes('--rollback');
const prod = args.includes('--prod');
let db = arg('--db');
if (prod) {
  if (db) { console.error('--prod and --db are exclusive'); process.exit(2); }
  if (!args.includes('--confirmo-producao')) { console.error('--prod needs --confirmo-producao'); process.exit(2); }
  if (!apply && !rollback) { console.error('refused: no rolled-back rehearsal on production (rehearse on the copy)'); process.exit(2); }
  const env = require('fs').readFileSync('C:/Users/jrazm/claudebuilds/medhelpspace/app/.env.local', 'utf8');
  const m = env.match(/^DATABASE_URL=(.*)$/m);
  db = m ? m[1].trim().replace(/^"|"$/g, '') : null;
  if (!db || /127\.0\.0\.1|localhost/.test(db)) { console.error('production DATABASE_URL not found'); process.exit(2); }
} else {
  if (!db) { console.error('--db is required'); process.exit(2); }
  if (!/@(127\.0\.0\.1|localhost):(55322|56322)\//.test(db)) { console.error('refused: test environment only (local Supabase 55322 or the copy 56322)'); process.exit(2); }
}

(async () => {
  const sql = postgres(db, { max: 1, onnotice: () => {} });
  const one = async (q) => { const r = await q; if (r.length !== 1) throw new Error(`expected one row, got ${r.length}`); return r[0]; };
  const out = { mode: rollback ? 'rollback' : apply ? 'apply' : 'rehearsal (rolled back)', created: [], checks: [] };
  const check = (name, ok, detail) => { out.checks.push({ name, ok: !!ok, detail }); if (!ok) throw new Error(`check failed: ${name} (${detail})`); };
  try {
    await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '3s'`;
      if (rollback) {
        const bk = await tx`select to_regclass(${`public.topics_bk_${TAG}`}) t`;
        if (!bk[0].t) throw new Error('no backup: nothing to roll back');
        const slugs = NEW_TOPICS.map((t) => t.slug);
        const topics = await tx`select id, source_page_id from topics where slug = any(${slugs}) and id not in (select id from ${tx(`topics_bk_${TAG}`)})`;
        const used = await tx`select count(*)::int n from exam_questions where topic_id = any(${topics.map((t) => t.id)})`;
        if (used[0].n) throw new Error(`refused: ${used[0].n} official question(s) already point to these topics; remove the questions first`);
        const pages = topics.map((t) => t.source_page_id);
        const inPages = await tx`select count(*)::int n from quiz_questions where page_id = any(${pages})`;
        if (inPages[0].n) throw new Error(`refused: the sections hold ${inPages[0].n} question(s)`);
        await tx`delete from topic_content where topic_id = any(${topics.map((t) => t.id)})`;
        await tx`delete from nav_items where target_page_id = any(${pages})`;
        await tx`delete from topics where id = any(${topics.map((t) => t.id)})`;
        await tx`delete from pages where id = any(${pages}) and id not in (select id from ${tx(`pages_bk_${TAG}`)})`;
        out.removed = topics.map((t) => String(t.id));
        return;
      }

      const before = {
        topics: (await one(tx`select count(*)::int n from topics`)).n,
        links: (await one(tx`select count(*)::int n from topic_content`)).n,
        others: await one(tx`select md5(coalesce(string_agg(c.id || '|' || c.topic_id || '|' || c.resource_type || '|' || coalesce(c.page_id::text, ''), '~' order by c.id), '')) h from topic_content c`),
      };
      for (const nt of NEW_TOPICS) {
        const dupe = await tx`select id, name from topics where slug = ${nt.slug} or lower(name) = lower(${nt.name})`;
        if (dupe.length) throw new Error(`topic ${nt.name} already exists (${dupe[0].id})`);
        const page = await tx`select id from pages where slug = ${nt.slug}`;
        if (page.length) throw new Error(`a page with slug ${nt.slug} already exists (${page[0].id})`);
      }
      // backups (once)
      const bk = async (name, q) => {
        await tx.unsafe(`create table if not exists ${name}_bk_${TAG} as ${q}`);
        await tx.unsafe(`alter table ${name}_bk_${TAG} enable row level security`);
        await tx.unsafe(`revoke all on ${name}_bk_${TAG} from public, anon, authenticated`);
      };
      await bk('topics', 'select id, name, slug, specialty_id, source_page_id, incidence_count, exam_cycle_source, is_pinned, notes, created_at, updated_at from topics');
      await bk('pages', 'select id, slug, title, type, status, parent_id, specialty_id, view from pages');
      await bk('nav_items', 'select * from nav_items');
      await bk('topic_content', 'select * from topic_content');

      for (const nt of NEW_TOPICS) {
        const spec = await one(tx`select id, name from specialties where slug = ${nt.spec}`);
        const hub = await one(tx`select id from pages where slug = ${`${nt.spec}-quiz`} and status = 'publish'`);
        const parent = await tx`select p.parent_id from pages p where p.type = 'h5p-quiz' and p.view = 'quiz' and p.status = 'publish' and p.specialty_id = ${spec.id}
            and p.track_id is null and p.content_module_id is null and p.parent_id is not null group by 1 order by count(*) desc, 1 limit 1`;
        const id = (await one(tx`select max(id) + 1 id from pages`)).id;
        await tx`insert into pages (id, slug, title, type, status, parent_id, specialty_id, view, track_id, content_module_id, notes, wp_created_at, wp_modified_at)
                 values (${id}, ${nt.slug}, ${nt.name}, 'h5p-quiz', 'publish', ${parent.length ? parent[0].parent_id : null}, ${spec.id}, 'quiz', null, null, ${`${NOTE}: ${spec.name} › ${nt.name}`}, now(), now())`;
        await tx`insert into nav_items (source_page_id, target_page_id, position, label, layout)
                 values (${hub.id}, ${id}, (select coalesce(max(position), 0) + 1 from nav_items where source_page_id = ${hub.id}), ${nt.name}, 'cards')`;
        const t = await one(tx`insert into topics (name, slug, specialty_id, source_page_id, exam_cycle_source, notes)
            values (${nt.name}, ${nt.slug}, ${spec.id}, ${id}, '2020-2026.1', ${`${NOTE}: ${nt.questions.join(', ')}. Somente Questões.`}) returning id`);
        await tx`insert into topic_content (topic_id, resource_type, page_id, note) values (${t.id}, 'quiz', ${id}, ${NOTE})`;
        out.created.push({ topic: nt.name, specialty: spec.name, topic_id: String(t.id), section_page_id: String(id), hub: `${nt.spec}-quiz` });
      }

      const after = {
        topics: (await one(tx`select count(*)::int n from topics`)).n,
        links: (await one(tx`select count(*)::int n from topic_content`)).n,
        others: await one(tx`select md5(coalesce(string_agg(c.id || '|' || c.topic_id || '|' || c.resource_type || '|' || coalesce(c.page_id::text, ''), '~' order by c.id), '')) h from topic_content c where c.id in (select id from ${tx(`topic_content_bk_${TAG}`)})`),
      };
      check('6 temas novos, nenhum já existente', after.topics === before.topics + 6, `${before.topics} → ${after.topics}`);
      check('Um vínculo de Questões por tema novo e nenhum outro vínculo alterado', after.links === before.links + 6 && after.others.h === before.others.h, `${before.links} → ${after.links}`);
      const incid = await tx`select name, incidence_count from topics where slug = any(${NEW_TOPICS.map((t) => t.slug)})`;
      check('Incidência dos temas novos começa em 0 (as questões entram pela importação)', incid.every((t) => t.incidence_count === 0), incid.map((t) => `${t.name}: ${t.incidence_count}`).join('; '));
      if (!apply) throw Object.assign(new Error('rehearsal'), { rehearsal: true });
    });
  } catch (e) {
    if (!e.rehearsal) { console.error(e.message); console.log(JSON.stringify(out, null, 2)); await sql.end(); process.exit(1); }
  }
  console.log(JSON.stringify(out, null, 2));
  await sql.end();
})();
