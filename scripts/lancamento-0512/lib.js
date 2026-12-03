// Shared by the launch scripts (scripts/lancamento-0512/*.js): the connection and its guards, the
// "public offer" (what a visitor can see and buy right now, computed with the app's OWN pure
// modules) and the state fingerprint used to prove a rollback.

"use strict";
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const postgres = require(path.join(__dirname, "..", "..", "node_modules", "postgres"));

const ROOT = path.join(__dirname, "..", "..");
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

// Node says, once per TypeScript file, that app/package.json has no "type": only noise here.
process.removeAllListeners("warning");
process.on("warning", (w) => { if (w.code !== "MODULE_TYPELESS_PACKAGE_JSON") console.warn(w.message); });

// ── command line and connection ─────────────────────────────────────────────────────────────────

function parseArgs(argv = process.argv.slice(2)) {
  const out = { flags: new Set(), values: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next != null && !next.startsWith("--")) { out.values[a.slice(2)] = next; i++; }
    else out.flags.add(a.slice(2));
  }
  return out;
}

function isLocal(url) {
  return LOCAL_HOSTS.has(new URL(url).hostname);
}

/**
 * The run mode, with the rules of this folder:
 *   --verificar   read-only transaction: prints the state and what the step would do. Any database.
 *   (nothing)     DRY RUN: does everything and rolls back. LOCAL / rehearsal copy ONLY — a rolled-back
 *                 run still takes locks, and the permanent rule keeps rehearsals off production.
 *   --apply       commits.
 * A database that is not on this machine is refused without --i-have-authorization, whatever the mode.
 */
function resolveMode(args, { name }) {
  const url = args.values.db;
  if (!url) {
    console.error(`${name}: --db <postgres url> is required (no default, and app/.env.local is never read).`);
    process.exit(2);
  }
  const local = isLocal(url);
  const mode = args.flags.has("verificar") ? "verificar" : args.flags.has("apply") ? "apply" : "dry";
  if (!local && !args.flags.has("i-have-authorization")) {
    console.error(`REFUSED: ${new URL(url).hostname} is not a local database. Production needs --i-have-authorization (Justin passes it himself).`);
    process.exit(2);
  }
  if (!local && mode === "dry") {
    console.error("REFUSED: a dry run (do everything, roll back) is a rehearsal and takes locks — LOCAL / rehearsal copy only.\n" +
      "On production use --verificar (read-only) and then --apply.");
    process.exit(2);
  }
  return { url, local, mode };
}

function connect(url, notices) {
  // prepare:false — production is reached through the transaction pooler.
  return postgres(url, { max: 1, prepare: false, onnotice: (n) => { if (notices) notices.push(n.message); } });
}

class Rollback extends Error {}

/**
 * Runs `fn(tx)` in ONE transaction: read-only for --verificar, rolled back for a dry run, committed
 * for --apply. Returns what fn returned.
 */
