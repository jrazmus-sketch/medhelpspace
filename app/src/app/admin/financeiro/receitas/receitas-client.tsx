"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { CalendarClock, CalendarDays, Info, MoreHorizontal, Paperclip, Search, SlidersHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatCents } from "@/lib/financeiro/rules";
import type { CompetenceRule, RefundEventView, SaleProduct, SaleView, TaxPeriodView } from "@/lib/financeiro/view-types-etapa23";
import { AttachedDocs } from "../_components/attached-docs";
import { EM_DASH, fmtDate, fmtMonth, searchKey } from "../_components/format";
import { productLabel, saleId } from "../_components/sale-id";
import { UploadDialog, type UploadContext } from "../_components/upload-dialog";
import { BTN_PRIMARY, BTN_SECONDARY, EmptyState, FIELD, FormField, LINK_BTN, Segmented, ToneBadge } from "../_components/ui";
import { EstornosPanel } from "./estornos-panel";
import { ApplyRuleDialog, AvailabilityDialog, CompetenceDialog } from "./revenue-dialogs";

export interface ReceitasInitial {
  secao: "vendas" | "estornos";
  competencia: "" | "informada" | "a-informar";
  q: string;
}

const PAGE_STEP = 100;
const money = (c: number | null) => (c == null ? EM_DASH : formatCents(c));

interface Agg {
  count: number;
  cents: number;
  refundedCount: number;
  refundedCents: number;
}
const zero = (): Agg => ({ count: 0, cents: 0, refundedCount: 0, refundedCents: 0 });
function add(map: Map<string, Agg>, key: string, s: SaleView) {
  const a = map.get(key) ?? zero();
  if (s.status === "refunded") {
    a.refundedCount += 1;
    a.refundedCents += s.refundCents ?? s.chargedCents;
  } else {
    a.count += 1;
    a.cents += s.chargedCents;
  }
  map.set(key, a);
}

