"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { fmtDate } from "./recursos-ui";

export type MemorecardsHistoryRow = { id: number; createdAt: string; fileName: string; themes: number };

/**
 * Importação I6 (Karina 2026-12-14): the MemoreCards imports in the history. Each row says, in one short line, that its
 * reversal is done per theme through the theme's own version history (restoring creates a draft), and opens the
 * import's page, which says it in full and links to each theme's history.
 */
export function MemorecardsHistoryList({ rows }: { rows: MemorecardsHistoryRow[] }) {
  const { t } = useTranslation();
  return (
    <section className="space-y-2" data-testid="memorecards-history">
      <h2 className="text-lg font-semibold">{t("importacao.history.title")}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("importacao.history.empty")}</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={`/admin/importar/${r.id}`} className="flex min-h-11 flex-col gap-1 px-4 py-2 text-sm hover:bg-accent">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium">#{r.id}</span>
                  <span className="min-w-0 flex-1 truncate">{r.fileName}</span>
                  <span className="text-muted-foreground">{fmtDate(r.createdAt)}</span>
                  <span className="text-muted-foreground">{t("memorecardsImport.historyThemes", { count: r.themes })}</span>
                </span>
                <span className="text-xs text-muted-foreground">{t("memorecardsImport.historyRevertShort")}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
