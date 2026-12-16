"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { saveFinanceSetting } from "@/actions/financeiro";
import { formatDateTimeBR } from "@/lib/br-date";
import { formatCents, isDateKey } from "@/lib/financeiro/rules";
import type { SettingView } from "@/lib/financeiro/view-types";
import { centsToInput, fmtDate, fmtPercent, parsePercent, parseSignedBRLToCents } from "../_components/format";
import { BTN_PRIMARY, ErrorAlert, FIELD, FormField, Spinner, errorText } from "../_components/ui";
import { CompetenceRuleCard } from "./competence-rule-card";

type Kind = "date" | "balance" | "percent";
const DEFS: { key: string; kind: Kind; slug: string }[] = [
  { key: "data_abertura_empresa", kind: "date", slug: "openingDate" },
  { key: "saldo_inicial", kind: "balance", slug: "initialBalance" },
  { key: "percentual_provisao_tributos", kind: "percent", slug: "taxProvision" },
];

type Balance = { date: string; cents: number };

function readBalance(v: unknown): Balance | null {
  const o = v as { date?: unknown; cents?: unknown } | null;
  return o && isDateKey(o.date) && Number.isInteger(o.cents) ? { date: o.date as string, cents: o.cents as number } : null;
}
function readPercent(v: unknown): number | null {
  return typeof v === "number" && v >= 0 && v <= 100 ? v : null;
}
const readDate = (v: unknown): string | null => (isDateKey(v) ? v : null);

function SettingCard({ def, setting }: { def: (typeof DEFS)[number]; setting: SettingView | undefined }) {
  const { t } = useTranslation();
  const router = useRouter();

  const current = setting
    ? def.kind === "date"
      ? readDate(setting.value)
      : def.kind === "balance"
        ? readBalance(setting.value)
        : readPercent(setting.value)
    : null;
  const pending = current == null;

  const [date, setDate] = useState(def.kind === "date" ? ((current as string | null) ?? "") : def.kind === "balance" ? ((current as Balance | null)?.date ?? "") : "");
  const [amount, setAmount] = useState(def.kind === "balance" && current ? centsToInput((current as Balance).cents) : "");
  const [percent, setPercent] = useState(def.kind === "percent" && current != null ? String(current).replace(".", ",") : "");
  const [note, setNote] = useState(setting?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valueText = pending
    ? null
    : def.kind === "date"
      ? fmtDate(current as string)
      : def.kind === "balance"
        ? t("financeiro.settings.balanceValue", { amount: formatCents((current as Balance).cents), date: fmtDate((current as Balance).date) })
        : fmtPercent(current as number);

  async function save() {
    let value: unknown;
    if (def.kind === "date") {
      if (!isDateKey(date)) return setError(errorText(t, "date_invalid"));
      value = date;
    } else if (def.kind === "balance") {
      const cents = parseSignedBRLToCents(amount);
      if (!isDateKey(date)) return setError(errorText(t, "date_invalid"));
      if (cents == null) return setError(errorText(t, "amount_invalid"));
      value = { date, cents };
    } else {
      const n = parsePercent(percent);
      if (n == null || n < 0 || n > 100) return setError(errorText(t, "setting_invalid"));
      value = n;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await saveFinanceSetting(def.key, value, note.trim() || null);
      if (!res.ok) return setError(errorText(t, res.error));
      toast.success(t("financeiro.settings.saved"));
      router.refresh();
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={`fin-set-${def.slug}`} className="space-y-4 rounded-xl border border-border bg-surface-1 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={`fin-set-${def.slug}`} className="text-base font-semibold text-foreground">
            {t(`financeiro.settings.${def.slug}.title`)}
          </h2>
          <p className="text-sm text-muted-foreground">{t(`financeiro.settings.${def.slug}.hint`)}</p>
        </div>
        {pending ? (
          <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900 dark:bg-amber-900/30 dark:text-amber-300">{t("financeiro.settings.pending")}</span>
        ) : (
          <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-300">{valueText}</span>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        {setting ? t("financeiro.settings.lastChange", { name: setting.updatedByName, date: formatDateTimeBR(setting.updatedAt) }) : t("financeiro.settings.neverSet")}
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        {(def.kind === "date" || def.kind === "balance") && (
          <FormField label={def.kind === "date" ? t("financeiro.settings.openingDate.label") : t("financeiro.settings.initialBalance.dateLabel")} required>
            <input type="date" className={FIELD} value={date} onChange={(e) => setDate(e.target.value)} disabled={busy} />
          </FormField>
        )}
        {def.kind === "balance" && (
          <FormField label={t("financeiro.settings.initialBalance.amountLabel")} required hint={t("financeiro.settings.initialBalance.amountHint")}>
            <input className={FIELD} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" disabled={busy} />
          </FormField>
        )}
        {def.kind === "percent" && (
          <FormField label={t("financeiro.settings.taxProvision.label")} required hint={t("financeiro.settings.taxProvision.labelHint")}>
            <input className={FIELD} inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value)} placeholder="0,00" disabled={busy} />
          </FormField>
        )}
        <FormField label={t("financeiro.settings.noteLabel")} className={def.kind === "balance" ? "sm:col-span-2" : undefined}>
          <input className={FIELD} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} disabled={busy} />
        </FormField>
      </div>

      {error && <ErrorAlert>{error}</ErrorAlert>}
      <button type="button" className={BTN_PRIMARY} onClick={save} disabled={busy}>
        {busy && <Spinner />}
        {t("common.save")}
      </button>
    </section>
  );
}

export function ConfiguracoesClient({ settings }: { settings: SettingView[] }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-6">
      <p className="max-w-3xl text-sm text-muted-foreground">{t("financeiro.settings.intro")}</p>
      <div className="grid gap-4 xl:grid-cols-2">
        {DEFS.map((def) => (
          <SettingCard key={def.key} def={def} setting={settings.find((s) => s.key === def.key)} />
        ))}
        <CompetenceRuleCard setting={settings.find((s) => s.key === "regra_competencia")} />
      </div>
    </div>
  );
}
