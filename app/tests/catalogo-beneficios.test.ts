import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  benefitsFor, draftProblems, lineApplies, stageRows, storefrontBenefits,
  type BenefitDraftLine, type BenefitRow,
} from "@/lib/catalog/benefits-shared";

// Revalida Plus, etapa 4, part 4 (Karina 2026-11-25 §5, 2026-11-28): the benefit lists are data —
// add, delete, hide, reorder, per product — edited as a draft, previewed, then published.

let id = 1;
const row = (over: Partial<BenefitRow>): BenefitRow => ({
  id: id++, surface: "store", stage: "published", product_id: null, kind: null, text: "Linha", position: 1, visible: true, ...over,
});
const single = { slug: "revalida-2", productId: 7, productKind: "revalida" as const };
const plus = { slug: "revalida-plus", productId: 9, productKind: "revalida_plus" as const };

test("a line with no scope is for every product; a kind or a product narrows it", () => {
  assert.equal(lineApplies({ product_id: null, kind: null }, plus), true);
  assert.equal(lineApplies({ product_id: null, kind: "revalida_plus" }, plus), true);
  assert.equal(lineApplies({ product_id: null, kind: "revalida_plus" }, single), false);
  assert.equal(lineApplies({ product_id: null, kind: "revalida" }, single), true);
  assert.equal(lineApplies({ product_id: 9, kind: null }, plus), true);
  assert.equal(lineApplies({ product_id: 9, kind: null }, single), false);
  // a turma read the old way has no kind: it is a single edition
  assert.equal(lineApplies({ product_id: null, kind: "revalida" }, {}), true);
});

test("each product gets its own list, in her order, without the hidden lines", () => {
  const rows = [
    row({ text: "Flashcards", position: 2 }),
    row({ text: "Questões", position: 1 }),
    row({ text: "Oculta", position: 3, visible: false }),
    row({ text: "Duas edições", position: 4, kind: "revalida_plus" }),
    row({ text: "Só a turma", position: 5, kind: "revalida" }),
    row({ text: "Só este produto", position: 6, product_id: 9 }),
    row({ text: "Outra superfície", surface: "sales", position: 1 }),
  ];
  assert.deepEqual(benefitsFor(rows, "store", single), ["Questões", "Flashcards", "Só a turma"]);
  assert.deepEqual(benefitsFor(rows, "store", plus), ["Questões", "Flashcards", "Duas edições", "Só este produto"]);
  assert.deepEqual(benefitsFor(rows, "sales", plus), ["Outra superfície"]);
});

test("the public pages read the published list; the draft is seen only where it is asked for", () => {
  const rows = [
    row({ text: "Publicada", position: 1 }),
    row({ text: "Rascunho A", position: 1, stage: "draft" }),
    row({ text: "Rascunho B", position: 2, stage: "draft" }),
  ];
  assert.deepEqual(benefitsFor(rows, "store", single), ["Publicada"]);
  assert.deepEqual(benefitsFor(rows, "store", single, true), ["Rascunho A", "Rascunho B"]);
  // no draft for a surface: asking for it gives the published list
  assert.deepEqual(stageRows([row({ text: "P" })], "store", true).map((r) => r.text), ["P"]);
});

test("what the pages receive: a list per product slug and the 60D panel lines", () => {
  const rows = [
    row({ surface: "sales", text: "Questões" }),
    row({ surface: "sales", text: "Plus", kind: "revalida_plus", position: 2 }),
    row({ surface: "store", text: "Loja" }),
    row({ surface: "store_60d", text: "Fórmula", position: 1 }),
    row({ surface: "store_60d", text: "Oculta", position: 2, visible: false }),
  ];
  assert.deepEqual(storefrontBenefits(rows, [single, plus]), {
    sales: { "revalida-2": ["Questões"], "revalida-plus": ["Questões", "Plus"] },
    store: { "revalida-2": ["Loja"], "revalida-plus": ["Loja"] },
    store60d: ["Fórmula"],
  });
});

test("a list that would publish an empty card is refused", () => {
  const line = (over: Partial<BenefitDraftLine> = {}): BenefitDraftLine => ({ text: "Linha", visible: true, kind: null, product_id: null, ...over });
  assert.deepEqual(draftProblems([line()], "store"), []);
  assert.deepEqual(draftProblems([line({ text: "  " })], "store").sort(), ["EMPTY_TEXT", "NO_VISIBLE_LINE"]);
  assert.deepEqual(draftProblems([line({ visible: false })], "store"), ["NO_VISIBLE_LINE"]);
  assert.deepEqual(draftProblems([line({ kind: "revalida_plus" })], "store"), ["NO_VISIBLE_LINE"], "a list only for the Plus leaves the turmas' cards empty");
  assert.deepEqual(draftProblems([line(), line({ text: "x".repeat(301) })], "store"), ["TEXT_TOO_LONG"]);
  assert.deepEqual(draftProblems(Array.from({ length: 41 }, () => line()), "store"), ["TOO_MANY"]);
  assert.deepEqual(draftProblems([line(), line({ kind: "revalida" })], "store_60d"), ["BAD_SCOPE"], "the 60D panel is one for the whole store");
});

