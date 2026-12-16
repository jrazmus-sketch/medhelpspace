"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { Plus, Search, SlidersHorizontal, Tags } from "lucide-react";
import { markExpensesPaid } from "@/actions/financeiro";
import { todayKeyBR } from "@/lib/br-date";
import { COST_CENTERS, PAYMENT_STATES, formatCents, isDateKey, type PaymentState } from "@/lib/financeiro/rules";
import type { CategoryOption, ExpenseRow, RecurrenceRow } from "@/lib/financeiro/view-types";
import { ExpenseMenu, useExpenseActions } from "../_components/expense-actions";
import { EM_DASH, fmtDate, fmtMonth, searchKey } from "../_components/format";
import {
  BTN_PRIMARY,
  BTN_SECONDARY,
  DocumentBadge,
  EmptyState,
  ErrorAlert,
  FIELD,
  FormField,
  FundingLabel,
  ModalShell,
  PaymentBadge,
  Segmented,
  Spinner,
  errorText,
} from "../_components/ui";
import { CategoriesDialog } from "./categories-dialog";
import { RecurrencesPanel } from "./recurrences-panel";

export type Aba = "todas" | "a-pagar" | "previstas" | "pagas" | "canceladas";
export interface DespesasInitial {
  view: "despesas" | "recorrencias";
  aba: Aba;
  situacao: string;
  documento: string;
  mes: string;
  q: string;
}

const PAGE_STEP = 100;
const TO_PAY: PaymentState[] = ["a_pagar", "vence_7_dias", "vencida"];
const ABA_MATCH: Record<Aba, (r: ExpenseRow) => boolean> = {
  todas: () => true,
  "a-pagar": (r) => TO_PAY.includes(r.paymentState),
  previstas: (r) => r.status === "prevista",
  pagas: (r) => r.paymentState === "paga" || r.paymentState === "paga_pela_socia",
  canceladas: (r) => r.status === "cancelada",
};
const ABAS: Aba[] = ["todas", "a-pagar", "previstas", "pagas", "canceladas"];
const ABA_KEY: Record<Aba, string> = {
  todas: "all",
  "a-pagar": "toPay",
  previstas: "forecast",
  pagas: "paid",
  canceladas: "cancelled",
};

/** A row that "Marcar como pagas" can act on: confirmed and not paid yet. */
const isPayable = (r: ExpenseRow) => r.status === "confirmada" && !r.paidDate;

/** Soonest due first for what is still to pay; everything else, newest first (the server order). */
function sortFor(aba: Aba, rows: ExpenseRow[]): ExpenseRow[] {
  if (aba !== "a-pagar" && aba !== "previstas") return rows;
  return [...rows].sort((a, b) => {
    if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate) || a.id - b.id;
    if (a.dueDate) return -1;
    if (b.dueDate) return 1;
    return a.expenseDate.localeCompare(b.expenseDate) || a.id - b.id;
  });
}

