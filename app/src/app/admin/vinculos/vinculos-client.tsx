"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { AlertTriangle, CheckCircle2, ExternalLink, FileText, History, Info } from "lucide-react";
import { MaterialStatusBadge } from "@/components/admin/material-status-badge";
import {
  RESOURCES,
  buildQuery,
  technicalPendingCount,
  totalOf,
  type HistoryEntry,
  type Resource,
  type ResourceSummary,
  type Status,
  type Summary,
  type VinculoFilters,
  type VinculoRowView,
  type QuestionIndication,
  type TopicIndication,
} from "@/lib/vinculos-materiais";
import { AcaoDialog, type DialogKind, type DialogState } from "./acao-dialog";
import { FiltrosVinculos, type SpecialtyOption, type TopicOption } from "./filtros-vinculos";
import { HistoricoVinculos } from "./historico-vinculos";
import { IndicacoesRevisao } from "./indicacoes-revisao";

const btn = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium transition-colors hover:bg-accent";
const btnDanger = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-destructive/50 px-3 text-sm font-medium text-destructive transition-colors hover:bg-destructive/10";
const COLS = "lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.6fr)_minmax(0,1.3fr)_11rem]";

// ── Summary ──────────────────────────────────────────────────────────────────────────────────────────────────

function CountLine({ href, label, count, tone }: { href: string; label: string; count: number; tone?: "technical" | "plain" }) {
  const hot = tone === "technical" && count > 0;
  return (
    <Link
      href={href}
      className={`flex min-h-11 items-center justify-between gap-3 rounded-lg px-2 text-sm hover:bg-accent ${hot ? "font-semibold" : ""}`}
    >
      <span className="min-w-0 break-words">{label}</span>
      <span className={`shrink-0 tabular-nums ${hot ? "rounded-full bg-amber-500/25 px-2 py-0.5 text-amber-900 dark:text-amber-200" : ""}`}>{count}</span>
    </Link>
  );
}

function ResourceCard({ resource, s, filters }: { resource: Resource; s: ResourceSummary; filters: VinculoFilters }) {
  const { t } = useTranslation();
  const link = (situacao: Status | "todos") => `/admin/vinculos${buildQuery({ ...filters, recurso: resource, situacao, especialidade: null, tema: null, importacao: null, historico: null, pg: 1 })}`;
  const technical = technicalPendingCount(s);
  return (
    <section className="space-y-2 rounded-xl border border-border bg-card p-3" aria-label={t(`vinculos.resources.${resource}`)}>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="min-w-0 break-words font-semibold">{t(`vinculos.resources.${resource}`)}</h3>
        <Link href={link("todos")} className="inline-flex min-h-11 shrink-0 items-center text-sm text-brand-text underline-offset-2 hover:underline">
          {t("vinculos.summary.published", { count: s.published })}
        </Link>
      </div>
      <CountLine href={link("vinculado")} label={t("vinculos.status.vinculado")} count={s.vinculado} />

      <div className={`rounded-lg border p-1 ${technical > 0 ? "border-amber-600/50 bg-amber-500/10" : "border-border"}`}>
        <p className="px-2 pt-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("vinculos.summary.technical")}</p>
        <CountLine href={link("aguardando_vinculacao")} label={t("vinculos.status.aguardando_vinculacao")} count={s.aguardando_vinculacao} tone="technical" />
        <CountLine href={link("vinculo_inconsistente")} label={t("vinculos.status.vinculo_inconsistente")} count={s.inconsistent} tone="technical" />
      </div>

      <div className="rounded-lg border border-border p-1">
        <p className="px-2 pt-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("vinculos.summary.decisions")}</p>
        <CountLine href={link("sem_tema")} label={t("vinculos.status.sem_tema")} count={s.sem_tema} />
        <CountLine href={link("aguardando_decisao")} label={t("vinculos.status.aguardando_decisao")} count={s.aguardando_decisao} />
      </div>

      <CountLine href={link("excecao_intencional")} label={t("vinculos.status.excecao_intencional")} count={s.excecao_intencional} />
    </section>
  );
}

// ── The list ─────────────────────────────────────────────────────────────────────────────────────────────────

