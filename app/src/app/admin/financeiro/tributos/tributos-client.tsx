"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { CalendarPlus, Info, Pencil, Plus, RefreshCw, Paperclip } from "lucide-react";
import { generateTaxPeriods } from "@/actions/financeiro-tributos";
import { formatCents } from "@/lib/financeiro/rules";
import { TAX_SITUATIONS, type TaxPeriodView, type TaxSituation, type TaxYearView } from "@/lib/financeiro/view-types-etapa23";
import { AttachedDocs } from "../_components/attached-docs";
import { EM_DASH, fmtDate, fmtMonth } from "../_components/format";
import { UploadDialog, type UploadContext } from "../_components/upload-dialog";
import { BTN_PRIMARY, BTN_SECONDARY, EmptyState, ErrorAlert, FIELD, FormField, Spinner, ToneBadge, errorText, type Tone } from "../_components/ui";
import { AddMonthDialog, PeriodDialog, YearDialog } from "./tax-dialogs";

export interface TributosInitial {
  situacao: string;
  ano: string;
}

const PAGE_STEP = 36;
const SITUATION_TONE: Record<TaxSituation, Tone> = {
  sem_movimento: "faded",
  apuracao_pendente: "attention",
  a_vencer: "neutral",
  pago: "ok",
  em_atraso: "danger",
};

function Pair({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm text-foreground">{children}</dd>
    </div>
  );
}