function PaidDialog({ ids, totalCents, onClose, onDone }: { ids: number[]; totalCents: number; onClose: () => void; onDone: (updated: number) => void }) {
  const { t } = useTranslation();
  const [paidDate, setPaidDate] = useState(todayKeyBR());
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!isDateKey(paidDate)) {
      setError(errorText(t, "date_invalid"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await markExpensesPaid(ids, paidDate, ref.trim() || null);
      if (!res.ok) {
        setError(errorText(t, res.error));
        return;
      }
      onDone(res.updated);
    } catch {
      setError(errorText(t, "unknown"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell
      title={t("financeiro.expenses.paid.title")}
      subtitle={t("financeiro.expenses.paid.summary", { count: ids.length, total: formatCents(totalCents) })}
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
            {t("financeiro.expenses.paid.confirm")}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">{t("financeiro.expenses.paid.hint")}</p>
      <FormField label={t("financeiro.expenses.paid.date")} required>
        <input type="date" className={FIELD} value={paidDate} onChange={(e) => setPaidDate(e.target.value)} disabled={busy} />
      </FormField>
      <FormField label={t("financeiro.expenses.paid.reference")} hint={t("financeiro.expenses.paid.referenceHint")}>
        <input className={FIELD} value={ref} onChange={(e) => setRef(e.target.value)} maxLength={120} placeholder={t("financeiro.expenses.paid.referencePlaceholder")} disabled={busy} />
      </FormField>
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}

export function DespesasClient({
  rows,
  recurrences,
  categories,
  suppliers,
  initial,
}: {
  rows: ExpenseRow[];
  recurrences: RecurrenceRow[];
  categories: CategoryOption[];
  suppliers: string[];
  initial: DespesasInitial;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const api = useExpenseActions({ categories, suppliers });

  const [view, setView] = useState(initial.view);
  const [aba, setAba] = useState<Aba>(initial.aba);
  const [mes, setMes] = useState(initial.mes);
  const [categoria, setCategoria] = useState("");
  const [origem, setOrigem] = useState("");
  const [centro, setCentro] = useState("");
  const [situacao, setSituacao] = useState(initial.situacao);
  const [documento, setDocumento] = useState(initial.documento);
  const [q, setQ] = useState(initial.q);
  const [limit, setLimit] = useState(PAGE_STEP);
  const [showFilters, setShowFilters] = useState(!!(initial.situacao || initial.documento || initial.mes));
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [paying, setPaying] = useState(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);

  const filter = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setLimit(PAGE_STEP);
  };

  const months = useMemo(() => [...new Set(rows.map((r) => r.competenceMonth).filter(Boolean))].sort().reverse(), [rows]);
  const filtersActive = [mes, categoria, origem, centro, situacao, documento, q.trim()].filter(Boolean).length;

  const base = useMemo(() => {
    const needle = searchKey(q.trim());
    return rows.filter((r) => {
      if (mes && r.competenceMonth !== mes) return false;
      if (categoria && String(r.categoryId) !== categoria) return false;
      if (origem && r.fundingSource !== origem) return false;
      if (centro === "none" ? r.costCenter != null : centro && r.costCenter !== centro) return false;
      if (situacao && r.paymentState !== situacao) return false;
      if (documento && r.documentState !== documento) return false;
      if (needle && !searchKey(`${r.code} ${r.description} ${r.supplierName ?? ""}`).includes(needle)) return false;
      return true;
    });
  }, [rows, mes, categoria, origem, centro, situacao, documento, q]);

  const counts = useMemo(() => Object.fromEntries(ABAS.map((a) => [a, base.filter(ABA_MATCH[a]).length])) as Record<Aba, number>, [base]);
  const filtered = useMemo(() => sortFor(aba, base.filter(ABA_MATCH[aba])), [base, aba]);
  const shown = filtered.slice(0, limit);
  const totalCents = filtered.filter((r) => r.status !== "cancelada").reduce((sum, r) => sum + r.amountCents, 0);

  const payableShown = shown.filter(isPayable);
  const chosen = filtered.filter((r) => isPayable(r) && selected.has(r.id));
  const chosenCents = chosen.reduce((sum, r) => sum + r.amountCents, 0);
  const allShownChosen = payableShown.length > 0 && payableShown.every((r) => selected.has(r.id));

  const toggle = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const r of payableShown) {
        if (allShownChosen) next.delete(r.id);
        else next.add(r.id);
      }
      return next;
    });

  function clearFilters() {
    setMes("");
    setCategoria("");
    setOrigem("");
    setCentro("");
    setSituacao("");
    setDocumento("");
    setQ("");
    setLimit(PAGE_STEP);
  }

  const sectionOptions = [
    { value: "despesas" as const, label: t("financeiro.expenses.section.expenses"), count: rows.length },
    { value: "recorrencias" as const, label: t("financeiro.expenses.section.recurrences"), count: recurrences.length },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Segmented label={t("financeiro.expenses.section.label")} value={view} onChange={setView} options={sectionOptions} />
        <div className="flex flex-wrap gap-2">
          <button type="button" className={BTN_SECONDARY} onClick={() => setCategoriesOpen(true)}>
            <Tags className="h-4 w-4" />
            {t("financeiro.categories.manage")}
          </button>
          <button type="button" className={BTN_PRIMARY} onClick={api.create}>
            <Plus className="h-4 w-4" />
            {t("financeiro.expenses.new")}
          </button>
        </div>
      </div>

      {view === "recorrencias" ? (
        <RecurrencesPanel recurrences={recurrences} categories={categories} suppliers={suppliers} />
      ) : (
        <>
          <Segmented<Aba>
            label={t("financeiro.expenses.tabsLabel")}
            value={aba}
            onChange={filter(setAba)}
            options={ABAS.map((a) => ({ value: a, label: t(`financeiro.expenses.tab.${ABA_KEY[a]}`), count: counts[a] }))}
          />

          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0 flex-1 sm:max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  value={q}
                  onChange={(e) => filter(setQ)(e.target.value)}
                  placeholder={t("financeiro.expenses.searchPlaceholder")}
                  aria-label={t("financeiro.expenses.searchPlaceholder")}
                  className={`${FIELD} pl-9`}
                />
              </div>
              <button type="button" className={`${BTN_SECONDARY} lg:hidden`} onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters}>
                <SlidersHorizontal className="h-4 w-4" />
                {t("financeiro.common.filters")}
                {filtersActive > 0 && <span className="rounded-full bg-brand px-1.5 text-xs text-brand-fg">{filtersActive}</span>}
              </button>
              {filtersActive > 0 && (
                <button type="button" className="min-h-11 px-2 text-sm font-medium text-brand-text hover:underline" onClick={clearFilters}>
                  {t("financeiro.common.clearFilters")}
                </button>
              )}
            </div>

            <div className={`${showFilters ? "grid" : "hidden"} gap-3 sm:grid-cols-2 lg:grid lg:grid-cols-4 xl:grid-cols-6`}>
              <FormField label={t("financeiro.expenses.filter.competence")}>
                <select className={FIELD} value={mes} onChange={(e) => filter(setMes)(e.target.value)}>
                  <option value="">{t("financeiro.common.allMonths")}</option>
                  {months.map((m) => (
                    <option key={m} value={m}>
                      {fmtMonth(m)}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label={t("financeiro.expenses.filter.category")}>
                <select className={FIELD} value={categoria} onChange={(e) => filter(setCategoria)(e.target.value)}>
                  <option value="">{t("financeiro.common.all")}</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label={t("financeiro.expenses.filter.funding")}>
                <select className={FIELD} value={origem} onChange={(e) => filter(setOrigem)(e.target.value)}>
                  <option value="">{t("financeiro.common.all")}</option>
                  <option value="empresa">{t("financeiro.funding.empresa")}</option>
                  <option value="socia">{t("financeiro.funding.socia")}</option>
                </select>
              </FormField>
              <FormField label={t("financeiro.expenses.filter.costCenter")}>
                <select className={FIELD} value={centro} onChange={(e) => filter(setCentro)(e.target.value)}>
                  <option value="">{t("financeiro.common.all")}</option>
                  {COST_CENTERS.map((c) => (
                    <option key={c} value={c}>
                      {t(`financeiro.costCenter.${c}`)}
                    </option>
                  ))}
                  <option value="none">{t("financeiro.common.notInformed")}</option>
                </select>
              </FormField>
              <FormField label={t("financeiro.expenses.filter.payment")}>
                <select className={FIELD} value={situacao} onChange={(e) => filter(setSituacao)(e.target.value)}>
                  <option value="">{t("financeiro.common.all")}</option>
                  {PAYMENT_STATES.map((s) => (
                    <option key={s} value={s}>
                      {t(`financeiro.paymentState.${s}`)}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label={t("financeiro.expenses.filter.documents")}>
                <select className={FIELD} value={documento} onChange={(e) => filter(setDocumento)(e.target.value)}>
                  <option value="">{t("financeiro.common.all")}</option>
                  {(["ok", "pendente", "nao_aplicavel"] as const).map((s) => (
                    <option key={s} value={s}>
                      {t(`financeiro.documentState.${s}`)}
                    </option>
                  ))}
                </select>
              </FormField>
            </div>
          </div>

          {chosen.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand/50 bg-brand/5 p-3">
              <p className="text-sm font-medium text-foreground">{t("financeiro.expenses.paid.selected", { count: chosen.length, total: formatCents(chosenCents) })}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={BTN_SECONDARY} onClick={() => setSelected(new Set())}>
                  {t("financeiro.expenses.paid.clear")}
                </button>
                <button type="button" className={BTN_PRIMARY} onClick={() => setPaying(true)}>
                  {t("financeiro.expenses.paid.action")}
                </button>
              </div>
            </div>
          )}

          <p className="text-sm text-muted-foreground" aria-live="polite">
            {t("financeiro.expenses.summary", { count: filtered.length, total: formatCents(totalCents) })}
            {aba === "canceladas" ? "" : ` ${t("financeiro.expenses.summaryNote")}`}
          </p>

          {filtered.length === 0 && <EmptyState>{rows.length === 0 ? t("financeiro.expenses.emptyNone") : t("financeiro.common.noResults")}</EmptyState>}

          {/* Phone and tablet: one card per expense */}
          {filtered.length > 0 && (
            <ul className="space-y-3 lg:hidden">
              {shown.map((r) => (
                <li key={r.id} className={`rounded-xl border border-border bg-surface-1 p-4 ${r.status === "cancelada" ? "opacity-70" : ""}`}>
                  <div className="flex items-start gap-3">
                    {isPayable(r) && (
                      <input
                        type="checkbox"
                        className="mt-1 h-5 w-5 shrink-0 accent-[var(--brand)]"
                        checked={selected.has(r.id)}
                        onChange={() => toggle(r.id)}
                        aria-label={t("financeiro.expenses.selectRow", { code: r.code })}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-muted-foreground">{r.code}</p>
                      <p className={`break-words font-medium text-foreground ${r.status === "cancelada" ? "line-through" : ""}`}>{r.description}</p>
                      <p className="break-words text-xs text-muted-foreground">{[r.supplierName, r.categoryName].filter(Boolean).join(" · ")}</p>
                    </div>
                    <p className="shrink-0 font-semibold text-foreground">{formatCents(r.amountCents)}</p>
                    <ExpenseMenu row={r} api={api} />
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <PaymentBadge state={r.paymentState} />
                    {r.status === "confirmada" && <DocumentBadge state={r.documentState} count={r.documentsCount} />}
                    <FundingLabel source={r.fundingSource} />
                  </div>
                  <dl className="mt-3 grid grid-cols-3 gap-x-3 text-xs">
                    <div>
                      <dt className="text-muted-foreground">{t("financeiro.expenses.col.competence")}</dt>
                      <dd className="text-foreground">{fmtMonth(r.competenceMonth)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("financeiro.expenses.col.date")}</dt>
                      <dd className="text-foreground">{fmtDate(r.expenseDate)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("financeiro.expenses.col.due")}</dt>
                      <dd className="text-foreground">{fmtDate(r.dueDate)}</dd>
                    </div>
                  </dl>
                  {r.paidDate && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {t("financeiro.expenses.paidOn", { date: fmtDate(r.paidDate) })}
                      {r.paymentBatchRef ? ` · ${r.paymentBatchRef}` : ""}
                    </p>
                  )}
                  {r.status === "cancelada" && r.cancelReason && (
                    <p className="mt-2 break-words text-xs text-muted-foreground">{t("financeiro.expenses.cancelledReason", { reason: r.cancelReason })}</p>
                  )}
                </li>
              ))}
            </ul>
          )}

          {/* Desktop: table */}
          {filtered.length > 0 && (
            <div className="hidden overflow-x-auto rounded-xl border border-border lg:block">
              <table className="w-full text-sm">
                <caption className="sr-only">{t("financeiro.expenses.tableCaption")}</caption>
                <thead>
                  <tr className="border-b border-border bg-surface-1 text-left">
                    <th className="w-10 px-3 py-3">
                      {payableShown.length > 0 && (
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-[var(--brand)]"
                          checked={allShownChosen}
                          onChange={toggleAll}
                          aria-label={t("financeiro.expenses.selectAll")}
                        />
                      )}
                    </th>
                    {(["code", "description", "supplier", "category", "competence", "date", "due", "amount", "payment", "documents", "funding"] as const).map((k) => (
                      <th key={k} className="whitespace-nowrap px-3 py-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        {t(`financeiro.expenses.col.${k}`)}
                      </th>
                    ))}
                    <th className="px-3 py-3">
                      <span className="sr-only">{t("financeiro.expenses.col.actions")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.id} className={`border-b border-border align-top transition-colors last:border-0 hover:bg-surface-1/50 ${r.status === "cancelada" ? "text-muted-foreground" : ""}`}>
                      <td className="px-3 py-3">
                        {isPayable(r) && (
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-[var(--brand)]"
                            checked={selected.has(r.id)}
                            onChange={() => toggle(r.id)}
                            aria-label={t("financeiro.expenses.selectRow", { code: r.code })}
                          />
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-xs font-medium">{r.code}</td>
                      <td className="min-w-48 px-3 py-3">
                        <p className={`font-medium ${r.status === "cancelada" ? "line-through" : "text-foreground"}`}>{r.description}</p>
                        {r.status === "cancelada" && r.cancelReason && (
                          <p className="mt-0.5 max-w-xs break-words text-xs">{t("financeiro.expenses.cancelledReason", { reason: r.cancelReason })}</p>
                        )}
                        {r.status === "prevista" && r.recurrenceId != null && <p className="mt-0.5 text-xs text-muted-foreground">{t("financeiro.expenses.fromRecurrence")}</p>}
                      </td>
                      <td className="px-3 py-3">{r.supplierName ?? EM_DASH}</td>
                      <td className="px-3 py-3">{r.categoryName}</td>
                      <td className="whitespace-nowrap px-3 py-3">{fmtMonth(r.competenceMonth)}</td>
                      <td className="whitespace-nowrap px-3 py-3">{fmtDate(r.expenseDate)}</td>
                      <td className="whitespace-nowrap px-3 py-3">{fmtDate(r.dueDate)}</td>
                      <td className="whitespace-nowrap px-3 py-3 font-medium text-foreground">{formatCents(r.amountCents)}</td>
                      <td className="px-3 py-3">
                        <PaymentBadge state={r.paymentState} />
                        {r.paidDate && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            {t("financeiro.expenses.paidOn", { date: fmtDate(r.paidDate) })}
                            {r.paymentBatchRef ? ` · ${r.paymentBatchRef}` : ""}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-3">{r.status === "confirmada" ? <DocumentBadge state={r.documentState} count={r.documentsCount} /> : EM_DASH}</td>
                      <td className="px-3 py-3">
                        <FundingLabel source={r.fundingSource} />
                      </td>
                      <td className="px-3 py-1 text-right">
                        <ExpenseMenu row={r} api={api} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {filtered.length > shown.length && (
            <div className="flex justify-center">
              <button type="button" className={BTN_SECONDARY} onClick={() => setLimit((l) => l + PAGE_STEP)}>
                {t("financeiro.common.showMore", { remaining: filtered.length - shown.length })}
              </button>
            </div>
          )}
        </>
      )}

      {api.dialogs}
      {categoriesOpen && <CategoriesDialog categories={categories} onClose={() => setCategoriesOpen(false)} onChanged={() => router.refresh()} />}
      {paying && (
        <PaidDialog
          ids={chosen.map((r) => r.id)}
          totalCents={chosenCents}
          onClose={() => setPaying(false)}
          onDone={(updated) => {
            const total = chosen.length;
            setPaying(false);
            setSelected(new Set());
            if (updated === total) toast.success(t("financeiro.expenses.paid.done", { updated }));
            else toast.warning(t("financeiro.expenses.paid.doneSome", { updated, total }));
            router.refresh();
          }}
        />
      )}
    </div>
  );
}
