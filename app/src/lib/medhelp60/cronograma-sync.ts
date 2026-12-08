// MedHelp 60D independente, Etapa 5 (Karina 2026-12-08): the schedule follows what the student actually finishes.
//
// For a 60D-ONLY student, the INITIAL completion of a Fórmula MedHelp page ("Concluir leitura") or of a MemoreCards
// theme (its last card, in study mode) ticks the matching activity of the cronograma, whether the content was opened
// from the cronograma or straight from the index. Nothing else is touched: no completion record is written here, no
// review is moved, nothing is ever unticked, and a spaced REVIEW ("Concluir revisão", the due re-read of a Fórmula page)
// never reaches this module — it is called only from the two study-side completion paths.
//
// PURE module (no server imports): the decision is written once, here, as a function of a handful of "ports" that the
// server wires to the real session and database (cronograma-sync-server.ts), and that the tests and
// scripts/60d-etapa5-cenarios.js wire to a stand-in and to real SQL. The browser decides nothing: the scope, the user,
// the page, the cycle and the key are all read on the server.
import type { AccessScope } from "@/lib/access/content-scope";

export type D60SyncKind = "formula" | "memore";

/** The columns of a `pages` row the key is decided from. */
export type D60SyncPage = {
  id: number;
  view: string | null;
  type: string | null;
  slug: string | null;
  status: string | null;
};

/** The address of the Fórmula MedHelp index page (a hub, never a schedule item — see cronograma-server.ts). */
export const FORMULA_HUB_SLUG = "formula-medhelp";

/**
 * The checklist key a completion of this page ticks, or null when the page is not a schedule item. Mirrors how
 * buildCronograma keys its items (`formula:<page id>`, `memore:<Revalida Up page id>`):
 *   · formula — a published Fórmula MedHelp page that is ONE indivisible body (`plain-content`: one "Concluir
 *     leitura"), never the index hub; a page read section by section has no single "initial completion", so it never
 *     ticks by itself (none exists today besides the hub);
 *   · memore  — the published Revalida Up page that carries the theme's MemoreCards (the viewer's `theme.pageId`).
 */
export function d60SyncKey(kind: D60SyncKind, page: D60SyncPage | null | undefined): string | null {
  if (!page || page.status !== "publish") return null;
  if (kind === "formula") {
    return page.view === "formula" && page.type === "plain-content" && page.slug !== FORMULA_HUB_SLUG
      ? `formula:${page.id}`
      : null;
  }
  return page.view === "revalida-up" ? `memore:${page.id}` : null;
}

export type D60SyncReason = "ok" | "invalid" | "not-60d-only" | "no-user" | "not-item" | "not-allowed" | "error";

export type D60SyncResult = { ticked: boolean; reason: D60SyncReason; key: string | null };

export type D60SyncPorts = {
  /** The viewer's scope, decided on the server (getAccessScope). */
  scope(): Promise<AccessScope>;
  /** The signed-in user's id, from the session. */
  userId(): Promise<string | null>;
  /** The page row, or null. */
  page(pageId: number): Promise<D60SyncPage | null>;
  /** The Revisão allow-list by origin (and the 60D open): the one rule the database holds. */
  allowed(kind: D60SyncKind, pageId: number): Promise<boolean>;
  /** The CURRENT cycle of the student (the turma they are on); 0 = none (staff preview). */
  cycleCohortId(userId: string): Promise<number>;
  /** Ticks the item for that user and cycle: insert, ignore a duplicate. True when the row is there afterwards. */
  tick(userId: string, cycleCohortId: number, itemKey: string): Promise<boolean>;
};

/**
 * Ticks the cronograma activity for a completed content — for a 60D-only student, and nobody else. Idempotent (the
 * tick is "insert, ignore duplicates" on (user, cycle, item), so a second completion, a second tab or a replay is a
 * no-op) and NEVER throws: the completion itself is already recorded, and a failed tick can always be made by hand.
 */
export async function syncCompletionTick(ports: D60SyncPorts, kind: D60SyncKind, pageId: number): Promise<D60SyncResult> {
  const no = (reason: D60SyncReason, key: string | null = null): D60SyncResult => ({ ticked: false, reason, key });
  try {
    if (!Number.isInteger(pageId) || pageId <= 0) return no("invalid");
    // Regular and Revalida Plus students (and anyone without a 60D-only scope): nothing at all happens.
    if ((await ports.scope()) !== "medhelp60") return no("not-60d-only");
    const userId = await ports.userId();
    if (!userId) return no("no-user");
    const key = d60SyncKey(kind, await ports.page(pageId));
    if (!key) return no("not-item");
    if (!(await ports.allowed(kind, pageId))) return no("not-allowed", key);
    const cycle = await ports.cycleCohortId(userId);
    return (await ports.tick(userId, cycle, key)) ? { ticked: true, reason: "ok", key } : no("error", key);
  } catch {
    return no("error");
  }
}