export function TributosClient({
  periods,
  years,
  suppliers,
  initial,
}: {
  periods: TaxPeriodView[];
  years: TaxYearView[];
  suppliers: string[];
  initial: TributosInitial;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [situacao, setSituacao] = useState(initial.situacao);
  const [ano, setAno] = useState(initial.ano);
  const [limit, setLimit] = useState(PAGE_STEP);
  const [generating, setGenerating] = useState(false);
  const [openingMissing, setOpeningMissing] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TaxPeriodView | null>(null);
  const [yearFor, setYearFor] = useState<TaxYearView | "new" | null>(null);
  const [upload, setUpload] = useState<UploadContext | null>(null);

  const yearsInList = useMemo(() => [...new Set(periods.map((p) => p.competenceMonth.slice(0, 4)))].sort().reverse(), [periods]);
  const filtered = useMemo(
    () =>
      periods.filter((p) => {
        if (ano && !p.competenceMonth.startsWith(ano)) return false;
        if (situacao === "pendencia") return p.hasPendency;
        if (situacao && p.situation !== situacao) return false;
        return true;
      }),
    [periods, ano, situacao],
  );
  const shown = filtered.slice(0, limit);
  const pendencies = periods.filter((p) => p.hasPendency).length;
  const overdue = periods.filter((p) => p.situation === "em_atraso").length;

  async function generate() {
    setGenerating(true);
    setGenError(null);
    setOpeningMissing(false);
    try {
      const res = await generateTaxPeriods();
      if (!res.ok) {
        if (res.error === "opening_date_missing") setOpeningMissing(true);
        else setGenError(errorText(t, res.error));
        return;
      }
      if (res.created > 0) toast.success(t("financeiro.taxes.generated", { count: res.created }));
      else toast.info(t("financeiro.taxes.generatedNone"));
      router.refresh();
    } catch {
      setGenError(errorText(t, "unknown"));
    } finally {
      setGenerating(false);
    }
  }

  const done = (key: string) => {
    toast.success(t(key));
    router.refresh();
  };
  const periodUpload = (p: TaxPeriodView, docType?: string): UploadContext => ({
    heading: `${p.code} · ${fmtMonth(p.competenceMonth)}`,
    link: { entityType: "tributo", entityId: String(p.id) },
    docType,
    competenceMonth: p.competenceMonth,
  });
  const yearUpload = (y: TaxYearView): UploadContext => ({
    heading: y.code,
    link: { entityType: "tributo_anual", entityId: String(y.id) },
    docType: "defis",
  });

  return (
    <div className="space-y-8">
      <div className="flex items-start gap-2 rounded-xl border border-border bg-surface-1 p-4 text-sm text-muted-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="space-y-1">
          <p>{t("financeiro.taxes.intro")}</p>
          <p>{t("financeiro.taxes.introHistory")}</p>
        </div>
      </div>

      <section aria-labelledby="fin-tax-months" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="fin-tax-months" className="text-base font-semibold text-foreground">
              {t("financeiro.taxes.monthsTitle")}
            </h2>
            <p className="text-sm text-muted-foreground">{t("financeiro.taxes.summary", { count: periods.length, pendencies, overdue })}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BTN_SECONDARY} onClick={generate} disabled={generating}>
              {generating ? <Spinner /> : <RefreshCw className="h-4 w-4" />}
              {t("financeiro.taxes.generate")}
            </button>
            <button type="button" className={BTN_PRIMARY} onClick={() => setAdding(true)}>
              <CalendarPlus className="h-4 w-4" />
              {t("financeiro.taxes.addMonth.button")}
            </button>
          </div>
        </div>

        {openingMissing && (
          <ErrorAlert>
            {t("financeiro.errors.opening_date_missing")}{" "}
            <Link href="/admin/financeiro/configuracoes" className="font-medium text-brand-text underline">
              {t("financeiro.taxes.openSettings")}
            </Link>
          </ErrorAlert>
        )}
        {genError && <ErrorAlert>{genError}</ErrorAlert>}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <FormField label={t("financeiro.taxes.filter.year")}>
            <select
              className={FIELD}
              value={ano}
              onChange={(e) => {
                setAno(e.target.value);
                setLimit(PAGE_STEP);
              }}
            >
              <option value="">{t("financeiro.common.all")}</option>
              {yearsInList.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label={t("financeiro.taxes.filter.situation")}>
            <select
              className={FIELD}
              value={situacao}
              onChange={(e) => {
                setSituacao(e.target.value);
                setLimit(PAGE_STEP);
              }}
            >
              <option value="">{t("financeiro.common.all")}</option>
              <option value="pendencia">{t("financeiro.taxes.filter.pendency")}</option>
              {TAX_SITUATIONS.map((s) => (
                <option key={s} value={s}>
                  {t(`financeiro.taxes.situation.${s}`)}
                </option>
              ))}
            </select>
          </FormField>
        </div>

        {periods.length === 0 ? (
          <EmptyState>{t("financeiro.taxes.emptyNone")}</EmptyState>
        ) : filtered.length === 0 ? (
          <EmptyState>{t("financeiro.common.noResults")}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {shown.map((p) => (
              <li key={p.id} className="rounded-xl border border-border bg-surface-1 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-muted-foreground">{p.code}</p>
                    <p className="text-base font-semibold text-foreground">{fmtMonth(p.competenceMonth)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <ToneBadge tone={SITUATION_TONE[p.situation]}>{t(`financeiro.taxes.situation.${p.situation}`)}</ToneBadge>
                    {p.retificationInProgress && <ToneBadge tone="attention">{t("financeiro.taxes.retificationBadge")}</ToneBadge>}
                    {p.cashRegimeHistory && (
                      <ToneBadge tone="dashed" title={t("financeiro.taxes.cashHistoryHint")}>
                        {t("financeiro.taxes.cashHistory")}
                      </ToneBadge>
                    )}
                  </div>
                </div>

                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
                  <Pair label={t("financeiro.taxes.col.official")}>
                    {p.officialAmountCents != null ? formatCents(p.officialAmountCents) : <span className="text-muted-foreground">{t("financeiro.taxes.toInform")}</span>}
                  </Pair>
                  <Pair label={t("financeiro.taxes.col.due")}>{fmtDate(p.dueDate)}</Pair>
                  <Pair label={t("financeiro.taxes.col.paidDate")}>{fmtDate(p.paidDate)}</Pair>
                  <Pair label={t("financeiro.taxes.col.paidAmount")}>{p.paidAmountCents != null ? formatCents(p.paidAmountCents) : EM_DASH}</Pair>
                </dl>

                <div className="mt-3 space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">{t("financeiro.taxes.col.missing")}</p>
                  {p.missingDocs.length === 0 ? (
                    <ToneBadge tone="ok">{t("financeiro.taxes.docsComplete")}</ToneBadge>
                  ) : (
                    <ul className="flex flex-wrap gap-2">
                      {p.missingDocs.map((d) => (
                        <li key={d}>
                          <button
                            type="button"
                            onClick={() => setUpload(periodUpload(p, d))}
                            title={t("financeiro.taxes.attachType", { type: t(`financeiro.docType.${d}`, { defaultValue: d }) })}
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-dashed border-amber-500/60 bg-amber-100 px-3 py-1.5 text-xs font-medium text-amber-950 hover:opacity-90 dark:bg-amber-900/20 dark:text-amber-100"
                          >
                            <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                            {t(`financeiro.docType.${d}`, { defaultValue: d })}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <AttachedDocs docs={p.docs} />
                </div>

                {p.notes && <p className="mt-3 break-words text-xs text-muted-foreground">{p.notes}</p>}

                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className={BTN_SECONDARY} onClick={() => setEditing(p)}>
                    <Pencil className="h-4 w-4" />
                    {t("financeiro.taxes.edit")}
                  </button>
                  <button type="button" className={BTN_SECONDARY} onClick={() => setUpload(periodUpload(p))}>
                    <Paperclip className="h-4 w-4" />
                    {t("financeiro.taxes.attach")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {filtered.length > shown.length && (
          <div className="flex justify-center">
            <button type="button" className={BTN_SECONDARY} onClick={() => setLimit((l) => l + PAGE_STEP)}>
              {t("financeiro.common.showMore", { remaining: filtered.length - shown.length })}
            </button>
          </div>
        )}
      </section>

      <section aria-labelledby="fin-tax-years" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="fin-tax-years" className="text-base font-semibold text-foreground">
              {t("financeiro.taxes.yearsTitle")}
            </h2>
            <p className="max-w-2xl text-sm text-muted-foreground">{t("financeiro.taxes.yearsHint")}</p>
          </div>
          <button type="button" className={BTN_PRIMARY} onClick={() => setYearFor("new")}>
            <Plus className="h-4 w-4" />
            {t("financeiro.taxes.newYear")}
          </button>
        </div>
        {years.length === 0 ? (
          <EmptyState>{t("financeiro.taxes.yearsEmpty")}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {years.map((y) => (
              <li key={y.id} className="rounded-xl border border-border bg-surface-1 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-muted-foreground">{y.code}</p>
                    <p className="text-base font-semibold text-foreground">{y.year}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={BTN_SECONDARY} onClick={() => setYearFor(y)}>
                      <Pencil className="h-4 w-4" />
                      {t("financeiro.taxes.editYear")}
                    </button>
                    <button type="button" className={BTN_SECONDARY} onClick={() => setUpload(yearUpload(y))}>
                      <Paperclip className="h-4 w-4" />
                      {t("financeiro.taxes.attach")}
                    </button>
                  </div>
                </div>
                {y.notes && <p className="mt-2 break-words text-sm text-muted-foreground">{y.notes}</p>}
                <div className="mt-3">
                  <AttachedDocs docs={y.docs} emptyLabel />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {adding && (
        <AddMonthDialog
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            done("financeiro.taxes.addMonth.done");
          }}
        />
      )}
      {editing && (
        <PeriodDialog
          period={editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            done("financeiro.taxes.periodDialog.saved");
          }}
        />
      )}
      {yearFor && (
        <YearDialog
          year={yearFor === "new" ? null : yearFor}
          onClose={() => setYearFor(null)}
          onDone={() => {
            setYearFor(null);
            done("financeiro.taxes.yearDialog.saved");
          }}
        />
      )}
      {upload && <UploadDialog ctx={upload} suppliers={suppliers} onClose={() => setUpload(null)} />}
    </div>
  );
}
