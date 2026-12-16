"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { applyCompetenceSuggestion, setRevenueAvailableDate, setRevenueCompetence } from "@/actions/financeiro-receitas";
import { isDateKey, isMonthKey } from "@/lib/financeiro/rules";
import type { CompetenceRule, SaleView } from "@/lib/financeiro/view-types-etapa23";
import { saleSummary } from "../_components/sale-picker";
import { fmtMonth } from "../_components/format";
import { BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, ErrorAlert, FIELD, FormField, ModalShell, Spinner, errorText } from "../_components/ui";

// The three small forms of the Receitas screen: the fiscal competence of one sale (typed in, always with a reason),
// the date PagBank made the money available, and the bulk application of the competence rule once it is recorded.

const APPLY_BATCH = 100;

export function CompetenceDialog({ sale, onClose, onDone }: { sale: SaleView; onClose: () => void; onDone: (cleared: boolean) => void }) {
  const { t } = useTranslation();
  const [month, setMonth] = useState(sale.competenceMonth ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<"save" | "clear" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reasonOk = reason.trim().length >= 3;

  async function run(clear: boolean) {
    if (!clear && !isMonthKey(month)) return setError(errorText(t, "competence_invalid"));
    if (!reasonOk) return setError(errorText(t, "reason_required"));
    setBusy(clear ? "clear" : "save");
    setError(null);
    try {
      const res = await setRevenueCompetence(sale.key, clear ? null : month, reason.trim());
      if (!res.ok) return setError(errorText(t, res.error));
      onDone(clear);
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <ModalShell
      title={t("financeiro.revenue.competenceDialog.title")}
      subtitle={saleSummary(t, sale)}
      onClose={onClose}
      busy={busy !== null}
      size="md"
      footer={
        <>
          <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busy !== null}>
            {t("common.cancel")}
          </button>
          {sale.competenceMonth && (
            <button type="button" className={BTN_DANGER} onClick={() => run(true)} disabled={busy !== null || !reasonOk}>
              {busy === "clear" && <Spinner />}
              {t("financeiro.revenue.competenceDialog.clear")}
            </button>
          )}
          <button type="button" className={BTN_PRIMARY} onClick={() => run(false)} disabled={busy !== null || !month || !reasonOk}>
            {busy === "save" && <Spinner />}
            {t("common.save")}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">{t("financeiro.revenue.competenceDialog.hint")}</p>
      {sale.competenceMonth && (
        <p className="text-sm text-foreground">
          {t("financeiro.revenue.competenceDialog.current", { month: fmtMonth(sale.competenceMonth) })}
          {sale.competenceReason ? ` — ${sale.competenceReason}` : ""}
        </p>
      )}
      <FormField label={t("financeiro.revenue.competenceDialog.month")} required>
        <input type="month" className={FIELD} value={month} onChange={(e) => setMonth(e.target.value)} disabled={busy !== null} />
      </FormField>
      <FormField label={t("financeiro.revenue.competenceDialog.reason")} required hint={t("financeiro.revenue.competenceDialog.reasonHint")}>
        <textarea
          className={`${FIELD} min-h-24`}
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t("financeiro.revenue.competenceDialog.reasonPlaceholder")}
          disabled={busy !== null}
        />
      </FormField>
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}

export function AvailabilityDialog({ sale, onClose, onDone }: { sale: SaleView; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const [date, setDate] = useState(sale.availableDate ?? "");
  const [busy, setBusy] = useState<"save" | "clear" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(clear: boolean) {
    if (!clear && !isDateKey(date)) return setError(errorText(t, "date_invalid"));
    setBusy(clear ? "clear" : "save");
    setError(null);
    try {
      const res = await setRevenueAvailableDate(sale.key, clear ? null : date);
      if (!res.ok) return setError(errorText(t, res.error));
      onDone();
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <ModalShell
      title={t("financeiro.revenue.availabilityDialog.title")}
      subtitle={saleSummary(t, sale)}
      onClose={onClose}
      busy={busy !== null}
      size="md"
      footer={
        <>
          <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busy !== null}>
            {t("common.cancel")}
          </button>
          {sale.availableDate && (
            <button type="button" className={BTN_SECONDARY} onClick={() => run(true)} disabled={busy !== null}>
              {busy === "clear" && <Spinner />}
              {t("financeiro.revenue.availabilityDialog.clear")}
            </button>
          )}
          <button type="button" className={BTN_PRIMARY} onClick={() => run(false)} disabled={busy !== null || !date}>
            {busy === "save" && <Spinner />}
            {t("common.save")}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">{t("financeiro.revenue.availabilityDialog.hint")}</p>
      <FormField label={t("financeiro.revenue.availabilityDialog.date")} required>
        <input type="date" className={FIELD} value={date} onChange={(e) => setDate(e.target.value)} disabled={busy !== null} />
      </FormField>
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}

export function ApplyRuleDialog({
  rule,
  keys,
  onClose,
  onDone,
}: {
  rule: CompetenceRule;
  keys: string[];
  onClose: () => void;
  onDone: (result: { applied: number; skipped: number }) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    let applied = 0;
    let skipped = 0;
    try {
      // In batches: the server filters by the whole list of keys, so a very long selection is sent in pieces.
      for (let i = 0; i < keys.length; i += APPLY_BATCH) {
        const res = await applyCompetenceSuggestion(keys.slice(i, i + APPLY_BATCH));
        if (!res.ok) {
          // What earlier batches already applied stays applied (and is in the history): say so.
          setError(applied > 0 ? `${errorText(t, res.error)} ${t("financeiro.revenue.applyDialog.partial", { applied })}` : errorText(t, res.error));
          return;
        }
        applied += res.applied;
        skipped += res.skipped;
      }
      onDone({ applied, skipped });
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell
      title={t("financeiro.revenue.applyDialog.title")}
      subtitle={t(`financeiro.competenceRule.option.${rule}`)}
      onClose={onClose}
      busy={busy}
      size="md"
      footer={
        <>
          <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </button>
          <button type="button" className={BTN_PRIMARY} onClick={run} disabled={busy}>
            {busy && <Spinner />}
            {t("financeiro.revenue.applyDialog.confirm", { count: keys.length })}
          </button>
        </>
      }
    >
      <p className="text-sm text-foreground">{t("financeiro.revenue.applyDialog.body", { count: keys.length })}</p>
      <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        <li>{t("financeiro.revenue.applyDialog.keepSet")}</li>
        <li>{t(`financeiro.revenue.applyDialog.source.${rule}`)}</li>
        <li>{t("financeiro.revenue.applyDialog.reasonKept")}</li>
      </ul>
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}