async function runTx(sql, mode, fn) {
  let result;
  try {
    if (mode === "verificar") {
      await sql.begin("read only", async (tx) => { result = await fn(tx); });
    } else {
      await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '3s'`;
        await tx`SET LOCAL statement_timeout = '60s'`;
        result = await fn(tx);
        if (mode !== "apply") throw new Rollback();
      });
    }
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result;
}

const MODE_LABEL = { verificar: "READ-ONLY CHECK — nothing written", dry: "DRY RUN — everything rolled back", apply: "APPLIED" };

// ── the app's own pure modules ──────────────────────────────────────────────────────────────────

let appPromise = null;
/** The pure TypeScript modules of the app, loaded as they are (never a copy that can drift). */
function loadApp() {
  if (!appPromise) {
    appPromise = (async () => {
      await import(pathToFileURL(path.join(ROOT, "app", "tests", "helpers", "alias-hook.mjs")).href);
      const imp = (p) => import(pathToFileURL(path.join(ROOT, "app", "src", p)).href);
      const [released, storefront, funnel, benefits, cohortSale, installments] = await Promise.all([
        imp("lib/cohorts/released-shared.ts"), imp("lib/catalog/storefront-shared.ts"), imp("lib/cohorts/funnel-config-shared.ts"),
        imp("lib/catalog/benefits-shared.ts"), imp("lib/cohort-sale.ts"), imp("lib/catalog/installments-shared.ts"),
      ]);
      return { released, storefront, funnel, benefits, cohortSale, installments };
    })();
  }
  return appPromise;
}

/** The lists the pages show while the store reads the turmas, read from the components themselves. */
function pageLists() {
  const read = (f) => fs.readFileSync(path.join(ROOT, "app", "src", "components", "landing", f), "utf8");
  const included = (src) => {
    const m = /const INCLUDED: \{ key: string; text: string \}\[\] = \[([\s\S]*?)\n\];/.exec(src);
    if (!m) throw new Error("INCLUDED list not found in the component");
    return [...m[1].matchAll(/\{ key: "([^"]+)", text: "([^"]+)" \}/g)].map((x) => ({ key: x[1], text: x[2] }));
  };
  const loja = read("loja-view.tsx");
  const m60 = /const INCLUDED_60D = \[([\s\S]*?)\n\];/.exec(loja);
  if (!m60) throw new Error("INCLUDED_60D list not found in loja-view.tsx");
  return {
    sales: included(read("pricing-cta.tsx")),
    store: included(loja),
    store60d: [...m60[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]),
  };
}

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const dateKey = (v) => (v == null ? null : iso(v).slice(0, 10));
const brl = (cents) => `R$ ${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: cents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
/** Today in Brasília (UTC−3, no daylight saving). */
const todayBR = (nowMs) => new Date(nowMs - 3 * 3600 * 1000).toISOString().slice(0, 10);

/** Stable JSON: keys sorted, so two objects compare by content. */
function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object" && !(v instanceof Date)) {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])]));
  }
  return v instanceof Date ? v.toISOString() : v === undefined ? null : v;
}
const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));

/** Paths at which two values differ (short list, for a human). */
function diffPaths(a, b, at = "", out = []) {
  if (out.length >= 40) return out;
  const sa = stable(a), sb = stable(b);
  if (JSON.stringify(sa) === JSON.stringify(sb)) return out;
  const isObj = (x) => x && typeof x === "object";
  if (!isObj(sa) || !isObj(sb) || Array.isArray(sa) !== Array.isArray(sb)) {
    out.push(`${at || "(root)"}: ${JSON.stringify(sa)?.slice(0, 160)}  →  ${JSON.stringify(sb)?.slice(0, 160)}`);
    return out;
  }
  for (const k of new Set([...Object.keys(sa), ...Object.keys(sb)])) diffPaths(sa[k], sb[k], at ? `${at}.${k}` : k, out);
  return out;
}

// ── THE PUBLIC OFFER ────────────────────────────────────────────────────────────────────────────

/** The card a visitor sees for one product — only what is shown or charged. */
function card(p) {
  return {
    slug: p.slug, name: p.name, cohortId: p.id, kind: p.productKind ?? "revalida",
    priceCents: p.priceCents, priceLabel: p.priceLabel,
    struckPriceLabel: p.compareAtPriceLabel ?? null, onSale: !!p.isOnSale,
    discountPercent: p.discountPercent ?? null, discountText: p.discountText ?? null,
    savingsLabel: p.savingsLabel ?? null, badge: p.saleBadgeLabel ?? null, campaignNote: p.campaignNote ?? null,
    saleEndsAt: iso(p.saleEndsAt) ?? null,
    tagline: p.tagline ?? null, description: p.description ?? null, accessText: p.accessText ?? null,
    sixtyDayLines: p.sixtyDayLines ?? [], priceNote: p.priceNote ?? null, ctaText: p.ctaText ?? null,
    installment: p.installment
      ? { headline: p.installment.headline, below: p.installment.below, total: p.installment.total ?? null }
      : null,
    secondEdition: p.secondEdition?.slug ?? null,
    testDate: dateKey(p.testDate), unlock60dDate: dateKey(p.unlock60dDate), dateConfirmed: !!p.dateConfirmed,
  };
}

