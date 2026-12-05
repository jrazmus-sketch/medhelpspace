import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getCharge, getOrder } from "@/lib/pagbank/api";
import { finalizePaidOrder } from "@/lib/pagbank/finalize";
import type { PagBankCharge, PagBankOrder } from "@/lib/pagbank/types";
import {
  checkSettlement,
  outcomeAfterFinalize,
  paidChargeFrom,
  transactionToConsult,
  unpaidStatusFrom,
  type VerifyOrderRow,
  type VerifyOutcome,
} from "@/lib/pagbank/verify-payment";

// Administração → Financeiro → "Verificar pagamento no PagBank" (Karina 2026-12-04).
// For ONE pending order: ask PagBank about that order's own transaction and, only when PagBank says PAID for the
// order's exact amount, run the regular purchase flow (finalizePaidOrder — the same call as the webhook, the Pix
// status poll and the 06h recovery). Idempotent: a second click, or a click racing the webhook, changes nothing
// (finalize flips the order only from a finalizable status and the purchase e-mail is unique per order).
// Never charges, refunds or creates anything at PagBank — it only READS there. Super administrators only.
// Every click is recorded in admin_audit_log (action payment_verify) with its result.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ errorKey: "unauthenticated" }, { status: 401 });

  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || profile.role !== "super_admin") {
    return NextResponse.json({ errorKey: "forbidden" }, { status: 403 });
  }

  let body: { orderId?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ errorKey: "invalid" }, { status: 400 });
  }
  const orderId = typeof body.orderId === "string" && UUID.test(body.orderId) ? body.orderId : null;
  if (!orderId) return NextResponse.json({ errorKey: "invalid" }, { status: 400 });

  const { data: row, error: readErr } = await admin
    .from("orders")
    .select("id, user_id, cohort_id, status, payment_method, amount_cents, pagbank_order_id, pagbank_charge_id")
    .eq("id", orderId)
    .maybeSingle();
  if (readErr) {
    console.error("verify-payment: order read failed", orderId, readErr);
    return NextResponse.json({ errorKey: "server" }, { status: 500 });
  }
  if (!row) return NextResponse.json({ errorKey: "notFound" }, { status: 404 });
  const order = row as VerifyOrderRow & { user_id: string; cohort_id: number };

  // Audit every click with its result (best-effort: an audit failure never hides the result from the admin).
  const audit = async (outcome: VerifyOutcome, extra: Record<string, unknown> = {}) => {
    const { error } = await admin.from("admin_audit_log").insert({
      actor_user_id: user.id,
      action: "payment_verify",
      target_user_id: order.user_id,
      details: {
        order_id: order.id,
        source: "financeiro",
        result: outcome.kind,
        payment_method: order.payment_method,
        amount_cents: order.amount_cents,
        status_before: order.status,
        ...extra,
      },
    });
    if (error) console.error("verify-payment: audit failed", order.id, error);
  };
  const answer = async (outcome: VerifyOutcome, extra: Record<string, unknown> = {}) => {
    await audit(outcome, extra);
    return NextResponse.json({ ok: true, outcome });
  };

  if (order.status === "paid") return answer({ kind: "already_paid" });
  if (order.status !== "pending") return answer({ kind: "not_pending" });

  const tx = transactionToConsult(order);
  if (!tx) return answer({ kind: "no_transaction" });

  // READ the transaction at PagBank — this order's own id only.
  let source: { type: "order"; order: PagBankOrder } | { type: "charge"; charge: PagBankCharge };
  try {
    source = tx.type === "order" ? { type: "order", order: await getOrder(tx.id) } : { type: "charge", charge: await getCharge(tx.id) };
  } catch (err) {
    console.error("verify-payment: PagBank read failed", order.id, tx.id, err);
    return answer({ kind: "pagbank_error" }, { pagbank_id: tx.id });
  }

  const paid = paidChargeFrom(source);
  if (!paid) {
    const pagbankStatus = unpaidStatusFrom(source);
    const outcome: VerifyOutcome =
      pagbankStatus === "DECLINED" || pagbankStatus === "CANCELED" ? { kind: "not_paid", pagbankStatus } : { kind: "waiting" };
    return answer(outcome, { pagbank_id: tx.id, pagbank_status: pagbankStatus });
  }

  // Transaction + amount check before anything is released.
  const refs = source.type === "order" ? [source.order.reference_id, paid.reference_id] : [paid.reference_id];
  const refused = checkSettlement(order, refs, paid);
  if (refused) {
    return answer(refused, { pagbank_id: tx.id, pagbank_charge_id: paid.id, paid_cents: paid.amount?.value ?? null });
  }

  // The regular purchase flow (same call as the webhook / status poll / 06h recovery).
  const { wonRace } = await finalizePaidOrder(admin, {
    orderId: order.id,
    userId: order.user_id,
    cohortId: order.cohort_id,
    charge: paid,
  });

  const [{ data: after }, { data: otherPaid }] = await Promise.all([
    admin.from("orders").select("status").eq("id", order.id).maybeSingle(),
    admin
      .from("orders")
      .select("id")
      .eq("user_id", order.user_id)
      .eq("cohort_id", order.cohort_id)
      .eq("status", "paid")
      .neq("id", order.id)
      .limit(1)
      .maybeSingle(),
  ]);
  const outcome = outcomeAfterFinalize({
    wonRace,
    statusAfter: (after?.status as string | undefined) ?? null,
    otherPaidOrderForTurma: !!otherPaid,
  });
  if (outcome.kind === "released") {
    console.warn("verify-payment: released a paid order on admin request — orderId=", order.id, "pagbank=", tx.id);
  }
  return answer(outcome, { pagbank_id: tx.id, pagbank_charge_id: paid.id, paid_cents: paid.amount?.value ?? null });
}
