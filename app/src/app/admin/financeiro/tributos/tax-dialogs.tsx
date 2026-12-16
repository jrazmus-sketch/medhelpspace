"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { addTaxPeriod, saveTaxPeriod, saveTaxYear } from "@/actions/financeiro-tributos";
import { todayKeyBR } from "@/lib/br-date";
import { isDateKey, isMonthKey, parseBRLToCents } from "@/lib/financeiro/rules";
import type { TaxPeriodView, TaxYearView } from "@/lib/financeiro/view-types-etapa23";
import { centsToInput, fmtMonth, parseSignedBRLToCents } from "../_components/format";
import { BTN_PRIMARY, BTN_SECONDARY, ErrorAlert, FIELD, FormField, ModalShell, Spinner, errorText } from "../_components/ui";

// The forms of the Tributos screen. Official values come from the PGDAS-D / DAS and are typed in: the platform
// calculates no tax. The checks below mirror the server's (saveTaxPeriod), so a mistake is explained before the trip.

export function PeriodDialog({ period, onClose, onDone }: { period: TaxPeriodView; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const [noMovement, setNoMovement] = useState(period.noMovement);
  const [official, setOfficial] = useState(period.officialAmountCents != null ? centsToInput(period.officialAmountCents) : "");
  const [dueDate, setDueDate] = useState(period.dueDate ?? "");
  const [paidDate, setPaidDate] = useState(period.paidDate ?? "");
  const [paidAmount, setPaidAmount] = useState(period.paidAmountCents != null ? centsToInput(period.paidAmountCents) : "");
  const [retification, setRetification] = useState(period.retificationInProgress);
  const [notes, setNotes] = useState(period.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    // Official amount: empty = still to inform; "no movement" means zero.
    let officialCents: number | null = null;
    if (noMovement) officialCents = 0;
    else if (official.trim()) {
      officialCents = parseSignedBRLToCents(official);
      if (officialCents == null || officialCents < 0) return setError(errorText(t, "amount_invalid"));
    }
    if (dueDate && !isDateKey(dueDate)) return setError(errorText(t, "date_invalid"));
    if (paidDate && !isDateKey(paidDate)) return setError(errorText(t, "date_invalid"));
    if (paidDate && !((officialCents ?? 0) > 0)) return setError(errorText(t, "payment_without_tax"));
    let paidCents: number | null = null;
    if (paidDate) {
      paidCents = parseBRLToCents(paidAmount);
      if (paidCents == null) return setError(errorText(t, paidAmount.trim() ? "amount_invalid" : "payment_amount_required"));
    } else if (paidAmount.trim()) {
      return setError(errorText(t, "paid_date_required"));
    }
    setBusy(true);
    setError(null);
    try {
      const res = await saveTaxPeriod({
        id: period.id,
        noMovement,
        officialAmountCents: officialCents,
        dueDate: dueDate || null,
        paidDate: paidDate || null,
        paidAmountCents: paidCents,
        retificationInProgress: retification,
        notes: notes.trim() || null,
      });
      if (!res.ok) return setError(errorText(t, res.error));
      onDone();
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell
      title={t("financeiro.taxes.periodDialog.title", { code: period.code })}
      subtitle={t("financeiro.taxes.periodDialog.subtitle", { month: fmtMonth(period.competenceMonth) })}
      onClose={onClose}
      busy={busy}
      size="xl"
      footer={
        <>
          <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </button>
          <button type="button" className={BTN_PRIMARY} onClick={submit} disabled={busy}>
            {busy && <Spinner />}
            {t("common.save")}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">{t("financeiro.taxes.periodDialog.hint")}</p>

      <label className="flex min-h-11 items-start gap-3 rounded-lg border border-border p-3 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brand)]"
          checked={noMovement}
          onChange={(e) => {
            setNoMovement(e.target.checked);
            if (e.target.checked) setOfficial("");
          }}
          disabled={busy}
        />
        <span>
          <span className="block font-medium text-foreground">{t("financeiro.taxes.periodDialog.noMovement")}</span>
          <span className="block text-xs text-muted-foreground">{t("financeiro.taxes.periodDialog.noMovementHint")}</span>
        </span>
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label={t("financeiro.taxes.periodDialog.official")} hint={noMovement ? t("financeiro.taxes.periodDialog.officialZero") : t("financeiro.taxes.periodDialog.officialHint")}>
          <input
            className={FIELD}
            inputMode="decimal"
            value={noMovement ? "0,00" : official}
            onChange={(e) => setOfficial(e.target.value)}
            placeholder="0,00"
            disabled={busy || noMovement}
          />
        </FormField>
        <FormField label={t("financeiro.taxes.periodDialog.dueDate")}>
          <input type="date" className={FIELD} value={dueDate} onChange={(e) => setDueDate(e.target.value)} disabled={busy} />
        </FormField>
        <FormField label={t("financeiro.taxes.periodDialog.paidDate")} hint={t("financeiro.taxes.periodDialog.paidDateHint")}>
          <input type="date" className={FIELD} value={paidDate} onChange={(e) => setPaidDate(e.target.value)} disabled={busy} />
        </FormField>
        <FormField label={t("financeiro.taxes.periodDialog.paidAmount")} hint={t("financeiro.taxes.periodDialog.paidAmountHint")}>
          <input className={FIELD} inputMode="decimal" value={paidAmount} onChange={(e) => setPaidAmount(e.target.value)} placeholder="0,00" disabled={busy} />
        </FormField>
      </div>

      <label className="flex min-h-11 items-start gap-3 text-sm">
        <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brand)]" checked={retification} onChange={(e) => setRetification(e.target.checked)} disabled={busy} />
        <span>
          <span className="block font-medium text-foreground">{t("financeiro.taxes.periodDialog.retification")}</span>
          <span className="block text-xs text-muted-foreground">{t("financeiro.taxes.periodDialog.retificationHint")}</span>
        </span>
      </label>

      <FormField label={t("financeiro.taxes.periodDialog.notes")}>
        <textarea className={`${FIELD} min-h-20`} rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={busy} />
      </FormField>
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}

export function AddMonthDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const [month, setMonth] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!isMonthKey(month)) return setError(errorText(t, "competence_invalid"));
    if (month > todayKeyBR().slice(0, 7)) return setError(errorText(t, "competence_future"));
    setBusy(true);
    setError(null);
    try {
      const res = await addTaxPeriod(month);
      if (!res.ok) return setError(errorText(t, res.error));
      onDone();
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell
      title={t("financeiro.taxes.addMonth.title")}
      onClose={onClose}
      busy={busy}
      size="md"
      footer={
        <>
          <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </button>
          <button type="button" className={BTN_PRIMARY} onClick={submit} disabled={busy || !month}>
            {busy && <Spinner />}
            {t("financeiro.taxes.addMonth.confirm")}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">{t("financeiro.taxes.addMonth.hint")}</p>
      <FormField label={t("financeiro.taxes.addMonth.month")} required>
        <input type="month" className={FIELD} value={month} max={todayKeyBR().slice(0, 7)} onChange={(e) => setMonth(e.target.value)} disabled={busy} />
      </FormField>
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}

/** A new tax year, or the notes of an existing one (the year itself is then fixed). */
export function YearDialog({ year, onClose, onDone }: { year: TaxYearView | null; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const thisYear = Number(todayKeyBR().slice(0, 4));
  const [value, setValue] = useState(year ? String(year.year) : String(thisYear - 1));
  const [notes, setNotes] = useState(year?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 2000 || n > thisYear) return setError(errorText(t, "year_invalid"));
    setBusy(true);
    setError(null);
    try {
      const res = await saveTaxYear(n, notes.trim() || null);
      if (!res.ok) return setError(errorText(t, res.error));
      onDone();
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell
      title={year ? t("financeiro.taxes.yearDialog.titleEdit", { code: year.code }) : t("financeiro.taxes.yearDialog.titleNew")}
      onClose={onClose}
      busy={busy}
      size="md"
      footer={
        <>
          <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </button>
          <button type="button" className={BTN_PRIMARY} onClick={submit} disabled={busy}>
            {busy && <Spinner />}
            {t("common.save")}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">{t("financeiro.taxes.yearDialog.hint")}</p>
      <FormField label={t("financeiro.taxes.yearDialog.year")} required>
        <input className={FIELD} inputMode="numeric" maxLength={4} value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))} disabled={busy || !!year} />
      </FormField>
      <FormField label={t("financeiro.taxes.yearDialog.notes")}>
        <textarea className={`${FIELD} min-h-20`} rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={busy} />
      </FormField>
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}
