"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { AlertTriangle, Info } from "lucide-react";
import { formatCents } from "@/lib/financeiro/rules";
import type { DashboardView } from "@/lib/financeiro/queries-etapa5";
import type { IndicatorKey } from "@/lib/financeiro/etapa5-types";
import { EM_DASH, fmtMonth } from "./_components/format";
import { IndicatorCard } from "./_components/indicator-card";
import { FIELD, FormField, LINK_BTN, Segmented, WarningNote } from "./_components/ui";

// Visão geral — painel de indicadores (plan v3 item 15) and cash flow (item 13). Revenue, receipts, the management
// result and the available balance are shown apart; a figure that is incomplete or pending says why.

const GROUPS: { key: string; items: IndicatorKey[] }[] = [
  { key: "revenue", items: ["faturamento", "recebimentos", "aReceber", "taxas", "liquidos"] },
  { key: "costs", items: ["despesas", "impostosProvisionados", "impostosApurados", "impostosPagos"] },
  { key: "result", items: ["resultado", "saldoDisponivel", "saldoSocia", "contasPagar", "documentosPendentes"] },
];

export function DashboardPanel({ d, kind, refKey, years, currentMonth }: { d: DashboardView; kind: "mes" | "ano"; refKey: string; years: string[]; currentMonth: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  const go = (k: "mes" | "ano", ref: string) => router.push(`/admin/financeiro?periodo=${k}&ref=${ref}`);
  const byKey = new Map(d.indicators.map((i) => [i.key, i]));
  const periodLabel = kind === "mes" ? fmtMonth(refKey) : refKey;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <Segmented<"mes" | "ano">
          label={t("financeiro.dashboard.period")}
          value={kind}
          onChange={(k) => go(k, k === "ano" ? refKey.slice(0, 4) : kind === "mes" ? refKey : refKey === currentMonth.slice(0, 4) ? currentMonth : `${refKey}-12`)}
          options={[
            { value: "mes", label: t("financeiro.dashboard.month") },
            { value: "ano", label: t("financeiro.dashboard.year") },
          ]}
        />
        <div className="w-44">
          {kind === "mes" ? (
            <FormField label={t("financeiro.dashboard.month")}>
              <input type="month" className={FIELD} value={refKey} onChange={(e) => /^\d{4}-\d{2}$/.test(e.target.value) && go("mes", e.target.value)} />
            </FormField>
          ) : (
            <FormField label={t("financeiro.dashboard.year")}>
              <select className={FIELD} value={refKey} onChange={(e) => go("ano", e.target.value)}>
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </FormField>
          )}
        </div>
      </div>

      {d.simulatedPagbank && (
        <WarningNote>
          <span className="inline-flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            {t("financeiro.dashboard.simulated")}
          </span>
        </WarningNote>
      )}
      {d.openDivergences > 0 && (
        <p className="text-sm text-foreground">
          {t("financeiro.dashboard.divergences", { count: d.openDivergences })}{" "}
          <Link href="/admin/financeiro/pagbank" className={LINK_BTN}>
            {t("financeiro.dashboard.openPagbank")}
          </Link>
        </p>
      )}

      {GROUPS.map((g) => (
        <section key={g.key} aria-labelledby={`fin-dash-${g.key}`} className="space-y-3">
          <h2 id={`fin-dash-${g.key}`} className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            {t(`financeiro.dashboard.groups.${g.key}`, { period: periodLabel })}
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {g.items.map((k) => {
              const ind = byKey.get(k);
              return ind ? <IndicatorCard key={k} ind={ind} /> : null;
            })}
          </div>
        </section>
      ))}
      <p className="flex items-start gap-2 text-sm text-muted-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        {t("financeiro.dashboard.resultNote")}
      </p>

      <section aria-labelledby="fin-dash-cash" className="space-y-3">
        <h2 id="fin-dash-cash" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          {t("financeiro.dashboard.cashTitle", { year: d.period.to.slice(0, 4) })}
        </h2>
        <p className="text-sm text-muted-foreground">{t("financeiro.dashboard.cashHint")}</p>
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[28rem] text-sm">
            <thead className="bg-surface-1 text-left text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">{t("financeiro.dashboard.cashMonth")}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t("financeiro.dashboard.cashIn")}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t("financeiro.dashboard.cashOut")}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t("financeiro.dashboard.cashNet")}</th>
              </tr>
            </thead>
            <tbody>
              {d.cashFlow.map((c) => (
                <tr key={c.month} className="border-t border-border">
                  <th scope="row" className="px-3 py-2 text-left font-medium text-foreground">{fmtMonth(c.month)}</th>
                  <td className="px-3 py-2 text-right text-foreground">
                    {formatCents(c.inCents)}
                    {c.inIncomplete && <span className="block text-xs text-muted-foreground">{t("financeiro.dashboard.cashIncomplete")}</span>}
                  </td>
                  <td className="px-3 py-2 text-right text-foreground">{formatCents(c.outCents)}</td>
                  <td className={`px-3 py-2 text-right ${c.inCents - c.outCents < 0 ? "text-destructive" : "text-foreground"}`}>{formatCents(c.inCents - c.outCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="fin-dash-proj" className="space-y-3">
        <h2 id="fin-dash-proj" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          {t("financeiro.dashboard.projTitle")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("financeiro.dashboard.projHint")}</p>
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[28rem] text-sm">
            <thead className="bg-surface-1 text-left text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">{t("financeiro.dashboard.cashMonth")}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t("financeiro.dashboard.projPayables")}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t("financeiro.dashboard.projTaxes")}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t("financeiro.dashboard.projReceivables")}</th>
              </tr>
            </thead>
            <tbody>
              {d.projection.map((p) => (
                <tr key={p.month} className="border-t border-border">
                  <th scope="row" className="px-3 py-2 text-left font-medium text-foreground">{fmtMonth(p.month)}</th>
                  <td className="px-3 py-2 text-right text-foreground">{formatCents(p.payablesCents)}</td>
                  <td className="px-3 py-2 text-right text-foreground">{formatCents(p.taxesCents)}</td>
                  <td className="px-3 py-2 text-right text-foreground">
                    {p.receivablesCents === null ? (
                      <>
                        {EM_DASH}
                        <span className="block text-xs text-muted-foreground">{t("financeiro.dashboard.cashIncomplete")}</span>
                      </>
                    ) : (
                      formatCents(p.receivablesCents)
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
