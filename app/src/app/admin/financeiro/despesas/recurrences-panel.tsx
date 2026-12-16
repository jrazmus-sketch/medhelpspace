"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { Pencil, Plus, StopCircle } from "lucide-react";
import { endRecurrence, saveRecurrence } from "@/actions/financeiro";
import { todayKeyBR } from "@/lib/br-date";
import { COST_CENTERS, FREQUENCIES, PAYMENT_METHODS, formatCents, isMonthKey, monthOfDate, parseBRLToCents } from "@/lib/financeiro/rules";
import type { CategoryOption, RecurrenceRow } from "@/lib/financeiro/view-types";
import { EM_DASH, centsToInput, fmtMonth } from "../_components/format";
import { BTN_PRIMARY, BTN_SECONDARY, EmptyState, ErrorAlert, FIELD, FormField, LINK_BTN, ModalShell, ReasonDialog, Segmented, Spinner, errorText } from "../_components/ui";

function RecurrenceFormDialog({
  recurrence,
  categories,
  suppliers,
  onClose,
  onSaved,
}: {
  recurrence: RecurrenceRow | null;
  categories: CategoryOption[];
  suppliers: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const [description, setDescription] = useState(recurrence?.description ?? "");
  const [supplier, setSupplier] = useState(recurrence?.supplierName ?? "");
  const [categoryId, setCategoryId] = useState(recurrence ? String(recurrence.categoryId) : "");
  const [amount, setAmount] = useState(recurrence ? centsToInput(recurrence.amountCents) : "");
  const [frequency, setFrequency] = useState<string>(recurrence?.frequency ?? "mensal");
  const [dueDay, setDueDay] = useState(recurrence?.dueDay != null ? String(recurrence.dueDay) : "");
  const [startMonth, setStartMonth] = useState(recurrence?.startMonth ?? monthOfDate(todayKeyBR()));
  const [endMonth, setEndMonth] = useState(recurrence?.endMonth ?? "");
  const [paymentMethod, setPaymentMethod] = useState(recurrence?.paymentMethod ?? "");
  const [funding, setFunding] = useState<string>(recurrence?.fundingSource ?? "");
  const [costCenter, setCostCenter] = useState(recurrence?.costCenter ?? "");
  const [notes, setNotes] = useState(recurrence?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectable = categories.filter((c) => c.active || String(c.id) === categoryId);

  async function submit() {
    const cents = parseBRLToCents(amount);
    const day = dueDay.trim() ? Number(dueDay) : null;
    let invalid: string | null = null;
    if (!description.trim()) invalid = "description_required";
    else if (!categoryId) invalid = "category_required";
    else if (cents == null) invalid = "amount_invalid";
    else if (!(FREQUENCIES as readonly string[]).includes(frequency)) invalid = "frequency_invalid";
    else if (day != null && !(Number.isInteger(day) && day >= 1 && day <= 31)) invalid = "due_day_invalid";
    else if (!isMonthKey(startMonth)) invalid = "competence_invalid";
    else if (endMonth && (!isMonthKey(endMonth) || endMonth < startMonth)) invalid = "end_month_invalid";
    else if (!funding) invalid = "funding_required";
    if (invalid || cents == null) {
      setError(errorText(t, invalid));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await saveRecurrence({
        id: recurrence?.id ?? null,
        description: description.trim(),
        supplierName: supplier.trim() || null,
        categoryId: Number(categoryId),
        amountCents: cents,
        frequency,
        dueDay: day,
        startMonth,
        endMonth: endMonth || null,
        paymentMethod: paymentMethod || null,
        fundingSource: funding,
        costCenter: costCenter || null,
        notes: notes.trim() || null,
      });
      if (!res.ok) {
        setError(errorText(t, res.error));
        return;
      }
      onSaved();
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell
      title={recurrence ? t("financeiro.recurrences.form.titleEdit") : t("financeiro.recurrences.form.titleNew")}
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
            {recurrence ? t("financeiro.expenses.form.saveChanges") : t("financeiro.recurrences.form.create")}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">{t("financeiro.recurrences.form.hint")}</p>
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
        <FormField label={t("financeiro.recurrences.form.amount")} required hint={t("financeiro.expenses.form.amountHint")}>
          <input className={FIELD} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" disabled={busy} />
        </FormField>
        <FormField label={t("financeiro.recurrences.frequency")} required>
          <select className={FIELD} value={frequency} onChange={(e) => setFrequency(e.target.value)} disabled={busy}>
            {FREQUENCIES.map((f) => (
              <option key={f} value={f}>
                {t(`financeiro.frequency.${f}`)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label={t("financeiro.recurrences.dueDay")} hint={t("financeiro.recurrences.form.dueDayHint")}>
          <input type="number" min={1} max={31} step={1} inputMode="numeric" className={FIELD} value={dueDay} onChange={(e) => setDueDay(e.target.value)} disabled={busy} />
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
        </div>
        <FormField label={t("financeiro.recurrences.start")} required hint={t("financeiro.recurrences.form.startHint")}>
          <input type="month" className={FIELD} value={startMonth} onChange={(e) => setStartMonth(e.target.value)} disabled={busy} />
        </FormField>
        <FormField label={t("financeiro.recurrences.end")} hint={t("financeiro.recurrences.form.endHint")}>
          <input type="month" className={FIELD} value={endMonth} onChange={(e) => setEndMonth(e.target.value)} disabled={busy} />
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
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}

function ActiveBadge({ active }: { active: boolean }) {
  const { t } = useTranslation();
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
        active ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-300" : "bg-muted text-muted-foreground"
      }`}
    >
      {active ? t("financeiro.recurrences.active") : t("financeiro.recurrences.ended")}
    </span>
  );
}

/** The recurring expenses (plan v3 item 7): each one makes the next occurrences appear as "prevista". */
export function RecurrencesPanel({
  recurrences,
  categories,
  suppliers,
}: {
  recurrences: RecurrenceRow[];
  categories: CategoryOption[];
  suppliers: string[];
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [form, setForm] = useState<RecurrenceRow | "new" | null>(null);
  const [ending, setEnding] = useState<RecurrenceRow | null>(null);

  const when = (r: RecurrenceRow) => (r.dueDay != null ? String(r.dueDay) : EM_DASH);
  const actions = (r: RecurrenceRow) =>
    r.active ? (
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={LINK_BTN} onClick={() => setForm(r)}>
          <Pencil className="h-3.5 w-3.5" />
          {t("common.edit")}
        </button>
        <button type="button" className={LINK_BTN} onClick={() => setEnding(r)}>
          <StopCircle className="h-3.5 w-3.5" />
          {t("financeiro.recurrences.end_action")}
        </button>
      </div>
    ) : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">{t("financeiro.recurrences.intro")}</p>
        <button type="button" className={BTN_PRIMARY} onClick={() => setForm("new")}>
          <Plus className="h-4 w-4" />
          {t("financeiro.recurrences.new")}
        </button>
      </div>

      {recurrences.length === 0 && <EmptyState>{t("financeiro.recurrences.empty")}</EmptyState>}

      {recurrences.length > 0 && (
        <>
          <ul className="space-y-3 lg:hidden">
            {recurrences.map((r) => (
              <li key={r.id} className={`rounded-xl border border-border bg-surface-1 p-4 ${r.active ? "" : "opacity-80"}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words font-medium text-foreground">{r.description}</p>
                    <p className="break-words text-xs text-muted-foreground">{[r.supplierName, r.categoryName].filter(Boolean).join(" · ")}</p>
                  </div>
                  <p className="shrink-0 font-semibold text-foreground">{formatCents(r.amountCents)}</p>
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.recurrences.frequency")}</dt>
                    <dd className="text-foreground">{t(`financeiro.frequency.${r.frequency}`)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.recurrences.dueDay")}</dt>
                    <dd className="text-foreground">{when(r)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.recurrences.start")}</dt>
                    <dd className="text-foreground">{fmtMonth(r.startMonth)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.recurrences.end")}</dt>
                    <dd className="text-foreground">{fmtMonth(r.endMonth)}</dd>
                  </div>
                </dl>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <ActiveBadge active={r.active} />
                  {actions(r)}
                </div>
                {!r.active && r.endReason && <p className="mt-2 break-words text-xs text-muted-foreground">{t("financeiro.recurrences.endReason", { reason: r.endReason })}</p>}
              </li>
            ))}
          </ul>

          <div className="hidden overflow-x-auto rounded-xl border border-border lg:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-surface-1 text-left">
                  {[
                    t("financeiro.expenses.col.description"),
                    t("financeiro.expenses.col.category"),
                    t("financeiro.expenses.col.amount"),
                    t("financeiro.recurrences.frequency"),
                    t("financeiro.recurrences.dueDay"),
                    t("financeiro.recurrences.start"),
                    t("financeiro.recurrences.end"),
                    t("financeiro.recurrences.status"),
                    "",
                  ].map((h, i) => (
                    <th key={i} className="whitespace-nowrap px-3 py-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {recurrences.map((r) => (
                  <tr key={r.id} className={`border-b border-border last:border-0 ${r.active ? "" : "text-muted-foreground"}`}>
                    <td className="px-3 py-3">
                      <p className="font-medium text-foreground">{r.description}</p>
                      {r.supplierName && <p className="text-xs text-muted-foreground">{r.supplierName}</p>}
                    </td>
                    <td className="px-3 py-3">{r.categoryName}</td>
                    <td className="whitespace-nowrap px-3 py-3 font-medium">{formatCents(r.amountCents)}</td>
                    <td className="px-3 py-3">{t(`financeiro.frequency.${r.frequency}`)}</td>
                    <td className="px-3 py-3">{when(r)}</td>
                    <td className="whitespace-nowrap px-3 py-3">{fmtMonth(r.startMonth)}</td>
                    <td className="whitespace-nowrap px-3 py-3">{fmtMonth(r.endMonth)}</td>
                    <td className="px-3 py-3">
                      <ActiveBadge active={r.active} />
                      {!r.active && r.endReason && <p className="mt-1 max-w-48 break-words text-xs">{r.endReason}</p>}
                    </td>
                    <td className="px-3 py-3">{actions(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {form && (
        <RecurrenceFormDialog
          recurrence={form === "new" ? null : form}
          categories={categories}
          suppliers={suppliers}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            toast.success(t("financeiro.recurrences.saved"));
            router.refresh();
          }}
        />
      )}
      {ending && (
        <ReasonDialog
          title={t("financeiro.recurrences.endTitle")}
          subtitle={ending.description}
          description={t("financeiro.recurrences.endDescription")}
          label={t("financeiro.recurrences.endReasonLabel")}
          confirmLabel={t("financeiro.recurrences.end_action")}
          destructive
          onConfirm={(reason) => endRecurrence(ending.id, reason)}
          onClose={() => setEnding(null)}
          onDone={() => {
            setEnding(null);
            toast.success(t("financeiro.recurrences.endedToast"));
            router.refresh();
          }}
        />
      )}
    </div>
  );
}
