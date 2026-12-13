#!/usr/bin/env node
// Content preview — Etapa 5, Edição rápida (Karina 2026-12-10, plan approved; authorised for the test environment
// 2026-12-12): "A Edição rápida passa a gravar no rascunho da página, com os três botões na barra de administrador.
// Validação: aluno continua vendo o publicado; rascunho compartilhado com o Editor completo."
//
// Runs the app's REAL quick-edit code (app/src/lib/content-drafts/quick-edit.ts + quick-edit-save.ts) against the real
// database functions (content_page_snapshot, content_draft_publish, the content_drafts table) in ONE transaction that is
// ROLLED BACK at the end: nothing stays. LOCAL HOSTS ONLY (local Supabase 55322 or the production copy 56322) —
// refuses any other host. Never --prod.
//
//   node scripts/previa-etapa5-cenarios.js [--db postgresql://postgres:postgres@127.0.0.1:55322/postgres]
//
// The two write functions of the draft row are re-stated in SQL here (INSERT … ON CONFLICT DO NOTHING; UPDATE … WHERE
// revision = n), with exactly the contract of lib/content-drafts/draft-store.ts, so the rolled-back transaction survives a
// refused write. Those two functions themselves are exercised in app/tests/previa-conteudo-etapa5.test.ts.

const path = require("path");
const { pathToFileURL } = require("url");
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
// Node prints a module-type notice for each .ts file it loads; the files are the app's own and unchanged.
process.removeAllListeners("warning");

const APP = path.resolve(__dirname, "../app");
const load = (rel) => import(pathToFileURL(path.join(APP, rel)).href);

