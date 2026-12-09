// The commercial catalog (Revalida Plus, etapa 4 — part 1) played out on a real database inside
// ONE transaction that is ALWAYS rolled back.
//
//   node scripts/catalogo-cenarios.js --db <url>    (default: the local Supabase; or the rehearsal copy)
//   node scripts/catalogo-cenarios.js --textos      (only the text-draft scenarios 65–81, Karina 2026-12-05;
//                                                    the full run stops at 2 on a database already switched to 'produtos')
//
// NEVER on production (permanent rule, Karina 2026-11-29): it applies DDL and holds locks inside its
// rolled-back transaction. `--prod` is refused.
//
// The catalog has been the store's source (catalog_source = 'produtos') since the 01/12 cutover and the 04/12 launch, on
// production and on every copy of it. Three checks of this script (2, 4, 5) encoded the rule of BEFORE that — the store
// reading the turmas, a turma's product mirrored from it — and failed on every database in today's state (7/10, then the
// run stopped at a product that the mirror used to price). They are replaced below by the equivalent checks of the rules
// in force today (Karina 2026-12-09, §7: "não quero simplesmente retirar ou ignorar as três verificações"). The database
// is not changed to satisfy them: the patches are the same; only what the script expects of the starting state moved.
//
// It applies schema-patch-catalogo-comercial.sql (and, for the coupon scenarios, schema-patch-catalogo-cupons.sql) on top of whatever the database has, creates its
// own turmas, products and campaigns (prefixed zz-), and checks the database functions against her
// commercial plan — and that nothing the storefront reads today has moved.

const fs = require("fs");
const path = require("path");
const postgres = require("postgres");

const args = process.argv.slice(2);
const root = path.join(__dirname, "..");
function dbUrl() {
  const i = args.indexOf("--db");
  if (i >= 0) return args[i + 1];
  if (args.includes("--prod")) {
    console.error("Refused: this script applies DDL and takes locks inside its transaction. Run it on the local database or on the rehearsal copy (--db <url>), never on production.");
    process.exit(2);
  }
  return "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
}

class Rollback extends Error {}
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};

