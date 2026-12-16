import type { TFunction } from "i18next";
import type { SaleProduct } from "@/lib/financeiro/view-types-etapa23";

/** "Pedido 1a2b3c4d" (Revalida order) or "Cobrança ClinAct 1234": the short identification of a sale on screen. */
export function saleId(t: TFunction, product: SaleProduct, ref: string): string {
  return product === "revalida" ? t("financeiro.revenue.idRevalida", { ref: ref.slice(0, 8) }) : t("financeiro.revenue.idClinact", { ref });
}

export const productLabel = (t: TFunction, product: SaleProduct): string => t(`financeiro.revenue.product.${product}`);
