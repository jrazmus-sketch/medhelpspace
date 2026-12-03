#!/usr/bin/env node
// STEP 1 of the launch of 05/12/2026 — everything that can exist BEFORE the launch without the
// public seeing or buying anything different:
//
//   · turma Revalida 2028.1 (active, NOT for sale, internal dates, its MedHelp 60D unlock date)
//   · its own product, as a DRAFT, with price, order, texts and the instalment headline
//   · Revalida Plus 2027.2 + 2028.1, as a DRAFT, linked to its two editions
//   · the approved benefit lists as DRAFTS (sales page and store)
//   · PagBank's instalment values for the four launch prices (a cache row per price)
//   · the launch itself: commercial_launches.payload = scripts/lancamento-0512/config.js, and the
//     announcement of the instant to the cached pages (site_settings.storefront_change_expected_at)
//
// It does NOT touch the two products on sale, the published benefit lists, any text, coupon,
// e-mail or setting the public reads — those change in step 3, together.
// PROOF built in: the public offer (lib.js publicOffer — cards, benefits, texts, funnels, coupons,
// e-mails, what the checkout accepts) is read before and after inside the transaction; any
// difference aborts the step. The new slugs must be refused by the checkout and absent from every
// funnel picker.
//
//   node scripts/lancamento-0512/1-preparar.js --db <url> --verificar     read-only: state + plan
//   node scripts/lancamento-0512/1-preparar.js --db <url>                 dry run (LOCAL only)
//   node scripts/lancamento-0512/1-preparar.js --db <url> --apply         commits
//   production: add --i-have-authorization (Justin). Optional: --snapshot <file.json>
// Undo: 1-desfazer.js. Requires step 0 (both schema patches) installed.

"use strict";
const fs = require("fs");
const L = require("./lib");
const C = require("./config");

const args = L.parseArgs();
const { url, mode } = L.resolveMode(args, { name: "1-preparar" });

function payloadFor({ displayOrders, unlock60d }) {
  return {
    launch_at: C.LAUNCH_AT,
    new_cohort: { slug: C.NEW_COHORT.slug, test_date: C.NEW_COHORT.test_date, membership_ends_at: C.NEW_COHORT.membership_ends_at, unlock_60d: unlock60d },
    products: C.PRODUCTS.map((p) => ({
      slug: p.slug, kind: p.kind, name: p.name, is_new: p.is_new,
      before_cents: p.before_cents, price_cents: p.price_cents, installment_cents: p.installment_cents,
      display_order: displayOrders[p.slug],
      tagline: p.tagline, access_text: p.access_text, d60_text: p.d60_text,
      first_cohort: p.first_cohort ?? null, second_cohort: p.second_cohort ?? null,
    })),
    price_headline: C.PRICE_HEADLINE,
    headline_installments: C.HEADLINE_INSTALLMENTS,
    site_content: C.SITE_CONTENT,
    benefits: Object.fromEntries(C.BENEFIT_SURFACES.map((s) => [s, C.benefitRows()])),
    active_coupon: C.ACTIVE_COUPON,
    funnel_settings: C.FUNNEL_SETTINGS,
  };
}

const NEW = C.PRODUCTS.filter((p) => p.is_new);
const OLD = C.PRODUCTS.filter((p) => !p.is_new);
const PLUS = C.PRODUCTS.find((p) => p.kind === "revalida_plus");
const IND_NEW = NEW.find((p) => p.kind === "revalida");

/** The offer a visitor can reach, without the slugs step 1 is allowed to add (they must be refused). */
const comparable = (offer) => L.reachable(offer, NEW.map((p) => p.slug));

async function state(tx) {
  const reg = async (t) => (await tx`SELECT to_regclass(${"public." + t}) AS r`)[0].r != null;
  const [{ has }] = await tx`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'revalida_products' AND column_name = 'price_headline') AS has`;
  const patches = { parcelamento: has && (await reg("installment_quotes")), lancamento: await reg("commercial_launches") };
  const cohorts = await tx`SELECT * FROM cohorts WHERE slug IN ${tx([C.NEW_COHORT.slug, C.NEW_COHORT.membership_starts_at_like, ...OLD.map((p) => p.slug)])}`;
  const products = await tx`SELECT * FROM revalida_products WHERE slug IN ${tx(C.PRODUCTS.map((p) => p.slug))}`;
  const drafts = await tx`SELECT surface, kind, text, visible, product_id FROM sales_benefits WHERE stage = 'draft' AND surface IN ${tx(C.BENEFIT_SURFACES)} ORDER BY surface, position, id`;
  const launch = patches.lancamento ? (await tx`SELECT slug, launch_at, applied_at, undone_at FROM commercial_launches WHERE slug = ${C.SLUG}`)[0] ?? null : null;
  const [{ source }] = await tx`SELECT catalog_source() AS source`;
  return { patches, cohorts, products, drafts, launch, source };
}

