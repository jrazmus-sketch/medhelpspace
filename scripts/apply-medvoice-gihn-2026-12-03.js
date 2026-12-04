#!/usr/bin/env node
'use strict';
/**
 * MedVoice — Karina's definitive scripts and recordings of Gastroenterologia, Hematologia, Infectologia and Nefrologia
 * (her e-mails of 03/12/2026, 09h33 and 23h30 BRT: "Autorizo realizar agora a atualização completa dos 23 MedVoice").
 * ONE transaction; lessons are found by page + title (ids differ between databases).
 *
 *   node scripts/apply-medvoice-gihn-2026-12-03.js --db <url> [--apply] [--report <file>]
 *   node scripts/apply-medvoice-gihn-2026-12-03.js --prod [--apply] [--report <file>]
 * Without --apply everything runs and is rolled back. Inputs (gitignored, her content):
 * parsed/medvoice-gihn-2026-12-03/delivery.json and audio-urls.json (recordings already on Bunny under
 * MedVoice-Audio/v2/<specialty>/ — a new folder, so no cached old file is played).
 *
 * Rules (same as apply-medvoice-sc-cardio-2026-11-27.js):
 *   • the 23 delivered lessons are UPDATED IN PLACE (same id): lesson_completions and lesson_progress CASCADE on delete,
 *     and the Meu Plano links point at the lesson id. Title, page and position stay; text, recording and length change;
 *   • RETIRED (her item 1): the old "Toxoplasmose" of Infectologia has no new file. It is MOVED, same id, to the draft page
 *     retirados-infectologia-medvoice (never published, never deleted) — out of the students' area and out of Meu Plano
 *     (the plan reads only published MedVoice pages); its history follows it. It must have no Meu Plano link (refused otherwise);
 *   • the old versions stay in lessons_bk_medvoice_gihn_20261203 (archive, never deleted);
 *   • the MedVoice of every other specialty is not touched.
 * Rollback: scripts/rollback-medvoice-gihn-2026-12-03.sql.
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
const TAG = 'medvoice_gihn_20261203';
const PAGES = { 'gastroenterologia-medvoice': 5, 'hematologia-medvoice': 8, 'infectologia-medvoice': 8, 'nefrologia-medvoice': 3 }; // page → lessons it has today
const HELD = { 'gastroenterologia-medvoice': ['Doenças Inflamatórias Intestinais'], 'hematologia-medvoice': [], 'infectologia-medvoice': [], 'nefrologia-medvoice': [] };
const RETIRE = [{ page: 'infectologia-medvoice', title: 'Toxoplasmose' }];
const ARCHIVE = { slug: 'retirados-infectologia-medvoice', title: 'Infectologia MedVoice — aulas retiradas (não publicadas)', spec: 'infectologia',
  notes: 'Karina 03/12/2026: aula antiga de MedVoice retirada da área publicada (sem correspondência na entrega definitiva). Não publicar; não apagar.' };
const SLUGS = Object.keys(PAGES);
const EXPECT_LESSONS = SLUGS.reduce((n, p) => n + PAGES[p], 0);
const EXPECT_DELIVERED = EXPECT_LESSONS - SLUGS.reduce((n, p) => n + HELD[p].length, 0) - RETIRE.length;
const V2 = /\/MedVoice-Audio\/v2\/(gastroenterologia|hematologia|infectologia|nefrologia)\//;
const key = (page, title) => `${page}|${title}`;

(async () => {
  const dir = path.join(ROOT, 'parsed', 'medvoice-gihn-2026-12-03');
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
      const retired = [];
      for (const r of RETIRE) { const f = find(r.page, r.title); if (f.length !== 1) throw new Error(`lesson to retire "${r.title}" found ${f.length} times`); retired.push(f[0]); }
      const retiredIds = retired.map((r) => r.id);
      const retiredLinks = await tx`select c.id from topic_content c where c.resource_type = 'medvoice' and (c.question_filter->>'lesson_id')::bigint = any(${retiredIds})`;
      if (retiredLinks.length) throw new Error(`a Meu Plano link points at a lesson to retire (${retiredLinks.length}) - nothing changed`);
      if (lessons.some((l) => RETIRE.some((r) => r.page === l.page && r.title === l.title))) throw new Error('a lesson to retire is also in the delivery');
      const targets = new Set(lessons.map((l) => String(find(l.page, l.title)[0].id)));
      if (heldIds.some((id) => targets.has(String(id)))) throw new Error('a held lesson is also in the delivery');
      if (targets.size !== EXPECT_DELIVERED) throw new Error('the delivery does not cover the lessons one to one');

      const md5 = async (q) => (await one(q)).h;
      const others = () => md5(tx`select md5(coalesce(string_agg(l.id || '|' || l.page_id || '|' || l.position || '|' || l.title || '|' || md5(l.body_html) || '|' || coalesce(l.audio_url, '') || '|' || coalesce(l.audio_duration_seconds::text, ''), '~' order by l.id), '')) h
        from lessons l where l.page_id <> all(${pageIds}) and l.id <> all(${retiredIds})`);
      const held = () => md5(tx`select md5(coalesce(string_agg(l.id || '|' || l.position || '|' || l.title || '|' || md5(l.body_html) || '|' || coalesce(l.audio_url, '') || '|' || coalesce(l.audio_duration_seconds::text, '') || '|' || l.updated_at, '~' order by l.id), '')) h
        from lessons l where l.id = any(${heldIds})`);
      const history = () => one(tx`select
        (select count(*)::int from lesson_completions) completions, (select md5(coalesce(string_agg(lc.user_id || '|' || lc.lesson_id || '|' || lc.completed_at, '~' order by lc.user_id, lc.lesson_id), '')) from lesson_completions lc) completions_h,
        (select count(*)::int from lesson_progress) progress, (select md5(coalesce(string_agg(lp.user_id || '|' || lp.lesson_id || '|' || lp.position_seconds || '|' || lp.updated_at, '~' order by lp.user_id, lp.lesson_id), '')) from lesson_progress lp) progress_h`);
      const links = () => md5(tx`select md5(coalesce(string_agg(c.id || '|' || c.topic_id || '|' || c.resource_type || '|' || coalesce(c.page_id::text, '') || '|' || coalesce(c.question_filter::text, '') || '|' || coalesce(c.flashcard_group_id::text, ''), '~' order by c.id), '')) h from topic_content c`);
      const othersBefore = await others(), heldBefore = await held(), historyBefore = await history(), linksBefore = await links();

      // ── backup (once: a re-run keeps the ORIGINAL state) ─────────────────────────────────────────────────
      await tx.unsafe(`create table if not exists lessons_bk_${TAG} as select l.* from lessons l join pages p on p.id = l.page_id where p.slug in (${SLUGS.map((x) => `'${x}'`).join(', ')})`);
      await tx.unsafe(`alter table lessons_bk_${TAG} enable row level security`);
      await tx.unsafe(`revoke all on lessons_bk_${TAG} from public, anon, authenticated`);

      // ── the delivered lessons, in place ─────────────────────────────────────────────────────────────────────────
      out.updated = [];
      for (const l of lessons) {
        const cur = find(l.page, l.title)[0];
        await tx`update lessons set body_html = ${l.body_html}, audio_url = ${l.audio.audio_url}, audio_added_at = now(), audio_duration_seconds = ${l.duration_seconds} where id = ${cur.id}`;
        out.updated.push({ page: l.page, title: l.title, lesson_id: String(cur.id), script: l.script, audio_before: cur.audio_url, audio_url: l.audio.audio_url, duration_before: cur.dur, duration_seconds: l.duration_seconds });
      }

      // ── retire: move to the draft archive page, same id ───────────────────────────────────────────────────
      await tx`insert into pages (id, slug, title, type, status, parent_id, specialty_id, view, track_id, content_module_id, notes, wp_created_at, wp_modified_at)
        select (select max(id) + 1 from pages), ${ARCHIVE.slug}, ${ARCHIVE.title}, 'text-lesson', 'draft', null, (select id from specialties where slug = ${ARCHIVE.spec}),
               null, (select id from tracks where slug = 'medvoice'), null, ${ARCHIVE.notes}, now(), now()
         where not exists (select 1 from pages where slug = ${ARCHIVE.slug})`;
      const archive = await one(tx`select id, status, track_id from pages where slug = ${ARCHIVE.slug}`);
      if (!archive || archive.status !== 'draft') throw new Error('archive page missing or published - nothing changed');
      out.retired = [];
      for (const r of retired) {
        await tx`update lessons set page_id = ${archive.id}, position = (select coalesce(max(position), 0) + 1 from lessons where page_id = ${archive.id}) where id = ${r.id}`;
        out.retired.push({ page: r.page, title: r.title, lesson_id: String(r.id), moved_to: ARCHIVE.slug });
      }

      // ── checks ───────────────────────────────────────────────────────────────────────────────────────────
      const checks = [];
      const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail: String(detail) }); };
      const after = await tx`select l.id, p.slug page, l.position, l.title, l.body_html, l.audio_url, l.audio_duration_seconds dur, l.audio_unavailable from lessons l join pages p on p.id = l.page_id where l.page_id = any(${pageIds}) order by p.slug, l.position`;
      const byKey = new Map(after.map((l) => [key(l.page, l.title), l]));
      const delivered = lessons.map((l) => ({ l, row: byKey.get(key(l.page, l.title)) }));
      for (const p of SLUGS) {
        const d = delivered.filter((x) => x.l.page === p);
        check(`${p}: as ${d.length} aulas entregues têm exatamente o roteiro entregue`, d.every((x) => x.row && x.row.body_html === x.l.body_html), `${d.filter((x) => x.row && x.row.body_html === x.l.body_html).length} de ${d.length}`);
        check(`${p}: as ${d.length} aulas tocam a gravação nova (pasta v2), com a duração medida`, d.every((x) => x.row && x.row.audio_url === x.l.audio.audio_url && x.row.dur === x.l.duration_seconds && !x.row.audio_unavailable), `${d.length} aulas`);
      }
      const isHeld = (l) => heldIds.some((id) => String(id) === String(l.id));
      const moved = await tx`select l.id, l.page_id, p.slug, p.status, l.title, l.body_html, l.audio_url from lessons l join pages p on p.id = l.page_id where l.id = any(${retiredIds})`;
      check(`Aula antiga retirada da área publicada (${RETIRE.map((r) => r.title).join(', ')}): mesma aula, guardada na página não publicada ${ARCHIVE.slug}`,
        moved.length === retired.length && moved.every((m) => m.slug === ARCHIVE.slug && m.status === 'draft' && before.some((b0) => String(b0.id) === String(m.id) && b0.body_html === m.body_html)), `${moved.length} aula(s)`);
      const visible = await tx`select l.id from study_plan_medvoice_lessons v join lessons l on l.id = v.lesson_id where l.id = any(${retiredIds})`;
      check('Aula retirada fora do Meu Plano (o plano lê somente páginas publicadas) e sem nenhum vínculo', visible.length === 0, `${visible.length} visível(is)`);
      const stale = after.filter((l) => { if (isHeld(l)) return false; const b0 = before.find((x) => String(x.id) === String(l.id)); return !V2.test(l.audio_url || '') || !b0 || b0.body_html === l.body_html || b0.audio_url === l.audio_url; });
      check('Nenhuma aula entregue continua com roteiro ou gravação da versão anterior', stale.length === 0, stale.map((l) => l.title).join(', ') || 'nenhuma');
      check(heldIds.length ? `Aulas não entregues por completo sem nenhuma alteração (${SLUGS.flatMap((p) => HELD[p]).join('; ')})` : 'Todas as aulas com correspondência foram substituídas', (await held()) === heldBefore, heldIds.length ? `${heldIds.length} aulas idênticas` : `${EXPECT_DELIVERED} de ${EXPECT_DELIVERED} substituídas`);
      const unavailable = after.filter((l) => l.audio_unavailable);
      check('Nenhuma aula das quatro especialidades marcada como "áudio indisponível"', unavailable.length === 0, unavailable.map((l) => l.title).join(', ') || 'nenhuma');
      const kept = before.filter((b0) => !retiredIds.some((id) => String(id) === String(b0.id))).every((b0) => { const a0 = after.find((x) => String(x.id) === String(b0.id)); return a0 && a0.page === b0.page && a0.title === b0.title && a0.position === b0.position; });
      check(`Nenhuma aula criada ou apagada: as ${EXPECT_DELIVERED + heldIds.length} aulas mantêm identificador, título e posição`, kept && after.length === EXPECT_DELIVERED + heldIds.length, `${before.length} → ${after.length} publicadas + ${retired.length} retirada(s)`);
      check('Nenhuma aula duplicada', new Set(after.map((l) => key(l.page, l.title))).size === after.length, 'títulos únicos em cada página');
      check('Meu Plano: nenhum vínculo criado, alterado ou removido', (await links()) === linksBefore, 'vínculos idênticos');
      const dead = await tx`select t.slug from topic_content c join topics t on t.id = c.topic_id
        left join study_plan_medvoice_lessons v on v.lesson_id = (c.question_filter->>'lesson_id')::bigint
        where c.resource_type = 'medvoice' and c.page_id = any(${pageIds}) and (v.lesson_id is null or not v.has_audio or v.duration_seconds is null)`;
      check('Meu Plano: todo vínculo de MedVoice das quatro especialidades abre aula publicada, com gravação e duração', dead.length === 0, dead.map((d) => d.slug).join(', ') || 'todos conferem');
      const h = await history();
      check('Histórico dos alunos (aulas concluídas e ponto de escuta) sem nenhuma alteração', JSON.stringify(h) === JSON.stringify(historyBefore), `${h.completions} conclusões, ${h.progress} pontos de escuta`);
      check('MedVoice das demais especialidades e todas as outras aulas sem nenhuma alteração', (await others()) === othersBefore, 'todas as aulas fora de Gastroenterologia, Hematologia, Infectologia e Nefrologia');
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
  console.log(`${out.database}: ${APPLY ? 'APPLIED' : 'rehearsed and rolled back'} — ${out.updated.length} lessons updated in place, ${(out.retired || []).length} retired`);
  for (const c of out.checks) console.log(`  ${c.ok ? 'OK  ' : 'FAIL'} ${c.name} (${c.detail})`);
})().catch((e) => { console.error(e); process.exit(1); });
