"use client";

import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { checkExpenseDuplicates, saveExpense } from "@/actions/financeiro";
import { todayKeyBR } from "@/lib/br-date";
import {
  COST_CENTERS,
  PAYMENT_METHODS,
  isDateKey,
  isMonthKey,
  monthOfDate,
  parseBRLToCents,
} from "@/lib/financeiro/rules";
import type { CategoryOption, ExpenseRow } from "@/lib/financeiro/view-types";
import { centsToInput, fmtDate } from "./format";
import { BTN_PRIMARY, BTN_SECONDARY, ErrorAlert, FIELD, FormField, ModalShell, Segmented, Spinner, WarningNote, errorText } from "./ui";

interface DupState {
  key: string;
  confirm: boolean;
  matches: { id: number; code: string; expense_date: string }[];
}

/**
 * Create or edit an expense (plan v3 item 7). Retroactive dates are allowed. The competence month follows the expense
 * date until the person changes it. Before saving, the server is asked about a possible duplicate (same supplier, same
 * amount, a date within 7 days): a warning with "Salvar mesmo assim", never a block. A "prevista" occurrence of a
 * recurrence is confirmed with the real amount.
 */
export function ExpenseFormDialog({
  expense,
  categories,
  suppliers,
  onClose,
  onSaved,
}: {
  expense: ExpenseRow | null;
  categories: CategoryOption[];
  suppliers: string[];
  onClose: () => void;
  onSaved: (code: string) => void;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const isForecast = expense?.status === "prevista";

  const [description, setDescription] = useState(expense?.description ?? "");
  const [supplier, setSupplier] = useState(expense?.supplierName ?? "");
  const [categoryId, setCategoryId] = useState(expense ? String(expense.categoryId) : "");
  const [amount, setAmount] = useState(expense ? centsToInput(expense.amountCents) : "");
  const [expenseDate, setExpenseDate] = useState(expense?.expenseDate ?? todayKeyBR());
  const [competence, setCompetence] = useState(expense?.competenceMonth ?? monthOfDate(todayKeyBR()));
  const [competenceTouched, setCompetenceTouched] = useState(!!expense);
  const [dueDate, setDueDate] = useState(expense?.dueDate ?? "");
  const [paidDate, setPaidDate] = useState(expense?.paidDate ?? "");
  const [paymentMethod, setPaymentMethod] = useState(expense?.paymentMethod ?? "");
  const [funding, setFunding] = useState<string>(expense?.fundingSource ?? "");
  const [costCenter, setCostCenter] = useState(expense?.costCenter ?? "");
  const [notes, setNotes] = useState(expense?.notes ?? "");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dup, setDup] = useState<DupState | null>(null);

  // A category switched off since this expense was saved still has to be selectable on it.
  const selectable = categories.filter((c) => c.active || String(c.id) === categoryId);
  const cents = parseBRLToCents(amount);
  const dupKey = [supplier.trim().toLowerCase(), cents ?? "", expenseDate].join("|");

  function validate(): string | null {
    if (!description.trim()) return "description_required";
    if (!categoryId) return "category_required";
    if (cents == null) return "amount_invalid";
    if (!isDateKey(expenseDate)) return "date_invalid";
    if (!isMonthKey(competence)) return "competence_invalid";
    if (dueDate && !isDateKey(dueDate)) return "date_invalid";
    if (paidDate && !isDateKey(paidDate)) return "date_invalid";
    if (!funding) return "funding_required";
    return null;
  }

  async function submit(confirmForecast: boolean, skipDuplicateCheck: boolean) {
    const invalid = validate();
    if (invalid || cents == null) {
      setError(errorText(t, invalid));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (!skipDuplicateCheck) {
        const check = await checkExpenseDuplicates({ id: expense?.id ?? null, supplierName: supplier.trim() || null, amountCents: cents, expenseDate });
        if (!check.ok) {
          setError(errorText(t, check.error));
          return;
        }
        if (check.matches.length > 0) {
          setDup({ key: dupKey, confirm: confirmForecast, matches: check.matches });
          return;
        }
      }
      const res = await saveExpense({
        id: expense?.id ?? null,
        description: description.trim(),
        supplierName: supplier.trim() || null,
        categoryId: Number(categoryId),
        amountCents: cents,
        expenseDate,
        competenceMonth: competence,
        dueDate: dueDate || null,
        paidDate: paidDate || null,
        paymentMethod: paymentMethod || null,
        fundingSource: funding,
        costCenter: costCenter || null,
        notes: notes.trim() || null,
        confirmForecast,
      });
      if (!res.ok) {
        setError(errorText(t, res.error));
        return;
      }
      onSaved(res.code);
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  const activeDup = dup != null && dup.key === dupKey ? dup : null;
  const title = !expense ? t("financeiro.expenses.form.titleNew") : isForecast ? t("financeiro.expenses.form.titleForecast") : t("financeiro.expenses.form.titleEdit");

  return (
    <ModalShell
      title={title}
      subtitle={expense?.code}
      onClose={onClose}
      busy={busy}
      size="xl"
      footer={
        activeDup ? (
          <>
            <button type="button" className={BTN_SECONDARY} onClick={() => setDup(null)} disabled={busy}>
              {t("financeiro.expenses.form.reviewFields")}
            </button>
            <button type="button" className={BTN_PRIMARY} onClick={() => submit(activeDup.confirm, true)} disabled={busy}>
              {busy && <Spinner />}
              {t("financeiro.expenses.form.saveAnyway")}
            </button>
          </>
        ) : (
          <>
            <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busy}>
              {t("common.cancel")}
            </button>
            {isForecast && (
              <button type="button" className={BTN_SECONDARY} onClick={() => submit(false, false)} disabled={busy}>
                {t("financeiro.expenses.form.saveForecast")}
              </button>
            )}
            <button type="button" className={BTN_PRIMARY} onClick={() => submit(isForecast, false)} disabled={busy}>
              {busy && <Spinner />}
              {isForecast ? t("financeiro.expenses.form.confirmForecast") : expense ? t("financeiro.expenses.form.saveChanges") : t("financeiro.expenses.form.create")}
            </button>
          </>
        )
      }
    >
      {isForecast && <p className="rounded-lg border border-border bg-surface-1 p-3 text-sm text-muted-foreground">{t("financeiro.expenses.form.forecastNote")}</p>}

      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label={t("financeiro.expenses.form.description")} required className="sm:col-span-2">
          <input className={FIELD} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} disabled={busy} />
        </FormField>

        <FormField label={t("financeiro.expenses.form.supplier")}>
          <input className={FIELD} list={listId} value={supplier} onChange={(e) => setSupplier(e.target.value)} maxLength={160} disabled={busy} />
        </FormField>
        <datalist id={listId}>
          {suppliers.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <FormField label={t("financeiro.expenses.form.category")} required>
          <select className={FIELD} value={categoryId} onChange={(e) => setCategoryId(e.target.value)} disabled={busy}>
            <option value="">{t("financeiro.common.select")}</option>
            {selectable.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.active ? "" : ` (${t("financeiro.categories.inactive")})`}
              </option>
            ))}
          </select>
        </FormField>

        <FormField label={t("financeiro.expenses.form.amount")} required hint={t("financeiro.expenses.form.amountHint")}>
          <input className={FIELD} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" disabled={busy} />
        </FormField>
        <div className="space-y-1">
          <Segmented<string>
            label={`${t("financeiro.expenses.form.funding")} *`}
            value={funding}
            onChange={setFunding}
            options={[
              { value: "empresa", label: t("financeiro.funding.empresa") },
              { value: "socia", label: t("financeiro.funding.socia") },
            ]}
          />
          {funding === "socia" && <p className="text-xs text-muted-foreground">{t("financeiro.expenses.form.fundingPartnerHint")}</p>}
        </div>

        <FormField label={t("financeiro.expenses.form.expenseDate")} required>
          <input
            type="date"
            className={FIELD}
            value={expenseDate}
            onChange={(e) => {
              setExpenseDate(e.target.value);
              if (!competenceTouched && isDateKey(e.target.value)) setCompetence(monthOfDate(e.target.value));
            }}
            disabled={busy}
          />
        </FormField>
        <FormField label={t("financeiro.expenses.form.competence")} required hint={t("financeiro.expenses.form.competenceHint")}>
          <input
            type="month"
            className={FIELD}
            value={competence}
            onChange={(e) => {
              setCompetence(e.target.value);
              setCompetenceTouched(true);
            }}
            disabled={busy}
          />
        </FormField>

        <FormField label={t("financeiro.expenses.form.dueDate")}>
          <input type="date" className={FIELD} value={dueDate} onChange={(e) => setDueDate(e.target.value)} disabled={busy} />
        </FormField>
        <FormField label={t("financeiro.expenses.form.paidDate")} hint={t("financeiro.expenses.form.paidDateHint")}>
          <input type="date" className={FIELD} value={paidDate} onChange={(e) => setPaidDate(e.target.value)} disabled={busy} />
        </FormField>

        <FormField label={t("financeiro.expenses.form.paymentMethod")}>
          <select className={FIELD} value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} disabled={busy}>
            <option value="">{t("financeiro.common.notInformed")}</option>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {t(`financeiro.paymentMethod.${m}`)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label={t("financeiro.expenses.form.costCenter")}>
          <select className={FIELD} value={costCenter} onChange={(e) => setCostCenter(e.target.value)} disabled={busy}>
            <option value="">{t("financeiro.common.notInformed")}</option>
            {COST_CENTERS.map((c) => (
              <option key={c} value={c}>
                {t(`financeiro.costCenter.${c}`)}
              </option>
            ))}
          </select>
        </FormField>

        <FormField label={t("financeiro.expenses.form.notes")} className="sm:col-span-2">
          <textarea className={`${FIELD} min-h-20`} rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={busy} />
        </FormField>
      </div>

      {activeDup && (
        <WarningNote>
          <p className="font-medium">{t("financeiro.expenses.form.duplicateTitle")}</p>
          <p className="mt-1">{t("financeiro.expenses.form.duplicateBody")}</p>
          <ul className="mt-2 list-disc space-y-0.5 pl-5">
            {activeDup.matches.map((m) => (
              <li key={m.id}>
                <span className="font-medium">{m.code}</span> · {fmtDate(m.expense_date)}
              </li>
            ))}
          </ul>
        </WarningNote>
      )}
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}
