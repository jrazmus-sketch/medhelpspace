"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { History } from "lucide-react";
import { HISTORY_LIMIT, buildQuery, type HistoryEntry, type VinculoFilters } from "@/lib/vinculos-materiais";

/** The history of the links and the exceptions: append-only in the database, newest first, in Brasília time. */
export function HistoricoVinculos({ entries, filters, materialTitle }: { entries: HistoryEntry[]; filters: VinculoFilters; materialTitle: string | null }) {
  const { t, i18n } = useTranslation();
  const when = new Intl.DateTimeFormat(i18n.language === "en" ? "en-GB" : "pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <section id="historico" className="scroll-mt-20 space-y-3" aria-labelledby="historico-title">
      <h2 id="historico-title" className="flex items-center gap-2 text-lg font-semibold">
        <History className="h-5 w-5" aria-hidden="true" />
        {t("vinculos.history.title")}
      </h2>
      <p className="text-sm text-muted-foreground">{t("vinculos.history.intro", { count: HISTORY_LIMIT })}</p>

      {filters.historico && (
        <p className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 p-2 text-sm">
          <span className="min-w-0 break-words">{t("vinculos.history.filteredFor", { material: materialTitle ?? `#${filters.historico.materialId}` })}</span>
          <Link
            href={`/admin/vinculos${buildQuery(filters, { historico: null })}#historico`}
            className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 font-medium hover:bg-accent"
          >
            {t("vinculos.history.showAll")}
          </Link>
        </p>
      )}

      {entries.length === 0 ? (
        <p className="rounded-xl border border-border p-4 text-sm text-muted-foreground">{t("vinculos.history.empty")}</p>
      ) : (
        <ol className="divide-y divide-border overflow-hidden rounded-xl border border-border">
          <li className="hidden grid-cols-[9rem_9rem_minmax(0,1.3fr)_minmax(0,1.3fr)_minmax(0,1.6fr)] gap-3 bg-muted/50 px-3 py-2 text-xs font-semibold text-muted-foreground lg:grid" aria-hidden="true">
            <span>{t("vinculos.history.when")}</span>
            <span>{t("vinculos.history.who")}</span>
            <span>{t("vinculos.history.action")}</span>
            <span>{t("vinculos.history.material")}</span>
            <span>{t("vinculos.history.details")}</span>
          </li>
          {entries.map((h) => {
            const isException = h.action.startsWith("excecao_");
            return (
              <li key={h.id} className="grid grid-cols-1 gap-1.5 p-3 text-sm lg:grid-cols-[9rem_9rem_minmax(0,1.3fr)_minmax(0,1.3fr)_minmax(0,1.6fr)] lg:gap-3">
                <p className="text-muted-foreground">
                  <time dateTime={h.at}>{when.format(new Date(h.at))}</time>
                </p>
                <p className="min-w-0 break-words">
                  <span className="font-medium">{h.actorName ?? t("vinculos.history.unknownActor")}</span>
                  <span className="block text-xs text-muted-foreground">{t(`vinculos.history.sources.${h.source}`, { defaultValue: h.source })}</span>
                </p>
                <p className="min-w-0 break-words font-medium">{t(`vinculos.history.actions.${h.action}`, { defaultValue: h.action })}</p>
                <p className="min-w-0 break-words">
                  <span className="block">{h.materialTitle ?? (h.materialId != null ? `#${h.materialId}` : "—")}</span>
                  <span className="block text-xs text-muted-foreground">{t(`vinculos.resources.${h.resourceType}`, { defaultValue: h.resourceType })}</span>
                </p>
                <div className="min-w-0 space-y-0.5 break-words">
                  {!isException && h.fromTopicLabel && h.topicLabel && <p>{t("vinculos.history.moved", { from: h.fromTopicLabel, to: h.topicLabel })}</p>}
                  {!isException && !h.fromTopicLabel && h.topicLabel && <p>{t("vinculos.history.topic", { topic: h.topicLabel })}</p>}
                  {isException && h.exceptionBefore && h.exceptionAfter && h.exceptionBefore.status !== h.exceptionAfter.status && (
                    <p>{t("vinculos.history.statusChanged", { from: t(`vinculos.status.${h.exceptionBefore.status}`), to: t(`vinculos.status.${h.exceptionAfter.status}`) })}</p>
                  )}
                  {isException && (h.exceptionAfter ?? h.exceptionBefore) && (
                    <p>
                      {t("vinculos.history.exceptionLine", {
                        status: t(`vinculos.status.${(h.exceptionAfter ?? h.exceptionBefore)!.status}`),
                        justification: (h.exceptionAfter ?? h.exceptionBefore)!.justification,
                      })}
                    </p>
                  )}
                  {h.reason && <p className="text-muted-foreground">{t("vinculos.history.reason", { reason: h.reason })}</p>}
                  {h.target && (
                    <Link
                      href={`/admin/vinculos${buildQuery(filters, { historico: h.target, pg: 1 })}#historico`}
                      className="inline-flex min-h-11 items-center text-brand-text underline-offset-2 hover:underline"
                    >
                      {t("vinculos.list.history")}
                    </Link>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
