"use client";

import Link from "next/link";
import type { MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * "Editar | Histórico de versões" — the two sections of the Editor completo of a draft page (Etapa 6). The editor
 * passes `onHistoryClick` to save its pending changes before it leaves; the history page is plain links.
 */
export function EditorTabs({
  pageId,
  active,
  onHistoryClick,
}: {
  pageId: number;
  active: "edit" | "history";
  onHistoryClick?: (e: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const { t } = useTranslation();
  const base = "inline-flex min-h-11 items-center border-b-2 px-4 text-sm font-medium transition-colors";
  return (
    <nav aria-label={t("pageEdit.history.tabsLabel")} className="flex gap-1 border-b border-border">
      {active === "edit" ? (
        <span aria-current="page" className={cn(base, "border-brand text-brand-text")}>
          {t("pageEdit.history.tabEdit")}
        </span>
      ) : (
        <Link href={`/admin/pages/${pageId}/edit`} className={cn(base, "border-transparent text-muted-foreground hover:text-foreground")}>
          {t("pageEdit.history.tabEdit")}
        </Link>
      )}
      {active === "history" ? (
        <span aria-current="page" className={cn(base, "border-brand text-brand-text")}>
          {t("pageEdit.history.tabHistory")}
        </span>
      ) : (
        <Link
          href={`/admin/pages/${pageId}/historico`}
          onClick={onHistoryClick}
          className={cn(base, "border-transparent text-muted-foreground hover:text-foreground")}
        >
          {t("pageEdit.history.tabHistory")}
        </Link>
      )}
    </nav>
  );
}
