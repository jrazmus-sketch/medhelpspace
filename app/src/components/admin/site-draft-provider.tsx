"use client";

import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { SiteContentProvider, SiteDraftContext, type SiteContentMap, type SiteDraftEditor } from "@/components/landing/site-text";
import { saveSiteTextDraft } from "@/actions/catalog-text-drafts";

// The staff preview (/previa/loja, /previa/revalida) wraps the page in THIS: every inline edit made in
// edit mode inside it is saved as a DRAFT of its site_content key (never live), and — when the preview
// shows drafts — the texts render with their drafts over the published values. The public pages never
// mount it, so their inline edits stay immediate.
export function SiteDraftProvider({ rows, children }: { rows: SiteContentMap | null; children: ReactNode }) {
  const { t } = useTranslation();
  const editor = useMemo<SiteDraftEditor>(
    () => ({
      savedMessage: t("catalog.textDrafts.site.savedToast"),
      // Edited only where the drafts are shown: an edit is seeded with what is on screen, so editing the
      // published text while a draft is hidden would silently replace that draft.
      editable: rows != null,
      save: async (key, value) => {
        const res = await saveSiteTextDraft(key, value);
        if (!res.ok) throw new Error(t(`catalog.textDrafts.errors.${res.error}`));
      },
    }),
    [t, rows],
  );
  const inner = <SiteDraftContext.Provider value={editor}>{children}</SiteDraftContext.Provider>;
  // No rows = the preview without drafts: the root layout's published texts stay in force, read-only.
  return rows ? <SiteContentProvider rows={rows}>{inner}</SiteContentProvider> : inner;
}
