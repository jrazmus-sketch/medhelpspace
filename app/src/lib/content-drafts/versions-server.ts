// Content preview — Etapa 6: server-side loaders of the version history (service-role client: call them only after
// the content-role check, like every other reader of content_versions). Read-only: nothing here writes.

import { createAdminClient } from "@/lib/supabase/admin";
import { formatDateTimeBR } from "@/lib/br-date";
import {
  normalizePayload,
  samePayload,
  type ContentSnapshot,
  type DraftPayload,
} from "./shared";
import {
  ORIGINAL_VERSION,
  restoreErrorFrom,
  restoreReportFrom,
  summarizeRestore,
  versionKindOf,
  type HistoryEntry,
  type RestorePlan,
} from "./versions";

type Admin = ReturnType<typeof createAdminClient>;

type VersionRow = {
  version: number;
  source: string;
  restored_from: number | null;
  published_by: string | null;
  published_at: string;
};

async function authorNames(admin: Admin, ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  const out = new Map<string, string>();
  if (unique.length === 0) return out;
  const { data } = await admin.from("profiles").select("id, display_name, email").in("id", unique);
  for (const p of (data ?? []) as { id: string; display_name: string | null; email: string | null }[]) {
    out.set(p.id, p.display_name?.trim() || p.email || "");
  }
  return out;
}

/**
 * The page's history, newest first: every kept version (the page as that publication published it) and, last, the
 * original (the page before the first recorded publication). Empty when the Editor completo never published it.
 */
export async function loadHistory(admin: Admin, pageId: number): Promise<HistoryEntry[]> {
  const { data } = await admin
    .from("content_versions")
    .select("version, source, restored_from, published_by, published_at")
    .eq("page_id", pageId)
    .order("version", { ascending: false })
    .limit(500);
  const rows = (data ?? []) as VersionRow[];
  if (rows.length === 0) return [];
  const names = await authorNames(admin, rows.map((r) => r.published_by));

  // The newest version is "the published page" when nothing changed the page after it.
  const newest = rows[0];
  const [{ data: after }, { data: live }] = await Promise.all([
    admin.from("content_versions").select("after_snapshot").eq("page_id", pageId).eq("version", newest.version).maybeSingle(),
    admin.rpc("content_page_snapshot", { p_page_id: pageId }),
  ]);
  const newestIsCurrent =
    !!after?.after_snapshot && !!live && samePayload(after.after_snapshot as DraftPayload, live as DraftPayload);

  const entries: HistoryEntry[] = rows.map((r, i) => ({
    version: r.version,
    kind: versionKindOf(r.source, r.restored_from),
    when: formatDateTimeBR(r.published_at),
    author: (r.published_by && names.get(r.published_by)) || "—",
    current: i === 0 && newestIsCurrent,
  }));
  const first = rows[rows.length - 1];
  entries.push({
    version: ORIGINAL_VERSION,
    kind: { kind: "original" },
    when: formatDateTimeBR(first.published_at),
    author: "",
    current: false,
  });
  return entries;
}

export type VersionSnapshot = {
  /** What the page looked like in that version, as the preview renders it. */
  payload: DraftPayload;
  entry: Omit<HistoryEntry, "current">;
};

/** One state of the page: version N (as published by it) or 0 (the original). Null when it does not exist. */
export async function loadVersionSnapshot(admin: Admin, pageId: number, version: number): Promise<VersionSnapshot | null> {
  const base = admin
    .from("content_versions")
    .select("version, source, restored_from, published_by, published_at, before_snapshot, after_snapshot")
    .eq("page_id", pageId);
  const { data } =
    version === ORIGINAL_VERSION
      ? await base.order("version", { ascending: true }).limit(1).maybeSingle()
      : await base.eq("version", version).maybeSingle();
  if (!data) return null;
  const row = data as VersionRow & { before_snapshot: DraftPayload; after_snapshot: DraftPayload };
  const names = await authorNames(admin, [row.published_by]);
  const original = version === ORIGINAL_VERSION;
  return {
    payload: normalizePayload(original ? row.before_snapshot : row.after_snapshot),
    entry: {
      version,
      kind: original ? { kind: "original" } : versionKindOf(row.source, row.restored_from),
      when: formatDateTimeBR(row.published_at),
      author: original ? "" : (row.published_by && names.get(row.published_by)) || "—",
    },
  };
}

/**
 * What restoring `version` would do right now, from the database's own dry run (the same checks and adjustments as
 * the real restore; nothing is written). `userId` only labels the call.
 */
export async function loadRestorePlan(admin: Admin, pageId: number, version: number, userId: string | null): Promise<RestorePlan> {
  const [{ data, error }, { data: live }] = await Promise.all([
    admin.rpc("content_version_restore_to_draft", { p_page_id: pageId, p_version: version, p_user: userId, p_dry_run: true }),
    admin.rpc("content_page_snapshot", { p_page_id: pageId }),
  ]);
  if (error || !data || !live) return { ok: false, error: "FAILED" };
  const res = data as { ok: boolean; error?: string; payload?: DraftPayload } & Parameters<typeof restoreReportFrom>[0];
  if (!res.ok) return { ok: false, error: restoreErrorFrom(res.error) };
  return {
    ok: true,
    report: restoreReportFrom(res),
    summary: summarizeRestore(live as ContentSnapshot, normalizePayload(res.payload as DraftPayload)),
  };
}
