"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";

export type MemorecardsImportTheme = { topicId: number; title: string; folder: string; kept: number; added: number; removed: number; hasDraft: boolean };

/**
 * Importação I6 (Karina 2026-12-13): a MemoreCards import in the history. Its drafts live in each theme's own editor
 * (publish, discard, preview, version history and restoration), so this page only lists them with links.
 *
 * The reversal of a MemoreCards import is NOT a whole-import action like the other resources' (Karina 2026-12-14: "that
 * the reversal of the MemoreCards is done individually per theme, through the version history; the restoration must
 * keep creating a draft, allowing the check and the explicit publication"): this page says so, in full, and links to
 * each theme's version history. The restore itself is unchanged.
 */
export function MemorecardsImportSummary({
  imp,
  themes,
}: {
  imp: { id: number; createdAt: string; fileName: string; skipped: number };
  themes: MemorecardsImportTheme[];
}) {
  const { t, i18n } = useTranslation();
  return (
    <div className="space-y-4">
      <Link href="/admin/importar" className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:text-foreground">
        ← {t("memorecardsImport.historyBack")}
      </Link>
      <div>
        <h1 className="break-words text-2xl font-bold">{t("memorecardsImport.historyTitle", { id: imp.id })}</h1>
        <p className="mt-1 break-words text-sm text-muted-foreground">
          {imp.fileName} · {new Date(imp.createdAt).toLocaleString(i18n.language === "en" ? "en-US" : "pt-BR")}
        </p>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">{t("memorecardsImport.historyIntro")}</p>
      </div>
      <section aria-labelledby="mc-import-revert-title" className="max-w-prose rounded-xl border border-border bg-surface-1 p-4" data-testid="memorecards-revert-note">
        <h2 id="mc-import-revert-title" className="text-base font-semibold">
          {t("memorecardsImport.historyRevertTitle")}
        </h2>
        <p className="mt-1 text-sm">{t("memorecardsImport.historyRevertNote")}</p>
      </section>
      <ul className="divide-y divide-border rounded-xl border border-border">
        {themes.map((th) => (
          <li key={th.topicId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
            <span className="min-w-0 flex-1 break-words">
              <span className="font-medium">{th.title}</span>
              <span className="block text-xs text-muted-foreground">
                {t("memorecardsImport.historyCounts", { kept: th.kept, added: th.added, removed: th.removed })}
                {" · "}
                {th.hasDraft ? t("memorecardsImport.historyDraftOpen") : t("memorecardsImport.historyDraftClosed")}
              </span>
            </span>
            <Link
              href={`/admin/memorecards/${th.topicId}#mc-history-title`}
              aria-label={t("memorecardsImport.historyThemeHistoryAria", { theme: th.title })}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-3.5 text-sm font-medium hover:bg-accent"
            >
              {t("memorecardsImport.historyThemeHistory")}
            </Link>
            <Link
              href={`/admin/memorecards/${th.topicId}`}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-3.5 text-sm font-medium hover:bg-accent"
            >
              {t("memorecardsImport.openEditor")}
            </Link>
          </li>
        ))}
      </ul>
      {imp.skipped > 0 && <p className="text-sm text-muted-foreground">{t("memorecardsImport.historySkipped", { count: imp.skipped })}</p>}
    </div>
  );
}
