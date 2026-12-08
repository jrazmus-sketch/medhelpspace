import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import {
  PRODUCT_LIVE_FIELDS, PRODUCT_TEXT_FIELDS, cleanProductTexts, cleanResolutions, cleanSiteText, draftedFields,
  overlayProductTexts, overlaySiteContent, productTextConflicts, productTextsProblem, publishedProductTexts,
  siteTextConflicts, type ProductTexts,
} from "@/lib/catalog/text-drafts-shared";
import { PAY_TEXT_KEYS } from "@/lib/catalog/installments-shared";

// Draft + preview before publish for the store's TEXTS (Karina 2026-12-05, both parts authorized):
// Part 1 = a product sheet's texts; Part 2 = texts edited inline inside the staff preview (+ the site-wide
// payment texts). Her binding condition: publishing an OLDER draft never silently overwrites a newer
// correction made directly on the published version.

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");
const root = (p: string) => readFileSync(path.join(process.cwd(), "..", p), "utf8");
const PATCH = root("schema-patch-catalogo-rascunho-textos.sql");

const pub = (over: Partial<ProductTexts> = {}): ProductTexts => ({
  name: "Revalida 2027.2", tagline: null, description: "Descrição publicada", access_text: "Acesso até a prova de 2027.2",
  d60_text: null, price_note: null, cta_text: "Quero me matricular",
  pay_headline_text: null, pay_below_text: null, pay_total_text: null,
  presale_price_label: null, presale_access_text: null, presale_note: null,
  launch_price_label: null, launch_access_text: null, launch_note: null, ...over,
});

// ── Part 1: the rules ────────────────────────────────────────────────────────

test("a draft changes only the fields it really changed; the others keep the PUBLIC value in the preview", () => {
  const draft = {
    fields: { ...pub(), description: "Descrição nova (rascunho)" },
    base: pub(),
  };
  assert.deepEqual(draftedFields(draft), ["description"]);
  // The public CTA was corrected after the draft was saved: the preview shows the correction, not the old copy.
  const now = pub({ cta_text: "Garantir minha vaga" });
  const shown = overlayProductTexts(now, draft);
  assert.equal(shown.description, "Descrição nova (rascunho)");
  assert.equal(shown.cta_text, "Garantir minha vaga");
  // and no draft = the row as it is
  assert.deepEqual(overlayProductTexts(now, null), now);
});

test("publishing copies the drafted fields over the public ones; a field the draft did not change is never overwritten", () => {
  const draft = { fields: { ...pub(), description: "Nova", price_note: "Pagamento seguro" }, base: pub() };
  const now = pub({ cta_text: "Corrigido no site" });
  assert.deepEqual(productTextConflicts(draft, now), []);
  const after = publishedProductTexts(draft, now);
  assert.equal(after.description, "Nova");
  assert.equal(after.price_note, "Pagamento seguro");
  assert.equal(after.cta_text, "Corrigido no site");
});

test("Karina's condition (Part 1): a drafted field corrected on the site since is a CONFLICT with all three versions", () => {
  const draft = { fields: { ...pub(), access_text: "Acesso até 2027.2 (rascunho)" }, base: pub() };
  const now = pub({ access_text: "Acesso até a data da prova de 2027.2" });
  const conflicts = productTextConflicts(draft, now);
  assert.deepEqual(conflicts, [{
    field: "access_text",
    base: "Acesso até a prova de 2027.2",
    public: "Acesso até a data da prova de 2027.2",
    draft: "Acesso até 2027.2 (rascunho)",
  }]);
  // keeping the public correction leaves it; publishing the draft anyway replaces it — her explicit choice either way
  assert.equal(publishedProductTexts(draft, now, ["access_text"]).access_text, "Acesso até a data da prova de 2027.2");
  assert.equal(publishedProductTexts(draft, now).access_text, "Acesso até 2027.2 (rascunho)");
  // the site already says what the draft says: nothing to resolve
  assert.deepEqual(productTextConflicts(draft, pub({ access_text: "Acesso até 2027.2 (rascunho)" })), []);
});

