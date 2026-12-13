#!/usr/bin/env node
// Pré-visualização, Etapa 7 — MemoreCards (Karina 2026-12-12; restore → draft, Karina 2026-12-13): scenarios for
// schema-patch-previa-conteudo-etapa7.sql through the real functions.
// ONE transaction, ROLLED BACK at the end: nothing stays.
// LOCAL HOSTS ONLY (local Supabase 55322 or the production copy 56322) — refuses any other host. Never --prod.
//
//   node scripts/previa-etapa7-cenarios.js [--db postgresql://postgres:postgres@127.0.0.1:55322/postgres]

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
// Canonical JSON (keys sorted): jsonb reorders keys, so a plain stringify of the same data would differ.
const j = (x) => JSON.stringify(x, (k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

(async () => {
  try {
    await sql.begin(async (t) => {
      const [{ id: editor }] = await t`select id from auth.users order by created_at limit 1`;

      const rows = (id) => t`select id, position, image_url, width, height from memorecard_items where topic_page_id = ${id} order by position`;
      const cardsOf = async (id) => (await rows(id)).map((r) => ({ image_url: r.image_url, width: r.width, height: r.height }));
      const setDraft = async (id, cards, revision = 1) => {
        await t`delete from memorecard_drafts where topic_page_id = ${id}`;
        await t`insert into memorecard_drafts (topic_page_id, cards, revision, created_by, updated_by)
                values (${id}, ${t.json(cards)}, ${revision}, ${editor}, ${editor})`;
      };
      const publish = async (id, p_cards, revision = 1) =>
        (await t`select memorecard_draft_publish(${id}::bigint, ${revision}::integer, ${editor}::uuid, ${t.json(p_cards)}::jsonb) r`)[0].r;
      const restore = async (id, v) => (await t`select memorecard_version_restore_to_draft(${id}::bigint, ${v}::integer, ${editor}::uuid) r`)[0].r;
      const draftRow = async (id) => (await t`select cards, revision, restored_from, created_by, updated_by from memorecard_drafts where topic_page_id = ${id}`)[0];
      const versionRows = (id) => t`select version, before_cards, after_cards, source, restored_from, published_by, published_at from memorecard_versions where topic_page_id = ${id} order by version`;
      const newPath = (id, n) => `theme-${id}/17655000000${n}-${String(n).padStart(32, "0")}-card.webp`;
      const cdn = (n) => `https://cdn.test/images/memorecards/rascunho/${n}.webp`;
      const dr = (id, n, w = 800, h = 1000) => ({ path: newPath(id, n), width: w, height: h, filename: `card-${n}.webp` });
      const kept = (c) => ({ image_url: c.image_url, width: c.width, height: c.height });

      // ── fixtures ──
      const [fx] = await t`
        select p.id from pages p
         where p.view = 'revalida-up'
           and (select count(*) from memorecard_items m where m.topic_page_id = p.id) >= 3
           and not exists (select 1 from memorecard_drafts d where d.topic_page_id = p.id)
           and not exists (select 1 from memorecard_versions v where v.topic_page_id = p.id)
         order by p.id limit 1`;
      const [none] = await t`
        select p.id from pages p
         where p.view = 'revalida-up'
           and not exists (select 1 from memorecard_items m where m.topic_page_id = p.id)
           and not exists (select 1 from memorecard_drafts d where d.topic_page_id = p.id)
         order by p.id limit 1`;
      const [other] = await t`
        select p.id from pages p where p.view is distinct from 'revalida-up' order by p.id limit 1`;
      check(!!fx && !!none && !!other, "fixtures: a theme with ≥ 3 cards, a theme without cards and a page that is not a theme",
        { theme: fx && fx.id, empty: none && none.id, other: other && other.id });
      const T = Number(fx.id), E = Number(none.id), O = Number(other.id);
      const original = await cardsOf(T);
      const originalRows = await rows(T);
      const n0 = original.length;

      // Everything else must stay exactly as it is.
      const fingerprint = async () => ({
        others: await t`select topic_page_id, position, image_url, width, height from memorecard_items where topic_page_id not in (${T}, ${E}) order by 1, 2`,
        review: await t`select id, item_type, item_id, due_date from review_schedule where item_type = 'memorecard' order by id`,
        pages: (await t`select count(*)::int n, max(id)::int m from pages`)[0],
      });
      const fp0 = await fingerprint();

      // ── M1 server-only surface ──
      {
        const [b] = await t`select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'memorecards-rascunho'`;
        const [g] = await t`select
          has_function_privilege('authenticated', 'public.memorecard_draft_publish(bigint,integer,uuid,jsonb)', 'execute') a,
          has_function_privilege('anon', 'public.memorecard_version_restore_to_draft(bigint,integer,uuid)', 'execute') b,
          has_function_privilege('service_role', 'public.memorecard_draft_publish(bigint,integer,uuid,jsonb)', 'execute') c,
          has_function_privilege('service_role', 'public.memorecard_version_restore_to_draft(bigint,integer,uuid)', 'execute') d,
          has_function_privilege('service_role', 'public.memorecard_apply_cards(bigint,jsonb)', 'execute') e,
          has_function_privilege('service_role', 'public.memorecard_version_cards(bigint,integer)', 'execute') m,
          to_regprocedure('public.memorecard_version_restore(bigint,integer,uuid)') is null as n,
          has_table_privilege('authenticated', 'public.memorecard_drafts', 'select') f,
          has_table_privilege('anon', 'public.memorecard_versions', 'select') g,
          has_table_privilege('service_role', 'public.memorecard_drafts', 'update') h,
          has_table_privilege('service_role', 'public.memorecard_versions', 'select') i,
          has_table_privilege('service_role', 'public.memorecard_versions', 'update') k,
          has_table_privilege('service_role', 'public.memorecard_versions', 'delete') l`;
        check(b.public === false && Number(b.file_size_limit) === 10485760 && j(b.allowed_mime_types) === j(["image/webp", "image/png", "image/jpeg"]),
          "M1 the bucket memorecards-rascunho is private, images only, 10 MB", b);
        check(!g.a && !g.b && g.c && g.d && !g.e && !g.m && g.n && !g.f && !g.g && g.h && g.i && !g.k && !g.l,
          "M1 server only: no browser role reaches the functions or tables; the service role cannot edit or delete a version; the helpers are internal; the immediate-restore function of the first draft of the patch is gone", g);
        const rls = await t`select relname, relrowsecurity from pg_class where relname in ('memorecard_drafts', 'memorecard_versions') order by 1`;
        const [{ n: pol }] = await t`select count(*)::int n from pg_policies where tablename in ('memorecard_drafts', 'memorecard_versions')`;
        check(rls.length === 2 && rls.every((r) => r.relrowsecurity) && pol === 0, "M1 RLS on both tables with no policy");
        const fk = await t`select conrelid::regclass::text tbl, confdeltype from pg_constraint where contype = 'f' and conrelid in ('public.memorecard_drafts'::regclass) and confrelid = 'public.pages'::regclass`;
        const vfk = await t`select 1 from pg_constraint where contype = 'f' and conrelid = 'public.memorecard_versions'::regclass`;
        check(fk.length === 1 && fk[0].confdeltype === "c" && vfk.length === 0,
          "M1 a draft goes with its theme (cascade); a version outlives anything (no foreign key)");
      }

      // ── M2 refusals, nothing written ──
      {
        let r = await publish(T, original);
        check(r.ok === false && r.error === "NO_DRAFT", "M2 nothing to publish without a draft");

        await setDraft(T, [kept(original[0]), dr(T, 1)], 3);
        r = await publish(T, [original[0], { image_url: cdn("a"), width: 800, height: 1000 }], 2);
        check(r.ok === false && r.error === "DRAFT_CHANGED" && r.revision === 3, "M2 a stale revision is refused (the stored revision is returned)", r);

        await setDraft(O, [dr(O, 1)]);
        r = await publish(O, [{ image_url: cdn("o"), width: 800, height: 1000 }]);
        check(r.ok === false && r.error === "NOT_A_THEME", "M2 only a Revalida Up page is a theme", r.error);
        await t`delete from memorecard_drafts where topic_page_id = ${O}`;

        const draft = [kept(original[0]), dr(T, 1), dr(T, 2, 640, 640)];
        await setDraft(T, draft);
        const good = [original[0], { image_url: cdn("n1"), width: 800, height: 1000 }, { image_url: cdn("n2"), width: 640, height: 640 }];
        const bad = (label, cards, rev = 1) => publish(T, cards, rev).then(async (res) => {
          check(res.ok === false && res.error === "INVALID" && j(await cardsOf(T)) === j(original), `M2 INVALID: ${label}`, res.error);
        });
        await bad("an empty list", []);
        await bad("the count differs from the draft", good.slice(0, 2));
        await bad("an address that is not http(s)", [good[0], { ...good[1], image_url: "ftp://cdn.test/x.webp" }, good[2]]);
        await bad("an address that starts with rascunho", [good[0], { ...good[1], image_url: "rascunho:theme-1/x.webp" }, good[2]]);
        await bad("an address with a space", [good[0], { ...good[1], image_url: "https://cdn.test/a b.webp" }, good[2]]);
        await bad("an empty address", [good[0], { ...good[1], image_url: "" }, good[2]]);
        await bad("a width of 0", [good[0], { ...good[1], width: 0 }, good[2]]);
        await bad("a height of 32768", [good[0], good[1], { ...good[2], height: 32768 }]);
        await bad("a width that is not a whole number", [good[0], { ...good[1], width: 800.5 }, good[2]]);
        await bad("a width written as text", [good[0], { ...good[1], width: "800" }, good[2]]);
        await bad("a size different from the draft's", [good[0], { ...good[1], width: 801 }, good[2]]);
        await bad("a kept image whose address changed", [{ ...good[0], image_url: "https://elsewhere.test/other.webp" }, good[1], good[2]]);
        await bad("a new image pointing at a file the theme already has", [good[0], { ...good[1], image_url: original[1].image_url }, good[2]]);
        const [{ n: still }] = await t`select count(*)::int n from memorecard_drafts where topic_page_id = ${T}`;
        const [{ n: vers }] = await t`select count(*)::int n from memorecard_versions where topic_page_id = ${T}`;
        check(still === 1 && vers === 0, "M2 a refusal keeps the draft and records no version");

        // A kept image of the draft that this theme never had.
        await setDraft(T, [{ image_url: "https://elsewhere.test/other.webp", width: 800, height: 1000 }, dr(T, 1)]);
        r = await publish(T, [{ image_url: "https://elsewhere.test/other.webp", width: 800, height: 1000 }, { image_url: cdn("z"), width: 800, height: 1000 }]);
        check(r.ok === false && r.error === "INVALID" && r.position === 1, "M2 a kept image must be one this theme already had (its position is named)", r);

        // NO_CHANGE: the draft is the published set.
        await setDraft(T, original.map(kept));
        r = await publish(T, original);
        check(r.ok === false && r.error === "NO_CHANGE" && j(await cardsOf(T)) === j(original), "M2 a draft equal to the published set has nothing to replace (NO_CHANGE)");
      }

      // ── M3 publication: in place by position ──
      let afterFirst;
      {
        // Reorder two kept cards, replace the third by a new image, add two: n0 + 2 cards.
        const draft = [kept(original[2]), dr(T, 1), kept(original[0]), dr(T, 2, 640, 640), dr(T, 3, 1080, 1350), ...original.slice(3).map(kept)];
        await setDraft(T, draft);
        const p1 = { image_url: cdn("p1"), width: 800, height: 1000 };
        const p2 = { image_url: cdn("p2"), width: 640, height: 640 };
        const p3 = { image_url: cdn("p3"), width: 1080, height: 1350 };
        const final = [original[2], p1, original[0], p2, p3, ...original.slice(3)];
        const r = await publish(T, final);
        check(r.ok === true && r.version === 1 && r.replaced === n0 && j(r.cards) === j(final), "M3 published: version 1, the replaced count and the cards are returned", { version: r.version, replaced: r.replaced });
        afterFirst = await rows(T);
        check(j(afterFirst.map((x) => ({ image_url: x.image_url, width: x.width, height: x.height }))) === j(final) && afterFirst.every((x, i) => x.position === i + 1),
          "M3 the rows are the draft, positions 1..n");
        const sameIds = originalRows.every((o) => afterFirst.find((a) => a.position === o.position)?.id === o.id);
        check(sameIds && afterFirst.length === n0 + 2, "M3 replaced IN PLACE by position: the existing rows keep their ids, the extra ones are inserted", { before: n0, after: afterFirst.length });
        const [v] = await t`select * from memorecard_versions where topic_page_id = ${T} and version = 1`;
        const [{ n: left }] = await t`select count(*)::int n from memorecard_drafts where topic_page_id = ${T}`;
        check(v && v.source === "importacao" && v.restored_from === null && j(v.before_cards) === j(original) && j(v.after_cards) === j(final) && v.published_by === editor && left === 0,
          "M3 version 1 keeps the set before and after (source importacao, author) and the draft is deleted");
        const fp1 = await fingerprint();
        check(j(fp1) === j(fp0), "M3 other themes, Revisão schedules and pages are untouched");
      }

      // ── M4 a shorter set: positions beyond the new count are deleted ──
      let afterSecond;
      {
        const keep = kept({ ...afterFirst[1] });
        await setDraft(T, [keep, dr(T, 4, 500, 700)]);
        const q = { image_url: cdn("q1"), width: 500, height: 700 };
        const r = await publish(T, [afterFirst[1], q]);
        afterSecond = await rows(T);
        check(r.ok === true && r.version === 2 && afterSecond.length === 2 && afterSecond[0].id === afterFirst[0].id && afterSecond[1].id === afterFirst[1].id
              && afterSecond[0].image_url === afterFirst[1].image_url && afterSecond[1].image_url === q.image_url,
          "M4 a shorter set: positions 1..2 updated in place, the rest removed", { rows: afterSecond.length });
        const [v2] = await t`select before_cards, after_cards from memorecard_versions where topic_page_id = ${T} and version = 2`;
        check(v2.before_cards.length === n0 + 2 && v2.after_cards.length === 2, "M4 version 2 kept the longer set it replaced");
      }

      // ── M5 "Restaurar" creates a DRAFT; nothing published changes (Karina 2026-12-13) ──
      let v1set, snapshot;
      {
        v1set = (await t`select after_cards from memorecard_versions where topic_page_id = ${T} and version = 1`)[0].after_cards;
        const publishedBefore = await rows(T);
        const versionsBefore = await versionRows(T);
        snapshot = versionsBefore; // versions 1 and 2, as the earlier publications wrote them
        const fpBefore = await fingerprint();
        const untouched = async () => j(await rows(T)) === j(publishedBefore) && j(await versionRows(T)) === j(versionsBefore) && j(await fingerprint()) === j(fpBefore);

        let r = await restore(T, 99);
        check(r.ok === false && r.error === "NO_VERSION" && !(await draftRow(T)), "M5 an unknown version is refused and no draft is created");
        r = await restore(T, -1);
        check(r.ok === false && r.error === "NO_VERSION", "M5 a negative version is refused");
        r = await restore(O, 1);
        check(r.ok === false && r.error === "NOT_A_THEME" && !(await draftRow(O)), "M5 only a Revalida Up page is a theme");
        r = await restore(T, 2);
        check(r.ok === false && r.error === "SAME_AS_PUBLISHED" && !(await draftRow(T)), "M5 restoring the set that is published changes nothing (SAME_AS_PUBLISHED), no draft");

        // A draft in progress is NEVER overwritten (the same refusal as the page history of Etapa 6).
        await setDraft(T, [kept(afterSecond[0])], 7);
        const mine = await draftRow(T);
        r = await restore(T, 1);
        const mineAfter = await draftRow(T);
        check(r.ok === false && r.error === "DRAFT_EXISTS" && j(mine) === j(mineAfter) && mineAfter.revision === 7 && mineAfter.restored_from === null && await untouched(),
          "M5 refused while a draft exists: the draft in progress (cards, revision) is left exactly as it was, nothing published changed");
        await t`delete from memorecard_drafts where topic_page_id = ${T}`;

        // Restore version 1 → a draft holding that version's images; students still see the same cards.
        r = await restore(T, 1);
        const d = await draftRow(T);
        check(r.ok === true && r.revision === 1 && r.restored_from === 1 && r.count === v1set.length && r.replaced === 2
              && d.revision === 1 && d.restored_from === 1 && j(d.cards) === j(v1set) && d.created_by === editor && d.updated_by === editor,
          "M5 restoring version 1 creates the theme's draft (revision 1, restored_from 1) with exactly that version's cards", { count: r.count });
        check(d.cards.every((c) => !("path" in c) && /^https?:\/\//.test(c.image_url)),
          "M5 the restored draft holds the version's images as KEPT public addresses (no private-bucket path needed: the files are already on the CDN)");
        check(await untouched(), "M5 the published cards, the version history, Revisão schedules and other themes did not change at all, and no version was recorded");

        // While the restored draft is open, a second restore is refused and the draft stays.
        r = await restore(T, 0);
        const d2 = await draftRow(T);
        check(r.ok === false && r.error === "DRAFT_EXISTS" && j(d2) === j(d), "M5 a second restore while the restored draft is open is refused and changes nothing");

        // Discarding the restored draft leaves everything published as it was.
        await t`delete from memorecard_drafts where topic_page_id = ${T}`;
        check(!(await draftRow(T)) && await untouched(), "M5 discarding a restored draft leaves the published cards and the history intact");

        // Publishing the restored draft brings back that version's images and only then creates the new version.
        r = await restore(T, 1);
        const pr = await publish(T, v1set, 1);
        const now1 = await cardsOf(T);
        const [v3] = await t`select * from memorecard_versions where topic_page_id = ${T} and version = 3`;
        const idsNow = (await rows(T)).map((x) => x.id);
        check(r.ok && pr.ok === true && pr.version === 3 && pr.source === "restauracao" && j(now1) === j(v1set) && v3.source === "restauracao" && v3.restored_from === 1
              && v3.before_cards.length === 2 && j(v3.after_cards) === j(v1set) && v3.published_by === editor && !(await draftRow(T)),
          "M5 publishing the restored draft puts version 1's set back and records version 3 (restauracao, restored_from 1); the draft is gone");
        check(idsNow.length === n0 + 2 && idsNow[0] === afterFirst[0].id && idsNow[1] === afterFirst[1].id,
          "M5 the publication is in place by position (the two rows that existed keep their ids, the others are inserted)");
        const after3 = await versionRows(T);
        check(j(after3.slice(0, 2)) === j(versionsBefore) && after3.length === 3, "M5 versions 1 and 2 are exactly as they were written: nothing was updated or deleted");

        // A restored draft the editor changed is an ordinary publication, not "a restoration of version 2".
        r = await restore(T, 2);
        const v2set = (await t`select after_cards from memorecard_versions where topic_page_id = ${T} and version = 2`)[0].after_cards;
        check(r.ok && j((await draftRow(T)).cards) === j(v2set), "M5 restoring version 2 puts its two cards in a draft", { count: r.count });
        await t`update memorecard_drafts set cards = ${t.json([v2set[0]])}, revision = 2 where topic_page_id = ${T}`;
        const kept2 = await draftRow(T);
        const pr2 = await publish(T, [v2set[0]], 2);
        const [v4] = await t`select source, restored_from from memorecard_versions where topic_page_id = ${T} and version = 4`;
        check(kept2.restored_from === 2 && pr2.ok === true && pr2.version === 4 && v4.source === "importacao" && v4.restored_from === null && (await cardsOf(T)).length === 1,
          "M5 a restored draft the editor then changed is published as an ordinary version (importacao), keeping the restored_from only on the draft");

        // The original (version 0) comes back the same way.
        r = await restore(T, 0);
        const d0 = await draftRow(T);
        check(r.ok && d0.restored_from === 0 && j(d0.cards) === j(original) && (await cardsOf(T)).length === 1,
          "M5 restoring the original (version 0 = the set before the first publication) drafts every first file; students still see the current cards");
        const pr0 = await publish(T, original, 1);
        const [v5] = await t`select * from memorecard_versions where topic_page_id = ${T} and version = 5`;
        check(pr0.ok === true && pr0.version === 5 && j(await cardsOf(T)) === j(original) && v5.source === "restauracao" && v5.restored_from === 0 && j(v5.after_cards) === j(original),
          "M5 publishing the restored original brings back every first file, recorded as version 5 (restauracao, restored_from 0)");

        // Earlier versions' files stay recoverable: the history kept them all and the theme still knows every address.
        const [{ known }] = await t`select memorecard_known_urls(${T}::bigint) as known`;
        const everyUrl = [...original, ...v1set, ...v2set, ...afterFirst, ...afterSecond].map((c) => c.image_url);
        const [{ total }] = await t`select count(*)::int total from memorecard_versions where topic_page_id = ${T}`;
        const final = await versionRows(T);
        check(total === 5 && j(final.slice(0, 2)) === j(versionsBefore) && everyUrl.every((u) => known.includes(u)),
          "M5 nothing was ever deleted from the history, and every address any version ever had is still known to the theme (earlier files stay recoverable)", total);
        check(j(await fingerprint()) === j(fpBefore), "M5 other themes, Revisão schedules and pages stayed untouched through the whole sequence");
      }

      // ── M6 a theme that had no cards: its original is the empty set ──
      {
        await setDraft(E, [dr(E, 1), dr(E, 2)]);
        const r = await publish(E, [{ image_url: cdn("e1"), width: 800, height: 1000 }, { image_url: cdn("e2"), width: 800, height: 1000 }]);
        const [{ n: n1 }] = await t`select count(*)::int n from memorecard_items where topic_page_id = ${E}`;
        // an ordinary draft may not publish an empty list
        await setDraft(E, []);
        const re = await publish(E, []);
        await t`delete from memorecard_drafts where topic_page_id = ${E}`;
        check(re.ok === false && re.error === "INVALID", "M6 an empty list is refused for an ordinary draft (an accidental empty list never unpublishes a theme)");

        const r0 = await restore(E, 0);
        const dE = await draftRow(E);
        const [{ n: nMid }] = await t`select count(*)::int n from memorecard_items where topic_page_id = ${E}`;
        check(r.ok && n1 === 2 && r0.ok && r0.count === 0 && dE.restored_from === 0 && dE.cards.length === 0 && nMid === 2,
          "M6 restoring the original of a theme that had no cards drafts an empty set; the two published cards stay until publication");
        const pe = await publish(E, []);
        const [{ n: n2 }] = await t`select count(*)::int n from memorecard_items where topic_page_id = ${E}`;
        const [ve] = await t`select source, restored_from, jsonb_array_length(after_cards) k from memorecard_versions where topic_page_id = ${E} and version = 2`;
        check(pe.ok === true && n2 === 0 && ve.source === "restauracao" && ve.restored_from === 0 && ve.k === 0,
          "M6 publishing that exact restoration empties the theme again (back to Em breve), recorded as a restoration");

        // A restored draft of a NON-empty version, emptied by the editor, is an empty list again: refused.
        const rr = await restore(E, 1);
        await t`update memorecard_drafts set cards = '[]'::jsonb, revision = 2 where topic_page_id = ${E}`;
        const pz = await publish(E, [], 2);
        const [{ n: n3 }] = await t`select count(*)::int n from memorecard_items where topic_page_id = ${E}`;
        check(rr.ok && pz.ok === false && pz.error === "INVALID" && n3 === 0, "M6 a restored draft emptied by the editor cannot publish an empty list (only the exact restoration of an empty version can)");
        await t`delete from memorecard_drafts where topic_page_id = ${E}`;
      }

      // ── M7 the rollback file ──
      {
        const rb = fs.readFileSync(path.join(__dirname, "..", "schema-patch-previa-conteudo-etapa7-rollback.sql"), "utf8")
          .replace(/^\s*BEGIN;\s*$/m, "").replace(/^\s*COMMIT;\s*$/m, "");
        const patch = fs.readFileSync(path.join(__dirname, "..", "schema-patch-previa-conteudo-etapa7.sql"), "utf8")
          .replace(/^\s*BEGIN;\s*$/m, "").replace(/^\s*COMMIT;\s*$/m, "");
        let refused = false;
        await setDraft(T, original.map(kept));
        try { await t.savepoint(async (s) => { await s.unsafe(rb); }); } catch (e) { refused = /MemoreCards draft exists/.test(e.message); }
        await t`delete from memorecard_drafts where topic_page_id = ${T}`;
        let outcome = null;
        try {
          await t.savepoint(async (s) => {
            await s.unsafe(rb);
            const [{ fns }] = await s`select count(*)::int fns from pg_proc where proname in ('memorecard_dim', 'memorecard_cards_of', 'memorecard_known_urls', 'memorecard_version_cards', 'memorecard_clean_cards', 'memorecard_apply_cards', 'memorecard_draft_publish', 'memorecard_version_restore_to_draft', 'memorecard_version_restore')`;
            const [{ draftTbl }] = await s`select to_regclass('public.memorecard_drafts') is not null as "draftTbl"`;
            const [{ n }] = await s`select count(*)::int n from memorecard_versions`;
            const [{ n: items }] = await s`select count(*)::int n from memorecard_items where topic_page_id = ${T}`;
            if (fns !== 0 || draftTbl || n === 0 || items !== n0) throw new Error(`rollback incomplete: ${fns} functions, drafts table ${draftTbl}, ${n} versions, ${items} cards`);
            // …and the patch applies again on top (also where the first draft's immediate-restore function exists), finding the history in place.
            await s.unsafe(`create function public.memorecard_version_restore(bigint, integer, uuid) returns jsonb language sql as $$ select '{}'::jsonb $$`);
            await s.unsafe(patch);
            const [{ fns2 }] = await s`select count(*)::int fns2 from pg_proc where proname in ('memorecard_dim', 'memorecard_cards_of', 'memorecard_known_urls', 'memorecard_version_cards', 'memorecard_clean_cards', 'memorecard_apply_cards', 'memorecard_draft_publish', 'memorecard_version_restore_to_draft', 'memorecard_version_restore')`;
            const [{ n: n2 }] = await s`select count(*)::int n from memorecard_versions where topic_page_id = ${T}`;
            if (fns2 !== 8 || n2 !== 5) throw new Error(`re-apply incomplete: ${fns2} functions, ${n2} versions`);
            throw new Rollback();
          });
        } catch (e) { outcome = e instanceof Rollback ? null : e.message; }
        check(refused && outcome === null, "M7 the rollback refuses while a draft exists; it removes the functions and the drafts table, keeps the history and the published cards; the patch re-applies on top (and drops the first draft's immediate restore)", outcome);
        await t`delete from memorecard_drafts where topic_page_id = ${T}`;

        // Applying the patch a second time, with a restored draft open, keeps that draft exactly as it is.
        let again = null;
        await setDraft(T, original.map(kept), 4);
        await t`update memorecard_drafts set restored_from = 1 where topic_page_id = ${T}`;
        const before = await draftRow(T);
        try {
          await t.savepoint(async (s) => {
            await s.unsafe(patch);
            await s.unsafe(patch);
            const [row] = await s`select cards, revision, restored_from, created_by, updated_by from memorecard_drafts where topic_page_id = ${T}`;
            if (j(row) !== j(before)) throw new Error("the open draft changed");
            throw new Rollback();
          });
        } catch (e) { again = e instanceof Rollback ? null : e.message; }
        check(again === null, "M7 the patch is idempotent: applied again with a restored draft open, the draft (cards, revision, restored_from) is untouched", again);
        await t`delete from memorecard_drafts where topic_page_id = ${T}`;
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
