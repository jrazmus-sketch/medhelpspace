import { sendPurchaseConfirmation } from "@/lib/email";
import { recordAdminAlert, formatBRL, paymentMethodLabel } from "@/lib/admin-notify";
import type { PagBankCharge } from "./types";
import { FINALIZABLE_STATUSES, isFinalizable } from "./order-rules";
import { enrollmentBlockingPurchase } from "@/lib/enrollment/purchase-block";
import { medhelp60PurchaseBlock } from "@/lib/catalog/medhelp60-purchase";

/**
 * The second edition of a Revalida Plus order, null for a single-edition order, or "mismatch"
 * when the Plus product does not start on the order's own turma (never granted). PostgREST may
 * hand the embedded product back as an object or a one-item array.
 */
export function plusEditions(
  product: unknown,
  orderCohortId: number,
): { secondCohortId: number } | "mismatch" | null {
  const p = (Array.isArray(product) ? product[0] : product) as
    | { kind?: string; first_cohort_id?: number; second_cohort_id?: number | null }
    | null
    | undefined;
  if (!p || p.kind !== "revalida_plus") return null;
  if (p.first_cohort_id !== orderCohortId || p.second_cohort_id == null || p.second_cohort_id === orderCohortId) {
    return "mismatch";
  }
  return { secondCohortId: p.second_cohort_id };
}

/** The name of what an order bought: a Plus or a MedHelp 60D independente by its product name, else the turma's. */
export function purchasedName(product: unknown, cohortName: string): string {
  const p = (Array.isArray(product) ? product[0] : product) as { kind?: string; name?: string | null } | null | undefined;
  return (p?.kind === "revalida_plus" || p?.kind === "medhelp_60d") && p.name?.trim() ? p.name.trim() : cohortName;
}

/** The kind of an order's embedded product, or null (no product / not readable). */
export function productKindOf(product: unknown): string | null {
  const p = (Array.isArray(product) ? product[0] : product) as { kind?: string } | null | undefined;
  return p?.kind ?? null;
}

// Race-safe transition of an order to 'paid' with idempotent membership
// provisioning and one-and-only-one purchase email. Safe to invoke concurrently
// from the webhook, the Pix status poll, and the charge-create immediate-paid
// branch — only the first caller wins each side effect.
//
// The safety mechanisms:
//   0. Amount reconciliation: the settled charge value must equal the order's
//      stored amount_cents, else we bail BEFORE any state-flip/grant (fail safe).
//   1. UPDATE ... WHERE status != 'paid' returns 0 rows for losers, so only
//      the winner runs provisioning + email.
//   2. INSERT into email_log (UNIQUE on user_id+kind+context_id) makes a
//      duplicate purchase email impossible even if (1) is bypassed.
// Did this buyer actually end up with access? The ONLY honest answer to "is the
// purchase done", and the reason it is asked separately: finalizePaidOrder has
// several fail-safe bail-outs (amount mismatch, promotion missing, membership
// upsert failed) and its `wonRace: false` ALSO means the perfectly normal "the
// webhook got there first". So neither the return value nor PagBank's own
// charge.status can tell a checkout screen whether to say "aprovado" — only the
// membership row can. Callers that report success to a buyer must use this.
export async function buyerHasAccess(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: any,
  userId: string,
  cohortId: number,
): Promise<boolean> {
  const { data, error } = await admin
    .from("user_cohort_memberships")
    .select("user_id")
    .eq("user_id", userId)
    .eq("cohort_id", cohortId)
    .maybeSingle();
  if (error) {
    // Unknown, so claim nothing: the caller shows "processing", the webhook and
    // the reconcile cron keep working, and the buyer is never told a lie.
    console.error("buyerHasAccess: membership read failed", userId, cohortId, error);
    return false;
  }
  return !!data;
}