/**
 * What the public can see and buy at this moment, read through `tx` (so a dry run sees its own
 * uncommitted changes) and computed with the app's own rules:
 *   products   the cards of the store / sales page, in order (turma reader or catalog reader, by the switch)
 *   benefits   the benefit lines of each card and of the store's 60D panel
 *   texts      every pricing.* / loja.* text and faq.4.a
 *   checkout   for every product and turma slug: the price charged, or null = "refused"
 *   funnels    default turma, the turmas a visitor may pick, the free simulado's picker, the coupon each funnel offers
 *   coupons    the active coupons; for each slug the list price coupons calculate on; a preview of each coupon on each product
 *   emails     a signature of every e-mail template
 *   settings   the funnel settings
 */
async function publicOffer(tx, opts = {}) {
  const app = await loadApp();
  const [{ t }] = await tx`SELECT clock_timestamp() AS t`;
  const nowMs = t.getTime();
  const nowIso = t.toISOString();
  const [{ source: realSource }] = await tx`SELECT catalog_source() AS source`;
  // `opts.as` = compute the offer as the OTHER reader would give it (a read-only prediction of the
  // switch). The coupon part needs the real setting (it is a database function) and is left out then.
  const source = opts.as ?? realSource;
  const predicted = source !== realSource;

  const cohorts = await tx`
    SELECT c.*, (SELECT a.unlock_date FROM cohort_module_access a JOIN content_modules m ON m.id = a.content_module_id
                  WHERE a.cohort_id = c.id AND m.slug = 'medhelp-60d') AS unlock60
      FROM cohorts c ORDER BY c.id`;
  const products = await tx`SELECT * FROM revalida_products ORDER BY id`;
  const contentRows = await tx`SELECT key, value FROM site_content WHERE key LIKE 'pricing.%' OR key LIKE 'loja.%' OR key = 'faq.4.a' ORDER BY key`;
  const content = Object.fromEntries(contentRows.map((r) => [r.key, r.value]));
  const cohortById = new Map(cohorts.map((c) => [c.id, c]));

  // The catalog reader (lib/catalog/storefront.ts), always computed: under 'turmas' it is not what
  // the public sees, but it says which products WOULD be on sale.
  const storefrontCohort = (id) => {
    const c = cohortById.get(id);
    return c ? { id: c.id, slug: c.slug, name: c.name, active: !!c.active, archived_at: iso(c.archived_at), test_date: dateKey(c.test_date), date_confirmed: !!c.date_confirmed, unlock60dDate: dateKey(c.unlock60) } : null;
  };
  const rowOf = (p) => ({
    ...p, id: Number(p.id), next_price_at: iso(p.next_price_at), sale_starts_at: iso(p.sale_starts_at), sale_ends_at: iso(p.sale_ends_at),
    first: storefrontCohort(p.first_cohort_id), second: p.second_cohort_id == null ? null : storefrontCohort(p.second_cohort_id),
    second_cohort_id: p.second_cohort_id == null ? null : Number(p.second_cohort_id),
  });
  const campaignRows = await tx`SELECT * FROM revalida_campaigns WHERE status = 'published'`;
  const links = campaignRows.length ? await tx`SELECT * FROM revalida_campaign_products WHERE campaign_id IN ${tx(campaignRows.map((c) => c.id))}` : [];
  const campaigns = campaignRows.map((c) => ({
    id: Number(c.id), name: c.name, badge_label: c.badge_label, discount_label: c.discount_label ?? "", note: c.note,
    starts_at: iso(c.starts_at), ends_at: iso(c.ends_at), status: "published",
    prices: Object.fromEntries(links.filter((l) => Number(l.campaign_id) === Number(c.id)).map((l) => [Number(l.product_id), Number(l.promo_price_cents)])),
  }));
  const published = products.filter((p) => p.status === "published").map(rowOf);
  const needs = app.installments.installmentNeeds(published, campaigns, nowMs);
  let pay = null;
  if (needs.length) {
    const quotes = await tx`SELECT * FROM installment_quotes WHERE amount_cents IN ${tx([...new Set(needs.map((n) => n.amountCents))])}`;
    const byKey = new Map(quotes.map((q) => [app.installments.quoteKey(q.amount_cents, q.installments), { installmentCents: q.installment_cents, totalCents: q.total_cents }]));
    const K = app.installments.PAY_TEXT_KEYS;
    const payRows = await tx`SELECT key, value FROM site_content WHERE key IN ${tx(Object.values(K))}`;
    const pv = new Map(payRows.map((r) => [r.key, r.value]));
    pay = {
      quote: (a, n) => byKey.get(app.installments.quoteKey(a, n)) ?? null,
      templates: app.installments.payTemplatesFrom({ headline: pv.get(K.headline), below: pv.get(K.below), total: pv.has(K.total) ? (pv.get(K.total) ?? "") : undefined }),
    };
  }
  const catalogSale = app.storefront.saleProducts(published, campaigns, nowMs, pay);

  // The turma reader (lib/queries/cohort-products.ts — server-only, so its few lines are repeated here).
  const turmaSale = cohorts
    .filter((c) => c.active && c.is_for_sale && (c.sale_ends_at == null || c.sale_ends_at.getTime() > nowMs))
    .sort((a, b) => a.display_order - b.display_order || a.id - b.id)
    .map((c) => {
      const base = c.price_cents ?? 0;
      const sale = app.cohortSale.activeSalePriceCents({ price_cents: c.price_cents, sale_price_cents: c.sale_price_cents, sale_price_starts_at: iso(c.sale_price_starts_at), sale_price_ends_at: iso(c.sale_price_ends_at) }, nowMs);
      const onSale = sale != null;
      const effective = onSale ? sale : base;
      return {
        id: c.id, slug: c.slug, name: c.name, productKind: "revalida",
        priceCents: effective, priceLabel: brl(effective),
        compareAtPriceLabel: onSale ? brl(base) : null, isOnSale: onSale,
        discountPercent: onSale ? app.cohortSale.discountPercentOf(base, effective) : null,
        savingsLabel: onSale ? `Economize ${brl(base - effective)}` : null,
        saleBadgeLabel: onSale ? (c.sale_badge_label?.trim() || null) : null,
        saleEndsAt: onSale ? iso(c.sale_price_ends_at) : null,
        testDate: c.test_date, unlock60dDate: c.unlock60, dateConfirmed: !!c.date_confirmed,
      };
    });
  const onSale = source === "produtos" ? catalogSale : turmaSale;

  // Benefit lines.
  const lists = pageLists();
  let benefits;
  if (source === "produtos") {
    const rows = (await tx`SELECT id, surface, stage, product_id, kind, text, position, visible FROM sales_benefits ORDER BY position, id`)
      .map((r) => ({ ...r, id: Number(r.id), product_id: r.product_id == null ? null : Number(r.product_id) }));
    const b = app.benefits.storefrontBenefits(rows, catalogSale, false);
    benefits = { sales: b.sales, store: b.store, store60d: b.store60d.map((item, i) => content[`loja.60d.item.${i}`] ?? item) };
  } else {
    const own = (list, prefix) => list.map((it) => content[`${prefix}.${it.key}`] ?? it.text);
    benefits = {
      sales: Object.fromEntries(turmaSale.map((p) => [p.slug, own(lists.sales, "pricing.included")])),
      store: Object.fromEntries(turmaSale.map((p) => [p.slug, own(lists.store, "loja.included")])),
      store60d: lists.store60d.map((item, i) => content[`loja.60d.item.${i}`] ?? item),
    };
  }

  // Direct link / request to the checkout: the price charged, or null (refused).
  const checkout = {};
  for (const slug of new Set([...products.map((p) => p.slug), ...cohorts.map((c) => c.slug)])) {
    checkout[slug] = onSale.find((p) => p.slug === slug)?.priceCents ?? null;
  }

  // Funnels (lib/cohorts/released.ts + funnel-config.ts + the free simulado's picker).
  const used = new Set((await tx`
    SELECT cohort_id AS id FROM user_cohort_memberships
    UNION SELECT rollover_to_cohort_id FROM user_cohort_memberships WHERE rollover_to_cohort_id IS NOT NULL
    UNION SELECT cohort_id FROM orders WHERE cohort_id IS NOT NULL`).map((r) => Number(r.id)));
  const release = app.released.releaseState({
    source,
    cohorts: cohorts.map((c) => ({ id: c.id, slug: c.slug, active: c.active, is_for_sale: c.is_for_sale, sale_ends_at: iso(c.sale_ends_at) })),
    productsOnSale: catalogSale.map((p) => ({ slug: p.slug, individual: p.productKind !== "revalida_plus", editionSlugs: [p.firstEdition?.slug, p.secondEdition?.slug].filter(Boolean) })),
    usedCohortIds: used,
    nowIso,
  });
  const settingRows = await tx`SELECT key, value FROM site_settings ORDER BY key`;
  const settings = Object.fromEntries(settingRows.map((r) => [r.key, r.value]));
  const couponRows = await tx`SELECT * FROM coupons ORDER BY id`;
  const funnel = app.funnel.buildFunnelConfig({
    cohorts: cohorts.map((c) => ({ slug: c.slug, name: c.name, test_date: dateKey(c.test_date), date_confirmed: c.date_confirmed, active: c.active, is_for_sale: c.is_for_sale, display_order: c.display_order, sale_ends_at: iso(c.sale_ends_at), funnel_when_label: c.funnel_when_label })),
    settings,
    coupons: couponRows.map((c) => ({ code: c.code, discount_type: c.discount_type, discount_value: c.discount_value, active: c.active, archived_at: iso(c.archived_at), starts_at: iso(c.starts_at), expires_at: iso(c.expires_at), applies_to_cohort_slugs: c.applies_to_cohort_slugs })),
    nowIso,
    today: todayBR(nowMs),
    release: { unreleased: release.unreleased, purchasable: source === "produtos" ? release.purchasable : null },
  });
  const funnels = {
    defaultTurma: funnel.defaultCohort,
    turmasShown: funnel.cohorts.map((c) => `${c.slug} (${c.whenLabel})`),
    pickable: funnel.pickable.map((c) => c.slug),
    simuladoPicker: cohorts.filter((c) => c.active && dateKey(c.test_date) > todayBR(nowMs) && !release.unreleased.has(c.slug))
      .sort((a, b) => a.test_date - b.test_date).map((c) => c.slug),
    hiddenUntilReleased: [...release.unreleased].sort(),
    welcomeCoupon: funnel.welcome, recoveryCoupon: funnel.recovery, flashcardsCoupon: funnel.flashcards,
  };

  // Coupons.
  const active = couponRows.filter((c) => c.active && c.archived_at == null).map((c) => c.code).sort();
  const listPrice = {};
  for (const p of predicted ? [] : products) {
    const [terms] = await tx`SELECT * FROM sale_terms_for_slug(${p.slug})`;
    listPrice[p.slug] = terms ? { listCents: terms.list_cents, offerInForce: terms.offer_active } : null;
  }
  const preview = {};
  for (const code of predicted ? [] : active) {
    for (const p of onSale) {
      try {
        const [r] = await tx.savepoint((sp) => sp`SELECT discount_cents, final_amount_cents FROM preview_coupon(${code}, ${p.slug}, ${p.priceCents})`);
        preview[`${code} @ ${p.slug}`] = r ? `−${r.discount_cents} → ${r.final_amount_cents}` : "no row";
      } catch (e) {
        preview[`${code} @ ${p.slug}`] = `refused: ${String(e.message).split("\n")[0]}`;
      }
    }
  }

  const emails = Object.fromEntries((await tx`
    SELECT kind, md5(subject || '|' || kicker || '|' || headline || '|' || body_html || '|' || cta_label || '|' || cta_href || '|' || active::text || '|' || variables::text) AS sig
      FROM email_templates ORDER BY kind`).map((r) => [r.kind, r.sig]));

  return {
    source,
    predicted,
    products: onSale.map(card),
    benefits,
    texts: content,
    checkout,
    funnels,
    coupons: { active, listPrice, preview },
    emails,
    settings: Object.fromEntries(Object.entries(settings).filter(([k]) => k.startsWith("funnel_") || k === "default_cohort_slug")),
  };
}

