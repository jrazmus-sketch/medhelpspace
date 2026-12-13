// Importação I7 — reverting a whole import: which pages can go back, in which groups, and what is never undone.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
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
