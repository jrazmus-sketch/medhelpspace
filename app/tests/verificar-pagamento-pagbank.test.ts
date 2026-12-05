/**
 * Administração → Financeiro → "Verificar pagamento no PagBank" (Karina 2026-12-04): one pending order, super
 * administrators only, release only after PagBank confirms the transaction AND the amount, through the regular
 * purchase flow (finalizePaidOrder), never duplicated, a clear message for every result, every click audited,
 * the 06h recovery untouched.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  transactionToConsult,
  paidChargeFrom,
  unpaidStatusFrom,
  checkSettlement,
  outcomeAfterFinalize,
  outcomeChangedOrder,
  type VerifyOrderRow,
} from "@/lib/pagbank/verify-payment";
import type { PagBankCharge, PagBankOrder } from "@/lib/pagbank/types";

const src = (...p: string[]) => readFileSync(path.join(process.cwd(), "src", ...p), "utf8");
const ROUTE = src("app", "api", "admin", "billing", "verify-payment", "route.ts");

const ORDER_ID = "11111111-2222-3333-4444-555555555555";
const pixOrder: VerifyOrderRow = {
  id: ORDER_ID,
  status: "pending",
  payment_method: "pix",
  amount_cents: 189700,
  pagbank_order_id: "ORDE_ABC",
  pagbank_charge_id: null,
};
const charge = (status: string, value: number, ref = ORDER_ID) =>
  ({ id: "CHAR_X", reference_id: ref, status, amount: { value, currency: "BRL" } }) as unknown as PagBankCharge;

test("the transaction consulted is the order's OWN PagBank id: Pix → its ORDE_, card → its CHAR_", () => {
  assert.deepEqual(transactionToConsult(pixOrder), { type: "order", id: "ORDE_ABC" });
  assert.deepEqual(
    transactionToConsult({ ...pixOrder, payment_method: "credit_card", pagbank_order_id: null, pagbank_charge_id: "CHAR_Y" }),
    { type: "charge", id: "CHAR_Y" },
  );
  assert.equal(transactionToConsult({ ...pixOrder, pagbank_order_id: null }), null);
  assert.equal(transactionToConsult({ ...pixOrder, payment_method: "credit_card", pagbank_charge_id: "COUPON_X_1" }), null);
});

test("only a PAID charge is ever released; anything else reports PagBank's status", () => {
  const waiting = { type: "order", order: { id: "ORDE_ABC", reference_id: ORDER_ID, charges: [] } as unknown as PagBankOrder } as const;
  assert.equal(paidChargeFrom(waiting), null);
  assert.equal(unpaidStatusFrom(waiting), "WAITING");
  const paid = { type: "order", order: { id: "ORDE_ABC", reference_id: ORDER_ID, charges: [charge("PAID", 189700)] } as unknown as PagBankOrder } as const;
  assert.equal(paidChargeFrom(paid)?.status, "PAID");
  const declined = { type: "charge", charge: charge("DECLINED", 189700) } as const;
  assert.equal(paidChargeFrom(declined), null);
  assert.equal(unpaidStatusFrom(declined), "DECLINED");
});

test("transaction AND amount are checked before anything is released", () => {
  assert.equal(checkSettlement(pixOrder, [ORDER_ID, ORDER_ID], charge("PAID", 189700)), null);
  assert.deepEqual(checkSettlement(pixOrder, [ORDER_ID, "other-order"], charge("PAID", 189700)), { kind: "transaction_mismatch" });
  assert.deepEqual(checkSettlement(pixOrder, [ORDER_ID], charge("PAID", 299700)), {
    kind: "amount_mismatch",
    paidCents: 299700,
    expectedCents: 189700,
  });
});

test("the result is read back from the database: released only when THIS click flipped the order to paid", () => {
  assert.deepEqual(outcomeAfterFinalize({ wonRace: true, statusAfter: "paid", otherPaidOrderForTurma: false }), { kind: "released" });
  assert.deepEqual(outcomeAfterFinalize({ wonRace: false, statusAfter: "paid", otherPaidOrderForTurma: false }), { kind: "already_paid" });
  assert.deepEqual(outcomeAfterFinalize({ wonRace: false, statusAfter: "paid", otherPaidOrderForTurma: true }), { kind: "duplicate_payment" });
  assert.deepEqual(outcomeAfterFinalize({ wonRace: false, statusAfter: "pending", otherPaidOrderForTurma: false }), { kind: "held" });
  assert.equal(outcomeChangedOrder({ kind: "released" }), true);
  assert.equal(outcomeChangedOrder({ kind: "waiting" }), false);
  assert.equal(outcomeChangedOrder({ kind: "pagbank_error" }), false);
});

test("route: super administrators only, one order, READ-only at PagBank, the regular flow, every click audited", () => {
  assert.match(ROUTE, /profile\.role !== "super_admin"/);
  assert.doesNotMatch(ROUTE, /billing_admin/);
  assert.match(ROUTE, /\.eq\("id", orderId\)/);
  assert.match(ROUTE, /finalizePaidOrder\(admin,/);
  // Never creates, charges, cancels or refunds anything at PagBank.
  assert.ok(ROUTE.includes('import { getCharge, getOrder } from "@/lib/pagbank/api";'));
  assert.doesNotMatch(ROUTE, /\b(createCharge|createPixOrder)\(/);
  assert.match(ROUTE, /action: "payment_verify"/);
  // The transaction + amount check comes before the release.
  assert.ok(ROUTE.indexOf("checkSettlement(") < ROUTE.indexOf("finalizePaidOrder(admin,"));
  // Only a pending order is consulted.
  assert.match(ROUTE, /order\.status !== "pending"/);
});

test("screen: the button is shown only to super administrators and only on pending orders", () => {
  const page = src("app", "admin", "billing", "page.tsx");
  const client = src("app", "admin", "billing", "billing-client.tsx");
  assert.match(page, /canVerify=\{me\.role === "super_admin"\}/);
  assert.match(client, /canVerify && row\.status === "pending"/);
  assert.match(client, /\/api\/admin\/billing\/verify-payment/);
});

test("every result has its message in Portuguese and English; the audit action has a label", () => {
  const kinds = ["released", "already_paid", "not_pending", "no_transaction", "waiting", "not_paid", "transaction_mismatch",
    "amount_mismatch", "duplicate_payment", "held", "pagbank_error"];
  for (const lang of ["pt-BR", "en"]) {
    const d = JSON.parse(src("locales", "admin", `${lang}.json`));
    for (const k of kinds) assert.ok(d.billing.verifyResult[k], `${lang} verifyResult.${k}`);
    for (const k of ["unauthenticated", "forbidden", "invalid", "notFound", "server"]) assert.ok(d.billing.verifyError[k], `${lang} verifyError.${k}`);
    assert.ok(d.auditLog.actions.payment_verify);
  }
  const pt = JSON.parse(src("locales", "admin", "pt-BR.json"));
  assert.equal(pt.billing.verify, "Verificar pagamento no PagBank");
});

test("the 06h recovery is untouched and still scheduled", () => {
  const vercel = readFileSync(path.join(process.cwd(), "vercel.json"), "utf8");
  assert.match(vercel, /\/api\/cron\/reconcile-pix/);
  assert.match(src("app", "api", "cron", "reconcile-pix", "route.ts"), /finalizePaidOrder\(admin,/);
});