/** The offer, for a human. */
function printOffer(o, title) {
  console.log(`\n── ${title} ── (store reads: ${o.source})`);
  if (o.products.length === 0) console.log("  (nothing on sale)");
  for (const p of o.products) {
    const price = p.installment ? `${p.installment.headline} · ${p.installment.below}${p.installment.total ? ` · ${p.installment.total}` : ""}` : p.priceLabel;
    const promo = [p.struckPriceLabel && `struck ${p.struckPriceLabel}`, p.discountText ?? (p.discountPercent != null ? `${p.discountPercent}% OFF` : null), p.badge].filter(Boolean).join(", ");
    console.log(`  ${p.name}  →  ${price}  [charged ${p.priceCents}]${promo ? `  PROMO: ${promo}` : ""}`);
    console.log(`      ${[p.tagline && `"${p.tagline}"`, p.accessText ?? "(shared access text)", ...(p.sixtyDayLines.length ? p.sixtyDayLines : ["(60D line computed from the turma)"])].filter(Boolean).join(" | ")}`);
    console.log(`      benefits: sales ${o.benefits.sales[p.slug]?.length ?? 0} lines, store ${o.benefits.store[p.slug]?.length ?? 0} lines — first: "${o.benefits.sales[p.slug]?.[0] ?? ""}"`);
  }
  const t = o.texts;
  console.log(`  sales section: "${t["pricing.eyebrow"]}" / "${t["pricing.headline"]}" / "${t["pricing.cohortPrompt"]}" / button "${t["pricing.cta"]}"`);
  console.log(`  store header:  "${t["loja.title"]}" / "${t["loja.subhead"]}" / button "${t["loja.card.cta"]}"`);
  console.log(`  funnels: pick ${o.funnels.pickable.join(", ") || "-"} · simulado picker ${o.funnels.simuladoPicker.join(", ") || "-"} · hidden ${o.funnels.hiddenUntilReleased.join(", ") || "-"}`);
  console.log(`  coupons active: ${o.coupons.active.join(", ") || "none"} · funnel settings: ${Object.entries(o.settings).filter(([k]) => k.startsWith("funnel_")).map(([k, v]) => `${k.replace("funnel_", "").replace("_coupon_code", "")}="${v}"`).join(" ")}`);
  console.log(`  checkout by direct link: ${Object.entries(o.checkout).map(([s, c]) => `${s}=${c == null ? "REFUSED" : c}`).join("  ")}`);
}

