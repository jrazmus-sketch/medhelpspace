#!/usr/bin/env node
'use strict';
/**
 * DPOC conforme o GOLD 2027 (Karina's e-mail of 24/11/2026, 14h11 BRT): her four definitive materials replace the
 * previous versions IN PLACE — Revalida Up, Resumo Narrativo, Flashcards and the AudioCard (transcript + new recording).
 * ONE transaction; every lookup is by slug / deck + group name (ids differ between databases); nothing is deleted.
 *
 *   node scripts/apply-dpoc-gold2027-2026-11-24.js --db <url> [--apply] [--report f.json]   # local / rehearsal
 *   node scripts/apply-dpoc-gold2027-2026-11-24.js --prod [--apply] [--report f.json]        # production
 * Without --apply everything runs and is rolled back. Inputs (gitignored, her content):
 * parsed/dpoc-gold2027-2026-11-24/delivery.json (tools/build.js) and audio-urls.json (recording already on Bunny under
 * AudioCards-Audio/v4 — a NEW folder, so no cached old file is ever played).
 *
 * What it does:
 *   1. backups `*_bk_dpoc_20261124` (taken once);
 *   2. Flashcards group "DPOC" (Pneumologia): the definitive file has 28 cards (the platform had 29) — cards 1–28 are
 *      written IN PLACE (same ids) through import-cards-single-source.js; card 29 is MOVED to an archive group in the
 *      draft deck `retirados-pneumologia-flashcards` (same id, never deleted, Revisão row suspended);
 *   3. AudioCard "DPOC": the transcript is regenerated from the cards by the database (single source); the lesson takes
 *      the new recording, registered together with the text it narrates;
 *   4. Revalida Up `dpoc-revalida-up` and Resumo `dpoc-resumos`: title + text replaced in the SAME page and lesson.
 * NOT touched (her order): questions, simulados and their comments, the MedVoice lesson "Dpoc", the Fórmula MedHelp
 * page — the checks prove it.
 * Rollback: scripts/rollback-dpoc-gold2027-2026-11-24.sql.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const postgres = require(path.join(ROOT, 'node_modules', 'postgres'));
const importer = require('./import-cards-single-source.js');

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

const TAG = 'dpoc_20261124';
const DECK = 'pneumologia-flashcards', LABEL = 'DPOC', CARDS_BEFORE = 29;
const NOTE = 'Karina 24/11/2026 (DPOC GOLD 2027)';
const ARCHIVE_DECK = 'retirados-pneumologia-flashcards';
const ARCHIVE_LABEL = 'DPOC — cartões retirados em 24/11/2026';
const NEW_AUDIO = /\/AudioCards-Audio\/v4\/pneumologia\//;
const clean = (s) => String(s ?? '').replace(/<\/p>\s*<p>/g, ' ').replace(/<\/?p>/g, '').trim();
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

(async () => {
  const D = path.join(ROOT, 'parsed', 'dpoc-gold2027-2026-11-24');
  const delivery = JSON.parse(fs.readFileSync(path.join(D, 'delivery.json'), 'utf8'));
  const audio = JSON.parse(fs.readFileSync(path.join(D, 'audio-urls.json'), 'utf8'));
  const theme = delivery.themes[0];
  if (delivery.themes.length !== 1 || theme.deck !== DECK || theme.label !== LABEL || theme.cards.length !== 28) throw new Error('delivery.json is not the DPOC delivery (1 theme, 28 cards)');
  if (!NEW_AUDIO.test(audio.audio_url || '') || audio.cdn_status !== 200 || audio.cdn_bytes !== delivery.audio.bytes) throw new Error('the recording is not on the CDN with the delivered size');
  const RU = delivery.revalida_up, RES = delivery.resumo;
  theme.audio_url = audio.audio_url;

  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const out = { database: PROD ? 'production' : URL.replace(/.*@/, ''), applied: APPLY };
  try {
    await sql.begin(async (tx) => {
      const one = async (q) => (await q)[0];
      const group = async () => {
        const rows = await tx`select g.*, l.audio_url, l.page_id ac_page_id from flashcard_groups g join pages d on d.id = g.page_id
          left join lessons l on l.id = g.audiocard_lesson_id where d.slug = ${DECK} and g.label = ${LABEL}`;
        if (rows.length !== 1) throw new Error(`group "${LABEL}" found ${rows.length} times in ${DECK}`);
        return rows[0];
      };
      const pageOf = async (slug, view) => {
        const rows = await tx`select p.id, p.slug, p.title, p.status, p.view, p.specialty_id, p.parent_id, p.content_module_id,
            (select count(*)::int from lessons l where l.page_id = p.id) lessons, (select min(l.id) from lessons l where l.page_id = p.id) lesson_id
          from pages p where p.slug = ${slug}`;
        if (rows.length !== 1 || rows[0].status !== 'publish' || rows[0].view !== view || rows[0].lessons !== 1) throw new Error(`page ${slug} is not as expected (published, ${view}, one text) - nothing changed`);
        return rows[0];
      };

      // ── guards ────────────────────────────────────────────────────────────────────────────────────────────
      const g = await group();
      if (!g.audiocard_lesson_id) throw new Error('the DPOC group has no AudioCard - nothing changed');
      if (NEW_AUDIO.test(g.audio_url || '')) throw new Error('this delivery was already applied here (the AudioCard plays the new recording) - nothing changed');
      if (await one(tx`select 1 ok from information_schema.tables where table_schema = 'public' and table_name = ${'flashcard_items_bk_' + TAG}`)) throw new Error('backup tables already exist: already applied here - nothing changed');
      const before = await tx`select id, position, text, answer from flashcard_items where group_id = ${g.id} order by position`;
      if (before.length !== CARDS_BEFORE) throw new Error(`group "${LABEL}" has ${before.length} cards, expected ${CARDS_BEFORE} - nothing changed`);
      if (await one(tx`select 1 ok from free_flashcard_deck where flashcard_item_id = any(${before.map((c) => c.id)})`)) throw new Error('a DPOC card is in the free deck - nothing changed');
      const ruPage = await pageOf(RU.slug, 'revalida-up');
      const resPage = await pageOf(RES.slug, 'resumos');
      const touchedLessons = [g.audiocard_lesson_id, ruPage.lesson_id, resPage.lesson_id];

      const hash = {
        cards: () => one(tx`select md5(coalesce(string_agg(i.id || '|' || i.group_id || '|' || i.position || '|' || i.text || '|' || i.answer, '~' order by i.id), '')) h, count(*)::int n
          from flashcard_items i where i.id <> all(${before.map((c) => c.id)})`),
        lessons: () => one(tx`select md5(coalesce(string_agg(l.id || '|' || l.page_id || '|' || l.position || '|' || l.title || '|' || coalesce(l.audio_url, '') || '|' || md5(coalesce(l.body_html, '')), '~' order by l.id), '')) h, count(*)::int n
          from lessons l where l.id <> all(${touchedLessons})`),
        questions: () => one(tx`select md5(coalesce(string_agg(md5(q::text), '~' order by q.id), '')) h, count(*)::int n from quiz_questions q`),
        simulado: () => one(tx`select md5(coalesce(string_agg(md5(q::text), '~' order by q.id), '')) h, count(*)::int n from simulado_questions q`),
        free: () => one(tx`select md5(string_agg(position || '|' || flashcard_item_id, '~' order by position)) h, count(*)::int n from free_flashcard_deck`),
        plano: () => one(tx`select md5(coalesce(string_agg(md5(c::text), '~' order by c.id), '')) h, count(*)::int n from topic_content c`),
        pages: () => one(tx`select md5(coalesce(string_agg(p.id || '|' || p.slug || '|' || p.title || '|' || p.status || '|' || coalesce(p.specialty_id::text, '') || '|' || coalesce(p.parent_id::text, '') || '|' || coalesce(p.content_module_id::text, ''), '~' order by p.id), '')) h, count(*)::int n
          from pages p where p.slug not like 'retirados-pneumologia-%'`),
        history: () => one(tx`select
          (select count(*)::int from lesson_completions where lesson_id = any(${touchedLessons})) completions,
          (select count(*)::int from review_schedule where item_type = 'flashcard' and item_id = any(${before.map((c) => c.id)})) review,
          (select count(*)::int from flashcard_progress where flashcard_item_id = any(${before.map((c) => c.id)})) progress`),
      };
      const h0 = {}; for (const k of Object.keys(hash)) h0[k] = await hash[k]();
      const totalBefore = await one(tx`select (select count(*)::int from flashcard_items) cards, (select count(*)::int from flashcard_groups) groups`);
      const dpocOther = await tx`select l.id, p.slug, l.title, md5(l.body_html) h, l.audio_url from lessons l join pages p on p.id = l.page_id
        where (p.slug = 'dpoc-formula') or (p.slug = 'pneumologia-medvoice' and lower(l.title) = 'dpoc') order by l.id`;

      // ── 1. backups (once) ────────────────────────────────────────────────────────────────────────────────
      for (const t of ['flashcard_items', 'flashcard_groups', 'topic_content', 'audiocard_recordings']) await tx.unsafe(`create table ${t}_bk_${TAG} as select * from ${t}`);
      await tx.unsafe(`create table lessons_bk_${TAG} as select l.* from lessons l where l.id = any($1::bigint[])`, [touchedLessons]);
      await tx.unsafe(`create table pages_bk_${TAG} as select p.* from pages p where p.id = any($1::bigint[])`, [[ruPage.id, resPage.id]]);
      await tx.unsafe(`create table review_schedule_bk_${TAG} as select * from review_schedule where item_type = 'flashcard'`);
      for (const t of ['flashcard_items', 'flashcard_groups', 'topic_content', 'audiocard_recordings', 'lessons', 'pages', 'review_schedule']) {
        await tx.unsafe(`alter table ${t}_bk_${TAG} enable row level security`);
        await tx.unsafe(`revoke all on ${t}_bk_${TAG} from public, anon, authenticated`);
      }

      // ── 2a. archive deck (draft pages, same pattern as Fase 1 / Fase 2) + the card the file no longer has ──
      await tx.unsafe(`
        insert into pages (id, slug, title, type, status, parent_id, specialty_id, view, track_id, content_module_id, notes, wp_created_at, wp_modified_at)
        select (select max(id) from pages) + k.ord, 'retirados-pneumologia' || k.suffix, 'Pneumologia' || k.title, k.type::page_type, 'draft', null,
               (select id from specialties where slug = 'pneumologia'), k.view::page_view, (select id from tracks where slug = k.track), null,
               '${NOTE}: materiais retirados da área publicada. Não publicar; não apagar.', now(), now()
          from (values (1, '-flashcards', ' Flashcards — materiais retirados (não publicados)', 'h5p-quiz', 'quiz', 'flashcards'),
                       (2, '-audiocards', ' AudioCards — materiais retirados (não publicados)', 'text-lesson', null, 'audiocards')) k(ord, suffix, title, type, view, track)
         where not exists (select 1 from pages p where p.slug = 'retirados-pneumologia' || k.suffix)`);
      const ret = await one(tx`select id, status from pages where slug = ${ARCHIVE_DECK}`);
      if (!ret || ret.status !== 'draft') throw new Error(`archive deck ${ARCHIVE_DECK} not found (or published)`);
      const keep = theme.cards.length;
      const extra = before.filter((c) => c.position > keep);
      const [ag] = await tx`insert into flashcard_groups (page_id, position, label)
        values (${ret.id}, (select coalesce(max(position), 0) + 1 from flashcard_groups where page_id = ${ret.id}), ${ARCHIVE_LABEL}) returning id`;
      let n = 0;
      for (const c of extra) {
        n++;
        await tx`insert into flashcard_group_moves (item_id, from_group_id, from_label, from_deck_id, from_position, to_group_id, to_label, to_deck_id, to_position, operation, reason)
          values (${c.id}, ${g.id}, ${LABEL}, ${g.page_id}, ${c.position}, ${ag.id}, ${ARCHIVE_LABEL}, ${ret.id}, ${n}, 'retire_group',
                  ${NOTE + ': cartão não consta do arquivo definitivo do tema; movido para um grupo de arquivo, preservado, fora da área publicada'})`;
        await tx`update flashcard_items set group_id = ${ag.id}, position = ${n} where id = ${c.id}`;
      }
      await tx`update review_schedule set suspended = true where item_type = 'flashcard' and not suspended and item_id = any(${extra.map((c) => c.id)})`;
      out.leftovers = [{ label: LABEL, kept: keep, archived: extra.length, archived_ids: extra.map((c) => String(c.id)), archive_group_id: String(ag.id) }];

      // ── 2b + 3. the cards, in place, with the recording ──────────────────────────────────────────────────
      const run = { date: delivery.date, change_kind: delivery.change_kind, themes: [theme] };
      const planned = await importer.plan(tx, run, {});
      const s = importer.summary(planned);
      if (s.conflitos || s.sobras || s.temas_novos || s.inserir || s.retirar) throw new Error(`unexpected plan: ${JSON.stringify(s)}`);
      out.import_backup_suffix = await importer.apply(tx, run, planned, {});
      out.cards = s;
      out.card_changes = planned[0].ops.map((o) => ({ pos: o.pos, id: String(o.id), kind: o.kind, antes: o.antes || null, depois: o.kind === 'atualizar' ? { q: o.q, a: o.a } : null }));

      // ── 4. Revalida Up and Resumo: same page, same lesson ────────────────────────────────────────────────
      for (const [p, d] of [[ruPage, RU], [resPage, RES]]) {
        await tx`update pages set title = ${d.title}, updated_at = now() where id = ${p.id}`;
        const r = await tx`update lessons set title = ${d.title}, body_html = ${d.html}, updated_at = now() where id = ${p.lesson_id} and page_id = ${p.id} returning id`;
        if (r.length !== 1) throw new Error(`${p.slug}: text not written`);
      }

      // ── checks ───────────────────────────────────────────────────────────────────────────────────────────
      const checks = [];
      const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail: String(detail) }); };
      const g2 = await group();
      const after = await tx`select id, position, text, answer from flashcard_items where group_id = ${g.id} order by position`;
      check('Flashcards DPOC: 28 cartões, com as perguntas e respostas do arquivo, na ordem', after.length === 28 && after.every((c, i) => c.position === i + 1 && clean(c.text) === clean(theme.cards[i].q) && clean(c.answer) === clean(theme.cards[i].a)), `${after.length} cartões`);
      check('Flashcards DPOC: os 28 cartões mantêm os identificadores de antes', after.every((c, i) => String(c.id) === String(before[i].id)), 'cartões 1 a 28');
      check('Flashcards DPOC: mesmo grupo, mesma posição no baralho e mesmo AudioCard', String(g2.id) === String(g.id) && g2.position === g.position && String(g2.page_id) === String(g.page_id) && String(g2.audiocard_lesson_id) === String(g.audiocard_lesson_id), `grupo ${g2.id}`);
      const arch = await tx`select i.id, d.status from flashcard_items i join flashcard_groups ag on ag.id = i.group_id join pages d on d.id = ag.page_id where i.id = any(${extra.map((c) => c.id)})`;
      check('Cartão 29 da versão anterior: guardado em arquivo (não apagado), fora da área publicada', arch.length === 1 && arch.every((r) => r.status === 'draft'), `${arch.length} cartão`);
      const totalAfter = await one(tx`select (select count(*)::int from flashcard_items) cards, (select count(*)::int from flashcard_groups) groups`);
      check('Nenhum cartão apagado ou duplicado', totalAfter.cards === totalBefore.cards && totalAfter.groups === totalBefore.groups + 1, `${totalBefore.cards} → ${totalAfter.cards} cartões; grupos ${totalBefore.groups} → ${totalAfter.groups} (1 de arquivo)`);
      const dup = await tx`select d.slug, gg.label, count(*) from flashcard_groups gg join pages d on d.id = gg.page_id group by 1, 2 having count(*) > 1`;
      const dupPos = await tx`select group_id, position, count(*) from flashcard_items group by 1, 2 having count(*) > 1`;
      check('Nenhum grupo ou cartão duplicado', dup.length === 0 && dupPos.length === 0, `${dup.length} grupos, ${dupPos.length} posições`);

      const ac = await one(tx`select l.id, l.title, l.body_html, l.audio_url, lp.slug, lp.status,
          (select count(*)::int from lessons x where x.page_id = l.page_id and x.title = l.title) same_title
        from lessons l join pages lp on lp.id = l.page_id where l.id = ${g.audiocard_lesson_id}`);
      const tr = [...ac.body_html.matchAll(/<h3 class="ac-card">Card (\d+)<\/h3><p class="ac-q">([\s\S]*?)<\/p><p class="ac-a">([\s\S]*?)<\/p>/g)];
      check('AudioCard DPOC: transcrição gerada dos Flashcards, com os mesmos 28 cartões e textos', tr.length === 28 && tr.every((m, i) => Number(m[1]) === i + 1 && unesc(m[2]) === clean(theme.cards[i].q) && unesc(m[3]) === clean(theme.cards[i].a)), `${tr.length} cartões na transcrição`);
      check('AudioCard DPOC: toca a gravação nova, na página publicada, sem versão duplicada', ac.audio_url === audio.audio_url && ac.title === LABEL && ac.status === 'publish' && ac.same_title === 1 && String(ac.id) === String(g.audiocard_lesson_id), ac.audio_url);
      const rec = await one(tx`select audio_url, jsonb_array_length(recorded_cards) n, source from audiocard_recordings where lesson_id = ${g.audiocard_lesson_id} order by id desc limit 1`);
      check('Gravação nova registrada junto com o texto que narra', rec.audio_url === audio.audio_url && rec.n === 28, `${rec.n} cartões`);

      for (const [p, d, name] of [[ruPage, RU, 'Revalida Up DPOC'], [resPage, RES, 'Resumo Narrativo DPOC']]) {
        const now = await one(tx`select p.id, p.slug, p.title, p.status, p.view, p.specialty_id, p.parent_id, p.content_module_id, (select count(*)::int from lessons l where l.page_id = p.id) lessons,
            (select l.id from lessons l where l.page_id = p.id) lesson_id, (select l.body_html from lessons l where l.page_id = p.id) body, (select l.title from lessons l where l.page_id = p.id) ltitle
          from pages p where p.slug = ${d.slug}`);
        check(`${name}: texto e título do arquivo definitivo publicados`, now.body === d.html && now.title === d.title && now.ltitle === d.title, `${d.html.length} caracteres`);
        check(`${name}: mesma página (identificador, endereço, especialidade) e um único texto`, String(now.id) === String(p.id) && String(now.lesson_id) === String(p.lesson_id) && now.status === 'publish' && now.lessons === 1
          && now.specialty_id === p.specialty_id && String(now.parent_id) === String(p.parent_id) && now.content_module_id === p.content_module_id, `página ${now.id}`);
        const twin = await one(tx`select count(*)::int n from pages where view = ${p.view} and status = 'publish' and (title = ${d.title} or slug like ${d.slug + '%'})`);
        check(`${name}: nenhuma página duplicada`, twin.n === 1, `${twin.n} página`);
      }

      const h1 = {}; for (const k of Object.keys(hash)) h1[k] = await hash[k]();
      const eq = (k) => h1[k].h === h0[k].h && h1[k].n === h0[k].n;
      check('Demais Flashcards sem nenhuma alteração', eq('cards'), `${h1.cards.n} cartões`);
      check('Demais aulas e páginas de conteúdo sem nenhuma alteração (MedVoice, Fórmula, outros Resumos, Revalida Up e AudioCards)', eq('lessons') && eq('pages'), `${h1.lessons.n} textos, ${h1.pages.n} páginas`);
      const dpocOtherAfter = await tx`select l.id, p.slug, l.title, md5(l.body_html) h, l.audio_url from lessons l join pages p on p.id = l.page_id
        where (p.slug = 'dpoc-formula') or (p.slug = 'pneumologia-medvoice' and lower(l.title) = 'dpoc') order by l.id`;
      check('MedVoice de DPOC e Fórmula MedHelp de DPOC inalterados', dpocOther.length === 2 && JSON.stringify(dpocOther) === JSON.stringify(dpocOtherAfter), dpocOther.map((r) => r.slug).join(', '));
      check('Questões, simulados e comentários sem nenhuma alteração', eq('questions') && eq('simulado'), `${h1.questions.n} questões, ${h1.simulado.n} do Simulado 100Q`);
      check('Meu Plano: nenhum vínculo criado, alterado ou removido', eq('plano'), `${h1.plano.n} vínculos`);
      const links = await tx`select c.resource_type, c.page_id from topic_content c join topics t on t.id = c.topic_id where t.slug = 'dpoc' order by c.id`;
      check('Meu Plano: os vínculos do tema DPOC abrem as mesmas páginas', links.some((l) => String(l.page_id) === String(ruPage.id)) && links.some((l) => String(l.page_id) === String(resPage.id)), `${links.length} vínculos`);
      check('Baralho gratuito de Flashcards idêntico', eq('free'), `${h1.free.n} cartões`);
      check('Históricos preservados (conclusões, progresso e Revisão dos materiais de DPOC)', h1.history.completions === h0.history.completions && h1.history.review === h0.history.review && h1.history.progress === h0.history.progress,
        `conclusões ${h0.history.completions} → ${h1.history.completions}; Revisão ${h0.history.review} → ${h1.history.review}; progresso ${h0.history.progress} → ${h1.history.progress}`);
      const unsusp = await one(tx`select count(*)::int n from review_schedule rs join flashcard_items i on i.id = rs.item_id join flashcard_groups gg on gg.id = i.group_id join pages d on d.id = gg.page_id
        where rs.item_type = 'flashcard' and not rs.suspended and d.status <> 'publish'`);
      check('Revisão: nenhum cartão arquivado continua sendo pedido', unsusp.n === 0, `${unsusp.n} linhas ativas em grupos arquivados`);
      out.checks = checks;
      out.pages = { revalida_up: { id: String(ruPage.id), lesson_id: String(ruPage.lesson_id) }, resumo: { id: String(resPage.id), lesson_id: String(resPage.lesson_id) }, audiocard_lesson_id: String(g.audiocard_lesson_id), group_id: String(g.id) };
      out.history = { before: h0.history, after: h1.history };
      out.totals = { before: totalBefore, after: totalAfter };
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
  console.log(`${out.database}: ${APPLY ? 'APPLIED' : 'rehearsed and rolled back'}`);
  console.log(JSON.stringify(out.cards), JSON.stringify(out.leftovers));
  for (const c of out.checks) console.log(`  ${c.ok ? 'OK  ' : 'FAIL'} ${c.name} (${c.detail})`);
})().catch((e) => { console.error(e); process.exit(1); });
