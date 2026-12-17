"use client";

import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { formatCents } from "@/lib/financeiro/rules";
import type { Indicator, Reason } from "@/lib/financeiro/etapa5-types";
import { EM_DASH } from "./format";
import { ToneBadge } from "./ui";

// One indicator of the panel (plan v3 item 15). "incompleto": the value shown leaves something out, named below it;
// "pendente": it cannot be computed yet — shown as "—" with the reason, never as zero.

export function ReasonList({ reasons }: { reasons: Reason[] }) {
  const { t } = useTranslation();
  if (!reasons.length) return null;
  return (
    <ul className="space-y-0.5 text-xs text-muted-foreground">
      {reasons.map((r) => (
        <li key={r.code}>{t(`financeiro.reason.${r.code}`, { count: r.count ?? 1, defaultValue: r.code })}</li>
      ))}
    </ul>
  );
}

export function IndicatorCard({ ind }: { ind: Indicator }) {
  const { t } = useTranslation();
  const value = ind.key === "documentosPendentes" ? String(ind.count ?? 0) : ind.cents === null ? EM_DASH : formatCents(ind.cents);
  return (
    <div className={`flex flex-col gap-2 rounded-xl border bg-surface-1 p-4 ${ind.state === "ok" ? "border-border" : "border-amber-500/50"}`}>
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-sm font-medium text-foreground">{t(`financeiro.indicators.${ind.key}.title`)}</p>
        {ind.state !== "ok" && <ToneBadge tone={ind.state === "pendente" ? "dashed" : "attention"}>{t(`financeiro.indicators.state.${ind.state}`)}</ToneBadge>}
      </div>
      <p className={`text-2xl font-semibold ${ind.cents !== null && ind.cents < 0 ? "text-destructive" : "text-foreground"}`}>{value}</p>
      <p className="text-xs text-muted-foreground">{t(`financeiro.indicators.${ind.key}.hint`)}</p>
      <ReasonList reasons={ind.reasons} />
    </div>
  );
}
