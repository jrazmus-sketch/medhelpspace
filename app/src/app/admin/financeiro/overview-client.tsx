"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { formatDateTimeBR } from "@/lib/br-date";
import { formatCents } from "@/lib/financeiro/rules";
import type { Agg, BackupView, ExpenseMetrics } from "@/lib/financeiro/queries";
import type { DashboardView } from "@/lib/financeiro/queries-etapa5";
import { DashboardPanel } from "./dashboard-panel";
import { EM_DASH } from "./_components/format";
import { WarningNote } from "./_components/ui";

type Tone = "neutral" | "danger" | "attention";

function StatCard({
  title,
  hint,
  agg,
  href,
  tone = "neutral",
  showAmount = true,
}: {
  title: string;
  hint?: string;
  /** null = could not be computed: shown as "—" with the reason, never as zero. */
  agg: Agg | null;
  href: string;
  tone?: Tone;
  showAmount?: boolean;
}) {
  const { t } = useTranslation();
  const hot = agg != null && agg.count > 0 && tone !== "neutral";
  const border = hot ? (tone === "danger" ? "border-destructive/50" : "border-amber-500/50") : "border-border";
  return (
    <Link
      href={href}
      className={`group flex min-h-11 flex-col justify-between gap-3 rounded-xl border ${border} bg-surface-1 p-4 transition-colors hover:bg-accent`}
    >
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div>
        <p className={`text-3xl font-semibold ${hot && tone === "danger" ? "text-destructive" : "text-foreground"}`}>
          {agg ? agg.count : EM_DASH}
        </p>
        {agg ? (
          showAmount && <p className="text-sm text-muted-foreground">{agg.count > 0 ? formatCents(agg.cents) : t("financeiro.overview.nothingPending")}</p>
        ) : (
          <p className="text-xs text-muted-foreground">{t("financeiro.overview.unavailable")}</p>
        )}
      </div>
      <span className="inline-flex items-center gap-1 text-xs font-medium text-brand-text group-hover:underline">
        {t("financeiro.overview.openList")}
        <ArrowRight className="h-3 w-3" />
      </span>
    </Link>
  );
}

function BackupCard({ backup }: { backup: BackupView | null }) {
  const { t } = useTranslation();
  if (!backup) {
    return (
      <div className="rounded-xl border border-border bg-surface-1 p-4">
        <p className="text-sm font-medium text-foreground">{t("financeiro.overview.backup.title")}</p>
        <p className="mt-2 text-3xl font-semibold text-foreground">{EM_DASH}</p>
        <p className="text-xs text-muted-foreground">{t("financeiro.overview.unavailable")}</p>
      </div>
    );
  }
  const { warning } = backup;
  const statusLabel = backup.lastStatus ? t(`financeiro.overview.backup.status.${backup.lastStatus}`) : t("financeiro.overview.backup.never");
  return (
    <div className={`space-y-3 rounded-xl border bg-surface-1 p-4 ${warning ? "border-amber-500/60" : "border-border"}`}>
      <div>
        <p className="text-sm font-medium text-foreground">{t("financeiro.overview.backup.title")}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{t("financeiro.overview.backup.hint")}</p>
      </div>

      {warning && (
        <WarningNote>
          <p className="font-medium">
            {warning === "erro" && t("financeiro.overview.backup.warnErro")}
            {warning === "parcial" && t("financeiro.overview.backup.warnParcial", { failed: backup.lastFailed ?? 0 })}
            {warning === "stale" && t("financeiro.overview.backup.warnStale", { pending: backup.pending, hours: 36 })}
            {warning === "never" && t("financeiro.overview.backup.warnNever", { pending: backup.pending })}
          </p>
          {backup.firstError === "backup_not_configured" ? (
            <p className="mt-1 text-xs">{t("financeiro.overview.backup.notConfigured")}</p>
          ) : (
            backup.firstError && warning !== "stale" && warning !== "never" && <p className="mt-1 break-words text-xs">{backup.firstError}</p>
          )}
        </WarningNote>
      )}

      <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">{t("financeiro.overview.backup.lastRun")}</dt>
          <dd className="font-medium text-foreground">
            {backup.lastStartedAt ? `${formatDateTimeBR(backup.lastStartedAt)} · ${statusLabel}` : statusLabel}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("financeiro.overview.backup.lastOk")}</dt>
          <dd className="font-medium text-foreground">{backup.lastOkAt ? formatDateTimeBR(backup.lastOkAt) : EM_DASH}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("financeiro.overview.backup.pendingFiles")}</dt>
          <dd className="font-medium text-foreground">{backup.pending}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("financeiro.overview.backup.lastResult")}</dt>
          <dd className="font-medium text-foreground">
            {backup.lastStartedAt && backup.lastStatus !== "em_andamento"
              ? t("financeiro.overview.backup.copiedFailed", { copied: backup.lastCopied ?? 0, failed: backup.lastFailed ?? 0 })
              : EM_DASH}
          </dd>
        </div>
      </dl>
      {!warning && backup.pending === 0 && backup.lastStatus === null && (
        <p className="text-xs text-muted-foreground">{t("financeiro.overview.backup.nothingToCopy")}</p>
      )}
    </div>
  );
}

