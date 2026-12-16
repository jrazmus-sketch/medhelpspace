"use client";

import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { Info, Paperclip } from "lucide-react";
import { toDateKeyBR } from "@/lib/br-date";
import { PARTNER_STATES, formatCents } from "@/lib/financeiro/rules";
import type { CategoryOption, ExpenseRow } from "@/lib/financeiro/view-types";
import type { PartnerBalanceView, PartnerMovementView } from "@/lib/financeiro/view-types-etapa23";
import { ExpenseMenu, useExpenseActions } from "../_components/expense-actions";
import { fmtDate } from "../_components/format";
import { BTN_PRIMARY, BTN_SECONDARY, DocumentBadge, EmptyState, PartnerBadge, Spinner } from "../_components/ui";
import { MovementsPanel } from "./movements-panel";

/** Reimbursement balance and loan balance: two separate balances, never added together (Karina 2026-12-10). */
function BalanceCards({ balance }: { balance: PartnerBalanceView }) {
  const { t } = useTranslation();
  const reimbursementLeft = balance.reimbursableCents - balance.reimbursedCents;
  const loanLeft = balance.loansCents - balance.loanRepaymentsCents;
  return (
    <section aria-labelledby="fin-balances" className="space-y-3">
      <div>
        <h2 id="fin-balances" className="text-base font-semibold text-foreground">
          {t("financeiro.partner.balances.title")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("financeiro.partner.balances.hint")}</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-3 rounded-xl border border-border bg-surface-1 p-4">
          <div>
            <p className="text-sm font-medium text-foreground">{t("financeiro.partner.balances.reimbursement")}</p>
            <p className="text-xs text-muted-foreground">{t("financeiro.partner.balances.reimbursementHint")}</p>
          </div>
          <p className="text-3xl font-semibold text-foreground">{formatCents(reimbursementLeft)}</p>
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("financeiro.partner.balances.reimbursable")}</dt>
              <dd className="text-foreground">{formatCents(balance.reimbursableCents)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("financeiro.partner.balances.reimbursed")}</dt>
              <dd className="text-foreground">{formatCents(balance.reimbursedCents)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("financeiro.partner.balances.awaiting")}</dt>
              <dd className="text-foreground">{formatCents(balance.awaitingCents)}</dd>
            </div>
          </dl>
          <p className="text-xs text-muted-foreground">{t("financeiro.partner.balances.awaitingHint")}</p>
        </div>
        <div className="space-y-3 rounded-xl border border-border bg-surface-1 p-4">
          <div>
            <p className="text-sm font-medium text-foreground">{t("financeiro.partner.balances.loan")}</p>
            <p className="text-xs text-muted-foreground">{t("financeiro.partner.balances.loanHint")}</p>
          </div>
          <p className="text-3xl font-semibold text-foreground">{formatCents(loanLeft)}</p>
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("financeiro.partner.balances.loans")}</dt>
              <dd className="text-foreground">{formatCents(balance.loansCents)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("financeiro.partner.balances.repayments")}</dt>
              <dd className="text-foreground">{formatCents(balance.loanRepaymentsCents)}</dd>
            </div>
          </dl>
        </div>
      </div>
    </section>
  );
}

/** The one thing to do next for an expense in each group. */
function PrimaryAction({ row, api }: { row: ExpenseRow; api: ReturnType<typeof useExpenseActions> }) {
  const { t } = useTranslation();
  const busy = api.busyId === row.id;
  if (row.partnerState === "aguardando_documentacao") {
    return (
      <button type="button" className={BTN_PRIMARY} onClick={() => api.attach(row)} disabled={busy}>
        <Paperclip className="h-4 w-4" />
        {t("financeiro.expenses.actions.attach")}
      </button>
    );
  }
  if (row.partnerState === "aguardando_confirmacao") {
    return (
      <button type="button" className={BTN_PRIMARY} onClick={() => api.togglePartner(row)} disabled={busy}>
        {busy && <Spinner />}
        {t("financeiro.expenses.actions.confirmPartner")}
      </button>
    );
  }
  // A reimbursed expense (in part or in full) keeps its confirmation: unlinking the reimbursement comes first.
  if (row.partnerState === "reembolsado_parcial" || row.partnerState === "reembolsado") return null;
  return (
    <button type="button" className={BTN_SECONDARY} onClick={() => api.togglePartner(row)} disabled={busy}>
      {busy && <Spinner />}
      {t("financeiro.expenses.actions.undoPartner")}
    </button>
  );
}

export function SociaClient({
  rows,
  categories,
  suppliers,
  movements,
  balance,
}: {
  rows: ExpenseRow[];
  categories: CategoryOption[];
  suppliers: string[];
  movements: PartnerMovementView[];
  balance: PartnerBalanceView;
}) {
  const { t } = useTranslation();
  const api = useExpenseActions({ categories, suppliers });
  const groups = PARTNER_STATES.map((state) => {
    const list = rows.filter((r) => r.partnerState === state);
    return { state, list, cents: list.reduce((sum, r) => sum + r.amountCents, 0) };
  });

  return (
    <div className="space-y-8">
      <div className="flex items-start gap-2 rounded-xl border border-border bg-surface-1 p-4 text-sm text-muted-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="space-y-1">
          <p>{t("financeiro.partner.intro")}</p>
          <p>{t("financeiro.partner.movementsNote")}</p>
        </div>
      </div>

      <BalanceCards balance={balance} />

      <MovementsPanel movements={movements} expenses={rows} suppliers={suppliers} />

      <h2 className="border-t border-border pt-6 text-base font-semibold text-foreground">{t("financeiro.partner.expensesTitle")}</h2>

      {groups.map(({ state, list, cents }) => (
        <section key={state} id={state} aria-labelledby={`fin-partner-${state}`} className="scroll-mt-4 space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 id={`fin-partner-${state}`} className="flex items-center gap-2 text-base font-semibold text-foreground">
                <PartnerBadge state={state} />
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">{t(`financeiro.partner.groupHint.${state}`)}</p>
            </div>
            <p className="text-sm font-medium text-foreground">{t("financeiro.partner.groupTotal", { count: list.length, total: formatCents(cents) })}</p>
          </div>

          {list.length === 0 ? (
            <EmptyState>{t("financeiro.partner.emptyGroup")}</EmptyState>
          ) : (
            <ul className="space-y-2">
              {list.map((r) => (
                <li key={r.id} className="rounded-xl border border-border bg-surface-1 p-3 sm:p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-muted-foreground">{r.code}</p>
                      <p className="break-words font-medium text-foreground">{r.description}</p>
                      <p className="break-words text-xs text-muted-foreground">
                        {[r.supplierName, r.categoryName, fmtDate(r.expenseDate)].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <p className="shrink-0 font-semibold text-foreground">{formatCents(r.amountCents)}</p>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <DocumentBadge state={r.documentState} count={r.documentsCount} />
                      <span className="text-xs text-muted-foreground">
                        {r.partnerConfirmedAt
                          ? t("financeiro.partner.confirmedOn", { date: fmtDate(toDateKeyBR(r.partnerConfirmedAt)) })
                          : t("financeiro.partner.notConfirmed")}
                      </span>
                      {r.reimbursedCents > 0 && (
                        <span className="text-xs font-medium text-foreground">
                          {t("financeiro.partner.reimbursedOf", { done: formatCents(r.reimbursedCents), total: formatCents(r.amountCents) })}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <PrimaryAction row={r} api={api} />
                      {r.reimbursedCents === 0 && <ExpenseMenu row={r} api={api} />}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}

      {api.dialogs}
    </div>
  );
}
