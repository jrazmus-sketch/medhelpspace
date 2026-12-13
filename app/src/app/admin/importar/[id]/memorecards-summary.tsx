"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";

export type MemorecardsImportTheme = { topicId: number; title: string; folder: string; kept: number; added: number; removed: number; hasDraft: boolean };

/**
 * Importação I6 (Karina 2026-12-13): a MemoreCards import in the history. Its drafts live in each theme's own editor
 * (publish, discard, preview, version history and restoration), so this page only lists them with links.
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
        ← {t("memorecardsAdmin.import.historyBack")}
      </Link>
      <div>
        <h1 className="break-words text-2xl font-bold">{t("memorecardsAdmin.import.historyTitle", { id: imp.id })}</h1>
        <p className="mt-1 break-words text-sm text-muted-foreground">
          {imp.fileName} · {new Date(imp.createdAt).toLocaleString(i18n.language === "en" ? "en-US" : "pt-BR")}
        </p>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">{t("memorecardsAdmin.import.historyIntro")}</p>
      </div>
      <ul className="divide-y divide-border rounded-xl border border-border">
        {themes.map((th) => (
          <li key={th.topicId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
            <span className="min-w-0 flex-1 break-words">
              <span className="font-medium">{th.title}</span>
              <span className="block text-xs text-muted-foreground">
                {t("memorecardsAdmin.import.historyCounts", { kept: th.kept, added: th.added, removed: th.removed })}
                {" · "}
                {th.hasDraft ? t("memorecardsAdmin.import.historyDraftOpen") : t("memorecardsAdmin.import.historyDraftClosed")}
              </span>
            </span>
            <Link
              href={`/admin/memorecards/${th.topicId}`}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-3.5 text-sm font-medium hover:bg-accent"
            >
              {t("memorecardsAdmin.import.openEditor")}
            </Link>
          </li>
        ))}
      </ul>
      {imp.skipped > 0 && <p className="text-sm text-muted-foreground">{t("memorecardsAdmin.import.historySkipped", { count: imp.skipped })}</p>}
    </div>
  );
}
