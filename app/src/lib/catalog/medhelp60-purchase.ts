// MedHelp 60D independente — who may NOT buy it (Karina 2026-12-08, Etapa 3 "Bloqueios de compra").
//
// The rule is the database's (medhelp60_purchase_block, schema-patch-60d-etapa3-catalogo.sql), for the SAME
// edition and also before the opening: an existing MedHelp 60D enrollment, the regular preparation, a Revalida
// Plus (or launch passage) covering the edition, or a paid order of it not yet an enrollment. The checkout page,
// the charge route and the payment confirmation ask it; a trigger on orders refuses the same cases on its own.
//
// No server-only import: the payment finalizer (also loaded by unit tests) uses it.

export type Medhelp60BlockReason =
  | "MEDHELP60_ALREADY_ENROLLED"
  | "MEDHELP60_HAS_FULL_PREPARATION"
  | "MEDHELP60_COVERED_BY_PLUS"
  | "MEDHELP60_PAID_ORDER"
  | "MEDHELP60_NOT_FOR_SALE"
  | "MEDHELP60_NOT_A_60D_PRODUCT"
  | "MEDHELP60_ORDER_EDITION"
  | "MEDHELP60_ORDER_WITHOUT_PRODUCT";

const REASONS: readonly Medhelp60BlockReason[] = [
  "MEDHELP60_ALREADY_ENROLLED", "MEDHELP60_HAS_FULL_PREPARATION", "MEDHELP60_COVERED_BY_PLUS", "MEDHELP60_PAID_ORDER",
  "MEDHELP60_NOT_FOR_SALE", "MEDHELP60_NOT_A_60D_PRODUCT", "MEDHELP60_ORDER_EDITION", "MEDHELP60_ORDER_WITHOUT_PRODUCT",
];

/** The reason named in a database error (the orders trigger raises the reason itself), or null. */
export function medhelp60ReasonIn(message: string | null | undefined): Medhelp60BlockReason | null {
  const m = String(message ?? "");
  return REASONS.find((r) => m.includes(r)) ?? null;
}

/** What the buyer reads (member site: pt-BR). */
export function medhelp60BlockMessage(reason: Medhelp60BlockReason): string {
  switch (reason) {
    case "MEDHELP60_ALREADY_ENROLLED":
      return "Você já tem o MedHelp 60D desta edição.";
    case "MEDHELP60_HAS_FULL_PREPARATION":
      return "Você já tem a preparação completa desta edição, que inclui o MedHelp 60D.";
    case "MEDHELP60_COVERED_BY_PLUS":
      return "Seu Revalida Plus já inclui o MedHelp 60D desta edição.";
    case "MEDHELP60_PAID_ORDER":
      return "Já existe um pagamento confirmado para esta edição. Fale com o suporte.";
    case "MEDHELP60_NOT_FOR_SALE":
      return "Este produto não está disponível para compra no momento.";
    default:
      return "Não foi possível concluir esta compra. Fale com o suporte.";
  }
}

export const MEDHELP60_COUPON_MESSAGE = "Cupons não se aplicam ao MedHelp 60D.";

/**
 * Asks the database. `{ reason: null }` = may buy. A failed read is `{ error: true }` — the callers refuse
 * (never sell on an unknown). `excludeOrderId` = the order being confirmed (its own payment is not a block).
 */
export async function medhelp60PurchaseBlock(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: any,
  userId: string,
  productId: number,
  excludeOrderId?: string | null,
): Promise<{ reason: Medhelp60BlockReason | null; error: boolean }> {
  const { data, error } = await admin.rpc("medhelp60_purchase_block", {
    p_user_id: userId,
    p_product_id: productId,
    p_exclude_order: excludeOrderId ?? null,
  });
  if (error) {
    console.error("medhelp60_purchase_block failed", userId, productId, error);
    return { reason: null, error: true };
  }
  if (data == null) return { reason: null, error: false };
  return { reason: medhelp60ReasonIn(String(data)) ?? "MEDHELP60_NOT_FOR_SALE", error: false };
}