export interface DashboardProps {
  d: DashboardView | null;
  kind: "mes" | "ano";
  refKey: string;
  years: string[];
  currentMonth: string;
}

export function OverviewClient({ metrics, backup, dashboard }: { metrics: ExpenseMetrics | null; backup: BackupView | null; dashboard: DashboardProps }) {
  const { t } = useTranslation();
  const base = "/admin/financeiro";
  return (
    <div className="space-y-8">
      {dashboard.d ? (
        <DashboardPanel d={dashboard.d} kind={dashboard.kind} refKey={dashboard.refKey} years={dashboard.years} currentMonth={dashboard.currentMonth} />
      ) : (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          {t("financeiro.dashboard.loadError")}
        </p>
      )}

      {!metrics && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          {t("financeiro.overview.metricsError")}
        </p>
      )}

      <section aria-labelledby="fin-ov-expenses" className="space-y-3">
        <h2 id="fin-ov-expenses" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          {t("financeiro.overview.sectionExpenses")}
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            title={t("financeiro.overview.overdue")}
            agg={metrics?.overdue ?? null}
            href={`${base}/despesas?aba=a-pagar&situacao=vencida`}
            tone="danger"
          />
          <StatCard
            title={t("financeiro.overview.due7")}
            agg={metrics?.due7 ?? null}
            href={`${base}/despesas?aba=a-pagar&situacao=vence_7_dias`}
            tone="attention"
          />
          <StatCard
            title={t("financeiro.overview.forecasts")}
            hint={t("financeiro.overview.forecastsHint")}
            agg={metrics?.forecasts ?? null}
            href={`${base}/despesas?aba=previstas`}
          />
          <StatCard
            title={t("financeiro.overview.docsPending")}
            hint={t("financeiro.overview.docsPendingHint")}
            agg={metrics?.docsPending ?? null}
            href={`${base}/documentos#pendentes`}
            tone="attention"
            showAmount={false}
          />
        </div>
      </section>

      <section aria-labelledby="fin-ov-partner" className="space-y-3">
        <h2 id="fin-ov-partner" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          {t("financeiro.overview.sectionPartner")}
        </h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard
            title={t("financeiro.partnerState.aguardando_documentacao")}
            agg={metrics?.partnerAwaitingDocs ?? null}
            href={`${base}/socia#aguardando_documentacao`}
            tone="attention"
          />
          <StatCard
            title={t("financeiro.partnerState.aguardando_confirmacao")}
            agg={metrics?.partnerAwaitingConfirmation ?? null}
            href={`${base}/socia#aguardando_confirmacao`}
          />
          <StatCard
            title={t("financeiro.partnerState.reembolsavel")}
            agg={metrics?.partnerReimbursable ?? null}
            href={`${base}/socia#reembolsavel`}
          />
        </div>
      </section>

      <section aria-labelledby="fin-ov-backup" className="space-y-3">
        <h2 id="fin-ov-backup" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          {t("financeiro.overview.sectionBackup")}
        </h2>
        <BackupCard backup={backup} />
      </section>
    </div>
  );
}
