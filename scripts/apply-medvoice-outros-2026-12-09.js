#!/usr/bin/env node
'use strict';
/**
 * MedVoice › Outros — Karina's scripts and recordings of Oftalmologia, Ortopedia, Otorrinolaringologia and Urologia
 * (her e-mail of 09/12/2026 16:01Z, thread 1a25b8a5dd0a266c; production authorized once the checks pass).
 * ONE transaction; rows are found by natural key (page slug + lesson title), never by id.
 *
 *   node scripts/apply-medvoice-outros-2026-12-09.js --db <url> [--apply] [--report <file>]
 *   node scripts/apply-medvoice-outros-2026-12-09.js --prod [--apply] [--report <file>]
 * Without --apply everything runs and is rolled back. Inputs (gitignored, her content):
 * parsed/medvoice-outros-2026-12-09/delivery.json and audio-urls.json (recordings already on Bunny under
 * MedVoice-Audio/v2/outros/ — a new folder).
 *
 * NEEDS the code of commit "MedVoice › Outros nested track pages" DEPLOYED first: without it the MedVoice hub would see
 * five Outros pages and drop its accordion.
 *
 * What it does (her items 1–4):
 *   • Outros MedVoice page (outros-medvoice, a cards hub on the MedVoice track, under the MedVoice hub, specialty Outros)
 *     with four cards in alphabetical order → four MedVoice pages, one per area (oftalmologia-, ortopedia-,
 *     otorrinolaringologia-, urologia-medvoice), as Questões and Resumos of Outros are organised;
 *   • Ortopedia: her file is "Osteomielite e Infecções Osteoarticulares" (the script says "Tema de hoje: Osteomielite e
 *     Infecções Osteoarticulares"). The lesson of that name on Cirurgia Geral MedVoice (provisional, P56) is MOVED to
 *     ortopedia-medvoice with the SAME id, and its script, recording and length are replaced in place (her item 2);
 *     no copy stays on Cirurgia Geral. Its Meu Plano link keeps its id, topic and lesson; only the page it opens changes.
 *     The other Cirurgia Geral lessons keep their positions (stored order is data; the gap left is harmless);
 *   • Oftalmologia, Otorrinolaringologia, Urologia: one NEW lesson each (the whole area in one recording), titled with
 *     the area's name as in Questões, Resumos and AudioCards of Outros. Not linked in Meu Plano by topic: each covers
 *     several topics, and a link per topic would schedule the same recording once per topic;
 *   • nothing else is touched: no other lesson, no other Meu Plano link, no Revalida Up (P57), Resumos, Flashcards,
 *     AudioCards, questions or classification.
 * Backups (once): lessons_bk_<TAG> (the Osteomielite lesson as it was), topic_content_bk_<TAG> (its Meu Plano link).
 * Rollback: scripts/rollback-medvoice-outros-2026-12-09.sql.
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
const TAG = 'medvoice_outros_20261209';
const NOTE = 'Karina 09/12/2026 (MedVoice de Outros: Oftalmologia, Ortopedia, Otorrinolaringologia e Urologia)';
const HUB = { slug: 'outros-medvoice', title: 'Outros MedVoice' };
const AREAS = [ // alphabetical = card order
  { area: 'oftalmologia', label: 'Oftalmologia' },
  { area: 'ortopedia', label: 'Ortopedia' },
  { area: 'otorrinolaringologia', label: 'Otorrinolaringologia' },
  { area: 'urologia', label: 'Urologia' },
];
const OSTEO = { from: 'cirurgia-geral-medvoice', title: 'Osteomielite e Infecções Osteoarticulares', area: 'ortopedia', topic: 'Osteomielite e Infecções Osteoarticulares' };
const NEW_PAGES = [HUB.slug, ...AREAS.map((a) => `${a.area}-medvoice`)];
const V2 = /\/MedVoice-Audio\/v2\/outros\//;

(async () => {
  const dir = path.join(ROOT, 'parsed', 'medvoice-outros-2026-12-09');
  const delivery = JSON.parse(fs.readFileSync(path.join(dir, 'delivery.json'), 'utf8'));
  const urls = new Map(JSON.parse(fs.readFileSync(path.join(dir, 'audio-urls.json'), 'utf8')).map((a) => [a.stem, a]));
  const lessons = delivery.lessons.map((l) => ({ ...l, audio: urls.get(l.stem) }));
  if (lessons.length !== 4 || AREAS.some((a) => !lessons.find((l) => l.area === a.area))
      || lessons.some((l) => !l.audio || l.audio.cdn_status !== 200 || l.audio.cdn_bytes !== l.audio_bytes || !V2.test(l.audio.audio_url))) {
    throw new Error('expected the 4 Outros recordings, each verified on the CDN under MedVoice-Audio/v2/outros/');
  }
  const osteoFile = lessons.find((l) => l.area === OSTEO.area);
  if (!osteoFile.plain.includes(`Tema de hoje: ${OSTEO.title}.`)) throw new Error('the Ortopedia script is not the Osteomielite lesson any more - stop');
  const created = lessons.filter((l) => l.area !== OSTEO.area);

  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const out = { database: PROD ? 'production' : URL.replace(/.*@/, ''), applied: APPLY };
  try {
    await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`;
      const one = async (q) => (await q)[0];

      // ── guards ────────────────────────────────────────────────────────────────────────────────────────────
      const exists = await tx`select slug from pages where slug = any(${NEW_PAGES})`;
      if (exists.length) throw new Error(`already applied here (${exists.map((p) => p.slug).join(', ')} exist) - nothing changed`);
      const root = await one(tx`select id, track_id from pages where slug = 'medvoice' and status = 'publish' and specialty_id is null`);
      const track = await one(tx`select id from tracks where slug = 'medvoice'`);
      const spec = await one(tx`select id from specialties where slug = 'outros'`);
      if (!root || !track || root.track_id !== track.id || !spec) throw new Error('MedVoice hub / track / Outros specialty not found - nothing changed');
      const cg = await one(tx`select id from pages where slug = ${OSTEO.from} and status = 'publish'`);
      const osteoRows = await tx`select l.* from lessons l where l.page_id = ${cg.id} and l.title = ${OSTEO.title}`;
      if (osteoRows.length !== 1) throw new Error(`"${OSTEO.title}" found ${osteoRows.length} times on ${OSTEO.from} - nothing changed`);
      const osteo = osteoRows[0];
      const elsewhere = await tx`select l.id from lessons l join pages p on p.id = l.page_id where p.track_id = ${track.id} and l.title = ${OSTEO.title} and l.id <> ${osteo.id}`;
      if (elsewhere.length) throw new Error('a second Osteomielite MedVoice lesson exists - nothing changed');
      const osteoTopic = await one(tx`select t.id from topics t where t.specialty_id = ${spec.id} and t.name = ${OSTEO.topic}`);
      if (!osteoTopic) throw new Error('topic Osteomielite (Outros) not found');
      const osteoLinks = await tx`select * from topic_content where resource_type = 'medvoice' and question_filter->>'lesson_id' = ${String(osteo.id)}`;
      if (osteoLinks.length !== 1 || String(osteoLinks[0].topic_id) !== String(osteoTopic.id) || String(osteoLinks[0].page_id) !== String(cg.id)) {
        throw new Error(`Osteomielite Meu Plano link: expected exactly 1 to its topic on ${OSTEO.from}, found ${osteoLinks.length} - nothing changed`);
      }
      const osteoLink = osteoLinks[0];
      const cgBefore = await tx`select id, position, title from lessons where page_id = ${cg.id} and id <> ${osteo.id} order by position`;

      const md5 = async (q) => (await one(q)).h;
      const others = () => md5(tx`select md5(coalesce(string_agg(l.id || '|' || l.page_id || '|' || l.position || '|' || l.title || '|' || md5(l.body_html) || '|' || coalesce(l.audio_url, '') || '|' || coalesce(l.audio_duration_seconds::text, ''), '~' order by l.id), '')) h
        from lessons l where l.id <> ${osteo.id} and l.page_id not in (select id from pages where slug = any(${NEW_PAGES}))`);
      const pagesHash = () => md5(tx`select md5(coalesce(string_agg(p.id || '|' || p.slug || '|' || p.title || '|' || p.type || '|' || p.status || '|' || coalesce(p.parent_id::text, '') || '|' || coalesce(p.specialty_id::text, '') || '|' || coalesce(p.track_id::text, '') || '|' || coalesce(p.view::text, ''), '~' order by p.id), '')) h
        from pages p where p.slug <> all(${NEW_PAGES})`);
      const navHash = () => md5(tx`select md5(coalesce(string_agg(n.id || '|' || n.source_page_id || '|' || coalesce(n.target_page_id::text, '') || '|' || n.position || '|' || n.label, '~' order by n.id), '')) h
        from nav_items n where n.source_page_id not in (select id from pages where slug = any(${NEW_PAGES}))`);
      const history = () => one(tx`select
        (select count(*)::int from lesson_completions) completions, (select md5(coalesce(string_agg(lc.user_id || '|' || lc.lesson_id || '|' || lc.completed_at, '~' order by lc.user_id, lc.lesson_id), '')) from lesson_completions lc) completions_h,
        (select count(*)::int from lesson_progress) progress, (select md5(coalesce(string_agg(lp.user_id || '|' || lp.lesson_id || '|' || lp.position_seconds || '|' || lp.updated_at, '~' order by lp.user_id, lp.lesson_id), '')) from lesson_progress lp) progress_h`);
      const linkRow = (c) => `${c.id}|${c.topic_id}|${c.resource_type}|${c.page_id ?? ''}|${c.question_filter ? JSON.stringify(c.question_filter) : ''}|${c.flashcard_group_id ?? ''}`;
      const linksBefore = await tx`select * from topic_content order by id`;
      const othersBefore = await others(), pagesBefore = await pagesHash(), navBefore = await navHash(), historyBefore = await history();

      // ── backups (once: a re-run keeps the ORIGINAL state) ─────────────────────────────────────────────────
      await tx.unsafe(`create table if not exists lessons_bk_${TAG} as select * from lessons where id = ${Number(osteo.id)}`);
      await tx.unsafe(`create table if not exists topic_content_bk_${TAG} as select * from topic_content where id = ${Number(osteoLink.id)}`);
      for (const t of [`lessons_bk_${TAG}`, `topic_content_bk_${TAG}`]) {
        await tx.unsafe(`alter table ${t} enable row level security`);
        await tx.unsafe(`revoke all on ${t} from public, anon, authenticated`);
      }

      // ── pages: the Outros MedVoice hub and its four areas ─────────────────────────────────────────────────
      const newPage = async (slug, title, type, parentId) => {
        await tx`insert into pages (id, slug, title, type, status, parent_id, specialty_id, view, track_id, content_module_id, notes)
          values ((select max(id) + 1 from pages), ${slug}, ${title}, ${type}, 'publish', ${parentId}, ${spec.id}, null, ${track.id}, null, ${NOTE})`;
        return one(tx`select id from pages where slug = ${slug}`);
      };
      const hub = await newPage(HUB.slug, HUB.title, 'blurb-nav-hub', root.id);
      const areaPage = new Map();
      for (const [i, a] of AREAS.entries()) {
        const p = await newPage(`${a.area}-medvoice`, `${a.label} MedVoice`, 'text-lesson', hub.id);
        areaPage.set(a.area, p.id);
        await tx`insert into nav_items (source_page_id, target_page_id, position, label, layout) values (${hub.id}, ${p.id}, ${i + 1}, ${a.label}, 'cards')`;
      }
      out.pages = [{ slug: HUB.slug, id: String(hub.id) }, ...AREAS.map((a) => ({ slug: `${a.area}-medvoice`, id: String(areaPage.get(a.area)) }))];

      // ── Ortopedia: the Osteomielite lesson moves (same id) and gets her new script + recording ────────────
      await tx`update lessons set page_id = ${areaPage.get(OSTEO.area)}, position = 1, body_html = ${osteoFile.body_html},
                 audio_url = ${osteoFile.audio.audio_url}, audio_added_at = now(), audio_duration_seconds = ${osteoFile.duration_seconds}
               where id = ${osteo.id}`;
      await tx`update topic_content set page_id = ${areaPage.get(OSTEO.area)} where id = ${osteoLink.id}`;
      out.updated = [{ area: 'Ortopedia', title: OSTEO.title, lesson_id: String(osteo.id), from: OSTEO.from, to: `${OSTEO.area}-medvoice`,
        audio_before: osteo.audio_url, audio_url: osteoFile.audio.audio_url, duration_before: osteo.audio_duration_seconds, duration_seconds: osteoFile.duration_seconds }];

      // ── the three new lessons ─────────────────────────────────────────────────────────────────────────────
      out.created = [];
      for (const l of created) {
        const [row] = await tx`insert into lessons (page_id, position, title, body_html, audio_url, audio_added_at, audio_duration_seconds)
          values (${areaPage.get(l.area)}, 1, ${l.title}, ${l.body_html}, ${l.audio.audio_url}, now(), ${l.duration_seconds}) returning id`;
        out.created.push({ area: l.title, title: l.title, lesson_id: String(row.id), page: `${l.area}-medvoice`, duration_seconds: l.duration_seconds });
      }

      // ── checks ───────────────────────────────────────────────────────────────────────────────────────────
      const checks = [];
      const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail: String(detail) }); };
      const pg = await tx`select id, slug, title, type, status, parent_id, specialty_id, track_id from pages where slug = any(${NEW_PAGES})`;
      const bySlug = new Map(pg.map((p) => [p.slug, p]));
      const h = bySlug.get(HUB.slug);
      check('Página Outros MedVoice publicada dentro do MedVoice (especialidade Outros)', h && h.status === 'publish' && String(h.parent_id) === String(root.id) && h.track_id === track.id && h.specialty_id === spec.id && h.type === 'blurb-nav-hub', HUB.slug);
      check('Quatro conjuntos separados, publicados dentro de Outros', AREAS.every((a) => { const p = bySlug.get(`${a.area}-medvoice`); return p && p.status === 'publish' && String(p.parent_id) === String(h.id) && p.track_id === track.id && p.specialty_id === spec.id; }), AREAS.map((a) => a.label).join(', '));
      const nav = await tx`select n.position, n.label, t.slug from nav_items n join pages t on t.id = n.target_page_id where n.source_page_id = ${h.id} order by n.position`;
      const labels = nav.map((n) => n.label);
      check('Cartões de Outros em ordem alfabética, cada um abre o seu conjunto', labels.join('|') === [...labels].sort((x, y) => x.localeCompare(y, 'pt-BR')).join('|') && nav.every((n) => n.slug === `${AREAS.find((a) => a.label === n.label).area}-medvoice`), labels.join(', '));
      const areaLessons = await tx`select l.id, l.page_id, l.position, l.title, l.body_html, l.audio_url, l.audio_duration_seconds dur, l.audio_unavailable from lessons l where l.page_id in (select id from pages where slug = any(${NEW_PAGES})) order by l.page_id, l.position`;
      for (const l of lessons) {
        const title = l.area === OSTEO.area ? OSTEO.title : l.title;
        const rows = areaLessons.filter((x) => String(x.page_id) === String(areaPage.get(l.area)));
        check(`${AREAS.find((a) => a.area === l.area).label}: exatamente 1 aula ("${title}"), com o roteiro e a gravação entregues`,
          rows.length === 1 && rows[0].title === title && rows[0].body_html === l.body_html && rows[0].audio_url === l.audio.audio_url && rows[0].dur === l.duration_seconds && !rows[0].audio_unavailable,
          `${l.duration_seconds}s`);
      }
      check('Nenhuma aula na página Outros MedVoice em si (só os cartões)', !areaLessons.some((x) => String(x.page_id) === String(h.id)), 'só cartões');
      const o = await one(tx`select l.id, l.page_id, p.slug from lessons l join pages p on p.id = l.page_id where l.id = ${osteo.id}`);
      check('Osteomielite: mesma aula (mesmo identificador), agora em MedVoice › Outros › Ortopedia', o && o.slug === `${OSTEO.area}-medvoice`, `aula ${osteo.id}`);
      const cgAfter = await tx`select id, position, title from lessons where page_id = ${cg.id} order by position`;
      check('Cirurgia Geral MedVoice: sem a Osteomielite (nenhuma cópia); demais aulas iguais, na mesma ordem', !cgAfter.some((x) => x.title === OSTEO.title) && JSON.stringify(cgAfter) === JSON.stringify(cgBefore), `${cgAfter.length} aulas`);
      const allOsteo = await tx`select l.id from lessons l join pages p on p.id = l.page_id where p.track_id = ${track.id} and p.status = 'publish' and l.title = ${OSTEO.title}`;
      check('Nenhuma aula duplicada no MedVoice', allOsteo.length === 1 && (await tx`select 1 from lessons l join pages p on p.id = l.page_id where p.track_id = ${track.id} and p.status = 'publish' and p.slug = any(${NEW_PAGES}) group by l.title having count(*) > 1`).length === 0, 'títulos únicos');
      const linksAfter = await tx`select * from topic_content order by id`;
      const changed = linksAfter.find((c) => String(c.id) === String(osteoLink.id));
      check('Meu Plano: o vínculo da Osteomielite continua o mesmo (mesmo tema, mesma aula), agora abrindo Outros › Ortopedia',
        changed && String(changed.topic_id) === String(osteoTopic.id) && String(changed.question_filter?.lesson_id) === String(osteo.id) && String(changed.page_id) === String(areaPage.get(OSTEO.area)), `vínculo ${osteoLink.id}`);
      const keptBefore = linksBefore.filter((c) => String(c.id) !== String(osteoLink.id)).map(linkRow);
      const keptAfter = linksAfter.filter((c) => String(c.id) !== String(osteoLink.id)).map(linkRow);
      check('Meu Plano: todos os outros vínculos idênticos (nenhum criado, nenhum removido)', keptBefore.join('~') === keptAfter.join('~') && linksAfter.length === linksBefore.length, `${keptAfter.length} vínculos`);
      const dupLinks = await tx`select question_filter->>'lesson_id' l, topic_id from topic_content where resource_type = 'medvoice' group by 1, 2 having count(*) > 1`;
      check('Meu Plano: nenhum vínculo de MedVoice duplicado', dupLinks.length === 0, `${dupLinks.length}`);
      const dead = await tx`select t.name from topic_content c join topics t on t.id = c.topic_id
        left join study_plan_medvoice_lessons v on v.lesson_id = (c.question_filter->>'lesson_id')::bigint
        where c.resource_type = 'medvoice' and (v.lesson_id is null or not v.has_audio or v.duration_seconds is null or v.page_id <> c.page_id)`;
      check('Meu Plano: todo vínculo de MedVoice abre aula publicada, com gravação e duração, na página certa', dead.length === 0, dead.map((d) => d.name).join(', ') || 'todos conferem');
      const hh = await history();
      check('Histórico dos alunos (aulas concluídas e ponto de escuta) sem nenhuma alteração', JSON.stringify(hh) === JSON.stringify(historyBefore), `${hh.completions} conclusões, ${hh.progress} pontos de escuta`);
      check('Todas as outras aulas (MedVoice das demais especialidades e todo o resto) sem nenhuma alteração', (await others()) === othersBefore, 'conferido por hash');
      check('Todas as outras páginas e cartões de navegação sem nenhuma alteração', (await pagesHash()) === pagesBefore && (await navHash()) === navBefore, 'conferido por hash');
      out.checks = checks;
      out.totals = { pages_created: pg.length, lessons_updated: out.updated.length, lessons_created: out.created.length, retired: 0 };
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
  console.log(`${out.database}: ${APPLY ? 'APPLIED' : 'rehearsed and rolled back'} — ${out.totals.pages_created} pages, ${out.updated.length} updated in place (moved), ${out.created.length} created, 0 retired`);
  for (const c of out.checks) console.log(`  ${c.ok ? 'OK  ' : 'FAIL'} ${c.name} (${c.detail})`);
})().catch((e) => { console.error(e); process.exit(1); });
