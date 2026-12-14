#!/usr/bin/env node
// Importação de AudioCards — a reversão não tem mais efeito imediato (Karina 2026-12-14, binding): database scenarios of
// schema-patch-importacao-audio-reversao.sql through the real functions.
//   - "Reverter" PREPARES (lessons untouched); "cancelar" undoes the preparation (lessons untouched);
//   - confirm with a previous audio -> audio_url = the previous address (history 'restauracao');
//   - confirm when the AudioCard had NO audio -> audio_url NULL, the imported file stays in the history and can be
//     restored later with lesson_audio_restore (the editor's audio history);
//   - an audio changed after the import is refused at preparation AND at confirmation (compare-and-set in SQL);
//   - only service_role can call the functions; nothing is ever deleted.
// ONE transaction, ROLLED BACK at the end: the copy is left as found (checked with a fingerprint taken before and after).
// TEST ENVIRONMENT ONLY. LOCAL HOSTS ONLY (the production copy 56322 or the local stack 55322): any other host is refused.
// The rollback guard of the patch is exercised too (its DO block, extracted from the rollback file, in a savepoint).
//
//   node scripts/importacao-audio-reversao-cenarios.js [postgresql://postgres:postgres@127.0.0.1:56322/postgres]

const fs = require("fs");
const path = require("path");
let postgres;
try {
  postgres = require("postgres");
} catch {
  postgres = require(path.resolve(__dirname, "../app/node_modules/postgres"));
}

const url = process.argv.slice(2).find((a) => /^postgres(ql)?:\/\//.test(a)) || "postgresql://postgres:postgres@127.0.0.1:56322/postgres";
let host = "";
try {
  host = new URL(url).hostname;
} catch {
  /* refused below */
}
if (!["127.0.0.1", "localhost"].includes(host)) {
  console.error("refused: local hosts only (the production copy 127.0.0.1:56322 or the local stack 127.0.0.1:55322)");
  process.exit(2);
}

const sql = postgres(url, { max: 1, onnotice: () => {} });
let pass = 0;
let fail = 0;
const check = (ok, label, detail) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${detail !== undefined ? ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})` : ""}`);
};
class Rollback extends Error {}

const U = (n) => `https://teste-reversao.invalid/${n}.mp3`;

