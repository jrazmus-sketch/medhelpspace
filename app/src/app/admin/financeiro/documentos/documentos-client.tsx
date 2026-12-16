"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { Paperclip, Search, SlidersHorizontal, Upload } from "lucide-react";
import { DOC_TYPES, formatCents } from "@/lib/financeiro/rules";
import type { DocumentView, ExpenseOption, ExpenseRow } from "@/lib/financeiro/view-types";
import { EM_DASH, fmtDate, fmtMonth, searchKey } from "../_components/format";
import { UploadDialog, type UploadContext } from "../_components/upload-dialog";
import { BTN_PRIMARY, BTN_SECONDARY, EmptyState, FIELD, FormField, LINK_BTN } from "../_components/ui";
import { DocumentDetailDialog } from "./document-detail-dialog";

const PAGE_STEP = 100;
const PENDING_STEP = 10;

type StatusFilter = "ativo" | "arquivado" | "todos";

export function DocumentosClient({
  documents,
  expenses,
  pending,
  suppliers,
  initialQuery = "",
}: {
  documents: DocumentView[];
  expenses: ExpenseOption[];
  pending: ExpenseRow[];
  suppliers: string[];
  initialQuery?: string;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState(initialQuery);
  const [tipo, setTipo] = useState("");
  const [fornecedor, setFornecedor] = useState("");
  const [mes, setMes] = useState("");
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const [vinculo, setVinculo] = useState("");
  const [semVinculo, setSemVinculo] = useState(false);
  const [status, setStatus] = useState<StatusFilter>("ativo");
  const [limit, setLimit] = useState(PAGE_STEP);
  const [pendingLimit, setPendingLimit] = useState(PENDING_STEP);
  const [showFilters, setShowFilters] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [upload, setUpload] = useState<UploadContext | null>(null);

  const openDoc = openId != null ? (documents.find((d) => d.id === openId) ?? null) : null;
  const supplierNames = useMemo(() => [...new Set(documents.map((d) => d.supplierName).filter((s): s is string => !!s))].sort((a, b) => a.localeCompare(b, "pt-BR")), [documents]);
  const months = useMemo(() => [...new Set(documents.map((d) => d.competenceMonth).filter((m): m is string => !!m))].sort().reverse(), [documents]);

  const reset = () => setLimit(PAGE_STEP);
  const activeLinks = (d: DocumentView) => d.links.filter((l) => !l.removedAt);

  const filtered = useMemo(() => {
    const needle = searchKey(q.trim());
    const linkNeedle = searchKey(vinculo.trim());
    return documents.filter((d) => {
      if (status !== "todos" && d.status !== status) return false;
      if (tipo && d.docType !== tipo) return false;
      if (fornecedor && d.supplierName !== fornecedor) return false;
      if (mes && d.competenceMonth !== mes) return false;
      if ((de || ate) && !d.referenceDate) return false;
      if (de && d.referenceDate! < de) return false;
      if (ate && d.referenceDate! > ate) return false;
      const links = d.links.filter((l) => !l.removedAt);
      if (semVinculo && links.length > 0) return false;
      if (linkNeedle && !links.some((l) => searchKey(`${l.label} ${l.detail ?? ""}`).includes(linkNeedle))) return false;
      if (needle) {
        const hay = searchKey([d.code, d.title, d.supplierName, d.notes, ...d.versions.map((v) => v.originalFilename)].filter(Boolean).join(" "));
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [documents, q, tipo, fornecedor, mes, de, ate, vinculo, semVinculo, status]);

  const shown = filtered.slice(0, limit);
  const filtersActive = [tipo, fornecedor, mes, de, ate, vinculo, q.trim()].filter(Boolean).length + (semVinculo ? 1 : 0) + (status !== "ativo" ? 1 : 0);

  function clearFilters() {
    setQ("");
    setTipo("");
    setFornecedor("");
    setMes("");
    setDe("");
    setAte("");
    setVinculo("");
    setSemVinculo(false);
    setStatus("ativo");
    reset();
  }

  const attachCtx = (e: ExpenseRow): UploadContext => ({
    heading: `${e.code} · ${e.description}`,
    link: { entityType: "despesa", entityId: String(e.id) },
    docType: "nota_fiscal_fornecedor",
    supplierName: e.supplierName,
    competenceMonth: e.competenceMonth,
    referenceDate: e.expenseDate,
  });

  const linksOf = (d: DocumentView) => {
    const links = activeLinks(d);
    if (links.length === 0) return <span className="text-xs text-muted-foreground">{t("financeiro.documents.noLinkBadge")}</span>;
    return (
      <span className="flex flex-wrap gap-1">
        {links.map((l) => (
          <span key={l.id} className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
            {l.label}
          </span>
        ))}
      </span>
    );
  };
  const statusBadge = (d: DocumentView) => (
    <span
      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
        d.status === "ativo" ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-300" : "bg-muted text-muted-foreground"
      }`}
    >
      {t(`financeiro.documents.status.${d.status}`)}
    </span>
  );

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">{t("financeiro.documents.intro")}</p>
        <button type="button" className={BTN_PRIMARY} onClick={() => setUpload({})}>
          <Upload className="h-4 w-4" />
          {t("financeiro.documents.uploadButton")}
        </button>
      </div>

      {/* Expenses still waiting for a document */}
      <section id="pendentes" aria-labelledby="fin-doc-pending" className="scroll-mt-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="fin-doc-pending" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            {t("financeiro.documents.pending.title", { count: pending.length })}
          </h2>
          <Link href="/admin/financeiro/despesas?documento=pendente" className={LINK_BTN}>
            {t("financeiro.documents.pending.openInExpenses")}
          </Link>
        </div>
        <p className="text-sm text-muted-foreground">{t("financeiro.documents.pending.hint")}</p>
        {pending.length === 0 ? (
          <EmptyState>{t("financeiro.documents.pending.none")}</EmptyState>
        ) : (
          <>
            <ul className="space-y-2">
              {pending.slice(0, pendingLimit).map((e) => (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-1 p-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm text-foreground">
                      <span className="font-medium">{e.code}</span> · {e.description}
                    </p>
                    <p className="break-words text-xs text-muted-foreground">
                      {[e.supplierName, fmtDate(e.expenseDate), formatCents(e.amountCents)].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <button type="button" className={BTN_SECONDARY} onClick={() => setUpload(attachCtx(e))}>
                    <Paperclip className="h-4 w-4" />
                    {t("financeiro.expenses.actions.attach")}
                  </button>
                </li>
              ))}
            </ul>
            {pending.length > pendingLimit && (
              <button type="button" className={BTN_SECONDARY} onClick={() => setPendingLimit((l) => l + 50)}>
                {t("financeiro.common.showMore", { remaining: pending.length - pendingLimit })}
              </button>
            )}
          </>
        )}
      </section>

      {/* The document centre */}
      <section aria-labelledby="fin-doc-list" className="space-y-4">
        <h2 id="fin-doc-list" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          {t("financeiro.documents.listTitle")}
        </h2>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-1 sm:max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  reset();
                }}
                placeholder={t("financeiro.documents.searchPlaceholder")}
                aria-label={t("financeiro.documents.searchPlaceholder")}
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
            <FormField label={t("financeiro.documents.col.type")}>
              <select
                className={FIELD}
                value={tipo}
                onChange={(e) => {
                  setTipo(e.target.value);
                  reset();
                }}
              >
                <option value="">{t("financeiro.common.all")}</option>
                {DOC_TYPES.map((d) => (
                  <option key={d} value={d}>
                    {t(`financeiro.docType.${d}`)}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label={t("financeiro.documents.col.supplier")}>
              <select
                className={FIELD}
                value={fornecedor}
                onChange={(e) => {
                  setFornecedor(e.target.value);
                  reset();
                }}
              >
                <option value="">{t("financeiro.common.all")}</option>
                {supplierNames.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label={t("financeiro.documents.col.competence")}>
              <select
                className={FIELD}
                value={mes}
                onChange={(e) => {
                  setMes(e.target.value);
                  reset();
                }}
              >
                <option value="">{t("financeiro.common.allMonths")}</option>
                {months.map((m) => (
                  <option key={m} value={m}>
                    {fmtMonth(m)}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label={t("financeiro.documents.filter.status")}>
              <select
                className={FIELD}
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value as StatusFilter);
                  reset();
                }}
              >
                <option value="ativo">{t("financeiro.documents.status.ativo")}</option>
                <option value="arquivado">{t("financeiro.documents.status.arquivado")}</option>
                <option value="todos">{t("financeiro.common.all")}</option>
              </select>
            </FormField>
            <FormField label={t("financeiro.documents.filter.from")}>
              <input
                type="date"
                className={FIELD}
                value={de}
                onChange={(e) => {
                  setDe(e.target.value);
                  reset();
                }}
              />
            </FormField>
            <FormField label={t("financeiro.documents.filter.to")}>
              <input
                type="date"
                className={FIELD}
                value={ate}
                onChange={(e) => {
                  setAte(e.target.value);
                  reset();
                }}
              />
            </FormField>
            <FormField label={t("financeiro.documents.filter.linkedCode")}>
              <input
                className={FIELD}
                value={vinculo}
                onChange={(e) => {
                  setVinculo(e.target.value);
                  reset();
                }}
                placeholder="DES-2027-0001"
              />
            </FormField>
            <label className="flex min-h-11 items-center gap-3 self-end rounded-lg border border-border px-3 text-sm font-medium">
              <input
                type="checkbox"
                className="h-5 w-5 accent-[var(--brand)]"
                checked={semVinculo}
                onChange={(e) => {
                  setSemVinculo(e.target.checked);
                  reset();
                }}
              />
              {t("financeiro.documents.filter.noLink")}
            </label>
          </div>
        </div>

        <p className="text-sm text-muted-foreground" aria-live="polite">
          {t("financeiro.documents.summary", { count: filtered.length })}
        </p>

        {filtered.length === 0 && <EmptyState>{documents.length === 0 ? t("financeiro.documents.emptyNone") : t("financeiro.common.noResults")}</EmptyState>}

        {filtered.length > 0 && (
          <ul className="space-y-3 lg:hidden">
            {shown.map((d) => (
              <li key={d.id}>
                <button type="button" onClick={() => setOpenId(d.id)} className="w-full rounded-xl border border-border bg-surface-1 p-4 text-left">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-muted-foreground">{d.code}</p>
                      <p className="break-words font-medium text-foreground">{d.title}</p>
                      <p className="break-words text-xs text-muted-foreground">
                        {[t(`financeiro.docType.${d.docType}`, { defaultValue: d.docType }), d.supplierName].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    {statusBadge(d)}
                  </div>
                  <dl className="mt-3 grid grid-cols-3 gap-x-3 text-xs">
                    <div>
                      <dt className="text-muted-foreground">{t("financeiro.documents.col.referenceDate")}</dt>
                      <dd className="text-foreground">{fmtDate(d.referenceDate)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("financeiro.documents.col.competence")}</dt>
                      <dd className="text-foreground">{fmtMonth(d.competenceMonth)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("financeiro.documents.col.version")}</dt>
                      <dd className="text-foreground">{t("financeiro.documents.versionShort", { n: d.currentVersion })}</dd>
                    </div>
                  </dl>
                  <div className="mt-3">{linksOf(d)}</div>
                </button>
              </li>
            ))}
          </ul>
        )}

        {filtered.length > 0 && (
          <div className="hidden overflow-x-auto rounded-xl border border-border lg:block">
            <table className="w-full text-sm">
              <caption className="sr-only">{t("financeiro.documents.tableCaption")}</caption>
              <thead>
                <tr className="border-b border-border bg-surface-1 text-left">
                  {(["code", "title", "type", "referenceDate", "competence", "supplier", "version", "links", "status"] as const).map((k) => (
                    <th key={k} className="whitespace-nowrap px-3 py-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      {t(`financeiro.documents.col.${k}`)}
                    </th>
                  ))}
                  <th className="px-3 py-3">
                    <span className="sr-only">{t("financeiro.expenses.col.actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((d) => (
                  <tr key={d.id} className="border-b border-border align-top transition-colors last:border-0 hover:bg-surface-1/50">
                    <td className="whitespace-nowrap px-3 py-3 text-xs font-medium">{d.code}</td>
                    <td className="min-w-48 px-3 py-3 font-medium text-foreground">{d.title}</td>
                    <td className="px-3 py-3">{t(`financeiro.docType.${d.docType}`, { defaultValue: d.docType })}</td>
                    <td className="whitespace-nowrap px-3 py-3">{fmtDate(d.referenceDate)}</td>
                    <td className="whitespace-nowrap px-3 py-3">{fmtMonth(d.competenceMonth)}</td>
                    <td className="px-3 py-3">{d.supplierName ?? EM_DASH}</td>
                    <td className="whitespace-nowrap px-3 py-3">{t("financeiro.documents.versionShort", { n: d.currentVersion })}</td>
                    <td className="px-3 py-3">{linksOf(d)}</td>
                    <td className="px-3 py-3">{statusBadge(d)}</td>
                    <td className="px-3 py-1 text-right">
                      <button type="button" className={LINK_BTN} onClick={() => setOpenId(d.id)}>
                        {t("financeiro.documents.open")}
                      </button>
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
      </section>

      {openDoc && <DocumentDetailDialog key={openDoc.id} doc={openDoc} expenses={expenses} suppliers={suppliers} onClose={() => setOpenId(null)} />}
      {upload && <UploadDialog ctx={upload} suppliers={suppliers} onClose={() => setUpload(null)} />}
    </div>
  );
}
