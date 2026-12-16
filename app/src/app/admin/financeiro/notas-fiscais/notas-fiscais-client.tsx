"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { toast } from "sonner";
import { Ban, Download, ExternalLink, Info, Paperclip, Plus, Search } from "lucide-react";
import { voidNfseSubstitution } from "@/actions/financeiro-tributos";
import { isDateKey } from "@/lib/financeiro/rules";
import type { SaleView, SubstitutionView } from "@/lib/financeiro/view-types-etapa23";
import { AttachedDocs } from "../_components/attached-docs";
import { EM_DASH, fmtDate, searchKey } from "../_components/format";
import { productLabel, saleId } from "../_components/sale-id";
import { saleSummary } from "../_components/sale-picker";
import { UploadDialog, type UploadContext } from "../_components/upload-dialog";
import { BTN_PRIMARY, BTN_SECONDARY, EmptyState, FIELD, FormField, LINK_BTN, ReasonDialog, ToneBadge } from "../_components/ui";
import { SubstitutionDialog } from "./substitution-dialog";

const PAGE_STEP = 50;
const EXPORT_URL = "/api/admin/financeiro/notas-fiscais/exportar";

export function NotasFiscaisClient({ sales, substitutions, suppliers }: { sales: SaleView[]; substitutions: SubstitutionView[]; suppliers: string[] }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [q, setQ] = useState("");
  const [produto, setProduto] = useState("");
  const [semArquivo, setSemArquivo] = useState(false);
  const [limit, setLimit] = useState(PAGE_STEP);
  const [showVoided, setShowVoided] = useState(false);
  const [newSub, setNewSub] = useState(false);
  const [voidFor, setVoidFor] = useState<SubstitutionView | null>(null);
  const [upload, setUpload] = useState<UploadContext | null>(null);

  const salesByKey = useMemo(() => new Map(sales.map((s) => [s.key, s])), [sales]);

  // Export links: a plain <a> (not <Link>), so nothing prefetches a download that records an audit entry.
  const rangeOk = (!from || isDateKey(from)) && (!to || isDateKey(to)) && (!from || !to || from <= to);
  const exportHref = (format: "xlsx" | "csv") => {
    const params = new URLSearchParams({ formato: format });
    if (from && isDateKey(from)) params.set("de", from);
    if (to && isDateKey(to)) params.set("ate", to);
    return `${EXPORT_URL}?${params.toString()}`;
  };

  const withNfse = useMemo(() => sales.filter((s) => s.nfseNumber || s.nfseStatus === "issued" || s.nfseStatus === "cancelled"), [sales]);
  const filtered = useMemo(() => {
    const needle = searchKey(q.trim());
    return withNfse.filter((s) => {
      if (produto && s.product !== produto) return false;
      if (semArquivo && s.nfseDocs.length > 0) return false;
      if (needle && !searchKey(`${s.ref} ${s.item} ${s.customerName} ${s.nfseNumber ?? ""}`).includes(needle)) return false;
      return true;
    });
  }, [withNfse, produto, semArquivo, q]);
  const shown = filtered.slice(0, limit);
  const withoutFile = withNfse.filter((s) => s.nfseDocs.length === 0).length;

  const voidedCount = substitutions.filter((s) => s.status === "anulado").length;
  const shownSubs = substitutions.filter((s) => showVoided || s.status === "ativo");

  const attachCtx = (s: SaleView): UploadContext => ({
    heading: `${saleId(t, s.product, s.ref)} · ${s.item}${s.nfseNumber ? ` · NFS-e ${s.nfseNumber}` : ""}`,
    link: { entityType: "nfse", entityId: s.key },
    docType: s.nfseStatus === "cancelled" ? "nfse_cancelamento" : "nfse_pdf",
    referenceDate: s.nfseIssuedOn ?? s.paidDate ?? s.orderDate,
  });
  const done = (key: string) => {
    toast.success(t(key));
    router.refresh();
  };

  return (
    <div className="space-y-8">
      <div className="flex items-start gap-2 rounded-xl border border-border bg-surface-1 p-4 text-sm text-muted-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="space-y-1">
          <p>{t("financeiro.invoices.intro")}</p>
          <p>
            <Link href="/admin/notas-fiscais" className={LINK_BTN}>
              {t("financeiro.invoices.issueLink")}
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </p>
        </div>
      </div>

      {/* Export */}
      <section aria-labelledby="fin-inv-export" className="space-y-3 rounded-xl border border-border bg-surface-1 p-4 sm:p-5">
        <div>
          <h2 id="fin-inv-export" className="text-base font-semibold text-foreground">
            {t("financeiro.invoices.export.title")}
          </h2>
          <p className="text-sm text-muted-foreground">{t("financeiro.invoices.export.hint")}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:max-w-xl">
          <FormField label={t("financeiro.invoices.export.from")}>
            <input type="date" className={FIELD} value={from} onChange={(e) => setFrom(e.target.value)} />
          </FormField>
          <FormField label={t("financeiro.invoices.export.to")}>
            <input type="date" className={FIELD} value={to} onChange={(e) => setTo(e.target.value)} />
          </FormField>
        </div>
        {!rangeOk && (
          <p role="alert" className="text-sm text-destructive">
            {t("financeiro.invoices.export.rangeInvalid")}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <a
            href={rangeOk ? exportHref("xlsx") : undefined}
            aria-disabled={!rangeOk}
            className={`${BTN_PRIMARY} ${rangeOk ? "" : "pointer-events-none opacity-50"}`}
            download
          >
            <Download className="h-4 w-4" />
            {t("financeiro.invoices.export.excel")}
          </a>
          <a
            href={rangeOk ? exportHref("csv") : undefined}
            aria-disabled={!rangeOk}
            className={`${BTN_SECONDARY} ${rangeOk ? "" : "pointer-events-none opacity-50"}`}
            download
          >
            <Download className="h-4 w-4" />
            {t("financeiro.invoices.export.csv")}
          </a>
        </div>
        <p className="text-xs text-muted-foreground">{t("financeiro.invoices.export.note")}</p>
      </section>

      {/* Substitutions */}
      <section aria-labelledby="fin-inv-subs" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="fin-inv-subs" className="text-base font-semibold text-foreground">
              {t("financeiro.invoices.substitutions.title")}
            </h2>
            <p className="max-w-2xl text-sm text-muted-foreground">{t("financeiro.invoices.substitutions.hint")}</p>
          </div>
          <button type="button" className={BTN_PRIMARY} onClick={() => setNewSub(true)}>
            <Plus className="h-4 w-4" />
            {t("financeiro.invoices.substitutions.new")}
          </button>
        </div>
        {voidedCount > 0 && (
          <label className="flex min-h-11 items-center gap-2 text-sm text-foreground">
            <input type="checkbox" className="h-5 w-5 accent-[var(--brand)]" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} />
            {t("financeiro.invoices.substitutions.showVoided", { count: voidedCount })}
          </label>
        )}
        {shownSubs.length === 0 ? (
          <EmptyState>{t("financeiro.invoices.substitutions.empty")}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {shownSubs.map((s) => {
              const sale = salesByKey.get(`${s.product}:${s.saleRef}`);
              const voided = s.status === "anulado";
              return (
                <li key={s.id} className={`rounded-xl border border-border bg-surface-1 p-4 ${voided ? "opacity-70" : ""}`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-muted-foreground">
                        {saleId(t, s.product, s.saleRef)} · {productLabel(t, s.product)}
                      </p>
                      <p className={`break-words font-medium text-foreground ${voided ? "line-through" : ""}`}>
                        {t("financeiro.invoices.substitutions.arrow", { original: s.originalNumber, substitute: s.substituteNumber })}
                      </p>
                      {sale && <p className="break-words text-xs text-muted-foreground">{sale.item}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                      {voided && <ToneBadge tone="faded">{t("financeiro.invoices.substitutions.voided")}</ToneBadge>}
                      {!voided && (
                        <button type="button" className={BTN_SECONDARY} onClick={() => setVoidFor(s)}>
                          <Ban className="h-4 w-4" />
                          {t("financeiro.invoices.substitutions.void")}
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">{fmtDate(s.eventDate)}</p>
                  <p className="mt-1 break-words text-sm text-foreground">{s.reason}</p>
                  {voided && s.voidReason && <p className="mt-1 break-words text-xs text-muted-foreground">{t("financeiro.invoices.substitutions.voidReason", { reason: s.voidReason })}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* NFS-e files per sale */}
      <section aria-labelledby="fin-inv-files" className="space-y-3">
        <div>
          <h2 id="fin-inv-files" className="text-base font-semibold text-foreground">
            {t("financeiro.invoices.files.title")}
          </h2>
          <p className="max-w-2xl text-sm text-muted-foreground">{t("financeiro.invoices.files.hint", { without: withoutFile })}</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="relative min-w-0 flex-1 sm:max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setLimit(PAGE_STEP);
              }}
              placeholder={t("financeiro.invoices.files.search")}
              aria-label={t("financeiro.invoices.files.search")}
              className={`${FIELD} pl-9`}
            />
          </div>
          <select
            className={`${FIELD} sm:w-48`}
            value={produto}
            aria-label={t("financeiro.revenue.filter.product")}
            onChange={(e) => {
              setProduto(e.target.value);
              setLimit(PAGE_STEP);
            }}
          >
            <option value="">{t("financeiro.revenue.filter.product")}: {t("financeiro.common.all")}</option>
            <option value="revalida">{productLabel(t, "revalida")}</option>
            <option value="clinact">{productLabel(t, "clinact")}</option>
          </select>
          <label className="flex min-h-11 items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              className="h-5 w-5 accent-[var(--brand)]"
              checked={semArquivo}
              onChange={(e) => {
                setSemArquivo(e.target.checked);
                setLimit(PAGE_STEP);
              }}
            />
            {t("financeiro.invoices.files.onlyWithout")}
          </label>
        </div>

        {filtered.length === 0 ? (
          <EmptyState>{withNfse.length === 0 ? t("financeiro.invoices.files.emptyNone") : t("financeiro.common.noResults")}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {shown.map((s) => (
              <li key={s.key} className="rounded-xl border border-border bg-surface-1 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-muted-foreground">{saleSummary(t, s)}</p>
                    <p className="break-words font-medium text-foreground">
                      {t("financeiro.invoices.files.number", { number: s.nfseNumber ?? EM_DASH })}
                    </p>
                    <p className="break-words text-xs text-muted-foreground">{s.customerName}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <ToneBadge tone={s.nfseStatus === "cancelled" ? "danger" : "ok"}>{t(`financeiro.invoices.nfseState.${s.nfseStatus === "cancelled" ? "cancelled" : "issued"}`)}</ToneBadge>
                    {s.nfseIssuedOn && <span className="text-xs text-muted-foreground">{fmtDate(s.nfseIssuedOn)}</span>}
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <AttachedDocs docs={s.nfseDocs} emptyLabel />
                  <button type="button" className={BTN_SECONDARY} onClick={() => setUpload(attachCtx(s))}>
                    <Paperclip className="h-4 w-4" />
                    {t("financeiro.invoices.files.attach")}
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

      {newSub && (
        <SubstitutionDialog
          sales={sales}
          onClose={() => setNewSub(false)}
          onDone={() => {
            setNewSub(false);
            done("financeiro.invoices.substitutions.dialog.saved");
          }}
        />
      )}
      {voidFor && (
        <ReasonDialog
          title={t("financeiro.invoices.substitutions.voidDialog.title")}
          subtitle={t("financeiro.invoices.substitutions.arrow", { original: voidFor.originalNumber, substitute: voidFor.substituteNumber })}
          description={t("financeiro.invoices.substitutions.voidDialog.description")}
          label={t("financeiro.invoices.substitutions.voidDialog.reason")}
          confirmLabel={t("financeiro.invoices.substitutions.voidDialog.confirm")}
          destructive
          onConfirm={(reason) => voidNfseSubstitution(voidFor.id, reason)}
          onClose={() => setVoidFor(null)}
          onDone={() => {
            setVoidFor(null);
            done("financeiro.invoices.substitutions.voidDialog.done");
          }}
        />
      )}
      {upload && <UploadDialog ctx={upload} suppliers={suppliers} onClose={() => setUpload(null)} />}
    </div>
  );
}