const root = process.cwd();
const src = (p: string) => readFileSync(path.join(root, "src", p), "utf8");

test("the public pages use the catalog lists only under the switch, and fall back to their own on any failure", () => {
  const loader = src("lib/catalog/benefits.ts");
  assert.match(loader, /if \(\(await getCatalogSource\(\)\) !== "produtos"\) return null;/);
  assert.match(loader, /catch \(e\) \{[\s\S]*return null;/);
  assert.match(loader, /storefrontBenefits\(await loadBenefitRows\(\), products, false\)/, "a public page never reads a draft");
  for (const f of ["components/landing/loja-view.tsx", "components/landing/pricing-cta.tsx"]) {
    assert.match(src(f), /INCLUDED\.map\(/, `${f} keeps its own list for the turma store`);
  }
});

test("the public page and the preview render the SAME view components", () => {
  assert.match(src("app/loja/page.tsx"), /<LojaView\s/);
  assert.match(src("app/previa/loja/page.tsx"), /<LojaView\s/);
  assert.match(src("app/revalida/page.tsx"), /<RevalidaView\s/);
  assert.match(src("app/previa/revalida/page.tsx"), /<RevalidaView\s/);
});

test("the preview is for staff only, never cached or indexed, and writes nothing", () => {
  for (const f of ["app/previa/loja/page.tsx", "app/previa/revalida/page.tsx"]) {
    const s = src(f);
    assert.match(s, /await requirePreviewAccess\(\);/, f);
    assert.match(s, /export const dynamic = "force-dynamic"/, f);
    assert.match(s, /robots: \{ index: false, follow: false \}/, f);
  }
  const p = src("lib/catalog/preview.ts") + src("lib/catalog/storefront.ts");
  assert.doesNotMatch(p, /\.(insert|update|upsert|delete)\(/);
  assert.match(src("lib/catalog/preview.ts"), /if \(!profile \|\| !PREVIEW_ROLES\.includes\(String\(profile\.role\)\)\) redirect\("\/loja"\)/);
});

test("the lists are written only through the three database functions, by staff, and audited", () => {
  const a = src("actions/benefits-admin.ts");
  assert.doesNotMatch(a, /from\("sales_benefits"\)\s*\.(insert|update|upsert|delete)/);
  for (const fn of ["sales_benefits_save_draft", "sales_benefits_publish", "sales_benefits_discard_draft"]) assert.match(a, new RegExp(`rpc\\("${fn}"`));
  for (const action of ["benefits_draft_save", "benefits_publish", "benefits_draft_discard"]) assert.match(a, new RegExp(`action: "${action}"`));
  assert.equal((a.match(/const me = await staff\(\);\s+if \(!me\) return \{ ok: false, error: "UNAUTHORIZED" \};/g) ?? []).length, 3);
  assert.doesNotMatch(a, /throw new Error/, "expected outcomes are returned (Server Action errors are redacted in production)");
  const patch = readFileSync(path.join(root, "..", "schema-patch-sales-benefits.sql"), "utf8");
  assert.match(patch, /REVOKE ALL ON public\.sales_benefits FROM PUBLIC, anon, authenticated;/);
  assert.equal((patch.match(/REVOKE ALL ON FUNCTION public\.sales_benefits_/g) ?? []).length, 3);
});

test("the editor and the preview bar have every text in both admin languages", () => {
  const keys = (o: unknown, prefix = ""): string[] =>
    o && typeof o === "object" ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => keys(v, `${prefix}${k}.`)) : [prefix.slice(0, -1)];
  const pt = JSON.parse(src("locales/admin/pt-BR.json")).catalog;
  const en = JSON.parse(src("locales/admin/en.json")).catalog;
  for (const group of ["benefits", "preview", "links"]) {
    assert.deepEqual(keys(pt[group]).sort(), keys(en[group]).sort(), group);
  }
  const used = [...(src("app/admin/produtos/beneficios/beneficios-client.tsx") + src("components/admin/catalog-preview-bar.tsx")).matchAll(/t\("(catalog\.[\w.]+)"/g)].map((m) => m[1]);
  const all = new Set(keys({ catalog: pt }));
  for (const k of used) assert.ok(all.has(k) || all.has(`${k}_one`), `missing admin text ${k}`);
});