(async () => {
  // fingerprint of everything the scenarios could touch, taken before and after (the transaction is rolled back)
  const fingerprint = async () =>
    (
      await sql`select
        (select md5(coalesce(string_agg(l.id::text || ':' || coalesce(l.audio_url, '~') || ':' || l.updated_at::text, ',' order by l.id), '')) from lessons l
          where l.id in (select audiocard_lesson_id from flashcard_groups where audiocard_lesson_id is not null)) lessons,
        (select count(*) from lesson_audio_history)::int hist,
        (select count(*) from lesson_audio_pending)::int pend,
        (select count(*) from content_imports)::int imports,
        (select md5(coalesce(string_agg(import_id::text || '/' || page_id::text || items::text || status, ',' order by import_id, page_id), '')) from content_import_pages) logrows,
        (select count(*) from admin_audit_log)::int audit,
        (select count(*) from quiz_attempts)::int qa, (select count(*) from lesson_completions)::int lc,
        (select count(*) from lesson_progress)::int lp, (select count(*) from orders)::int ord`
    )[0];
  const before = await fingerprint();

  try {
    await sql.begin(async (t) => {
      const [{ id: editor }] = await t`select id from auth.users order by created_at limit 1`;

      // ── the patch is there, and only the service role can call it ──
      const fns = ["content_import_audio_revert_prepare", "content_import_audio_revert_cancel", "content_import_audio_revert_confirm"];
      const sig = (f) => `public.${f}(bigint,bigint,uuid)`;
      const [priv] = await t`select
        bool_and(has_function_privilege('service_role', f, 'execute')) svc,
        bool_or(has_function_privilege('anon', f, 'execute')) anon,
        bool_or(has_function_privilege('authenticated', f, 'execute')) auth
        from unnest(${fns.map(sig)}::text[]) f`;
      check(priv.svc && !priv.anon && !priv.auth, "the three functions: executable by service_role only (not anon, not authenticated)");
      for (const role of ["anon", "authenticated"]) {
        let code = null;
        try {
          await t.savepoint(async (s) => {
            await s.unsafe(`set local role ${role}`);
            await s`select content_import_audio_revert_confirm(1, 1, ${editor}) r`;
          });
        } catch (e) {
          code = e.code;
        }
        check(code === "42501", `a call as ${role} is refused by the database (permission denied)`, code);
      }

      // ── history rows: "went back to no audio" is allowed only in its own form ──
      const [{ id: probe }] = await t`select audiocard_lesson_id id from flashcard_groups where audiocard_lesson_id is not null order by 1 limit 1`;
      const tryHist = async (newUrl, source) => {
        try {
          await t.savepoint(async (s) => {
            await s`insert into lesson_audio_history (lesson_id, previous_url, new_url, source, changed_by) values (${probe}, ${U("x")}, ${newUrl}, ${source}, ${editor})`;
            throw new Rollback(); // keep nothing
          });
        } catch (e) {
          return e instanceof Rollback ? "accepted" : e.code;
        }
      };
      check((await tryHist(null, "reversao_sem_audio")) === "accepted", "history accepts new_url NULL with source reversao_sem_audio");
      check((await tryHist(null, "restauracao")) === "23514", "history refuses new_url NULL with any other source");
      check((await tryHist(U("y"), "reversao_sem_audio")) === "23514", "history refuses reversao_sem_audio WITH a new_url");
      check((await tryHist(U("y"), "outra_coisa")) === "23514", "history still refuses an unknown source");

      // ── fixtures: one import of AudioCards that published audio for the lessons of one page ──
      const [pg] = await t`select l.page_id from flashcard_groups g join lessons l on l.id = g.audiocard_lesson_id
                            where g.audiocard_lesson_id is not null group by l.page_id having count(*) >= 7 order by l.page_id limit 1`;
      const lessons = (await t`select l.id, l.title, l.body_html from lessons l join flashcard_groups g on g.audiocard_lesson_id = l.id where l.page_id = ${pg.page_id} order by l.id limit 7`);
      check(lessons.length === 7, "fixture: seven AudioCards of one page");
      const [A, B, C, D, E, F, G] = lessons.map((l) => Number(l.id));
      const body = (id) => lessons.find((l) => Number(l.id) === id).body_html;

      // A had a previous audio (PA); B had none; C is changed after the import; D is changed after the preparation;
      // E is prepared and cancelled; F was only stored (never published); G stays published and is not touched.
      const PA = U("A-anterior");
      const published = async (id, previous, imported) => {
        await t`update lessons set audio_url = ${imported} where id = ${id}`;
        await t`insert into lesson_audio_history (lesson_id, previous_url, new_url, source, changed_by) values (${id}, ${previous}, ${imported}, 'audio_pendente', ${editor})`;
      };
      await t`update lessons set audio_url = ${PA} where id = ${A}`;
      await t`update lessons set audio_url = null where id = ${B}`;
      for (const id of [C, D, E, G]) await t`update lessons set audio_url = ${U(`${id}-anterior`)} where id = ${id}`;
      await published(A, PA, U("A-importado"));
      await published(B, null, U("B-importado"));
      await published(C, U(`${C}-anterior`), U("C-importado"));
      await published(D, U(`${D}-anterior`), U("D-importado"));
      await published(E, U(`${E}-anterior`), U("E-importado"));
      await published(G, U(`${G}-anterior`), U("G-importado"));
      const item = (seq, id, state, previous, imported) => ({
        seq, lesson_id: id, topic: `Tema ${id}`, file: `tema-${id}-A.mp3`, size: 1000, sha256: null,
        change: previous ? "atualizada" : "nova", state, storage_path: null, uploaded_at: null,
        previous_url: previous, new_url: imported, error: null,
      });
      const items = [
        item(0, A, "publicado", PA, U("A-importado")),
        item(1, B, "publicado", null, U("B-importado")),
        item(2, C, "publicado", U(`${C}-anterior`), U("C-importado")),
        item(3, D, "publicado", U(`${D}-anterior`), U("D-importado")),
        item(4, E, "publicado", U(`${E}-anterior`), U("E-importado")),
        item(5, F, "guardado", null, null),
        item(6, G, "publicado", U(`${G}-anterior`), U("G-importado")),
      ];
      const [imp] = await t`insert into content_imports (resource, mode, file_name, file_sha256, file_size, created_by)
                             values ('audiocards', 'lote', 'audios.zip', ${"0".repeat(64)}, 1, ${editor}) returning id`;
      const IMP = Number(imp.id);
      await t`insert into content_import_pages (import_id, page_id, draft_created_at, draft_revision, items, status)
              values (${IMP}, ${pg.page_id}, now(), 0, ${t.json(items)}, 'publicada')`;
      await t`update lessons set audio_url = ${U("C-trocado-depois")} where id = ${C}`; // C: changed after the import

      const live = async (id) => (await t`select audio_url, body_html, updated_at from lessons where id = ${id}`)[0];
      const histCount = async (id) => (await t`select count(*)::int n from lesson_audio_history where lesson_id = ${id}`)[0].n;
      const stateOf = async (id) => {
        const [r] = await t`select items from content_import_pages where import_id = ${IMP}`;
        return r.items.find((i) => Number(i.lesson_id) === id);
      };
      const pageStatus = async () => (await t`select status from content_import_pages where import_id = ${IMP}`)[0].status;
      const call = async (fn, id, imp = IMP, user = editor) => (await t.unsafe(`select ${fn}($1, $2, $3) r`, [imp, id, user]))[0].r;
      const prepare = (id, imp, user) => call("content_import_audio_revert_prepare", id, imp, user);
      const cancel = (id, imp, user) => call("content_import_audio_revert_cancel", id, imp, user);
      const confirm = (id, imp, user) => call("content_import_audio_revert_confirm", id, imp, user);
      const lessonsFp = async (ids) => (await t`select md5(string_agg(id::text || ':' || coalesce(audio_url, '~') || ':' || updated_at::text, ',' order by id)) h from lessons where id in ${t(ids)}`)[0].h;
      const auditCount = async (action) => (await t`select count(*)::int n from admin_audit_log where action = ${action} and details->>'import_id' = ${String(IMP)}`)[0].n;

      // ── 1. PREPARE changes nothing for the students ──
      const fpBefore = await lessonsFp([A, B, C, D, E, F, G]);
      const histBefore = (await t`select count(*)::int n from lesson_audio_history`)[0].n;
      const pA = await prepare(A);
      const pB = await prepare(B);
      check(pA.ok === true && pA.kind === "previous" && pA.previous_url === PA && pA.new_url === U("A-importado"), "prepare A (had a previous audio): ok, will go back to the previous address", pA);
      check(pB.ok === true && pB.kind === "no_audio" && pB.previous_url === null, "prepare B (had no audio): ok, will go back to no audio", pB);
      check((await lessonsFp([A, B, C, D, E, F, G])) === fpBefore, "prepare wrote NOTHING to lessons (audio_url and updated_at of every lesson identical)");
      check((await t`select count(*)::int n from lesson_audio_history`)[0].n === histBefore, "prepare wrote no history row");
      const sA = await stateOf(A);
      check(sA.state === "reversao_pendente" && !!sA.revert_prepared_at && sA.revert_prepared_by === editor, "item A: state reversao_pendente, prepared_at and prepared_by recorded", sA.state);
      check((await stateOf(B)).state === "reversao_pendente", "item B: state reversao_pendente");
      check((await pageStatus()) === "publicada", "the page's import status is still 'publicada'");
      check((await prepare(A)).error === "ALREADY_PREPARED", "preparing A twice: ALREADY_PREPARED");
      check((await auditCount("content_import_audio_revert_prepared")) === 2, "audit log: one 'prepared' row per prepared item");

      // ── 2. the protections at PREPARATION ──
      const pC = await prepare(C);
      check(pC.ok === false && pC.error === "CHANGED_AFTER", "prepare C (audio changed after the import): CHANGED_AFTER", pC);
      check((await stateOf(C)).state === "publicado" && (await live(C)).audio_url === U("C-trocado-depois"), "C stays 'publicado' and keeps the audio someone put after the import");
      check((await prepare(F)).error === "NOT_PUBLISHED", "prepare F (only stored, never published): NOT_PUBLISHED");
      check((await prepare(999999999)).error === "NOT_FOUND", "prepare of a lesson that is not in the import: NOT_FOUND");
      const [other] = await t`select id from content_imports where resource <> 'audiocards' order by id limit 1`;
      check(!other || (await prepare(A, Number(other.id))).error === "NOT_FOUND", "an import of another resource is never touched by these functions: NOT_FOUND", other ? "checked" : "no other import in this database");

      // ── 3. CANCEL: no change, preparation gone, can be prepared again ──
      await prepare(E);
      const fpE = await lessonsFp([E]);
      const cE = await cancel(E);
      check(cE.ok === true, "cancel E: ok", cE);
      const sE = await stateOf(E);
      check(sE.state === "publicado" && sE.revert_prepared_at === undefined && sE.revert_prepared_by === undefined, "item E back to 'publicado' without preparation fields");
      check((await lessonsFp([E])) === fpE && (await live(E)).audio_url === U("E-importado"), "cancel changed nothing in lessons (E still plays the imported audio)");
      check((await cancel(E)).error === "NOT_PREPARED", "cancelling again: NOT_PREPARED");
      check((await confirm(E)).error === "NOT_PREPARED" && (await live(E)).audio_url === U("E-importado"), "confirm without a preparation: NOT_PREPARED, lesson untouched");
      check((await prepare(E)).ok === true, "E can be prepared again after the cancel");
      await cancel(E);

      // ── 4. CONFIRM with a previous audio ──
      const hA = await histCount(A);
      const cA = await confirm(A);
      check(cA.ok === true && cA.kind === "previous" && cA.url === PA && cA.previous_url === U("A-importado"), "confirm A: ok, kind previous", cA);
      check((await live(A)).audio_url === PA, "A plays its previous audio again");
      const [hRowA] = await t`select previous_url, new_url, source, changed_by from lesson_audio_history where lesson_id = ${A} order by id desc limit 1`;
      check(hRowA.previous_url === U("A-importado") && hRowA.new_url === PA && hRowA.source === "restauracao" && hRowA.changed_by === editor, "history row: imported -> previous, source restauracao, by the editor", hRowA);
      check((await histCount(A)) === hA + 1, "exactly one history row added (none deleted)");
      const rA = await stateOf(A);
      check(rA.state === "revertido" && rA.revert_kind === "previous" && !!rA.reverted_at && rA.reverted_by === editor, "item A: revertido, kind previous, when and by whom", rA.state);
      check((await live(A)).body_html === body(A), "A's text is untouched");
      check((await auditCount("lesson_audio_restored")) === 1, "audit log: lesson_audio_restored");
      check((await confirm(A)).error === "NOT_PREPARED", "confirming A again: NOT_PREPARED (no second change)");

      // ── 5. CONFIRM when the AudioCard had NO audio: back to no audio, imported file preserved ──
      const hB = await histCount(B);
      const cB = await confirm(B);
      check(cB.ok === true && cB.kind === "no_audio" && cB.url === null && cB.previous_url === U("B-importado"), "confirm B: ok, kind no_audio", cB);
      const lB = await live(B);
      check(lB.audio_url === null, "B has NO published audio (audio_url NULL)");
      check(lB.body_html === body(B), "B's text is untouched (only the audio went)");
      const [hRowB] = await t`select previous_url, new_url, source from lesson_audio_history where lesson_id = ${B} order by id desc limit 1`;
      check(hRowB.previous_url === U("B-importado") && hRowB.new_url === null && hRowB.source === "reversao_sem_audio", "history row: imported -> NULL, source reversao_sem_audio (the imported address is kept)", hRowB);
      check((await histCount(B)) === hB + 1, "exactly one history row added (none deleted)");
      const inHist = (await t`select count(*)::int n from lesson_audio_history where lesson_id = ${B} and (previous_url = ${U("B-importado")} or new_url = ${U("B-importado")})`)[0].n;
      check(inHist === 2, "the imported address is in the history twice (publication row + this row)", inHist);
      const rB = await stateOf(B);
      check(rB.state === "revertido" && rB.revert_kind === "no_audio", "item B: revertido, kind no_audio", rB.state);
      check((await auditCount("lesson_audio_cleared")) === 1, "audit log: lesson_audio_cleared");
      const [sync] = await t`select status from audiocard_sync_status where lesson_id = ${B}`;
      check(!sync || sync.status === "sem_audio", "the admin's sync view reads B as 'sem_audio' (a warning only, nothing is suspended)", sync ? sync.status : "view has no row");
      const [stu] = await t`select l.id, l.title, l.body_html, l.audio_url from lessons l where l.id = ${B}`;
      check(!!stu && stu.audio_url === null && stu.title && stu.body_html, "the lesson row still reads normally for the student page (title and text present, no audio)");
      check((await confirm(B)).error === "NOT_PREPARED", "confirming B again: NOT_PREPARED");

      // ── 6. the imported file can be recovered later through the editor's audio history ──
      const rest = (await t`select lesson_audio_restore(${B}, ${U("B-importado")}, ${editor}) r`)[0].r;
      check(rest.ok === true && (await live(B)).audio_url === U("B-importado"), "lesson_audio_restore (the editor's audio history) brings the imported file of B back", rest);
      const [hRest] = await t`select previous_url, new_url, source from lesson_audio_history where lesson_id = ${B} order by id desc limit 1`;
      check(hRest.previous_url === null && hRest.new_url === U("B-importado") && hRest.source === "restauracao", "...and records it (NULL -> imported, restauracao)", hRest);
      // what the history screen lists for B (addresses other than the current one, previous and new)
      const listed = (await t`select distinct u from lesson_audio_history h, lateral (values (h.previous_url), (h.new_url)) v(u) where h.lesson_id = ${B} and u is not null`).map((r) => r.u);
      check(listed.includes(U("B-importado")), "the imported address is listed by the history query the editor uses", listed);

      // ── 7. the protection at CONFIRMATION (compare-and-set inside the transaction) ──
      check((await prepare(D)).ok === true, "prepare D ok");
      await t`update lessons set audio_url = ${U("D-trocado-na-preparacao")} where id = ${D}`; // someone publishes another audio meanwhile
      const histD = await histCount(D);
      const cD = await confirm(D);
      check(cD.ok === false && cD.error === "CHANGED_AFTER", "confirm D (audio changed after the preparation): CHANGED_AFTER", cD);
      check((await live(D)).audio_url === U("D-trocado-na-preparacao"), "D keeps the audio that was published after the preparation");
      check((await histCount(D)) === histD, "no history row was written for D");
      check((await stateOf(D)).state === "publicado", "D's preparation was dropped (item back to 'publicado'), so 'confirmar todos' does not retry it");
      check((await prepare(D)).error === "CHANGED_AFTER", "and D cannot be prepared again while it differs from the imported audio");

      // ── 8. G was never prepared: nothing can touch it ──
      check((await confirm(G)).error === "NOT_PREPARED" && (await live(G)).audio_url === U("G-importado"), "G (never prepared): confirm refused, audio untouched");

      // ── 9. students' records and everything else ──
      const [now2] = await t`select (select count(*) from quiz_attempts)::int qa, (select count(*) from lesson_completions)::int lc,
                                    (select count(*) from lesson_progress)::int lp, (select count(*) from orders)::int ord,
                                    (select count(*) from lesson_audio_pending)::int pend`;
      check(now2.qa === before.qa && now2.lc === before.lc && now2.lp === before.lp && now2.ord === before.ord && now2.pend === before.pend, "no student record, order or pending audio was touched");

      // ── 10. the rollback's guard: it refuses while a 'reversao_sem_audio' row exists ──
      const rb = fs.readFileSync(path.resolve(__dirname, "../schema-patch-importacao-audio-reversao-rollback.sql"), "utf8").replace(/\r/g, "");
      const guard = rb.match(/DO \$\$[\s\S]*?END \$\$;/);
      check(!!guard, "the rollback file has its guard block");
      let refused = null;
      try {
        await t.savepoint(async (s) => {
          await s.unsafe(guard[0]);
        });
        refused = false;
      } catch (e) {
        refused = /ROLLBACK_REFUSED/.test(e.message);
      }
      check(refused === true, "the rollback REFUSES while history holds an AudioCard taken back to no audio (B's row exists)");

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) {
      fail++;
      console.log("FAIL scenario aborted:", e.message);
    }
  }

  const after = await fingerprint();
  check(JSON.stringify(before) === JSON.stringify(after), "everything rolled back: the copy is left exactly as found (lessons, history, pending, import log, audit, student tables)");
  console.log(`\n${fail === 0 ? "ALL OK" : "FAILURES"}: ${pass} passed, ${fail} failed`);
  await sql.end();
  process.exit(fail === 0 ? 0 : 1);
})().catch(async (e) => {
  console.error(e);
  await sql.end().catch(() => {});
  process.exit(1);
});