// ── Draft + preview before publish for the TEXTS (Karina 2026-12-05) — schema-patch-catalogo-rascunho-textos.sql ──
//   Part 1: a product sheet's texts; Part 2: site_content texts edited in the preview. Her condition: an older
//   draft never silently overwrites a correction made on the public version after it. Self-contained (own turma,
//   product and keys, prefixed zz), so it runs whatever the switch says: `--textos` runs only these.
async function textDraftScenarios(tx) {
  const fingerprint = async () => {
    const [m] = await tx`select count(*)::int n, coalesce(md5(string_agg(md5(t::text), '' order by t.user_id, t.cohort_id)), '') h from user_cohort_memberships t`;
    const [o] = await tx`select count(*)::int n, coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '') h from orders t`;
    return JSON.stringify([m.n, m.h, o.n, o.h]);
  };
  await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-catalogo-rascunho-textos.sql"), "utf8"));
  const tBefore = await fingerprint();
  const realPricesBefore = JSON.stringify(await tx`select id, price_cents, status, next_price_cents, next_price_at, sale_starts_at, sale_ends_at, display_order, price_headline, headline_installments, installment_override_cents from revalida_products where slug not like 'zz%' order by id`);
  const [{ id: tc }] = await tx`
    insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active, is_for_sale, price_cents)
    values ('zzt-texts', 'zzt-texts', current_date + 400, false, now() - interval '10 days', now() + interval '400 days', true, false, 249700)
    returning id`;
  const [{ id: tp }] = await tx`select id from revalida_products where kind = 'revalida' and first_cohort_id = ${tc}`;
  await tx`update revalida_products set status = 'published', price_cents = 249700, description = 'Descrição publicada', access_text = 'Acesso até a prova', cta_text = 'Quero me matricular' where id = ${tp}`;
  const row = async () => (await tx`select name, tagline, description, access_text, d60_text, price_note, cta_text, pay_headline_text, pay_below_text, pay_total_text, price_cents, status, next_price_cents, display_order from revalida_products where id = ${tp}`)[0];
  const texts = async () => { const r = await row(); return { name: r.name, tagline: r.tagline, description: r.description, access_text: r.access_text, d60_text: r.d60_text, price_note: r.price_note, cta_text: r.cta_text, pay_headline_text: r.pay_headline_text, pay_below_text: r.pay_below_text, pay_total_text: r.pay_total_text }; };
  const saveP = async (over) => (await tx`select revalida_product_text_draft_save(${tp}::smallint, ${tx.json({ ...(await texts()), ...over })}, null) n`)[0].n;
  const publishP = async (res = {}) => (await tx`select revalida_product_text_draft_publish(${tp}::smallint, null, ${tx.json(res)}) r`)[0].r;
  const draftRow = async () => (await tx`select fields, base from revalida_product_text_drafts where product_id = ${tp}`)[0] ?? null;

  const n1 = await saveP({ description: "Descrição do rascunho" });
  const d1 = await draftRow();
  const r1 = await row();
  check("65. [Part 1] saving a draft keeps the public texts as they are; the draft remembers the public value it was based on",
    n1 === 1 && r1.description === "Descrição publicada" && d1.fields.description === "Descrição do rascunho" && d1.base.description === "Descrição publicada",
    JSON.stringify([n1, r1.description, d1 && d1.base.description]));

  const privs = await tx`
    select t, has_table_privilege('anon', t, 'select') a, has_table_privilege('authenticated', t, 'select') b,
           (select relrowsecurity from pg_class where oid = t::regclass) rls
      from unnest(array['public.revalida_product_text_drafts', 'public.site_content_drafts']) t`;
  const fnPrivs = await tx`select p.proname, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') b
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
     and p.proname in ('revalida_product_text_columns', 'revalida_product_public_texts', 'revalida_product_text_draft_save', 'revalida_product_text_draft_publish', 'site_content_draft_save', 'site_content_drafts_publish')`;
  let anonRead = "read";
  try { await tx.savepoint(async (sp) => { await sp`set local role anon`; await sp`select count(*) from revalida_product_text_drafts`; }); } catch { anonRead = "refused"; }
  check("66. drafts are not readable from the browser: RLS on, no grant to anon / authenticated, the six functions service-role only",
    privs.every((p) => !p.a && !p.b && p.rls) && fnPrivs.length === 6 && fnPrivs.every((f) => !f.a && !f.b) && anonRead === "refused",
    JSON.stringify([privs.length, fnPrivs.length, anonRead]));

  const pub1 = await publishP();
  const r2 = await row();
  const [aud1] = await tx`select details from admin_audit_log where action = 'product_texts_publish' and (details->>'product_id')::int = ${tp} order by id desc limit 1`;
  check("67. [Part 1] publishing copies the draft to the public column in one step, audits it and clears the draft",
    pub1.status === "published" && r2.description === "Descrição do rascunho" && (await draftRow()) === null
      && !!aud1 && aud1.details.changes.description.before === "Descrição publicada" && aud1.details.changes.description.after === "Descrição do rascunho",
    JSON.stringify(pub1));

  // her condition: draft → direct correction of the public version → publish the older draft
  await saveP({ cta_text: "Texto do rascunho" });
  await tx`update revalida_products set cta_text = 'Correção feita no site' where id = ${tp}`; // what the sheet's live Salvar does
  const pub2 = await publishP();
  const r3 = await row();
  check("68. [Karina's condition, Part 1] the older draft does NOT overwrite the newer correction: publish stops with the conflict (three versions) and changes nothing",
    pub2.status === "conflict" && pub2.conflicts.length === 1 && pub2.conflicts[0].field === "cta_text"
      && pub2.conflicts[0].base === "Quero me matricular" && pub2.conflicts[0].public === "Correção feita no site" && pub2.conflicts[0].draft === "Texto do rascunho"
      && r3.cta_text === "Correção feita no site" && (await draftRow()) !== null,
    JSON.stringify(pub2));
  const pub3 = await publishP({ cta_text: "public" });
  const r4 = await row();
  check("69. [Part 1] her explicit choice 'keep the public version': published, the correction stays, recorded as kept",
    pub3.status === "published" && r4.cta_text === "Correção feita no site" && JSON.stringify(pub3.kept_public) === '["cta_text"]' && (await draftRow()) === null,
    JSON.stringify(pub3));
  await saveP({ cta_text: "Rascunho de novo" });
  await tx`update revalida_products set cta_text = 'Outra correção' where id = ${tp}`;
  const pub4 = await publishP({ cta_text: "draft" });
  check("70. [Part 1] her explicit choice 'publish the draft anyway': the draft replaces the correction, recorded as forced",
    pub4.status === "published" && (await row()).cta_text === "Rascunho de novo" && JSON.stringify(pub4.forced) === '["cta_text"]', JSON.stringify(pub4));

  await saveP({ description: "Descrição 3" });
  await tx`update revalida_products set access_text = 'Acesso corrigido no site' where id = ${tp}`;
  const pub5 = await publishP();
  const r5 = await row();
  check("71. [Part 1] a field the draft did not change is never overwritten — a later correction of it survives without a warning",
    pub5.status === "published" && r5.description === "Descrição 3" && r5.access_text === "Acesso corrigido no site", JSON.stringify([pub5.status, r5.access_text]));

  let priceRefused = false;
  try { await tx.savepoint((sp) => sp`select revalida_product_text_draft_save(${tp}::smallint, ${sp.json({ price_cents: 1 })}, null)`); } catch (e) { priceRefused = /TEXT_DRAFT_BAD_FIELDS/.test(e.message); }
  const r6 = await row();
  check("72. a price can never enter a draft (refused), and no publish above moved the price, status, programmed price or order",
    priceRefused && r6.price_cents === 249700 && r6.status === "published" && r6.next_price_cents === null && r6.display_order === r1.display_order,
    JSON.stringify([priceRefused, r6.price_cents, r6.status]));

  const n0 = await saveP({});
  check("73. [Part 1] a draft identical to the public texts is not kept", n0 === 0 && (await draftRow()) === null);
  await saveP({ price_note: "Nota do rascunho" });
  await tx`delete from revalida_product_text_drafts where product_id = ${tp}`; // what Descartar rascunho does
  check("74. [Part 1] discarding throws the draft away and leaves the public texts untouched", (await draftRow()) === null && (await row()).price_note === null);

  // Part 2: site texts
  await tx`insert into site_content (key, value) values ('zz.rascunho.a', 'Publicado A'), ('zz.rascunho.b', 'Publicado B')`;
  const sc = async (k) => ((await tx`select value from site_content where key = ${k}`)[0] ?? {}).value ?? null;
  const saveS = async (k, v) => (await tx`select site_content_draft_save(${k}, ${v}, null) d`)[0].d;
  const publishS = async (res = {}) => (await tx`select site_content_drafts_publish(null, ${tx.json(res)}) r`)[0].r;
  const drafts = async () => (await tx`select count(*)::int n from site_content_drafts`)[0].n;
  await tx`delete from site_content_drafts`;
  const s1 = await saveS("zz.rascunho.a", "Rascunho A");
  check("75. [Part 2] an inline edit in the preview is a draft: the public text is unchanged", s1 === true && (await sc("zz.rascunho.a")) === "Publicado A" && (await drafts()) === 1);
  const ps1 = await publishS();
  const [aud2] = await tx`select details from admin_audit_log where action = 'site_texts_publish' order by id desc limit 1`;
  check("76. [Part 2] publish applies ALL drafted texts at once, audits and clears them",
    ps1.status === "published" && (await sc("zz.rascunho.a")) === "Rascunho A" && (await drafts()) === 0 && aud2.details.changes["zz.rascunho.a"].after === "Rascunho A",
    JSON.stringify(ps1));
  await saveS("zz.rascunho.a", "Rascunho A2");
  await saveS("zz.rascunho.b", "Rascunho B2");
  await tx`update site_content set value = 'Corrigido na página pública' where key = 'zz.rascunho.b'`; // the public page's immediate inline save
  const ps2 = await publishS();
  check("77. [Karina's condition, Part 2] the older draft of B does not overwrite the correction: conflict listed, NOTHING published (not even A)",
    ps2.status === "conflict" && ps2.conflicts.length === 1 && ps2.conflicts[0].key === "zz.rascunho.b" && ps2.conflicts[0].public === "Corrigido na página pública"
      && (await sc("zz.rascunho.a")) === "Rascunho A" && (await sc("zz.rascunho.b")) === "Corrigido na página pública" && (await drafts()) === 2,
    JSON.stringify(ps2));
  const ps3 = await publishS({ "zz.rascunho.b": "public" });
  check("78. [Part 2] with her choice (keep the public B): A is published, B keeps the correction, all drafts cleared",
    ps3.status === "published" && (await sc("zz.rascunho.a")) === "Rascunho A2" && (await sc("zz.rascunho.b")) === "Corrigido na página pública" && (await drafts()) === 0,
    JSON.stringify(ps3));
  const same = await saveS("zz.rascunho.a", "Rascunho A2");
  const noRow = await saveS("zz.rascunho.sem-linha", "");
  check("79. [Part 2] a draft equal to the public text (or empty over no text) is not kept", same === false && noRow === false && (await drafts()) === 0);
  await saveS("zz.rascunho.a", "Descartar isto");
  await tx`delete from site_content_drafts`; // what Descartar todos does
  check("80. [Part 2] discarding all leaves the public texts untouched", (await sc("zz.rascunho.a")) === "Rascunho A2" && (await drafts()) === 0);

  // Karina 2026-12-06: a content admin may publish the page texts, never a payment text (not even jointly).
  const PAY_KEYS = ["pricing.pay.headline", "pricing.pay.below", "pricing.pay.total"];
  const payBefore = await sc("pricing.pay.below");
  const publishAs = async (forbidden, allowed = null) => (await tx`select site_content_drafts_publish(null, ${tx.json({})}, ${forbidden}::text[], ${allowed}::text[]) r`)[0].r;
  await saveS("zz.rascunho.a", "Texto da página pelo conteúdo");
  await saveS("pricing.pay.below", (payBefore ?? "") + " (rascunho de pagamento)");
  const pc1 = await publishAs(PAY_KEYS);
  check("82. [content_admin] a joint publication with a drafted payment text is refused WHOLE: nothing published, both drafts kept",
    pc1.status === "forbidden" && pc1.keys.length === 1 && pc1.keys[0] === "pricing.pay.below"
      && (await sc("zz.rascunho.a")) === "Rascunho A2" && (await sc("pricing.pay.below")) === payBefore && (await drafts()) === 2,
    JSON.stringify(pc1));
  const pbb = await publishAs(null, PAY_KEYS);
  check("82b. [billing_admin] the same joint publication is refused WHOLE too (a page text is not theirs): nothing published",
    pbb.status === "forbidden" && pbb.keys.length === 1 && pbb.keys[0] === "zz.rascunho.a"
      && (await sc("zz.rascunho.a")) === "Rascunho A2" && (await sc("pricing.pay.below")) === payBefore && (await drafts()) === 2,
    JSON.stringify(pbb));
  const pb1 = await publishAs(null);
  check("83. [super admin] the same joint publication goes through (page text + payment text), audited",
    pb1.status === "published" && (await sc("zz.rascunho.a")) === "Texto da página pelo conteúdo"
      && (await sc("pricing.pay.below")) === (payBefore ?? "") + " (rascunho de pagamento)" && (await drafts()) === 0,
    JSON.stringify(pb1));
  await saveS("zz.rascunho.b", "Só texto da página");
  const pc2 = await publishAs(PAY_KEYS);
  check("84. [content_admin] with only page texts drafted, the content admin publishes them",
    pc2.status === "published" && (await sc("zz.rascunho.b")) === "Só texto da página" && (await drafts()) === 0, JSON.stringify(pc2));
  await saveS("pricing.pay.total", "Total do rascunho de pagamento");
  const pb2 = await publishAs(null, PAY_KEYS);
  check("84b. [billing_admin] with only payment texts drafted, the billing admin publishes them",
    pb2.status === "published" && (await sc("pricing.pay.total")) === "Total do rascunho de pagamento" && (await drafts()) === 0, JSON.stringify(pb2));

  const realPricesAfter = JSON.stringify(await tx`select id, price_cents, status, next_price_cents, next_price_at, sale_starts_at, sale_ends_at, display_order, price_headline, headline_installments, installment_override_cents from revalida_products where slug not like 'zz%' order by id`);
  check("81. no real product's price, status, programmed price, sale window, order or instalment presentation moved; every enrollment and order exactly as before",
    realPricesAfter === realPricesBefore && (await fingerprint()) === tBefore);
}

