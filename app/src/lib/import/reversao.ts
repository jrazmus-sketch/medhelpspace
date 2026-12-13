// Importação — Etapa I7: reverting a whole import (Karina's approved plan, 2026-12-11; authorized in the test
// environment 2026-12-13, item 5). Pure helpers, no server imports (the node test runner loads them).
//
// A page an import published goes back to the version it had BEFORE that publication — never further — and only
// while nothing was published on it afterwards: a later change is never undone automatically (the page is listed
// and left as it is). Reverting never publishes: it turns the earlier version into the page's draft through the
// version history's own restore (content_version_restore_to_draft), and the drafts are then previewed and
// published with the same validations as the editor. Pages that share a question are reverted and published
// together, so every copy of a question changes at the same time. Students' records (answers, Revisão, Meu Plano,
// MemoreCards marks) are never reverted: a publication does not touch them.

export type RevertState =
  /** Published by this import and unchanged since: can be reverted. */
  | "revertivel"
  /** Something was published on the page after this import: left as it is. */
  | "alterada_depois"
  /** The page has a draft that is not this import's revert draft: excluded until it is published or discarded. */
  | "rascunho_em_andamento"
  /** The revert draft exists: preview it, then publish. */
  | "rascunho_reversao"
  /** The revert was published. */
  | "revertida";

export type RevertPageFacts = {
  pageId: number;
  /** The version the import published. */
  publishedVersion: number;
  /** The page's versions after the import's one, oldest first. */
  laterVersions: { version: number; restoredFrom: number | null }[];
  /** The page's current draft, if any. */
  draft: { restoredFrom: number | null } | null;
  /** Official questions of the page in this import ("edition#number"), to group pages that share one. */
  questionKeys: string[];
};

/** The version a revert brings back: the page as it was right before the import published it (0 = the original). */
export function revertTarget(publishedVersion: number): number {
  return Math.max(0, publishedVersion - 1);
}

export function revertStateOf(f: RevertPageFacts): { state: RevertState; version?: number } {
  const target = revertTarget(f.publishedVersion);
  if (f.laterVersions.length > 0) {
    const last = f.laterVersions[f.laterVersions.length - 1];
    // reverted = the ONLY later publication is the restore of the version before the import
    if (f.laterVersions.length === 1 && last.restoredFrom === target) return { state: "revertida", version: last.version };
    return { state: "alterada_depois", version: last.version };
  }
  if (f.draft) return { state: f.draft.restoredFrom === target ? "rascunho_reversao" : "rascunho_em_andamento" };
  return { state: "revertivel" };
}

/** Pages that share a question form one group (union of pages by question key); every other page is its own. */
export function revertGroups(pages: { pageId: number; questionKeys: string[] }[]): number[][] {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  for (const p of pages) parent.set(p.pageId, p.pageId);
  const first = new Map<string, number>();
  for (const p of pages) {
    for (const k of p.questionKeys) {
      const other = first.get(k);
      if (other == null) first.set(k, p.pageId);
      else parent.set(find(p.pageId), find(other));
    }
  }
  const groups = new Map<number, number[]>();
  for (const p of pages) {
    const root = find(p.pageId);
    groups.set(root, [...(groups.get(root) ?? []), p.pageId].sort((a, b) => a - b));
  }
  return [...groups.values()].sort((a, b) => a[0] - b[0]);
}

/**
 * The groups whose revert drafts can be created now: every page of the group is "revertivel". A group with any page
 * changed later, or holding another draft, is left whole (its copies would otherwise end up different).
 */
export function revertibleGroups(facts: RevertPageFacts[]): { ready: number[][]; blocked: { group: number[]; reason: RevertState }[] } {
  const stateOf = new Map(facts.map((f) => [f.pageId, revertStateOf(f).state]));
  const ready: number[][] = [];
  const blocked: { group: number[]; reason: RevertState }[] = [];
  for (const g of revertGroups(facts)) {
    const states = g.map((p) => stateOf.get(p)!);
    if (states.every((s) => s === "revertivel")) ready.push(g);
    else {
      const reason = states.find((s) => s === "alterada_depois") ?? states.find((s) => s === "rascunho_em_andamento");
      if (reason) blocked.push({ group: g, reason });
    }
  }
  return { ready, blocked };
}

/** The groups whose revert drafts are all ready to publish. */
export function publishableRevertGroups(facts: RevertPageFacts[]): number[][] {
  const stateOf = new Map(facts.map((f) => [f.pageId, revertStateOf(f).state]));
  return revertGroups(facts).filter((g) => g.every((p) => stateOf.get(p) === "rascunho_reversao"));
}
