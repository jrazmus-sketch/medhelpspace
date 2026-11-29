'use strict';
/**
 * The 186 official Revalida questions that were missing from Questões Revalida (Karina's authorization of 28/11/2026, 16h27 BRT).
 * ONE transaction. Nothing existing is deleted or rewritten.
 *
 *   node scripts/apply-questoes-186-2026-11-28.js --db <url> [--apply] [--report <file>] [--no-cdn]
 *   node scripts/apply-questoes-186-2026-11-28.js --prod [--apply] [--report <file>]
 * Without --apply everything runs and is rolled back. Input (gitignored, her content): parsed/questoes-186-2026-11-28/import.json
 * (tools/parse2.py → tools/build_import.py) and image-urls.json (tools/upload_images.js — the 5 figures already on the CDN).
 * --no-cdn (never with --prod) skips the "figure is on the CDN" guard, for a rehearsal before the upload.
 *
 * What it does:
 *   • 19 new topics (her 5 + my 14). Each gets its own Questões section (a new page + a card on the specialty's hub), except
 *     Rotura Prematura de Membranas (the unpublished legacy page with that address is published — it has no question) and the three
 *     Ortopedia topics (section "ortopedia", Outros). Every new topic gets its Questões link in Meu Plano; three also get the
 *     published Resumo / MedVoice whose subject is unequivocally theirs. No other material is created or touched;
 *   • 186 records inserted, each linked to its original (exam_questions) — primary topic set + "aprovado" — at its chronological
 *     slot in the section (residents keep their order);
 *   • one EXISTING topic (Doenças Pulmonares Intersticiais) has its section unpublished today, holding only an old redundant copy of a
 *     question published elsewhere: the section is published (card on the hub) and that copy goes, same id, to the unpublished-copies page;
 *   • 2 registered records change topic and section (2023.1 Q93, 2024.2 Q55): same record, same history;
 *   • incidence and bands are NOT written here: the P20 triggers recompute them (914 → 1,100).
 * Backups: *_bk_q186_20261128 (taken once). Rollback: scripts/rollback-questoes-186-2026-11-28.sql.
 */
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const ROOT = path.join(__dirname, '..'); const D = path.join(ROOT, 'parsed', 'questoes-186-2026-11-28');
const postgres = require(path.join(ROOT, 'node_modules', 'postgres'));
const TAG = 'q186_20261128';
const NOTE = 'Karina 28/11/2026 (186 questões oficiais)';
const args = process.argv.slice(2); const flag = (f) => args.includes(f); const opt = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : null);
const APPLY = flag('--apply'); const PROD = flag('--prod'); const NO_CDN = flag('--no-cdn');
function prodUrl() {
  for (const line of fs.readFileSync(path.join(ROOT, 'app', '.env.local'), 'utf8').split('\n')) { const m = line.match(/^DATABASE_URL=(.*)$/); if (m) return m[1].trim().replace(/^["']|["']$/g, ''); }
  throw new Error('DATABASE_URL not found in app/.env.local');
}
const URL = PROD ? prodUrl() : opt('--db');
if (!URL) { console.error('use --db <url> or --prod'); process.exit(1); }
if (PROD && NO_CDN) { console.error('--no-cdn is never allowed with --prod'); process.exit(1); }
const imp = JSON.parse(fs.readFileSync(path.join(D, 'import.json'), 'utf8'));
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const edRank = (e) => parseFloat(e);                       // "2021" < "2022.1" < "2022.2"
const key = (ed, n) => `${ed}#${n}`;
class Rollback extends Error {}

(async () => {
  if (imp.questions.length !== 186 || imp.new_topics.length !== 19 || imp.moves.length !== 2) throw new Error('import.json is not the authorized delivery (186 / 19 / 2)');
  const withImg = imp.questions.filter((q) => q.image);
  let urls = new Map();
  if (!NO_CDN) {
    const f = path.join(D, 'image-urls.json'); if (!fs.existsSync(f)) throw new Error('image-urls.json not found — upload the figures first');
    urls = new Map(JSON.parse(fs.readFileSync(f, 'utf8')).map((u) => [u.media_path, u]));
    for (const q of withImg) { const u = urls.get(q.media_path); if (!u || u.cdn_status !== 200 || u.cdn_bytes !== u.bytes) throw new Error(`figure of ${q.ed} Q${q.n} not verified on the CDN`); }
  }
  const mediaUrl = (q) => (q.image ? (urls.get(q.media_path) ? urls.get(q.media_path).url : `https://medhelpspace.b-cdn.net/${q.media_path}`) : null);
  const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });
  const out = { database: PROD ? 'production' : URL.replace(/^.*@/, ''), applied: false, checks: [], topics_created: [], inserted: [], moved: [], incidence: [], links: [] };
  const check = (name, ok, detail) => { out.checks.push({ name, ok: !!ok, detail: String(detail == null ? '' : detail) }); };
  try {
    await sql.begin(async (tx) => {
      const one = async (q) => (await q)[0];
      await tx`select pg_advisory_xact_lock(20261128)`;
      // ── guards ────────────────────────────────────────────────────────────────────────────────────────────────────────────
      const exam = await tx`select e.id, e.edition, e.number, e.annulled, e.topic_id, e.topic_status,
          (select count(*)::int from quiz_questions q where q.exam_question_id = e.id) records from exam_questions e`;
      const ex = new Map(exam.map((e) => [key(e.edition, e.number), e]));
      for (const q of imp.questions) {
        const e = ex.get(key(q.ed, q.n));
        if (!e) throw new Error(`original ${q.ed} Q${q.n} not in exam_questions`);
        if (e.records !== 0) throw new Error(`${q.ed} Q${q.n} already has ${e.records} record(s) — it would be duplicated`);
        if (e.annulled !== q.annulled) throw new Error(`${q.ed} Q${q.n}: annulled differs (database ${e.annulled}, document ${q.annulled})`);
      }
      if (new Set(imp.questions.map((q) => key(q.ed, q.n))).size !== 186) throw new Error('duplicate identification in the delivery');
      const specs = new Map((await tx`select id, slug from specialties`).map((s) => [s.slug, s.id]));
      const pageBySlug = async (slug) => one(tx`select id, slug, title, type, status, view, parent_id, specialty_id, track_id, content_module_id from pages where slug = ${slug}`);
      const topicsBefore = await tx`select t.id, t.slug, t.name, t.incidence_count, t.priority_tier, t.specialty_id from topics t`;
      const tBefore = new Map(topicsBefore.map((t) => [t.slug, t]));
      for (const nt of imp.new_topics) {
        if (tBefore.has(nt.slug)) throw new Error(`topic ${nt.slug} already exists`);
        if (!specs.has(nt.spec)) throw new Error(`specialty ${nt.spec} not found`);
        const pg = await pageBySlug(nt.page);
        if (nt.page_mode === 'new' && pg) throw new Error(`page address ${nt.page} is taken`);
        if (nt.page_mode === 'shared' && !(pg && pg.type === 'h5p-quiz' && pg.status === 'publish' && pg.view === 'quiz')) throw new Error(`shared section ${nt.page} is not a published Questões page`);
        if (nt.page_mode === 'reuse') {
          if (!(pg && pg.type === 'h5p-quiz' && pg.view === 'quiz' && pg.status === 'draft' && pg.specialty_id === specs.get(nt.spec) && pg.track_id == null && pg.content_module_id == null)) throw new Error(`page ${nt.page} is not the unpublished Questões page expected`);
          if ((await one(tx`select count(*)::int n from quiz_questions where page_id = ${pg.id}`)).n !== 0) throw new Error(`page ${nt.page} has questions`);
        }
      }
      const parked = [];                  // unpublished redundant copies that leave a section being published
      for (const r of (imp.republish || [])) {
        const pg = await pageBySlug(r.page); const hold = await pageBySlug(r.hold);
        if (!(pg && pg.type === 'h5p-quiz' && pg.view === 'quiz' && pg.status === 'draft' && pg.track_id == null && pg.content_module_id == null)) throw new Error(`section ${r.page} is not the unpublished Questões page expected`);
        if (!(hold && hold.status === 'draft')) throw new Error(`page ${r.hold} not found unpublished`);
        const cp = await tx`select q.id, q.exam_question_id, (select count(*)::int from quiz_questions x join pages xp on xp.id = x.page_id where x.exam_question_id = q.exam_question_id and xp.status = 'publish') pub,
            (select count(*)::int from quiz_attempts a where a.question_id = q.id) attempts from quiz_questions q where q.page_id = ${pg.id}`;
        for (const c of cp) {
          if (!c.exam_question_id || c.pub !== 1) throw new Error(`section ${r.page}: record ${c.id} is not a redundant copy of a question published elsewhere`);
          parked.push({ qid: c.id, from: r.page, src: pg.id, hold: hold.id, hold_slug: r.hold });
        }
      }
      // ── what must come out identical ──────────────────────────────────────────────────────────────────────────────────────
      const qHash = () => tx`select q.id, q.page_id, q.position, q.exam_question_id,
          md5(q.question || '|' || coalesce(q.answers::text, '') || '|' || coalesce(q.explanation_html, '') || '|' || coalesce(q.media_url, '')) h from quiz_questions q`;
      const qBefore = new Map((await qHash()).map((r) => [String(r.id), r]));
      const agg = async (q) => (await one(q)).h;
      const others = () => Promise.all([
        agg(tx`select md5(coalesce(string_agg(f.id || '|' || md5(coalesce(f.text, '') || '|' || coalesce(f.answer, '')) || '|' || coalesce(f.group_id::text, '') || '|' || f.position, '~' order by f.id), '')) h from flashcard_items f`),
        agg(tx`select md5(coalesce(string_agg(d.position || '|' || d.flashcard_item_id, '~' order by d.position), '')) h from free_flashcard_deck d`),
        agg(tx`select md5(coalesce(string_agg(l.id || '|' || l.page_id || '|' || l.position || '|' || l.title || '|' || md5(coalesce(l.body_html, '')) || '|' || coalesce(l.audio_url, ''), '~' order by l.id), '')) h from lessons l`),
        agg(tx`select md5(coalesce(string_agg(a.id::text, '~' order by a.id), '')) || '|' || count(*) h from quiz_attempts a`),
        agg(tx`select md5(coalesce(string_agg(r.user_id || '|' || r.item_type || '|' || r.item_id || '|' || coalesce(r.suspended::text, ''), '~' order by r.user_id, r.item_type, r.item_id), '')) h from review_schedule r`),
      ]);
      const othersBefore = await others();
      const linksBefore = await agg(tx`select md5(coalesce(string_agg(c.id || '|' || c.topic_id || '|' || c.resource_type || '|' || coalesce(c.page_id::text, '') || '|' || coalesce(c.question_filter::text, '') || '|' || coalesce(c.flashcard_group_id::text, ''), '~' order by c.id), '')) h from topic_content c`);
      const linksCountBefore = (await one(tx`select count(*)::int n from topic_content`)).n;
      const pagesBefore = new Map((await tx`select id, slug, title, type, status, view, parent_id, specialty_id from pages`).map((p) => [String(p.id), p]));
      const regBefore = await one(tx`select count(*) filter (where registered)::int reg, count(*)::int total from exam_question_registry`);
      const incBefore = (await one(tx`select coalesce(sum(incidence_count), 0)::int s from topics`)).s;
      const moveRows = [];
      for (const m of imp.moves) {
        const e = ex.get(key(m.ed, m.n)); const src = await pageBySlug(m.from_page);
        const rows = await tx`select q.id, q.page_id, q.position, (select count(*)::int from quiz_attempts a where a.question_id = q.id) attempts,
            (select count(*)::int from review_schedule r where r.item_type = 'quiz_question' and r.item_id = q.id) reviews from quiz_questions q where q.exam_question_id = ${e.id}`;
        if (rows.length !== 1 || String(rows[0].page_id) !== String(src.id)) throw new Error(`${m.ed} Q${m.n}: expected exactly one record, in ${m.from_page}`);
        moveRows.push({ ...m, eid: e.id, qid: rows[0].id, src: src.id, attempts: rows[0].attempts, reviews: rows[0].reviews });
      }

      // ── backups (taken once) ──────────────────────────────────────────────────────────────────────────────────────────────
      const touchedSlugs = [...new Set([...imp.questions.map((q) => q.page), ...imp.moves.map((m) => m.from_page), ...imp.moves.map((m) => m.page), ...(imp.republish || []).map((r) => r.hold)])];
      const hubSlugs = [...new Set([...imp.new_topics.filter((t) => t.hub).map((t) => t.hub), ...(imp.republish || []).map((r) => r.hub)])];
      const bk = async (name, q) => {
        await tx.unsafe(`create table if not exists ${name}_bk_${TAG} as ${q}`);
        await tx.unsafe(`alter table ${name}_bk_${TAG} enable row level security`);
        await tx.unsafe(`revoke all on ${name}_bk_${TAG} from public, anon, authenticated`);
      };
      const lit = (a) => a.map((s) => `'${s.replace(/'/g, "''")}'`).join(', ');
      await bk('quiz_questions', `select q.* from quiz_questions q join pages p on p.id = q.page_id where p.slug in (${lit(touchedSlugs)})`);
      await bk('exam_questions', 'select * from exam_questions');
      await bk('topics', 'select id, name, slug, specialty_id, source_page_id, incidence_count, exam_cycle_source, is_pinned, notes, created_at, updated_at from topics');
      await bk('topic_content', 'select * from topic_content');
      await bk('pages', 'select id, slug, title, type, status, parent_id, specialty_id, view, track_id, content_module_id, notes, wp_created_at, wp_modified_at, created_at, updated_at from pages');
      await bk('nav_items', `select n.* from nav_items n join pages h on h.id = n.source_page_id where h.slug in (${lit(hubSlugs)})`);

      // ── new sections and topics ───────────────────────────────────────────────────────────────────────────────────────────
      const pageId = new Map(); const topicId = new Map(topicsBefore.map((t) => [t.slug, t.id]));
      for (const nt of imp.new_topics) {
        const sid = specs.get(nt.spec); let pg = await pageBySlug(nt.page);
        if (nt.page_mode === 'new') {
          const parent = await one(tx`select p.parent_id from pages p where p.type = 'h5p-quiz' and p.view = 'quiz' and p.status = 'publish' and p.specialty_id = ${sid}
              and p.track_id is null and p.content_module_id is null and p.parent_id is not null group by 1 order by count(*) desc, 1 limit 1`);
          const id = (await one(tx`select max(id) + 1 id from pages`)).id;
          await tx`insert into pages (id, slug, title, type, status, parent_id, specialty_id, view, track_id, content_module_id, notes, wp_created_at, wp_modified_at)
                   values (${id}, ${nt.page}, ${nt.name}, 'h5p-quiz', 'publish', ${parent ? parent.parent_id : null}, ${sid}, 'quiz', null, null, ${`${NOTE}: ${nt.spec_name} › ${nt.name}`}, now(), now())`;
          pg = await pageBySlug(nt.page);
        } else if (nt.page_mode === 'reuse') {
          await tx`update pages set status = 'publish', notes = coalesce(notes || ' | ', '') || ${`${NOTE}: página publicada como seção do tema ${nt.name}`} where id = ${pg.id}`;
        }
        pageId.set(nt.page, pg.id);
        if (nt.hub) {
          const hub = await pageBySlug(nt.hub); if (!hub) throw new Error(`hub ${nt.hub} not found`);
          if (!(await tx`select 1 from nav_items where source_page_id = ${hub.id} and target_page_id = ${pg.id}`).length) {
            await tx`insert into nav_items (source_page_id, target_page_id, position, label, layout)
                     values (${hub.id}, ${pg.id}, (select coalesce(max(position), 0) + 1 from nav_items where source_page_id = ${hub.id}), ${nt.name}, 'cards')`;
          }
        }
        const t = await one(tx`insert into topics (name, slug, specialty_id, source_page_id, exam_cycle_source, notes)
            values (${nt.name}, ${nt.slug}, ${sid}, ${pg.id}, '2020-2026.1', ${`${NOTE}: ${nt.questions.join(', ')}. Somente Questões${nt.links.length ? ' e os materiais já publicados do assunto' : ''}.`}) returning id`);
        topicId.set(nt.slug, t.id);
        await tx`insert into topic_content (topic_id, resource_type, page_id, note) values (${t.id}, 'quiz', ${pg.id}, ${NOTE})`;
        for (const l of nt.links) {
          const lp = await pageBySlug(l.page); if (!lp || lp.status !== 'publish') throw new Error(`material ${l.page} is not published`);
          if (l.rt === 'medvoice') {
            const ls = await tx`select id, title, audio_url, audio_duration_seconds from lessons where page_id = ${lp.id} and title = ${l.lesson_title}`;
            if (ls.length !== 1 || !ls[0].audio_url) throw new Error(`MedVoice lesson "${l.lesson_title}" not found once with a recording`);
            if ((await tx`select 1 from topic_content c where c.resource_type = 'medvoice' and (c.question_filter->>'lesson_id')::bigint = ${ls[0].id}`).length) throw new Error(`MedVoice lesson "${l.lesson_title}" is already linked to a topic`);
            await tx`insert into topic_content (topic_id, resource_type, page_id, question_filter, note) values (${t.id}, 'medvoice', ${lp.id}, ${tx.json({ lesson_id: String(ls[0].id), lesson_title: ls[0].title })}, ${NOTE})`;
          } else {
            if ((await tx`select 1 from topic_content c where c.resource_type = ${l.rt} and c.page_id = ${lp.id}`).length) throw new Error(`${l.page} is already linked to a topic`);
            await tx`insert into topic_content (topic_id, resource_type, page_id, note) values (${t.id}, ${l.rt}, ${lp.id}, ${NOTE})`;
          }
          out.links.push({ topic: nt.name, kind: l.rt, page: l.page, lesson: l.lesson_title || null });
        }
        out.topics_created.push({ specialty: nt.spec_name, topic: nt.name, section: nt.page, section_mode: nt.page_mode, questions: nt.questions });
      }
      out.republished = [];
      for (const r of (imp.republish || [])) {
        const pg = await pageBySlug(r.page); const hub = await pageBySlug(r.hub);
        for (const c of parked.filter((x) => x.from === r.page)) {
          await tx`update quiz_questions set page_id = ${c.hold}, position = (select coalesce(max(position), 0) + 1 from quiz_questions where page_id = ${c.hold}) where id = ${c.qid}`;
        }
        await tx`update pages set status = 'publish', notes = coalesce(notes || ' | ', '') || ${`${NOTE}: seção publicada para receber questão oficial; a cópia antiga não publicada foi para ${r.hold}`} where id = ${pg.id}`;
        if (!(await tx`select 1 from nav_items where source_page_id = ${hub.id} and target_page_id = ${pg.id}`).length) {
          await tx`insert into nav_items (source_page_id, target_page_id, position, label, layout)
                   values (${hub.id}, ${pg.id}, (select coalesce(max(position), 0) + 1 from nav_items where source_page_id = ${hub.id}), ${r.label}, 'cards')`;
        }
        out.republished.push({ section: r.page, copies_parked: parked.filter((x) => x.from === r.page).map((x) => String(x.qid)) });
      }
      for (const q of imp.questions) {
        if (!topicId.has(q.topic)) throw new Error(`topic ${q.topic} not found`);
        if (!pageId.has(q.page)) {
          const pg = await pageBySlug(q.page);
          if (!(pg && pg.type === 'h5p-quiz' && pg.status === 'publish' && pg.view === 'quiz' && pg.track_id == null && pg.content_module_id == null)) throw new Error(`section ${q.page} is not a published Questões page`);
          const link = await tx`select 1 from topic_content c where c.topic_id = ${topicId.get(q.topic)} and c.resource_type = 'quiz' and c.page_id = ${pg.id}`;
          if (!link.length) throw new Error(`section ${q.page} is not the Questões section of topic ${q.topic}`);
          pageId.set(q.page, pg.id);
        }
      }

      // ── the originals: primary topic + approved ───────────────────────────────────────────────────────────────────────────
      for (const q of imp.questions) {
        await tx`update exam_questions set topic_id = ${topicId.get(q.topic)}, topic_status = 'aprovado', topic_note = ${`seção ${q.page}`} where id = ${ex.get(key(q.ed, q.n)).id}`;
      }
      for (const m of moveRows) {
        await tx`update exam_questions set topic_id = ${topicId.get(m.topic)}, topic_status = 'aprovado', topic_note = ${`seção ${m.page} (transferida de ${m.from_page}, ${NOTE})`} where id = ${m.eid}`;
      }

      // ── the records: each at its chronological slot; residents keep their order ───────────────────────────────────────────
      const arrivals = new Map();         // page id → [{k, q?/move}]
      const add = (pid, a) => { if (!arrivals.has(String(pid))) arrivals.set(String(pid), []); arrivals.get(String(pid)).push(a); };
      for (const q of imp.questions) add(pageId.get(q.page), { rank: [edRank(q.ed), q.n], q });
      for (const m of moveRows) add(pageId.get(m.page), { rank: [edRank(m.ed), m.n], move: m });
      const cmp = (a, b) => (a[0] - b[0]) || (a[1] - b[1]);
      const touched = new Set([...arrivals.keys(), ...moveRows.map((m) => String(m.src))]);
      await tx`update quiz_questions set position = position + 10000 where page_id = any(${[...touched]})`;
      for (const m of moveRows) await tx`update quiz_questions set page_id = ${pageId.get(m.page)}, position = 30000 + ${m.n} where id = ${m.qid}`;
      const movedIds = new Set([...moveRows.map((m) => String(m.qid)), ...parked.map((c) => String(c.qid))]);
      for (const pid of touched) {
        const res = (await tx`select q.id, e.edition, e.number from quiz_questions q join exam_questions e on e.id = q.exam_question_id where q.page_id = ${pid} order by q.position`)
          .filter((r) => !movedIds.has(String(r.id))).map((r) => ({ id: r.id, rank: [edRank(r.edition), r.number] }));
        if ((await one(tx`select count(*)::int n from quiz_questions where page_id = ${pid} and exam_question_id is null`)).n) throw new Error(`section ${pid} has a record without its original`);
        const seq = res.map((r) => ({ id: r.id, rank: r.rank }));
        for (const a of (arrivals.get(pid) || []).sort((x, y) => cmp(x.rank, y.rank))) {
          let i = seq.findIndex((r) => !r.arrival && cmp(r.rank, a.rank) > 0);
          if (i === -1) i = seq.length;
          else while (i > 0 && seq[i - 1].arrival && cmp(seq[i - 1].rank, a.rank) > 0) i--;
          seq.splice(i, 0, { ...a, arrival: true });
        }
        for (let i = 0; i < seq.length; i++) {
          const s = seq[i]; const pos = i + 1;
          if (s.q) {
            const q = s.q;
            const r = await one(tx`insert into quiz_questions (page_id, position, question, answers, media_url, explanation_html, exam_question_id)
                values (${pid}, ${pos}, ${q.question}, ${tx.json(q.answers)}, ${mediaUrl(q)}, ${q.explanation_html}, ${ex.get(key(q.ed, q.n)).id}) returning id`);
            out.inserted.push({ edition: q.ed, number: q.n, annulled: q.annulled, section: q.page, topic: q.topic, id: String(r.id), position: pos });
          } else if (s.move) {
            await tx`update quiz_questions set position = ${pos} where id = ${s.move.qid}`;
            out.moved.push({ edition: s.move.ed, number: s.move.n, id: String(s.move.qid), from: s.move.from_page, to: s.move.page, position: pos });
          } else await tx`update quiz_questions set position = ${pos} where id = ${s.id}`;
        }
      }
      await tx`select refresh_topic_incidence()`;

      // ── checks ────────────────────────────────────────────────────────────────────────────────────────────────────────────
      const qAfter = new Map((await qHash()).map((r) => [String(r.id), r]));
      const newIds = new Set(out.inserted.map((r) => r.id));
      check('186 questões cadastradas, uma por original, sem omissão', out.inserted.length === 186 && newIds.size === 186, `${out.inserted.length} registros`);
      const per = await tx`select e.edition, e.number, count(q.id)::int n, count(q.id) filter (where p.status = 'publish')::int pub from exam_questions e
          left join quiz_questions q on q.exam_question_id = e.id left join pages p on p.id = q.page_id group by 1, 2`;
      const perMap = new Map(per.map((r) => [key(r.edition, r.number), r]));
      check('Nenhuma duplicidade: cada uma das 186 tem exatamente um registro, publicado', imp.questions.every((q) => { const r = perMap.get(key(q.ed, q.n)); return r.n === 1 && r.pub === 1; }), 'edição + número');
      const reg = await one(tx`select count(*) filter (where registered)::int reg, count(*)::int total from exam_question_registry`);
      check('Originais cadastrados: 914 → 1.100 (nenhum original sem registro)', regBefore.reg === 914 && reg.reg === 1100 && reg.total === 1100, `${regBefore.reg} → ${reg.reg} de ${reg.total}`);
      const rows = await tx`select q.id, q.question, q.answers, q.explanation_html, q.media_url, q.page_id, q.position, p.slug page, e.edition, e.number, e.annulled, e.topic_id, e.topic_status
          from quiz_questions q join pages p on p.id = q.page_id join exam_questions e on e.id = q.exam_question_id where q.id = any(${[...newIds]})`;
      const rowBy = new Map(rows.map((r) => [key(r.edition, r.number), r]));
      const same = (q) => { const r = rowBy.get(key(q.ed, q.n)); return r && r.question === q.question && JSON.stringify(r.answers) === JSON.stringify(q.answers) && r.explanation_html === q.explanation_html && r.page === q.page && String(r.topic_id) === String(topicId.get(q.topic)) && r.topic_status === 'aprovado'; };
      check('Edição, número, enunciado, alternativas e comentário iguais ao material entregue, na seção e no tema definidos', imp.questions.every(same), `${imp.questions.filter(same).length} de 186`);
      const oneCorrect = rows.every((r) => r.answers.length === 4 && r.answers.filter((a) => a.correct).length === 1);
      check('Quatro alternativas e uma alternativa marcada em cada questão', oneCorrect, '186 questões');
      const anul = rows.filter((r) => r.annulled);
      check('42 anuladas identificadas ("Anulada" no título) e nenhuma não anulada com essa marca', anul.length === 42 && anul.every((r) => / · Anulada<\/strong><\/h3>/.test(r.question)) && rows.filter((r) => !r.annulled).every((r) => !/Anulada<\/strong><\/h3>/.test(r.question)), `${anul.length} anuladas`);
      check('Nenhuma menção a "gabarito preliminar" ou "letra preliminar"', rows.every((r) => !/(gabarito|letra)\s+preliminar/i.test(r.question + r.explanation_html + JSON.stringify(r.answers))), '186 questões');
      check('Estrutura do comentário: Comentário, PEGA REVALIDA e Resumo-chave em todas', rows.every((r) => r.explanation_html.startsWith('<h4>Comentário:</h4>') && r.explanation_html.includes('<h4>PEGA REVALIDA:</h4>') && r.explanation_html.includes('<h4>Resumo-chave:</h4>')), '186 questões');
      const imgs = rows.filter((r) => r.media_url); const tbls = rows.filter((r) => r.question.includes('quiz-table'));
      check('5 figuras e 5 tabelas dos enunciados no lugar', imgs.length === 5 && tbls.length === 5 && withImg.every((q) => rowBy.get(key(q.ed, q.n)).media_url === mediaUrl(q)), `${imgs.length} figuras, ${tbls.length} tabelas`);
      const tAfter = await tx`select t.id, t.slug, t.name, t.incidence_count, t.priority_tier, t.specialty_id, s.slug spec, s.name spec_name from topics t join specialties s on s.id = t.specialty_id`;
      const tA = new Map(tAfter.map((t) => [t.slug, t]));
      check('19 temas novos criados na especialidade definida', imp.new_topics.every((nt) => tA.has(nt.slug) && tA.get(nt.slug).spec === nt.spec && tA.get(nt.slug).name === nt.name) && tAfter.length === topicsBefore.length + 19, `${topicsBefore.length} → ${tAfter.length} temas`);
      const secOk = [];
      for (const nt of imp.new_topics) {
        const pg = await pageBySlug(nt.page);
        const nav = nt.hub ? (await tx`select 1 from nav_items n join pages h on h.id = n.source_page_id where h.slug = ${nt.hub} and n.target_page_id = ${pg.id}`).length === 1 : true;
        secOk.push(pg.status === 'publish' && pg.view === 'quiz' && nav);
      }
      check('Cada tema novo com a sua seção publicada em Questões Revalida (cartão na especialidade)', secOk.every(Boolean), `${secOk.filter(Boolean).length} de 19`);
      const mv = [];
      for (const m of moveRows) {
        const r = await one(tx`select q.id, p.slug page, e.topic_id, (select count(*)::int from quiz_attempts a where a.question_id = q.id) attempts,
            (select count(*)::int from review_schedule r where r.item_type = 'quiz_question' and r.item_id = q.id) reviews, (select count(*)::int from quiz_questions x where x.exam_question_id = e.id) n
            from quiz_questions q join pages p on p.id = q.page_id join exam_questions e on e.id = q.exam_question_id where q.id = ${m.qid}`);
        const b = qBefore.get(String(m.qid)); const a = qAfter.get(String(m.qid));
        mv.push(r.page === m.page && String(r.topic_id) === String(topicId.get(m.topic)) && r.attempts === m.attempts && r.reviews === m.reviews && r.n === 1 && a.h === b.h);
      }
      check('As duas transferências (2023.1 Q93 e 2024.2 Q55): mesmo registro, mesmo conteúdo e histórico, sem duplicidade', mv.every(Boolean), out.moved.map((m) => `${m.edition} Q${m.number}: ${m.from} → ${m.to}`).join('; '));
      const pk = [];
      for (const c of parked) { const r = await one(tx`select p.slug, p.status from quiz_questions q join pages p on p.id = q.page_id where q.id = ${c.qid}`); pk.push(r.slug === c.hold_slug && r.status === 'draft' && qAfter.get(String(c.qid)).h === qBefore.get(String(c.qid)).h); }
      check('Seção Doenças Pulmonares Intersticiais publicada; a cópia antiga não publicada continua não publicada, sem alteração', pk.every(Boolean) && parked.length === 1, `${parked.length} cópia preservada`);
      let untouched = 0, order = true;
      for (const [id, b] of qBefore) { const a = qAfter.get(id); if (a && a.h === b.h && String(a.exam_question_id) === String(b.exam_question_id) && (movedIds.has(id) || String(a.page_id) === String(b.page_id))) untouched++; }
      for (const pid of touched) {
        const cur = (await tx`select id from quiz_questions where page_id = ${pid} order by position`).map((r) => String(r.id)).filter((id) => qBefore.has(id) && !movedIds.has(id));
        const prev = [...qBefore.values()].filter((r) => String(r.page_id) === pid && !movedIds.has(String(r.id))).sort((x, y) => x.position - y.position).map((r) => String(r.id));
        if (cur.join() !== prev.join()) order = false;
        const pos = (await tx`select position from quiz_questions where page_id = ${pid} order by position`).map((r) => r.position);
        if (pos.some((p, i) => p !== i + 1)) order = false;
      }
      check('Nenhuma questão já cadastrada foi alterada ou apagada; as residentes mantêm a ordem', untouched === qBefore.size && qAfter.size === qBefore.size + 186 && order, `${untouched} de ${qBefore.size} idênticas`);
      const incAfter = (await one(tx`select coalesce(sum(incidence_count), 0)::int s from topics`)).s;
      const live = await tx`select topic_id, incidence, tier_by_current_rule tier from topic_incidence_live`;
      const liveBy = new Map(live.map((l) => [String(l.topic_id), l]));
      check('Incidência recalculada automaticamente: 914 → 1.100, igual à contagem dos originais cadastrados', incBefore === 914 && incAfter === 1100 && tAfter.every((t) => liveBy.get(String(t.id)).incidence === t.incidence_count && (liveBy.get(String(t.id)).tier || null) === (t.priority_tier || null)), `${incBefore} → ${incAfter}`);
      for (const t of tAfter) {
        const b = tBefore.get(t.slug); const n0 = b ? b.incidence_count : 0;
        if (n0 !== t.incidence_count) out.incidence.push({ specialty: t.spec_name, topic: t.name, new_topic: !b, before: n0, after: t.incidence_count, tier_before: b ? b.priority_tier : null, tier_after: t.priority_tier });
      }
      const expectDelta = new Map();
      for (const q of imp.questions) expectDelta.set(q.topic, (expectDelta.get(q.topic) || 0) + 1);
      for (const m of moveRows) { expectDelta.set(m.topic, (expectDelta.get(m.topic) || 0) + 1); const src = topicsBefore.find((t) => String(t.id) === String(ex.get(key(m.ed, m.n)).topic_id)); expectDelta.set(src.slug, (expectDelta.get(src.slug) || 0) - 1); }
      const deltaOk = tAfter.every((t) => (t.incidence_count - (tBefore.has(t.slug) ? tBefore.get(t.slug).incidence_count : 0)) === (expectDelta.get(t.slug) || 0));
      check('Cada tema mudou exatamente pelo número de questões que recebeu ou cedeu', deltaOk, `${out.incidence.length} temas com incidência alterada`);
      const quizLinks = await tx`select t.slug, count(*)::int n from topic_content c join topics t on t.id = c.topic_id where c.resource_type = 'quiz' and t.slug = any(${imp.new_topics.map((t) => t.slug)}) group by 1`;
      const linksNow = (await one(tx`select count(*)::int n from topic_content`)).n; const extra = imp.new_topics.reduce((n, t) => n + t.links.length, 0);
      const linksOld = await agg(tx`select md5(coalesce(string_agg(c.id || '|' || c.topic_id || '|' || c.resource_type || '|' || coalesce(c.page_id::text, '') || '|' || coalesce(c.question_filter::text, '') || '|' || coalesce(c.flashcard_group_id::text, ''), '~' order by c.id), '')) h from topic_content c where c.topic_id <> all(${imp.new_topics.map((t) => topicId.get(t.slug))})`);
      check('Meu Plano: os 19 temas novos com Questões; os vínculos existentes sem nenhuma alteração', quizLinks.length === 19 && quizLinks.every((l) => l.n === 1) && linksNow === linksCountBefore + 19 + extra && linksOld === linksBefore, `${linksCountBefore} → ${linksNow} vínculos (${19} de Questões + ${extra} de materiais já publicados)`);
      const tq = await tx`select t.slug, count(*)::int n from topic_question_links l join topics t on t.id = l.topic_id where l.is_primary and t.slug = any(${imp.new_topics.map((t) => t.slug)}) group by 1`;
      const tqBy = new Map(tq.map((r) => [r.slug, r.n]));
      check('Meu Plano enxerga as questões de cada tema novo', imp.new_topics.every((nt) => tqBy.get(nt.slug) === nt.questions.length), imp.new_topics.map((nt) => `${nt.name}: ${tqBy.get(nt.slug) || 0}`).join('; '));
      const noNew = await one(tx`select count(*)::int n from topic_content c where c.topic_id = any(${imp.new_topics.map((t) => topicId.get(t.slug))}) and c.resource_type in ('revalida_up', 'flashcards', 'simulado')`);
      check('Nenhum Revalida Up, Flashcards, AudioCards, MedVoice ou Resumo criado para os temas novos', noNew.n === 0 && (await others()).join() === othersBefore.join(), 'somente vínculos com materiais já publicados');
      const pagesAfter = await tx`select id, slug, title, type, status, view, parent_id, specialty_id from pages`;
      const created = pagesAfter.filter((p) => !pagesBefore.has(String(p.id)));
      const changed = pagesAfter.filter((p) => pagesBefore.has(String(p.id)) && JSON.stringify(pagesBefore.get(String(p.id))) !== JSON.stringify(p));
      const nNew = imp.new_topics.filter((t) => t.page_mode === 'new').length;
      check('Demais conteúdos intactos: Flashcards (incluindo os 50 gratuitos), aulas, páginas, históricos e Revisão', (await others()).join() === othersBefore.join() && created.length === nNew && changed.length === 2 && changed.map((p) => p.slug).sort().join() === 'doencas-pulmonares-intersticiais,rotura-prematura-de-membranas' && changed.every((p) => p.status === 'publish') && pagesAfter.length === pagesBefore.size + nNew,
        `${created.length} seções novas; 2 seções publicadas (rotura-prematura-de-membranas, doencas-pulmonares-intersticiais); nenhuma outra página alterada`);
      out.totals = { questions_before: qBefore.size, questions_after: qAfter.size, registered_before: regBefore.reg, registered_after: reg.reg, incidence_before: incBefore, incidence_after: incAfter, topics_before: topicsBefore.length, topics_after: tAfter.length };
      const failed = out.checks.filter((c) => !c.ok);
      if (failed.length) throw new Error('checks failed: ' + failed.map((c) => `${c.name} [${c.detail}]`).join(' | '));
      if (!APPLY) throw new Rollback();
      out.applied = true;
    });
  } catch (e) {
    if (!(e instanceof Rollback)) { console.error('FAILED - nothing changed:', e.message); for (const c of out.checks) console.error(`  ${c.ok ? 'OK  ' : 'FAIL'} ${c.name} (${c.detail})`); await sql.end(); process.exit(1); }
  }
  await sql.end();
  console.log(`${out.database}: ${out.applied ? 'APPLIED' : 'rehearsed and rolled back'} — ${out.inserted.length} questions, ${out.topics_created.length} topics, ${out.moved.length} transfers`);
  for (const c of out.checks) console.log(`  ${c.ok ? 'OK  ' : 'FAIL'} ${c.name} (${c.detail})`);
  const r = opt('--report'); if (r) fs.writeFileSync(r, JSON.stringify(out, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
