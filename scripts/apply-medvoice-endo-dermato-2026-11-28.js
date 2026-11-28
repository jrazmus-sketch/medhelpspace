#!/usr/bin/env node
'use strict';
/**
 * MedVoice — Karina's definitive scripts and recordings of Endocrinologia and Dermatologia (her e-mails of 28/11/2026,
 * 15h25 and 16h43 BRT). ONE transaction; lessons are found by page + CURRENT title (ids differ between databases);
 * nothing is deleted or created.
 *
 *   node scripts/apply-medvoice-endo-dermato-2026-11-28.js --db <url> [--apply] [--report <file>]
 *   node scripts/apply-medvoice-endo-dermato-2026-11-28.js --prod [--apply] [--report <file>]
 * Without --apply everything runs and is rolled back. Inputs (gitignored, her content):
 * parsed/medvoice-endo-dermato-2026-11-28/delivery.json and audio-urls.json (recordings already on Bunny under
 * MedVoice-Audio/v2/{endocrinologia,dermatologia} — a new folder, so no cached old file is played).
 *
 * Rules:
 *   • all 12 lessons are UPDATED IN PLACE (same id, page, position): text, recording and its length change;
 *   • FOUR lessons were published under a title that was not their subject, and Meu Plano opened them by the title's
 *     topic. She approved the correction: the lesson keeps its id and history, gets the title of its subject, and its
 *     Meu Plano link moves to the right topic (RENAME below). "Doenças das Adrenais" and "Neoplasias em Dermatologia"
 *     end without a MedVoice lesson (her order: no lesson is created for them);
 *   • the old versions stay in lessons_bk_medvoice_endo_dermato_20261128 and topic_content_bk_medvoice_endo_dermato_20261128;
 *   • the MedVoice of every other specialty is not touched.
 * Rollback: scripts/rollback-medvoice-endo-dermato-2026-11-28.sql.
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
const TAG = 'medvoice_endo_dermato_20261128';
const PAGES = { 'endocrinologia-medvoice': 6, 'dermatologia-medvoice': 6 }; // page → lessons it has today
const HELD = { 'endocrinologia-medvoice': [], 'dermatologia-medvoice': [] };
// page|CURRENT title → the title of the lesson's real subject + the topic (specialty, name) Meu Plano must open it by
const RENAME = {
  'endocrinologia-medvoice|Doenças Das Adrenais': { title: 'Hiperparatiroidismo Primário', spec: 'endocrinologia', topic: 'Doencas das Paratireoides' },
  'dermatologia-medvoice|Farmacodermias': { title: 'Esporotricose', spec: 'dermatologia', topic: 'Micoses' },
  'dermatologia-medvoice|Micoses': { title: 'Farmacodermias', spec: 'dermatologia', topic: 'Farmacodermias' },
  'dermatologia-medvoice|Neoplasias Em Dermatologia': { title: 'Melanoma', spec: 'dermatologia', topic: 'Melanoma' },
};
const SLUGS = Object.keys(PAGES);
const EXPECT_LESSONS = SLUGS.reduce((n, p) => n + PAGES[p], 0);
const EXPECT_DELIVERED = EXPECT_LESSONS - SLUGS.reduce((n, p) => n + HELD[p].length, 0);
const V2 = /\/MedVoice-Audio\/v2\/(endocrinologia|dermatologia)\//;
const key = (page, title) => `${page}|${title}`;

(async () => {
  const dir = path.join(ROOT, 'parsed', 'medvoice-endo-dermato-2026-11-28');
  const delivery = JSON.parse(fs.readFileSync(path.join(dir, 'delivery.json'), 'utf8'));
  const urls = new Map(JSON.parse(fs.readFileSync(path.join(dir, 'audio-urls.json'), 'utf8')).map((a) => [`${a.page}|${a.stem}`, a]));
  const lessons = delivery.lessons.filter((l) => SLUGS.includes(l.page) && !HELD[l.page].includes(l.title)).map((l) => ({ ...l, audio: urls.get(`${l.page}|${l.stem}`) }));
  if (lessons.length !== EXPECT_DELIVERED || lessons.some((l) => l.new || !l.audio || l.audio.cdn_status !== 200 || l.audio.cdn_bytes !== l.audio_bytes || !l.audio.audio_url.includes(`/MedVoice-Audio/v2/${l.spec}/`))) {
    throw new Error(`expected ${EXPECT_DELIVERED} lessons of ${SLUGS.join(' + ')}, each with its recording verified on the CDN`);
  }

  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const out = { database: PROD ? 'production' : URL.replace(/.*@/, ''), applied: APPLY };
  try {
    await sql.begin(async (tx) => {
      const one = async (q) => (await q)[0];
      const pages = await tx`select id, slug, status from pages where slug = any(${SLUGS})`;
      if (pages.length !== SLUGS.length || pages.some((p) => p.status !== 'publish')) throw new Error(`${SLUGS.join(' + ')} not found published`);
      const pageIds = pages.map((p) => p.id);

      // ── guards ────────────────────────────────────────────────────────────────────────────────────────────
      const before = await tx`select l.id, p.slug page, l.position, l.title, l.body_html, l.audio_url, l.audio_duration_seconds dur from lessons l join pages p on p.id = l.page_id where l.page_id = any(${pageIds}) order by p.slug, l.position`;
      if (before.some((l) => V2.test(l.audio_url || ''))) throw new Error('this delivery is already applied here (a lesson plays a v2 recording) - nothing changed');
      for (const p of SLUGS) { const n = before.filter((l) => l.page === p).length; if (n !== PAGES[p]) throw new Error(`${p} has ${n} lessons, expected ${PAGES[p]} - nothing changed`); }
      const find = (pg, title) => before.filter((l) => l.page === pg && l.title === title);
      for (const l of lessons) if (find(l.page, l.title).length !== 1) throw new Error(`lesson "${l.title}" found ${find(l.page, l.title).length} times`);
      const heldIds = [];
      for (const p of SLUGS) for (const t of HELD[p]) { if (find(p, t).length !== 1) throw new Error(`held lesson "${t}" not found exactly once`); heldIds.push(find(p, t)[0].id); }
      const targets = new Set(lessons.map((l) => String(find(l.page, l.title)[0].id)));
      if (heldIds.some((id) => targets.has(String(id)))) throw new Error('a held lesson is also in the delivery');
      if (targets.size !== EXPECT_DELIVERED) throw new Error('the delivery does not cover the lessons one to one');

      const ren = new Map(); // lesson id → { title, topicId, link }
      for (const [k, r] of Object.entries(RENAME)) {
        const [pg, old] = k.split('|'); const cur = find(pg, old)[0];
        if (!cur) throw new Error(`lesson to rename not found: ${k}`);
        const tp = await tx`select t.id from topics t join specialties s on s.id = t.specialty_id where s.slug = ${r.spec} and t.name = ${r.topic}`;
        if (tp.length !== 1) throw new Error(`topic ${r.spec} › ${r.topic} found ${tp.length} times`);
        const link = await tx`select c.id, c.topic_id from topic_content c where c.resource_type = 'medvoice' and (c.question_filter->>'lesson_id')::bigint = ${cur.id}`;
        if (link.length !== 1) throw new Error(`lesson ${k} has ${link.length} Meu Plano links, expected 1`);
        ren.set(String(cur.id), { old, title: r.title, topicId: tp[0].id, topicName: r.topic, link: link[0] });
      }
      if (ren.size !== 4) throw new Error('expected 4 lessons to rename');
      const md5 = async (q) => (await one(q)).h;
      const others = () => md5(tx`select md5(coalesce(string_agg(l.id || '|' || l.page_id || '|' || l.position || '|' || l.title || '|' || md5(l.body_html) || '|' || coalesce(l.audio_url, '') || '|' || coalesce(l.audio_duration_seconds::text, ''), '~' order by l.id), '')) h
        from lessons l where l.page_id <> all(${pageIds})`);
      const held = () => md5(tx`select md5(coalesce(string_agg(l.id || '|' || l.position || '|' || l.title || '|' || md5(l.body_html) || '|' || coalesce(l.audio_url, '') || '|' || coalesce(l.audio_duration_seconds::text, '') || '|' || l.updated_at, '~' order by l.id), '')) h
        from lessons l where l.id = any(${heldIds})`);
      const history = () => one(tx`select
        (select count(*)::int from lesson_completions) completions, (select md5(coalesce(string_agg(lc.user_id || '|' || lc.lesson_id || '|' || lc.completed_at, '~' order by lc.user_id, lc.lesson_id), '')) from lesson_completions lc) completions_h,
        (select count(*)::int from lesson_progress) progress, (select md5(coalesce(string_agg(lp.user_id || '|' || lp.lesson_id || '|' || lp.position_seconds || '|' || lp.updated_at, '~' order by lp.user_id, lp.lesson_id), '')) from lesson_progress lp) progress_h`);
      const links = () => md5(tx`select md5(coalesce(string_agg(c.id || '|' || c.topic_id || '|' || c.resource_type || '|' || coalesce(c.page_id::text, '') || '|' || coalesce(c.question_filter::text, '') || '|' || coalesce(c.flashcard_group_id::text, ''), '~' order by c.id), '')) h from topic_content c where c.id <> all(${[...ren.values()].map((r) => r.link.id)})`);
      const linksCount = (await one(tx`select count(*)::int n from topic_content`)).n;
      const othersBefore = await others(), heldBefore = await held(), historyBefore = await history(), linksBefore = await links();

      // ── backup (once: a re-run keeps the ORIGINAL state) ─────────────────────────────────────────────────
      await tx.unsafe(`create table if not exists lessons_bk_${TAG} as select l.* from lessons l join pages p on p.id = l.page_id where p.slug in (${SLUGS.map((x) => `'${x}'`).join(', ')})`);
      await tx.unsafe(`create table if not exists topic_content_bk_${TAG} as select c.* from topic_content c where c.id in (${[...ren.values()].map((r) => r.link.id).join(', ')})`);
      await tx.unsafe(`alter table topic_content_bk_${TAG} enable row level security`);
      await tx.unsafe(`revoke all on topic_content_bk_${TAG} from public, anon, authenticated`);
      await tx.unsafe(`alter table lessons_bk_${TAG} enable row level security`);
      await tx.unsafe(`revoke all on lessons_bk_${TAG} from public, anon, authenticated`);

      // ── the delivered lessons, in place ─────────────────────────────────────────────────────────────────────────
      out.updated = [];
      for (const l of lessons) {
        const cur = find(l.page, l.title)[0];
        await tx`update lessons set body_html = ${l.body_html}, audio_url = ${l.audio.audio_url}, audio_added_at = now(), audio_duration_seconds = ${l.duration_seconds} where id = ${cur.id}`;
        const r = ren.get(String(cur.id));
        if (r) {
          await tx`update lessons set title = ${r.title} where id = ${cur.id}`;
          await tx`update topic_content set topic_id = ${r.topicId} where id = ${r.link.id}`;
        }
        out.updated.push({ page: l.page, title: r ? r.title : l.title, title_before: l.title, topic_after: r ? r.topicName : null, lesson_id: String(cur.id), script: l.script, audio_before: cur.audio_url, audio_url: l.audio.audio_url, duration_before: cur.dur, duration_seconds: l.duration_seconds });
      }

      // ── checks ───────────────────────────────────────────────────────────────────────────────────────────
      const checks = [];
      const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail: String(detail) }); };
      const after = await tx`select l.id, p.slug page, l.position, l.title, l.body_html, l.audio_url, l.audio_duration_seconds dur, l.audio_unavailable from lessons l join pages p on p.id = l.page_id where l.page_id = any(${pageIds}) order by p.slug, l.position`;
      const byId = new Map(after.map((l) => [String(l.id), l]));
      const delivered = lessons.map((l) => ({ l, row: byId.get(String(find(l.page, l.title)[0].id)) }));
      for (const p of SLUGS) {
        const d = delivered.filter((x) => x.l.page === p);
        check(`${p}: as ${d.length} aulas entregues têm exatamente o roteiro entregue`, d.every((x) => x.row && x.row.body_html === x.l.body_html), `${d.filter((x) => x.row && x.row.body_html === x.l.body_html).length} de ${d.length}`);
        check(`${p}: as ${d.length} aulas tocam a gravação nova (pasta v2), com a duração medida`, d.every((x) => x.row && x.row.audio_url === x.l.audio.audio_url && x.row.dur === x.l.duration_seconds && !x.row.audio_unavailable), `${d.length} aulas`);
      }
      const isHeld = (l) => heldIds.some((id) => String(id) === String(l.id));
      const stale = after.filter((l) => { if (isHeld(l)) return false; const b0 = before.find((x) => String(x.id) === String(l.id)); return !V2.test(l.audio_url || '') || !b0 || b0.body_html === l.body_html || b0.audio_url === l.audio_url; });
      check('Nenhuma aula entregue continua com roteiro ou gravação da versão anterior', stale.length === 0, stale.map((l) => l.title).join(', ') || 'nenhuma');
      check(heldIds.length ? `Aulas não entregues por completo sem nenhuma alteração (${SLUGS.flatMap((p) => HELD[p]).join('; ')})` : 'Nenhuma aula das duas especialidades ficou de fora', (await held()) === heldBefore, heldIds.length ? `${heldIds.length} aulas idênticas` : `${EXPECT_LESSONS} de ${EXPECT_LESSONS} substituídas`);
      const unavailable = after.filter((l) => l.audio_unavailable);
      check('Nenhuma aula das duas especialidades marcada como "áudio indisponível"', unavailable.length === 0, unavailable.map((l) => l.title).join(', ') || 'nenhuma');
      const kept = before.every((b0) => { const a0 = after.find((x) => String(x.id) === String(b0.id)); const r0 = ren.get(String(b0.id)); return a0 && a0.page === b0.page && a0.title === (r0 ? r0.title : b0.title) && a0.position === b0.position; });
      check(`Nenhuma aula criada ou apagada: as ${EXPECT_LESSONS} aulas mantêm identificador e posição; 8 mantêm o título e 4 recebem o título do seu assunto`, kept && after.length === EXPECT_LESSONS, `${before.length} → ${after.length} aulas`);
      check('Nenhuma aula duplicada', new Set(after.map((l) => key(l.page, l.title))).size === after.length, 'títulos únicos em cada página');
      const moved = await tx`select c.id, c.topic_id, (c.question_filter->>'lesson_id')::bigint lesson_id, l.title from topic_content c join lessons l on l.id = (c.question_filter->>'lesson_id')::bigint where c.id = any(${[...ren.values()].map((r) => r.link.id)})`;
      check('Os quatro títulos corrigidos e cada aula aberta pelo tema do seu assunto', moved.length === 4 && moved.every((m) => { const r = ren.get(String(m.lesson_id)); return r && m.title === r.title && String(m.topic_id) === String(r.topicId); }), [...ren.values()].map((r) => `${r.old} → ${r.title} (tema ${r.topicName})`).join('; '));
      const names = after.map((l) => l.title);
      check('Nenhuma aula com os títulos antigos "Doenças Das Adrenais" ou "Neoplasias Em Dermatologia"', !names.includes('Doenças Das Adrenais') && !names.includes('Neoplasias Em Dermatologia') && names.filter((n) => n === 'Farmacodermias').length === 1 && !names.includes('Micoses'), names.join(', '));
      const orphan = await tx`select t.name, count(c.id)::int n from topics t left join topic_content c on c.topic_id = t.id and c.resource_type = 'medvoice' where t.name in ('Doenças das Adrenais', 'Neoplasias em Dermatologia') group by 1`;
      check('Temas Doenças das Adrenais e Neoplasias em Dermatologia sem MedVoice', orphan.length === 2 && orphan.every((o) => o.n === 0), orphan.map((o) => `${o.name}: ${o.n}`).join('; '));
      check('Meu Plano: nenhum outro vínculo criado, alterado ou removido', (await links()) === linksBefore && (await one(tx`select count(*)::int n from topic_content`)).n === linksCount, 'demais vínculos idênticos');
      const dead = await tx`select t.slug from topic_content c join topics t on t.id = c.topic_id
        left join study_plan_medvoice_lessons v on v.lesson_id = (c.question_filter->>'lesson_id')::bigint
        where c.resource_type = 'medvoice' and c.page_id = any(${pageIds}) and (v.lesson_id is null or not v.has_audio or v.duration_seconds is null)`;
      check('Meu Plano: todo vínculo de MedVoice das duas especialidades abre aula publicada, com gravação e duração', dead.length === 0, dead.map((d) => d.slug).join(', ') || 'todos conferem');
      const h = await history();
      check('Histórico dos alunos (aulas concluídas e ponto de escuta) sem nenhuma alteração', JSON.stringify(h) === JSON.stringify(historyBefore), `${h.completions} conclusões, ${h.progress} pontos de escuta`);
      check('MedVoice das demais especialidades e todas as outras aulas sem nenhuma alteração', (await others()) === othersBefore, 'todas as aulas fora de Endocrinologia e Dermatologia');
      out.checks = checks;
      out.totals = { before: before.length, after: after.length, updated: out.updated.length };
      if (checks.some((c) => !c.ok)) throw new Error('CHECK FAILED: ' + checks.filter((c) => !c.ok).map((c) => `${c.name} (${c.detail})`).join(' | '));
      if (!APPLY) { out.rolled_back = true; throw Object.assign(new Error('rollback'), { rehearsal: true }); }
    });
  } catch (e) {
    if (!e.rehearsal) { await sql.end(); console.error('FAILED - nothing changed:', e.message); process.exit(1); }
  }
  if (APPLY && local) await sql`notify pgrst, 'reload schema'`;
  await sql.end();
  const report = arg('--report', null);
  if (report) fs.writeFileSync(report, JSON.stringify(out, null, 1));
  console.log(`${out.database}: ${APPLY ? 'APPLIED' : 'rehearsed and rolled back'} — ${out.updated.length} lessons updated in place`);
  for (const c of out.checks) console.log(`  ${c.ok ? 'OK  ' : 'FAIL'} ${c.name} (${c.detail})`);
})().catch((e) => { console.error(e); process.exit(1); });
