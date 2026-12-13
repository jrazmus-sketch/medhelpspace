#!/usr/bin/env node
// Pré-visualização, Etapa 4 — Flashcards e AudioCards (Karina 2026-12-12, message 1a26bfcb35ea7fdb; scope 2026-12-11):
// scenarios for schema-patch-previa-conteudo-etapa4.sql through the real functions.
// ONE transaction, ROLLED BACK at the end: nothing stays.
// LOCAL HOSTS ONLY (local Supabase 55322 or the production copy 56322) — refuses any other host. Never --prod.
//
//   node scripts/previa-etapa4-cenarios.js [--db postgresql://postgres:postgres@127.0.0.1:55322/postgres]

const fs = require("fs");
const path = require("path");
const postgres = require(path.resolve(__dirname, "../node_modules/postgres"));

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--db") || "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost"].includes(host)) { console.error("refused: local hosts only"); process.exit(2); }

const sql = postgres(url, { max: 1, onnotice: () => {} });
let pass = 0, fail = 0;
const check = (ok, label, detail) => {
  (ok ? pass++ : fail++);
  console.log(`${ok ? "✔" : "✘"} ${label}${detail !== undefined ? ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})` : ""}`);
};
class Rollback extends Error {}
const j = (x) => JSON.stringify(x);

(async () => {
  try {
    await sql.begin(async (t) => {
      const [{ id: editor }] = await t`select id from auth.users order by created_at limit 1`;
      const [{ id: student }] = await t`select id from auth.users order by created_at offset 1 limit 1`;
      const snap = async (pid) => (await t`select content_page_snapshot(${pid}) s`)[0].s;
      const setDraft = async (pid, payload, base = null) => {
        await t`delete from content_drafts where page_id = ${pid}`;
        await t`insert into content_drafts (page_id, payload, base, revision, created_by, updated_by)
                values (${pid}, ${t.json(payload)}, ${base ? t.json(base) : t`content_page_snapshot(${pid})`}, 1, ${editor}, ${editor})`;
      };
      const publish = async (pid, acceptLive = null, kind = null, revision = 1) => {
        try {
          return await t.savepoint(async (s) => ({
            r: (await s`select content_flashcard_draft_publish(${pid}, ${revision}, ${editor}, ${acceptLive ? s.json(acceptLive) : null}, ${kind}) r`)[0].r,
          }));
        } catch (e) { return { err: e }; }
      };
      const fingerprint = async (ids) => ({
        attempts: await t`select id, result, rating from flashcard_attempts where flashcard_item_id = any(${ids}) order by id`,
        progress: await t`select user_id, flashcard_item_id, ease_factor, interval_days, repetitions, due_date from flashcard_progress where flashcard_item_id = any(${ids}) order by 1, 2`,
        reviews: await t`select id, ease_factor, interval_days, due_date, suspended from review_schedule where item_type = 'flashcard' and item_id = any(${ids}) order by id`,
        free: await t`select position, flashcard_item_id from free_flashcard_deck order by position`,
      });

      // Fixture: a published deck with ≥ 2 groups, one with an AudioCard and ≥ 3 cards outside the free deck, and one
      // free-deck card on the same deck.
      const [fx] = await t`
        select p.id as page_id, p.slug, g.id as gid, g.label, g.audiocard_lesson_id as lesson_id
          from pages p join flashcard_groups g on g.page_id = p.id
         where p.type = 'h5p-quiz' and p.track_id = 3 and p.status = 'publish' and p.slug not like 'retirados-%'
           and g.audiocard_lesson_id is not null
           and (select count(*) from flashcard_items f where f.group_id = g.id
                 and not exists (select 1 from free_flashcard_deck d where d.flashcard_item_id = f.id)) >= 3
           and (select count(*) from flashcard_groups g2 where g2.page_id = p.id) >= 2
           and exists (select 1 from free_flashcard_deck d join flashcard_items f on f.id = d.flashcard_item_id where f.page_id = p.id)
           and not exists (select 1 from content_drafts c where c.page_id = p.id)
         order by p.id limit 1`;
      check(!!fx, "fixture: a published deck with an AudioCard group and a free-deck card", fx && { page: fx.page_id, group: fx.gid });
      const pid = Number(fx.page_id);
      const base = await snap(pid);

      // ── F1 snapshot ──
      check(Array.isArray(base.groups) && Array.isArray(base.cards) && base.cards.length > 0
            && base.cards.every((c) => base.groups.some((g) => g.key === c.group_key)),
        "F1 a deck's snapshot carries its groups and cards (stored order)", { groups: base.groups.length, cards: base.cards.length });
      const [{ s: lessonSnap }] = await t`select content_page_snapshot(p.id) s from pages p where p.type = 'plain-content' order by p.id limit 1`;
      const [{ s: quizSnap }] = await t`select content_page_snapshot(p.id) s from pages p where p.type = 'h5p-quiz' and p.track_id is distinct from 3 order by p.id limit 1`;
      check(!("cards" in lessonSnap) && !("cards" in quizSnap) && "questions" in quizSnap,
        "F1 every other page keeps exactly its earlier snapshot shape (no cards)");

      // Cards of the AudioCard group outside the free deck.
      const inGroup = base.cards.filter((c) => Number(c.group_key) === Number(fx.gid));
      const freeIds = new Set((await t`select flashcard_item_id::int i from free_flashcard_deck`).map((r) => r.i));
      const nonFree = inGroup.filter((c) => !freeIds.has(Number(c.id)));
      const [A, B, C] = nonFree;
      const otherGroup = base.groups.find((g) => Number(g.id) !== Number(fx.gid));

      // A study record on B (the card that will be retired) for the student, to prove nothing is lost.
      await t`insert into flashcard_attempts (user_id, flashcard_item_id, result, rating, session_id) values (${student}, ${B.id}, 'correct', 'good', gen_random_uuid())`;
      await t`insert into flashcard_progress (user_id, flashcard_item_id, ease_factor, interval_days, repetitions, due_date)
              values (${student}, ${B.id}, 2.5, 6, 2, current_date + 6) on conflict do nothing`;
      await t`insert into review_schedule (user_id, item_type, item_id, ease_factor, interval_days, repetitions, due_date)
              values (${student}, 'flashcard', ${B.id}, 2.5, 6, 2, current_date + 6) on conflict do nothing`;
      const tracked = [Number(A.id), Number(B.id), Number(C.id)];
      const before = await fingerprint(tracked);
      const [bReview] = await t`select id, interval_days, due_date from review_schedule where item_type = 'flashcard' and item_id = ${B.id} and user_id = ${student}`;
      const [{ body: audioBefore }] = await t`select body_html as body from lessons where id = ${fx.lesson_id}`;
      const [{ n: logBefore }] = await t`select count(*)::int n from flashcard_item_changes`;

      // ── the draft: edit A, swap A/C order, move C… keep in group; add a card; add a group with a card; retire B ──
      const edited = `${A.text} (editado no teste)`;
      const cards = [];
      for (const c of base.cards) {
        if (Number(c.id) === Number(B.id)) continue;               // B removed → retirados
        if (Number(c.id) === Number(A.id)) continue;               // A placed after C below
        cards.push(c);
        if (Number(c.id) === Number(C.id)) cards.push({ ...A, text: edited });
      }
      cards.push({ id: null, group_key: String(fx.gid), text: "Cartão novo do teste?", answer: "Resposta nova.", image_url: null, tip: null });
      const groups = [...base.groups, { id: null, key: "novo-1", label: "Grupo novo do teste" }];
      cards.push({ id: null, group_key: "novo-1", text: "Pergunta do grupo novo?", answer: "Resposta do grupo novo.", image_url: null, tip: null });
      const payload = { ...base, groups, cards };

      // ── F2 AudioCard preview: the text the draft would produce, nothing kept ──
      await setDraft(pid, payload);
      const [{ r: prev }] = await t`select content_flashcard_draft_audiocards(${pid}) r`;
      const ac = prev.ok && prev.audiocards.find((x) => Number(x.group_id) === Number(fx.gid));
      check(prev.ok && ac && ac.changed === true && ac.draft_html.includes("editado no teste") && !ac.html.includes("editado no teste"),
        "F2 AudioCard preview: the group's text as it will be after publishing (same rule as today)");
      const [{ body: audioAfterPreview }] = await t`select body_html as body from lessons where id = ${fx.lesson_id}`;
      const [{ n: logAfterPreview }] = await t`select count(*)::int n from flashcard_item_changes`;
      check(audioAfterPreview === audioBefore && logAfterPreview === logBefore && j(await snap(pid)) === j(base),
        "F2 the preview keeps nothing: cards, change log and AudioCard text unchanged");

      // ── F3 refusals, nothing written ──
      {
        const freeCard = base.cards.find((c) => freeIds.has(Number(c.id)));
        await setDraft(pid, { ...base, cards: base.cards.filter((c) => c.id !== freeCard.id) });
        const { r } = await publish(pid);
        const [{ pos }] = await t`select position as pos from free_flashcard_deck where flashcard_item_id = ${freeCard.id}`;
        check(r && r.ok === false && r.error === "FREE_DECK_CARD" && r.free_positions.includes(pos) && j(await snap(pid)) === j(base),
          "F3 a card of the free 50-card deck cannot leave the deck (refused, nothing written)", r && r.error);
      }
      {
        await setDraft(pid, { ...base, groups: base.groups.map((g) => (g.id === otherGroup.id ? { ...g, label: `${g.label} X` } : g)) });
        const { r: r1 } = await publish(pid);
        await setDraft(pid, { ...base, groups: base.groups.filter((g) => g.id !== otherGroup.id),
                              cards: base.cards.filter((c) => c.group_key !== otherGroup.key) });
        const { r: r2 } = await publish(pid);
        check(r1 && r1.error === "INVALID_GROUP" && r2 && r2.error === "GROUP_REMOVED" && j(await snap(pid)) === j(base),
          "F3 an existing group's label (topics.name) is not renamed and a group is not removed here", [r1 && r1.error, r2 && r2.error]);
      }
      {
        await setDraft(pid, { ...base, cards: [...base.cards, { id: null, group_key: String(fx.gid), text: " ", answer: "x" }] });
        const { r } = await publish(pid);
        check(r && r.error === "INVALID_CARD" && r.position === base.cards.length + 1, "F3 a card without front or back is refused (position named)");
      }
      {
        await setDraft(pid, payload);
        const { r } = await publish(pid, null, null, 2);
        check(r && r.error === "DRAFT_CHANGED", "F3 a stale revision is refused");
        await setDraft(pid, { ...base, page: { ...base.page, title: `${base.page.title}` } }, { ...base, cards: base.cards.slice(1) });
        const { r: r2 } = await publish(pid);
        check(r2 && r2.error === "BASE_CHANGED" && r2.live && r2.base, "F3 a deck changed after the draft began stops the publication (BASE_CHANGED)");
        const { r: r3 } = await publish(pid, { ...base, cards: [] });
        check(r3 && r3.error === "BASE_CHANGED", "F3 only the exact live state the editor saw can be accepted");
      }

      // ── F4 publish ──
      await setDraft(pid, payload);
      const { r: pub, err } = await publish(pid, null, "editorial");
      check(pub && pub.ok === true && pub.version >= 1, "F4 published", err ? err.message : pub);
      const after = await snap(pid);
      const ids = (s) => s.cards.map((c) => Number(c.id));
      check(ids(after).includes(Number(A.id)) && ids(after).includes(Number(C.id)) && !ids(after).includes(Number(B.id)),
        "F4 cards kept by id; the removed card left the deck");
      const cardA = after.cards.find((c) => Number(c.id) === Number(A.id));
      const iA = after.cards.findIndex((c) => Number(c.id) === Number(A.id));
      const iC = after.cards.findIndex((c) => Number(c.id) === Number(C.id));
      check(cardA.text === edited && iA === iC + 1, "F4 the edited text and the new order are published");
      const newGroup = after.groups.find((g) => g.label === "Grupo novo do teste");
      check(!!newGroup && after.cards.some((c) => c.group_key === newGroup.key && c.text === "Pergunta do grupo novo?")
            && after.cards.some((c) => c.group_key === String(fx.gid) && c.text === "Cartão novo do teste?"),
        "F4 the new card and the new group with its card are published");
      const [ret] = await t`select f.page_id, p.slug, g.label from flashcard_items f join pages p on p.id = f.page_id join flashcard_groups g on g.id = f.group_id where f.id = ${B.id}`;
      check(ret.slug === `retirados-${fx.slug}` && ret.label === fx.label,
        "F4 the removed card moved to retirados-<deck> in a group with the same label (never deleted)", ret);
      const afterFp = await fingerprint(tracked);
      // The retired card's Revisão rows are suspended (kept as they are); everything else is unchanged.
      const expectRetired = { ...before, reviews: before.reviews.map((r) => (Number(r.id) === Number(bReview.id) ? { ...r, suspended: true } : r)) };
      check(j(afterFp) === j(expectRetired), "F4 answers, progress, the free 50-card deck unchanged; the retired card's Revisão row suspended, not reset");
      check(afterFp.reviews.every((r) => Number(r.id) !== Number(bReview.id) || (r.suspended && r.interval_days === bReview.interval_days && String(r.due_date) === String(bReview.due_date))),
        "F4 a retired card no longer comes up in Revisão; its interval and date are kept");
      const logs = await t`select item_id::int, op, change_kind, source, changed_by from flashcard_item_changes order by id desc limit 20`;
      const mine = logs.filter((l) => l.source === "page_editor");
      check(mine.some((l) => l.item_id === Number(A.id) && l.op === "update" && l.change_kind === "editorial" && l.changed_by === editor)
            && !mine.some((l) => l.item_id === Number(C.id)),
        "F4 the change log records the real edit (author, kind, source) and nothing for a card that only moved");
      const [{ body: audioAfter }] = await t`select body_html as body from lessons where id = ${fx.lesson_id}`;
      check(audioAfter !== audioBefore && audioAfter === ac.draft_html,
        "F4 the AudioCard text was regenerated at publication, exactly as the preview showed");
      const [ver] = await t`select * from content_versions where page_id = ${pid} order by version desc limit 1`;
      const [{ n: drafts }] = await t`select count(*)::int n from content_drafts where page_id = ${pid}`;
      check(j(ver.before_snapshot) === j(base) && j(ver.after_snapshot) === j(after) && ver.retired_card_ids.map(Number).includes(Number(B.id))
            && ver.source === "editor" && drafts === 0,
        "F4 version kept (before / after, retired cards) and draft deleted");

      // ── F5 restore the previous version: the retired card comes back, same id ──
      {
        const [{ r }] = await t`select content_version_to_draft(${pid}, ${ver.version}, ${editor}) r`;
        const { r: pub2, err: e2 } = await publish(pid);
        const restored = await snap(pid);
        const [{ pg }] = await t`select page_id as pg from flashcard_items where id = ${B.id}`;
        const restoredNonNew = restored.cards.filter((c) => !["Cartão novo do teste?", "Pergunta do grupo novo?"].includes(c.text));
        check(r.ok && pub2 && pub2.ok && Number(pg) === pid && j(restoredNonNew.map((c) => [c.id, c.text])) === j(base.cards.map((c) => [c.id, c.text])),
          "F5 restoring the version brings the retired card back (same id) and the earlier texts and order", e2 ? e2.message : pub2);
        const [v2] = await t`select source, restored_from from content_versions where page_id = ${pid} order by version desc limit 1`;
        check(v2.source === "restore" && v2.restored_from === ver.version && j(await fingerprint(tracked)) === j(before),
          "F5 recorded as a restore; study records still unchanged");
      }

      // ── F8 (with Etapa 6) the version history restores a deck: cards back by id, free deck kept ──
      const [{ has6 }] = await t`select to_regproc('public.content_version_restore_to_draft') is not null as has6`;
      if (has6) {
        const [{ r }] = await t`select content_version_restore_to_draft(${pid}, ${ver.version}, ${editor}, false) r`;
        const { r: pub3, err: e3 } = await publish(pid);
        const now = await snap(pid);
        const want = ver.after_snapshot.cards.map((c) => Number(c.id));
        const got = now.cards.map((c) => Number(c.id));
        const freeNow = (await t`select flashcard_item_id::bigint id from free_flashcard_deck`).map((x) => Number(x.id));
        check(r.ok && r.cards_returning >= 1 && pub3 && pub3.ok
              && want.every((id) => got.includes(id)) && got.every((id) => want.includes(id) || freeNow.includes(id)),
          "F8 Histórico de versões restores a deck version: retired cards return by id, nothing else invented",
          e3 ? e3.message : { r: { ok: r.ok, error: r.error, ret: r.cards_returning, rec: r.cards_recreated }, pub: pub3 && pub3.error });
        // The restored version is the one F4 published (card B retired): B's Revisão row is suspended again, kept as is.
        const wantF8 = { ...before, reviews: before.reviews.map((x) => (Number(x.id) === Number(bReview.id) ? { ...x, suspended: true } : x)) };
        check(j(await fingerprint(tracked)) === j(wantF8),
          "F8 study records and the free deck unchanged after the restore; the card that version retired is out of Revisão again");
      }

      // ── F7 protected audio ──
      {
        const lid = Number(fx.lesson_id);
        const [{ audio_url: prevUrl }] = await t`select audio_url from lessons where id = ${lid}`;
        const tryWrite = async (fn) => { try { await t.savepoint(fn); return null; } catch (e) { return e.message; } };
        const e1 = await tryWrite((s) => s`update lessons set audio_url = 'rascunho-audio:pagina-1/1-00000000000000000000000000000000-x.mp3' where id = ${lid}`);
        check(/DRAFT_AUDIO_NOT_PUBLISHED/.test(e1 || ""), "F7 a protected-audio reference can never be written into a lesson", e1);

        // A draft page whose lesson names a protected audio: the publication refuses it (it must be copied first).
        const [lp] = await t`select p.id from pages p join lessons l on l.page_id = p.id
                              where p.type in ('text-lesson','audio-lesson') and p.track_id is distinct from 2
                                and not exists (select 1 from content_drafts d where d.page_id = p.id) limit 1`;
        const lsnap = await snap(lp.id);
        const withRef = { ...lsnap, lessons: lsnap.lessons.map((l, i) => (i === 0 ? { ...l, audio_url: "rascunho-audio:pagina-1/1-00000000000000000000000000000000-x.mp3" } : l)) };
        await setDraft(lp.id, withRef, lsnap);
        const e2 = await tryWrite((s) => s`select content_draft_publish(p_page_id => ${lp.id}::bigint, p_revision => 1, p_user => ${editor}::uuid)`);
        check(/DRAFT_AUDIO_NOT_PUBLISHED/.test(e2 || "") && j(await snap(lp.id)) === j(lsnap),
          "F7 a draft that still names a protected audio is not published (page unchanged)", e2);
        await t`delete from content_drafts where page_id = ${lp.id}`;

        const pubPending = async (u) => (await t`select lesson_audio_pending_publish(${lid}, ${u}, ${editor}) r`)[0].r;
        const r0 = await pubPending("https://cdn.test/admin-audio/x/novo.mp3");
        check(r0.ok === false && r0.error === "NO_PENDING", "F7 nothing to publish without a pending audio");
        await t`insert into lesson_audio_pending (lesson_id, storage_path, filename, uploaded_by) values (${lid}, 'aula-1/1-x.mp3', 'novo.mp3', ${editor})`;
        const rBad = await pubPending("rascunho-audio:aula-1/1-x.mp3");
        check(rBad.ok === false && rBad.error === "INVALID", "F7 a pending audio is published only to a public address");
        const [{ audio_url: stillPrev }] = await t`select audio_url from lessons where id = ${lid}`;
        check(stillPrev === prevUrl, "F7 while pending, students keep the published audio");
        const newUrl = "https://cdn.test/admin-audio/x/novo.mp3";
        const r1 = await pubPending(newUrl);
        const [{ audio_url: nowUrl }] = await t`select audio_url from lessons where id = ${lid}`;
        const hist = await t`select previous_url, new_url, source, changed_by from lesson_audio_history where lesson_id = ${lid} order by id desc limit 1`;
        const [{ n: pendLeft }] = await t`select count(*)::int n from lesson_audio_pending where lesson_id = ${lid}`;
        check(r1.ok && r1.storage_path === "aula-1/1-x.mp3" && nowUrl === newUrl && hist[0].previous_url === prevUrl
              && hist[0].source === "audio_pendente" && hist[0].changed_by === editor && pendLeft === 0,
          "F7 Publicar áudio: lesson points at the new address, history keeps the previous one, pending row gone");

        const restore = async (u) => (await t`select lesson_audio_restore(${lid}, ${u}, ${editor}) r`)[0].r;
        const rx = await restore("https://elsewhere.test/qualquer.mp3");
        const rc = await restore(newUrl);
        check(rx.error === "NOT_IN_HISTORY" && rc.error === "ALREADY_CURRENT", "F7 restore accepts only an earlier address of this lesson");
        if (prevUrl) {
          const rr = await restore(prevUrl);
          const [{ audio_url: back }] = await t`select audio_url from lessons where id = ${lid}`;
          const [h2] = await t`select source, previous_url from lesson_audio_history where lesson_id = ${lid} order by id desc limit 1`;
          check(rr.ok && back === prevUrl && h2.source === "restauracao" && h2.previous_url === newUrl,
            "F7 the previous recording is restored and the change recorded");
        }
        const [g] = await t`select has_function_privilege('authenticated', 'public.lesson_audio_restore(bigint,text,uuid)', 'execute') a,
                                   has_function_privilege('anon', 'public.lesson_audio_pending_publish(bigint,text,uuid)', 'execute') b,
                                   has_table_privilege('authenticated', 'public.lesson_audio_pending', 'select') c,
                                   (select public from storage.buckets where id = 'audio-rascunho') pub`;
        check(!g.a && !g.b && !g.c && g.pub === false, "F7 server only: no browser role reaches the functions or tables; the bucket is private", g);
      }

      // ── F6 rollback file ──
      {
        const rb = fs.readFileSync(path.join(__dirname, "..", "schema-patch-previa-conteudo-etapa4-rollback.sql"), "utf8")
          .replace(/^\s*BEGIN;\s*$/m, "").replace(/^\s*COMMIT;\s*$/m, "");
        let refused = false;
        await setDraft(pid, base);
        try { await t.savepoint(async (s) => { await s.unsafe(rb); }); } catch (e) { refused = /Flashcards draft exists/.test(e.message); }
        await t`delete from content_drafts where page_id = ${pid}`;
        let ok = null;
        try {
          await t.savepoint(async (s) => {
            await s.unsafe(rb);
            const [{ s: sn }] = await s`select content_page_snapshot(${pid}) s`;
            const [{ n }] = await s`select count(*)::int n from pg_proc where proname like 'content_flashcard_%'`;
            if ("cards" in sn || n !== 0) throw new Error(`rollback incomplete ${n}`);
            throw new Rollback();
          });
        } catch (e) { ok = e instanceof Rollback ? null : e.message; }
        check(refused && ok === null, "F6 rollback refuses while a deck draft exists, then restores the Etapa 3 snapshot", ok);
      }

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) { console.error(e); fail++; }
  } finally {
    await sql.end();
    console.log(`\n${pass} passed, ${fail} failed — rolled back, nothing stays`);
    process.exitCode = fail ? 1 : 0;
  }
})();