/** Compares two offers; prints and returns whether they are identical. `ignore` = top-level keys left out. */
function compareOffers(a, b, label, ignore = []) {
  const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !ignore.includes(k)));
  const diffs = diffPaths(strip(a), strip(b));
  if (diffs.length === 0) { console.log(`\n✔ ${label}: IDENTICAL`); return true; }
  console.log(`\n✘ ${label}: ${diffs.length} difference(s)`);
  for (const d of diffs) console.log(`    ${d}`);
  return false;
}

/**
 * The offer as a VISITOR can reach it: the list price a coupon calculates on is kept only for the
 * slugs the checkout accepts (for any other slug the checkout refuses before a coupon is looked at).
 * `drop` = slugs left out altogether (products a step is allowed to create, which must be refused).
 */
function reachable(offer, drop = []) {
  const o = JSON.parse(JSON.stringify(stable(offer)));
  for (const slug of Object.keys(o.coupons.listPrice)) if (o.checkout[slug] == null) delete o.coupons.listPrice[slug];
  for (const slug of drop) { delete o.checkout[slug]; delete o.coupons.listPrice[slug]; }
  delete o.funnels.hiddenUntilReleased;
  delete o.source;
  delete o.predicted;
  return o;
}

// ── the state fingerprint (rollback proofs) ─────────────────────────────────────────────────────