(async () => {
  const sql = postgres(dbUrl(), { prepare: false, max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      if (args.includes("--textos")) {
        await textDraftScenarios(tx);
        throw new Rollback();
      }
      // What must come out of everything below untouched: every enrollment and every order that exists.
      const fingerprint = async () => {
        const [m] = await tx`select count(*)::int n, coalesce(md5(string_agg(md5(t::text), '' order by t.user_id, t.cohort_id)), '') h from user_cohort_memberships t`;
        const [o] = await tx`select count(*)::int n, coalesce(md5(string_agg(md5(t::text), '' order by t.id)), '') h from orders t`;
        return JSON.stringify([m.n, m.h, o.n, o.h]);
      };
      const membersBefore = await fingerprint();
      const hasHeadline = (await tx`select 1 from information_schema.columns where table_schema = 'public' and table_name = 'revalida_products' and column_name = 'price_headline'`).length > 0;
      if (!hasHeadline) await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-catalogo-parcelamento.sql"), "utf8"));
      const realBefore = JSON.stringify(await tx`select id, price_cents, status, next_price_cents, next_price_at, sale_starts_at, sale_ends_at, price_headline from revalida_products where slug not like 'zz%' order by id`);
      const turmasBefore = await tx`select id, slug, price_cents, sale_price_cents, sale_price_starts_at, sale_price_ends_at, sale_badge_label, is_for_sale, sale_ends_at, display_order, active from cohorts order by id`;
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-catalogo-comercial.sql"), "utf8"));
      const turmasAfter = await tx`select id, slug, price_cents, sale_price_cents, sale_price_starts_at, sale_price_ends_at, sale_badge_label, is_for_sale, sale_ends_at, display_order, active from cohorts order by id`;
      check("1. no turma changed: prices, promotions and sale status exactly as before", JSON.stringify(turmasBefore) === JSON.stringify(turmasAfter));
      // REPLACES old check 2, "the storefront still reads the turmas (switch is off)": that was the state until the
      // 01/12 cutover. Today the equivalent rule is that the store reads the PRODUCTS.
      const [{ src }] = await tx`select catalog_source() src`;
      check("2. the storefront reads the PRODUCTS (catalog_source = 'produtos', the state in force since the 01/12 cutover and the 04/12 launch)", src === "produtos");

      const mirror = await tx`
        select p.slug, p.price_cents pp, c.price_cents cp, p.status, c.is_for_sale, p.sale_ends_at ps, c.sale_ends_at cs, p.display_order pd, coalesce(c.display_order,0) cd
          from revalida_products p join cohorts c on c.id = p.first_cohort_id where p.kind = 'revalida'`;
      check("3. every individual product mirrors its turma (price, sale status, sale end, order)",
        mirror.every((m) => m.pp === m.cp && (m.status === "published") === (m.is_for_sale && m.cp != null) && String(m.ps) === String(m.cs) && m.pd === m.cd),
        `${mirror.length} products`);

      const cohort = async (slug, exam, price, sale) =>
        (await tx`
          insert into cohorts (slug, name, test_date, date_confirmed, membership_starts_at, membership_ends_at, active, is_for_sale, price_cents)
          values (${slug}, ${slug}, (current_date + ${exam}::int), false, now() - interval '10 days', now() + (${exam} || ' days')::interval, true, ${sale}, ${price})
          returning id`)[0].id;
      const c1 = await cohort("zz-27-2", 300, 229700, true);
      const c2 = await cohort("zz-28-1", 480, 299700, false);
      const pid = async (cid) => (await tx`select id from revalida_products where kind='revalida' and first_cohort_id = ${cid}`)[0].id;
      const p1 = await pid(c1), p2 = await pid(c2);
      const [n1] = await tx`select price_cents, status from revalida_products where id = ${p1}`;
      const [n2] = await tx`select price_cents, status from revalida_products where id = ${p2}`;
      let publishUnpriced = "accepted";
      try { await tx.savepoint((sp) => sp`update revalida_products set status = 'published' where id = ${p1}`); }
      catch (e) { publishUnpriced = /published_needs_price/.test(String(e.message)) ? "refused" : String(e.message); }
      // REPLACES old check 4, "a new turma's product is mirrored at once (for sale → published, not for sale → draft)":
      // the mirror is off since the cutover, so the turma's own price and 'à venda' no longer reach the product. Today the
      // product is born at once (the trigger still creates it) as a DRAFT with NO price, and a published product can never
      // lack one — so it cannot go on the shelf until it is priced in Produtos e campanhas.
      check("4. a new turma's product is born at once as a DRAFT with no price (nothing is mirrored from the turma), and cannot be published until it is priced",
        n1.price_cents == null && n1.status === "draft" && n2.price_cents == null && n2.status === "draft" && publishUnpriced === "refused",
        JSON.stringify([n1, n2, publishUnpriced]));
      // What the Produtos e campanhas screen does today, and what the mirror used to do by itself: price and publish.
      const putOnShelf = (id, cents, status = "published") => tx`update revalida_products set price_cents = ${cents}, status = ${status} where id = ${id}`;
      await putOnShelf(p1, 229700);
      await putOnShelf(p2, 299700, "draft");
      const onSale1 = async () => (await tx`select product_on_sale(${p1}::smallint, now()) s`)[0].s;

      const onSaleBefore = await onSale1();
      await tx`update cohorts set price_cents = 239700, is_for_sale = false where id = ${c1}`;
      const [n1b] = await tx`select price_cents, status from revalida_products where id = ${p1}`;
      // REPLACES old check 5, "editing the turma in the Turmas form keeps the product in step (off sale → closed)": the
      // product no longer follows the turma. Today editing the turma's price and 'à venda' leaves the product on the shelf
      // at its own price (the Turmas screen locks those fields and points to Produtos).
      check("5. editing the turma in the Turmas form no longer moves the product: it keeps its own price and stays published and on sale",
        onSaleBefore === true && n1b.price_cents === 229700 && n1b.status === "published" && (await onSale1()) === true, JSON.stringify([n1b, onSaleBefore]));
      await tx`update cohorts set price_cents = 229700, is_for_sale = true where id = ${c1}`;

      // A Plus product, prepared as a draft
      const [{ id: plus }] = await tx`
        insert into revalida_products (slug, kind, name, first_cohort_id, second_cohort_id, price_cents, status)
        values ('zz-plus', 'revalida_plus', 'zz Plus', ${c1}, ${c2}, 399700, 'draft') returning id`;
      const sale = async (id, at = null) => (await tx`select product_on_sale(${id}::smallint, coalesce(${at}::timestamptz, now())) s`)[0].s;
      check("6. a draft product is not for sale", (await sale(plus)) === false);
      await tx`update revalida_products set status = 'published' where id = ${plus}`;
      check("7. published: for sale", (await sale(plus)) === true);
      await tx`update revalida_products set sale_starts_at = now() + interval '5 days', sale_ends_at = now() + interval '30 days' where id = ${plus}`;
      check("8. programmed sale start: not for sale before, for sale inside, not after",
        (await sale(plus)) === false && (await sale(plus, new Date(Date.now() + 6 * 864e5))) === true && (await sale(plus, new Date(Date.now() + 31 * 864e5))) === false);
      await tx`update revalida_products set sale_starts_at = null, sale_ends_at = null where id = ${plus}`;
      await tx`update cohorts set active = false where id = ${c2}`;
      check("9. a Plus whose second turma is inactive is not for sale", (await sale(plus)) === false);
      await tx`update cohorts set active = true where id = ${c2}`;
      let refused = false;
      try { await tx.savepoint((sp) => sp`update revalida_products set price_cents = null where id = ${plus}`); } catch { refused = true; }
      check("10. a published product can never be left without a price", refused);

      // Ano Novo: 30% on 2027.2, 2028.1 and the Plus — her figures
      await tx`update revalida_products set status = 'published' where id = ${p2}`;
      const start = new Date(Date.now() + 2 * 864e5), end = new Date(Date.now() + 12 * 864e5);
      const [{ id: camp }] = await tx`
        insert into revalida_campaigns (name, badge_label, discount_label, starts_at, ends_at, status)
        values ('zz Ano Novo', 'ANO NOVO', '{percentual}% de desconto', ${start}, ${end}, 'draft') returning id`;
      await tx`insert into revalida_campaign_products (campaign_id, product_id, promo_price_cents) values
        (${camp}, ${p1}, 160790), (${camp}, ${p2}, 209790), (${camp}, ${plus}, 279790)`;
      const offer = async (id, at = null) => (await tx`select * from product_offer(${id}::smallint, coalesce(${at}::timestamptz, now()))`)[0];
      const mid = new Date(Date.now() + 5 * 864e5), late = new Date(Date.now() + 13 * 864e5);
      let o = await offer(p1, mid);
      check("11. a draft campaign changes no price, even inside its dates", o.price_cents === 229700 && o.campaign_id === null);
      await tx`update revalida_campaigns set status = 'published' where id = ${camp}`;
      o = await offer(p1);
      check("12. published but not started: regular price", o.price_cents === 229700 && o.campaign_id === null);
      const [a, b, c] = [await offer(p1, mid), await offer(p2, mid), await offer(plus, mid)];
      check("13. inside the window: R$ 1.607,90 / R$ 2.097,90 / R$ 2.797,90, regular prices kept for the struck figure",
        a.price_cents === 160790 && a.regular_cents === 229700 && b.price_cents === 209790 && b.regular_cents === 299700 && c.price_cents === 279790 && c.regular_cents === 399700 && a.campaign_id === camp);
      o = await offer(p1, late);
      check("14. after the end: back to the regular price by itself", o.price_cents === 229700 && o.campaign_id === null);
      await tx`update revalida_campaigns set status = 'ended', ended_at = now() where id = ${camp}`;
      o = await offer(p1, mid);
      check("15. ended by hand: regular price at once", o.price_cents === 229700 && o.campaign_id === null);
      await tx`update revalida_campaigns set status = 'published', ended_at = null where id = ${camp}`;

      // A permanent change of the regular price, programmed (2027.1: R$ 2.997 → R$ 1.997)
      const c3 = await cohort("zz-27-1", 120, 299700, true);
      const p3 = await pid(c3);
      await putOnShelf(p3, 299700);
      await tx`update revalida_products set next_price_cents = 199700, next_price_at = ${start} where id = ${p3}`;
      const before = await offer(p3), after = await offer(p3, mid);
      check("16. programmed permanent price: R$ 2.997,00 until its date, R$ 1.997,00 from then on, with no campaign",
        before.price_cents === 299700 && after.price_cents === 199700 && after.regular_cents === 199700 && after.campaign_id === null);

      // A campaign price that is not below the regular price is ignored
      await tx`insert into revalida_campaign_products (campaign_id, product_id, promo_price_cents) values (${camp}, ${p3}, 209790)`;
      o = await offer(p3, mid);
      check("17. a campaign price not below the regular price is ignored (R$ 2.097,90 vs the new R$ 1.997,00)", o.price_cents === 199700 && o.campaign_id === null);

      // Two campaigns at once → the lower price
      const [{ id: camp2 }] = await tx`
        insert into revalida_campaigns (name, starts_at, ends_at, status) values ('zz Outra', ${start}, ${end}, 'published') returning id`;
      await tx`insert into revalida_campaign_products (campaign_id, product_id, promo_price_cents) values (${camp2}, ${p1}, 150000)`;
      o = await offer(p1, mid);
      check("18. two campaigns at once: the lower price wins", o.price_cents === 150000 && o.campaign_id === camp2);

      // After the switch, the Turmas form no longer drives the product
      await tx`update site_settings set value = 'produtos' where key = 'catalog_source'`;
      await tx`update cohorts set price_cents = 111100 where id = ${c1}`;
      const [n1c] = await tx`select price_cents from revalida_products where id = ${p1}`;
      check("19. after the switch a turma edit no longer changes the product's price", n1c.price_cents === 229700);
      await tx`update site_settings set value = 'turmas' where key = 'catalog_source'`;

      // Deleting a campaign leaves products and orders alone
      await tx`delete from revalida_campaigns where id in (${camp}, ${camp2})`;
      const [{ n }] = await tx`select count(*)::int n from revalida_products where id in (${p1}, ${p2}, ${plus}, ${p3})`;
      check("20. deleting a campaign removes only the campaign", n === 4);

      const real = await tx`select id, slug, price_cents, is_for_sale from cohorts where slug not like 'zz-%' order by id`;
      check("21. real turmas untouched by all of this",
        JSON.stringify(real.map((r) => [r.id, r.price_cents, r.is_for_sale])) === JSON.stringify(turmasBefore.map((r) => [r.id, r.price_cents, r.is_for_sale])));

      // ── part 3: coupons under the switch (schema-patch-catalogo-cupons.sql) ─────────────────
      const outcome = async (fn) => {
        let out;
        try { await tx.savepoint(async (sp) => { out = JSON.stringify(await fn(sp)); }); }
        catch (e) { out = (String(e.message).match(/COUPON_[A-Z_]+/) || [String(e.message)])[0]; }
        return out;
      };
      const preview = (code, slug, base) => outcome((sp) => sp`select discount_cents, final_amount_cents, is_full_discount from preview_coupon(${code}, ${slug}, ${base}::int)`);
      const realPairs = await tx`
        select k.code, c.slug, c.price_cents,
               case when cohort_sale_price_active(c.slug) then c.sale_price_cents else c.price_cents end as effective
          from coupons k cross join cohorts c
         where c.slug not like 'zz-%' and c.price_cents is not null order by k.id, c.id`;
      const snapshot = async () => {
        const out = [];
        for (const r of realPairs) out.push([r.code, r.slug, await preview(r.code, r.slug, r.effective), await preview(r.code, r.slug, r.price_cents)]);
        return JSON.stringify(out);
      };
      const couponsBefore = await snapshot();
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-catalogo-cupons.sql"), "utf8"));
      check("22. with the switch on 'turmas', every real coupon answers exactly as before on every real turma (at the price in force and at the list price)",
        couponsBefore === await snapshot(), `${realPairs.length} coupon × turma pairs`);

      await tx`insert into coupons (code, discount_type, discount_value, active, combinable_with_offers, applies_to_cohort_slugs) values
               ('ZZDEZ', 'percent', 10, true, false, null), ('ZZCOMB', 'percent', 10, true, true, null), ('ZZTURMA', 'percent', 10, true, true, ${["zz-27-2"]})`;
      await tx`update cohorts set price_cents = 229700, sale_price_cents = null where id = ${c1}`;
      const ok10 = (base) => JSON.stringify([{ discount_cents: Math.floor(base / 10), final_amount_cents: base - Math.floor(base / 10), is_full_discount: false }]);
      const ca = await preview("ZZDEZ", "zz-27-2", 229700);
      await tx`update cohorts set sale_price_cents = 199700, sale_price_starts_at = now() - interval '1 day', sale_price_ends_at = now() + interval '1 day' where id = ${c1}`;
      const cb = await preview("ZZDEZ", "zz-27-2", 199700), cc = await preview("ZZCOMB", "zz-27-2", 199700);
      check("23. 'turmas': a coupon applies at the list price; a non-combinable one is refused while the turma's promotion is on; a combinable one is not",
        ca === ok10(229700) && cb === "COUPON_NOT_COMBINABLE" && cc === ok10(199700), [ca, cb, cc].join(" | "));

      await tx`update site_settings set value = 'produtos' where key = 'catalog_source'`;
      const cd = await preview("ZZDEZ", "zz-27-2", 229700);
      check("24. 'produtos': the list price and the offer come from the PRODUCT — the turma's own promotional price no longer counts", cd === ok10(229700), cd);
      const ce = await preview("ZZDEZ", "zz-27-2", 199700);
      check("25. 'produtos': a base below the product's regular price is an offer price — the non-combinable coupon is refused", ce === "COUPON_NOT_COMBINABLE", ce);
      const [{ id: camp3 }] = await tx`
        insert into revalida_campaigns (name, starts_at, ends_at, status) values ('zz Cupons', now() - interval '1 hour', now() + interval '1 hour', 'published') returning id`;
      await tx`insert into revalida_campaign_products (campaign_id, product_id, promo_price_cents) values (${camp3}, ${p1}, 179700)`;
      const cf = await preview("ZZDEZ", "zz-27-2", 179700), cg = await preview("ZZCOMB", "zz-27-2", 179700);
      check("26. 'produtos': while a campaign runs, the non-combinable coupon is refused and the combinable one applies on the campaign price",
        cf === "COUPON_NOT_COMBINABLE" && cg === ok10(179700), [cf, cg].join(" | "));
      await tx`update revalida_campaigns set status = 'ended' where id = ${camp3}`;
      const ch = await preview("ZZDEZ", "zz-27-2", 229700);
      check("27. 'produtos': the campaign over, the same coupon applies again at the regular price", ch === ok10(229700), ch);

      await tx`update revalida_products set status = 'published' where id = ${plus}`;
      const i1 = await preview("ZZDEZ", "zz-plus", 399700), i2 = await preview("ZZTURMA", "zz-plus", 399700), i3 = await preview("ZZTURMA", "zz-27-2", 229700);
      await tx`update coupons set applies_to_cohort_slugs = ${["zz-27-2", "zz-plus"]} where code = 'ZZTURMA'`;
      const i4 = await preview("ZZTURMA", "zz-plus", 399700);
      check("28. Revalida Plus: a coupon without a list applies; a coupon limited to the turma does NOT reach the Plus until the Plus is added to its list",
        i1 === ok10(399700) && i2 === "COUPON_NOT_VALID_FOR_COHORT" && i3 === ok10(229700) && i4 === ok10(399700), [i1, i2, i3, i4].join(" | "));

      const [{ id: buyer }] = await tx`select id from auth.users order by created_at limit 1`;
      const red = await outcome((sp) => sp`select discount_cents, final_amount_cents from redeem_coupon('ZZDEZ', ${buyer}, 'zz-plus', 399700)`);
      const [{ used, reds }] = await tx`select k.redemptions_used used, (select count(*)::int from coupon_redemptions r where r.coupon_id = k.id) reds from coupons k where k.code = 'ZZDEZ'`;
      check("29. 'produtos': redeeming on a Plus records the redemption and the counter, at the product's price",
        red === JSON.stringify([{ discount_cents: 39970, final_amount_cents: 359730 }]) && used === 1 && reds === 1, `${red} · used ${used} · rows ${reds}`);
      await tx`update site_settings set value = 'turmas' where key = 'catalog_source'`;
      const grant = await tx`select has_function_privilege('anon', 'public.sale_terms_for_slug(text)', 'execute') a, has_function_privilege('authenticated', 'public.sale_terms_for_slug(text)', 'execute') b`;
      check("30. the new helper is not callable from the browser", !grant[0].a && !grant[0].b);

      // ── part 4: the benefit lists (schema-patch-sales-benefits.sql) ────────────────────────
      // On a database where she already edited the lists, start from the seed again (rolled back with everything else).
      if ((await tx`select to_regclass('public.sales_benefits') r`)[0].r) await tx`delete from sales_benefits`;
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-sales-benefits.sql"), "utf8"));
      const list = async (surface, stage) => (await tx`select text, visible, kind, product_id from sales_benefits where surface = ${surface} and stage = ${stage} order by position, id`).map((r) => [r.text, r.visible, r.kind, r.product_id]);
      const seeded = { sales: (await list("sales", "published")).length, store: (await list("store", "published")).length, d60: (await list("store_60d", "published")).length };
      check("31. the lists start with what the pages show today: 9 lines on the sales card, 10 on the store card, 3 in the 60D panel",
        seeded.sales === 9 && seeded.store === 10 && seeded.d60 === 3, JSON.stringify(seeded));
      const pubBefore = JSON.stringify(await list("store", "published"));
      await tx`select sales_benefits_save_draft('store', ${tx.json([
        { text: "  Questões  ", visible: true, kind: null, product_id: null },
        { text: "Oculta", visible: false, kind: null, product_id: null },
        { text: "Duas edições", visible: true, kind: "revalida_plus", product_id: null },
        { text: "Só este", visible: true, kind: null, product_id: plus },
      ])})`;
      check("32. saving a draft changes nothing that is published", pubBefore === JSON.stringify(await list("store", "published")));
      const [{ sales_benefits_publish: nPub }] = await tx`select sales_benefits_publish('store')`;
      const pub = await list("store", "published");
      check("33. publishing replaces the published list with the draft, in order, and leaves no draft",
        nPub === 4 && JSON.stringify(pub) === JSON.stringify([["Questões", true, null, null], ["Oculta", false, null, null], ["Duas edições", true, "revalida_plus", null], ["Só este", true, null, plus]])
          && (await list("store", "draft")).length === 0, JSON.stringify(pub));
      const noDraft = await outcome((sp) => sp`select sales_benefits_publish('store')`);
      check("34. publishing with no draft is refused", /BENEFITS_NO_DRAFT/.test(noDraft), noDraft);
      await tx`select sales_benefits_save_draft('store', ${tx.json([{ text: "Rascunho", visible: true, kind: null, product_id: null }])})`;
      await tx`select sales_benefits_discard_draft('store')`;
      check("35. discarding a draft leaves the published list as it was",
        (await list("store", "draft")).length === 0 && JSON.stringify(await list("store", "published")) === JSON.stringify(pub));
      const bad = [
        await outcome((sp) => sp`select sales_benefits_save_draft('outra', '[]'::jsonb)`),
        await outcome((sp) => sp`select sales_benefits_save_draft('store', ${tx.json([{ text: "   ", visible: true }])})`),
        await outcome((sp) => sp`select sales_benefits_save_draft('store', ${tx.json([{ text: "x", kind: "revalida", product_id: plus }])})`),
      ];
      check("36. an unknown list, an empty line and a line with two scopes are refused by the database", bad.every((b) => !b.startsWith("[")), bad.map((b) => b.slice(0, 40)).join(" | "));
      await tx`delete from revalida_products where id = ${plus}`;
      check("37. deleting a product removes only the lines that were for that product",
        JSON.stringify((await list("store", "published")).map((r) => r[0])) === JSON.stringify(["Questões", "Oculta", "Duas edições"]));
      let anonReads = "read";
      try { await tx.savepoint(async (sp) => { await sp`set local role anon`; await sp`select count(*) from sales_benefits`; }); } catch { anonReads = "refused"; }
      const fnGrants = await tx`select p.proname, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') b from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'sales_benefits_%'`;
      check("38. the lists and their three functions are not reachable from the browser", anonReads === "refused" && fnGrants.length === 3 && fnGrants.every((g) => !g.a && !g.b), anonReads);

      // ── part 5: the switch itself (schema-patch-catalogo-cutover.sql) ───────────────────────
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-catalogo-cutover.sql"), "utf8"));
      const report = async () => (await tx`select kind, code, detail from catalog_cutover_report()`);
      const storeNow = async () => JSON.stringify((await tx`
        select c.slug, case when cohort_sale_price_active(c.slug) then c.sale_price_cents else c.price_cents end price
          from cohorts c where c.active and c.is_for_sale and c.archived_at is null and (c.sale_ends_at is null or c.sale_ends_at > now()) order by c.slug`).map((r) => [r.slug, r.price]));
      const catalogNow = async () => JSON.stringify((await tx`
        select p.slug, (select o.price_cents from product_offer(p.id, now()) o) price
          from revalida_products p where p.kind = 'revalida' and product_on_sale(p.id) order by p.slug`).map((r) => [r.slug, r.price]));
      // our own turma, on sale with a promotion that has an end; and a second one whose promotion has none
      await tx`update cohorts set price_cents = 229700, sale_price_cents = 199700, sale_badge_label = 'ZZ PROMO', sale_price_starts_at = now() - interval '1 day', sale_price_ends_at = now() + interval '2 days' where id = ${c1}`;
      await tx`update cohorts set is_for_sale = true, sale_price_cents = 249700, sale_price_starts_at = null, sale_price_ends_at = null where id = ${c2}`;
      let rep = await report();
      check("39. the report refuses the switch while a turma on sale has a promotion with no end",
        rep.some((r) => r.kind === "blocker" && r.code === "SALE_WITHOUT_END" && r.detail === "zz-28-1"), JSON.stringify(rep.filter((r) => r.kind === "blocker")));
      const blocked = await outcome((sp) => sp`select catalog_switch_to_products(null)`);
      check("40. the switch itself refuses too, and nothing changes", /CUTOVER_BLOCKED/.test(blocked) && (await tx`select catalog_source() s`)[0].s === "turmas", blocked.slice(0, 80));
      await tx`update cohorts set sale_price_ends_at = now() + interval '5 days' where id = ${c2}`;
      rep = await report();
      const zzBlockers = rep.filter((r) => r.kind === "blocker" && /zz-/.test(r.detail));
      const realBlockers = rep.filter((r) => r.kind === "blocker" && !/zz-/.test(r.detail));
      check("41. with every promotion dated, our turmas no longer block the switch", zzBlockers.length === 0, JSON.stringify(zzBlockers));
      console.log("     (real blockers on this database today: " + (realBlockers.map((r) => r.code + " " + r.detail).join("; ") || "none") + ")");
      // make the real data switchable for the rehearsal (rolled back): give every dateless promotion of a turma on sale an end
      await tx`update cohorts set sale_price_ends_at = now() + interval '30 days' where is_for_sale and active and sale_price_cents is not null and sale_price_ends_at is null`;
      const storeBefore = await storeNow();
      const campaignsBefore = (await tx`select count(*)::int n from revalida_campaigns`)[0].n;
      const [{ r: sw }] = await tx`select catalog_switch_to_products(null) r`;
      const catalogAfter = await catalogNow();
      check("42. after the switch the catalog sells the SAME turmas at the SAME prices as the store did a moment before", storeBefore === catalogAfter && sw.source === "produtos", `${storeBefore} | ${catalogAfter}`);
      const mig = await tx`select c.name, c.badge_label, c.status, (select count(*)::int from revalida_campaign_products x where x.campaign_id = c.id) n from revalida_campaigns c where c.migrated_from_turmas order by c.id`;
      check("43. each turma promotion became a published campaign with its name, marked as migrated",
        mig.length >= 2 && mig.every((m) => m.status === "published" && m.n >= 1) && mig.some((m) => m.badge_label === "ZZ PROMO") && sw.campaigns_migrated === mig.length,
        JSON.stringify(mig));
      const k1 = await preview("ZZDEZ", "zz-27-2", 199700), k2 = await preview("ZZCOMB", "zz-27-2", 199700);
      check("44. coupons behave as before the switch: the non-combinable one is refused during the promotion, the combinable one applies",
        k1 === "COUPON_NOT_COMBINABLE" && k2 === ok10(199700), [k1, k2].join(" | "));
      const twice = await outcome((sp) => sp`select catalog_switch_to_products(null)`);
      check("45. switching twice is refused", /CUTOVER_BLOCKED ALREADY_PRODUCTS/.test(twice), twice.slice(0, 80));
      await tx`update revalida_products set price_cents = 111100 where kind = 'revalida' and first_cohort_id = ${c1}`;
      const [{ r: back }] = await tx`select catalog_switch_to_turmas(null) r`;
      const [pBack] = await tx`select p.price_cents, p.status from revalida_products p where p.kind = 'revalida' and p.first_cohort_id = ${c1}`;
      const stillPublished = (await tx`select count(*)::int n from revalida_campaigns where migrated_from_turmas and status = 'published'`)[0].n;
      check("46. switching back: the store reads the turmas again, the migrated campaigns end and each turma's product is back in step",
        back.source === "turmas" && (await storeNow()) === storeBefore && pBack.price_cents === 229700 && pBack.status === "published" && stillPublished === 0 && back.migrated_campaigns_ended === mig.length,
        JSON.stringify([back, pBack, stillPublished]));
      // a price that would differ stops the switch and leaves everything as it was
      await tx`alter table revalida_products disable trigger user`;
      await tx`update revalida_products set sale_starts_at = now() + interval '1 day' where kind = 'revalida' and first_cohort_id = ${c1}`;
      await tx`alter table revalida_products enable trigger user`;
      const mismatch = await outcome((sp) => sp`select catalog_switch_to_products(null)`);
      check("47. if a turma on sale would NOT be on sale at the same price in the catalog, the switch raises and is undone",
        /CUTOVER_PRICE_MISMATCH/.test(mismatch) && (await tx`select catalog_source() s`)[0].s === "turmas"
          && (await tx`select count(*)::int n from revalida_campaigns where migrated_from_turmas and status = 'published'`)[0].n === 0, mismatch.slice(0, 120));
      await tx`update revalida_products set sale_starts_at = null where kind = 'revalida' and first_cohort_id = ${c1}`;
      const audits = (await tx`select action from admin_audit_log where action like 'catalog_switch_to_%' order by created_at`).map((a) => a.action);
      check("48. every switch is written to the audit log", audits.filter((a) => a === "catalog_switch_to_products").length >= 1 && audits.includes("catalog_switch_to_turmas"), audits.join(","));
      const swGrants = await tx`select p.proname, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') b from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('catalog_cutover_report','catalog_switch_to_products','catalog_switch_to_turmas','catalog_turma_sales_to_migrate')`;
      check("49. the switch cannot be called from the browser", swGrants.length === 4 && swGrants.every((g) => !g.a && !g.b));

      // ── The launch of 05/12/2026 (Karina 2026-11-30, e-mail 1a22dcf2894c2a05 — replaces the January plan in full) ──
      //   Until the launch: 2027.1 R$ 2.997,00 and 2027.2 R$ 3.997,00, no campaign, nothing else on sale.
      //   At ONE instant T (05/12/2026 00h00 Brasília): 2027.1 → R$ 1.897,00 and 2027.2 → R$ 2.097,00, PERMANENT regular
      //   prices (a programmed price, not a campaign); 2028.1 (R$ 2.497,00) and Revalida Plus 2027.2 + 2028.1
      //   (R$ 2.997,00) open at their regular prices. No struck price, no percentage, no badge. Nothing changes on
      //   20/12 or in January. The second phase has no prices yet (her §13): nothing of it is programmed or tested.
      { // a block of its own: the names below are free of the scenarios above
      await tx.unsafe(fs.readFileSync(path.join(root, "schema-patch-catalogo-parcelamento.sql"), "utf8"));
      const settingType = (await tx`select data_type t from information_schema.columns where table_schema='public' and table_name='site_settings' and column_name='value'`)[0].t;
      if (settingType === "jsonb") await tx`update site_settings set value = to_jsonb('produtos'::text) where key = 'catalog_source'`;
      else await tx`update site_settings set value = 'produtos' where key = 'catalog_source'`;
      const j1 = await cohort("zzj-27-1", 150, 299700, true), j2 = await cohort("zzj-27-2", 300, 399700, true), j3 = await cohort("zzj-28-1", 480, 249700, false);
      const q1 = await pid(j1), q2 = await pid(j2), q3 = await pid(j3);
      // The real instant while it is still ahead; afterwards the same plan two days from "now" (the coupon scenarios read now()).
      const T = new Date(Math.max(Date.parse("2026-12-05T03:00:00Z"), Date.now() + 2 * 864e5));
      const at = (d, ms) => new Date(d.getTime() + ms);
      // what is on sale today stays exactly as it is until T
      await tx`update revalida_products set status = 'published', price_cents = 299700, next_price_cents = 189700, next_price_at = ${T} where id = ${q1}`;
      await tx`update revalida_products set status = 'published', price_cents = 399700, next_price_cents = 209700, next_price_at = ${T} where id = ${q2}`;
      await tx`update revalida_products set status = 'published', price_cents = 249700, sale_starts_at = ${T} where id = ${q3}`;
      const [{ id: jplus }] = await tx`
        insert into revalida_products (slug, kind, name, first_cohort_id, second_cohort_id, price_cents, status, sale_starts_at)
        values ('zzj-plus', 'revalida_plus', 'zzj Plus', ${j2}, ${j3}, 299700, 'published', ${T}) returning id`;
      const four = [["27.1", q1], ["27.2", q2], ["28.1", q3], ["plus", jplus]];
      const shelf = async (when) => {
        const out = {};
        for (const [k, id] of four) {
          const on = await sale(id, when);
          const o = await offer(id, when);
          out[k] = on ? [o.price_cents, o.regular_cents, o.campaign_id != null] : null;
        }
        return JSON.stringify(out);
      };
      const eq = (got, want) => got === JSON.stringify(want);
      let sh = await shelf(at(T, -1000));
      check("50. [§12.2] one second BEFORE the launch: 2027.1 at R$ 2.997,00 and 2027.2 at R$ 3.997,00, 2028.1 and the Plus not on sale, no campaign",
        eq(sh, { "27.1": [299700, 299700, false], "27.2": [399700, 399700, false], "28.1": null, plus: null }), sh);
      sh = await shelf(T);
      const launched = { "27.1": [189700, 189700, false], "27.2": [209700, 209700, false], "28.1": [249700, 249700, false], plus: [299700, 299700, false] };
      check("51. [§12.3 §12.4 §12.5] AT the instant, all together: 2027.1 R$ 1.897,00 · 2027.2 R$ 2.097,00 · 2028.1 R$ 2.497,00 · Plus R$ 2.997,00 — all four on sale",
        eq(sh, launched), sh);
      const promoBits = [];
      for (const [k, id] of four) {
        const o = await offer(id, T);
        promoBits.push([k, o.price_cents === o.regular_cents, o.campaign_id, o.campaign_ends_at]);
      }
      check("52. [§12.6] the four products have no promotional element: the price IS the regular price (nothing to strike, no percentage to compute) and no campaign is attached (no badge, no validity)",
        promoBits.every((b) => b[1] === true && b[2] == null && b[3] == null), JSON.stringify(promoBits));
      const laterDays = ["2026-12-19T03:00:00Z", "2026-12-20T03:00:00Z", "2026-12-21T03:00:00Z", "2027-01-01T03:00:00Z", "2027-01-11T03:00:00Z", "2027-01-21T03:00:00Z", "2027-02-28T03:00:00Z"]
        .map((d) => new Date(d)).filter((d) => d > T).concat([at(T, 15 * 864e5), at(T, 45 * 864e5), at(T, 85 * 864e5)]);
      const later = [];
      for (const d of laterDays) later.push(await shelf(d));
      check("53. [§12.17] 20/12, January and February: the same four regular prices — never back to R$ 2.997,00 / R$ 3.997,00, nothing changes by itself",
        later.every((s) => eq(s, launched)), `${laterDays.length} dates`);
      const [ahead] = await tx`
        select (select count(*)::int from revalida_products where id in (${q1}, ${q2}, ${q3}, ${jplus}) and (next_price_at > ${T} or sale_ends_at is not null or sale_starts_at > ${T})) programmed,
               (select count(*)::int from revalida_campaign_products l join revalida_campaigns c on c.id = l.campaign_id
                 where l.product_id in (${q1}, ${q2}, ${q3}, ${jplus}) and c.status = 'published' and c.ends_at > ${T}) campaigns`;
      check("54. [§12.17] nothing is programmed after the instant for the four products: no later price, no sale end, no campaign",
        ahead.programmed === 0 && ahead.campaigns === 0, JSON.stringify(ahead));

      // before the launch: the new products cannot be reached by the coupon / price path either
      const terms = async (slug) => (await tx`select * from sale_terms_for_slug(${slug})`)[0];
      const tNow = [await terms("zzj-27-1"), await terms("zzj-27-2")];
      check("55. [§12.2 §12.11] before the instant the coupon rules see today's list prices (R$ 2.997,00 and R$ 3.997,00) and no offer in force",
        tNow[0].list_cents === 299700 && tNow[1].list_cents === 399700 && tNow.every((t) => t.offer_active === false), JSON.stringify(tNow));
      const early = [await sale(q3), await sale(jplus), await sale(q3, at(T, -1)), await sale(jplus, at(T, -1))];
      await tx`update revalida_products set status = 'draft' where id = ${q3}`;
      const draftAtT = await sale(q3, T);
      await tx`update revalida_products set status = 'published' where id = ${q3}`;
      await tx`update cohorts set is_for_sale = true where id = ${j3}`;
      const flagged = await sale(q3);
      await tx`update cohorts set is_for_sale = false where id = ${j3}`;
      check("56. [§12.18] 2028.1 and the Plus are NOT for sale before the instant (now, and one millisecond before it); a draft is never for sale; ticking the turma's own 'à venda' opens nothing under the catalog",
        early.every((e) => e === false) && draftAtT === false && flagged === false, JSON.stringify([early, draftAtT, flagged]));

      // the instalment shown belongs to the AMOUNT in force (installment_quotes) — PagBank's answers of 30/11/2026, 12x
      await tx`insert into installment_quotes (amount_cents, installments, installment_cents, total_cents) values
        (189700, 12, 19620, 235437), (209700, 12, 21688, 260259), (249700, 12, 25825, 309903), (299700, 12, 30997, 371958)
        on conflict (amount_cents, installments) do update set installment_cents = excluded.installment_cents, total_cents = excluded.total_cents, fetched_at = now()`;
      const parcela = async (id, when) => {
        const o = await offer(id, when);
        const [q] = await tx`select installment_cents from installment_quotes where amount_cents = ${o.price_cents} and installments = 12`;
        return q ? q.installment_cents : null;
      };
      const inst = { before271: await parcela(q1, at(T, -1000)), at271: await parcela(q1, T), at272: await parcela(q2, T), at281: await parcela(q3, T), atPlus: await parcela(jplus, T) };
      check("57. [§12.7 §12.9 §12.10] the instalment follows the price in force: 2027.1 is 12x R$ 309,97 (of R$ 2.997,00) before the instant and 12x R$ 196,20 from it; 2027.2 R$ 216,88; 2028.1 R$ 258,25; Plus R$ 309,97",
        eq(JSON.stringify(inst), { before271: 30997, at271: 19620, at272: 21688, at281: 25825, atPlus: 30997 }), JSON.stringify(inst));
      const qGrants = await tx`select has_table_privilege('anon', 'public.installment_quotes', 'select') a, has_table_privilege('authenticated', 'public.installment_quotes', 'select') b,
        (select relrowsecurity from pg_class where oid = 'public.installment_quotes'::regclass) rls`;
      const badCfg = [
        await outcome((sp) => sp`update revalida_products set price_headline = 'outro' where id = ${q1}`),
        await outcome((sp) => sp`update revalida_products set headline_installments = 13 where id = ${q1}`),
        await outcome((sp) => sp`update revalida_products set installment_override_cents = 0 where id = ${q1}`),
      ];
      const [{ n: defaults }] = await tx`select count(*)::int n from revalida_products where id in (${q1}, ${q2}, ${q3}, ${jplus}) and price_headline = 'avista' and headline_installments = 12 and installment_override_cents is null`;
      check("58. the instalment values cannot be read or written from the browser; a product starts on 'à vista' with 12 instalments; an unknown headline, 13 instalments or a zero instalment are refused by the database",
        !qGrants[0].a && !qGrants[0].b && qGrants[0].rls === true && defaults === 4 && badCfg.every((b) => !b.startsWith("[")), JSON.stringify([qGrants[0], defaults]));

      // move the whole plan into the past: the instant has passed
      const shiftBack = `${Math.ceil((T.getTime() - Date.now()) / 864e5) + 1} days`;
      await tx`update revalida_products set next_price_at = next_price_at - ${shiftBack}::interval where id in (${q1}, ${q2})`;
      await tx`update revalida_products set sale_starts_at = sale_starts_at - ${shiftBack}::interval where id in (${q3}, ${jplus})`;
      const tAfter = [await terms("zzj-27-1"), await terms("zzj-27-2"), await terms("zzj-28-1"), await terms("zzj-plus")];
      const k1 = await preview("ZZDEZ", "zzj-27-1", 189700), k2 = await preview("ZZDEZ", "zzj-27-2", 209700), k3 = await preview("ZZDEZ", "zzj-28-1", 249700), k4 = await preview("ZZDEZ", "zzj-plus", 299700);
      const old = await preview("ZZDEZ", "zzj-27-1", 299700);
      check("59. [§12.11] after the launch coupons work on the NEW regular prices: list R$ 1.897,00 / 2.097,00 / 2.497,00 / 2.997,00 with no offer in force, and a 10% coupon gives 10% of each (a coupon is not asked to be 'combinable': there is no promotion)",
        tAfter.map((t) => t.list_cents).join() === "189700,209700,249700,299700" && tAfter.every((t) => t.offer_active === false)
          && k1 === ok10(189700) && k2 === ok10(209700) && k3 === ok10(249700) && k4 === ok10(299700),
        [k1, k2, k3, k4].map((k) => k.slice(0, 60)).join(" | "));
      await tx`update coupons set applies_to_cohort_slugs = ${["zzj-27-1", "zzj-27-2"]} where code = 'ZZTURMA'`;
      const s1 = await preview("ZZTURMA", "zzj-27-2", 209700), s2 = await preview("ZZTURMA", "zzj-28-1", 249700), s3 = await preview("ZZTURMA", "zzj-plus", 299700);
      check("60. [§12.11] a coupon limited to the two turmas of today (as the funnel coupons are) does not reach 2028.1 or the Plus until they are added to it",
        s1 === ok10(209700) && s2 === "COUPON_NOT_VALID_FOR_COHORT" && s3 === "COUPON_NOT_VALID_FOR_COHORT", [s1, s2, s3].map((k) => k.slice(0, 40)).join(" | "));
      const red2 = await outcome((sp) => sp`select discount_cents, final_amount_cents from redeem_coupon('ZZCOMB', ${buyer}, 'zzj-plus', 299700)`);
      const [plusRow] = await tx`select p.kind, c1.slug first_slug, c2.slug second_slug, product_on_sale(p.id, now()) on_sale from revalida_products p join cohorts c1 on c1.id = p.first_cohort_id join cohorts c2 on c2.id = p.second_cohort_id where p.id = ${jplus}`;
      check("61. [§12.12 §12.13] the Plus is bought as ONE product that carries its two editions in order (2027.2 then 2028.1) — what the order snapshot and the single enrollment are built from; a coupon is redeemed at its price",
        plusRow.kind === "revalida_plus" && plusRow.first_slug === "zzj-27-2" && plusRow.second_slug === "zzj-28-1" && plusRow.on_sale === true
          && red2 === JSON.stringify([{ discount_cents: 29970, final_amount_cents: 269730 }]), `${JSON.stringify(plusRow)} · ${red2}`);

      // campaigns stay available for the future, on the new prices
      const cs = at(new Date(), 30 * 864e5), ce2 = at(new Date(), 40 * 864e5);
      const [{ id: fcamp }] = await tx`
        insert into revalida_campaigns (name, badge_label, discount_label, starts_at, ends_at, status)
        values ('zzj Futura', 'SEMANA DO REVALIDA', '{percentual}% OFF', ${cs}, ${ce2}, 'published') returning id`;
      await tx`insert into revalida_campaign_products (campaign_id, product_id, promo_price_cents) values (${fcamp}, ${q3}, 189700)`;
      const f0 = await offer(q3), f1 = await offer(q3, at(cs, 864e5)), f2 = await offer(q3, ce2), fOther = await offer(q1, at(cs, 864e5));
      const fInst = await parcela(q3, at(cs, 864e5));
      check("62. [§12 last paragraph] a FUTURE campaign still works: before it R$ 2.497,00; during it R$ 1.897,00 with the regular price kept for the struck figure and the instalment of the campaign price (12x R$ 196,20); after it back to R$ 2.497,00; products outside it never move",
        f0.price_cents === 249700 && f0.campaign_id === null && f1.price_cents === 189700 && f1.regular_cents === 249700 && f1.campaign_id === fcamp && fInst === 19620
          && f2.price_cents === 249700 && f2.campaign_id === null && fOther.price_cents === 189700 && fOther.campaign_id === null,
        JSON.stringify([f0.price_cents, f1.price_cents, f1.regular_cents, fInst, f2.price_cents]));

      // nothing that already exists was touched by any of the above
      const membersAfter = await fingerprint();
      check("63. [§12.14] every existing enrollment and every existing order is exactly as it was before the patches, the switch and the launch configuration",
        membersAfter === membersBefore, membersAfter.slice(0, 80));
      const realAfter = JSON.stringify(await tx`select id, price_cents, status, next_price_cents, next_price_at, sale_starts_at, sale_ends_at, price_headline from revalida_products where slug not like 'zz%' order by id`);
      check("64. [§12.2] no real product was changed by the launch scenarios (prices, status, programmed price, sale window, headline)", realAfter === realBefore);

      }

      await textDraftScenarios(tx);

      console.log("\nReal products after the patch (what the catalog would hold):");
      for (const p of await tx`select p.slug, p.kind, p.status, p.price_cents from revalida_products p where p.slug not like 'zz-%' order by p.id`)
        console.log(`  ${p.slug} (${p.kind}): ${p.status}, ${p.price_cents == null ? "sem preço" : "R$ " + (p.price_cents / 100).toFixed(2)}`);

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) { console.error("ERROR:", e.message); process.exitCode = 1; }
  } finally {
    await sql.end();
  }
  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} scenarios passed — everything rolled back.`);
  if (pass !== results.length) process.exitCode = 1;
})();
