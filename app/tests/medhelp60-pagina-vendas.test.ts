import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { formatBrDate, medhelp60Only } from "@/lib/catalog/medhelp60-sales";
import type { CohortProduct } from "@/types/supabase";

// MedHelp 60D independente — its own sales page (Karina 2026-12-08, Etapa 4 §4): hidden and unavailable until the
// product is on sale (published + her authorization + the general switch), the same wording as the store and the
// checkout, only the intensive's proposal, no struck price nor percentage, regular pages untouched.

const src = (p: string) => readFileSync(path.join(process.cwd(), "src", p), "utf8");
const VIEW = "components/landing/medhelp60-sales-view.tsx";
const PAGE = "app/medhelp-60d/page.tsx";
const PREVIEW = "app/previa/medhelp-60d/page.tsx";

test("the public page exists only while a MedHelp 60D product is on sale (else 404)", () => {
  const page = src(PAGE);
  assert.match(page, /getMedhelp60ForSale\(\)/);
  assert.match(page, /if \(products\.length === 0\) notFound\(\);/);
  // The same loader as the store: empty unless published, authorized, switch on, product catalog, not mock.
  const q = src("lib/queries/cohort-products.ts");
  const loader = q.slice(q.indexOf("export const getMedhelp60ForSale"), q.indexOf("export const getAllCohortsBasic"));
  assert.match(loader, /if \(USE_MOCK_DATA\) return \[\];/);
  assert.match(loader, /!== "produtos"\) return \[\];/);
});

test("the preview is staff only and never indexed nor cached", () => {
  const p = src(PREVIEW);
  assert.match(p, /await requirePreviewAccess\(\);/);
  assert.match(p, /robots: \{ index: false, follow: false \}/);
  assert.match(p, /export const dynamic = "force-dynamic";/);
  assert.match(p, /medhelp60Only\(p\.products\)/);
});