function problems(s) {
  const out = [];
  if (!s.patches.parcelamento) out.push("schema-patch-catalogo-parcelamento.sql is not installed (step 0)");
  if (!s.patches.lancamento) out.push("schema-patch-lancamento-0512.sql is not installed (step 0)");
  for (const p of OLD) {
    const row = s.products.find((r) => r.slug === p.slug);
    if (!row) out.push(`product ${p.slug} does not exist`);
    else if (row.status !== "published" || row.price_cents !== p.before_cents) out.push(`product ${p.slug} is ${row.status} at ${row.price_cents} — expected published at ${p.before_cents}`);
  }
  if (!s.cohorts.find((c) => c.slug === C.NEW_COHORT.membership_starts_at_like)) out.push(`turma ${C.NEW_COHORT.membership_starts_at_like} not found`);
  if (!s.cohorts.find((c) => c.slug === PLUS.first_cohort)) out.push(`turma ${PLUS.first_cohort} (first edition of the Plus) not found`);
  if (s.launch?.applied_at && !s.launch.undone_at) out.push("the launch is already applied");
  const approved = JSON.stringify(C.benefitRows().map((r) => [r.kind, r.text]));
  for (const surface of C.BENEFIT_SURFACES) {
    const d = s.drafts.filter((r) => r.surface === surface);
    if (d.length && JSON.stringify(d.map((r) => [r.kind, r.text])) !== approved && !args.flags.has("substituir-rascunho")) {
      out.push(`a different benefit DRAFT already exists for "${surface}" (${d.length} lines) — someone is editing it; pass --substituir-rascunho to replace it`);
    }
  }
  return out;
}

