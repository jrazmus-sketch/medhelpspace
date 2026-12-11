// Importação I1 — complementary adjustments (Karina 2026-12-11, 1a2669c2a108ae64): "Retirar do rascunho" and the
// group publication. TEST ENVIRONMENT ONLY: the production copy (supabase_db_mhs-rehearsal, 56322) or the local stack
// (55322). Refuses any other URL. Everything runs inside ONE transaction that is rolled back at the end.
//   node scripts/importacao-i1-complemento-cenarios.js [postgresql://postgres:postgres@127.0.0.1:56322/postgres]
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
                         (select count(*) from medhelp60_simulado_results)::int ms, (select count(*) from exam_questions)::int eq`)[0];
      const before = await counts();
      const snap = async (p) => (await tx`select content_page_snapshot(${p}) s`)[0].s;
      const eligible = tx`p.type = 'h5p-quiz' and p.slug not in ('questoes-arquivadas','questoes-copias-despublicadas') and p.slug not like 'retirados-%'
                          and not exists (select 1 from content_drafts d where d.page_id = p.id)`;

      // an official question with copies on two eligible pages (X), and another question on the first page (Y)
      const [pair] = await tx`
        select e.edition, e.number, min(q.page_id) pa, max(q.page_id) pb,
               min(q.id) filter (where q.page_id = (select min(q2.page_id) from quiz_questions q2 where q2.exam_question_id = e.id)) qa_id
          from exam_questions e join quiz_questions q on q.exam_question_id = e.id join pages p on p.id = q.page_id
         where ${eligible}
         group by e.id having count(distinct q.page_id) = 2 limit 1`;
      check("fixture: a question with copies on two pages", !!pair, pair ? `${pair.edition} Q${pair.number} pages ${pair.pa}/${pair.pb}` : "");
      const A = Number(pair.pa);
      const B = Number(pair.pb);
      const liveA = await snap(A);
      const liveB = await snap(B);
      const xA = await tx`select q.id from quiz_questions q join exam_questions e on e.id = q.exam_question_id where q.page_id = ${A} and e.edition = ${pair.edition} and e.number = ${pair.number}`;
      const xB = await tx`select q.id from quiz_questions q join exam_questions e on e.id = q.exam_question_id where q.page_id = ${B} and e.edition = ${pair.edition} and e.number = ${pair.number}`;
      const [y] = await tx`select q.id, e.edition, e.number from quiz_questions q join exam_questions e on e.id = q.exam_question_id
                            where q.page_id = ${A} and not (e.edition = ${pair.edition} and e.number = ${pair.number}) order by q.position limit 1`;
      check("fixture: a second question on page A", !!y);
      const mark = (p, qid, text) => {
        const c = structuredClone(p);
        const i = c.questions.findIndex((q) => Number(q.id) === Number(qid));
        c.questions[i].explanation_html = (c.questions[i].explanation_html || "") + `\n<p>${text}</p>`;
        return c;
      };
      const newQ = (n) => ({
        id: null,
        question: `<h3><strong>Questão ${n} · Revalida 2026.2</strong></h3>\n<p>Enunciado de teste.</p>`,
        answers: ["um", "dois", "três", "quatro"].map((t, j) => ({ text: `<div><strong>(${"ABCD"[j]}) ${t}</strong></div>`, correct: j === 1, feedback: "" })),
        media_url: null,
        explanation_html: "<h4>Comentário:</h4>\n<p>Teste.</p>",
        annulled: false,
        exam_new: { edition: "2026.2", number: n, booklet: "Caderno 1", topic_id: 0, secondary_topic_ids: [] },
      });

      const newImport = async (tag) =>
        (await tx`insert into content_imports (resource, mode, file_name, file_sha256, file_size, created_by)
                  values ('questoes_oficiais', 'lote', ${tag + ".docx"}, ${tag.repeat(64).slice(0, 64)}, 10, ${uid}) returning id`)[0].id;
      const write = async (imp, page, payload, base, items) =>
        (await tx`select content_import_write_page(${imp}, ${page}, ${tx.json(payload)}, ${tx.json(base)}, ${tx.json(items)}, ${uid}) r`)[0].r;
      const itX = (qid) => ({ edition: pair.edition, number: pair.number, question_id: Number(qid), change: "atualizada", blocks: ["comentario"] });
      const itY = { edition: y.edition, number: y.number, question_id: Number(y.id), change: "atualizada", blocks: ["resumo"] };

      // ── 1. withdraw X: removed from both pages; page A keeps Y; page B (only X) is discarded ──
      const imp1 = await newImport("a");
      const payA = mark(mark(liveA, xA[0].id, "X importada"), y.id, "Y importada");
      const payB = mark(liveB, xB[0].id, "X importada");
      check("write: page A (X + Y)", (await write(imp1, A, payA, liveA, [itX(xA[0].id), itY])).ok === true);
      check("write: page B (X)", (await write(imp1, B, payB, liveB, [itX(xB[0].id)])).ok === true);
      let r = (await tx`select content_import_withdraw_question(${imp1}, ${pair.edition}, ${pair.number}, ${uid}) r`)[0].r;
      check("withdraw: ok on both pages", r.ok === true && r.pages.map(Number).sort().join() === [A, B].sort().join(), JSON.stringify(r));
      check("withdraw: page B had nothing else, its draft is discarded", r.discarded.map(Number).join() === String(B));
      const [dA] = await tx`select payload, revision from content_drafts where page_id = ${A}`;
      const qX = dA.payload.questions.find((q) => Number(q.id) === Number(xA[0].id));
      const qXlive = liveA.questions.find((q) => Number(q.id) === Number(xA[0].id));
      const qY = dA.payload.questions.find((q) => Number(q.id) === Number(y.id));
      check("withdraw: X back to its published content in page A's draft", JSON.stringify(qX) === JSON.stringify(qXlive));
      check("withdraw: Y stays imported in page A's draft", qY.explanation_html.includes("Y importada"));
      check("withdraw: page A's draft revision moves to 2", dA.revision === 2);
      const rows1 = await tx`select page_id, status, draft_revision, items from content_import_pages where import_id = ${imp1} order by page_id`;
      const rA = rows1.find((x) => Number(x.page_id) === A);
      const rB = rows1.find((x) => Number(x.page_id) === B);
      check("withdraw: import record follows the draft revision (still rascunho)", rA.status === "rascunho" && rA.draft_revision === 2);
      check("withdraw: page B record = cancelada", rB.status === "cancelada");
      check("withdraw: the item stays in the log, marked withdrawn", rA.items.find((i) => i.number === pair.number && i.edition === pair.edition).withdrawn === true && !rA.items.find((i) => i.number === y.number && i.edition === y.edition).withdrawn);
      check("withdraw: no draft on page B, published pages untouched", (await tx`select count(*)::int n from content_drafts where page_id = ${B}`)[0].n === 0 && JSON.stringify(await snap(A)) === JSON.stringify(liveA) && JSON.stringify(await snap(B)) === JSON.stringify(liveB));
      r = (await tx`select content_import_withdraw_question(${imp1}, ${pair.edition}, ${pair.number}, ${uid}) r`)[0].r;
      check("withdraw: twice is NOT_FOUND (nothing changed)", r.ok === false && r.error === "NOT_FOUND");
      r = (await tx`select content_import_cancel(${imp1}, ${uid}) r`)[0].r;
      check("cancel after a withdraw still discards the import's draft", r.ok && r.discarded.map(Number).includes(A) && (await tx`select count(*)::int n from content_drafts where page_id = ${A}`)[0].n === 0);

      // ── 2. a draft edited in the editor after the import: refused, nothing changed ──
      const imp2 = await newImport("b");
      await write(imp2, A, payA, liveA, [itX(xA[0].id), itY]);
      await write(imp2, B, payB, liveB, [itX(xB[0].id)]);
      await tx`update content_drafts set revision = revision + 1 where page_id = ${B}`;
      const dA2 = (await tx`select payload from content_drafts where page_id = ${A}`)[0].payload;
      r = (await tx`select content_import_withdraw_question(${imp2}, ${pair.edition}, ${pair.number}, ${uid}) r`)[0].r;
      check("withdraw: refused when a draft was edited after the import (DRAFT_EDITED)", r.ok === false && r.error === "DRAFT_EDITED" && Number(r.page_id) === B);
      check("withdraw refused: page A's draft unchanged", JSON.stringify((await tx`select payload from content_drafts where page_id = ${A}`)[0].payload) === JSON.stringify(dA2));
      await tx`update content_drafts set revision = revision - 1 where page_id = ${B}`;

      // ── 3. group publication: all or nothing ──
      const revs = async () => (await tx`select page_id, revision from content_drafts where page_id in (${A}, ${B}) order by page_id`).map((x) => [Number(x.page_id), x.revision]);
      const rv = await revs();
      const vBefore = (await tx`select count(*)::int n from content_versions where page_id in (${A}, ${B})`)[0].n;
      r = (await tx`select content_import_publish_group(${[A, B]}::bigint[], ${[rv.find((x) => x[0] === A)[1], 99]}::int[], ${uid}) r`)[0].r;
      check("group: one page refused → nothing published (DRAFT_CHANGED on B)", r.ok === false && Number(r.page_id) === B, JSON.stringify(r));
      check("group refused: no version, both drafts still there, published pages untouched",
        (await tx`select count(*)::int n from content_versions where page_id in (${A}, ${B})`)[0].n === vBefore &&
        (await tx`select count(*)::int n from content_drafts where page_id in (${A}, ${B})`)[0].n === 2 &&
        JSON.stringify(await snap(A)) === JSON.stringify(liveA));
      r = (await tx`select content_import_publish_group(${[A, B]}::bigint[], ${rv.map((x) => x[1])}::int[], ${uid}) r`)[0].r;
      check("group: both pages published together", r.ok === true && r.pages.length === 2, JSON.stringify(r).slice(0, 200));
      const xs = await tx`select id, explanation_html from quiz_questions where id in (${xA[0].id}, ${xB[0].id})`;
      check("group: both copies of X changed, same ids", xs.length === 2 && xs.every((x) => x.explanation_html.includes("X importada")));
      const st = await tx`select status, published_version from content_import_pages where import_id = ${imp2} order by page_id`;
      check("group: both import records = publicada with their version", st.every((x) => x.status === "publicada" && x.published_version != null));

      // ── 4. withdraw a NEW question: removed from the draft, nothing registered ──
      const [topic] = await tx`select t.id, t.source_page_id from topics t join pages p on p.id = t.source_page_id where ${eligible} limit 1`;
      const P = Number(topic.source_page_id);
      const liveP = await snap(P);
      const imp3 = await newImport("c");
      const n1 = { ...newQ(41), exam_new: { ...newQ(41).exam_new, topic_id: Number(topic.id) } };
      const n2 = { ...newQ(42), exam_new: { ...newQ(42).exam_new, topic_id: Number(topic.id) } };
      const payP = { ...structuredClone(liveP), questions: [...liveP.questions, n1, n2] };
      const items3 = [41, 42].map((n) => ({ edition: "2026.2", number: n, question_id: null, change: "nova", blocks: ["enunciado", "alternativas", "comentario"] }));
      check("write: page with two new questions", (await write(imp3, P, payP, liveP, items3)).ok === true);
      r = (await tx`select content_import_withdraw_question(${imp3}, '2026.2', 41, ${uid}) r`)[0].r;
      const dP = (await tx`select payload from content_drafts where page_id = ${P}`)[0].payload;
      check("withdraw new: Q41 leaves the draft, Q42 stays", r.ok && !dP.questions.some((q) => q.exam_new && q.exam_new.number === 41) && dP.questions.some((q) => q.exam_new && q.exam_new.number === 42));
      check("withdraw new: the page's published questions untouched in the draft", JSON.stringify(dP.questions.filter((q) => q.id != null)) === JSON.stringify(liveP.questions));
      r = (await tx`select content_import_withdraw_question(${imp3}, '2026.2', 42, ${uid}) r`)[0].r;
      check("withdraw new: the last one discards the draft", r.ok && r.discarded.map(Number).includes(P) && (await tx`select count(*)::int n from content_drafts where page_id = ${P}`)[0].n === 0);

      // ── 5. closed import ──
      r = (await tx`select content_import_withdraw_question(${imp2}, ${pair.edition}, ${pair.number}, ${uid}) r`)[0].r;
      check("withdraw: nothing left in rascunho after publication (NOT_FOUND)", r.ok === false);
      await tx`update content_imports set status = 'cancelada' where id = ${imp3}`;
      r = (await tx`select content_import_withdraw_question(${imp3}, '2026.2', 42, ${uid}) r`)[0].r;
      check("withdraw: a closed import is refused (IMPORT_CLOSED)", r.error === "IMPORT_CLOSED");

      // ── grants ──
      const g = (await tx`select has_function_privilege('anon', 'public.content_import_withdraw_question(bigint,text,integer,uuid)', 'execute') a,
                                 has_function_privilege('authenticated', 'public.content_import_withdraw_question(bigint,text,integer,uuid)', 'execute') b,
                                 has_function_privilege('authenticated', 'public.content_import_publish_group(bigint[],integer[],uuid)', 'execute') c,
                                 has_function_privilege('service_role', 'public.content_import_publish_group(bigint[],integer[],uuid)', 'execute') d`)[0];
      check("grants: students cannot call the new functions; the server can", !g.a && !g.b && !g.c && g.d);

      const after = await counts();
      check("student records and registrations unchanged (answers, completions, Revisão, free deck, 60D, exam_questions)", JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));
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
