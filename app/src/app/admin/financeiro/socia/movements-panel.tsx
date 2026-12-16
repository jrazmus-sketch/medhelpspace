"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { Ban, Link2, MoreHorizontal, Paperclip, Pencil, Plus, Undo2 } from "lucide-react";
import { cancelPartnerMovement, voidAllocation } from "@/actions/financeiro-receitas";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { formatCents } from "@/lib/financeiro/rules";
import type { ExpenseRow } from "@/lib/financeiro/view-types";
import { MOVEMENT_KINDS, type AllocationView, type PartnerMovementView } from "@/lib/financeiro/view-types-etapa23";
import { AttachedDocs } from "../_components/attached-docs";
import { fmtDate, fmtMonth } from "../_components/format";
import { UploadDialog, type UploadContext } from "../_components/upload-dialog";
import { BTN_PRIMARY, EmptyState, FIELD, FormField, ReasonDialog, ToneBadge } from "../_components/ui";
import { AllocateDialog, MovementFormDialog } from "./movement-dialogs";

export function MovementsPanel({ movements, expenses, suppliers }: { movements: PartnerMovementView[]; expenses: ExpenseRow[]; suppliers: string[] }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [kind, setKind] = useState("");
  const [showCancelled, setShowCancelled] = useState(false);
  const [form, setForm] = useState<PartnerMovementView | "new" | null>(null);
  const [attachFor, setAttachFor] = useState<PartnerMovementView | null>(null);
  const [allocateId, setAllocateId] = useState<number | null>(null);
  const [cancelFor, setCancelFor] = useState<PartnerMovementView | null>(null);
  const [voidFor, setVoidFor] = useState<{ allocation: AllocationView; movement: PartnerMovementView } | null>(null);

  const cancelledCount = movements.filter((m) => m.status === "cancelado").length;
  const shown = movements.filter((m) => (showCancelled || m.status === "ativo") && (!kind || m.kind === kind));
  const allocating = allocateId != null ? (movements.find((m) => m.id === allocateId) ?? null) : null;

  const attachCtx = (m: PartnerMovementView): UploadContext => ({
    heading: `${m.code} · ${t(`financeiro.movements.kind.${m.kind}`)}`,
    link: { entityType: "socia", entityId: String(m.id) },
    docType: m.kind === "reembolso" ? "comprovante_pagamento" : "recibo",
    referenceDate: m.movementDate,
    competenceMonth: m.competenceMonth,
  });
  const done = (key: string) => {
    toast.success(t(key));
    router.refresh();
  };

  return (
    <section aria-labelledby="fin-movements" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="fin-movements" className="text-base font-semibold text-foreground">
            {t("financeiro.movements.title")}
          </h2>
          <p className="max-w-3xl text-sm text-muted-foreground">{t("financeiro.movements.hint")}</p>
        </div>
        <button type="button" className={BTN_PRIMARY} onClick={() => setForm("new")}>
          <Plus className="h-4 w-4" />
          {t("financeiro.movements.new")}
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full sm:w-64">
          <FormField label={t("financeiro.movements.filterKind")}>
            <select className={FIELD} value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">{t("financeiro.common.all")}</option>
              {MOVEMENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`financeiro.movements.kind.${k}`)}
                </option>
              ))}
            </select>
          </FormField>
        </div>
        {cancelledCount > 0 && (
          <label className="flex min-h-11 items-center gap-2 text-sm text-foreground">
            <input type="checkbox" className="h-5 w-5 accent-[var(--brand)]" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} />
            {t("financeiro.movements.showCancelled", { count: cancelledCount })}
          </label>
        )}
      </div>

      {shown.length === 0 ? (
        <EmptyState>{movements.length === 0 ? t("financeiro.movements.emptyNone") : t("financeiro.common.noResults")}</EmptyState>
      ) : (
        <ul className="space-y-3">
          {shown.map((m) => {
            const cancelled = m.status === "cancelado";
            const isReimbursement = m.kind === "reembolso";
            const left = m.amountCents - m.allocatedCents;
            return (
              <li key={m.id} className={`rounded-xl border border-border bg-surface-1 p-4 ${cancelled ? "opacity-70" : ""}`}>
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-muted-foreground">
                      {m.code} · {fmtDate(m.movementDate)}
                      {m.competenceMonth ? ` · ${t("financeiro.movements.competenceShort", { month: fmtMonth(m.competenceMonth) })}` : ""}
                    </p>
                    <p className={`break-words font-medium text-foreground ${cancelled ? "line-through" : ""}`}>{t(`financeiro.movements.kind.${m.kind}`)}</p>
                    {m.description && <p className="break-words text-sm text-muted-foreground">{m.description}</p>}
                  </div>
                  <p className="shrink-0 font-semibold text-foreground">{formatCents(m.amountCents)}</p>
                  {!cancelled && (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        aria-label={t("financeiro.movements.actions.open", { code: m.code })}
                        className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <MoreHorizontal className="h-5 w-5" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-64">
                        <DropdownMenuItem className="min-h-11 cursor-pointer gap-2 px-2.5" onClick={() => setForm(m)}>
                          <Pencil className="h-4 w-4" />
                          {t("common.edit")}
                        </DropdownMenuItem>
                        <DropdownMenuItem className="min-h-11 cursor-pointer gap-2 px-2.5" onClick={() => setAttachFor(m)}>
                          <Paperclip className="h-4 w-4" />
                          {t("financeiro.movements.actions.attach")}
                        </DropdownMenuItem>
                        {isReimbursement && (
                          <DropdownMenuItem className="min-h-11 cursor-pointer gap-2 px-2.5" onClick={() => setAllocateId(m.id)}>
                            <Link2 className="h-4 w-4" />
                            {t("financeiro.movements.actions.allocate")}
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" className="min-h-11 cursor-pointer gap-2 px-2.5" onClick={() => setCancelFor(m)}>
                          <Ban className="h-4 w-4" />
                          {t("financeiro.movements.actions.cancel")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {m.classificationPending && <ToneBadge tone="attention">{t("financeiro.movements.classificationPending")}</ToneBadge>}
                  {cancelled && <ToneBadge tone="faded">{t("financeiro.movements.cancelled")}</ToneBadge>}
                  {isReimbursement && !cancelled && left > 0 && <ToneBadge tone="attention">{t("financeiro.movements.unlinked", { amount: formatCents(left) })}</ToneBadge>}
                  {isReimbursement && !cancelled && left === 0 && <ToneBadge tone="ok">{t("financeiro.movements.fullyLinked")}</ToneBadge>}
                  {isReimbursement && !cancelled && left < 0 && <ToneBadge tone="danger">{t("financeiro.movements.overLinked", { amount: formatCents(-left) })}</ToneBadge>}
                </div>

                {isReimbursement && m.allocations.length > 0 && (
                  <div className="mt-3 space-y-2">
                    <p className="text-xs font-medium text-muted-foreground">{t("financeiro.movements.allocations")}</p>
                    <ul className="divide-y divide-border rounded-lg border border-border">
                      {m.allocations.map((a) => (
                        <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-sm">
                          <span className="min-w-0 flex-1 break-words">
                            <span className="font-medium text-foreground">{a.expenseCode}</span>
                            {a.expenseDescription ? <span className="text-muted-foreground"> · {a.expenseDescription}</span> : null}
                          </span>
                          <span className="font-medium text-foreground">{formatCents(a.amountCents)}</span>
                          {!cancelled && (
                            <button
                              type="button"
                              onClick={() => setVoidFor({ allocation: a, movement: m })}
                              className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-destructive hover:underline"
                            >
                              <Undo2 className="h-3.5 w-3.5" />
                              {t("financeiro.movements.voidAllocation")}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="mt-3">
                  <AttachedDocs docs={m.docs} emptyLabel />
                </div>
                {cancelled && m.cancelReason && <p className="mt-2 break-words text-xs text-muted-foreground">{t("financeiro.movements.cancelReason", { reason: m.cancelReason })}</p>}
              </li>
            );
          })}
        </ul>
      )}

      {form && (
        <MovementFormDialog
          movement={form === "new" ? null : form}
          onClose={() => setForm(null)}
          onDone={() => {
            setForm(null);
            done("financeiro.movements.form.saved");
          }}
        />
      )}
      {attachFor && <UploadDialog ctx={attachCtx(attachFor)} suppliers={suppliers} onClose={() => setAttachFor(null)} />}
      {allocating && <AllocateDialog movement={allocating} expenses={expenses} onClose={() => setAllocateId(null)} />}
      {cancelFor && (
        <ReasonDialog
          title={t("financeiro.movements.cancelDialog.title")}
          subtitle={`${cancelFor.code} · ${t(`financeiro.movements.kind.${cancelFor.kind}`)} · ${formatCents(cancelFor.amountCents)}`}
          description={t("financeiro.movements.cancelDialog.description")}
          label={t("financeiro.movements.cancelDialog.reason")}
          confirmLabel={t("financeiro.movements.cancelDialog.confirm")}
          destructive
          onConfirm={(reason) => cancelPartnerMovement(cancelFor.id, reason)}
          onClose={() => setCancelFor(null)}
          onDone={() => {
            setCancelFor(null);
            done("financeiro.movements.cancelDialog.done");
          }}
        />
      )}
      {voidFor && (
        <ReasonDialog
          title={t("financeiro.movements.voidDialog.title")}
          subtitle={`${voidFor.movement.code} → ${voidFor.allocation.expenseCode} · ${formatCents(voidFor.allocation.amountCents)}`}
          description={t("financeiro.movements.voidDialog.description")}
          label={t("financeiro.movements.voidDialog.reason")}
          confirmLabel={t("financeiro.movements.voidDialog.confirm")}
          destructive
          onConfirm={(reason) => voidAllocation(voidFor.allocation.id, reason)}
          onClose={() => setVoidFor(null)}
          onDone={() => {
            setVoidFor(null);
            done("financeiro.movements.voidDialog.done");
          }}
        />
      )}
    </section>
  );
}
