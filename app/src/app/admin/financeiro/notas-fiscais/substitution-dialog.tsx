"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { saveNfseSubstitution } from "@/actions/financeiro-tributos";
import { todayKeyBR } from "@/lib/br-date";
import { isDateKey } from "@/lib/financeiro/rules";
import type { SaleProduct, SaleView } from "@/lib/financeiro/view-types-etapa23";
import { productLabel } from "../_components/sale-id";
import { SalePicker } from "../_components/sale-picker";
import { BTN_PRIMARY, BTN_SECONDARY, ErrorAlert, FIELD, FormField, ModalShell, Spinner, errorText } from "../_components/ui";

/** Links a cancelled NFS-e to the one that replaced it, with the reason (plan v3 item 10). */
export function SubstitutionDialog({ sales, onClose, onDone }: { sales: SaleView[]; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const [product, setProduct] = useState<SaleProduct>("revalida");
  const [saleKey, setSaleKey] = useState("");
  const [original, setOriginal] = useState("");
  const [substitute, setSubstitute] = useState("");
  const [date, setDate] = useState(todayKeyBR());
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function pick(key: string) {
    setSaleKey(key);
    // The number of the NFS-e recorded for the sale is the natural "original"; it can be changed.
    const sale = sales.find((s) => s.key === key);
    if (sale?.nfseNumber) setOriginal(sale.nfseNumber);
  }

  async function submit() {
    const sale = sales.find((s) => s.key === saleKey);
    if (!sale) return setError(errorText(t, "link_invalid"));
    if (!original.trim() || !substitute.trim()) return setError(errorText(t, "number_required"));
    if (original.trim() === substitute.trim()) return setError(errorText(t, "same_number"));
    if (!isDateKey(date)) return setError(errorText(t, "date_invalid"));
    if (reason.trim().length < 3) return setError(errorText(t, "reason_required"));
    setBusy(true);
    setError(null);
    try {
      const res = await saveNfseSubstitution({
        product: sale.product,
        saleRef: sale.ref,
        originalNumber: original.trim(),
        substituteNumber: substitute.trim(),
        eventDate: date,
        reason: reason.trim(),
      });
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
      title={t("financeiro.invoices.substitutions.dialog.title")}
      onClose={onClose}
      busy={busy}
      size="xl"
      footer={
        <>
          <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </button>
          <button type="button" className={BTN_PRIMARY} onClick={submit} disabled={busy || !saleKey}>
            {busy && <Spinner />}
            {t("common.save")}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">{t("financeiro.invoices.substitutions.dialog.hint")}</p>
      <FormField label={t("financeiro.invoices.substitutions.dialog.product")} required>
        <select
          className={FIELD}
          value={product}
          onChange={(e) => {
            setProduct(e.target.value as SaleProduct);
            setSaleKey("");
          }}
          disabled={busy}
        >
          {(["revalida", "clinact"] as SaleProduct[]).map((p) => (
            <option key={p} value={p}>
              {productLabel(t, p)}
            </option>
          ))}
        </select>
      </FormField>
      <SalePicker label={t("financeiro.invoices.substitutions.dialog.sale")} sales={sales} product={product} value={saleKey} onChange={pick} disabled={busy} required />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label={t("financeiro.invoices.substitutions.dialog.original")} required>
          <input className={FIELD} value={original} maxLength={60} onChange={(e) => setOriginal(e.target.value)} disabled={busy} />
        </FormField>
        <FormField label={t("financeiro.invoices.substitutions.dialog.substitute")} required>
          <input className={FIELD} value={substitute} maxLength={60} onChange={(e) => setSubstitute(e.target.value)} disabled={busy} />
        </FormField>
        <FormField label={t("financeiro.invoices.substitutions.dialog.date")} required>
          <input type="date" className={FIELD} value={date} onChange={(e) => setDate(e.target.value)} disabled={busy} />
        </FormField>
      </div>
      <FormField label={t("financeiro.invoices.substitutions.dialog.reason")} required hint={t("financeiro.common.reasonHint")}>
        <textarea className={`${FIELD} min-h-20`} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} />
      </FormField>
      {error && <ErrorAlert>{error}</ErrorAlert>}
    </ModalShell>
  );
}
