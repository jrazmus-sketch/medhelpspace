"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { AlertCircle, ChevronRight, Eye, History } from "lucide-react";
import { EditorTabs } from "@/components/admin/content-draft/editor-tabs";
import { ORIGINAL_VERSION, type HistoryEntry } from "@/lib/content-drafts/versions";
import { cn } from "@/lib/utils";

function kindText(t: (k: string, o?: Record<string, unknown>) => string, e: HistoryEntry): string {
  switch (e.kind.kind) {
    case "restore":
      return e.kind.from === ORIGINAL_VERSION
        ? t("pageEdit.history.kindRestoreOriginal")
        : t("pageEdit.history.kindRestore", { from: e.kind.from });
    case "gabarito_copia":
      return t("pageEdit.history.kindGabarito");
    case "original":
      return t("pageEdit.history.originalNote");
    default:
      return t("pageEdit.history.kindEditor");
  }
}

export function HistoryClient({
  pageId,
  title,
  entries,
  hasDraft,
}: {
  pageId: number;
  title: string;
  entries: HistoryEntry[];
  /** The page has unpublished changes: a restore would overwrite them, so it is refused until they are resolved. */
  hasDraft: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <nav aria-label="Breadcrumb" className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground">
        <Link href="/admin/pages" className="hover:text-foreground">
          {t("pageEdit.crumbPages")}
        </Link>
        <ChevronRight className="h-3.5 w-3.5 opacity-50" />
        <span className="truncate font-medium text-foreground" aria-current="page">
          {title}
        </span>
      </nav>

      <EditorTabs pageId={pageId} active="history" />

      <div className="rounded-xl border border-border bg-surface-1 p-5">
        <h1 className="flex items-center gap-2 text-lg font-semibold">
          <History className="h-5 w-5 text-brand-text" />
          {t("pageEdit.history.title")}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("pageEdit.history.intro")}</p>

        {hasDraft && (
          <p className="mt-4 flex items-start gap-2 rounded-lg bg-surface-2 p-3 text-sm" role="status">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <span>{t("pageEdit.history.hasDraftNote")}</span>
          </p>
        )}

        {entries.length === 0 ? (
          <p className="mt-6 text-sm text-muted-foreground" data-testid="history-empty">
            {t("pageEdit.history.empty")}
          </p>
        ) : (
          <ol className="mt-5 space-y-3" data-testid="history-list">
            {entries.map((e) => {
              const original = e.version === ORIGINAL_VERSION;
              return (
                <li
                  key={e.version}
                  className={cn("rounded-lg border p-3 sm:p-4", e.current ? "border-brand/50 bg-brand/5" : "border-border")}
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-0.5 text-sm">
                      <p className="flex flex-wrap items-center gap-2 font-semibold">
                        {original ? t("pageEdit.history.originalLabel") : t("pageEdit.history.versionLabel", { n: e.version })}
                        {e.current && (
                          <span className="rounded-full bg-brand px-2 py-0.5 text-xs font-medium text-brand-fg">
                            {t("pageEdit.history.current")}
                          </span>
                        )}
                      </p>
                      <p className="text-muted-foreground">
                        {original
                          ? t("pageEdit.history.originalUntil", { when: e.when })
                          : `${e.when} · ${t("pageEdit.history.by", { author: e.author })}`}
                      </p>
                      <p>{kindText(t, e)}</p>
                      {e.kind.kind === "gabarito_copia" && (
                        <p className="text-xs text-muted-foreground">{t("pageEdit.history.kindGabaritoNote")}</p>
                      )}
                    </div>
                    <Link
                      href={`/admin/pages/${pageId}/previa?versao=${e.version}`}
                      className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-brand px-4 text-sm font-medium text-brand-text transition-colors hover:bg-brand/5"
                    >
                      <Eye className="h-4 w-4" />
                      {original ? t("pageEdit.history.viewOriginal") : t("pageEdit.history.view")}
                    </Link>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}