function RowCells({ row, filters, onAction }: { row: VinculoRowView; filters: VinculoFilters; onAction: (kind: DialogKind, row: VinculoRowView, topicIndex?: number) => void }) {
  const { t } = useTranslation();
  const history = row.target ? `/admin/vinculos${buildQuery(filters, { historico: row.target, pg: 1 })}#historico` : null;
  const inconsistent = row.direction === "vinculo";
  // link / exception work on the material's target (an AudioCard without a Flashcards group has none); move / remove work on a link
  const canAct = row.target != null;
  return (
    <>
      <div className="min-w-0 space-y-1">
        <p className="break-words font-medium">{row.title}</p>
        <p className="break-words text-sm text-muted-foreground">
          {[t(`vinculos.resources.${row.resourceType}`), row.container, row.specialty].filter(Boolean).join(" · ")}
        </p>
        {row.groupTitle != null && <p className="break-words text-xs text-muted-foreground">{t("vinculos.list.audioFollows", { group: row.groupTitle })}</p>}
        <div className="flex flex-wrap gap-x-3">
          {row.siteHref && (
            <a href={row.siteHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 text-sm text-brand-text underline-offset-2 hover:underline">
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              {t("vinculos.list.viewSite")}
            </a>
          )}
          {inconsistent && row.adminHref && (
            <Link href={row.adminHref} prefetch={false} className="inline-flex min-h-11 items-center gap-1 text-sm text-brand-text underline-offset-2 hover:underline">
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              {t("vinculos.list.openPage")}
            </Link>
          )}
          {history && (
            <Link href={history} className="inline-flex min-h-11 items-center gap-1 text-sm text-brand-text underline-offset-2 hover:underline">
              <History className="h-3.5 w-3.5" aria-hidden="true" />
              {t("vinculos.list.history")}
            </Link>
          )}
        </div>
      </div>

      <div className="min-w-0 space-y-1.5">
        <p className="text-xs font-semibold text-muted-foreground lg:hidden">{t("vinculos.list.situation")}</p>
        <MaterialStatusBadge status={row.status} />
        {row.issue && <p className="break-words text-sm">{t(`vinculos.issue.${row.issue}`)}</p>}
        {row.exception && row.status !== "vinculado" && (
          <p className="break-words text-sm">
            <span className="font-medium">{t("vinculos.list.justification")}: </span>
            {row.exception.justification}
          </p>
        )}
        {row.exception && row.status === "vinculado" && (
          <p className="break-words text-sm text-muted-foreground">{t("vinculos.list.staleException", { justification: row.exception.justification })}</p>
        )}
        {row.resourceType === "audiocard" && !canAct && <p className="text-sm text-muted-foreground">{t("vinculos.list.noGroup")}</p>}
      </div>

      <div className="min-w-0 space-y-1">
        <p className="text-xs font-semibold text-muted-foreground lg:hidden">{t("vinculos.list.topics")}</p>
        {row.topics.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("vinculos.list.noTopics")}</p>
        ) : (
          <ul className="space-y-1.5">
            {row.topics.map((tp, i) => (
              <li key={tp.linkId} className="min-w-0 break-words text-sm">
                <span className="font-medium">{tp.label}</span>
                <span className="flex flex-wrap gap-x-3">
                  {!inconsistent && (
                    <button type="button" className="inline-flex min-h-11 items-center text-brand-text underline-offset-2 hover:underline" onClick={() => onAction("move", row, i)}>
                      {t("vinculos.actions.move")}
                    </button>
                  )}
                  <button type="button" className="inline-flex min-h-11 items-center text-destructive underline-offset-2 hover:underline" onClick={() => onAction("remove", row, i)}>
                    {t("vinculos.actions.remove")}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-2">
        {canAct && !inconsistent && (
          <button type="button" className={btn} onClick={() => onAction("link", row)}>
            {t("vinculos.actions.link")}
          </button>
        )}
        {canAct && !inconsistent && row.exception && (
          <>
            <button type="button" className={btn} onClick={() => onAction("exceptionSet", row)}>
              {t("vinculos.actions.exceptionEdit")}
            </button>
            <button type="button" className={btnDanger} onClick={() => onAction("exceptionClear", row)}>
              {t("vinculos.actions.exceptionClear")}
            </button>
          </>
        )}
        {canAct && !inconsistent && !row.exception && row.status !== "vinculado" && (
          <button type="button" className={btn} onClick={() => onAction("exceptionSet", row)}>
            {t("vinculos.actions.exceptionSet")}
          </button>
        )}
      </div>
    </>
  );
}

// ── The page ─────────────────────────────────────────────────────────────────────────────────────────────────

export function VinculosClient({
  unavailable,
  summary,
  filters,
  rows,
  total,
  pageCount,
  specialties,
  topics,
  history,
  topicIndications,
  questionIndications,
  historyTitle,
}: {
  unavailable: boolean;
  summary: Summary;
  filters: VinculoFilters;
  rows: VinculoRowView[];
  total: number;
  pageCount: number;
  specialties: SpecialtyOption[];
  topics: TopicOption[];
  history: HistoryEntry[];
  topicIndications: TopicIndication[];
  questionIndications: QuestionIndication[];
  historyTitle: string | null;
}) {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const closeDialog = useCallback(() => setDialog(null), []);

  const all = totalOf(summary);
  const technical = technicalPendingCount(all);

  const open = (kind: DialogKind, row: VinculoRowView, topicIndex?: number) =>
    setDialog({ kind, row, topic: topicIndex != null ? (row.topics[topicIndex] ?? null) : null });

  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-12">
      <div className="space-y-2">
        <h1 className="text-2xl font-bold">{t("vinculos.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("vinculos.intro")}</p>
        <p className="text-sm font-medium">{t("vinculos.rule")}</p>
        <p className="flex gap-2 text-sm text-muted-foreground">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("vinculos.audioNote")}</span>
        </p>
      </div>

      {unavailable ? (
        <p role="alert" className="rounded-xl border border-amber-600/50 bg-amber-500/10 p-4 text-sm">{t("vinculos.unavailable")}</p>
      ) : (
        <>
          {technical > 0 ? (
            <p role="status" className="flex gap-2 rounded-xl border border-amber-600/60 bg-amber-500/15 p-4 text-sm font-medium">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <span>{t("vinculos.summary.bannerTechnical", { waiting: all.aguardando_vinculacao, inconsistent: all.inconsistent })}</span>
            </p>
          ) : (
            <p role="status" className="flex gap-2 rounded-xl border border-green-600/40 bg-green-500/10 p-4 text-sm">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <span>{t("vinculos.summary.bannerClear", { published: all.published, linked: all.vinculado })}</span>
            </p>
          )}

          <section className="space-y-3" aria-labelledby="resumo-title">
            <h2 id="resumo-title" className="text-lg font-semibold">{t("vinculos.summary.title")}</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
              {RESOURCES.map((r) => (
                <ResourceCard key={r} resource={r} s={summary[r]} filters={filters} />
              ))}
            </div>
          </section>

          <FiltrosVinculos filters={filters} specialties={specialties} topics={topics} />

          <section className="space-y-3" aria-labelledby="lista-title">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="lista-title" className="text-lg font-semibold">{t("vinculos.list.title")}</h2>
              <p className="text-sm text-muted-foreground">{t("vinculos.list.count", { count: total })}</p>
            </div>

            {rows.length === 0 ? (
              <p className="rounded-xl border border-green-600/40 bg-green-500/10 p-4 text-sm">{t("vinculos.list.empty")}</p>
            ) : (
              <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                <li className={`hidden gap-3 bg-muted/50 px-3 py-2 text-xs font-semibold text-muted-foreground lg:grid ${COLS}`} aria-hidden="true">
                  <span>{t("vinculos.list.material")}</span>
                  <span>{t("vinculos.list.situation")}</span>
                  <span>{t("vinculos.list.topics")}</span>
                  <span>{t("vinculos.list.actions")}</span>
                </li>
                {rows.map((row) => (
                  <li
                    key={row.key}
                    className={`grid grid-cols-1 gap-3 p-3 lg:gap-3 ${COLS} ${row.status === "aguardando_vinculacao" || row.status === "vinculo_inconsistente" ? "bg-amber-500/5" : ""}`}
                  >
                    <RowCells row={row} filters={filters} onAction={open} />
                  </li>
                ))}
              </ul>
            )}

            {pageCount > 1 && (
              <nav className="flex flex-wrap items-center justify-between gap-2" aria-label={t("vinculos.list.pagination")}>
                {filters.pg > 1 ? (
                  <Link className={btn} href={`/admin/vinculos${buildQuery(filters, { pg: filters.pg - 1 })}`}>{t("vinculos.list.previous")}</Link>
                ) : <span />}
                <span className="text-sm text-muted-foreground">{t("vinculos.list.pageOf", { page: filters.pg, count: pageCount })}</span>
                {filters.pg < pageCount ? (
                  <Link className={btn} href={`/admin/vinculos${buildQuery(filters, { pg: filters.pg + 1 })}`}>{t("vinculos.list.next")}</Link>
                ) : <span />}
              </nav>
            )}
          </section>

          <IndicacoesRevisao topics={topicIndications} questions={questionIndications} />

          <HistoricoVinculos entries={history} filters={filters} materialTitle={historyTitle} />
        </>
      )}

      {dialog && <AcaoDialog key={`${dialog.kind}-${dialog.row.key}-${dialog.topic?.linkId ?? ""}`} state={dialog} specialties={specialties} topics={topics} onClose={closeDialog} />}
    </div>
  );
}
