"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { allocateReimbursement, savePartnerMovement } from "@/actions/financeiro-receitas";
import { todayKeyBR } from "@/lib/br-date";
import { formatCents, isDateKey, isMonthKey, parseBRLToCents } from "@/lib/financeiro/rules";
import type { ExpenseRow } from "@/lib/financeiro/view-types";
import { KINDS_NEEDING_COMPETENCE, MOVEMENT_KINDS, type MovementKind, type PartnerMovementView } from "@/lib/financeiro/view-types-etapa23";
import { centsToInput, fmtDate } from "../_components/format";
import { BTN_PRIMARY, BTN_SECONDARY, EmptyState, ErrorAlert, FIELD, FormField, ModalShell, Spinner, errorText } from "../_components/ui";

// The two forms of the partner's movements: the movement itself, and — for a reimbursement — the expenses it pays.

export function MovementFormDialog({ movement, onClose, onDone }: { movement: PartnerMovementView | null; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<MovementKind>(movement?.kind ?? "reembolso");
  const [date, setDate] = useState(movement?.movementDate ?? todayKeyBR());
  const [competence, setCompetence] = useState(movement?.competenceMonth ?? "");
  const [amount, setAmount] = useState(movement ? centsToInput(movement.amountCents) : "");
  const [description, setDescription] = useState(movement?.description ?? "");
  const [pending, setPending] = useState(movement?.classificationPending ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsCompetence = KINDS_NEEDING_COMPETENCE.includes(kind);
  const needsDescription = kind === "distribuicao_lucros";
  // "Outra retirada" always waits for the accounting to define its classification.
  const pendingForced = kind === "outra_retirada";

  async function submit() {
    if (!isDateKey(date)) return setError(errorText(t, "date_invalid"));
    if (competence && !isMonthKey(competence)) return setError(errorText(t, "competence_invalid"));
    if (needsCompetence && !competence) return setError(errorText(t, "competence_required"));
    const cents = parseBRLToCents(amount);
    if (cents == null) return setError(errorText(t, "amount_invalid"));
    if (needsDescription && description.trim().length < 3) return setError(errorText(t, "description_required"));
    setBusy(true);
    setError(null);
    try {
      const res = await savePartnerMovement({
        id: movement?.id ?? null,
        kind,
        movementDate: date,
        competenceMonth: competence || null,
        amountCents: cents,
        description: description.trim() || null,
        classificationPending: pendingForced ? true : pending,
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
      title={movement ? t("financeiro.movements.form.titleEdit", { code: movement.code }) : t("financeiro.movements.form.titleNew")}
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
      <FormField label={t("financeiro.movements.form.kind")} required hint={t(`financeiro.movements.kindHint.${kind}`)}>
        <select className={FIELD} value={kind} onChange={(e) => setKind(e.target.value as MovementKind)} disabled={busy}>
          {MOVEMENT_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`financeiro.movements.kind.${k}`)}
            </option>
          ))}
        </select>
      </FormField>
      <div className="grid gap-3 sm:grid-cols-3">
        <FormField label={t("financeiro.movements.form.date")} required>
          <input type="date" className={FIELD} value={date} onChange={(e) => setDate(e.target.value)} disabled={busy} />
        </FormField>
        <FormField
          label={t("financeiro.movements.form.competence")}
          required={needsCompetence}
          hint={needsCompetence ? t("financeiro.movements.form.competenceRequired") : t("financeiro.movements.form.competenceOptional")}
        >
          <input type="month" className={FIELD} value={competence} onChange={(e) => setCompetence(e.target.value)} disabled={busy} />
        </FormField>
        <FormField label={t("financeiro.movements.form.amount")} required hint={t("financeiro.movements.form.amountHint")}>
          <input className={FIELD} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" disabled={busy} />
        </FormField>
      </div>
      <FormField
        label={t("financeiro.movements.form.description")}
        required={needsDescription}
        hint={needsDescription ? t("financeiro.movements.form.descriptionRequired") : undefined}
      >
        <textarea className={`${FIELD} min-h-20`} rows={3} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} disabled={busy} />
      </FormField>
      <label className="flex min-h-11 items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brand)]"
          checked={pendingForced ? true : pending}
          onChange={(e) => setPending(e.target.checked)}
          disabled={busy || pendingForced}
        />
        <span>
          <span className="block font-medium text-foreground">{t("financeiro.movements.form.classificationPending")}</span>
          <span className="block text-xs text-muted-foreground">
            {pendingForced ? t("financeiro.movements.form.classificationForced") : t("financeiro.movements.form.classificationHint")}
          </span>
        </span>
      </label>
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}

/**
 * Chooses which confirmed expenses a reimbursement pays, one amount each (a partial payment is allowed). The database
 * keeps the limits: never above what the partner paid for an expense, never above the reimbursement itself.
 */
export function AllocateDialog({ movement, expenses, onClose }: { movement: PartnerMovementView; expenses: ExpenseRow[]; onClose: () => void }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [values, setValues] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [errors, setErrors] = useState<Record<number, string>>({});

  const movementRemaining = Math.max(0, movement.amountCents - movement.allocatedCents);
  const candidates = expenses
    .filter(
      (e) =>
        e.fundingSource === "socia" &&
        e.status === "confirmada" &&
        (e.partnerState === "reembolsavel" || e.partnerState === "reembolsado_parcial") &&
        e.amountCents - e.reimbursedCents > 0,
    )
    // Oldest expense first: the one that has waited longest.
    .sort((a, b) => a.expenseDate.localeCompare(b.expenseDate) || a.id - b.id);

  async function link(e: ExpenseRow) {
    const remaining = e.amountCents - e.reimbursedCents;
    const raw = values[e.id] ?? centsToInput(Math.min(remaining, movementRemaining));
    const cents = parseBRLToCents(raw);
    const fail = (code: string) => setErrors((prev) => ({ ...prev, [e.id]: errorText(t, code) }));
    if (cents == null) return fail("amount_invalid");
    if (cents > remaining || cents > movementRemaining) return fail("reimbursement_above");
    setBusyId(e.id);
    setErrors((prev) => ({ ...prev, [e.id]: "" }));
    try {
      const res = await allocateReimbursement(movement.id, e.id, cents);
      if (!res.ok) return fail(res.error);
      toast.success(t("financeiro.movements.allocate.done", { code: e.code, amount: formatCents(cents) }));
      setValues((prev) => {
        const next = { ...prev };
        delete next[e.id];
        return next;
      });
      router.refresh();
    } catch {
      fail("unknown");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <ModalShell
      title={t("financeiro.movements.allocate.title")}
      subtitle={`${movement.code} · ${formatCents(movement.amountCents)}`}
      onClose={onClose}
      busy={busyId !== null}
      size="2xl"
      footer={
        <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busyId !== null}>
          {t("financeiro.movements.allocate.close")}
        </button>
      }
    >
      <p className="text-sm text-muted-foreground">{t("financeiro.movements.allocate.hint")}</p>
      <dl className="grid grid-cols-3 gap-3 rounded-xl border border-border bg-surface-1 p-3 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">{t("financeiro.movements.allocate.total")}</dt>
          <dd className="font-semibold text-foreground">{formatCents(movement.amountCents)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("financeiro.movements.allocate.linked")}</dt>
          <dd className="font-semibold text-foreground">{formatCents(movement.allocatedCents)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("financeiro.movements.allocate.left")}</dt>
          <dd className="font-semibold text-foreground">{formatCents(movementRemaining)}</dd>
        </div>
      </dl>
      {movementRemaining === 0 && <p className="text-sm font-medium text-foreground">{t("financeiro.movements.allocate.allLinked")}</p>}

      {candidates.length === 0 ? (
        <EmptyState>{t("financeiro.movements.allocate.none")}</EmptyState>
      ) : (
        <ul className="space-y-3">
          {candidates.map((e) => {
            const remaining = e.amountCents - e.reimbursedCents;
            const value = values[e.id] ?? centsToInput(Math.min(remaining, movementRemaining));
            const busy = busyId === e.id;
            return (
              <li key={e.id} className="rounded-xl border border-border bg-surface-1 p-3 sm:p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-muted-foreground">
                      {e.code} · {fmtDate(e.expenseDate)}
                    </p>
                    <p className="break-words font-medium text-foreground">{e.description}</p>
                    {e.supplierName && <p className="break-words text-xs text-muted-foreground">{e.supplierName}</p>}
                  </div>
                  <p className="shrink-0 text-right text-xs text-muted-foreground">
                    {t("financeiro.movements.allocate.expenseLine", { amount: formatCents(e.amountCents), done: formatCents(e.reimbursedCents) })}
                    <span className="block text-sm font-semibold text-foreground">{t("financeiro.movements.allocate.remaining", { amount: formatCents(remaining) })}</span>
                  </p>
                </div>
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <div className="min-w-32 flex-1 sm:max-w-48">
                    <FormField label={t("financeiro.movements.allocate.amount")}>
                      <input
                        className={FIELD}
                        inputMode="decimal"
                        value={value}
                        onChange={(ev) => setValues((prev) => ({ ...prev, [e.id]: ev.target.value }))}
                        disabled={busy || movementRemaining === 0}
                      />
                    </FormField>
                  </div>
                  <button type="button" className={BTN_PRIMARY} onClick={() => link(e)} disabled={busyId !== null || movementRemaining === 0}>
                    {busy && <Spinner />}
                    {t("financeiro.movements.allocate.link")}
                  </button>
                </div>
                {errors[e.id] && (
                  <div className="mt-2">
                    <ErrorAlert>{errors[e.id]}</ErrorAlert>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </ModalShell>
  );
}