test("texts are cleaned exactly as the live save cleans them; the name may not be empty; never 'sem juros'", () => {
  const c = cleanProductTexts({ name: "  Revalida  ", description: "  ", d60_text: " linha 1 \n\n linha 2 ", cta_text: "x".repeat(80) });
  assert.equal(c.name, "Revalida");
  assert.equal(c.description, null);
  assert.equal(c.d60_text, "linha 1\nlinha 2");
  assert.equal(c.cta_text?.length, 60);
  assert.equal(productTextsProblem(cleanProductTexts({ name: " " })), "NAME");
  assert.equal(productTextsProblem(cleanProductTexts({ name: "A", pay_below_text: "12x sem juros" })), "PAY_TEXT_NO_INTEREST");
  assert.equal(productTextsProblem(cleanProductTexts({ name: "A" })), null);
});

// ── prices never enter a draft ───────────────────────────────────────────────

test("price, programmed price, status, sale window, order and instalment presentation are never drafted", () => {
  for (const f of PRODUCT_LIVE_FIELDS) assert.ok(!(PRODUCT_TEXT_FIELDS as readonly string[]).includes(f), f);
  const c = cleanProductTexts({ name: "A", price_cents: 1, next_price_cents: 2, status: "closed", installment_override_cents: 3 } as Record<string, unknown>);
  assert.deepEqual(Object.keys(c).sort(), [...PRODUCT_TEXT_FIELDS].sort());
  // the database twin carries the same list and its UPDATE sets text columns only — in its LATEST definition
  // (MedHelp 60D Etapa 3 replaced the three functions to add the six moment texts).
  const LATEST = root("schema-patch-60d-etapa3-catalogo.sql");
  const cols = LATEST.match(/SELECT ARRAY\[([^\]]+)\]::text\[\]/)![1].match(/'([a-z0-9_]+)'/g)!.map((x) => x.replace(/'/g, ""));
  assert.deepEqual(cols, [...PRODUCT_TEXT_FIELDS]);
  const update = LATEST.slice(LATEST.indexOf("UPDATE revalida_products SET"), LATEST.indexOf("WHERE id = p_product_id;", LATEST.indexOf("UPDATE revalida_products SET")));
  const set = [...update.matchAll(/^\s+([a-z0-9_]+)\s+=/gm)].map((m) => m[1]);
  assert.deepEqual(set, [...PRODUCT_TEXT_FIELDS]);
  for (const f of PRODUCT_LIVE_FIELDS) assert.ok(!new RegExp(`\\b${f}\\b`).test(update), f);
  // the action sends only the text columns
  const action = src("actions/catalog-text-drafts.ts");
  assert.match(action, /for \(const f of PRODUCT_TEXT_FIELDS\) fields\[f\] = clean\[f\]/);
  assert.doesNotMatch(action, /price_cents|installment_override|next_price/);
});

// ── Part 2: site texts ───────────────────────────────────────────────────────

test("Karina's condition (Part 2): a site text corrected on the public page after the draft is a conflict", () => {
  const drafts = [
    { key: "hero.headline", value: "Título do rascunho", base: "Título antigo" },
    { key: "faq.0.q", value: "Pergunta do rascunho", base: "Pergunta antiga" },
  ];
  const current = { "hero.headline": "Título corrigido no site", "faq.0.q": "Pergunta antiga" };
  assert.deepEqual(siteTextConflicts(drafts, current), [
    { field: "hero.headline", base: "Título antigo", public: "Título corrigido no site", draft: "Título do rascunho" },
  ]);
  // a key with no published row counts as '' (as the database does)
  assert.deepEqual(siteTextConflicts([{ key: PAY_TEXT_KEYS.total, value: "no cartão: {total}", base: "" }], {}), []);
});

test("the preview overlays drafted site texts over the published map — nothing else", () => {
  const rows = { "hero.headline": { id: 1, value: "Publicado" }, "faq.title": { id: 2, value: "FAQ" } };
  const shown = overlaySiteContent(rows, [{ key: "hero.headline", value: "Rascunho", base: "Publicado" }]);
  assert.deepEqual(shown["hero.headline"], { id: 1, value: "Rascunho" });
  assert.deepEqual(shown["faq.title"], { id: 2, value: "FAQ" });
  assert.equal(rows["hero.headline"].value, "Publicado"); // the published map is not mutated
});

test("site texts are cleaned as the inline save does; payment texts keep their own rules", () => {
  assert.deepEqual(cleanSiteText("hero.headline", "  Olá  "), { ok: true, value: "Olá" });
  assert.deepEqual(cleanSiteText("hero.headline", "   "), { ok: false, error: "EMPTY" });
  assert.deepEqual(cleanSiteText(PAY_TEXT_KEYS.total, ""), { ok: true, value: "" });
  assert.deepEqual(cleanSiteText(PAY_TEXT_KEYS.below, "ou 12x sem juros"), { ok: false, error: "PAY_TEXT_NO_INTEREST" });
  assert.deepEqual(cleanSiteText(PAY_TEXT_KEYS.headline, "x".repeat(81)), { ok: false, error: "PAY_TEXT_LENGTH" });
  assert.deepEqual(cleanResolutions({ a: "draft", b: "public", c: "other", d: 1 }), { a: "draft", b: "public" });
});

// ── the public side never sees a draft ───────────────────────────────────────

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

test("only the preview, /admin/produtos and the draft actions read a text draft (never a public page, checkout, e-mail or order)", () => {
  const SRC = path.join(process.cwd(), "src");
  const allowed = new Set([
    "lib/catalog/text-drafts.ts",
    "lib/catalog/text-drafts-shared.ts",
    "lib/catalog/preview.ts",
    "lib/catalog/storefront.ts",
    "actions/catalog-text-drafts.ts",
    "app/admin/produtos/page.tsx",
  ]);
  const pattern = /revalida_product_text_drafts|site_content_drafts|loadProductTextDrafts|loadSiteTextDrafts|overlayProductTexts|overlaySiteContent|site_content_draft_save|revalida_product_text_draft_/;
  const offenders = walk(SRC)
    .map((f) => path.relative(SRC, f).replace(/\\/g, "/"))
    .filter((f) => pattern.test(readFileSync(path.join(SRC, f), "utf8")) && !allowed.has(f));
  assert.deepEqual(offenders, []);
});

test("the store readers of the public pages and the checkout ignore text drafts; only loadCatalogPreview overlays them", () => {
  const s = src("lib/catalog/storefront.ts");
  // From the signature to the closing brace at the start of a line.
  const fn = (name: string) => {
    const a = s.indexOf(`export async function ${name}`);
    const b = s.slice(a).search(/\r?\n\}\r?\n/);
    return s.slice(a, a + b);
  };
  assert.doesNotMatch(fn("loadProductsForSale"), /overlay|Draft/i);
  assert.doesNotMatch(fn("loadProductBySlug"), /overlay|Draft/i);
  assert.match(fn("loadCatalogPreview"), /overlayProductTexts/);
  // the preview overlays only when drafts are asked for
  const preview = src("lib/catalog/preview.ts");
  assert.match(preview, /productTextDrafts: drafts \? productTextDrafts : null/);
  assert.match(preview, /siteRows: drafts \? overlaySiteContent/);
  // the root layout's site texts are the published ones
  assert.doesNotMatch(src("lib/queries/site-content.ts"), /draft/i);
});