test("not linked from the sitemap, the menus, the home, the sales page or the funnels", () => {
  for (const f of ["app/sitemap.ts", "app/robots.ts", "components/landing/landing-nav.tsx", "components/landing/landing-footer.tsx", "app/page.tsx", "app/revalida/page.tsx"]) {
    if (!existsSync(path.join(process.cwd(), "src", f))) continue;
    assert.doesNotMatch(src(f), /["'`]\/medhelp-60d/, f);
  }
});

test("only the intensive: no turma/Plus pitch, no 'sistema completo', no struck price, no percentage", () => {
  const v = src(VIEW);
  assert.doesNotMatch(v, /sistema completo|Revalida Plus|compareAtPriceLabel|discountPercent|discountText|line-through/);
  // The price wording is the product's own moment text (pre-sale / launch / regular).
  assert.match(v, /p\.saleBadgeLabel/);
  assert.match(v, /p\.accessText/);
  assert.match(v, /p\.priceNote/);
  assert.match(v, /href=\{`\/checkout\?cohort=\$\{encodeURIComponent\(p\.slug\)\}`\}/);
});

test("no 'Acesso imediato' while the buyer would wait; one header in every moment, no edital (Karina 2026-12-09)", () => {
  const v = src(VIEW);
  assert.match(v, /const scheduled = products\.some\(\(p\) => p\.medhelp60\?\.accessScheduled !== false\);/);
  assert.match(v, /<AnnouncementBar immediateAccess=\{!scheduled\} \/>/);
  // The single header, outside any moment condition, and no other header key.
  assert.match(v, /\r?\n\s*<SiteText as="span" k="m60v\.hero\.eyebrow" fallback="PREPARAÇÃO INTENSIVA" \/>\r?\n\s*<\/p>/);
  assert.doesNotMatch(v, /m60v\.hero\.eyebrow\.(presale|open)/);
  // No commercial text on the page names the edital (code comments aside).
  const texts = v.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\{\/\*)/.test(l)).join("\n");
  assert.doesNotMatch(texts, /edital/i);
  assert.match(v, /fallback="A contagem regressiva começou\."/);
  assert.match(v, /fallback="Preparação estratégica para a reta final do Revalida INEP\."/);
});

test("the opening date is published only once the exam date is official", () => {
  const v = src(VIEW);
  assert.match(v, /const opening = scheduled && p\.dateConfirmed \? formatBrDate\(p\.unlock60dDate\) : null;/);
  assert.equal(formatBrDate("2027-02-24"), "24/02/2027");
  assert.equal(formatBrDate("2027-02-24T00:00:00"), "24/02/2027");
  for (const v2 of [null, undefined, "", "24/02/2027"]) assert.equal(formatBrDate(v2), null);
});

test("every text outside the price block is an editable site text (drafts in the preview)", () => {
  const v = src(VIEW);
  const keys = [...v.matchAll(/k=\{?[`"](m60v\.[^`"]+)[`"]/g)].map((m) => m[1]);
  assert.ok(keys.length >= 15, `${keys.length} keys`);
  // A key used on another page is reused only on purpose (the two trust lines of the store).
  assert.match(v, /k="loja\.trust\.guarantee"/);
  assert.match(v, /k="loja\.trust\.secure"/);
});

test("medhelp60Only keeps only the MedHelp 60D products", () => {
  const mk = (slug: string, productKind: CohortProduct["productKind"]) => ({ slug, productKind }) as CohortProduct;
  assert.deepEqual(medhelp60Only([mk("a", "revalida"), mk("b", "medhelp_60d"), mk("c", "revalida_plus")]).map((p) => p.slug), ["b"]);
});

test("the page is regenerated with the other price pages, on catalog edits and on site-text edits", () => {
  assert.match(src("lib/catalog/storefront-refresh.ts"), /"\/medhelp-60d"\] as const;/);
  assert.match(src("actions/catalog-admin.ts"), /revalidatePath\("\/medhelp-60d"\);/);
  assert.match(src("actions/inline-edit.ts"), /revalidatePath\("\/medhelp-60d"\);/);
});

test("the preview bar has the MedHelp 60D tab in both admin languages", () => {
  const bar = src("components/admin/catalog-preview-bar.tsx");
  assert.match(bar, /tab\("medhelp-60d", t\("catalog\.preview\.pageMedhelp60"\)\)/);
  for (const lang of ["pt-BR", "en"]) {
    const j = JSON.parse(src(`locales/admin/${lang}.json`));
    assert.ok(j.catalog.preview.pageMedhelp60, lang);
    assert.ok(j.catalog.preview.noMedhelp60, lang);
  }
});

test("the existing sales pages are untouched by this page", () => {
  for (const f of ["components/landing/revalida-view.tsx", "app/revalida/page.tsx"]) {
    if (!existsSync(path.join(process.cwd(), "src", f))) continue;
    assert.doesNotMatch(src(f), /Medhelp60SalesView|medhelp60-sales/, f);
  }
});

// Karina 2026-12-09 (msg 1a258bde0b802005 §2): the six resource descriptions, word for word.
test("'O que está incluído': the six resource descriptions are Karina's texts, word for word", () => {
  const v = src(VIEW);
  const texts: Array<[string, string, string]> = [
    ["formula", "Fórmula MedHelp", "Condutas clínicas, decisões estratégicas e pontos-chave para a prova."],
    ["memorecards", "MemoreCards", "Revisão visual de alta fixação dos conteúdos essenciais."],
    ["simulados", "Simulados 100Q", "7 simulados completos, totalizando 700 questões para treinamento de desempenho."],
    ["audiocards", "AudioCards", "Flashcards em áudio para memorização e revisão onde estiver."],
    ["revisao", "Revisão espaçada", "Memorização inteligente com revisões programadas dos conteúdos elegíveis."],
    ["cronograma", "Cronograma estratégico", "Oito semanas de revisão direcionada, organizadas por prioridade de cobrança no Revalida."],
  ];
  for (const [key, name, desc] of texts) {
    assert.ok(v.includes(`{ key: "${key}", name: "${name}", desc: "${desc}" }`), `${key}: ${desc}`);
  }
  // The regular page's MedHelp 60D section is hers (edited in production through quick edit): not touched here.
  assert.match(src("components/landing/sixty-d-section.tsx"), /Atalhos de prova: macetes, mnemônicos e frases-chave/);
});

// Karina 2026-12-09 (§4): on phones the WhatsApp button covered "Acesso imediato" in the price card. Only the MedHelp
// 60D page asks the button to step aside from its price card; every other page renders it exactly as before.
test("WhatsApp button: fades out over the 60D price card, on the 60D page only", () => {
  const v = src(VIEW);
  assert.match(v, /<WhatsAppButton product="revalida" published=\{whatsappPublished\} avoidSelector="\[data-wa-avoid\]" \/>/);
  assert.match(v, /data-wa-avoid\s+className="relative rounded-\[20px\] p-px"/);
  const b = src("components/marketing/whatsapp-button.tsx");
  assert.match(b, /avoidSelector\?: string;/);
  assert.match(b, /if \(!avoidSelector \|\| !mounted\) return;/);
  assert.match(b, /data-\[over-important=1\]:pointer-events-none data-\[over-important=1\]:opacity-0/);
  assert.match(b, /tabIndex=\{overImportant \? -1 : undefined\}/);
  for (const other of ["components/landing/revalida-view.tsx", "components/landing/loja-view.tsx"]) {
    assert.match(src(other), /<WhatsAppButton product="revalida" published=\{whatsappPublished\} \/>/, other);
  }
});
