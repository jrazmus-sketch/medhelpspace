"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { CheckCircle2, Link2 } from "lucide-react";
import { MaterialStatusBadge } from "@/components/admin/material-status-badge";
import { buildQuery, parseFilters } from "@/lib/vinculos-materiais";
import type { ImportLinkStatus } from "@/lib/vinculos-materiais-server";

const SHOWN = 20;

export function VinculosImportacaoClient({ importId, status }: { importId: number; status: ImportLinkStatus }) {
  const { t } = useTranslation();
  const href = `/admin/vinculos${buildQuery({ ...parseFilters({}), recurso: status.resource, importacao: importId })}`;
  const shown = status.pending.slice(0, SHOWN);
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-3 sm:p-4" aria-labelledby="vinculos-importacao-title">
      <h2 id="vinculos-importacao-title" className="flex items-center gap-2 text-lg font-semibold">
        <Link2 className="h-5 w-5" aria-hidden="true" />
        {t("vinculos.import.title")}
      </h2>
      <p className="text-sm text-muted-foreground">{t("vinculos.import.rule")}</p>

      {status.publishedPages === 0 ? (
        <p className="text-sm">{t("vinculos.import.nonePublished")}</p>
      ) : status.materials === 0 ? (
        <p className="text-sm">{t("vinculos.import.noMaterials")}</p>
      ) : status.pending.length === 0 ? (
        <p className="flex gap-2 rounded-lg border border-green-600/40 bg-green-500/10 p-3 text-sm">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("vinculos.import.allLinked", { count: status.materials })}</span>
        </p>
      ) : (
        <>
          <p className="text-sm font-medium">{t("vinculos.import.pending", { count: status.pending.length, total: status.materials })}</p>
          <ul className="space-y-2">
            {shown.map((r) => (
              <li key={r.key} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                <p className="min-w-0 break-words font-medium">
                  {r.title}
                  {r.container && <span className="block text-xs font-normal text-muted-foreground">{r.container}</span>}
                </p>
                <MaterialStatusBadge status={r.status} />
              </li>
            ))}
          </ul>
          {status.pending.length > shown.length && (
            <p className="text-sm text-muted-foreground">{t("vinculos.import.more", { count: status.pending.length - shown.length })}</p>
          )}
        </>
      )}

      {status.publishedPages > 0 && (
        <Link
          href={href}
          className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium hover:bg-accent"
        >
          {t("vinculos.import.open")}
        </Link>
      )}
    </section>
  );
}