test("inline edits save as drafts ONLY inside the preview; the public pages keep saving immediately", () => {
  const SRC = path.join(process.cwd(), "src");
  const mounts = walk(SRC)
    .map((f) => path.relative(SRC, f).replace(/\\/g, "/"))
    .filter((f) => /<SiteDraftProvider\b/.test(readFileSync(path.join(SRC, f), "utf8")));
  // + the MedHelp 60D sales page preview (Karina 2026-12-08: the same edit / draft / preview tools)
  assert.deepEqual(mounts.sort(), ["app/previa/loja/page.tsx", "app/previa/medhelp-60d/page.tsx", "app/previa/revalida/page.tsx"]);
  // SiteText saves through the draft editor only when one is provided; otherwise EditableText's live save
  const siteText = src("components/landing/site-text.tsx");
  assert.match(siteText, /draft \? \{ onSave: \(v: string\) => draft\.save\(k, v\)/);
  const editable = src("components/admin/editable-text.tsx");
  assert.match(editable, /props\.variant === "plain" && props\.onSave/);
  assert.match(editable, /await updateScalarField\(/);
});

test("discarding throws only the draft away; publishing goes through the database functions (copy + audit + clear in one step)", () => {
  const action = src("actions/catalog-text-drafts.ts");
  const body = (name: string) => action.slice(action.indexOf(`export async function ${name}`), action.indexOf("\nexport ", action.indexOf(`export async function ${name}`) + 10));
  for (const name of ["discardProductTextDraft", "discardSiteTextDrafts"]) {
    const b = body(name);
    assert.match(b, /\.delete\(\)/);
    assert.doesNotMatch(b, /from\("revalida_products"\)|from\("site_content"\)/, name);
  }
  assert.match(body("publishProductTextDraft"), /rpc\("revalida_product_text_draft_publish"/);
  assert.match(body("publishSiteTextDrafts"), /rpc\("site_content_drafts_publish"/);
  // the database functions audit and clear inside the same transaction
  assert.match(PATCH, /'product_texts_publish'/);
  assert.match(PATCH, /'site_texts_publish'/);
  assert.match(PATCH, /DELETE FROM revalida_product_text_drafts WHERE product_id = p_product_id;\s+INSERT INTO admin_audit_log/);
  // only the drafts this publication read are cleared — a draft saved meanwhile is not lost
  assert.match(PATCH, /DELETE FROM site_content_drafts WHERE key = ANY \(v_seen\);\s+INSERT INTO admin_audit_log/);
  // a conflict returns BEFORE anything is written
  for (const fn of ["revalida_product_text_draft_publish", "site_content_drafts_publish"]) {
    const a = PATCH.indexOf(`FUNCTION public.${fn}(`);
    const f = PATCH.slice(a, PATCH.indexOf("END $$;", a));
    assert.ok(f.indexOf("'status', 'conflict'") < f.search(/UPDATE revalida_products|INSERT INTO site_content \(/), fn);
  }
});

test("Karina 2026-12-06: each role publishes only what it may edit live — never indirectly inside a joint publication", () => {
  const action = src("actions/catalog-text-drafts.ts");
  const body = (name: string) => action.slice(action.indexOf(`export async function ${name}`), action.indexOf("\nexport ", action.indexOf(`export async function ${name}`) + 10));
  // page texts: the same roles as the live inline edit; payment texts: the billing roles
  assert.match(action, /const PAGE_ROLES = \["super_admin", "content_admin"\]/);
  assert.match(src("actions/inline-edit.ts"), /\["super_admin", "content_admin"\]\.includes\(profile\.role/);
  assert.match(action, /if \(pay && !BILLING_ROLES\.includes\(me\.role\)\) return \{ ok: false, error: "PAY_TEXTS_NEED_BILLING" \}/);
  assert.match(action, /if \(!pay && !PAGE_ROLES\.includes\(me\.role\)\) return \{ ok: false, error: "PAGE_TEXTS_NEED_CONTENT" \}/);
  // URL / id slots are never drafted (they have their own validated actions)
  assert.match(action, /isNonTextSlot\(key\)\) return \{ ok: false, error: "UNKNOWN_KEY" \}/);
  // the limits go INTO the database call (checked on the locked rows there), no separate pre-check
  const pub = body("publishSiteTextDrafts");
  assert.match(pub, /p_forbidden_keys: isContent \? PAY_KEYS : null/);
  assert.match(pub, /p_allowed_keys: isBilling \? PAY_KEYS : null/);
  assert.doesNotMatch(pub, /count: "exact"/);
  // the function refuses the whole publication BEFORE writing anything
  const a = PATCH.indexOf("FUNCTION public.site_content_drafts_publish(");
  const f = PATCH.slice(a, PATCH.indexOf("END $$;", a));
  assert.match(f, /p_forbidden_keys text\[\] DEFAULT NULL/);
  assert.match(f, /p_allowed_keys text\[\] DEFAULT NULL/);
  assert.ok(f.indexOf("'status', 'forbidden'") > 0 && f.indexOf("'status', 'forbidden'") < f.indexOf("INSERT INTO site_content ("));
  // discard: each role only its own kind of text
  const disc = body("discardSiteTextDrafts");
  assert.match(disc, /if \(me\.role === "content_admin"\) del = del\.not\("key", "in", payList\)/);
  assert.match(disc, /if \(me\.role === "billing_admin"\) del = del\.in\("key", PAY_KEYS\)/);
  // the new message exists in both admin languages
  for (const lang of ["pt-BR", "en"]) {
    const j = JSON.parse(src(`locales/admin/${lang}.json`));
    assert.ok(j.catalog.textDrafts.errors.PAGE_TEXTS_NEED_CONTENT, lang);
  }
});

test("drafts are readable only by staff: RLS on, no grant to anon / authenticated, functions service-role only", () => {
  for (const t of ["revalida_product_text_drafts", "site_content_drafts"]) {
    assert.match(PATCH, new RegExp(`ALTER TABLE public\\.${t} ENABLE ROW LEVEL SECURITY`));
    assert.match(PATCH, new RegExp(`REVOKE ALL ON public\\.${t} FROM PUBLIC, anon, authenticated`));
  }
  const fns = [...PATCH.matchAll(/CREATE OR REPLACE FUNCTION public\.([a-z_]+)\(/g)].map((m) => m[1]);
  for (const f of fns) assert.match(PATCH, new RegExp(`REVOKE ALL ON FUNCTION public\\.${f}\\([^)]*\\) FROM PUBLIC, anon, authenticated`), f);
  // no column added to a table a public page reads (no rewrite)
  assert.doesNotMatch(PATCH, /ALTER TABLE public\.(revalida_products|site_content|cohorts|pages|site_settings)\b/);
  // the actions check the role themselves (service-role client)
  const action = src("actions/catalog-text-drafts.ts");
  assert.match(action, /const BILLING_ROLES = \["super_admin", "billing_admin"\]/);
  assert.match(action, /const STAFF_ROLES = \["super_admin", "billing_admin", "content_admin"\]/);
});

test("every catalog.textDrafts key used on screen exists in both admin languages", () => {
  const pt = JSON.parse(src("locales/admin/pt-BR.json"));
  const en = JSON.parse(src("locales/admin/en.json"));
  const files = [
    "components/admin/text-draft-controls.tsx", "components/admin/site-draft-provider.tsx",
    "components/admin/catalog-preview-bar.tsx", "app/admin/produtos/produtos-client.tsx",
  ];
  const get = (o: unknown, k: string) => k.split(".").reduce<unknown>((a, p) => (a && typeof a === "object" ? (a as Record<string, unknown>)[p] : undefined), o);
  const has = (o: unknown, k: string) => get(o, k) !== undefined || get(o, `${k}_one`) !== undefined;
  for (const f of files) {
    for (const m of src(f).matchAll(/"(catalog\.textDrafts\.[a-zA-Z.]+)"/g)) {
      assert.ok(has(pt, m[1]), `pt-BR ${m[1]}`);
      assert.ok(has(en, m[1]), `en ${m[1]}`);
    }
  }
  for (const e of ["UNAUTHORIZED", "NOT_FOUND", "GENERIC", "NAME", "PAY_TEXT_LENGTH", "PAY_TEXT_NO_INTEREST", "UNKNOWN_KEY", "PAY_TEXTS_NEED_BILLING", "EMPTY", "LENGTH", "NO_DRAFT"]) {
    assert.ok(get(pt, `catalog.textDrafts.errors.${e}`), e);
    assert.ok(get(en, `catalog.textDrafts.errors.${e}`), e);
  }
});