async function main() {
  const notices = [];
  const sql = L.connect(url, notices);
  const log = [];
  try {
    const result = await L.runTx(sql, mode, async (tx) => {
      const s = await state(tx);
      const bad = problems(s);
      const before = await L.publicOffer(tx);

      if (mode === "verificar") {
        const have = (slug) => s.products.find((r) => r.slug === slug);
        log.push(`store reads: ${s.source}`);
        log.push(`turma ${C.NEW_COHORT.slug}: ${s.cohorts.find((c) => c.slug === C.NEW_COHORT.slug) ? "EXISTS" : "to create (active, not for sale)"}`);
        for (const p of NEW) log.push(`product ${p.slug}: ${have(p.slug) ? `exists (${have(p.slug).status})` : "to create (draft)"}`);
        log.push(`benefit drafts: ${C.BENEFIT_SURFACES.map((x) => `${x} ${s.drafts.filter((r) => r.surface === x).length} line(s) now`).join(", ")}`);
        log.push(`launch row: ${s.launch ? `exists (launch_at ${L.iso(s.launch.launch_at)})` : "to create"}`);
        return { before, after: null, bad };
      }
      if (bad.length) throw new Error("cannot prepare:\n  - " + bad.join("\n  - "));

      // ── turma 2028.1 ────────────────────────────────────────────────────────────────────────
      const like = s.cohorts.find((c) => c.slug === C.NEW_COHORT.membership_starts_at_like);
      const order0 = Math.max(...OLD.map((p) => s.products.find((r) => r.slug === p.slug).display_order));
      const displayOrders = Object.fromEntries(C.PRODUCTS.map((p) => [p.slug, p.is_new ? order0 + 1 + NEW.indexOf(p) : s.products.find((r) => r.slug === p.slug).display_order]));
      const want = {
        slug: C.NEW_COHORT.slug, name: C.NEW_COHORT.name, test_date: C.NEW_COHORT.test_date, date_confirmed: C.NEW_COHORT.date_confirmed,
        membership_starts_at: like.membership_starts_at, membership_ends_at: C.NEW_COHORT.membership_ends_at,
        active: true, is_for_sale: false, price_cents: C.NEW_COHORT.price_cents, display_order: displayOrders[IND_NEW.slug],
        funnel_when_label: C.NEW_COHORT.funnel_when_label,
      };
      let cohort = s.cohorts.find((c) => c.slug === C.NEW_COHORT.slug);
      if (!cohort) {
        [cohort] = await tx`INSERT INTO cohorts ${tx(want)} RETURNING *`;
        log.push(`turma ${cohort.slug} created (id ${cohort.id}): exam estimate ${C.NEW_COHORT.test_date} (not confirmed), access ${L.iso(like.membership_starts_at).slice(0, 10)} → ${C.NEW_COHORT.membership_ends_at.slice(0, 10)}, active, NOT for sale`);
      } else {
        if (cohort.is_for_sale || cohort.archived_at) throw new Error(`turma ${cohort.slug} already exists and is for sale or archived — not what step 1 creates`);
        await tx`UPDATE cohorts SET ${tx(want)} WHERE id = ${cohort.id}`;
        log.push(`turma ${cohort.slug} already existed (id ${cohort.id}): fields set again`);
      }
      // Its module unlock dates (the admin form does the same; the trigger only follows later changes of the exam date).
      await tx`INSERT INTO cohort_module_access (cohort_id, content_module_id, unlock_date)
               SELECT ${cohort.id}, m.id, ${C.NEW_COHORT.test_date}::date - m.unlock_offset_days FROM content_modules m
               ON CONFLICT (cohort_id, content_module_id) DO NOTHING`;
      const [{ unlock }] = await tx`SELECT a.unlock_date::text AS unlock FROM cohort_module_access a JOIN content_modules m ON m.id = a.content_module_id WHERE a.cohort_id = ${cohort.id} AND m.slug = 'medhelp-60d'`;
      log.push(`MedHelp 60D of ${cohort.slug} unlocks ${unlock}`);

      // ── the two new products, as drafts ────────────────────────────────────────────────────
      const texts = (p) => ({
        name: p.name, price_cents: p.price_cents, display_order: displayOrders[p.slug],
        tagline: p.tagline, access_text: p.access_text, d60_text: p.d60_text,
        price_headline: C.PRICE_HEADLINE, headline_installments: C.HEADLINE_INSTALLMENTS, pay_total_text: C.PAY_TOTAL_TEXT,
        sale_starts_at: null, sale_ends_at: null, next_price_cents: null, next_price_at: null,
      });
      const [own] = await tx`SELECT * FROM revalida_products WHERE kind = 'revalida' AND first_cohort_id = ${cohort.id}`;
      if (!own) throw new Error("the turma's own product was not created by the trigger");
      if (own.status !== "draft") throw new Error(`product ${own.slug} is ${own.status}, expected a draft`);
      await tx`UPDATE revalida_products SET ${tx(texts(IND_NEW))} WHERE id = ${own.id}`;
      log.push(`product ${own.slug} (id ${own.id}): DRAFT, ${IND_NEW.price_cents}, order ${displayOrders[IND_NEW.slug]}`);

      const [first] = await tx`SELECT id FROM cohorts WHERE slug = ${PLUS.first_cohort}`;
      let [plus] = await tx`SELECT * FROM revalida_products WHERE slug = ${PLUS.slug}`;
      if (!plus) {
        [plus] = await tx`INSERT INTO revalida_products ${tx({ slug: PLUS.slug, kind: "revalida_plus", first_cohort_id: first.id, second_cohort_id: cohort.id, status: "draft", ...texts(PLUS) })} RETURNING *`;
      } else {
        if (plus.status !== "draft") throw new Error(`product ${plus.slug} is ${plus.status}, expected a draft`);
        await tx`UPDATE revalida_products SET ${tx({ first_cohort_id: first.id, second_cohort_id: cohort.id, ...texts(PLUS) })} WHERE id = ${plus.id}`;
      }
      log.push(`product ${plus.slug} (id ${plus.id}): DRAFT, ${PLUS.price_cents}, order ${displayOrders[PLUS.slug]}, editions ${PLUS.first_cohort} + ${PLUS.second_cohort}`);

      // ── benefit lists, as drafts ───────────────────────────────────────────────────────────
      for (const surface of C.BENEFIT_SURFACES) {
        const [{ n }] = await tx`SELECT sales_benefits_save_draft(${surface}, ${tx.json(C.benefitRows())}) AS n`;
        log.push(`benefit list "${surface}": draft of ${n} lines saved (published list untouched)`);
      }

      // ── instalment values (PagBank's answers of 30/11/2026 for the four prices) ─────────────
      const inserted = [];
      for (const p of C.PRODUCTS) {
        const r = await tx`INSERT INTO installment_quotes (amount_cents, installments, installment_cents, total_cents)
                           VALUES (${p.price_cents}, ${C.HEADLINE_INSTALLMENTS}, ${p.installment_cents}, ${p.installment_total_cents})
                           ON CONFLICT (amount_cents, installments) DO NOTHING RETURNING amount_cents`;
        if (r.length) inserted.push(p.price_cents);
        const [q] = await tx`SELECT installment_cents FROM installment_quotes WHERE amount_cents = ${p.price_cents} AND installments = ${C.HEADLINE_INSTALLMENTS}`;
        if (q.installment_cents !== p.installment_cents) throw new Error(`stored instalment for ${p.price_cents} is ${q.installment_cents}, the approved value is ${p.installment_cents} — PagBank changed its rate? review before going on`);
      }
      log.push(`instalment values: ${C.PRODUCTS.map((p) => `${p.price_cents} → ${C.HEADLINE_INSTALLMENTS}x ${p.installment_cents}`).join(", ")} (${inserted.length} row(s) written)`);

      // ── the launch row and the announcement of the instant ─────────────────────────────────
      const payload = { ...payloadFor({ displayOrders, unlock60d: unlock }), prepared: { cohort_id: cohort.id, quotes_inserted: inserted } };
      await tx`INSERT INTO commercial_launches (slug, launch_at, payload) VALUES (${C.SLUG}, ${C.LAUNCH_AT}, ${tx.json(payload)})
               ON CONFLICT (slug) DO UPDATE SET launch_at = EXCLUDED.launch_at, payload = EXCLUDED.payload, prepared_at = now()`;
      await tx`INSERT INTO site_settings (key, value) VALUES ('storefront_change_expected_at', ${C.LAUNCH_AT})
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
      await tx`INSERT INTO admin_audit_log (actor_user_id, action, target_user_id, details)
               VALUES (NULL, 'commercial_launch_prepare', NULL, ${tx.json({ launch: C.SLUG, launch_at: C.LAUNCH_AT, cohort_id: cohort.id, products: [own.id, plus.id] })})`;
      log.push(`launch "${C.SLUG}" stored for ${C.LAUNCH_AT} (${L.brasiliaLabel(C.LAUNCH_AT)} Brasília); cached pages told to come back at that instant`);

      // ── PROOF: nothing public changed ──────────────────────────────────────────────────────
      const after = await L.publicOffer(tx);
      const invisible = [];
      for (const p of NEW) {
        if (after.checkout[p.slug] != null) invisible.push(`checkout accepts ${p.slug}`);
        if (after.products.some((x) => x.slug === p.slug)) invisible.push(`${p.slug} is on the store`);
        const [{ on }] = await tx`SELECT product_on_sale(id) AS on FROM revalida_products WHERE slug = ${p.slug}`;
        if (on) invisible.push(`product_on_sale(${p.slug}) is true`);
      }
      if (after.funnels.pickable.includes(C.NEW_COHORT.slug)) invisible.push("the new turma can be picked in a funnel");
      if (after.funnels.simuladoPicker.includes(C.NEW_COHORT.slug)) invisible.push("the new turma is in the free simulado's picker");
      if (after.funnels.turmasShown.some((x) => x.startsWith(C.NEW_COHORT.slug))) invisible.push("the new turma is in the funnels' turma list");
      if (!after.funnels.hiddenUntilReleased.includes(C.NEW_COHORT.slug)) invisible.push("the unreleased-turma guard does not hide the new turma");
      if (invisible.length) throw new Error("NOT INVISIBLE:\n  - " + invisible.join("\n  - "));
      const diffs = L.diffPaths(comparable(before), comparable(after));
      if (diffs.length) throw new Error("THE PUBLIC OFFER CHANGED:\n  - " + diffs.join("\n  - "));

      const snap = args.values.snapshot ? { fingerprint: await L.fingerprint(tx), offer: after } : null;
      return { before, after, bad: [], snap };
    });

    console.log(`STEP 1 — prepare (${L.MODE_LABEL[mode]})`);
    console.log(log.map((l) => `  · ${l}`).join("\n"));
    L.printOffer(result.before, mode === "verificar" ? "public offer now" : "public offer BEFORE step 1");
    if (result.after) {
      L.printOffer(result.after, "public offer AFTER step 1");
      console.log("\n✔ public offer IDENTICAL before and after (cards, benefits, texts, funnels, coupons, e-mails, checkout)");
      console.log(`✔ new slugs refused by the checkout: ${NEW.map((p) => p.slug).join(", ")}; turma ${C.NEW_COHORT.slug} hidden by the unreleased-turma guard`);
    }
    if (result.bad.length) console.log("\nWOULD NOT RUN:\n  - " + result.bad.join("\n  - "));
    else if (mode === "verificar") console.log("\n✔ nothing stops step 1");
    if (result.snap) { fs.writeFileSync(args.values.snapshot, JSON.stringify(L.stable(result.snap), null, 1)); console.log(`snapshot → ${args.values.snapshot}`); }
    if (mode === "apply") await sql`NOTIFY pgrst, 'reload schema'`;
    if (result.bad.length) process.exitCode = 1;
  } finally {
    await sql.end();
  }
}

main().catch((e) => { console.error("STEP 1 FAILED — nothing written.\n" + e.message); process.exit(1); });
