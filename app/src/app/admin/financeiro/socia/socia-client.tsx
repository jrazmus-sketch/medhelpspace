"use client";

import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { Info, Paperclip } from "lucide-react";
import { toDateKeyBR } from "@/lib/br-date";
import { PARTNER_STATES, formatCents } from "@/lib/financeiro/rules";
import type { CategoryOption, ExpenseRow } from "@/lib/financeiro/view-types";
import { ExpenseMenu, useExpenseActions } from "../_components/expense-actions";
import { fmtDate } from "../_components/format";
import { BTN_PRIMARY, BTN_SECONDARY, DocumentBadge, EmptyState, PartnerBadge, Spinner } from "../_components/ui";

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
  return (
    <button type="button" className={BTN_SECONDARY} onClick={() => api.togglePartner(row)} disabled={busy}>
      {busy && <Spinner />}
      {t("financeiro.expenses.actions.undoPartner")}
    </button>
  );
}

export function SociaClient({ rows, categories, suppliers }: { rows: ExpenseRow[]; categories: CategoryOption[]; suppliers: string[] }) {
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
          <p>{t("financeiro.partner.etapa3")}</p>
        </div>
      </div>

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
                    </div>
                    <div className="flex items-center gap-1">
                      <PrimaryAction row={r} api={api} />
                      <ExpenseMenu row={r} api={api} />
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
