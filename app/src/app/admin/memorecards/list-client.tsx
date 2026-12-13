"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { ChevronRight, Upload } from "lucide-react";
import type { AdminSpecialty } from "@/lib/memorecards-drafts-shared";

/** The Revalida Up structure, specialty by specialty: how many cards each theme has and which have a draft open. */
export function MemorecardsListClient({ specialties }: { specialties: AdminSpecialty[] }) {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold">{t("memorecardsAdmin.title")}</h1>
          <p className="mt-1 max-w-prose text-sm text-muted-foreground">{t("memorecardsAdmin.intro")}</p>
        </div>
        <Link
          href="/admin/memorecards/importar"
          className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border px-3.5 text-sm font-medium transition-colors hover:bg-accent"
        >
          <Upload className="h-4 w-4" aria-hidden /> {t("memorecardsAdmin.import.importLink")}
        </Link>
      </div>

      <div className="space-y-2">
        {specialties.map((s) => {
          const drafts = s.themes.filter((th) => th.hasDraft).length;
          const withCards = s.themes.filter((th) => th.cardCount > 0).length;
          return (
            <details
              key={s.id ?? "none"}
              open={drafts > 0}
              className="group rounded-xl border border-border bg-surface-1"
              data-testid="specialty"
            >
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 px-4 py-2 [&::-webkit-details-marker]:hidden">
                <ChevronRight className="h-4 w-4 shrink-0 transition-transform group-open:rotate-90" aria-hidden />
                <span className="min-w-0 flex-1 break-words font-semibold">{s.name ?? t("memorecardsAdmin.withoutSpecialty")}</span>
                {drafts > 0 && (
                  <span className="shrink-0 rounded-full bg-brand-muted px-2 py-0.5 text-xs font-medium text-brand-text">
                    {t("memorecardsAdmin.draftBadge")} · {drafts}
                  </span>
                )}
                <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                  {t("memorecardsAdmin.specialtySummary", { themes: s.themes.length, withCards })}
                </span>
              </summary>
              <ul className="divide-y divide-border border-t border-border">
                {s.themes.map((th) => (
                  <li key={th.id}>
                    <Link
                      href={`/admin/memorecards/${th.id}`}
                      className="flex min-h-11 items-center gap-3 px-4 py-2 text-sm transition-colors hover:bg-surface-2"
                    >
                      <span className="min-w-0 flex-1 break-words">
                        {th.title}
                        {th.status !== "publish" && (
                          <span className="ml-2 text-xs text-muted-foreground">· {t("memorecardsAdmin.themeNotPublished")}</span>
                        )}
                      </span>
                      {th.hasDraft && (
                        <span className="shrink-0 rounded-full bg-brand-muted px-2 py-0.5 text-xs font-medium text-brand-text">
                          {t("memorecardsAdmin.draftBadge")}
                        </span>
                      )}
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                        {th.cardCount > 0 ? t("memorecardsAdmin.cardCount", { count: th.cardCount }) : t("memorecardsAdmin.noCards")}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          );
        })}
      </div>
    </div>
  );
}
