"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { Ban, FileCheck2, MoreHorizontal, Pencil, Plus, RefreshCw } from "lucide-react";
import { saveRefundEvent, setRefundFiscal, syncRefundEvents, voidRefundEvent } from "@/actions/financeiro-receitas";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { formatCents, isDateKey, parseBRLToCents } from "@/lib/financeiro/rules";
import {
  REFUND_FISCAL_STATES,
  REFUND_KINDS,
  type RefundEventView,
  type RefundFiscalState,
  type RefundKindValue,
  type SaleView,
  type TaxPeriodView,
} from "@/lib/financeiro/view-types-etapa23";
import { centsToInput, EM_DASH, fmtDate, fmtMonth } from "../_components/format";
import { productLabel, saleId } from "../_components/sale-id";
import { SalePicker, saleSummary } from "../_components/sale-picker";
import { BTN_PRIMARY, BTN_SECONDARY, EmptyState, ErrorAlert, FIELD, FormField, ModalShell, ReasonDialog, Spinner, ToneBadge, errorText } from "../_components/ui";

// Refunds and chargebacks (plan v3 item 5): every event is recorded APART from the sale, which is never edited. The
// financial effect belongs to the month the refund happened; the fiscal effect stays "Ajuste fiscal a definir" until
// a person records the treatment the accountant defines (never applied automatically).

