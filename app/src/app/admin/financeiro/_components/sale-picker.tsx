"use client";

import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { Search } from "lucide-react";
import { formatCents } from "@/lib/financeiro/rules";
import type { SaleProduct, SaleView } from "@/lib/financeiro/view-types-etapa23";
import { fmtDate, searchKey } from "./format";
import { FIELD, FormField } from "./ui";
import { saleId } from "./sale-id";

const MAX_OPTIONS = 40;

/** One line that identifies a sale in a list: "Pedido 1a2b3c4d · Turma 2027.1 · 12/01/2027 · R$ 700,00". */
export function saleSummary(t: Parameters<typeof saleId>[0], s: SaleView): string {
  return [saleId(t, s.product, s.ref), s.item, fmtDate(s.paidDate ?? s.orderDate), formatCents(s.chargedCents)].join(" · ");
}

/**
 * Chooses one sale: a search box (identification, item, customer, NFS-e number) over a list. Shows at most
 * {@link MAX_OPTIONS} matches, so a long history never builds a huge list.
 */
export function SalePicker({
  label,
  sales,
  value,
  onChange,
  product,
  disabled,
  required,
}: {
  label: string;
  sales: SaleView[];
  value: string;
  onChange: (key: string) => void;
  /** Only sales of this product. */
  product?: SaleProduct | "";
  disabled?: boolean;
  required?: boolean;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const listId = useId();
  const pool = useMemo(() => (product ? sales.filter((s) => s.product === product) : sales), [sales, product]);
  const matches = useMemo(() => {
    const needle = searchKey(q.trim());
    const list = needle
      ? pool.filter((s) => searchKey(`${s.ref} ${s.item} ${s.customerName} ${s.nfseNumber ?? ""}`).includes(needle))
      : pool;
    const picked = value ? pool.find((s) => s.key === value) : undefined;
    const shown = list.slice(0, MAX_OPTIONS);
    // The chosen sale always stays in the list, even when the search no longer matches it.
    return picked && !shown.some((s) => s.key === picked.key) ? [picked, ...shown] : shown;
  }, [pool, q, value]);

  return (
    <div className="space-y-2">
      <FormField label={label} required={required}>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            className={`${FIELD} pl-9`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("financeiro.salePicker.search")}
            disabled={disabled}
            aria-controls={listId}
          />
        </div>
      </FormField>
      <select id={listId} className={FIELD} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} aria-label={label}>
        <option value="">{matches.length === 0 ? t("financeiro.salePicker.none") : t("financeiro.common.select")}</option>
        {matches.map((s) => (
          <option key={s.key} value={s.key}>
            {saleSummary(t, s)}
          </option>
        ))}
      </select>
      {pool.length > MAX_OPTIONS && !q.trim() && <p className="text-xs text-muted-foreground">{t("financeiro.salePicker.refine", { count: MAX_OPTIONS })}</p>}
    </div>
  );
}
