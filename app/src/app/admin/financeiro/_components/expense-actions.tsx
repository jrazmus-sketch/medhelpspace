"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { Ban, FileCheck2, FileMinus2, HandCoins, MoreHorizontal, Paperclip, Pencil, Undo2 } from "lucide-react";
import { cancelExpense, confirmPartnerExpense, setDocumentsNotApplicable } from "@/actions/financeiro";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { CategoryOption, ExpenseRow } from "@/lib/financeiro/view-types";
import { ExpenseFormDialog } from "./expense-form-dialog";
import { UploadDialog } from "./upload-dialog";
import { ReasonDialog, Spinner, errorText, type ActionResult } from "./ui";

// One place for what a person can do with an expense (edit, attach a document, mark "documento não aplicável",
// confirm the partner's expense, cancel). The Despesas and Sócia screens both use it, so the actions, the dialogs
// and the messages are the same wherever the expense appears.

export interface ExpenseActionsApi {
  busyId: number | null;
  create: () => void;
  edit: (row: ExpenseRow) => void;
  attach: (row: ExpenseRow) => void;
  requestNotApplicable: (row: ExpenseRow) => void;
  undoNotApplicable: (row: ExpenseRow) => void;
  togglePartner: (row: ExpenseRow) => void;
  requestCancel: (row: ExpenseRow) => void;
  /** Render this once next to the list: the open dialog, if any. */
  dialogs: ReactNode;
}

export function useExpenseActions({ categories, suppliers }: { categories: CategoryOption[]; suppliers: string[] }): ExpenseActionsApi {
  const { t } = useTranslation();
  const router = useRouter();
  const [form, setForm] = useState<ExpenseRow | "new" | null>(null);
  const [attachFor, setAttachFor] = useState<ExpenseRow | null>(null);
  const [naFor, setNaFor] = useState<ExpenseRow | null>(null);
  const [cancelFor, setCancelFor] = useState<ExpenseRow | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  async function quick(id: number, call: () => Promise<ActionResult>, doneKey: string) {
    setBusyId(id);
    try {
      const res = await call();
      if (res.ok) {
        toast.success(t(doneKey));
        router.refresh();
      } else {
        toast.error(errorText(t, res.error));
      }
    } catch {
      toast.error(errorText(t, "unknown"));
    } finally {
      setBusyId(null);
    }
  }

  const done = (key: string) => {
    toast.success(t(key));
    router.refresh();
  };

  const dialogs = (
    <>
      {form && (
        <ExpenseFormDialog
          expense={form === "new" ? null : form}
          categories={categories}
          suppliers={suppliers}
          onClose={() => setForm(null)}
          onSaved={(code) => {
            setForm(null);
            toast.success(t("financeiro.expenses.saved", { code }));
            router.refresh();
          }}
        />
      )}
      {attachFor && (
        <UploadDialog
          ctx={{
            heading: `${attachFor.code} · ${attachFor.description}`,
            link: { entityType: "despesa", entityId: String(attachFor.id) },
            docType: "nota_fiscal_fornecedor",
            supplierName: attachFor.supplierName,
            competenceMonth: attachFor.competenceMonth,
            referenceDate: attachFor.expenseDate,
          }}
          suppliers={suppliers}
          onClose={() => setAttachFor(null)}
        />
      )}
      {naFor && (
        <ReasonDialog
          title={t("financeiro.expenses.na.title")}
          subtitle={`${naFor.code} · ${naFor.description}`}
          description={t("financeiro.expenses.na.description")}
          label={t("financeiro.expenses.na.reasonLabel")}
          placeholder={t("financeiro.expenses.na.placeholder")}
          confirmLabel={t("financeiro.expenses.na.confirm")}
          onConfirm={(reason) => setDocumentsNotApplicable(naFor.id, true, reason)}
          onClose={() => setNaFor(null)}
          onDone={() => {
            setNaFor(null);
            done("financeiro.expenses.na.done");
          }}
        />
      )}
      {cancelFor && (
        <ReasonDialog
          title={t("financeiro.expenses.cancel.title")}
          subtitle={`${cancelFor.code} · ${cancelFor.description}`}
          description={t("financeiro.expenses.cancel.description")}
          label={t("financeiro.expenses.cancel.reasonLabel")}
          confirmLabel={t("financeiro.expenses.cancel.confirm")}
          destructive
          onConfirm={(reason) => cancelExpense(cancelFor.id, reason)}
          onClose={() => setCancelFor(null)}
          onDone={() => {
            setCancelFor(null);
            done("financeiro.expenses.cancel.done");
          }}
        />
      )}
    </>
  );

  return {
    busyId,
    create: () => setForm("new"),
    edit: (row) => setForm(row),
    attach: (row) => setAttachFor(row),
    requestNotApplicable: (row) => setNaFor(row),
    undoNotApplicable: (row) => void quick(row.id, () => setDocumentsNotApplicable(row.id, false, null), "financeiro.expenses.na.undone"),
    togglePartner: (row) =>
      void quick(
        row.id,
        () => confirmPartnerExpense(row.id, !row.partnerConfirmedAt),
        row.partnerConfirmedAt ? "financeiro.expenses.partner.undone" : "financeiro.expenses.partner.done",
      ),
    requestCancel: (row) => setCancelFor(row),
    dialogs,
  };
}

/** The row menu: every action for one expense (a cancelled one has none — it stays listed under "Canceladas"). */
export function ExpenseMenu({ row, api }: { row: ExpenseRow; api: ExpenseActionsApi }) {
  const { t } = useTranslation();
  if (row.status === "cancelada") return null;
  const busy = api.busyId === row.id;
  const confirmed = row.status === "confirmada";
  const item = "min-h-11 cursor-pointer gap-2 px-2.5";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={busy}
        aria-label={t("financeiro.expenses.actions.open", { code: row.code })}
        className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        {busy ? <Spinner /> : <MoreHorizontal className="h-5 w-5" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuItem className={item} onClick={() => api.edit(row)}>
          <Pencil className="h-4 w-4" />
          {row.status === "prevista" ? t("financeiro.expenses.actions.editForecast") : t("common.edit")}
        </DropdownMenuItem>
        {confirmed && (
          <DropdownMenuItem className={item} onClick={() => api.attach(row)}>
            <Paperclip className="h-4 w-4" />
            {t("financeiro.expenses.actions.attach")}
          </DropdownMenuItem>
        )}
        {confirmed &&
          (row.docsNotApplicable ? (
            <DropdownMenuItem className={item} onClick={() => api.undoNotApplicable(row)}>
              <FileCheck2 className="h-4 w-4" />
              {t("financeiro.expenses.actions.undoNotApplicable")}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem className={item} onClick={() => api.requestNotApplicable(row)}>
              <FileMinus2 className="h-4 w-4" />
              {t("financeiro.expenses.actions.notApplicable")}
            </DropdownMenuItem>
          ))}
        {confirmed && row.fundingSource === "socia" && (
          <DropdownMenuItem className={item} onClick={() => api.togglePartner(row)}>
            {row.partnerConfirmedAt ? <Undo2 className="h-4 w-4" /> : <HandCoins className="h-4 w-4" />}
            {row.partnerConfirmedAt ? t("financeiro.expenses.actions.undoPartner") : t("financeiro.expenses.actions.confirmPartner")}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" className={item} onClick={() => api.requestCancel(row)}>
          <Ban className="h-4 w-4" />
          {t("financeiro.expenses.actions.cancel")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
