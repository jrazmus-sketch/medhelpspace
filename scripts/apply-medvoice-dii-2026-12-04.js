#!/usr/bin/env node
'use strict';
/**
 * MedVoice — "Doenças Inflamatórias Intestinais" (Gastroenterologia), the one lesson HELD by
 * apply-medvoice-gihn-2026-12-03.js: its first recording had a sentence that is not in the script. Karina sent the
 * corrected recording on 04/12/2026 (13h48 BRT, "substitua a versão antiga pela definitiva em produção").
 * ONE transaction; the lesson is found by page + title (ids differ between databases).
 *
 *   node scripts/apply-medvoice-dii-2026-12-04.js --db <url> [--apply] [--report <file>]
 *   node scripts/apply-medvoice-dii-2026-12-04.js --prod [--apply] [--report <file>]
 * Without --apply everything runs and is rolled back. Inputs (gitignored): parsed/medvoice-gihn-2026-12-03/delivery.json
 * (the definitive script, unchanged) and dii-v3/audio-url.json (the corrected recording on Bunny under
 * MedVoice-Audio/v3/gastroenterologia/ — a new folder, so the superseded v2 file is never served from cache).
 *
 * Same rules as the batch: UPDATED IN PLACE (same id, title, page, position); the previous version goes to
 * lessons_bk_medvoice_dii_20261204; nothing else is touched. Rollback: scripts/rollback-medvoice-dii-2026-12-04.sql.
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
const TAG = 'medvoice_dii_20261204';
const PAGE = 'gastroenterologia-medvoice', TITLE = 'Doenças Inflamatórias Intestinais';
const SLUGS = ['gastroenterologia-medvoice', 'hematologia-medvoice', 'infectologia-medvoice', 'nefrologia-medvoice'];
const NEW = /\/MedVoice-Audio\/(v2|v3)\/(gastroenterologia|hematologia|infectologia|nefrologia)\//;

(async () => {
  const dir = path.join(ROOT, 'parsed', 'medvoice-gihn-2026-12-03');
  const l = JSON.parse(fs.readFileSync(path.join(dir, 'delivery.json'), 'utf8')).lessons.filter((x) => x.page === PAGE && x.title === TITLE);
  const audio = JSON.parse(fs.readFileSync(path.join(dir, 'dii-v3', 'audio-url.json'), 'utf8'));
  if (l.length !== 1) throw new Error('the definitive script of the lesson is not in delivery.json exactly once');
  if (audio.cdn_status !== 200 || audio.cdn_bytes !== audio.bytes || !audio.audio_url.includes('/MedVoice-Audio/v3/gastroenterologia/')) throw new Error('corrected recording not verified on the CDN');
  const script = l[0];

  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const out = { database: PROD ? 'production' : URL.replace(/.*@/, ''), applied: APPLY };
  try {
    await sql.begin(async (tx) => {
      const one = async (q) => (await q)[0];
      const pages = await tx`select id, slug, status from pages where slug = any(${SLUGS})`;
      if (pages.length !== SLUGS.length || pages.some((p) => p.status !== 'publish')) throw new Error('the four MedVoice pages are not all published');
      const pageIds = pages.map((p) => p.id);
      const all = () => tx`select l.id, p.slug page, l.position, l.title, l.body_html, l.audio_url, l.audio_duration_seconds dur, l.audio_unavailable from lessons l join pages p on p.id = l.page_id where l.page_id = any(${pageIds}) order by p.slug, l.position`;
      const before = await all();
      const cur = before.filter((x) => x.page === PAGE && x.title === TITLE);
      if (cur.length !== 1) throw new Error(`lesson found ${cur.length} times - nothing changed`);
      const c = cur[0];
      if (c.audio_url === audio.audio_url) throw new Error('already applied here - nothing changed');
      if (NEW.test(c.audio_url || '')) throw new Error('the lesson already plays a recording of this delivery - nothing changed');
      if (before.length !== 23) throw new Error(`${before.length} lessons on the four pages, expected 23 - nothing changed`);
      const others = before.filter((x) => String(x.id) !== String(c.id));
      if (others.some((x) => !NEW.test(x.audio_url || ''))) throw new Error('the other 22 lessons are not all on the definitive version - run the batch first');

      const md5 = async (q) => (await one(q)).h;
      const rest = () => md5(tx`select md5(coalesce(string_agg(l.id || '|' || l.page_id || '|' || l.position || '|' || l.title || '|' || md5(l.body_html) || '|' || coalesce(l.audio_url, '') || '|' || coalesce(l.audio_duration_seconds::text, '') || '|' || l.updated_at, '~' order by l.id), '')) h
        from lessons l where l.id <> ${c.id}`);
      const history = () => one(tx`select
        (select count(*)::int from lesson_completions) completions, (select md5(coalesce(string_agg(lc.user_id || '|' || lc.lesson_id || '|' || lc.completed_at, '~' order by lc.user_id, lc.lesson_id), '')) from lesson_completions lc) completions_h,
        (select count(*)::int from lesson_progress) progress, (select md5(coalesce(string_agg(lp.user_id || '|' || lp.lesson_id || '|' || lp.position_seconds || '|' || lp.updated_at, '~' order by lp.user_id, lp.lesson_id), '')) from lesson_progress lp) progress_h`);
      const links = () => md5(tx`select md5(coalesce(string_agg(c.id || '|' || c.topic_id || '|' || c.resource_type || '|' || coalesce(c.page_id::text, '') || '|' || coalesce(c.question_filter::text, '') || '|' || coalesce(c.flashcard_group_id::text, ''), '~' order by c.id), '')) h from topic_content c`);
      const restBefore = await rest(), historyBefore = await history(), linksBefore = await links();

      await tx.unsafe(`create table if not exists lessons_bk_${TAG} as select l.* from lessons l where l.id = ${Number(c.id)}`);
      await tx.unsafe(`alter table lessons_bk_${TAG} enable row level security`);
      await tx.unsafe(`revoke all on lessons_bk_${TAG} from public, anon, authenticated`);

      await tx`update lessons set body_html = ${script.body_html}, audio_url = ${audio.audio_url}, audio_added_at = now(), audio_duration_seconds = ${audio.duration_seconds} where id = ${c.id}`;
      out.updated = [{ page: PAGE, title: TITLE, lesson_id: String(c.id), audio_before: c.audio_url, audio_url: audio.audio_url, duration_before: c.dur, duration_seconds: audio.duration_seconds }];

      const checks = [];
      const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail: String(detail) }); };
      const after = await all();
      const a = after.find((x) => String(x.id) === String(c.id));
      check('Doenças Inflamatórias Intestinais: roteiro definitivo', a && a.body_html === script.body_html, a ? 'idêntico ao entregue' : 'aula não encontrada');
      check('Doenças Inflamatórias Intestinais: gravação corrigida (pasta v3), com a duração medida', a && a.audio_url === audio.audio_url && a.dur === audio.duration_seconds && !a.audio_unavailable, `${audio.duration_seconds} s`);
      check('Mesma aula: identificador, título, página e posição', a && a.title === c.title && a.page === c.page && a.position === c.position, `aula ${c.id}`);
      const stale = after.filter((x) => !NEW.test(x.audio_url || ''));
      check('As 23 aulas das quatro especialidades tocam a gravação definitiva; nenhuma versão anterior publicada', after.length === 23 && stale.length === 0, stale.map((x) => x.title).join(', ') || '23 de 23');
      check('Nenhuma aula duplicada', new Set(after.map((x) => `${x.page}|${x.title}`)).size === after.length, 'títulos únicos em cada página');
      check('Meu Plano: nenhum vínculo criado, alterado ou removido', (await links()) === linksBefore, 'vínculos idênticos');
      const dead = await tx`select t.slug from topic_content tc join topics t on t.id = tc.topic_id
        left join study_plan_medvoice_lessons v on v.lesson_id = (tc.question_filter->>'lesson_id')::bigint
        where tc.resource_type = 'medvoice' and tc.page_id = any(${pageIds}) and (v.lesson_id is null or not v.has_audio or v.duration_seconds is null)`;
      check('Meu Plano: todo vínculo de MedVoice das quatro especialidades abre aula publicada, com gravação e duração', dead.length === 0, dead.map((d) => d.slug).join(', ') || 'todos conferem');
      const h = await history();
      check('Histórico dos alunos (aulas concluídas e ponto de escuta) sem nenhuma alteração', JSON.stringify(h) === JSON.stringify(historyBefore), `${h.completions} conclusões, ${h.progress} pontos de escuta`);
      check('Todas as outras aulas sem nenhuma alteração', (await rest()) === restBefore, 'idênticas');
      out.checks = checks;
      if (checks.some((x) => !x.ok)) throw new Error('CHECK FAILED: ' + checks.filter((x) => !x.ok).map((x) => `${x.name} (${x.detail})`).join(' | '));
      if (!APPLY) { out.rolled_back = true; throw Object.assign(new Error('rollback'), { rehearsal: true }); }
    });
  } catch (e) {
    if (!e.rehearsal) { await sql.end(); console.error('FAILED - nothing changed:', e.message); process.exit(1); }
  }
  if (APPLY && local) await sql`notify pgrst, 'reload schema'`;
  await sql.end();
  const report = arg('--report', null);
  if (report) fs.writeFileSync(report, JSON.stringify(out, null, 1));
  console.log(`${out.database}: ${APPLY ? 'APPLIED' : 'rehearsed and rolled back'} — ${out.updated.length} lesson updated in place`);
  for (const x of out.checks) console.log(`  ${x.ok ? 'OK  ' : 'FAIL'} ${x.name} (${x.detail})`);
})().catch((e) => { console.error(e); process.exit(1); });
