#!/usr/bin/env node
'use strict';
/**
 * MedVoice — Karina's definitive scripts and recordings of Neurologia, Pneumologia, Psiquiatria and Reumatologia
 * (her e-mail of 07/12/2026, 12h14 BRT, thread 1a2511261e5e6663: full replacement, "a relação definitiva dessas quatro
 * especialidades deve ser exatamente a que estou enviando agora"; production authorized once the checks pass).
 * ONE transaction; lessons are found by page + title (ids differ between databases).
 *
 *   node scripts/apply-medvoice-npprr-2026-12-07.js --db <url> [--apply] [--report <file>]
 *   node scripts/apply-medvoice-npprr-2026-12-07.js --prod [--apply] [--report <file>]
 * Without --apply everything runs and is rolled back. Inputs (gitignored, her content):
 * parsed/medvoice-npprr-2026-12-07/delivery.json and audio-urls.json (recordings already on Bunny under
 * MedVoice-Audio/v2/<specialty>/ — a new folder, so no cached old file is played).
 *
 * Rules (same as apply-medvoice-gihn-2026-12-03.js, plus new lessons as in apply-medvoice-2026-11-18.js):
 *   • the 22 lessons with a match are UPDATED IN PLACE (same id): lesson_completions and lesson_progress CASCADE on delete,
 *     and the Meu Plano links point at the lesson id. Title and page stay; text, recording and length change;
 *   • 4 NEW lessons (Pneumologia: Crise de Asma, Derrame Parapneumônico e Empiema; Reumatologia: Artrite Reumatoide,
 *     Espondiloartrites) are created in alphabetical place (the following lessons move down one; their order is kept)
 *     and linked in Meu Plano to the topic of the same subject;
 *   • RETIRED: Reumatologia "Artrite Infecciosa" and "Osteoartrite" have no file in the delivery. They are MOVED, same id,
 *     to the draft page retirados-reumatologia-medvoice (never published, never deleted) — out of the students' area and
 *     out of Meu Plano (the plan reads only published MedVoice pages). The Meu Plano link of Artrite Infecciosa is removed
 *     (her item 1: "retire-a ... dos vínculos de programação do Meu Plano") after a copy in topic_content_bk_<TAG>;
 *     the topic's other materials are not touched;
 *   • the old versions stay in lessons_bk_<TAG> (archive, never deleted);
 *   • the MedVoice of every other specialty is not touched.
 * Rollback: scripts/rollback-medvoice-npprr-2026-12-07.sql.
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
const TAG = 'medvoice_npprr_20261207';
const NOTE = 'Karina 07/12/2026 (MedVoice Neurologia, Pneumologia, Psiquiatria e Reumatologia)';
const PAGES = { 'neurologia-medvoice': 7, 'pneumologia-medvoice': 6, 'psiquiatria-medvoice': 6, 'reumatologia-medvoice': 5 }; // lessons each page has today
const AFTER = { 'neurologia-medvoice': 7, 'pneumologia-medvoice': 8, 'psiquiatria-medvoice': 6, 'reumatologia-medvoice': 5 }; // = the delivery
const RETIRE = [{ page: 'reumatologia-medvoice', title: 'Artrite Infecciosa' }, { page: 'reumatologia-medvoice', title: 'Osteoartrite' }];
const ARCHIVE = { slug: 'retirados-reumatologia-medvoice', title: 'Reumatologia MedVoice — aulas retiradas (não publicadas)', spec: 'reumatologia',
  notes: 'Karina 07/12/2026: aulas antigas de MedVoice retiradas da área publicada (sem correspondência na entrega definitiva). Não publicar; não apagar.' };
// new lesson → Meu Plano topic (topics.name within the specialty)
const NEW_TOPIC = {
  'pneumologia-medvoice|Crise de Asma': { spec: 'pneumologia', topic: 'Asma' },
  'pneumologia-medvoice|Derrame Parapneumônico e Empiema': { spec: 'pneumologia', topic: 'Derrame Pleural' },
  'reumatologia-medvoice|Artrite Reumatoide': { spec: 'reumatologia', topic: 'Artrite Reumatoide' },
  'reumatologia-medvoice|Espondiloartrites': { spec: 'reumatologia', topic: 'Espondiloartrites' },
};
const SLUGS = Object.keys(PAGES);
const V2 = /\/MedVoice-Audio\/v2\/(neurologia|pneumologia|psiquiatria|reumatologia)\//;
const key = (page, title) => `${page}|${title}`;

(async () => {
  const dir = path.join(ROOT, 'parsed', 'medvoice-npprr-2026-12-07');
  const delivery = JSON.parse(fs.readFileSync(path.join(dir, 'delivery.json'), 'utf8'));
  const urls = new Map(JSON.parse(fs.readFileSync(path.join(dir, 'audio-urls.json'), 'utf8')).map((a) => [`${a.page}|${a.stem}`, a]));
  const lessons = delivery.lessons.filter((l) => SLUGS.includes(l.page)).map((l) => ({ ...l, audio: urls.get(`${l.page}|${l.stem}`) }));
  const EXPECT = SLUGS.reduce((n, p) => n + AFTER[p], 0);
  if (lessons.length !== EXPECT || lessons.some((l) => !l.audio || l.audio.cdn_status !== 200 || l.audio.cdn_bytes !== l.audio_bytes || !l.audio.audio_url.includes(`/MedVoice-Audio/v2/${l.spec}/`))) {
    throw new Error(`expected ${EXPECT} lessons of ${SLUGS.join(' + ')}, each with its recording verified on the CDN`);
  }
  const created = lessons.filter((l) => l.new), updated = lessons.filter((l) => !l.new);
  if (created.length !== Object.keys(NEW_TOPIC).length || created.some((l) => !NEW_TOPIC[key(l.page, l.title)])) throw new Error('new lessons differ from the planned four');

  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const out = { database: PROD ? 'production' : URL.replace(/.*@/, ''), applied: APPLY };
  try {
    await sql.begin(async (tx) => {
      const one = async (q) => (await q)[0];
      const pages = await tx`select id, slug, status from pages where slug = any(${SLUGS})`;
      if (pages.length !== SLUGS.length || pages.some((p) => p.status !== 'publish')) throw new Error(`${SLUGS.join(' + ')} not found published`);
      const pageIds = pages.map((p) => p.id);
      const pageId = new Map(pages.map((p) => [p.slug, p.id]));

      // ── guards ────────────────────────────────────────────────────────────────────────────────────────────
      const before = await tx`select l.id, p.slug page, l.position, l.title, l.body_html, l.audio_url, l.audio_duration_seconds dur from lessons l join pages p on p.id = l.page_id where l.page_id = any(${pageIds}) order by p.slug, l.position`;
      if (before.some((l) => V2.test(l.audio_url || ''))) throw new Error('this delivery is already applied here (a lesson plays a v2 recording) - nothing changed');
      for (const p of SLUGS) { const n = before.filter((l) => l.page === p).length; if (n !== PAGES[p]) throw new Error(`${p} has ${n} lessons, expected ${PAGES[p]} - nothing changed`); }
      const find = (pg, title) => before.filter((l) => l.page === pg && l.title === title);
      for (const l of updated) if (find(l.page, l.title).length !== 1) throw new Error(`lesson "${l.title}" found ${find(l.page, l.title).length} times`);
      for (const l of created) if (find(l.page, l.title).length) throw new Error(`new lesson "${l.title}" already exists`);
      const retired = [];
      for (const r of RETIRE) { const f = find(r.page, r.title); if (f.length !== 1) throw new Error(`lesson to retire "${r.title}" found ${f.length} times`); retired.push(f[0]); }
      const retiredIds = retired.map((r) => r.id);
      if (lessons.some((l) => RETIRE.some((r) => r.page === l.page && r.title === l.title))) throw new Error('a lesson to retire is also in the delivery');
      const targets = new Set(updated.map((l) => String(find(l.page, l.title)[0].id)));
      if (targets.size !== updated.length || targets.size + retired.length !== before.length) throw new Error('the delivery + retired lessons do not cover the current lessons one to one');
      const newTopics = new Map();
      for (const l of created) {
        const nt = NEW_TOPIC[key(l.page, l.title)];
        const t = await tx`select t.id, t.name from topics t join specialties s on s.id = t.specialty_id where s.slug = ${nt.spec} and t.name = ${nt.topic}`;
        if (t.length !== 1) throw new Error(`topic "${nt.topic}" (${nt.spec}) found ${t.length} times`);
        newTopics.set(key(l.page, l.title), t[0]);
      }

      const md5 = async (q) => (await one(q)).h;
      const others = () => md5(tx`select md5(coalesce(string_agg(l.id || '|' || l.page_id || '|' || l.position || '|' || l.title || '|' || md5(l.body_html) || '|' || coalesce(l.audio_url, '') || '|' || coalesce(l.audio_duration_seconds::text, ''), '~' order by l.id), '')) h
        from lessons l where l.page_id <> all(${pageIds}) and l.id <> all(${retiredIds}) and l.page_id <> coalesce((select id from pages where slug = ${ARCHIVE.slug}), -1)`);
      const history = () => one(tx`select
        (select count(*)::int from lesson_completions) completions, (select md5(coalesce(string_agg(lc.user_id || '|' || lc.lesson_id || '|' || lc.completed_at, '~' order by lc.user_id, lc.lesson_id), '')) from lesson_completions lc) completions_h,
        (select count(*)::int from lesson_progress) progress, (select md5(coalesce(string_agg(lp.user_id || '|' || lp.lesson_id || '|' || lp.position_seconds || '|' || lp.updated_at, '~' order by lp.user_id, lp.lesson_id), '')) from lesson_progress lp) progress_h`);
      const linkRow = (c) => `${c.id}|${c.topic_id}|${c.resource_type}|${c.page_id ?? ''}|${c.question_filter ? JSON.stringify(c.question_filter) : ''}|${c.flashcard_group_id ?? ''}`;
      const linksBefore = await tx`select * from topic_content order by id`;
      const retiredLinks = linksBefore.filter((c) => c.resource_type === 'medvoice' && retiredIds.some((id) => String(id) === String(c.question_filter?.lesson_id)));
      const othersBefore = await others(), historyBefore = await history();

      // ── backups (once: a re-run keeps the ORIGINAL state) ─────────────────────────────────────────────────
      await tx.unsafe(`create table if not exists lessons_bk_${TAG} as select l.* from lessons l join pages p on p.id = l.page_id where p.slug in (${SLUGS.map((x) => `'${x}'`).join(', ')})`);
      await tx.unsafe(`create table if not exists topic_content_bk_${TAG} as select c.* from topic_content c where c.id in (${retiredLinks.map((c) => Number(c.id)).join(', ') || 'null'})`);
      for (const t of [`lessons_bk_${TAG}`, `topic_content_bk_${TAG}`]) {
        await tx.unsafe(`alter table ${t} enable row level security`);
        await tx.unsafe(`revoke all on ${t} from public, anon, authenticated`);
      }

      // ── retire first: move to the draft archive page, same id; remove its Meu Plano link ─────────────────
      await tx`insert into pages (id, slug, title, type, status, parent_id, specialty_id, view, track_id, content_module_id, notes, wp_created_at, wp_modified_at)
        select (select max(id) + 1 from pages), ${ARCHIVE.slug}, ${ARCHIVE.title}, 'text-lesson', 'draft', null, (select id from specialties where slug = ${ARCHIVE.spec}),
               null, (select id from tracks where slug = 'medvoice'), null, ${ARCHIVE.notes}, now(), now()
         where not exists (select 1 from pages where slug = ${ARCHIVE.slug})`;
      const archive = await one(tx`select id, status from pages where slug = ${ARCHIVE.slug}`);
      if (!archive || archive.status !== 'draft') throw new Error('archive page missing or published - nothing changed');
      out.retired = [];
      for (const r of retired) {
        await tx`update lessons set page_id = ${archive.id}, position = (select coalesce(max(position), 0) + 1 from lessons where page_id = ${archive.id}) where id = ${r.id}`;
        out.retired.push({ page: r.page, title: r.title, lesson_id: String(r.id), moved_to: ARCHIVE.slug });
      }
      if (retiredLinks.length) await tx`delete from topic_content where id = any(${retiredLinks.map((c) => c.id)})`;
      out.links_removed = retiredLinks.map((c) => ({ id: String(c.id), lesson_title: c.question_filter?.lesson_title }));

      // ── new lessons, in alphabetical place (in delivery order: each one's "after" already exists) ─────────
      out.created = [];
      for (const l of created) {
        const pid = pageId.get(l.page);
        let pos = 1;
        if (l.after) { const parent = await one(tx`select position from lessons where page_id = ${pid} and title = ${l.after}`); if (!parent) throw new Error(`"${l.after}" not found for "${l.title}"`); pos = parent.position + 1; }
        // UNIQUE (page_id, position) is not deferrable: move the following lessons down one through negative positions.
        await tx`update lessons set position = -(position + 1) where page_id = ${pid} and position >= ${pos}`;
        await tx`update lessons set position = -position where page_id = ${pid} and position < 0`;
        const [row] = await tx`insert into lessons (page_id, position, title, body_html, audio_url, audio_added_at, audio_duration_seconds)
          values (${pid}, ${pos}, ${l.title}, ${l.body_html}, ${l.audio.audio_url}, now(), ${l.duration_seconds}) returning id`;
        const t = newTopics.get(key(l.page, l.title));
        await tx`insert into topic_content (topic_id, resource_type, page_id, question_filter, note) values (${t.id}, 'medvoice', ${pid}, ${tx.json({ lesson_id: String(row.id), lesson_title: l.title })}, ${NOTE})`;
        out.created.push({ page: l.page, title: l.title, after: l.after, lesson_id: String(row.id), position: pos, topic: t.name });
      }

      // ── the matched lessons, in place ───────────────────────────────────────────────────────────────────
      out.updated = [];
      for (const l of updated) {
        const cur = find(l.page, l.title)[0];
        await tx`update lessons set body_html = ${l.body_html}, audio_url = ${l.audio.audio_url}, audio_added_at = now(), audio_duration_seconds = ${l.duration_seconds} where id = ${cur.id}`;
        out.updated.push({ page: l.page, title: l.title, lesson_id: String(cur.id), script: l.script, audio_before: cur.audio_url, audio_url: l.audio.audio_url, duration_before: cur.dur, duration_seconds: l.duration_seconds });
      }

      // ── checks ───────────────────────────────────────────────────────────────────────────────────────────
      const checks = [];
      const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail: String(detail) }); };
      const after = await tx`select l.id, p.slug page, l.position, l.title, l.body_html, l.audio_url, l.audio_duration_seconds dur, l.audio_unavailable from lessons l join pages p on p.id = l.page_id where l.page_id = any(${pageIds}) order by p.slug, l.position`;
      const byKey = new Map(after.map((l) => [key(l.page, l.title), l]));
      for (const p of SLUGS) {
        const d = lessons.filter((x) => x.page === p).map((l) => ({ l, row: byKey.get(key(l.page, l.title)) }));
        const rows = after.filter((l) => l.page === p);
        check(`${p}: exatamente as ${AFTER[p]} aulas entregues, cada uma com o roteiro entregue`, rows.length === AFTER[p] && d.every((x) => x.row && x.row.body_html === x.l.body_html), `${rows.length} aulas publicadas`);
        check(`${p}: todas tocam a gravação nova (pasta v2), com a duração medida`, d.every((x) => x.row && x.row.audio_url === x.l.audio.audio_url && x.row.dur === x.l.duration_seconds && !x.row.audio_unavailable), `${d.length} aulas`);
        const titles = rows.map((l) => l.title);
        const sorted = [...titles].sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }));
        check(`${p}: ordem alfabética`, titles.join('|') === sorted.join('|'), titles.join(', '));
      }
      const moved = await tx`select l.id, p.slug, p.status, l.body_html from lessons l join pages p on p.id = l.page_id where l.id = any(${retiredIds})`;
      check(`Aulas antigas retiradas da área publicada (${RETIRE.map((r) => r.title).join(', ')}): mesmas aulas, guardadas na página não publicada ${ARCHIVE.slug}`,
        moved.length === retired.length && moved.every((m) => m.slug === ARCHIVE.slug && m.status === 'draft' && before.some((b0) => String(b0.id) === String(m.id) && b0.body_html === m.body_html)), `${moved.length} aula(s)`);
      const visible = await tx`select v.lesson_id from study_plan_medvoice_lessons v where v.lesson_id = any(${retiredIds})`;
      const stillLinked = await tx`select c.id from topic_content c where c.resource_type = 'medvoice' and (c.question_filter->>'lesson_id')::bigint = any(${retiredIds})`;
      check('Aulas retiradas fora do Meu Plano (nenhum vínculo, fora da lista do plano)', visible.length === 0 && stillLinked.length === 0, `${retiredLinks.length} vínculo(s) removido(s), guardado(s) em topic_content_bk_${TAG}`);
      const stale = after.filter((l) => { const b0 = before.find((x) => String(x.id) === String(l.id)); return !V2.test(l.audio_url || '') || (b0 && (b0.body_html === l.body_html || b0.audio_url === l.audio_url)); });
      check('Nenhuma aula das quatro especialidades continua com roteiro ou gravação da versão anterior', stale.length === 0, stale.map((l) => l.title).join(', ') || 'nenhuma');
      const kept = updated.every((l) => { const b0 = find(l.page, l.title)[0]; const a0 = after.find((x) => String(x.id) === String(b0.id)); return a0 && a0.page === b0.page && a0.title === b0.title; });
      const orderKept = SLUGS.every((p) => { const ids = before.filter((l) => l.page === p && !retiredIds.includes(l.id)).map((l) => String(l.id)); const now = after.filter((l) => l.page === p).map((l) => String(l.id)).filter((id) => ids.includes(id)); return ids.join() === now.join(); });
      check(`Aulas com correspondência: mesmo identificador, título e página (${updated.length}); ordem relativa mantida`, kept && orderKept, `${updated.length} atualizadas no lugar`);
      check('Nenhuma aula duplicada', new Set(after.map((l) => key(l.page, l.title))).size === after.length, 'títulos únicos em cada página');
      const linksAfter = await tx`select * from topic_content order by id`;
      const createdIds = out.created.map((c) => c.lesson_id);
      const removedIds = new Set(retiredLinks.map((c) => String(c.id)));
      const keptBefore = linksBefore.filter((c) => !removedIds.has(String(c.id))).map(linkRow);
      const keptAfter = linksAfter.filter((c) => !(c.resource_type === 'medvoice' && createdIds.includes(String(c.question_filter?.lesson_id)))).map(linkRow);
      check('Meu Plano: todos os outros vínculos idênticos', keptBefore.join('~') === keptAfter.join('~'), `${keptBefore.length} vínculos`);
      const newLinks = linksAfter.filter((c) => c.resource_type === 'medvoice' && createdIds.includes(String(c.question_filter?.lesson_id)));
      check('Meu Plano: cada aula nova ligada uma vez ao tema do mesmo assunto', newLinks.length === created.length, out.created.map((c) => `${c.title} → ${c.topic}`).join('; '));
      const dead = await tx`select t.name from topic_content c join topics t on t.id = c.topic_id
        left join study_plan_medvoice_lessons v on v.lesson_id = (c.question_filter->>'lesson_id')::bigint
        where c.resource_type = 'medvoice' and c.page_id = any(${pageIds}) and (v.lesson_id is null or not v.has_audio or v.duration_seconds is null)`;
      check('Meu Plano: todo vínculo de MedVoice das quatro especialidades abre aula publicada, com gravação e duração', dead.length === 0, dead.map((d) => d.name).join(', ') || 'todos conferem');
      const h = await history();
      check('Histórico dos alunos (aulas concluídas e ponto de escuta) sem nenhuma alteração', JSON.stringify(h) === JSON.stringify(historyBefore), `${h.completions} conclusões, ${h.progress} pontos de escuta`);
      check('MedVoice das demais especialidades e todas as outras aulas sem nenhuma alteração', (await others()) === othersBefore, 'todas as aulas fora das quatro especialidades');
      out.checks = checks;
      out.totals = { before: before.length, after: after.length, updated: out.updated.length, created: out.created.length, retired: out.retired.length };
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
  console.log(`${out.database}: ${APPLY ? 'APPLIED' : 'rehearsed and rolled back'} — ${out.updated.length} updated in place, ${out.created.length} created, ${out.retired.length} retired`);
  for (const c of out.checks) console.log(`  ${c.ok ? 'OK  ' : 'FAIL'} ${c.name} (${c.detail})`);
})().catch((e) => { console.error(e); process.exit(1); });