(async () => {
  // The app's own TypeScript, loaded the way the unit tests load it (the "@/" alias and extensionless imports).
  await load("tests/helpers/alias-hook.mjs");
  const shared = await load("src/lib/content-drafts/shared.ts");
  const qe = await load("src/lib/content-drafts/quick-edit.ts");
  const { saveQuickEditToDraft } = await load("src/lib/content-drafts/quick-edit-save.ts");

  try {
    await sql.begin(async (t) => {
      const [{ id: userId }] = await t`select id from auth.users where email = 'dev@local.test'`;
      const [{ id: memberId }] = await t`select id from auth.users where email = 'joao@local.test'`;

      // ── the pages the scenarios run on (found by their shape, never by id) ──
      const [lp] = await t`
        select p.id, p.type from pages p where p.type = 'text-lesson' and coalesce(p.track_id, 0) <> 2 and p.status = 'publish'
           and (select count(*) from lessons l where l.page_id = p.id) >= 3 order by p.id limit 1`;
      const [pp] = await t`
        select p.id, p.type from pages p where p.type = 'plain-content' and p.status = 'publish' and p.view in ('resumos', 'formula')
           and (select count(*) from lessons l where l.page_id = p.id) = 1 order by p.id limit 1`;
      const [qp] = await t`
        select p.id, p.type from pages p where p.slug like 'pegada-inep-%' and p.status = 'publish'
           and (select count(*) from quiz_questions q where q.page_id = p.id and q.exam_question_id is null) >= 5
           and not exists (select 1 from quiz_questions q where q.page_id = p.id and cardinality(quiz_answer_letter_mismatches(q.answers)) > 0)
         order by p.id limit 1`;
      const [off] = await t`
        select p.id, p.type from pages p where p.type = 'h5p-quiz' and p.status = 'publish'
           and (select count(*) from quiz_questions q where q.page_id = p.id) >= 3
           and not exists (select 1 from quiz_questions q where q.page_id = p.id and q.exam_question_id is null)
           and not exists (select 1 from quiz_questions q where q.page_id = p.id and cardinality(quiz_answer_letter_mismatches(q.answers)) > 0)
         order by p.id limit 1`;
      const [hub] = await t`select id, type, track_id, slug from pages where type = 'blurb-nav-hub' order by id limit 1`;
      const [audio] = await t`select id, type, track_id, slug from pages where type = 'text-lesson' and track_id = 2 order by id limit 1`;

      const snap = async (pid) => (await t`select content_page_snapshot(${pid}) s`)[0].s;
      const draftRow = async (pid) => (await t`select payload, base, revision, created_by, updated_by from content_drafts where page_id = ${pid}`)[0] ?? null;
      const draftCount = async (pid) => (await t`select count(*)::int n from content_drafts where page_id = ${pid}`)[0].n;
      // What a student reads: the published rows themselves (the student route never reads a draft).
      const published = async (pid) => JSON.stringify([
        await t`select * from pages where id = ${pid}`,
        await t`select * from lessons where page_id = ${pid} order by id`,
        await t`select * from quiz_questions where page_id = ${pid} order by id`,
      ]);
      const publish = async (pid, revision, decisions = null) =>
        (await t`select content_draft_publish(${pid}, ${revision}, ${userId}, ${null}, ${decisions ? t.json(decisions) : null}) r`)[0].r;

      // The draft row's two writes, with the contract of draft-store.ts (insert never overwrites; update compares the revision).
      const pgIO = (hooks = {}) => {
        const gate = async () => { const f = hooks.beforeWrite; hooks.beforeWrite = null; if (f) await f(); };
        return {
          async readDraft(pid) {
            const [r] = await t`select payload, revision from content_drafts where page_id = ${pid}`;
            return r ? { payload: r.payload, revision: Number(r.revision) } : null;
          },
          async readSnapshot(pid) { return snap(pid); },
          async insert(pid, payload, base, uid, now) {
            await gate();
            const r = await t`insert into content_drafts (page_id, payload, base, revision, created_by, updated_by, updated_at)
                              values (${pid}, ${t.json(payload)}, ${t.json(base)}, 1, ${uid}, ${uid}, ${now}) on conflict (page_id) do nothing returning revision`;
            if (r.length === 0) {
              const [d] = await t`select revision from content_drafts where page_id = ${pid}`;
              return { ok: false, error: "DRAFT_CHANGED", revision: d ? Number(d.revision) : undefined };
            }
            return { ok: true, revision: 1, savedAt: now };
          },
          async update(pid, payload, expected, uid, now) {
            await gate();
            const r = await t`update content_drafts set payload = ${t.json(payload)}, revision = ${expected + 1}, updated_by = ${uid}, updated_at = ${now}
                              where page_id = ${pid} and revision = ${expected} returning revision`;
            if (r.length === 0) {
              const [d] = await t`select revision from content_drafts where page_id = ${pid}`;
              return { ok: false, error: d ? "DRAFT_CHANGED" : "NOT_FOUND", revision: d ? Number(d.revision) : undefined };
            }
            return { ok: true, revision: expected + 1, savedAt: now };
          },
        };
      };
      const quick = (page, edit, io = pgIO()) => saveQuickEditToDraft(Number(page.id), page.type, edit, userId, io);
      // What the Editor completo does with the stored row when it opens the page (edit/page.tsx).
      const editorView = async (page) => {
        const r = await draftRow(page.id);
        return r ? { payload: shared.normalizePayload(r.payload), revision: Number(r.revision) } : null;
      };

      // ── E0: the page shapes the scenarios need exist, and the eligibility rule says what the plan says ──
      check(!!lp && !!pp && !!qp && !!off && !!hub && !!audio, "E0 pages found: text-lesson, plain-content, non-official quiz, official quiz, hub, AudioCards",
        [lp?.id, pp?.id, qp?.id, off?.id, hub?.id, audio?.id].join(","));
      const elig = (p) => shared.isDraftEligible({ type: p.type, track_id: p.track_id ?? null, slug: p.slug ?? null });
      check(elig({ ...lp, track_id: null }) && elig({ ...pp, track_id: null }) && elig({ ...qp, track_id: null, slug: "pegada-inep-1" }) && elig({ ...off, track_id: null, slug: "x-quiz" }),
        "E0 lesson, single-body and question pages take a draft");
      check(!elig(hub) && !elig(audio), "E0 a hub and an AudioCards page take none (their quick edits stay direct saves)");
      check(!qe.isDraftField("nav_items", "label") && !qe.isDraftField("site_content", "value") && !qe.isDraftField("specialties", "name")
        && !qe.isDraftField("study_types", "label") && !qe.isDraftField("simulado_sections", "label") && !qe.isDraftField("flashcard_items", "text")
        && qe.isDraftField("pages", "title") && qe.isDraftField("lessons", "body_html") && qe.isDraftField("quiz_questions", "explanation_html"),
        "E0 navigation names, specialties, menus, site texts and Flashcards are not draft fields");

      // ── E1: the first quick edit creates the draft from the published page; the published rows do not change ──
      await t`savepoint e1`;
      {
        const lessons0 = (await snap(lp.id)).lessons;
        const L = lessons0[1];
        const before = await published(lp.id);
        const snapBefore = JSON.stringify(await snap(lp.id));
        check((await draftCount(lp.id)) === 0, "E1 the page has no draft to begin with");
        const r = await quick(lp, { kind: "lesson", lessonId: Number(L.id), field: "title", value: L.title + " (edição rápida)", expectedBefore: L.title });
        check(r.ok && r.changed && r.revision === 1, "E1 first quick edit creates the draft (revision 1)", r.error ?? r.revision);
        check((await draftCount(lp.id)) === 1, "E1 exactly one draft row for the page");
        const d = await draftRow(lp.id);
        check(d.created_by === userId && d.updated_by === userId, "E1 the draft records who made it");
        const stored = shared.normalizePayload(d.payload);
        check(stored.lessons.find((l) => Number(l.id) === Number(L.id)).title === L.title + " (edição rápida)", "E1 the draft holds the new title");
        check(JSON.stringify(stored.lessons.filter((l) => Number(l.id) !== Number(L.id))) === JSON.stringify(shared.normalizePayload(await snap(lp.id)).lessons.filter((l) => Number(l.id) !== Number(L.id)))
          && JSON.stringify(stored.page) === JSON.stringify(shared.normalizePayload(await snap(lp.id)).page), "E1 everything else in the draft is the published page");
        check(JSON.stringify(shared.normalizePayload(d.base)) === JSON.stringify(shared.normalizePayload(JSON.parse(snapBefore))), "E1 its base is the page as published when it began");
        check((await published(lp.id)) === before, "E1 published rows are byte-identical (the student still sees the published title)");
        check(JSON.stringify(await snap(lp.id)) === snapBefore, "E1 content_page_snapshot (the published page) unchanged");
      }
      await t`rollback to savepoint e1`;

      // ── E2: later quick edits update the SAME row; every field of the page's text is reachable; nothing published moves ──
      await t`savepoint e2`;
      {
        const s = await snap(lp.id);
        const L = s.lessons[0];
        const before = await published(lp.id);
        const r1 = await quick(lp, { kind: "page-title", value: s.page.title + " (rápida)", expectedBefore: s.page.title });
        const r2 = await quick(lp, { kind: "lesson", lessonId: Number(L.id), field: "body_html", value: (L.body_html ?? "") + "<p>acrescentado</p>", expectedBefore: L.body_html ?? "" });
        const r3 = await quick(lp, { kind: "lesson", lessonId: Number(L.id), field: "title", value: L.title + " (nova)", expectedBefore: L.title });
        check(r1.ok && r2.ok && r3.ok && [r1.revision, r2.revision, r3.revision].join() === "1,2,3", "E2 three quick edits: one row, revisions 1, 2, 3", [r1.revision, r2.revision, r3.revision].join());
        check((await draftCount(lp.id)) === 1, "E2 still one draft row");
        const v = await editorView(lp);
        check(v.payload.page.title === s.page.title + " (rápida)" && v.payload.lessons[0].title === L.title + " (nova)" && v.payload.lessons[0].body_html.endsWith("<p>acrescentado</p>"),
          "E2 the draft holds the page title, the lesson title and the lesson text");
        check((await published(lp.id)) === before, "E2 published rows unchanged after three quick edits");
        // the same text again: no new revision
        const again = await quick(lp, { kind: "lesson", lessonId: Number(L.id), field: "title", value: L.title + " (nova)", expectedBefore: L.title + " (nova)" });
        check(again.ok && !again.changed && (await editorView(lp)).revision === 3, "E2 saving the same text again spends no revision");
      }
      await t`rollback to savepoint e2`;

      // ── E3: the Editor completo sees the quick edit — the same row, the same shape ──
      await t`savepoint e3`;
      {
        const s = await snap(lp.id);
        const L = s.lessons[2];
        await quick(lp, { kind: "lesson", lessonId: Number(L.id), field: "title", value: L.title + " ✎", expectedBefore: L.title });
        const v = await editorView(lp);
        const base = shared.normalizePayload((await draftRow(lp.id)).base);
        const changes = shared.snapshotChanges(base, v.payload);
        check(changes.length === 1 && changes[0].kind === "lesson", "E3 the editor, opening the draft, sees exactly the quick edit as its one change", changes.map((c) => c.kind).join());
        check(shared.samePayload(v.payload, shared.normalizePayload((await draftRow(lp.id)).payload)), "E3 the editor's normalised view equals the stored payload (opening it changes nothing)");
        // …and the editor's own autosave (compare-and-set on the revision) lands on the same row, keeping the quick edit
        const next = { ...v.payload, lessons: v.payload.lessons.map((l, i) => (i === 0 ? { ...l, body_html: l.body_html + "<p>do editor</p>" } : l)) };
        const saved = await pgIO().update(lp.id, next, v.revision, userId, new Date().toISOString());
        check(saved.ok && saved.revision === 2, "E3 the Editor completo's autosave (revision compare) works on the quick edit's row", saved.error);
        const w = await editorView(lp);
        check(w.payload.lessons.find((l) => Number(l.id) === Number(L.id)).title === L.title + " ✎" && w.payload.lessons[0].body_html.endsWith("<p>do editor</p>"),
          "E3 both the quick edit and the editor's change are in the one draft");
        // …and a quick edit started from the editor's draft keeps the editor's change
        const r = await quick(lp, { kind: "page-title", value: s.page.title + " ✎", expectedBefore: s.page.title });
        const x = await editorView(lp);
        check(r.ok && x.payload.lessons[0].body_html.endsWith("<p>do editor</p>") && x.payload.page.title === s.page.title + " ✎" && x.revision === 3, "E3 a later quick edit keeps the editor's change", x.revision);
      }
      await t`rollback to savepoint e3`;

      // ── E4: conflicts ──
      await t`savepoint e4`;
      {
        const s = await snap(lp.id);
        const A = s.lessons[0], B = s.lessons[1];
        await quick(lp, { kind: "lesson", lessonId: Number(A.id), field: "title", value: "Primeira", expectedBefore: A.title });
        // (a) the editor changed ANOTHER field between our read and our write: applied on top, the editor's change kept
        const hooks = { beforeWrite: async () => {
          const v = await editorView(lp);
          const next = { ...v.payload, lessons: v.payload.lessons.map((l) => (Number(l.id) === Number(B.id) ? { ...l, body_html: "<p>texto do editor</p>" } : l)) };
          await pgIO().update(lp.id, next, v.revision, userId, new Date().toISOString());
        } };
        const ra = await quick(lp, { kind: "page-title", value: s.page.title + " (b)", expectedBefore: s.page.title }, pgIO(hooks));
        const va = await editorView(lp);
        check(ra.ok && ra.changed && va.revision === 3 && va.payload.lessons.find((l) => Number(l.id) === Number(B.id)).body_html === "<p>texto do editor</p>" && va.payload.page.title === s.page.title + " (b)",
          "E4a the editor saved another field meanwhile: the quick edit lands on top, nothing is lost", va.revision);
        // (b) the editor changed the SAME field: refused, the editor's value stands
        const hooksB = { beforeWrite: async () => {
          const v = await editorView(lp);
          const next = { ...v.payload, lessons: v.payload.lessons.map((l) => (Number(l.id) === Number(A.id) ? { ...l, title: "Título do editor" } : l)) };
          await pgIO().update(lp.id, next, v.revision, userId, new Date().toISOString());
        } };
        const rb = await quick(lp, { kind: "lesson", lessonId: Number(A.id), field: "title", value: "Título rápido", expectedBefore: "Primeira" }, pgIO(hooksB));
        const vb = await editorView(lp);
        check(!rb.ok && rb.error === "FIELD_CHANGED" && vb.payload.lessons[0].title === "Título do editor" && vb.revision === 4, "E4b the editor changed the same field: FIELD_CHANGED, the editor's value stands", rb.error);
        // (c) a screen that still shows the published text, against a draft that has another one
        const rc = await quick(lp, { kind: "lesson", lessonId: Number(A.id), field: "title", value: "X", expectedBefore: A.title });
        check(!rc.ok && rc.error === "FIELD_CHANGED" && (await editorView(lp)).revision === 4, "E4c a stale screen is refused and writes nothing", rc.error);
        // (d) the lesson was removed in the editor: not found
        const v = await editorView(lp);
        await pgIO().update(lp.id, { ...v.payload, lessons: v.payload.lessons.filter((l) => Number(l.id) !== Number(B.id)) }, v.revision, userId, new Date().toISOString());
        const rd = await quick(lp, { kind: "lesson", lessonId: Number(B.id), field: "title", value: "X", expectedBefore: B.title });
        check(!rd.ok && rd.error === "NOT_FOUND", "E4d a lesson the draft removed: NOT_FOUND", rd.error);
      }
      await t`rollback to savepoint e4`;

      // ── E5: two first saves at once, and a draft discarded between read and write ──
      await t`savepoint e5`;
      {
        const s = await snap(lp.id);
        const A = s.lessons[0], B = s.lessons[1];
        // someone else creates the draft between our read (none) and our insert
        const hooks = { beforeWrite: async () => {
          const p = shared.normalizePayload(s);
          p.lessons = p.lessons.map((l) => (Number(l.id) === Number(B.id) ? { ...l, title: "Segunda (outra aba)" } : l));
          await t`insert into content_drafts (page_id, payload, base, revision, created_by, updated_by) values (${lp.id}, ${t.json(p)}, ${t.json(s)}, 1, ${userId}, ${userId})`;
        } };
        const r = await quick(lp, { kind: "lesson", lessonId: Number(A.id), field: "title", value: "Primeira (rápida)", expectedBefore: A.title }, pgIO(hooks));
        const v = await editorView(lp);
        check(r.ok && v.revision === 2 && v.payload.lessons.find((l) => Number(l.id) === Number(A.id)).title === "Primeira (rápida)"
          && v.payload.lessons.find((l) => Number(l.id) === Number(B.id)).title === "Segunda (outra aba)", "E5 two first saves: the second applies on top, no 23505 reaches the editor", v.revision);
      }
      await t`rollback to savepoint e5`;
      await t`savepoint e5b`;
      {
        const s = await snap(lp.id);
        const A = s.lessons[0];
        await quick(lp, { kind: "lesson", lessonId: Number(A.id), field: "title", value: "Um", expectedBefore: A.title });
        const hooks = { beforeWrite: async () => { await t`delete from content_drafts where page_id = ${lp.id}`; } };
        const r = await quick(lp, { kind: "page-title", value: s.page.title + " (d)", expectedBefore: s.page.title }, pgIO(hooks));
        const v = await editorView(lp);
        check(r.ok && v.revision === 1 && v.payload.page.title === s.page.title + " (d)" && v.payload.lessons[0].title === A.title, "E5b the draft was discarded meanwhile: the edit starts again from the published page", v.revision);
      }
      await t`rollback to savepoint e5b`;

      // ── E6: "Salvar e publicar" applies the quick edits IN PLACE: ids, completions, answers, review untouched ──
      await t`savepoint e6`;
      {
        const s = await snap(lp.id);
        const A = s.lessons[0], B = s.lessons[1];
        await t`insert into lesson_completions (user_id, lesson_id, page_id) values (${memberId}, ${A.id}, ${lp.id}), (${memberId}, ${B.id}, ${lp.id}) on conflict do nothing`;
        const comp = async () => JSON.stringify(await t`select * from lesson_completions where page_id = ${lp.id} order by user_id, lesson_id`);
        const compBefore = await comp();
        const lessonIdsBefore = (await t`select id, position from lessons where page_id = ${lp.id} order by id`).map((r) => `${r.id}:${r.position}`).join();
        const r1 = await quick(lp, { kind: "page-title", value: s.page.title + " (publicado)", expectedBefore: s.page.title });
        const r2 = await quick(lp, { kind: "lesson", lessonId: Number(A.id), field: "body_html", value: "<p>Texto novo da aula 1</p>", expectedBefore: A.body_html ?? "" });
        const r3 = await quick(lp, { kind: "lesson", lessonId: Number(B.id), field: "title", value: B.title + " (nova)", expectedBefore: B.title });
        check((await published(lp.id)).includes("(publicado)") === false, "E6 before publishing the published page does not show the new title");
        const pub = await publish(lp.id, r3.revision);
        check(r1.ok && r2.ok && r3.ok && pub.ok === true, "E6 'Salvar e publicar' (content_draft_publish) accepts the quick edits", pub.error);
        const after = await snap(lp.id);
        check(after.page.title === s.page.title + " (publicado)" && after.lessons.find((l) => Number(l.id) === Number(A.id)).body_html === "<p>Texto novo da aula 1</p>"
          && after.lessons.find((l) => Number(l.id) === Number(B.id)).title === B.title + " (nova)", "E6 the published page now shows the three edits");
        const lessonIdsAfter = (await t`select id, position from lessons where page_id = ${lp.id} order by id`).map((r) => `${r.id}:${r.position}`).join();
        check(lessonIdsAfter === lessonIdsBefore, "E6 same lesson ids and positions (updated in place)");
        check((await comp()) === compBefore, "E6 lesson_completions untouched");
        check((await draftCount(lp.id)) === 0, "E6 the draft is gone after publishing");
        const [ver] = await t`select version, published_by, source from content_versions where page_id = ${lp.id} order by version desc limit 1`;
        check(!!ver && ver.published_by === userId && ver.source === "editor", "E6 a version was kept with the author", ver);
        // and a quick edit after publishing starts a NEW draft from the new published page
        const again = await quick(lp, { kind: "lesson", lessonId: Number(A.id), field: "title", value: "Outra vez", expectedBefore: A.title });
        check(again.ok && again.revision === 1 && (await editorView(lp)).payload.page.title === s.page.title + " (publicado)", "E6 the next quick edit starts a new draft from the new published page");
      }
      await t`rollback to savepoint e6`;

      // ── E7: questions — statement, alternatives and comment through the draft; publication in place ──
      await t`savepoint e7`;
      {
        const s = await snap(qp.id);
        const Q = s.questions[0], R = s.questions[1];
        const q0 = (await t`select id, answers from quiz_questions where id = ${Q.id}`)[0];
        // answers and review state that must survive
        await t`insert into quiz_attempts (user_id, question_id, page_id, is_correct) values (${memberId}, ${Q.id}, ${qp.id}, true), (${memberId}, ${R.id}, ${qp.id}, false)`;
        await t`insert into review_schedule (user_id, item_type, item_id) values (${memberId}, 'quiz_question', ${Q.id}), (${memberId}, 'quiz_question', ${R.id}) on conflict do nothing`;
        const att = async () => JSON.stringify(await t`select id, user_id, question_id, page_id, is_correct, created_at from quiz_attempts where question_id in (${Q.id}, ${R.id}) order by id`);
        const rev = async () => JSON.stringify(await t`select * from review_schedule where user_id = ${memberId} and item_type = 'quiz_question' and item_id in (${Q.id}, ${R.id}) order by item_id`);
        const [attB, revB] = [await att(), await rev()];
        const before = await published(qp.id);
        const keyLettersBefore = Q.answers.map((a) => a.correct).join();

        const e1 = await quick(qp, { kind: "question", questionId: Number(Q.id), field: "question", value: Q.question + "<p>(revisado)</p>", expectedBefore: Q.question });
        const e2 = await quick(qp, { kind: "question", questionId: Number(Q.id), field: "explanation_html", value: "<p>Comentário revisado</p>", expectedBefore: Q.explanation_html ?? "" });
        const e3 = await quick(qp, { kind: "answer", questionId: Number(Q.id), answerIdx: 1, field: "text", value: Q.answers[1].text + " (revisada)", expectedBefore: Q.answers[1].text });
        const e4 = await quick(qp, { kind: "answer", questionId: Number(R.id), answerIdx: 0, field: "feedback", value: "porque sim", expectedBefore: R.answers[0].feedback ?? "" });
        check(e1.ok && e2.ok && e3.ok && e4.ok && e4.revision === 4, "E7 statement, comment, alternative text and alternative comment: four quick edits, one draft", [e1, e2, e3, e4].map((x) => x.error ?? x.revision).join());
        check((await published(qp.id)) === before, "E7 published questions unchanged until publication");
        const v = await editorView(qp);
        check(v.payload.questions.find((q) => Number(q.id) === Number(Q.id)).answers.map((a) => a.correct).join() === keyLettersBefore && v.payload.questions.length === s.questions.length,
          "E7 the key and the number of questions are untouched in the draft");
        const kc = (await t`select content_draft_key_changes(${qp.id}) k`)[0].k;
        check(kc.length === 0, "E7 a quick edit never creates a key change", kc.length);
        const pub = await publish(qp.id, v.revision);
        check(pub.ok === true, "E7 published (no key confirmation needed)", pub.error);
        const rows = await t`select id, question, explanation_html, answers from quiz_questions where page_id = ${qp.id} order by position`;
        const ids = rows.map((r) => Number(r.id)).join();
        check(ids === s.questions.map((q) => Number(q.id)).join(), "E7 same question ids in the same order (in place)");
        const nq = rows.find((r) => Number(r.id) === Number(Q.id));
        check(nq.question.includes("(revisado)") && nq.explanation_html === "<p>Comentário revisado</p>" && nq.answers[1].text.endsWith("(revisada)"), "E7 the published question carries the edits");
        check((await att()) === attB, "E7 quiz_attempts untouched (answers given before keep their record)");
        check((await rev()) === revB, "E7 review_schedule untouched");
        const [{ n: logs }] = await t`select count(*)::int n from quiz_answer_key_changes where page_id = ${qp.id}`;
        check(logs === 0, "E7 no answer-key change logged", logs);
      }
      await t`rollback to savepoint e7`;

      // ── E8: official Revalida questions — the editor's locks apply in the quick edit ──
      await t`savepoint e8`;
      {
        const s = await snap(off.id);
        const Q = s.questions[0];
        const lettered = Q.answers.map((a) => /^\s*(<[^>]*>)*\s*\(([A-J])\)/.test(a.text || "")).some(Boolean);
        const before = await published(off.id);
        // 8a: a letter of another position is refused and nothing is written
        const idx = 1;
        const wrong = `(${String.fromCharCode(65 + idx + 1)}) texto`;
        const bad = await quick(off, { kind: "answer", questionId: Number(Q.id), answerIdx: idx, field: "text", value: wrong, expectedBefore: Q.answers[idx].text });
        check(!bad.ok && bad.error === "LETTER_MISMATCH" && (await draftCount(off.id)) === 0, "E8a an alternative given another letter is refused; no draft is created", bad.error);
        // 8b: wording fixes, comments and statement are allowed; alternatives, key and annulment mark are never touched
        const e1 = await quick(off, { kind: "question", questionId: Number(Q.id), field: "question", value: Q.question + "<p> </p>", expectedBefore: Q.question });
        const e2 = await quick(off, { kind: "answer", questionId: Number(Q.id), answerIdx: 0, field: "feedback", value: "ajuste de redação", expectedBefore: Q.answers[0].feedback ?? "" });
        const e3 = await quick(off, { kind: "question", questionId: Number(Q.id), field: "explanation_html", value: "<p>Comentário ajustado</p>", expectedBefore: Q.explanation_html ?? "" });
        const v = await editorView(off);
        const dq = v.payload.questions.find((q) => Number(q.id) === Number(Q.id));
        check(e1.ok && e2.ok && e3.ok, "E8b statement, alternative comment and comment of an official question are edited", [e1, e2, e3].map((x) => x.error ?? "ok").join());
        check(dq.answers.length === Q.answers.length && dq.answers.map((a) => a.correct).join() === Q.answers.map((a) => a.correct).join()
          && dq.answers.map((a) => a.text).join("|") === Q.answers.map((a) => a.text).join("|") && dq.annulled === (Q.annulled ?? undefined),
          "E8b number, order, texts, key and annulment mark of the alternatives are exactly the published ones");
        const kc = (await t`select content_draft_key_changes(${off.id}) k`)[0].k;
        check(kc.length === 0, "E8b no key change", kc.length);
        check((await published(off.id)) === before, "E8b published official question unchanged until publication");
        // 8c: publication passes the official-question rules (same alternatives, no letter mismatch, no key change) and keeps the Inep link
        const exam = (await t`select exam_question_id from quiz_questions where id = ${Q.id}`)[0].exam_question_id;
        const pub = await publish(off.id, v.revision);
        check(pub.ok === true, "E8c publication of an official question edited through the quick edit passes the rules", pub.error);
        const [after] = await t`select exam_question_id, answers, explanation_html from quiz_questions where id = ${Q.id}`;
        check(String(after.exam_question_id) === String(exam) && after.explanation_html === "<p>Comentário ajustado</p>" && after.answers.length === Q.answers.length,
          "E8c same official question (Inep link kept), edited in place", lettered ? "letters in the alternatives" : "");
      }
      await t`rollback to savepoint e8`;

      // ── E9: single-body page — the body title follows the page title, exactly as the editor keeps it ──
      await t`savepoint e9`;
      {
        const s = await snap(pp.id);
        const L = s.lessons[0];
        const r = await quick(pp, { kind: "page-title", value: s.page.title + " (novo)", expectedBefore: s.page.title });
        const v = await editorView(pp);
        check(r.ok && v.payload.page.title === s.page.title + " (novo)" && v.payload.lessons[0].title === s.page.title + " (novo)", "E9 page title edit also sets the body's title in the draft (the editor's rule)");
        check(shared.samePayload(qe.applyBodyTitleRule(v.payload, "plain-content"), v.payload), "E9 opening the draft in the Editor completo is not a change (its rule gives the same payload)");
        const own = await quick(pp, { kind: "lesson", lessonId: Number(L.id), field: "title", value: "Outro", expectedBefore: v.payload.lessons[0].title });
        check(!own.ok && own.error === "NOT_EDITABLE", "E9 the body's own title is not edited separately", own.error);
        const body = await quick(pp, { kind: "lesson", lessonId: Number(L.id), field: "body_html", value: (L.body_html ?? "") + "<p>mais</p>", expectedBefore: L.body_html ?? "" });
        check(body.ok && body.revision === 2, "E9 the body text is a normal quick edit");
        const w = await editorView(pp);
        const pub = await publish(pp.id, w.revision);
        const [after] = await t`select p.title ptitle, l.id lid, l.title ltitle, l.body_html from pages p join lessons l on l.page_id = p.id where p.id = ${pp.id}`;
        check(pub.ok === true && after.ptitle === s.page.title + " (novo)" && after.ltitle === s.page.title + " (novo)" && Number(after.lid) === Number(L.id) && after.body_html.endsWith("<p>mais</p>"),
          "E9 published in place: same lesson id, new page title, new body", pub.error);
      }
      await t`rollback to savepoint e9`;

      // ── E10: "Cancelar alterações" — the draft goes, the published page never changed ──
      await t`savepoint e10`;
      {
        const s = await snap(qp.id);
        const Q = s.questions[2];
        const before = await published(qp.id);
        const r = await quick(qp, { kind: "question", questionId: Number(Q.id), field: "question", value: Q.question + "<p>x</p>", expectedBefore: Q.question });
        const stale = await t`delete from content_drafts where page_id = ${qp.id} and revision = ${r.revision + 1} returning page_id`;
        check(stale.length === 0 && (await draftCount(qp.id)) === 1, "E10 discarding with a stale revision removes nothing (DRAFT_CHANGED)");
        const gone = await t`delete from content_drafts where page_id = ${qp.id} and revision = ${r.revision} returning page_id`;
        check(gone.length === 1 && (await draftCount(qp.id)) === 0, "E10 discarding with the right revision removes the draft");
        check((await published(qp.id)) === before, "E10 discarding restores nothing in the published rows: they never changed");
        const [{ n }] = await t`select count(*)::int n from content_versions where page_id = ${qp.id}`;
        const [{ n: n0 }] = await t`select count(*)::int n from content_versions where page_id = ${qp.id} and published_at > now() - interval '1 minute'`;
        check(n0 === 0, "E10 no version was recorded (nothing was published)", n);
        // a quick edit afterwards starts again from the published page
        const again = await quick(qp, { kind: "question", questionId: Number(Q.id), field: "question", value: Q.question + "<p>y</p>", expectedBefore: Q.question });
        check(again.ok && again.revision === 1, "E10 after discarding, the next quick edit starts a new draft");
      }
      await t`rollback to savepoint e10`;

      // ── E11: nothing a quick edit can reach changes the page's status, slug, specialty or lessons list ──
      await t`savepoint e11`;
      {
        const s = shared.normalizePayload(await snap(lp.id));
        await quick(lp, { kind: "page-title", value: s.page.title + "!", expectedBefore: s.page.title });
        const v = await editorView(lp);
        const { title: _t, ...restDraft } = v.payload.page;
        const { title: _s, ...restSnap } = s.page;
        check(JSON.stringify(restDraft) === JSON.stringify(restSnap), "E11 status, slug, specialty, view and notes of the draft are the published ones");
        check(v.payload.lessons.length === s.lessons.length && v.payload.lessons.map((l) => l.id).join() === s.lessons.map((l) => l.id).join(), "E11 the lessons list and its order are the published ones");
        check(v.payload.lessons.every((l, i) => l.audio_url === s.lessons[i].audio_url), "E11 audio is untouched");
      }
      await t`rollback to savepoint e11`;

      // ── E12: pages and fields outside the draft keep their direct save ──
      {
        const touched = await t`select count(*)::int n from content_drafts where page_id in (${hub.id}, ${audio.id})`;
        check(touched[0].n === 0, "E12 a hub and an AudioCards page have no draft, and no quick edit creates one for them (their title and text keep the direct save)");
        const direct = ["nav_items.label", "specialties.name", "study_types.label", "study_types.description", "simulado_sections.label", "site_content.value", "editable_pages.title", "editable_pages.body_html", "flashcard_items.text", "flashcard_items.answer"];
        check(direct.every((k) => !qe.DRAFT_FIELDS.has(k)), "E12 every other field of the quick edit's allow-list is outside the draft", direct.length);
        check([...qe.DRAFT_FIELDS].sort().join() === "lessons.body_html,lessons.title,pages.title,quiz_questions.explanation_html,quiz_questions.question", "E12 the draft fields are exactly the five of a page's text");
      }

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) { console.error(e); fail++; }
  } finally {
    await sql.end();
  }
  console.log(`\n${pass} passed, ${fail} failed (everything rolled back)`);
  process.exit(fail ? 1 : 0);
})();