export async function finalizePaidOrder(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: any,
  args: {
    orderId: string;
    userId: string;
    cohortId: number;
    charge: PagBankCharge;
  },
): Promise<{ wonRace: boolean }> {
  const { orderId, userId, cohortId, charge } = args;

  // Amount reconciliation (fail safe): never grant membership unless the amount
  // PagBank actually settled equals the amount we recorded on the order. Both
  // sides are integer cents (centavos) — order.amount_cents is stored in cents
  // (see charge route) and PagBankCharge.amount.value is documented as centavos
  // in types.ts. A mismatch means a tampered/underpaid charge; we bail before
  // flipping state so the order stays un-granted for manual review.
  const { data: orderRow, error: loadErr } = await admin
    .from("orders")
    .select("amount_cents, promotion_id, product_id, status, product:revalida_products(kind, name, first_cohort_id, second_cohort_id)")
    .eq("id", orderId)
    .maybeSingle();

  if (loadErr || !orderRow) {
    console.error("finalizePaidOrder: order load failed", orderId, loadErr);
    return { wonRace: false };
  }

  // A refunded order stays refunded. The status flip below used to match
  // `status != 'paid'`, which includes 'refunded' — so a late or replayed PAID
  // notification re-granted access (the grant runs BEFORE the flip) and turned
  // the refund back into a sale. 'paid' is simply "already done".
  if (!isFinalizable(orderRow.status as string)) {
    if (orderRow.status === "refunded") {
      console.warn("finalizePaidOrder: PAID settlement for a refunded order ignored", orderId);
    }
    return { wonRace: false };
  }

  const expectedCents = orderRow.amount_cents as number;
  const paidCents = charge.amount?.value;
  if (paidCents !== expectedCents) {
    console.error(
      "finalizePaidOrder: amount mismatch — refusing to grant",
      "orderId=",
      orderId,
      "expected_amount_cents=",
      expectedCents,
      "charged_value=",
      paidCents,
    );
    // Alert admins: this charge settled for a different amount than the order, so
    // access was NOT granted and the order is held for manual review. Without this
    // the only trace is the console.error above — invisible in production.
    const [{ data: mp }, { data: mc }] = await Promise.all([
      admin.from("profiles").select("email").eq("id", userId).maybeSingle(),
      admin.from("cohorts").select("name").eq("id", cohortId).maybeSingle(),
    ]);
    await recordAdminAlert({
      event: "payment_problem",
      title: `Pagamento retido — valor divergente (pago ${formatBRL(paidCents ?? 0)} vs esperado ${formatBRL(expectedCents)})`,
      body: "Cobrança liquidada com valor diferente do pedido; acesso não liberado.",
      metadata: {
        order_id: orderId,
        expected_cents: expectedCents,
        paid_cents: paidCents ?? null,
        buyer_email: (mp?.email as string | null) ?? null,
        cohort: (mc?.name as string | null) ?? null,
      },
      contextId: orderId,
      emailVars: {
        buyerEmail: (mp?.email as string | null) ?? "—",
        cohortName: (mc?.name as string | null) ?? "—",
        expectedAmount: formatBRL(expectedCents),
        paidAmount: formatBRL(paidCents ?? 0),
        orderId,
      },
    }).catch((e) => console.error("admin payment_problem alert failed", orderId, e));
    return { wonRace: false };
  }

  // One student, one enrollment (Karina 2026-11-26). The charge route refuses the purchase,
  // but a payment can still arrive for an order made BEFORE the student got another enrollment
  // (a Pix QR paid later). Granting here would create the second concurrent membership the
  // platform must never have, so the order is HELD un-granted and the admins are told: the
  // money is real and somebody has to decide (refund, or an administrative change).
  const { data: heldRows, error: heldErr } = await admin
    .from("user_cohort_memberships")
    .select("cohort_id, rollover_to_cohort_id, access_level, access_extended_until, cohort:cohorts(name, membership_ends_at, test_date)")
    .eq("user_id", userId);
  if (heldErr) {
    console.error("finalizePaidOrder: enrollment read failed — order kept pending", orderId, heldErr);
    return { wonRace: false };
  }
  const heldBy = enrollmentBlockingPurchase(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (heldRows ?? []).map((m: any) => ({
      cohort_id: m.cohort_id as number,
      rollover_to_cohort_id: (m.rollover_to_cohort_id as number | null) ?? null,
      access_level: (m.access_level as string | null) ?? null,
      access_extended_until: (m.access_extended_until as string | null) ?? null,
      cohort: Array.isArray(m.cohort) ? (m.cohort[0] ?? null) : (m.cohort ?? null),
    })),
    cohortId,
    new Date().toISOString(),
  );
  if (heldBy) {
    console.error("finalizePaidOrder: buyer already holds an enrollment in force — refusing a second membership", orderId, userId);
    const [{ data: hp }, { data: hc }] = await Promise.all([
      admin.from("profiles").select("email").eq("id", userId).maybeSingle(),
      admin.from("cohorts").select("name").eq("id", cohortId).maybeSingle(),
    ]);
    await recordAdminAlert({
      event: "payment_problem",
      title: "Pagamento retido — o aluno já possui matrícula vigente em outra turma",
      body: `Pagamento confirmado pelo PagBank para a ${(hc?.name as string | null) ?? "turma"}, mas o aluno já tem matrícula vigente na ${(heldBy.cohort?.name as string | null) ?? "outra turma"}. Nenhuma segunda matrícula foi criada. Decida: estornar o pedido ou tratar pelo painel (Membros).`,
      metadata: {
        order_id: orderId,
        stage: "enrolled_elsewhere",
        buyer_email: (hp?.email as string | null) ?? null,
        cohort: (hc?.name as string | null) ?? null,
        current_cohort: (heldBy.cohort?.name as string | null) ?? null,
      },
      contextId: `${orderId}:enrolled-elsewhere`,
      emailVars: {
        buyerEmail: (hp?.email as string | null) ?? "—",
        cohortName: (hc?.name as string | null) ?? "—",
        expectedAmount: formatBRL(expectedCents),
        paidAmount: formatBRL(paidCents ?? 0),
        orderId,
      },
    }).catch((e) => console.error("admin enrolled_elsewhere alert failed", orderId, e));
    return { wonRace: false };
  }

  // MedHelp 60D independente (Etapa 3, Karina 2026-12-08). An order that names a product whose kind cannot be read
  // is never granted (the database would give such a row no access anyway). A 60D order is granted only if the
  // buyer is still not blocked for the edition — a Pix QR stays payable after a regular enrollment, a Plus or
  // another 60D payment of the same edition appeared; granting it then would rewrite that enrollment. The order
  // is HELD un-granted and the admins decide (refund). Commercial suspension after the order was made does NOT
  // hold it: the buyer bought while the product was on sale. A failed check keeps the order pending (retried).
  const orderKind = productKindOf(orderRow.product);
  if (orderRow.product_id != null && orderKind == null) {
    console.error("finalizePaidOrder: the order's product could not be identified — refusing to grant", orderId);
    await recordAdminAlert({
      event: "payment_problem",
      title: `Pagamento retido — produto do pedido não identificado (pedido ${orderId})`,
      body: "O pedido indica um produto que não pôde ser lido. Nenhum acesso foi concedido; pedido mantido para nova tentativa.",
      metadata: { order_id: orderId, user_id: userId, product_id: orderRow.product_id, stage: "product_unreadable" },
      contextId: `${orderId}:product-unreadable`,
      emailVars: { buyerEmail: "—", cohortName: "—", expectedAmount: formatBRL(expectedCents), paidAmount: formatBRL(paidCents ?? 0), orderId },
    }).catch((e) => console.error("admin product_unreadable alert failed", orderId, e));
    return { wonRace: false };
  }
  if (orderKind === "medhelp_60d") {
    const m60 = await medhelp60PurchaseBlock(admin, userId, Number(orderRow.product_id), orderId);
    if (m60.error) return { wonRace: false };
    if (m60.reason) {
      // The block ignores this order's own payment and the enrollment it already granted, so a retry after a
      // failed status flip (or a second confirmer racing the first) passes and finishes the flip below. Reaching
      // here means another right to this edition. The money is real: the order is recorded as paid, exactly like
      // a duplicate payment above, so it can be refunded from Admin → Financeiro (the refund route accepts only
      // paid orders; a pending one would be retried by reconcile-pix forever). Nothing is granted.
      console.error("finalizePaidOrder: MedHelp 60D order blocked for this edition — not granted", orderId, m60.reason);
      const { data: flipped } = await admin
        .from("orders")
        .update({ status: "paid", pagbank_charge_id: charge.id, pagbank_response: charge as unknown as Record<string, unknown> })
        .eq("id", orderId)
        .in("status", FINALIZABLE_STATUSES as unknown as string[])
        .select("id");
      if (!flipped || flipped.length === 0) return { wonRace: false };
      const [{ data: bp }, { data: bc }] = await Promise.all([
        admin.from("profiles").select("email").eq("id", userId).maybeSingle(),
        admin.from("cohorts").select("name").eq("id", cohortId).maybeSingle(),
      ]);
      await recordAdminAlert({
        event: "payment_problem",
        title: `Pagamento em duplicidade — MedHelp 60D de uma edição que o aluno já possui (pedido ${orderId})`,
        body: `Pagamento confirmado pelo PagBank para o MedHelp 60D da ${(bc?.name as string | null) ?? "edição"}, mas o aluno já tem direito a esta edição (${m60.reason}). Nenhuma matrícula foi alterada. Estorne este pedido em Admin → Financeiro; o estorno não remove o acesso que o aluno já tinha.`,
        metadata: {
          order_id: orderId,
          stage: "medhelp60_blocked",
          reason: m60.reason,
          buyer_email: (bp?.email as string | null) ?? null,
          cohort: (bc?.name as string | null) ?? null,
        },
        contextId: `${orderId}:medhelp60-blocked`,
        emailVars: {
          buyerEmail: (bp?.email as string | null) ?? "—",
          cohortName: (bc?.name as string | null) ?? "—",
          expectedAmount: formatBRL(expectedCents),
          paidAmount: formatBRL(paidCents ?? 0),
          orderId,
        },
      }).catch((e) => console.error("admin medhelp60_blocked alert failed", orderId, e));
      return { wonRace: false };
    }
  }

  // Membership grant happens BEFORE the status flip, and its {error} is checked
  // (Bug 1 fix). Two reasons this ordering matters:
  //   1. The upsert is idempotent (onConflict user_id,cohort_id), so two
  //      concurrent finalizers both upserting is harmless — access is never
  //      lost to whichever caller happens to lose the status-flip race below.
  //   2. If the upsert FAILS, we must bail out BEFORE marking the order 'paid'.
  //      Every retry path (webhook replay, Pix status poll, reconcile-pix cron)
  //      short-circuits on `status != 'paid'`, so a paid-but-ungranted order
  //      would previously never be retried — the buyer paid with no access and
  //      no way back in. Leaving status alone here keeps the door open.
  //
  // A launch-condition order (orders.promotion_id, frozen at charge time) carries
  // its rollover in the SAME upsert, so the promise can never be lost separately
  // from the grant: either the buyer gets access with the rollover flag, or neither
  // is written and the retry paths try again. Non-promo orders leave the promo
  // columns out entirely, so a later plain purchase never clears an existing flag.
  // Second payment for a turma this buyer already paid for (e.g. a Pix QR paid
  // after a card went through — the checkout refuses that combination, but a QR
  // stays payable at PagBank for its whole window). The money is real, so the
  // order is recorded as paid; but the access already exists and must not be
  // rewritten (a promo upsert would overwrite the paid order's promise), no
  // second receipt goes out, and an admin is told to refund it.
  const { data: otherPaid } = await admin
    .from("orders")
    .select("id")
    .eq("user_id", userId)
    .eq("cohort_id", cohortId)
    .eq("status", "paid")
    .neq("id", orderId)
    .limit(1)
    .maybeSingle();
  if (otherPaid) {
    const { data: flipped } = await admin
      .from("orders")
      .update({ status: "paid", pagbank_charge_id: charge.id, pagbank_response: charge as unknown as Record<string, unknown> })
      .eq("id", orderId)
      .in("status", FINALIZABLE_STATUSES as unknown as string[])
      .select("id");
    if (flipped && flipped.length > 0) {
      const [{ data: mp }, { data: mc }] = await Promise.all([
        admin.from("profiles").select("email").eq("id", userId).maybeSingle(),
        admin.from("cohorts").select("name").eq("id", cohortId).maybeSingle(),
      ]);
      await recordAdminAlert({
        event: "payment_problem",
        title: `Pagamento em duplicidade — estorne o pedido ${orderId} (${formatBRL(paidCents ?? 0)})`,
        body: `O aluno já tinha um pedido pago para esta turma (${otherPaid.id as string}) e pagou de novo. O acesso continua o mesmo; estorne este pedido em Admin → Financeiro. O estorno não remove o acesso pago pelo outro pedido.`,
        metadata: {
          order_id: orderId,
          other_paid_order_id: otherPaid.id,
          user_id: userId,
          cohort_id: cohortId,
          stage: "duplicate_payment",
        },
        contextId: orderId,
        emailVars: {
          buyerEmail: (mp?.email as string | null) ?? "—",
          cohortName: (mc?.name as string | null) ?? "—",
          expectedAmount: formatBRL(expectedCents),
          paidAmount: formatBRL(paidCents ?? 0),
          orderId,
        },
      }).catch((e) => console.error("admin duplicate_payment alert failed", orderId, e));
    }
    return { wonRace: false };
  }

  // The membership carries the product it was bought as and the order that paid for it; both
  // follow the row when it passes to the next edition, so a refund finds it in whichever turma.
  const membershipRow: Record<string, unknown> = { user_id: userId, cohort_id: cohortId, source_order_id: orderId };
  if (orderRow.product_id != null) membershipRow.product_id = orderRow.product_id as number;
  // Access level (schema-patch-60d-etapa1-acesso.sql): with a product, the database derives it from the product
  // kind (trigger); a turma order without a product is the full preparation, stated explicitly — an enrollment
  // without a level gives no access.
  else membershipRow.access_level = "completo";
  // Revalida Plus = ONE membership for two editions: it starts on the first and carries the
  // pending passage to the second (apply_promotion_rollovers moves it at the end of the first
  // turma's access, once that exam was held — schema-patch-revalida-plus-passage.sql). The
  // product comes embedded in the order read above, so a Plus order can never be granted as a
  // plain single-edition membership because a second read failed.
  const plus = plusEditions(orderRow.product, cohortId);
  if (plus === "mismatch") {
    console.error("finalizePaidOrder: Plus product does not start on the order's turma — refusing to grant", orderId);
    await recordAdminAlert({
      event: "payment_problem",
      title: `Pagamento retido — produto Revalida Plus inconsistente (pedido ${orderId})`,
      body: "O pedido é de um Revalida Plus cuja primeira edição não é a turma do pedido. Pedido mantido pendente; nenhum acesso foi concedido.",
      metadata: { order_id: orderId, user_id: userId, product_id: orderRow.product_id, stage: "plus_product_mismatch" },
      contextId: orderId,
      emailVars: {
        buyerEmail: "—",
        cohortName: "—",
        expectedAmount: formatBRL(expectedCents),
        paidAmount: formatBRL(paidCents ?? 0),
        orderId,
      },
    }).catch((e) => console.error("admin plus_product_mismatch alert failed", orderId, e));
    return { wonRace: false };
  }
  if (plus) membershipRow.rollover_to_cohort_id = plus.secondCohortId;
  const promotionId = (orderRow.promotion_id as number | null) ?? null;
  if (promotionId != null) {
    const { data: promo, error: promoErr } = await admin
      .from("cohort_promotions")
      .select("rollover_to_cohort_id")
      .eq("id", promotionId)
      .maybeSingle();
    if (promoErr || !promo) {
      // Fail safe like the grant itself: without the promo row we cannot honour
      // the rollover, so keep the order pending for retry instead of granting a
      // membership that silently lacks what the buyer paid for.
      console.error("finalizePaidOrder: promotion load failed — refusing to grant", orderId, promoErr);
      await recordAdminAlert({
        event: "payment_problem",
        title: `Pagamento retido — condição especial não encontrada (pedido ${orderId})`,
        body: "O pedido foi feito na condição especial de lançamento, mas a promoção não pôde ser lida. Pedido mantido pendente para nova tentativa automática.",
        metadata: { order_id: orderId, user_id: userId, promotion_id: promotionId, stage: "promotion_load_failed" },
        contextId: orderId,
        emailVars: {
          buyerEmail: "—",
          cohortName: "—",
          expectedAmount: formatBRL(expectedCents),
          paidAmount: formatBRL(paidCents ?? 0),
          orderId,
        },
      }).catch((e) => console.error("admin promotion_load_failed alert failed", orderId, e));
      return { wonRace: false };
    }
    membershipRow.promotion_id = promotionId;
    membershipRow.rollover_to_cohort_id = promo.rollover_to_cohort_id as number;
  }

  const { error: membershipErr } = await admin
    .from("user_cohort_memberships")
    .upsert(membershipRow, { onConflict: "user_id,cohort_id" });

  if (membershipErr) {
    console.error(
      "finalizePaidOrder: membership upsert failed — refusing to mark order paid",
      orderId,
      membershipErr,
    );
    // Alert admins: money moved but access was NOT granted and the order stays
    // pending so a later retry (webhook/poll/cron) can attempt the grant again.
    // Without this the only trace is the console.error above — invisible in prod.
    const [{ data: mp }, { data: mc }] = await Promise.all([
      admin.from("profiles").select("email").eq("id", userId).maybeSingle(),
      admin.from("cohorts").select("name").eq("id", cohortId).maybeSingle(),
    ]);
    await recordAdminAlert({
      event: "payment_problem",
      title: `Pagamento retido — falha ao liberar acesso (turma ${(mc?.name as string | null) ?? cohortId})`,
      body: "Cobrança confirmada pelo PagBank, mas a concessão de acesso (user_cohort_memberships) falhou. Pedido mantido pendente para nova tentativa automática.",
      metadata: {
        order_id: orderId,
        user_id: userId,
        cohort_id: cohortId,
        stage: "membership_grant_failed",
        db_error: membershipErr.message ?? String(membershipErr),
      },
      contextId: orderId,
      emailVars: {
        buyerEmail: (mp?.email as string | null) ?? "—",
        cohortName: (mc?.name as string | null) ?? "—",
        expectedAmount: formatBRL(expectedCents),
        paidAmount: formatBRL(paidCents ?? 0),
        orderId,
      },
    }).catch((e) => console.error("admin membership_grant_failed alert failed", orderId, e));
    return { wonRace: false };
  }

  const { data: winners, error: updErr } = await admin
    .from("orders")
    .update({
      status: "paid",
      // Persist the settled charge id (CHAR_…) so refunds work later. The card
      // path also sets this at charge-create time, but the Pix/Orders-API path
      // only learns the charge id here, once a PAID charge appears on the order.
      pagbank_charge_id: charge.id,
      pagbank_response: charge as unknown as Record<string, unknown>,
    })
    .eq("id", orderId)
    .in("status", FINALIZABLE_STATUSES as unknown as string[])
    .select("id");

  if (updErr) {
    // Membership was already granted above — the buyer has access — but the
    // order's own status didn't flip, so it stays 'pending' and gets retried by
    // webhook replay / status poll / reconcile-pix. Alert so this isn't silent.
    console.error(
      "finalizePaidOrder: order status flip failed after membership was granted",
      orderId,
      updErr,
    );
    await recordAdminAlert({
      event: "payment_problem",
      title: `Pedido pago sem atualização de status — ação pode ser necessária (pedido ${orderId})`,
      body: "Acesso já foi liberado ao aluno, mas a atualização do pedido para 'paid' falhou. O pedido será reprocessado automaticamente (webhook/poll/cron).",
      metadata: {
        order_id: orderId,
        user_id: userId,
        cohort_id: cohortId,
        stage: "status_flip_failed",
        db_error: updErr.message ?? String(updErr),
      },
      contextId: orderId,
      emailVars: {
        buyerEmail: "—",
        cohortName: "—",
        expectedAmount: formatBRL(expectedCents),
        paidAmount: formatBRL(paidCents ?? 0),
        orderId,
      },
    }).catch((e) => console.error("admin status_flip_failed alert failed", orderId, e));
    return { wonRace: false };
  }
  if (!winners || winners.length === 0) {
    return { wonRace: false };
  }

  // MedHelp 60D (final audit, 2026-12-09): two DIFFERENT 60D payments of the same student confirmed at the same instant
  // (a card and a Pix QR) both pass the checks above, because neither was paid yet when the other looked. After the
  // flip, every paid 60D order of the edition that is not the one paying for the enrollment is a duplicate: it is
  // alerted once (the alert's (event, context) key dedupes the two finalizers) so the admins refund it, and if it is
  // this order, no receipt or Purchase event goes out for it. 60D orders only: the regular flow is left exactly as it is.
  if (orderKind === "medhelp_60d") {
    const [{ data: paidRows }, { data: mem }] = await Promise.all([
      admin.from("orders").select("id, product:revalida_products(kind)")
        .eq("user_id", userId).eq("cohort_id", cohortId).eq("status", "paid"),
      admin.from("user_cohort_memberships").select("source_order_id").eq("user_id", userId).eq("cohort_id", cohortId).maybeSingle(),
    ]);
    const paid60 = ((paidRows ?? []) as { id: string; product: unknown }[]).filter((r) => productKindOf(r.product) === "medhelp_60d").map((r) => r.id);
    const source = (mem?.source_order_id as string | null) ?? null;
    const dups: string[] = source && paid60.includes(source) ? paid60.filter((id: string) => id !== source) : [];
    for (const dupId of dups) {
      await recordAdminAlert({
        event: "payment_problem",
        title: `Pagamento em duplicidade — estorne o pedido ${dupId} (MedHelp 60D)`,
        body: `O aluno pagou duas vezes o MedHelp 60D desta edição, com confirmações simultâneas. A matrícula é paga pelo pedido ${source}; estorne o pedido ${dupId} em Admin → Financeiro. O estorno não remove o acesso pago pelo outro pedido.`,
        metadata: { order_id: dupId, other_paid_order_id: source, user_id: userId, cohort_id: cohortId, stage: "duplicate_payment" },
        contextId: `${dupId}:medhelp60-duplicate`,
        emailVars: { buyerEmail: "—", cohortName: "—", expectedAmount: formatBRL(expectedCents), paidAmount: formatBRL(paidCents ?? 0), orderId: dupId },
      }).catch((e) => console.error("admin medhelp60 duplicate alert failed", dupId, e));
    }
    if (dups.includes(orderId)) return { wonRace: false };
  }

  // §6.5 Guarantee A (FREE-FUNNEL-BUILD-SPEC): a purchase removes the buyer from
  // the lead drip, so an early R$3.290 buyer never receives the deeper R$2.990
  // last-minute email. Matched by email (leads has no user_id; stored lowercased).
  // Best-effort — a failure here must never affect the grant.
  try {
    const { data: buyer } = await admin
      .from("profiles")
      .select("email")
      .eq("id", userId)
      .maybeSingle();
    const buyerEmail = (buyer?.email as string | null)?.toLowerCase();
    if (buyerEmail) {
      await admin
        .from("leads")
        .update({ drip_status: "converted", converted_at: new Date().toISOString() })
        .eq("email", buyerEmail)
        .neq("drip_status", "converted");
    }
  } catch (e) {
    console.error("lead convert flip failed", orderId, e);
  }

  // Meta Conversions API Purchase — only the race winner gets here, so one
  // order = one Purchase (meta_capi_events backs that up). Skips R$ 0, internal
  // tests and buyers who did not accept advertising cookies. Awaited (serverless)
  // and never throws. Lazy import: capi.ts is server-only, and this module is
  // also loaded by unit tests.
  if (expectedCents > 0) {
    try {
      const { sendRevalidaPurchase } = await import("@/lib/meta/capi");
      await sendRevalidaPurchase(orderId);
    } catch (e) {
      console.error("meta capi: load failed", orderId, e);
    }
  }

  // Email idempotency: UNIQUE (user_id, kind, context_id) on email_log means
  // the second insert with the same context_id (order id) fails — never sends.
  const { error: logErr } = await admin
    .from("email_log")
    .insert({ user_id: userId, kind: "purchase", context_id: orderId });

  if (logErr) {
    // 23505 = unique_violation → email already sent for this order; skip.
    if (logErr.code !== "23505") {
      console.error("email_log insert failed (purchase)", orderId, logErr);
    }
    return { wonRace: true };
  }

  const [{ data: profile }, { data: cohort }] = await Promise.all([
    admin.from("profiles").select("email, display_name").eq("id", userId).single(),
    admin.from("cohorts").select("name").eq("id", cohortId).single(),
  ]);

  // What was bought, by name: a Revalida Plus is named as the product (two editions), a single
  // edition as its turma — in the purchase e-mail and in the admin alert.
  const boughtName = purchasedName(orderRow.product, (cohort?.name as string | null) ?? "");

  if (profile?.email) {
    // AWAIT the send — do NOT fire-and-forget. This runs on Vercel serverless,
    // where the function is frozen the instant the route handler returns its
    // response; an un-awaited Resend HTTP call is cut off mid-flight and never
    // completes unless a later invocation happens to thaw the same warm
    // container. That's the exact reason Pix purchases delivered (the QR screen
    // keeps polling /status, thawing the container) while one-shot credit-card
    // charges logged the email but never sent it. Awaiting keeps the function
    // alive until Resend actually accepts the message.
    // MedHelp 60D independente (Etapa 6): its buyer gets the confirmation of THEIR product — "acesso programado" before the
    // opening, "acesso liberado" after it — never the full-preparation text ("acesso completo", Questões, MedVoice…).
    // The other kinds of order keep exactly the call they always had. The 60D code is loaded only for a 60D order.
    const sendPromise =
      orderKind === "medhelp_60d"
        ? import("@/lib/medhelp60/emails-server").then((m) =>
            m.sendMedhelp60Confirmation(admin, {
              userId,
              cohortId,
              to: profile.email as string,
              name: (profile.display_name as string | null) ?? "",
              recordOpening: true,
            }),
          )
        : sendPurchaseConfirmation({
            to: profile.email as string,
            name: (profile.display_name as string | null) ?? "",
            cohortName: boughtName,
          });
    const sendResult = await sendPromise.catch((err) => {
      console.error("Purchase email send threw:", orderId, err);
      return { ok: false as const, reason: "send_threw" };
    });

    if (!sendResult.ok) {
      // The email_log row is a "this purchase email was handled" claim that
      // dedupes concurrent finalizers. The send actually failed, so release the
      // claim — otherwise the row lies (says sent when it wasn't) and the admin
      // "resend" tool / any retry path would be deduped into silence.
      console.error("Purchase email not sent:", orderId, sendResult.reason);
      await admin
        .from("email_log")
        .delete()
        .eq("user_id", userId)
        .eq("kind", "purchase")
        .eq("context_id", orderId);
    }
  }

  // Alert admins of the new paid order — instant emails to opted-in admins, plus a
  // row in admin_alerts for the daily digest. Keyed on the order id so concurrent
  // finalizers fire it once. Best-effort: a failed alert never affects the grant.
  const buyerName =
    ((profile?.display_name as string | null) ||
      (profile?.email as string | null)?.split("@")[0] ||
      "Novo aluno") as string;
  await recordAdminAlert({
    event: "new_purchase",
    title: `Nova compra — ${boughtName || "turma"} (${formatBRL(expectedCents)})`,
    body: plus ? `${buyerName} comprou ${boughtName} e entrou na turma ${cohort?.name ?? ""}.` : `${buyerName} entrou na turma ${cohort?.name ?? ""}.`,
    metadata: {
      order_id: orderId,
      user_id: userId,
      cohort: (cohort?.name as string | null) ?? null,
      amount_cents: expectedCents,
      payment_method: charge.payment_method?.type ?? null,
    },
    contextId: orderId,
    emailVars: {
      buyerName,
      buyerEmail: (profile?.email as string | null) ?? "—",
      cohortName: (cohort?.name as string | null) ?? "—",
      amount: formatBRL(expectedCents),
      paymentMethod: paymentMethodLabel(charge.payment_method?.type),
      orderId,
    },
  }).catch((e) => console.error("admin new_purchase alert failed", orderId, e));

  return { wonRace: true };
}