function SaleMenu({
  sale,
  onCompetence,
  onAvailability,
  onAttach,
}: {
  sale: SaleView;
  onCompetence: () => void;
  onAvailability: () => void;
  onAttach: () => void;
}) {
  const { t } = useTranslation();
  const item = "min-h-11 cursor-pointer gap-2 px-2.5";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("financeiro.revenue.actions.open", { id: saleId(t, sale.product, sale.ref) })}
        className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <MoreHorizontal className="h-5 w-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuItem className={item} onClick={onCompetence}>
          <CalendarDays className="h-4 w-4" />
          {sale.competenceMonth ? t("financeiro.revenue.actions.changeCompetence") : t("financeiro.revenue.actions.setCompetence")}
        </DropdownMenuItem>
        <DropdownMenuItem className={item} onClick={onAvailability}>
          <CalendarClock className="h-4 w-4" />
          {t("financeiro.revenue.actions.availability")}
        </DropdownMenuItem>
        <DropdownMenuItem className={item} onClick={onAttach}>
          <Paperclip className="h-4 w-4" />
          {t("financeiro.revenue.actions.attach")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CompetenceCell({ sale }: { sale: SaleView }) {
  const { t } = useTranslation();
  if (!sale.competenceMonth) return <ToneBadge tone="attention">{t("financeiro.revenue.toInform")}</ToneBadge>;
  return (
    <span title={sale.competenceReason ?? undefined} className="font-medium text-foreground">
      {fmtMonth(sale.competenceMonth)}
    </span>
  );
}

function StatusBadge({ sale }: { sale: SaleView }) {
  const { t } = useTranslation();
  return sale.status === "refunded" ? <ToneBadge tone="danger">{t("financeiro.revenue.status.refunded")}</ToneBadge> : <ToneBadge tone="ok">{t("financeiro.revenue.status.paid")}</ToneBadge>;
}

export function ReceitasClient({
  sales,
  events,
  periods,
  suppliers,
  rule,
  ruleNote,
  initial,
}: {
  sales: SaleView[];
  events: RefundEventView[];
  periods: TaxPeriodView[];
  suppliers: string[];
  rule: CompetenceRule | null;
  ruleNote: string | null;
  initial: ReceitasInitial;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [secao, setSecao] = useState(initial.secao);
  const [q, setQ] = useState(initial.q);
  const [produto, setProduto] = useState("");
  const [mes, setMes] = useState("");
  const [competencia, setCompetencia] = useState<string>(initial.competencia);
  const [situacao, setSituacao] = useState("");
  const [limit, setLimit] = useState(PAGE_STEP);
  const [showFilters, setShowFilters] = useState(!!initial.competencia);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [competenceFor, setCompetenceFor] = useState<SaleView | null>(null);
  const [availabilityFor, setAvailabilityFor] = useState<SaleView | null>(null);
  const [attachFor, setAttachFor] = useState<SaleView | null>(null);
  const [applying, setApplying] = useState(false);

  const filter = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setLimit(PAGE_STEP);
  };
  const months = useMemo(() => [...new Set(sales.map((s) => s.payMonth).filter(Boolean))].sort().reverse(), [sales]);
  const filtersActive = [produto, mes, competencia, situacao, q.trim()].filter(Boolean).length;

  const filtered = useMemo(() => {
    const needle = searchKey(q.trim());
    return sales.filter((s) => {
      if (produto && s.product !== produto) return false;
      if (mes && s.payMonth !== mes) return false;
      if (competencia === "informada" && !s.competenceMonth) return false;
      if (competencia === "a-informar" && s.competenceMonth) return false;
      if (situacao === "paga" && s.status !== "paid") return false;
      if (situacao === "estornada" && s.status !== "refunded") return false;
      if (needle && !searchKey(`${s.ref} ${s.item} ${s.customerName} ${s.nfseNumber ?? ""}`).includes(needle)) return false;
      return true;
    });
  }, [sales, produto, mes, competencia, situacao, q]);
  const shown = filtered.slice(0, limit);

  const totals = useMemo(() => {
    const byProduct = new Map<string, Agg>();
    const byCompetence = new Map<string, Agg>();
    for (const s of filtered) {
      add(byProduct, s.product, s);
      add(byCompetence, s.competenceMonth ?? "", s);
    }
    const competenceKeys = [...byCompetence.keys()].filter((k) => k !== "").sort().reverse();
    if (byCompetence.has("")) competenceKeys.push("");
    return { byProduct, byCompetence, competenceKeys };
  }, [filtered]);

  // The bulk rule only ever applies to sales that still have no competence; it exists only once the rule is recorded.
  const selectable = (s: SaleView) => rule != null && !s.competenceMonth;
  const chosen = filtered.filter((s) => selected.has(s.key) && selectable(s));
  const shownSelectable = shown.filter(selectable);
  const allShownChosen = shownSelectable.length > 0 && shownSelectable.every((s) => selected.has(s.key));
  const toggle = (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const toggleAll = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const s of shownSelectable) {
        if (allShownChosen) next.delete(s.key);
        else next.add(s.key);
      }
      return next;
    });

  function clearFilters() {
    setQ("");
    setProduto("");
    setMes("");
    setCompetencia("");
    setSituacao("");
    setLimit(PAGE_STEP);
  }

  const attachCtx = (s: SaleView): UploadContext => ({
    heading: `${saleId(t, s.product, s.ref)} · ${s.item}`,
    link: { entityType: "receita", entityId: s.key },
    docType: "relatorio_pagbank",
    referenceDate: s.paidDate ?? s.orderDate,
  });
  const done = (key: string) => {
    toast.success(t(key));
    router.refresh();
  };

  const attention = sales.filter((s) => !s.competenceMonth).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Segmented
          label={t("financeiro.revenue.section.label")}
          value={secao}
          onChange={setSecao}
          options={[
            { value: "vendas" as const, label: t("financeiro.revenue.section.sales"), count: sales.length },
            { value: "estornos" as const, label: t("financeiro.revenue.section.refunds"), count: events.filter((e) => e.status === "ativo").length },
          ]}
        />
      </div>

      {secao === "estornos" ? (
        <EstornosPanel events={events} sales={sales} periods={periods} />
      ) : (
        <>
          <div className="flex items-start gap-2 rounded-xl border border-border bg-surface-1 p-4 text-sm text-muted-foreground">
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-1">
              <p>{t("financeiro.revenue.intro")}</p>
              {rule ? (
                <p className="text-foreground">
                  {t("financeiro.revenue.ruleInForce", { rule: t(`financeiro.competenceRule.option.${rule}`) })}
                  {ruleNote ? ` ${t("financeiro.revenue.ruleNote", { note: ruleNote })}` : ""}
                </p>
              ) : (
                <p>
                  {t("financeiro.revenue.ruleAwaiting")}{" "}
                  <Link href="/admin/financeiro/configuracoes" className="inline-flex min-h-11 items-center font-medium text-brand-text hover:underline">
                    {t("financeiro.revenue.ruleLink")}
                  </Link>
                </p>
              )}
              {attention > 0 && <p>{t("financeiro.revenue.toInformCount", { count: attention })}</p>}
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0 flex-1 sm:max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  value={q}
                  onChange={(e) => filter(setQ)(e.target.value)}
                  placeholder={t("financeiro.revenue.searchPlaceholder")}
                  aria-label={t("financeiro.revenue.searchPlaceholder")}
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
            <div className={`${showFilters ? "grid" : "hidden"} gap-3 sm:grid-cols-2 lg:grid lg:grid-cols-4`}>
              <FormField label={t("financeiro.revenue.filter.product")}>
                <select className={FIELD} value={produto} onChange={(e) => filter(setProduto)(e.target.value)}>
                  <option value="">{t("financeiro.common.all")}</option>
                  {(["revalida", "clinact"] as SaleProduct[]).map((p) => (
                    <option key={p} value={p}>
                      {productLabel(t, p)}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label={t("financeiro.revenue.filter.payMonth")}>
                <select className={FIELD} value={mes} onChange={(e) => filter(setMes)(e.target.value)}>
                  <option value="">{t("financeiro.common.allMonths")}</option>
                  {months.map((m) => (
                    <option key={m} value={m}>
                      {fmtMonth(m)}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label={t("financeiro.revenue.filter.competence")}>
                <select className={FIELD} value={competencia} onChange={(e) => filter(setCompetencia)(e.target.value)}>
                  <option value="">{t("financeiro.common.all")}</option>
                  <option value="informada">{t("financeiro.revenue.filter.competenceSet")}</option>
                  <option value="a-informar">{t("financeiro.revenue.toInform")}</option>
                </select>
              </FormField>
              <FormField label={t("financeiro.revenue.filter.status")}>
                <select className={FIELD} value={situacao} onChange={(e) => filter(setSituacao)(e.target.value)}>
                  <option value="">{t("financeiro.common.all")}</option>
                  <option value="paga">{t("financeiro.revenue.status.paid")}</option>
                  <option value="estornada">{t("financeiro.revenue.status.refunded")}</option>
                </select>
              </FormField>
            </div>
          </div>

          {/* Totals of the filtered rows */}
          <section aria-label={t("financeiro.revenue.totals.title")} className="grid gap-3 lg:grid-cols-2">
            <div className="space-y-2 rounded-xl border border-border bg-surface-1 p-4">
              <h2 className="text-sm font-semibold text-foreground">{t("financeiro.revenue.totals.byProduct")}</h2>
              {totals.byProduct.size === 0 ? (
                <p className="text-sm text-muted-foreground">{EM_DASH}</p>
              ) : (
                <ul className="divide-y divide-border">
                  {([...totals.byProduct.entries()] as [SaleProduct, Agg][]).map(([p, a]) => (
                    <TotalLine key={p} label={productLabel(t, p)} agg={a} />
                  ))}
                </ul>
              )}
            </div>
            <div className="space-y-2 rounded-xl border border-border bg-surface-1 p-4">
              <h2 className="text-sm font-semibold text-foreground">{t("financeiro.revenue.totals.byCompetence")}</h2>
              {totals.competenceKeys.length === 0 ? (
                <p className="text-sm text-muted-foreground">{EM_DASH}</p>
              ) : (
                <ul className="max-h-64 divide-y divide-border overflow-y-auto">
                  {totals.competenceKeys.map((k) => (
                    <TotalLine key={k || "none"} label={k ? fmtMonth(k) : t("financeiro.revenue.toInform")} agg={totals.byCompetence.get(k)!} />
                  ))}
                </ul>
              )}
            </div>
          </section>

          {rule && chosen.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand/50 bg-brand/5 p-3">
              <p className="text-sm font-medium text-foreground">{t("financeiro.revenue.bulk.selected", { count: chosen.length })}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={BTN_SECONDARY} onClick={() => setSelected(new Set())}>
                  {t("financeiro.revenue.bulk.clear")}
                </button>
                <button type="button" className={BTN_PRIMARY} onClick={() => setApplying(true)}>
                  {t("financeiro.revenue.bulk.apply")}
                </button>
              </div>
            </div>
          )}

          <p className="text-sm text-muted-foreground" aria-live="polite">
            {t("financeiro.revenue.summary", { count: filtered.length })}
          </p>

          {filtered.length === 0 && <EmptyState>{sales.length === 0 ? t("financeiro.revenue.emptyNone") : t("financeiro.common.noResults")}</EmptyState>}

          {/* Phone and tablet: one card per sale */}
          {filtered.length > 0 && (
            <ul className="space-y-3 lg:hidden">
              {shown.map((s) => (
                <li key={s.key} className="rounded-xl border border-border bg-surface-1 p-4">
                  <div className="flex items-start gap-3">
                    {selectable(s) && (
                      <input
                        type="checkbox"
                        className="mt-1 h-5 w-5 shrink-0 accent-[var(--brand)]"
                        checked={selected.has(s.key)}
                        onChange={() => toggle(s.key)}
                        aria-label={t("financeiro.revenue.selectRow", { id: saleId(t, s.product, s.ref) })}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-muted-foreground">
                        {saleId(t, s.product, s.ref)} · {productLabel(t, s.product)}
                      </p>
                      <p className="break-words font-medium text-foreground">{s.item}</p>
                      <p className="break-words text-xs text-muted-foreground">{s.customerName}</p>
                    </div>
                    <p className="shrink-0 font-semibold text-foreground">{formatCents(s.chargedCents)}</p>
                    <SaleMenu sale={s} onCompetence={() => setCompetenceFor(s)} onAvailability={() => setAvailabilityFor(s)} onAttach={() => setAttachFor(s)} />
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <StatusBadge sale={s} />
                    {s.operation2026 && (
                      <ToneBadge tone="dashed" title={t("financeiro.revenue.operation2026Hint")}>
                        {t("financeiro.revenue.operation2026")}
                      </ToneBadge>
                    )}
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                    <Pair label={t("financeiro.revenue.col.orderDate")} value={fmtDate(s.orderDate)} />
                    <Pair label={t("financeiro.revenue.col.paidDate")} value={fmtDate(s.paidDate)} />
                    <Pair label={t("financeiro.revenue.col.competence")} value={<CompetenceCell sale={s} />} />
                    <Pair label={t("financeiro.revenue.col.available")} value={fmtDate(s.availableDate)} />
                    <Pair label={t("financeiro.revenue.col.base")} value={money(s.baseCents)} />
                    <Pair label={t("financeiro.revenue.col.discount")} value={money(s.discountCents)} />
                    <Pair label={t("financeiro.revenue.col.interest")} value={money(s.interestCents)} />
                    <Pair label={t("financeiro.revenue.col.nfse")} value={s.nfseNumber ?? EM_DASH} />
                  </dl>
                  {s.revenueDocs.length > 0 && (
                    <div className="mt-3">
                      <AttachedDocs docs={s.revenueDocs} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {/* Desktop: table, scrolling sideways inside its own container */}
          {filtered.length > 0 && (
            <div className="hidden overflow-x-auto rounded-xl border border-border lg:block">
              <table className="w-full text-sm">
                <caption className="sr-only">{t("financeiro.revenue.tableCaption")}</caption>
                <thead>
                  <tr className="border-b border-border bg-surface-1 text-left">
                    <th className="w-10 px-3 py-3">
                      {shownSelectable.length > 0 && (
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-[var(--brand)]"
                          checked={allShownChosen}
                          onChange={toggleAll}
                          aria-label={t("financeiro.revenue.selectAll")}
                        />
                      )}
                    </th>
                    {(["id", "product", "item", "orderDate", "paidDate", "competence", "operation2026", "base", "discount", "interest", "charged", "nfse", "available"] as const).map((k) => (
                      <th key={k} className="whitespace-nowrap px-3 py-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        {t(`financeiro.revenue.col.${k}`)}
                      </th>
                    ))}
                    <th className="px-3 py-3">
                      <span className="sr-only">{t("financeiro.revenue.col.actions")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((s) => (
                    <tr key={s.key} className="border-b border-border align-top transition-colors last:border-0 hover:bg-surface-1/50">
                      <td className="px-3 py-3">
                        {selectable(s) && (
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-[var(--brand)]"
                            checked={selected.has(s.key)}
                            onChange={() => toggle(s.key)}
                            aria-label={t("financeiro.revenue.selectRow", { id: saleId(t, s.product, s.ref) })}
                          />
                        )}
                      </td>
                      <td className="min-w-44 px-3 py-3">
                        <p className="whitespace-nowrap text-xs font-medium text-foreground" title={s.ref}>
                          {saleId(t, s.product, s.ref)}
                        </p>
                        <p className="max-w-56 break-words text-xs text-muted-foreground">{s.customerName}</p>
                        <div className="mt-1">
                          <StatusBadge sale={s} />
                        </div>
                        {s.revenueDocs.length > 0 && (
                          <div className="mt-1.5">
                            <AttachedDocs docs={s.revenueDocs} />
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3">{productLabel(t, s.product)}</td>
                      <td className="min-w-40 max-w-56 break-words px-3 py-3">{s.item}</td>
                      <td className="whitespace-nowrap px-3 py-3">{fmtDate(s.orderDate)}</td>
                      <td className="whitespace-nowrap px-3 py-3">{fmtDate(s.paidDate)}</td>
                      <td className="whitespace-nowrap px-3 py-3">
                        <CompetenceCell sale={s} />
                      </td>
                      <td className="px-3 py-3">
                        {s.operation2026 ? (
                          <ToneBadge tone="dashed" title={t("financeiro.revenue.operation2026Hint")}>
                            {t("financeiro.revenue.yes")}
                          </ToneBadge>
                        ) : (
                          EM_DASH
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3">{money(s.baseCents)}</td>
                      <td className="whitespace-nowrap px-3 py-3">{money(s.discountCents)}</td>
                      <td className="whitespace-nowrap px-3 py-3">{money(s.interestCents)}</td>
                      <td className="whitespace-nowrap px-3 py-3 font-medium text-foreground">{formatCents(s.chargedCents)}</td>
                      <td className="whitespace-nowrap px-3 py-3">{s.nfseNumber ?? EM_DASH}</td>
                      <td className="whitespace-nowrap px-3 py-3">{fmtDate(s.availableDate)}</td>
                      <td className="px-3 py-1 text-right">
                        <SaleMenu sale={s} onCompetence={() => setCompetenceFor(s)} onAvailability={() => setAvailabilityFor(s)} onAttach={() => setAttachFor(s)} />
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

          <p className="text-sm">
            <Link href="/admin/financeiro/notas-fiscais" className={LINK_BTN}>
              {t("financeiro.revenue.invoicesLink")}
            </Link>
          </p>
        </>
      )}

      {competenceFor && (
        <CompetenceDialog
          sale={competenceFor}
          onClose={() => setCompetenceFor(null)}
          onDone={(cleared) => {
            setCompetenceFor(null);
            done(cleared ? "financeiro.revenue.competenceDialog.cleared" : "financeiro.revenue.competenceDialog.saved");
          }}
        />
      )}
      {availabilityFor && (
        <AvailabilityDialog
          sale={availabilityFor}
          onClose={() => setAvailabilityFor(null)}
          onDone={() => {
            setAvailabilityFor(null);
            done("financeiro.revenue.availabilityDialog.saved");
          }}
        />
      )}
      {attachFor && <UploadDialog ctx={attachCtx(attachFor)} suppliers={suppliers} onClose={() => setAttachFor(null)} />}
      {applying && rule && (
        <ApplyRuleDialog
          rule={rule}
          keys={chosen.map((s) => s.key)}
          onClose={() => setApplying(false)}
          onDone={({ applied, skipped }) => {
            setApplying(false);
            setSelected(new Set());
            if (skipped === 0) toast.success(t("financeiro.revenue.applyDialog.done", { applied }));
            else toast.warning(t("financeiro.revenue.applyDialog.doneSome", { applied, skipped }));
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

function Pair({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-foreground">{value}</dd>
    </div>
  );
}

function TotalLine({ label, agg }: { label: string; agg: Agg }) {
  const { t } = useTranslation();
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2 text-sm">
      <span className="font-medium text-foreground">{label}</span>
      <span className="text-right text-foreground">
        {t("financeiro.revenue.totals.line", { count: agg.count, total: formatCents(agg.cents) })}
        {agg.refundedCount > 0 && (
          <span className="block text-xs text-muted-foreground">
            {t("financeiro.revenue.totals.refunded", { count: agg.refundedCount, total: formatCents(agg.refundedCents) })}
          </span>
        )}
      </span>
    </li>
  );
}
