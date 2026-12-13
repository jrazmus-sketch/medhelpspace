// Importação I1 — protected images of official questions: database scenarios (Karina 2026-12-11/13). TEST ENVIRONMENT
// ONLY: the production copy (supabase_db_mhs-rehearsal, 56322) or the local stack (55322). Refuses any other URL.
// Everything runs inside ONE transaction that is rolled back at the end: the database is left exactly as it was.
//   node scripts/questoes-imagens-rascunho-cenarios.js [postgresql://postgres:postgres@127.0.0.1:56322/postgres]
// (needs the `postgres` package: run it with NODE_PATH=app/node_modules when the repository root has no node_modules)
//
// What it proves, on the real database:
//   · the bucket `questoes-rascunho` exists, is private, takes images only and 10 MB, and has no storage policy;
//   · quiz_questions refuses a draft image reference (`rascunho-imagem:…`) in media_url, question, explanation_html and
//     an alternative — on INSERT and on UPDATE, in any letter case — and leaves the row as it was;
//   · public addresses (the CDN copies) and ordinary text are written as before; columns the guard does not watch fire
//     nothing;
//   · a draft that still names a protected image CANNOT be published (nothing changes, the draft stays), and the same
//     draft rewritten to public addresses (what promoteDraftQuestionImages does) publishes normally.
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

const REF = "rascunho-imagem:questoes-rascunho/pagina-1/1765500000000-0123abcd456789ef0123456789abcdef-figura.png";
const REF2 = "rascunho-imagem:questoes-rascunho/pagina-1/1765500000001-fedcba9876543210fedcba9876543210-comentario.jpg";
const CDN = "https://medhelpspace.b-cdn.net/images/questoes/teste/0123abcd456789ef0123456789abcdef.png";
const CDN2 = "https://medhelpspace.b-cdn.net/images/questoes/teste/fedcba9876543210fedcba9876543210.jpg";