/**
 * Everything the launch steps can touch, as rows. `updated_at` is left out (a trigger rewrites it on
 * every UPDATE of a product; the texts and settings stamp it too) and so are the two keys that only
 * record page refreshes.
 */
async function fingerprint(tx) {
  const strip = (rows, cols = ["updated_at"]) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !cols.includes(k))));
  const exists = async (t) => (await tx`SELECT to_regclass(${"public." + t}) AS r`)[0].r != null;
  const out = {
    cohorts: await tx`SELECT * FROM cohorts ORDER BY id`,
    cohort_module_access: await tx`SELECT * FROM cohort_module_access ORDER BY cohort_id, content_module_id`,
    revalida_products: strip(await tx`SELECT * FROM revalida_products ORDER BY id`),
    revalida_campaigns: strip(await tx`SELECT * FROM revalida_campaigns ORDER BY id`),
    sales_benefits: strip(await tx`SELECT * FROM sales_benefits ORDER BY id`),
    site_content: strip(await tx`SELECT key, value FROM site_content ORDER BY key`),
    site_settings: strip(await tx`SELECT key, value FROM site_settings WHERE key NOT IN ('storefront_synced_at', 'storefront_refresh_request', 'storefront_refresh_done') ORDER BY key`),
    coupons: await tx`SELECT * FROM coupons ORDER BY id`,
    email_templates: await tx`SELECT * FROM email_templates ORDER BY id`,
    installment_quotes: (await exists("installment_quotes")) ? strip(await tx`SELECT * FROM installment_quotes ORDER BY amount_cents, installments`, ["fetched_at"]) : "(no table)",
    backup_tables: (await tx`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE '%\_bk\_lancamento\_20261205' ORDER BY 1`).map((r) => r.tablename),
  };
  out.commercial_launches = (await exists("commercial_launches"))
    ? await tx`SELECT slug, launch_at, payload, (applied_at IS NOT NULL AND undone_at IS NULL) AS applied FROM commercial_launches ORDER BY slug`
    : "(no table)";
  out.launch_functions = (await tx`SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'launch\_0512\_%' ORDER BY 1`).map((r) => r.proname);
  return out;
}