function RefundFormDialog({
  event,
  sales,
  onClose,
  onDone,
}: {
  /** null = a new manual event. */
  event: RefundEventView | null;
  sales: SaleView[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [saleKey, setSaleKey] = useState(event?.saleKey ?? "");
  const [kind, setKind] = useState<RefundKindValue>(event?.kind ?? "estorno_parcial");
  const [date, setDate] = useState(event?.eventDate ?? "");
  const [amount, setAmount] = useState(event?.amountCents != null ? centsToInput(event.amountCents) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sale = sales.find((s) => s.key === (event?.saleKey ?? saleKey));

  async function submit() {
    const key = event?.saleKey ?? saleKey;
    if (!key) return setError(errorText(t, "link_invalid"));
    if (date && !isDateKey(date)) return setError(errorText(t, "date_invalid"));
    let cents: number | null = null;
    if (amount.trim()) {
      cents = parseBRLToCents(amount);
      if (cents == null) return setError(errorText(t, "amount_invalid"));
    }
    setBusy(true);
    setError(null);
    try {
      const res = await saveRefundEvent({ id: event?.id ?? null, saleKey: key, kind, eventDate: date || null, amountCents: cents });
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
      title={event ? t("financeiro.refunds.form.titleEdit") : t("financeiro.refunds.form.titleNew")}
      subtitle={sale ? saleSummary(t, sale) : undefined}
      onClose={onClose}
      busy={busy}
      size="lg"
      footer={
        <>
          <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </button>
          <button type="button" className={BTN_PRIMARY} onClick={submit} disabled={busy || (!event && !saleKey)}>
            {busy && <Spinner />}
            {t("common.save")}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">{event ? t("financeiro.refunds.form.hintEdit") : t("financeiro.refunds.form.hintNew")}</p>
      {!event && <SalePicker label={t("financeiro.refunds.form.sale")} sales={sales} value={saleKey} onChange={setSaleKey} disabled={busy} required />}
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label={t("financeiro.refunds.form.kind")} required className="sm:col-span-2">
          <select className={FIELD} value={kind} onChange={(e) => setKind(e.target.value as RefundKindValue)} disabled={busy}>
            {REFUND_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`financeiro.refunds.kind.${k}`)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label={t("financeiro.refunds.form.date")} hint={t("financeiro.refunds.form.dateHint")}>
          <input type="date" className={FIELD} value={date} onChange={(e) => setDate(e.target.value)} disabled={busy} />
        </FormField>
        <FormField label={t("financeiro.refunds.form.amount")} hint={t("financeiro.refunds.form.amountHint")}>
          <input className={FIELD} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" disabled={busy} />
        </FormField>
      </div>
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}

function FiscalDialog({ event, sale, periods, onClose, onDone }: { event: RefundEventView; sale: SaleView | undefined; periods: TaxPeriodView[]; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const [state, setState] = useState<RefundFiscalState>(event.fiscalState);
  const [note, setNote] = useState(event.fiscalNote ?? "");
  const [periodId, setPeriodId] = useState(event.fiscalPeriodId != null ? String(event.fiscalPeriodId) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsNote = state !== "a_definir";

  async function submit() {
    if (needsNote && note.trim().length < 3) return setError(errorText(t, "reason_required"));
    setBusy(true);
    setError(null);
    try {
      const res = await setRefundFiscal(event.id, state, note.trim() || null, periodId ? Number(periodId) : null);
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
      title={t("financeiro.refunds.fiscalDialog.title")}
      subtitle={sale ? saleSummary(t, sale) : event.saleKey}
      onClose={onClose}
      busy={busy}
      size="lg"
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
      <p className="text-sm text-muted-foreground">{t("financeiro.refunds.fiscalDialog.hint")}</p>
      <FormField label={t("financeiro.refunds.fiscalDialog.state")} required>
        <select className={FIELD} value={state} onChange={(e) => setState(e.target.value as RefundFiscalState)} disabled={busy}>
          {REFUND_FISCAL_STATES.map((s) => (
            <option key={s} value={s}>
              {t(`financeiro.refunds.fiscal.${s}`)}
            </option>
          ))}
        </select>
      </FormField>
      <FormField label={t("financeiro.refunds.fiscalDialog.note")} required={needsNote} hint={needsNote ? t("financeiro.refunds.fiscalDialog.noteHint") : undefined}>
        <textarea className={`${FIELD} min-h-24`} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} disabled={busy} />
      </FormField>
      <FormField label={t("financeiro.refunds.fiscalDialog.period")} hint={t("financeiro.refunds.fiscalDialog.periodHint")}>
        <select className={FIELD} value={periodId} onChange={(e) => setPeriodId(e.target.value)} disabled={busy}>
          <option value="">{t("financeiro.refunds.fiscalDialog.noPeriod")}</option>
          {periods.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} · {fmtMonth(p.competenceMonth)}
            </option>
          ))}
        </select>
      </FormField>
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}

export function EstornosPanel({ events, sales, periods }: { events: RefundEventView[]; sales: SaleView[]; periods: TaxPeriodView[] }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [syncing, setSyncing] = useState(false);
  const [showVoided, setShowVoided] = useState(false);
  const [form, setForm] = useState<RefundEventView | "new" | null>(null);
  const [fiscalFor, setFiscalFor] = useState<RefundEventView | null>(null);
  const [voidFor, setVoidFor] = useState<RefundEventView | null>(null);

  const salesByKey = useMemo(() => new Map(sales.map((s) => [s.key, s])), [sales]);
  const voidedCount = events.filter((e) => e.status === "anulado").length;
  const shown = events.filter((e) => showVoided || e.status === "ativo");

  async function sync() {
    setSyncing(true);
    try {
      const res = await syncRefundEvents();
      if (!res.ok) return void toast.error(errorText(t, res.error));
      if (res.created > 0) toast.success(t("financeiro.refunds.syncDone", { count: res.created }));
      else if (res.failed === 0) toast.info(t("financeiro.refunds.syncNone"));
      if (res.failed > 0) toast.error(t("financeiro.refunds.syncFailed", { count: res.failed }));
      router.refresh();
    } catch {
      toast.error(errorText(t, "unknown"));
    } finally {
      setSyncing(false);
    }
  }

  const done = (key: string) => {
    toast.success(t(key));
    router.refresh();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-sm text-muted-foreground">{t("financeiro.refunds.intro")}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={BTN_SECONDARY} onClick={sync} disabled={syncing}>
            {syncing ? <Spinner /> : <RefreshCw className="h-4 w-4" />}
            {t("financeiro.refunds.sync")}
          </button>
          <button type="button" className={BTN_PRIMARY} onClick={() => setForm("new")}>
            <Plus className="h-4 w-4" />
            {t("financeiro.refunds.new")}
          </button>
        </div>
      </div>

      {voidedCount > 0 && (
        <label className="flex min-h-11 items-center gap-2 text-sm text-foreground">
          <input type="checkbox" className="h-5 w-5 accent-[var(--brand)]" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} />
          {t("financeiro.refunds.showVoided", { count: voidedCount })}
        </label>
      )}

      {shown.length === 0 ? (
        <EmptyState>{t("financeiro.refunds.empty")}</EmptyState>
      ) : (
        <ul className="space-y-3">
          {shown.map((e) => {
            const sale = salesByKey.get(e.saleKey);
            const voided = e.status === "anulado";
            return (
              <li key={e.id} className={`rounded-xl border border-border bg-surface-1 p-4 ${voided ? "opacity-70" : ""}`}>
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-muted-foreground">
                      {sale ? `${saleId(t, sale.product, sale.ref)} · ${productLabel(t, sale.product)}` : e.saleKey}
                    </p>
                    <p className={`break-words font-medium text-foreground ${voided ? "line-through" : ""}`}>{sale?.item ?? EM_DASH}</p>
                    {sale && <p className="break-words text-xs text-muted-foreground">{sale.customerName}</p>}
                  </div>
                  <p className="shrink-0 font-semibold text-foreground">{e.amountCents != null ? formatCents(e.amountCents) : t("financeiro.refunds.toConfirm")}</p>
                  {!voided && (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        aria-label={t("financeiro.refunds.actions.open")}
                        className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <MoreHorizontal className="h-5 w-5" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-64">
                        <DropdownMenuItem className="min-h-11 cursor-pointer gap-2 px-2.5" onClick={() => setForm(e)}>
                          <Pencil className="h-4 w-4" />
                          {t("financeiro.refunds.actions.edit")}
                        </DropdownMenuItem>
                        <DropdownMenuItem className="min-h-11 cursor-pointer gap-2 px-2.5" onClick={() => setFiscalFor(e)}>
                          <FileCheck2 className="h-4 w-4" />
                          {t("financeiro.refunds.actions.fiscal")}
                        </DropdownMenuItem>
                        {e.origin === "manual" && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" className="min-h-11 cursor-pointer gap-2 px-2.5" onClick={() => setVoidFor(e)}>
                              <Ban className="h-4 w-4" />
                              {t("financeiro.refunds.actions.void")}
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <ToneBadge tone="brand">{t(`financeiro.refunds.kind.${e.kind}`)}</ToneBadge>
                  <ToneBadge tone={e.fiscalState === "a_definir" ? "attention" : "ok"}>{t(`financeiro.refunds.fiscal.${e.fiscalState}`)}</ToneBadge>
                  {e.fiscalPeriodCode && <ToneBadge tone="neutral">{e.fiscalPeriodCode}</ToneBadge>}
                  {voided && <ToneBadge tone="faded">{t("financeiro.refunds.voided")}</ToneBadge>}
                </div>

                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs sm:grid-cols-4">
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.refunds.col.date")}</dt>
                    <dd className="text-foreground">
                      {e.eventDate ? fmtDate(e.eventDate) : <ToneBadge tone="attention">{t("financeiro.refunds.toConfirm")}</ToneBadge>}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.refunds.col.origin")}</dt>
                    <dd className="text-foreground">{t(`financeiro.refunds.origin.${e.origin}`)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.refunds.col.saleAmount")}</dt>
                    <dd className="text-foreground">{sale ? formatCents(sale.chargedCents) : EM_DASH}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("financeiro.refunds.col.saleCompetence")}</dt>
                    <dd className="text-foreground">{sale?.competenceMonth ? fmtMonth(sale.competenceMonth) : t("financeiro.revenue.toInform")}</dd>
                  </div>
                </dl>
                {e.fiscalNote && <p className="mt-2 break-words text-xs text-muted-foreground">{t("financeiro.refunds.fiscalNote", { note: e.fiscalNote })}</p>}
                {voided && e.voidReason && <p className="mt-2 break-words text-xs text-muted-foreground">{t("financeiro.refunds.voidReason", { reason: e.voidReason })}</p>}
              </li>
            );
          })}
        </ul>
      )}

      {form && (
        <RefundFormDialog
          event={form === "new" ? null : form}
          sales={sales}
          onClose={() => setForm(null)}
          onDone={() => {
            setForm(null);
            done("financeiro.refunds.form.saved");
          }}
        />
      )}
      {fiscalFor && (
        <FiscalDialog
          event={fiscalFor}
          sale={salesByKey.get(fiscalFor.saleKey)}
          periods={periods}
          onClose={() => setFiscalFor(null)}
          onDone={() => {
            setFiscalFor(null);
            done("financeiro.refunds.fiscalDialog.saved");
          }}
        />
      )}
      {voidFor && (
        <ReasonDialog
          title={t("financeiro.refunds.voidDialog.title")}
          subtitle={salesByKey.get(voidFor.saleKey) ? saleSummary(t, salesByKey.get(voidFor.saleKey)!) : voidFor.saleKey}
          description={t("financeiro.refunds.voidDialog.description")}
          label={t("financeiro.refunds.voidDialog.reason")}
          confirmLabel={t("financeiro.refunds.voidDialog.confirm")}
          destructive
          onConfirm={(reason) => voidRefundEvent(voidFor.id, reason)}
          onClose={() => setVoidFor(null)}
          onDone={() => {
            setVoidFor(null);
            done("financeiro.refunds.voidDialog.done");
          }}
        />
      )}
    </div>
  );
}
