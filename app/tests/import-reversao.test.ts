// Importação I7 — reverting a whole import: which pages can go back, in which groups, and what is never undone.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { publishableRevertGroups, revertGroups, revertibleGroups, revertStateOf, revertTarget, type RevertPageFacts } from "@/lib/import/reversao";

const facts = (over: Partial<RevertPageFacts> = {}): RevertPageFacts => ({
  pageId: 1,
  publishedVersion: 3,
  laterVersions: [],
  draft: null,
  questionKeys: [],
  ...over,
});

describe("import revert (I7)", () => {
  it("goes back to the version right before the import's publication, never further", () => {
    assert.equal(revertTarget(3), 2);
    assert.equal(revertTarget(1), 0); // the original page, before its first recorded publication
  });

  it("a page unchanged since the import can be reverted", () => {
    assert.deepEqual(revertStateOf(facts()), { state: "revertivel" });
  });

  it("a later publication is never undone automatically", () => {
    assert.deepEqual(revertStateOf(facts({ laterVersions: [{ version: 4, restoredFrom: null }] })), { state: "alterada_depois", version: 4 });
    // a restore of some OTHER version is a later change too
    assert.equal(revertStateOf(facts({ laterVersions: [{ version: 4, restoredFrom: 1 }] })).state, "alterada_depois");
  });

  it("the revert, once published, is recognized; anything published after it makes the page 'changed later'", () => {
    assert.deepEqual(revertStateOf(facts({ laterVersions: [{ version: 4, restoredFrom: 2 }] })), { state: "revertida", version: 4 });
    assert.equal(revertStateOf(facts({ laterVersions: [{ version: 4, restoredFrom: 2 }, { version: 5, restoredFrom: null }] })).state, "alterada_depois");
  });

  it("drafts: the revert draft is recognized; any other draft excludes the page", () => {
    assert.equal(revertStateOf(facts({ draft: { restoredFrom: 2 } })).state, "rascunho_reversao");
    assert.equal(revertStateOf(facts({ draft: { restoredFrom: null } })).state, "rascunho_em_andamento");
    assert.equal(revertStateOf(facts({ draft: { restoredFrom: 1 } })).state, "rascunho_em_andamento");
  });

  it("pages sharing a question are one group; the others stand alone", () => {
    const g = revertGroups([
      { pageId: 10, questionKeys: ["2026.2#5"] },
      { pageId: 20, questionKeys: ["2026.2#5", "2026.2#6"] },
      { pageId: 30, questionKeys: ["2026.2#6"] },
      { pageId: 40, questionKeys: [] },
    ]);
    assert.deepEqual(g, [[10, 20, 30], [40]]);
  });

  it("a group with one page changed later or holding another draft is left whole", () => {
    const r = revertibleGroups([
      facts({ pageId: 10, questionKeys: ["q"] }),
      facts({ pageId: 20, questionKeys: ["q"], laterVersions: [{ version: 4, restoredFrom: null }] }),
      facts({ pageId: 30 }),
      facts({ pageId: 40, draft: { restoredFrom: null } }),
    ]);
    assert.deepEqual(r.ready, [[30]]);
    assert.deepEqual(r.blocked, [{ group: [10, 20], reason: "alterada_depois" }, { group: [40], reason: "rascunho_em_andamento" }]);
  });

  it("revert drafts are published only when every page of the group has one", () => {
    const g = publishableRevertGroups([
      facts({ pageId: 10, questionKeys: ["q"], draft: { restoredFrom: 2 } }),
      facts({ pageId: 20, questionKeys: ["q"] }),
      facts({ pageId: 30, draft: { restoredFrom: 2 } }),
    ]);
    assert.deepEqual(g, [[30]]);
  });
});

// ───────────────────────────── MemoreCards: the reversal is per theme (Karina 2026-12-14) ─────────────────────────────

describe("MemoreCards imports: the history says the reversal is done per theme, through the theme's version history", () => {
  const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
  const pt = JSON.parse(read("src/locales/admin/pt-BR.json")).memorecardsImport as Record<string, string>;
  const en = JSON.parse(read("src/locales/admin/en.json")).memorecardsImport as Record<string, string>;
  const KEYS = ["historyThemes_one", "historyThemes_other", "historyRevertShort", "historyRevertTitle", "historyRevertNote", "historyThemeHistory", "historyThemeHistoryAria"];

  it("every key is in both admin locales, and the sentences carry the whole particularity", () => {
    for (const k of KEYS) {
      assert.ok(pt[k] && pt[k].length > 0, `pt-BR ${k}`);
      assert.ok(en[k] && en[k].length > 0, `en ${k}`);
    }
    // the full sentence: per theme, the version history, a restore creates a draft, checked and published explicitly
    assert.match(pt.historyRevertNote, /individualmente, tema por tema/);
    assert.match(pt.historyRevertNote, /histórico de versões/);
    assert.match(pt.historyRevertNote, /cria um rascunho/);
    assert.match(pt.historyRevertNote, /publique de forma explícita/);
    assert.match(en.historyRevertNote, /individually, theme by theme/);
    assert.match(en.historyRevertNote, /version history/);
    assert.match(en.historyRevertNote, /creates a draft/);
    assert.match(en.historyRevertNote, /explicitly/);
    // the short line of the list row
    assert.match(pt.historyRevertShort, /por tema/);
    assert.match(pt.historyRevertShort, /rascunho/);
    assert.match(en.historyRevertShort, /per theme/);
    assert.match(en.historyRevertShort, /draft/);
    assert.ok(pt.historyRevertShort.length < 120 && en.historyRevertShort.length < 120, "the list row stays short");
  });

  it("the detail page shows the full sentence and links each theme to its own version history (the editor's history section anchor exists)", () => {
    const summary = read("src/app/admin/importar/[id]/memorecards-summary.tsx");
    assert.ok(summary.includes('t("memorecardsImport.historyRevertNote")'));
    assert.ok(summary.includes("`/admin/memorecards/${th.topicId}#mc-history-title`"));
    assert.ok(summary.includes('t("memorecardsImport.historyThemeHistory")'));
    assert.ok(read("src/app/admin/memorecards/[topicId]/history-section.tsx").includes('id="mc-history-title"'), "the anchor the link points at");
  });

  it("the import history lists the MemoreCards imports, each row with the short line, and opens the detail page", () => {
    const list = read("src/app/admin/importar/memorecards-historico.tsx");
    assert.ok(list.includes('t("memorecardsImport.historyRevertShort")'));
    assert.ok(list.includes("`/admin/importar/${r.id}`"));
    const client = read("src/app/admin/importar/importar-client.tsx");
    assert.ok(client.includes("<MemorecardsHistoryList rows={imports.filter((r) => r.resource === \"memorecards\")"));
    assert.ok(read("src/app/admin/importar/page.tsx").includes("themes: Number((i.totals as { temas?: number } | null)?.temas) || 0"));
  });

  it("nothing about the restore changes: a MemoreCards import has no whole-import revert section", () => {
    assert.ok(!read("src/app/admin/importar/[id]/memorecards-summary.tsx").includes("RevertSection"));
    const page = read("src/app/admin/importar/[id]/page.tsx");
    const memBranch = page.slice(page.indexOf('imp.resource === "memorecards"'), page.indexOf("// I2 + I3: the lesson resources"));
    assert.ok(!memBranch.includes("RevertSection") && !memBranch.includes("loadRevertRows"));
  });
});