function compareFingerprints(a, b, label) {
  let ok = true;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (same(a[k], b[k])) continue;
    ok = false;
    console.log(`✘ ${label}: ${k} differs`);
    for (const d of diffPaths(a[k], b[k]).slice(0, 12)) console.log(`    ${d}`);
  }
  if (ok) console.log(`✔ ${label}: every table identical (${Object.keys(a).join(", ")})`);
  return ok;
}

/**
 * pg_cron expressions for a launch instant (UTC, cron.timezone GMT): attempts every minute of the hour that
 * starts at the instant; follow-up minutes 0–10 of the next hour. The instant must be a whole UTC hour, not 23:00.
 */
function cronForLaunch(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`launch instant "${iso}" is not a date`);
  if (d.getUTCMinutes() || d.getUTCSeconds() || d.getUTCMilliseconds()) throw new Error(`launch instant ${iso} must be a whole hour in UTC (the attempt job covers one clock hour)`);
  if (d.getUTCHours() === 23) throw new Error(`launch instant ${iso} is 23:00 UTC — the follow-up hour would be the next day; not supported`);
  const h = d.getUTCHours(), day = d.getUTCDate(), mon = d.getUTCMonth() + 1;
  return { attempts: `* ${h} ${day} ${mon} *`, follow: `0-10 ${h + 1} ${day} ${mon} *` };
}

/** "04/12/2026 13h00" in Brasília. */
function brasiliaLabel(iso) {
  const d = new Date(iso);
  const day = d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const hm = d.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).replace(":", "h");
  return `${day} ${hm}`;
}

module.exports = {
  cronForLaunch, brasiliaLabel,
  ROOT, parseArgs, isLocal, resolveMode, connect, runTx, Rollback, MODE_LABEL, loadApp, pageLists,
  iso, dateKey, brl, todayBR, stable, same, diffPaths,
  publicOffer, printOffer, compareOffers, reachable, fingerprint, compareFingerprints,
};
