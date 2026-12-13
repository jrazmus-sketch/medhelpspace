// Importação I2 + I3 — database scenarios of the lesson import (Resumos, Revalida Up, Fórmula MedHelp, 60D text pages,
// MedVoice; Karina 2026-12-13). TEST ENVIRONMENT ONLY: the production copy (supabase_db_mhs-rehearsal, 56322) or the
// local stack (55322). Refuses any other URL. Everything runs inside ONE transaction that is rolled back at the end.
//   node scripts/importacao-i2-i3-cenarios.js [postgresql://postgres:postgres@127.0.0.1:56322/postgres]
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
                         (select count(*) from lesson_progress)::int lp, (select count(*) from review_schedule)::int rs,
                         (select count(*) from free_flashcard_deck)::int fd, (select count(*) from orders)::int ord,
                         (select count(*) from pages)::int pg`)[0];
      const before = await counts();
      const snap = async (p) => (await tx`select content_page_snapshot(${p}) s`)[0].s;
      const noDraft = tx`not exists (select 1 from content_drafts d where d.page_id = p.id)`;

      // ── the import log accepts the five lesson resources ──
      let allResources = true;
      for (const r of ["resumos", "revalida_up", "formula", "paginas_60d", "medvoice"]) {
        try {
          await tx.savepoint(async (sp) => {
            await sp`insert into content_imports (resource, mode, file_name, file_sha256, file_size, created_by) values (${r}, 'lote', 'x.docx', ${"0".repeat(64)}, 1, ${uid})`;
          });
        } catch (e) {
          allResources = false;
          console.log("   resource refused:", r, e.message);
        }
      }
      check("content_imports.resource accepts resumos, revalida_up, formula, paginas_60d, medvoice", allResources);

      // ── privileges: only the service role writes lesson drafts ──
      const [pv] = await tx`select has_function_privilege('anon', 'public.content_import_write_lessons_page(bigint,bigint,jsonb,jsonb,jsonb,uuid)', 'execute') a,
                                   has_function_privilege('authenticated', 'public.content_import_write_lessons_page(bigint,bigint,jsonb,jsonb,jsonb,uuid)', 'execute') b,
                                   has_function_privilege('service_role', 'public.content_import_write_lessons_page(bigint,bigint,jsonb,jsonb,jsonb,uuid)', 'execute') c`;
      check("write_lessons_page: executable by service_role only", !pv.a && !pv.b && pv.c);

      // ── fixtures ──
      const resumos = await tx`select p.id from pages p where p.view = 'resumos' and p.status = 'publish' and ${noDraft}
                                and exists (select 1 from lessons l where l.page_id = p.id) and content_page_draft_eligible(p.type::text, p.track_id::bigint, p.slug) order by p.id limit 3`;
      const medvoice = await tx`select p.id from pages p where p.title like '%MedVoice' and p.status = 'publish' and ${noDraft}
                                 and (select count(*) from lessons l where l.page_id = p.id) >= 2 and content_page_draft_eligible(p.type::text, p.track_id::bigint, p.slug) order by p.id limit 1`;
      check("fixture: three Resumos pages and a MedVoice page with lessons", resumos.length === 3 && medvoice.length === 1);
      const [R1, R2, R3] = resumos.map((r) => Number(r.id));
      const M1 = Number(medvoice[0].id);

      const newImport = async (resource, tag) =>
        (await tx`insert into content_imports (resource, mode, file_name, file_sha256, file_size, created_by)
                  values (${resource}, 'lote', ${tag + ".docx"}, ${tag.repeat(64).slice(0, 64)}, 10, ${uid}) returning id`)[0].id;
      const write = async (imp, page, payload, base, items) =>
        (await tx`select content_import_write_lessons_page(${imp}, ${page}, ${tx.json(payload)}, ${tx.json(base)}, ${tx.json(items ?? [])}, ${uid}) r`)[0].r;
      const edited = (live, fn) => {
        const c = structuredClone(live);
        fn(c);
        return c;
      };
      const items1 = [{ seq: 1, title: "x", lesson_id: null, change: "atualizada", blocks: ["texto"], audio_file: null, matched_by: "title", in_60d: false }];

      // ── write: ok, all or nothing ──
      const imp1 = await newImport("resumos", "a");
      const live1 = await snap(R1);
      const body1 = (live1.lessons[0].body_html || "") + "\n<p>Teste de importação.</p>";
      const p1 = edited(live1, (c) => (c.lessons[0].body_html = body1));
      let r = await write(imp1, R1, p1, live1, items1);
      check("write_lessons_page: draft written", r.ok === true, JSON.stringify(r));
      const [dr] = await tx`select revision, base, payload from content_drafts where page_id = ${R1}`;
      check("write_lessons_page: base = the published page, payload = the edited page", dr && JSON.stringify(dr.base) === JSON.stringify(live1) && dr.payload.lessons[0].body_html === body1);
      const [ip] = await tx`select status, draft_revision, items from content_import_pages where import_id = ${imp1} and page_id = ${R1}`;
      check("write_lessons_page: import log row (rascunho, revision 1, items kept)", ip && ip.status === "rascunho" && ip.draft_revision === 1 && ip.items[0].seq === 1);
      check("write_lessons_page: the published lesson is untouched until publication", (await tx`select body_html from lessons where id = ${live1.lessons[0].id}`)[0].body_html === live1.lessons[0].body_html);

      r = await write(imp1, R1, p1, live1, items1);
      check("write_lessons_page: a page that already has a draft is not touched (PAGE_HAS_DRAFT)", r.error === "PAGE_HAS_DRAFT");
      await tx`delete from content_drafts where page_id = ${R1}`;
      r = await write(imp1, R1, p1, live1, items1);
      check("write_lessons_page: the same page twice in one import (ALREADY_WRITTEN)", r.error === "ALREADY_WRITTEN");
      await tx`delete from content_import_pages where import_id = ${imp1} and page_id = ${R1}`;

      // ── refusals, nothing written ──
      const live2 = await snap(R2);
      const stale = edited(live2, (c) => (c.lessons[0].body_html = (c.lessons[0].body_html || "") + "<p>outra publicação</p>"));
      r = await write(imp1, R2, live2, stale, []);
      check("write_lessons_page: the page was published again after the analysis (BASE_CHANGED)", r.error === "BASE_CHANGED");
      r = await write(imp1, R2, edited(live2, (c) => (c.page.title = c.page.title + " X")), live2, []);
      check("write_lessons_page: a payload that changes the page itself (PAGE_CHANGED)", r.error === "PAGE_CHANGED");
      r = await write(imp1, R2, edited(live2, (c) => (c.page.slug = c.page.slug + "-x")), live2, []);
      check("write_lessons_page: a changed slug (PAGE_CHANGED)", r.error === "PAGE_CHANGED");
      r = await write(imp1, R2, edited(live2, (c) => (c.lessons = [])), live2, []);
      check("write_lessons_page: absence is not deletion — a lesson left out of the payload (LESSON_DROPPED)", r.error === "LESSON_DROPPED");
      r = await write(imp1, R2, edited(live2, (c) => (c.questions = [])), live2, []);
      check("write_lessons_page: a payload carrying questions (NOT_ELIGIBLE)", r.error === "NOT_ELIGIBLE");
      const arch = await tx`select id from pages where slug in ('questoes-arquivadas','questoes-copias-despublicadas') or slug like 'retirados-%' limit 3`;
      let archRefused = arch.length > 0;
      for (const a of arch) {
        const la = await snap(a.id);
        const rr = await write(imp1, a.id, la ?? {}, la ?? {}, []);
        if (rr.error !== "NOT_ELIGIBLE") archRefused = false;
      }
      check("write_lessons_page: archive pages (arquivo, cópias, retirados) refused (NOT_ELIGIBLE)", archRefused, `${arch.length} pages`);
      const quiz = await tx`select id from pages where type = 'h5p-quiz' and slug not like 'retirados-%' limit 1`;
      if (quiz.length) {
        const lq = await snap(quiz[0].id);
        const rq = await write(imp1, quiz[0].id, edited(lq ?? {}, (c) => (c.lessons = [])), lq ?? {}, []);
        check("write_lessons_page: a question page is not a lesson page (NOT_ELIGIBLE)", rq.error === "NOT_ELIGIBLE", rq.error);
      }
      check("refusals leave no draft and no log row", (await tx`select count(*)::int n from content_drafts where page_id = ${R2}`)[0].n === 0 && (await tx`select count(*)::int n from content_import_pages where import_id = ${imp1}`)[0].n === 0);

      // ── cancel: the untouched draft goes, the published page does not move ──
      const liveC = await snap(R2);
      const impC = await newImport("resumos", "b");
      r = await write(impC, R2, edited(liveC, (c) => (c.lessons[0].body_html = (c.lessons[0].body_html || "") + "<p>x</p>")), liveC, items1);
      check("cancel: draft of a second page written", r.ok === true);
      r = (await tx`select content_import_cancel(${impC}, ${uid}) r`)[0].r;
      check("cancel: untouched draft discarded", r.ok && r.discarded.map(Number).includes(R2));
      check("cancel: no draft left, the published page is unchanged", (await tx`select count(*)::int n from content_drafts where page_id = ${R2}`)[0].n === 0 && JSON.stringify(await snap(R2)) === JSON.stringify(liveC));
      r = await write(impC, R3, await snap(R3), await snap(R3), []);
      check("cancel: a cancelled import writes nothing more (IMPORT_CLOSED)", r.error === "IMPORT_CLOSED");

      const impK = await newImport("resumos", "c");
      const liveK = await snap(R3);
      await write(impK, R3, edited(liveK, (c) => (c.lessons[0].body_html = (c.lessons[0].body_html || "") + "<p>k</p>")), liveK, items1);
      await tx`update content_drafts set revision = 2 where page_id = ${R3}`; // edited in the editor after the import
      r = (await tx`select content_import_cancel(${impK}, ${uid}) r`)[0].r;
      check("cancel: a draft edited after the import is kept", r.ok && r.kept.map(Number).includes(R3) && (await tx`select count(*)::int n from content_drafts where page_id = ${R3}`)[0].n === 1);
      await tx`delete from content_drafts where page_id = ${R3}`;

      // ── publication through the editor's own function: updated IN PLACE ──
      const impP = await newImport("resumos", "d");
      const liveP = await snap(R1);
      const lid = Number(liveP.lessons[0].id);
      const newBody = (liveP.lessons[0].body_html || "") + "\n<p>Publicado pela importação.</p>";
      const newTitle = liveP.lessons[0].title + " (revisada)";
      r = await write(impP, R1, edited(liveP, (c) => {
        c.lessons[0].body_html = newBody;
        c.lessons[0].title = newTitle;
      }), liveP, items1);
      check("publish: draft written", r.ok === true);
      r = (await tx`select content_draft_publish(${R1}, 1, ${uid}, null, null) r`)[0].r;
      check("publish: import draft published (the editor's function)", r.ok === true, JSON.stringify(r).slice(0, 160));
      const [pl] = await tx`select id, title, body_html from lessons where page_id = ${R1} order by position limit 1`;
      check("publish: same lesson id, body and title updated in place", Number(pl.id) === lid && pl.body_html === newBody && pl.title === newTitle);
      const [ip2] = await tx`select status, published_version from content_import_pages where import_id = ${impP} and page_id = ${R1}`;
      check("publish: import record = publicada with the version", ip2 && ip2.status === "publicada" && ip2.published_version === r.version);
      check("publish: the page itself (title, slug, status) did not change", JSON.stringify((await snap(R1)).page) === JSON.stringify(liveP.page));

      // ── MedVoice: an existing lesson edited and a NEW lesson appended, the others untouched ──
      const impM = await newImport("medvoice", "e");
      const liveM = await snap(M1);
      const posBefore = new Map((await tx`select id, position, title, body_html, audio_url from lessons where page_id = ${M1}`).map((x) => [Number(x.id), x]));
      const editedId = Number(liveM.lessons[0].id);
      const newLesson = { id: null, title: "Lição de teste da importação", body_html: "<p><strong>Teste.</strong></p>", audio_url: null };
      r = await write(impM, M1, edited(liveM, (c) => {
        c.lessons[0].body_html = (c.lessons[0].body_html || "") + "<p>m</p>";
        c.lessons.push(newLesson);
      }), liveM, items1);
      check("medvoice: draft with an edited lesson and a new lesson written", r.ok === true, JSON.stringify(r));
      r = (await tx`select content_draft_publish(${M1}, 1, ${uid}, null, null) r`)[0].r;
      check("medvoice: published", r.ok === true, JSON.stringify(r).slice(0, 160));
      const after = await tx`select id, position, title, body_html, audio_url from lessons where page_id = ${M1}`;
      const added = after.filter((x) => !posBefore.has(Number(x.id)));
      check("medvoice: exactly one lesson added, none removed", added.length === 1 && after.length === posBefore.size + 1 && [...posBefore.keys()].every((k) => after.some((x) => Number(x.id) === k)));
      check("medvoice: the other lessons keep id, position, title, body and audio", after.every((x) => {
        const b = posBefore.get(Number(x.id));
        return !b || Number(x.id) === editedId || (b.position === x.position && b.title === x.title && b.body_html === x.body_html && b.audio_url === x.audio_url);
      }));
      check("medvoice: the edited lesson keeps its id, position and audio", (() => {
        const x = after.find((y) => Number(y.id) === editedId);
        const b = posBefore.get(editedId);
        return x && x.position === b.position && x.audio_url === b.audio_url && x.body_html.endsWith("<p>m</p>");
      })());
      check("medvoice: the new lesson sits after the existing ones", added.length === 1 && added[0].position > Math.max(...[...posBefore.values()].map((x) => x.position)));

      // ── a protected picture reference never becomes a published value ──
      let refused = false;
      try {
        await tx.savepoint(async (sp) => {
          await sp`update lessons set body_html = '<p><img src="rascunho-imagem:questoes-rascunho/pagina-1/x.png"></p>' where id = ${lid}`;
        });
      } catch (e) {
        refused = /DRAFT_IMAGE_NOT_PUBLISHED/.test(e.message);
      }
      check("trigger: a lesson cannot carry a rascunho-imagem: reference (update)", refused);
      refused = false;
      try {
        await tx.savepoint(async (sp) => {
          await sp`insert into lessons (page_id, title, body_html, position) values (${R1}, 'x', '<img src="rascunho-imagem:questoes-rascunho/pagina-1/x.png">', 99)`;
        });
      } catch (e) {
        refused = /DRAFT_IMAGE_NOT_PUBLISHED/.test(e.message);
      }
      check("trigger: a lesson cannot carry a rascunho-imagem: reference (insert)", refused);

      // ── nothing the students own was touched ──
      const afterCounts = await counts();
      const same = Object.keys(before).filter((k) => k !== "pg").every((k) => before[k] === afterCounts[k]);
      check("students' data and orders untouched (attempts, completions, progress, review, free deck, orders)", same, JSON.stringify(afterCounts));
      check("no page created or removed", before.pg === afterCounts.pg);

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) {
      console.error("SCRIPT ERROR", e);
      process.exitCode = 1;
    } else {
      console.log("(rolled back)");
    }
  } finally {
    await sql.end();
  }
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length}/${results.length} OK`);
  if (failed.length) process.exitCode = 1;
})();