(async () => {
  try {
    await sql.begin(async (tx) => {
      const [user] = await tx`select id from profiles where role = 'super_admin' limit 1`;
      const uid = user ? user.id : null;
      check("fixture: a super_admin to publish as", !!uid);
      const counts = async () =>
        (await tx`select (select count(*) from quiz_questions)::int qq, (select count(*) from quiz_attempts)::int qa,
                         (select count(*) from content_drafts)::int cd, (select count(*) from content_versions)::int cv`)[0];
      const before = await counts();

      // ── the bucket ──
      const [b] = await tx`select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'questoes-rascunho'`;
      check("bucket questoes-rascunho exists and is PRIVATE", b && b.public === false);
      check("bucket: 10 MB limit", b && Number(b.file_size_limit) === 10485760);
      check(
        "bucket: images only (png, jpeg, gif, webp)",
        b && [...b.allowed_mime_types].sort().join(",") === "image/gif,image/jpeg,image/png,image/webp",
      );
      const [pol] = await tx`select count(*)::int n from pg_policies where schemaname = 'storage' and tablename = 'objects' and (qual ilike '%questoes-rascunho%' or with_check ilike '%questoes-rascunho%')`;
      check("bucket: no storage policy names it (service role + signed addresses only)", pol.n === 0, `${pol.n} policies`);

      // ── the guard exists ──
      const [trg] = await tx`select tgenabled from pg_trigger where tgrelid = 'public.quiz_questions'::regclass and tgname = 'quiz_questions_refuse_draft_image_ref'`;
      check("guard trigger on quiz_questions, enabled", trg && trg.tgenabled === "O");

      // an ordinary page with questions (no official question on it)
      const [pg] = await tx`
        select p.id, p.slug from pages p
         where p.type = 'h5p-quiz' and p.track_id is distinct from 3 and p.slug <> 'questoes-arquivadas' and p.slug not like 'retirados-%'
           and not exists (select 1 from content_drafts d where d.page_id = p.id)
           and exists (select 1 from quiz_questions q where q.page_id = p.id)
           and not exists (select 1 from quiz_questions q where q.page_id = p.id and q.exam_question_id is not null)
         order by p.id limit 1`;
      check("fixture: an ordinary question page", !!pg);
      const page = Number(pg.id);
      const [q] = await tx`select id, position, question, answers, media_url, explanation_html from quiz_questions where page_id = ${page} order by position limit 1`;
      const qid = Number(q.id);
      const row = async () => (await tx`select question, answers, media_url, explanation_html, position from quiz_questions where id = ${qid}`)[0];
      const same = (a, c) => JSON.stringify(a) === JSON.stringify(c);
      const original = await row();

      // runs a statement in a savepoint and reports whether the guard refused it
      const refused = async (fn) => {
        try {
          await tx.savepoint(async (sp) => {
            await fn(sp);
          });
          return false;
        } catch (e) {
          return /DRAFT_IMAGE_NOT_PUBLISHED/.test(String(e && e.message));
        }
      };

      // ── a reference is refused wherever it is written ──
      check("UPDATE media_url = reference is refused", await refused((sp) => sp`update quiz_questions set media_url = ${REF} where id = ${qid}`));
      check("UPDATE question containing <img src=reference> is refused", await refused((sp) => sp`update quiz_questions set question = ${`<p>Veja</p><img src="${REF}">`} where id = ${qid}`));
      check("UPDATE explanation_html containing <img src=reference> is refused", await refused((sp) => sp`update quiz_questions set explanation_html = ${`<p>c</p><img src="${REF2}">`} where id = ${qid}`));
      const ans = (q.answers || []).map((a, i) => (i === 0 ? { ...a, feedback: `<img src="${REF}">` } : a));
      check("UPDATE answers (an alternative's comment) containing a reference is refused", await refused((sp) => sp`update quiz_questions set answers = ${sp.json(ans)} where id = ${qid}`));
      check("the reference is refused in any letter case", await refused((sp) => sp`update quiz_questions set media_url = ${REF.toUpperCase()} where id = ${qid}`));
      check(
        "INSERT of a question carrying a reference is refused",
        await refused((sp) => sp`insert into quiz_questions (page_id, position, question, answers, media_url) values (${page}, 9999, 'x', '[]'::jsonb, ${REF})`),
      );
      check(
        "INSERT with a reference inside the comment is refused",
        await refused((sp) => sp`insert into quiz_questions (page_id, position, question, answers, explanation_html) values (${page}, 9998, 'x', '[]'::jsonb, ${`<img src="${REF}">`})`),
      );
      check("a refused write leaves the question exactly as it was", same(await row(), original));

      // ── what is not a reference still works ──
      await tx`update quiz_questions set media_url = ${CDN} where id = ${qid}`;
      check("a public CDN address is written as before", (await row()).media_url === CDN);
      await tx`update quiz_questions set explanation_html = ${`<p>Comentário</p><img src="${CDN2}" alt="figura">`} where id = ${qid}`;
      check("an <img> with a public address in the comment is written as before", (await row()).explanation_html.includes(CDN2));
      await tx`update quiz_questions set question = ${"<p>Rascunho de prova: sem imagem</p>"} where id = ${qid}`;
      check("ordinary text that merely says 'rascunho' is written", (await row()).question.includes("Rascunho de prova"));
      await tx`update quiz_questions set position = position where id = ${qid}`;
      check("a column the guard does not watch fires nothing", true);
      await tx`update quiz_questions set media_url = ${original.media_url}, question = ${original.question}, explanation_html = ${original.explanation_html} where id = ${qid}`;

      // ── a draft that still names a protected image cannot be published ──
      const snap = async () => (await tx`select content_page_snapshot(${page}) s`)[0].s;
      const live = await snap();
      const withRefs = structuredClone(live);
      const i = withRefs.questions.findIndex((x) => Number(x.id) === qid);
      withRefs.questions[i].media_url = REF;
      withRefs.questions[i].explanation_html = `<p>Comentário novo</p><img src="${REF2}" alt="figura">`;
      await tx`insert into content_drafts (page_id, payload, base, revision, created_by, updated_by)
               values (${page}, ${tx.json(withRefs)}, ${tx.json(live)}, 1, ${uid}, ${uid})`;
      let publishRefused = false;
      let detail = "";
      try {
        await tx.savepoint(async (sp) => {
          const r = (await sp`select content_draft_publish(${page}, 1, ${uid}, null, null) r`)[0].r;
          detail = JSON.stringify(r).slice(0, 120);
          if (r && r.ok === false) throw new Error("PUBLISH_RETURNED_NOT_OK");
        });
      } catch (e) {
        publishRefused = /DRAFT_IMAGE_NOT_PUBLISHED|PUBLISH_RETURNED_NOT_OK/.test(String(e && e.message));
        detail = detail || String(e && e.message).slice(0, 120);
      }
      check("publishing a draft that names a protected image is refused", publishRefused, detail);
      check("…the published question is untouched", same(await row(), original));
      const [d1] = await tx`select revision from content_drafts where page_id = ${page}`;
      check("…and the draft is still there, for the next attempt", d1 && d1.revision === 1);

      // ── the same draft, rewritten to public addresses (what promoteDraftQuestionImages does), publishes ──
      const promoted = structuredClone(withRefs);
      promoted.questions[i].media_url = CDN;
      promoted.questions[i].explanation_html = `<p>Comentário novo</p><img src="${CDN2}" alt="figura">`;
      await tx`update content_drafts set payload = ${tx.json(promoted)} where page_id = ${page} and revision = 1`;
      const r = (await tx`select content_draft_publish(${page}, 1, ${uid}, null, null) r`)[0].r;
      check("publishing the promoted draft works", r && r.ok === true, JSON.stringify(r).slice(0, 160));
      const after = await row();
      check("…the figure and the comment now carry the public addresses", after.media_url === CDN && after.explanation_html.includes(CDN2));
      check("…no draft reference is stored anywhere in the page's questions", (await tx`select count(*)::int n from quiz_questions where page_id = ${page} and (media_url ilike '%rascunho-imagem:%' or question ilike '%rascunho-imagem:%' or explanation_html ilike '%rascunho-imagem:%' or answers::text ilike '%rascunho-imagem:%')`)[0].n === 0);
      const [gone] = await tx`select count(*)::int n from content_drafts where page_id = ${page}`;
      check("…and the draft is gone", gone.n === 0);

      // student records are never touched
      const end = await counts();
      check("quiz_attempts untouched", end.qa === before.qa);
      check("no question was added or removed", end.qq === before.qq);

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) {
      console.error("ERROR", e && e.message ? e.message : e);
      results.push({ name: "script error", ok: false });
    }
  }
  const bad = results.filter((x) => !x.ok).length;
  console.log(`\n${results.length - bad}/${results.length} OK${bad ? `, ${bad} FAILED` : ""} — rolled back, database unchanged`);
  await sql.end();
  process.exit(bad ? 1 : 0);
})();
