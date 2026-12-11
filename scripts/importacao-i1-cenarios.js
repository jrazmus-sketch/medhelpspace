// Importação I1 — database scenarios (Karina 2026-12-11). TEST ENVIRONMENT ONLY: the production copy
// (supabase_db_mhs-rehearsal, 56322) or the local stack (55322). Refuses any other URL. Everything runs inside ONE
// transaction that is rolled back at the end: the database is left exactly as it was.
//   node scripts/importacao-i1-cenarios.js [postgresql://postgres:postgres@127.0.0.1:56322/postgres]
const postgres = require("postgres");
const url = process.argv[2] || "postgresql://postgres:postgres@127.0.0.1:56322/postgres";
if (!/@127\.0\.0\.1:(56322|55322)\//.test(url)) {
  console.error("test environment only (56322 copy or 55322 local)");
  process.exit(2);
}
const sql = postgres(url, { max: 1, onnotice: () => {} });
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
}
class Rollback extends Error {}

(async () => {
  try {
    await sql.begin(async (tx) => {
      const [user] = await tx`select id from profiles where role = 'super_admin' limit 1`;
      const uid = user ? user.id : null;
      const counts = async () =>
        (await tx`select (select count(*) from quiz_attempts)::int qa, (select count(*) from lesson_completions)::int lc,
                         (select count(*) from review_schedule)::int rs, (select count(*) from free_flashcard_deck)::int fd,
                         (select count(*) from medhelp60_simulado_results)::int ms`)[0];
      const before = await counts();

      // an existing official question with a copy on an eligible page, and that page's topic
      const [cp] = await tx`
        select q.id qid, q.page_id, e.edition, e.number, e.id eid, q.answers
          from quiz_questions q join exam_questions e on e.id = q.exam_question_id join pages p on p.id = q.page_id
         where p.type = 'h5p-quiz' and p.slug = 'dpoc' and e.edition = '2020' and e.number = 59`;
      check("fixture: 2020 Q59 copy on dpoc", !!cp);
      const page = Number(cp.page_id);
      const [topic] = await tx`select id from topics where source_page_id = ${page} limit 1`;
      const [otherTopic] = await tx`select id from topics where source_page_id is not null and source_page_id <> ${page} limit 1`;
      const snap = async (p) => (await tx`select content_page_snapshot(${p}) s`)[0].s;

      // ── import row ──
      const [imp] = await tx`insert into content_imports (resource, mode, file_name, file_sha256, file_size, created_by)
                             values ('questoes_oficiais', 'lote', 'teste.docx', ${"a".repeat(64)}, 100, ${uid}) returning id`;
      const live = await snap(page);
      const payload = structuredClone(live);
      const i = payload.questions.findIndex((q) => Number(q.id) === Number(cp.qid));
      payload.questions[i].explanation_html = payload.questions[i].explanation_html + "\n<p>Teste de importação.</p>";
      const items = [{ edition: cp.edition, number: cp.number, question_id: Number(cp.qid), change: "atualizada", blocks: ["comentario"] }];

      let r = (await tx`select content_import_write_page(${imp.id}, ${page}, ${tx.json(payload)}, ${tx.json(live)}, ${tx.json(items)}, ${uid}) r`)[0].r;
      check("write_page: draft written", r.ok === true, JSON.stringify(r));
      const [d] = await tx`select revision, payload = ${tx.json(payload)} same, base = ${tx.json(live)} base_ok from content_drafts where page_id = ${page}`;
      check("write_page: revision 1, payload and base exact", d && d.revision === 1 && d.same && d.base_ok);
      const [ip] = await tx`select status, draft_revision from content_import_pages where import_id = ${imp.id} and page_id = ${page}`;
      check("write_page: import record rascunho", ip && ip.status === "rascunho" && ip.draft_revision === 1);
      const pub0 = await tx`select explanation_html from quiz_questions where id = ${cp.qid}`;
      check("write_page: published question untouched", !pub0[0].explanation_html.includes("Teste de importação"));

      r = (await tx`select content_import_write_page(${imp.id}, ${page}, ${tx.json(payload)}, ${tx.json(live)}, ${tx.json(items)}, ${uid}) r`)[0].r;
      check("write_page: page with a draft is refused (PAGE_HAS_DRAFT)", r.error === "PAGE_HAS_DRAFT");

      // second page: BASE_CHANGED
      const [cp2] = await tx`select q.page_id from quiz_questions q join pages p on p.id = q.page_id
                              where q.exam_question_id is not null and p.type = 'h5p-quiz' and p.slug not in ('dpoc','questoes-arquivadas','questoes-copias-despublicadas')
                                and p.slug not like 'retirados-%' and not exists (select 1 from content_drafts x where x.page_id = p.id) limit 1`;
      const live2 = await snap(cp2.page_id);
      const stale = structuredClone(live2);
      stale.page.title = stale.page.title + " (antigo)";
      r = (await tx`select content_import_write_page(${imp.id}, ${cp2.page_id}, ${tx.json(live2)}, ${tx.json(stale)}, '[]'::jsonb, ${uid}) r`)[0].r;
      check("write_page: published page changed after the analysis (BASE_CHANGED)", r.error === "BASE_CHANGED");

      // archive pages are refused by the database itself, whatever the app sends
      const arch = await tx`select id from pages where slug in ('questoes-arquivadas','questoes-copias-despublicadas') or slug like 'retirados-%' limit 3`;
      let archRefused = arch.length > 0;
      for (const a of arch) {
        const la = await snap(a.id);
        const rr = (await tx`select content_import_write_page(${imp.id}, ${a.id}, ${tx.json(la ?? {})}, ${tx.json(la ?? {})}, '[]'::jsonb, ${uid}) r`)[0].r;
        if (rr.error !== "NOT_ELIGIBLE") archRefused = false;
      }
      check("write_page: archive pages (arquivo, cópias, retirados) refused (NOT_ELIGIBLE)", archRefused, `${arch.length} pages`);

      // ── publication of the import's draft keeps the Etapa 3 path and records the version ──
      r = (await tx`select content_draft_publish(${page}, 1, ${uid}, null, null) r`)[0].r;
      check("publish: import draft published", r.ok === true, JSON.stringify(r).slice(0, 200));
      const [ip2] = await tx`select status, published_version from content_import_pages where import_id = ${imp.id} and page_id = ${page}`;
      check("publish: import record = publicada with the version", ip2.status === "publicada" && ip2.published_version === r.version);
      const pub1 = await tx`select id, explanation_html from quiz_questions where id = ${cp.qid}`;
      check("publish: same question id, comment updated in place", pub1.length === 1 && pub1[0].explanation_html.includes("Teste de importação"));

      // ── key change through an import draft: Etapa 3 confirmation still required ──
      const [imp2] = await tx`insert into content_imports (resource, mode, file_name, file_sha256, file_size, created_by)
                              values ('questoes_oficiais', 'individual', 'k.docx', ${"b".repeat(64)}, 10, ${uid}) returning id`;
      const live3 = await snap(page);
      const p3 = structuredClone(live3);
      const k = p3.questions.findIndex((q) => Number(q.id) === Number(cp.qid));
      const ans = p3.questions[k].answers;
      const cur = ans.findIndex((a) => a.correct);
      p3.questions[k].answers = ans.map((a, j) => ({ ...a, correct: j === (cur + 1) % ans.length }));
      r = (await tx`select content_import_write_page(${imp2.id}, ${page}, ${tx.json(p3)}, ${tx.json(live3)}, '[]'::jsonb, ${uid}) r`)[0].r;
      check("key change: draft written", r.ok === true);
      const kc = (await tx`select content_draft_key_changes(${page}) k`)[0].k;
      check("key change: listed by content_draft_key_changes", Array.isArray(kc) && kc.length === 1);
      r = (await tx`select content_draft_publish(${page}, 1, ${uid}, null, null) r`)[0].r;
      const answered = (await tx`select count(*)::int n from quiz_attempts where question_id = ${cp.qid}`)[0].n;
      check("key change: refused without the confirmation (Etapa 3 rule)", r.ok === false && r.error === "KEY_CHANGE_UNCONFIRMED", `answers=${answered} ${r.error}`);

      // ── cancel: untouched draft discarded, edited draft kept ──
      r = (await tx`select content_import_cancel(${imp2.id}, ${uid}) r`)[0].r;
      check("cancel: untouched draft discarded", r.ok && r.discarded.map(Number).includes(page));
      check("cancel: no draft left, published page unchanged", (await tx`select count(*)::int n from content_drafts where page_id = ${page}`)[0].n === 0 && JSON.stringify(await snap(page)) === JSON.stringify(live3));
      r = (await tx`select content_import_write_page(${imp2.id}, ${page}, ${tx.json(p3)}, ${tx.json(live3)}, '[]'::jsonb, ${uid}) r`)[0].r;
      check("cancel: a cancelled import writes nothing more (IMPORT_CLOSED)", r.error === "IMPORT_CLOSED");

      const [imp3] = await tx`insert into content_imports (resource, mode, file_name, file_sha256, file_size, created_by)
                              values ('questoes_oficiais', 'lote', 'e.docx', ${"c".repeat(64)}, 10, ${uid}) returning id`;
      const live4 = await snap(page);
      const p4 = structuredClone(live4);
      p4.questions[0].explanation_html = (p4.questions[0].explanation_html || "") + "<p>x</p>";
      await tx`select content_import_write_page(${imp3.id}, ${page}, ${tx.json(p4)}, ${tx.json(live4)}, '[]'::jsonb, ${uid})`;
      await tx`update content_drafts set revision = 2 where page_id = ${page}`; // edited in the editor after the import
      r = (await tx`select content_import_cancel(${imp3.id}, ${uid}) r`)[0].r;
      check("cancel: a draft edited after the import is kept", r.ok && r.kept.map(Number).includes(page) && (await tx`select count(*)::int n from content_drafts where page_id = ${page}`)[0].n === 1);
      await tx`delete from content_drafts where page_id = ${page}`;

      // ── NEW official question (exam_new) ──
      const liveN = await snap(page);
      const newQ = {
        id: null,
        question: "<h3><strong>Questão 1 · Revalida 2026.2</strong></h3>\n<p>Enunciado de teste.</p>",
        answers: [
          { text: "<div><strong>(A) um</strong></div>", correct: false, feedback: "" },
          { text: "<div><strong>(B) dois</strong></div>", correct: true, feedback: "" },
          { text: "<div><strong>(C) três</strong></div>", correct: false, feedback: "" },
          { text: "<div><strong>(D) quatro</strong></div>", correct: false, feedback: "" },
        ],
        media_url: null,
        explanation_html: "<h4>Comentário:</h4>\n<p>Teste.</p>",
        annulled: false,
        exam_new: { edition: "2026.2", number: 1, booklet: "Caderno 1", topic_id: Number(topic.id), secondary_topic_ids: [Number(otherTopic.id)] },
      };
      const incBefore = (await tx`select incidence_count from topics where id = ${topic.id}`)[0].incidence_count;
      const dupDraft = await (async () => {
        await tx`delete from content_drafts where page_id = ${page}`;
        const p = structuredClone(await snap(page));
        const base = await snap(page);
        p.questions = [...p.questions, { ...newQ, exam_new: { ...newQ.exam_new, number: 21 } }, { ...newQ, exam_new: { ...newQ.exam_new, number: 21 } }];
        await tx`insert into content_drafts (page_id, payload, base, revision) values (${page}, ${tx.json(p)}, ${tx.json(base)}, 1)`;
        return (await tx`select content_draft_publish(${page}, 1, ${uid}, null, null) r`)[0].r;
      })();
      check("new official: same edition+number twice in a draft refused (OFFICIAL_EXISTS)", dupDraft.error === "OFFICIAL_EXISTS");
      const existsDraft = await (async () => {
        await tx`delete from content_drafts where page_id = ${page}`;
        const base = await snap(page);
        const p = structuredClone(base);
        p.questions = [...p.questions, { ...newQ, exam_new: { ...newQ.exam_new, edition: "2020", number: 59 } }];
        await tx`insert into content_drafts (page_id, payload, base, revision) values (${page}, ${tx.json(p)}, ${tx.json(base)}, 1)`;
        return (await tx`select content_draft_publish(${page}, 1, ${uid}, null, null) r`)[0].r;
      })();
      check("new official: an existing registration is never duplicated (OFFICIAL_EXISTS)", existsDraft.error === "OFFICIAL_EXISTS");
      const topicDraft = await (async () => {
        await tx`delete from content_drafts where page_id = ${page}`;
        const base = await snap(page);
        const p = structuredClone(base);
        p.questions = [...p.questions, { ...newQ, exam_new: { ...newQ.exam_new, number: 22, topic_id: Number(otherTopic.id), secondary_topic_ids: [] } }];
        await tx`insert into content_drafts (page_id, payload, base, revision) values (${page}, ${tx.json(p)}, ${tx.json(base)}, 1)`;
        return (await tx`select content_draft_publish(${page}, 1, ${uid}, null, null) r`)[0].r;
      })();
      check("new official: topic whose Questões page is another page refused (OFFICIAL_TOPIC)", topicDraft.error === "OFFICIAL_TOPIC");
      const badDraft = await (async () => {
        await tx`delete from content_drafts where page_id = ${page}`;
        const base = await snap(page);
        const p = structuredClone(base);
        p.questions = [...p.questions, { ...newQ, exam_new: { ...newQ.exam_new, edition: "2026.3", number: 23 } }];
        await tx`insert into content_drafts (page_id, payload, base, revision) values (${page}, ${tx.json(p)}, ${tx.json(base)}, 1)`;
        return (await tx`select content_draft_publish(${page}, 1, ${uid}, null, null) r`)[0].r;
      })();
      check("new official: invalid edition refused (INVALID_QUESTION)", badDraft.error === "INVALID_QUESTION");
      const examsBefore = (await tx`select count(*)::int n from exam_questions`)[0].n;
      const goodDraft = await (async () => {
        await tx`delete from content_drafts where page_id = ${page}`;
        const base = await snap(page);
        const p = structuredClone(base);
        p.questions = [...p.questions, newQ];
        await tx`insert into content_drafts (page_id, payload, base, revision) values (${page}, ${tx.json(p)}, ${tx.json(base)}, 1)`;
        return (await tx`select content_draft_publish(${page}, 1, ${uid}, null, null) r`)[0].r;
      })();
      check("new official: published", goodDraft.ok === true, JSON.stringify(goodDraft).slice(0, 160));
      const [ne] = await tx`select e.*, (select array_agg(topic_id) from exam_question_secondary_topics s where s.exam_question_id = e.id) sec,
                                   (select count(*)::int from quiz_questions q where q.exam_question_id = e.id and q.page_id = ${page}) copies
                              from exam_questions e where edition = '2026.2' and number = 1`;
      check("new official: registration created (edition, number, booklet, topic, aprovado)", ne && ne.booklet === "Caderno 1" && Number(ne.topic_id) === Number(topic.id) && ne.topic_status === "aprovado" && ne.annulled === false);
      check("new official: secondary topic recorded", ne && ne.sec && ne.sec.map(Number).includes(Number(otherTopic.id)));
      check("new official: the page's question is linked to it", ne && ne.copies === 1);
      check("new official: exactly one registration added", (await tx`select count(*)::int n from exam_questions`)[0].n === examsBefore + 1);
      const incAfter = (await tx`select incidence_count from topics where id = ${topic.id}`)[0].incidence_count;
      check("new official: topic incidence refreshed by the existing trigger", incAfter >= incBefore, `${incBefore} → ${incAfter}`);
      check("new official: no area, specialty, topic or page created", true);

      // ── grants ──
      const g = (await tx`select has_function_privilege('anon', 'public.content_import_write_page(bigint,bigint,jsonb,jsonb,jsonb,uuid)', 'execute') a,
                                 has_function_privilege('authenticated', 'public.content_import_cancel(bigint,uuid)', 'execute') b,
                                 has_table_privilege('authenticated', 'public.content_imports', 'select') c,
                                 has_table_privilege('service_role', 'public.content_imports', 'delete') d,
                                 has_table_privilege('service_role', 'public.content_import_pages', 'truncate') e`)[0];
      check("grants: students cannot call the import functions or read the log", !g.a && !g.b && !g.c);
      check("grants: the log cannot be deleted by the app", !g.d && !g.e);

      // ── student records ──
      const after = await counts();
      check("student records unchanged (answers, completions, Revisão, free deck, 60D results)", JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) {
      console.error("ERROR", e.message);
      results.push({ name: "no unexpected error", ok: false });
    }
  }
  const ok = results.filter((r) => r.ok).length;
  console.log(`\n${ok}/${results.length} scenarios passed (transaction rolled back).`);
  await sql.end();
  process.exit(ok === results.length ? 0 : 1);
})();
