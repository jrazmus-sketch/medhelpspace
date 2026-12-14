import "server-only";

// Importação I7 — the facts the revert of an import needs, read with the service role after the caller checked the
// admin's role. See lib/import/reversao.ts for the rules.

import type { createAdminClient } from "@/lib/supabase/admin";
import { revertStateOf, type RevertPageFacts, type RevertState } from "@/lib/import/reversao";

type Admin = ReturnType<typeof createAdminClient>;

export type RevertRow = RevertPageFacts & { title: string; state: RevertState; version?: number; keyChanges: number };

/** Every page this import published, with what happened on it since. */
export async function loadRevertRows(admin: Admin, importId: number): Promise<RevertRow[]> {
  const { data: rows } = await admin
    .from("content_import_pages")
    .select("page_id, published_version, items, page:pages(title)")
    .eq("import_id", importId)
    .eq("status", "publicada")
    .order("page_id");
  const out: RevertRow[] = [];
  for (const r of rows ?? []) {
    if (r.published_version == null) continue;
    const pageId = Number(r.page_id);
    const publishedVersion = Number(r.published_version);
    const { data: later } = await admin
      .from("content_versions")
      .select("version, restored_from")
      .eq("page_id", pageId)
      .gt("version", publishedVersion)
      .order("version");
    const { data: d } = await admin.from("content_drafts").select("payload").eq("page_id", pageId).maybeSingle();
    const draftRestored = d ? (d.payload as { restored_from?: unknown } | null)?.restored_from : undefined;
    const items = (r.items ?? []) as { edition?: string | null; number?: number | null; withdrawn?: boolean }[];
    const facts: RevertPageFacts = {
      pageId,
      publishedVersion,
      laterVersions: (later ?? []).map((v) => ({ version: Number(v.version), restoredFrom: v.restored_from == null ? null : Number(v.restored_from) })),
      draft: d ? { restoredFrom: typeof draftRestored === "number" ? draftRestored : null } : null,
      questionKeys: items.filter((i) => !i.withdrawn && i.edition != null && i.number != null).map((i) => `${i.edition}#${i.number}`),
    };
    const st = revertStateOf(facts);
    let keyChanges = 0;
    if (st.state === "rascunho_reversao") {
      const { data: kc } = await admin.rpc("content_draft_key_changes", { p_page_id: pageId });
      keyChanges = Array.isArray(kc) ? kc.length : 0;
    }
    const page = r.page as unknown as { title: string } | null;
    out.push({ ...facts, title: page?.title ?? `#${pageId}`, state: st.state, version: st.version, keyChanges });
  }
  return out;
}
