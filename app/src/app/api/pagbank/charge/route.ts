import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createCharge, createPixOrder, getWebhookBaseUrl, getInstallmentOptions } from "@/lib/pagbank/api";
import type { PagBankChargeRequest, PagBankCustomer, PagBankOrderRequest } from "@/lib/pagbank/types";
import { finalizePaidOrder, buyerHasAccess } from "@/lib/pagbank/finalize";
import { livePixBlocksCardMessage } from "@/lib/pagbank/order-rules";
import { getCohortProduct } from "@/lib/queries/cohort-products";
import { productSnapshot } from "@/lib/product-snapshot";
import { getActivePromotionForCohort } from "@/lib/cohort-promotions";
import { COUPON_BLOCKED_MESSAGE } from "@/lib/cohort-promotions-shared";
import { PRICE_CHANGED_MESSAGE, couponNotCombinableMessage } from "@/lib/cohort-sale";
import {
  billingFromTomador,
  isValidCpf,
  normalizeNfseTomador,
  onlyDigits,
  resolveCheckoutStudent,
  validateBilling,
  validateCheckoutStudent,
  validateNfseTomador,
  type BillingDetails,
  type CheckoutStudent,
  type NfseTomador,
} from "@/lib/br";
import { checkRateLimit, getClientIp } from "@/lib/pagbank/rate-limit";
import { REF_COOKIE, resolveAttribution } from "@/lib/ambassadors/attribution";
import { ADS_CLICK_COOKIE, decodeAdsClick } from "@/lib/ads-click";
import { captureMetaContext } from "@/lib/meta/capi";
import { enrollmentBlockingPurchase, ENROLLED_ELSEWHERE_MESSAGE } from "@/lib/enrollment/purchase-block";
import {
  MEDHELP60_COUPON_MESSAGE, medhelp60BlockMessage, medhelp60PurchaseBlock, medhelp60ReasonIn,
} from "@/lib/catalog/medhelp60-purchase";

// pt-BR error for both the credit-card in-flight guard (app-layer) and the
// idx_orders_one_pending_card_per_user_cohort unique-violation (DB-layer) —
// see schema-patch-card-order-dedup.sql.
const CARD_ORDER_IN_PROGRESS_ERROR =
  "Já existe um pagamento em processamento para esta turma. Aguarde alguns instantes e tente novamente.";

// A pending credit_card order should only ever exist for the few seconds of the
// PagBank /charges round-trip. Anything older than this is treated as abandoned
// (e.g. a crash mid-charge) rather than genuinely in flight, so it doesn't block
// a legitimate retry forever once the dedup index is in place.
const CARD_ORDER_STALE_MS = 15 * 60 * 1000;

// Dedicated, tighter per-IP limiter for the guest signup/login path below (account
// creation + password testing). checkRateLimit() from lib/pagbank/rate-limit is a
// generic 60 req/min backstop shared by every route that imports it (webhook,
// coupons/validate, installments) — this route also uses it, but auth.admin.createUser
// / signInWithPassword are a much higher-value abuse target (account-creation
// flooding, credential stuffing) than a read-only coupon/installment check, so they
// get their own much stricter, independently-keyed bucket. Mirrors the fixed-window
// pattern in lib/pagbank/rate-limit.ts.
type GuestAuthBucket = { count: number; resetAt: number };
const guestAuthBuckets = new Map<string, GuestAuthBucket>();
const GUEST_AUTH_WINDOW_MS = 60_000;
const GUEST_AUTH_MAX_PER_WINDOW = 5;

function checkGuestAuthRateLimit(ip: string): boolean {
  const now = Date.now();
  const bucket = guestAuthBuckets.get(ip);
  if (!bucket || bucket.resetAt < now) {
    guestAuthBuckets.set(ip, { count: 1, resetAt: now + GUEST_AUTH_WINDOW_MS });
    return true;
  }
  if (bucket.count >= GUEST_AUTH_MAX_PER_WINDOW) return false;
  bucket.count += 1;
  return true;
}

export async function POST(request: NextRequest) {
  let body: {
    cohortSlug: string;
    paymentMethod: "pix" | "credit_card";
    installments?: number;
    encryptedCard?: string;
    cardHolder?: string;
    cpf?: string; // card HOLDER's CPF, digits only, required for credit_card
    cardBin?: string; // first 6 card digits, for brand-accurate installment rates
    // Guest checkout: client sends one of these when the visitor isn't logged in.
    // signup creates the account (auto-confirmed — payment proves the buyer is real);
    // login signs in an existing account before charging.
    signup?: { email: string; password: string; displayName?: string | null };
    login?: { email: string; password: string };
    couponCode?: string;
    // The turma price the checkout page displayed. A mismatch with the live price (a
    // promotion ended or started while the page was open) refuses the charge — the buyer
    // is never charged a number they were not shown. Optional: older pages omit it.
    expectedPriceCents?: number;
    // "Dados para a nota fiscal" (Karina 2026-10-28, same block as ClinAct): who
    // the nota is for, and the student when that is someone else.
    tomador?: Partial<NfseTomador>;
    student?: Partial<CheckoutStudent>;
    // Legacy shape (a checkout page loaded before that block shipped).
    billing?: Partial<BillingDetails>;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Requisição inválida" }, { status: 400 });
  }

  const {
    cohortSlug,
    paymentMethod,
    installments = 1,
    encryptedCard,
    cardHolder,
    cardBin,
    signup,
    login,
    couponCode,
    billing: rawBilling,
  } = body;

  // Validate + normalize the nota data up front (before creating an account or
  // redeeming a coupon) so a bad form never leaves side effects behind.
  let tomador: NfseTomador | null = null;
  let billing: BillingDetails;
  if (body.tomador) {
    tomador = normalizeNfseTomador(body.tomador);
    const notaErr = validateNfseTomador(tomador);
    if (notaErr) {
      return NextResponse.json({ error: `Dados da compra: ${notaErr}` }, { status: 400 });
    }
    const student = resolveCheckoutStudent(tomador, body.student);
    const studentErr = validateCheckoutStudent(student);
    if (studentErr) {
      return NextResponse.json({ error: studentErr }, { status: 400 });
    }
    billing = billingFromTomador(tomador, student);
  } else {
    const billingErr = validateBilling(rawBilling);
    if (billingErr) {
      return NextResponse.json({ error: billingErr }, { status: 400 });
    }
    const isPj = rawBilling!.personType === "pj";
    billing = {
      personType: isPj ? "pj" : "pf",
      firstName: rawBilling!.firstName!.trim(),
      lastName: rawBilling!.lastName!.trim(),
      cpf: onlyDigits(rawBilling!.cpf!),
      // Company fields only exist on a PJ sale — never left over from a form the
      // buyer switched back to PF.
      companyName: isPj ? rawBilling!.companyName!.trim().slice(0, 200) : "",
      cnpj: isPj ? onlyDigits(rawBilling!.cnpj!) : "",
      companyEmail: isPj ? (rawBilling!.companyEmail ?? "").trim().slice(0, 200) : "",
      cep: onlyDigits(rawBilling!.cep!),
      address: rawBilling!.address!.trim(),
      number: rawBilling!.number!.trim(),
      neighborhood: rawBilling!.neighborhood?.trim() ?? "",
      city: rawBilling!.city!.trim(),
      state: rawBilling!.state!.trim().toUpperCase(),
      phone: onlyDigits(rawBilling!.phone ?? ""),
    };
  }
  // The card is payment only: its holder is never the tomador. The checkout
  // sends the holder's CPF; a legacy page (no tomador) used the billing CPF.
  const cpf = tomador ? onlyDigits(body.cpf ?? "") : billing.cpf;
  if (paymentMethod === "credit_card" && !isValidCpf(cpf)) {
    return NextResponse.json({ error: "CPF do titular do cartão inválido." }, { status: 400 });
  }

  // Launch condition (cohort_promotions). Read once: it decides whether a coupon
  // may be used at all, and it is frozen onto the order below so a Pix paid after
  // the window closes still gets the rollover the buyer was shown. The coupon
  // refusal happens here, before any account is created, so it leaves no side
  // effects; redeem_coupon enforces the same rule in the DB.
  const promotion = await getActivePromotionForCohort(cohortSlug);
  if (promotion?.blocksCoupons && couponCode?.trim()) {
    return NextResponse.json({ error: COUPON_BLOCKED_MESSAGE }, { status: 400 });
  }

  const supabase = await createClient();
  let { data: { user } } = await supabase.auth.getUser();

  // Guest path: caller is not logged in but supplied signup or login credentials.
  // We create-and-sign-in (or just sign-in) here so the rest of the charge flow
  // — order insert, RLS checks, membership lookups — runs as an authenticated user.
  // Rate-limit BEFORE any auth.admin.createUser / signInWithPassword call: this is
  // an unauthenticated, unlimited-by-default surface for account-creation flooding
  // and credential stuffing. Two layers, keyed per-IP: the shared backstop used by
  // the sibling public routes, plus a tighter limiter dedicated to this path.
  if (!user && (signup || login)) {
    const guestIp = getClientIp(request.headers);
    if (!checkRateLimit(guestIp) || !checkGuestAuthRateLimit(guestIp)) {
      return NextResponse.json({ error: "Muitas tentativas. Aguarde um momento." }, { status: 429 });
    }
  }
  if (!user && signup) {
    if (!signup.email || !signup.password) {
      return NextResponse.json({ error: "E-mail e senha são obrigatórios." }, { status: 400 });
    }
    if (signup.password.length < 8) {
      return NextResponse.json({ error: "A senha deve ter no mínimo 8 caracteres." }, { status: 400 });
    }

    const adminAuth = createAdminClient();
    const { error: createErr } = await adminAuth.auth.admin.createUser({
      email: signup.email,
      password: signup.password,
      email_confirm: true, // payment is the real verification
      user_metadata: { display_name: signup.displayName ?? null },
    });
    if (createErr) {
      const msg = createErr.message.toLowerCase();
      const alreadyExists = msg.includes("already") || msg.includes("registered");
      if (!alreadyExists) {
        console.error("Guest signup failed:", createErr);
        return NextResponse.json({ error: "Erro ao criar conta. Tente novamente." }, { status: 400 });
      }
      // Account already exists. This is the common "backed out of the Pix QR, came
      // back to finish paying" case: the buyer's own account was created moments ago
      // (we create it before payment because Pix confirms asynchronously). Fall
      // through to sign-in — if the password matches, it's them and we continue the
      // purchase instead of dead-ending; if it doesn't, the guard below sends them to
      // the login option.
    }

    const { data: signInData, error: signInErr } = await supabase.auth.signInWithPassword({
      email: signup.email,
      password: signup.password,
    });
    if (signInErr || !signInData.user) {
      if (createErr) {
        // Pre-existing account + wrong password → genuinely someone else's email
        // (or a typo). Guide them to the login flow.
        return NextResponse.json(
          { error: "Este e-mail já tem conta. Use a opção 'Já tem conta? Entrar'." },
          { status: 400 },
        );
      }
      console.error("Post-signup sign-in failed:", signInErr);
      return NextResponse.json({ error: "Conta criada, mas falha ao iniciar sessão." }, { status: 500 });
    }
    user = signInData.user;
  } else if (!user && login) {
    if (!login.email || !login.password) {
      return NextResponse.json({ error: "E-mail e senha são obrigatórios." }, { status: 400 });
    }
    const { data: signInData, error: signInErr } = await supabase.auth.signInWithPassword({
      email: login.email,
      password: login.password,
    });
    if (signInErr || !signInData.user) {
      return NextResponse.json({ error: "E-mail ou senha incorretos." }, { status: 400 });
    }
    user = signInData.user;
  }

  if (!user) {
    return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
  }

  // Authoritative product (price + saleability) from the DB catalog. null means
  // the slug doesn't exist or isn't currently for sale — reject either way. The
  // amount charged below is derived from product.priceCents, never from the client.
  const product = await getCohortProduct(cohortSlug);
  if (!product) {
    return NextResponse.json({ error: "Turma inválida" }, { status: 400 });
  }
  // Refused BEFORE any coupon is redeemed or order created, so it leaves nothing behind.
  if (typeof body.expectedPriceCents === "number" && body.expectedPriceCents !== product.priceCents) {
    return NextResponse.json({ error: PRICE_CHANGED_MESSAGE, priceChanged: true }, { status: 409 });
  }

  const admin = createAdminClient();

  // Check for existing active membership — prevent double-buy. A turma the buyer will PASS to
  // (Revalida Plus second edition, or the launch condition's next turma) is already theirs too:
  // buying it again would pay twice for the same access.
  const { data: existingRows } = await admin
    .from("user_cohort_memberships")
    .select("user_id")
    .eq("user_id", user.id)
    .or(`cohort_id.eq.${product.id},rollover_to_cohort_id.eq.${product.id}`)
    .limit(1);
  const existingMembership = (existingRows ?? [])[0] ?? null;

  if (existingMembership) {
    return NextResponse.json({ error: "Você já tem acesso a esta turma" }, { status: 409 });
  }

  // MedHelp 60D independente (Etapa 3, Karina 2026-12-08). getCohortProduct above already refused it unless it is
  // authorized, the general switch is on and it is inside its sale window. Here, before any coupon, order or
  // charge: the same-edition blocks (also before the opening). No coupon, launch condition or ambassador applies
  // to it in this stage. A failed read refuses (never charge on an unknown). The orders trigger repeats all this.
  if (product.productKind === "medhelp_60d") {
    if (couponCode?.trim()) return NextResponse.json({ error: MEDHELP60_COUPON_MESSAGE }, { status: 400 });
    if (promotion) return NextResponse.json({ error: medhelp60BlockMessage("MEDHELP60_NOT_FOR_SALE") }, { status: 409 });
    if (product.productId == null) return NextResponse.json({ error: "Turma inválida" }, { status: 400 });
    const m60 = await medhelp60PurchaseBlock(admin, user.id, product.productId);
    if (m60.error) {
      return NextResponse.json({ error: "Não foi possível verificar sua matrícula. Tente novamente." }, { status: 503 });
    }
    if (m60.reason) {
      return NextResponse.json({ error: medhelp60BlockMessage(m60.reason), medhelp60Blocked: m60.reason }, { status: 409 });
    }
  }

  // One student, one enrollment (Karina 2026-11-26): an enrollment in force in ANOTHER turma
  // refuses the purchase here, before any coupon is redeemed, order created or charge sent.
  // A failed read refuses too — never charge on an unknown.
  const { data: enrollmentRows, error: enrollmentErr } = await admin
    .from("user_cohort_memberships")
    .select("cohort_id, rollover_to_cohort_id, access_level, access_extended_until, cohort:cohorts(name, membership_ends_at, test_date)")
    .eq("user_id", user.id);
  if (enrollmentErr) {
    console.error("charge: enrollment read failed", user.id, enrollmentErr);
    return NextResponse.json({ error: "Não foi possível verificar sua matrícula. Tente novamente." }, { status: 503 });
  }
  const blockingEnrollment = enrollmentBlockingPurchase(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (enrollmentRows ?? []).map((m: any) => ({
      cohort_id: m.cohort_id as number,
      rollover_to_cohort_id: (m.rollover_to_cohort_id as number | null) ?? null,
      access_level: (m.access_level as string | null) ?? null,
      access_extended_until: (m.access_extended_until as string | null) ?? null,
      cohort: Array.isArray(m.cohort) ? (m.cohort[0] ?? null) : (m.cohort ?? null),
    })),
    product.id,
    new Date().toISOString(),
  );
  if (blockingEnrollment) {
    return NextResponse.json({ error: ENROLLED_ELSEWHERE_MESSAGE, enrolledElsewhere: true }, { status: 409 });
  }

  // Pix: reuse a still-valid pending order if one exists, so a double-click or
  // page refresh doesn't produce two QR codes the user could accidentally pay.
  // The unique partial index idx_orders_one_pending_pix_per_user_cohort enforces
  // this at the DB level; we expire stale rows here so a long-abandoned order
  // doesn't block a fresh charge.
  if (paymentMethod === "pix") {
    const nowIso = new Date().toISOString();
    const reqCouponCode = couponCode?.trim() ? couponCode.trim().toUpperCase() : null;

    // Cancel stale (expired) pending Pix orders, releasing any coupon they hold so
    // an abandoned QR doesn't permanently burn the buyer's one-use code or a cap slot.
    const { data: expired } = await admin
      .from("orders")
      .select("id")
      .eq("user_id", user.id)
      .eq("cohort_id", product.id)
      .eq("payment_method", "pix")
      .eq("status", "pending")
      .lt("pix_expires_at", nowIso);
    const expiredIds = (expired ?? []).map((o: { id: string }) => o.id);
    if (expiredIds.length) {
      await admin.from("orders").update({ status: "cancelled" }).in("id", expiredIds);
      await releaseRedemptionsForOrders(admin, expiredIds);
    }

    // Reuse a still-valid pending Pix order ONLY when its coupon state matches the
    // current request. If the buyer added, changed, or removed a coupon since
    // generating the QR, the existing QR is at the wrong amount — supersede it
    // (cancel + release its redemption) and fall through to mint a fresh,
    // correctly-priced order below.
    // Same for the promotion: a QR minted before the launch condition opened (or
    // after it closed) must not be reused, or the order would carry the wrong promise.
    // Cross-method guard: a card charge for this turma is still in flight. Minting
    // a QR now would let the buyer pay by Pix while the card settles — twice.
    const cardFreshSince = new Date(Date.now() - CARD_ORDER_STALE_MS).toISOString();
    const { data: cardInFlight } = await admin
      .from("orders")
      .select("id")
      .eq("user_id", user.id)
      .eq("cohort_id", product.id)
      .eq("payment_method", "credit_card")
      .eq("status", "pending")
      .gte("created_at", cardFreshSince)
      .limit(1)
      .maybeSingle();
    if (cardInFlight) {
      return NextResponse.json({ error: CARD_ORDER_IN_PROGRESS_ERROR }, { status: 409 });
    }

    const reusable = await findReusablePixOrder(admin, user.id, product.id, nowIso);
    if (reusable) {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { promotionId: reusablePromotionId, baseAmountCents: _reusableBase, productId: reusableProductId, ...reusableBody } = reusable;
      // …and the price: a QR minted at the Black Friday price is not reused once the
      // campaign ended (or vice versa) — it is superseded by one at the current price.
      if (
        (reusable.couponCode ?? null) === reqCouponCode &&
        reusablePromotionId === (promotion?.id ?? null) &&
        reusable.baseAmountCents === product.priceCents &&
        // …and the product: a QR of the single edition is not the QR of a Revalida Plus that starts on
        // the same turma (an order from before products existed has none: it matches).
        (reusableProductId == null || reusableProductId === (product.productId ?? null))
      ) {
        return NextResponse.json(reusableBody);
      }
      await admin.from("orders").update({ status: "cancelled" }).eq("id", reusable.orderId);
      await releaseRedemptionsForOrders(admin, [reusable.orderId]);
    }
  }

  // Credit card: no server-side idempotency existed here before — every POST
  // inserted a fresh order and called PagBank /charges, so a network-timeout retry
  // or a second tab produced two real card charges. Unlike Pix there's no QR to
  // reuse, so we (1) expire genuinely-stale pending card orders (crash mid-charge;
  // treat anything older than CARD_ORDER_STALE_MS as abandoned so it never blocks a
  // legitimate retry forever) and (2) block a second request while a non-stale one
  // is still in flight with a 409, mirroring idx_orders_one_pending_card_per_user_cohort
  // (schema-patch-card-order-dedup.sql) at the app layer. This runs BEFORE coupon
  // redemption below, so this 409 never needs a coupon rollback — nothing has been
  // redeemed for this request yet.
  if (paymentMethod === "credit_card") {
    const staleBefore = new Date(Date.now() - CARD_ORDER_STALE_MS).toISOString();

    const { data: staleCard } = await admin
      .from("orders")
      .select("id")
      .eq("user_id", user.id)
      .eq("cohort_id", product.id)
      .eq("payment_method", "credit_card")
      .eq("status", "pending")
      .lt("created_at", staleBefore);
    const staleCardIds = (staleCard ?? []).map((o: { id: string }) => o.id);
    if (staleCardIds.length) {
      await admin.from("orders").update({ status: "cancelled" }).in("id", staleCardIds);
      await releaseRedemptionsForOrders(admin, staleCardIds);
    }

    const { data: inFlightCard } = await admin
      .from("orders")
      .select("id")
      .eq("user_id", user.id)
      .eq("cohort_id", product.id)
      .eq("payment_method", "credit_card")
      .eq("status", "pending")
      .limit(1)
      .maybeSingle();
    if (inFlightCard) {
      return NextResponse.json({ error: CARD_ORDER_IN_PROGRESS_ERROR }, { status: 409 });
    }

    // Cross-method guard: a Pix QR for this turma can still be paid. We cannot
    // void it at PagBank, and our own "cancelled" does not stop the bank from
    // settling it — so a card charge now is one scan away from a double payment
    // (two receipts, two ambassador commissions). Refuse until the QR expires
    // (30 min at most); expired rows were already swept by the Pix branch's
    // cleanup or will be by the next Pix request.
    const { data: livePix } = await admin
      .from("orders")
      .select("pix_expires_at")
      .eq("user_id", user.id)
      .eq("cohort_id", product.id)
      .eq("payment_method", "pix")
      .eq("status", "pending")
      .gt("pix_expires_at", new Date().toISOString())
      .order("pix_expires_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (livePix?.pix_expires_at) {
      return NextResponse.json({ error: livePixBlocksCardMessage(livePix.pix_expires_at as string) }, { status: 409 });
    }
  }

  // Coupon redemption — atomic via redeem_coupon RPC (locks the coupon row,
  // inserts the redemption, bumps the counter). The RPC enforces the per-user
  // limit (coupons.max_uses_per_user; NULL = unlimited) at the DB level. We redeem
  // BEFORE order insert so that the redemption row is the gating constraint;
  // if anything below fails, the cleanup branch deletes the redemption + decrements
  // the counter so the user can try again with the same coupon.
  const baseAmountCents = product.priceCents;
  let couponId: number | null = null;
  let couponRedemptionId: number | null = null;
  let discountCents = 0;
  let baseAfterDiscount = baseAmountCents;
  let isFullDiscount = false;

  if (couponCode && couponCode.trim()) {
    const { data: rpcData, error: rpcErr } = await admin.rpc("redeem_coupon", {
      p_code: couponCode.trim().toUpperCase(),
      p_user_id: user.id,
      p_cohort_slug: cohortSlug,
      p_base_amount_cents: baseAmountCents,
    });
    if (rpcErr) {
      const code = (rpcErr.message ?? "").match(/COUPON_[A-Z_]+/)?.[0];
      const map: Record<string, string> = {
        COUPON_NOT_FOUND: "Cupom não encontrado.",
        COUPON_INACTIVE: "Cupom indisponível.",
        COUPON_NOT_YET_VALID: "Este cupom ainda não está válido.",
        COUPON_EXPIRED: "Cupom expirado.",
        COUPON_FULLY_REDEEMED: "Cupom esgotado.",
        COUPON_NOT_VALID_FOR_COHORT: "Cupom não é válido para esta turma.",
        COUPON_ALREADY_USED: "Você já usou este cupom.",
        COUPON_BLOCKED_BY_PROMOTION: COUPON_BLOCKED_MESSAGE,
        COUPON_NOT_COMBINABLE: couponNotCombinableMessage(product.saleBadgeLabel),
      };
      // Backstop for the pre-max_uses_per_user unique index on (coupon_id, user_id)
      if (rpcErr.code === "23505") {
        return NextResponse.json({ error: "Você já usou este cupom." }, { status: 400 });
      }
      if (code && map[code]) {
        return NextResponse.json({ error: map[code] }, { status: 400 });
      }
      console.error("redeem_coupon failed:", rpcErr);
      return NextResponse.json({ error: "Erro ao aplicar cupom." }, { status: 500 });
    }
    const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    if (!row) {
      return NextResponse.json({ error: "Cupom não encontrado." }, { status: 400 });
    }
    couponId = row.coupon_id as number;
    couponRedemptionId = row.redemption_id as number;
    discountCents = row.discount_cents as number;
    baseAfterDiscount = row.final_amount_cents as number;
    isFullDiscount = row.is_full_discount as boolean;
  }

  // Determine the authoritative amount to charge. For credit-card installments > 1,
  // the buyer pays PagBank's financing interest, so we re-simulate server-side and
  // charge the interest-inclusive total against the post-discount base. The client
  // never dictates the amount — it's recomputed here from the trusted base price.
  let chargeAmountCents = baseAfterDiscount;
  let interestCents = 0;

  if (!isFullDiscount && paymentMethod === "credit_card" && installments > 1) {
    let options;
    try {
      options = await getInstallmentOptions(baseAfterDiscount, { bin: cardBin });
    } catch (err) {
      console.error("Installment simulation failed:", err);
      await rollbackCouponRedemption(admin, couponId, couponRedemptionId);
      return NextResponse.json({ error: "Erro ao calcular o parcelamento" }, { status: 502 });
    }
    const plan = options.find((o) => o.installments === installments);
    if (!plan) {
      await rollbackCouponRedemption(admin, couponId, couponRedemptionId);
      return NextResponse.json(
        { error: "Parcelamento indisponível para este cartão" },
        { status: 400 },
      );
    }
    chargeAmountCents = plan.totalValue;
    interestCents = plan.totalValue - baseAfterDiscount;
  }

  // Ambassador attribution (cl. 3.1). Resolved and frozen here, at order
  // creation, so it can never be recomputed later against a changed cookie or a
  // reassigned coupon. Whether it actually earns a commission is decided by the
  // DB trigger when the order settles, against the contract's state on that date.
  //
  // Best-effort: an attribution lookup failure must not cost the buyer a purchase.
  // A 100%-off order is a "Matrícula gratuita", not a sale (Karina 2026-10-28):
  // never attributed, so the trigger can never book a R$ 0 commission for it.
  let attribution: Awaited<ReturnType<typeof resolveAttribution>> = null;
  // MedHelp 60D independente: no ambassador attribution in this stage (not decided commercially).
  if (!isFullDiscount && product.productKind !== "medhelp_60d") {
    try {
      attribution = await resolveAttribution({
        couponId,
        refCode: request.cookies.get(REF_COOKIE)?.value ?? null,
      });
    } catch (err) {
      console.error("ambassador attribution lookup failed", err);
    }
  }

  // Google Ads click (set by the proxy when the visitor landed from an ad). Frozen
  // on the order so the sale can be reported back to Google even when the buyer
  // never passed through a lead form. Malformed or >90-day-old values are ignored.
  const adsClick = decodeAdsClick(request.cookies.get(ADS_CLICK_COOKIE)?.value, Date.now());

  // Meta Conversions API context — frozen ONLY when the buyer accepted
  // advertising cookies (null otherwise, and then no Purchase is ever sent).
  // Never for a Matrícula gratuita. Swallows its own failures.
  // The page is named here: the Referer is only the domain (strict-origin).
  const metaCapi = isFullDiscount ? null : await captureMetaContext(request, user.id, `${request.nextUrl.origin}/checkout`);

  // Create pending order. For 100%-off, we insert it as 'paid' immediately
  // (no PagBank round-trip below) and short-circuit to finalizePaidOrder.
  const initialStatus = isFullDiscount ? "pending" : "pending"; // both start pending; full-discount transitions below
  const { data: order, error: orderError } = await admin
    .from("orders")
    .insert({
      user_id: user.id,
      cohort_id: product.id,
      // What was contracted, frozen now: later edits to the catalog, the price or the campaign
      // never change what this order says was bought.
      product_id: product.productId ?? null,
      product_snapshot: productSnapshot(product),
      amount_cents: chargeAmountCents,
      base_amount_cents: baseAmountCents,
      discount_cents: discountCents,
      coupon_id: couponId,
      interest_cents: interestCents,
      ambassador_id: attribution?.ambassadorId ?? null,
      ambassador_attribution_source: attribution?.source ?? null,
      ambassador_attributed_at: attribution ? new Date().toISOString() : null,
      promotion_id: promotion?.id ?? null,
      gclid: adsClick?.gclid ?? null,
      ad_click_at: adsClick ? adsClick.landedAt.toISOString() : null,
      meta_capi: metaCapi,
      currency: "BRL",
      payment_method: paymentMethod,
      status: initialStatus,
      // Immutable billing snapshot for nota fiscal / audit. On a PJ sale the
      // first/last name + CPF are the STUDENT and the company is the tomador.
      billing_person_type: billing.personType,
      billing_company_name: billing.companyName || null,
      billing_cnpj: billing.cnpj || null,
      billing_company_email: billing.companyEmail || null,
      billing_first_name: billing.firstName,
      billing_last_name: billing.lastName,
      billing_cpf: billing.cpf,
      billing_cep: billing.cep,
      billing_address: billing.address,
      billing_number: billing.number,
      billing_neighborhood: billing.neighborhood || null,
      billing_city: billing.city,
      billing_state: billing.state,
      billing_phone: billing.phone || null,
      // Who the NFS-e is for, as chosen in "Dados para a nota fiscal". NULL only
      // for a legacy checkout page — the fiscal screen then derives it as before.
      ...(tomador && {
        tomador_type: tomador.type,
        tomador_name: tomador.name,
        tomador_document: tomador.document,
        tomador_email: tomador.email,
        tomador_phone: tomador.phone,
        tomador_cep: tomador.cep,
        tomador_street: tomador.street,
        tomador_number: tomador.number,
        tomador_complement: tomador.complement || null,
        tomador_neighborhood: tomador.neighborhood,
        tomador_city: tomador.city,
        tomador_state: tomador.state,
      }),
    })
    .select("id")
    .single();

  if (orderError || !order) {
    // 23505 = unique_violation. Concurrent Pix request won the race — return that one.
    if (paymentMethod === "pix" && orderError?.code === "23505" && !couponCode) {
      const reusable = await findReusablePixOrder(admin, user.id, product.id, new Date().toISOString());
      if (reusable) {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { promotionId: _internal, baseAmountCents: _base, productId: _product, ...reusableBody } = reusable;
        return NextResponse.json(reusableBody);
      }
    }
    // 23505 on idx_orders_one_pending_card_per_user_cohort: a concurrent request
    // (retry after a network timeout, or a second tab) won the race and already has
    // a pending card order in flight for this (user, cohort). The app-layer guard
    // above should normally catch this first, but the DB constraint is the real
    // backstop for a true race. There's no QR to reuse like Pix — surface a 409 so
    // the client backs off instead of resubmitting the card. The coupon RPC above
    // already redeemed (if a code was supplied), so roll it back same as any other
    // failed-insert path.
    if (paymentMethod === "credit_card" && orderError?.code === "23505") {
      console.error("Failed to create order (duplicate pending card order):", orderError);
      await rollbackCouponRedemption(admin, couponId, couponRedemptionId);
      return NextResponse.json({ error: CARD_ORDER_IN_PROGRESS_ERROR }, { status: 409 });
    }
    // The database refused a MedHelp 60D order (orders_medhelp60_guard: not for sale, or the buyer is blocked —
    // e.g. a payment confirmed in another tab a moment ago). Answer the reason, not a server error.
    const m60Reason = medhelp60ReasonIn(orderError?.message);
    if (m60Reason) {
      await rollbackCouponRedemption(admin, couponId, couponRedemptionId);
      return NextResponse.json({ error: medhelp60BlockMessage(m60Reason), medhelp60Blocked: m60Reason }, { status: 409 });
    }
    console.error("Failed to create order:", orderError);
    await rollbackCouponRedemption(admin, couponId, couponRedemptionId);
    return NextResponse.json({ error: "Erro ao criar pedido" }, { status: 500 });
  }

  // Cache billing on the profile so returning buyers get the form prefilled.
  // Best-effort: a failure here must not block the purchase. The profile is the
  // STUDENT's: when the nota is for someone else, the address and phone are
  // theirs, so they are not cached.
  const notaIsStudent = tomador ? tomador.type === "aluno" : billing.personType === "pf";
  await admin
    .from("profiles")
    .update({
      billing_first_name: billing.firstName,
      billing_last_name: billing.lastName,
      billing_cpf: billing.cpf,
      ...(notaIsStudent && {
        billing_phone: billing.phone || null,
        billing_cep: billing.cep,
        billing_address: billing.address,
        billing_number: billing.number,
        billing_neighborhood: billing.neighborhood || null,
        billing_city: billing.city,
        billing_state: billing.state,
      }),
    })
    .eq("id", user.id);

  // Link the redemption row to the order so admins can trace it.
  if (couponRedemptionId) {
    await admin
      .from("coupon_redemptions")
      .update({ order_id: order.id })
      .eq("id", couponRedemptionId);
  }

  // 100%-off short-circuit: skip PagBank entirely, finalize as paid right here.
  if (isFullDiscount) {
    await finalizePaidOrder(admin, {
      orderId: order.id as string,
      userId: user.id,
      cohortId: product.id as number,
      // No real charge; pass a minimal stub so finalizePaidOrder can record it.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      charge: { id: `COUPON_${couponId}_${order.id}`, status: "PAID", amount: { value: 0, currency: "BRL" } } as any,
    });
    return NextResponse.json({
      orderId: order.id,
      chargeId: null,
      status: "PAID",
      pixQrText: null,
      pixQrImageUrl: null,
      pixExpiresAt: null,
      ccBrand: null,
    });
  }

  const webhookUrl = `${getWebhookBaseUrl()}/api/pagbank/webhook`;
  const customer = buildCustomer(billing, user.email, tomador);

  // --- Pix: PagBank Orders API (POST /orders with qr_codes[]). PIX is NOT a
  // /charges payment method — that returns 400 invalid_parameter payment_method.pix.
  if (paymentMethod === "pix") {
    // 30-minute window to match the checkout copy ("expira em 30 minutos").
    const expiration = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const orderReq: PagBankOrderRequest = {
      reference_id: order.id,
      customer,
      items: [{ name: product.name, quantity: 1, unit_amount: chargeAmountCents }],
      qr_codes: [{ amount: { value: chargeAmountCents, currency: "BRL" }, expiration_date: expiration }],
      notification_urls: [webhookUrl],
    };

    let pbOrder;
    try {
      pbOrder = await createPixOrder(orderReq);
    } catch (err) {
      console.error("PagBank createPixOrder failed:", err);
      await admin.from("orders").update({ status: "cancelled" }).eq("id", order.id);
      await rollbackCouponRedemption(admin, couponId, couponRedemptionId);
      return NextResponse.json({ error: "Erro ao processar pagamento" }, { status: 502 });
    }

    const qr = pbOrder.qr_codes?.[0];
    const pngHref = qr?.links?.find((l) => l.rel === "QRCODE.PNG")?.href ?? null;
    if (!qr?.text || !pngHref) {
      console.error("PagBank PIX order missing QR text/PNG. order.id:", pbOrder.id, "qr:", qr);
      await admin.from("orders").update({ status: "cancelled" }).eq("id", order.id);
      await rollbackCouponRedemption(admin, couponId, couponRedemptionId);
      return NextResponse.json({ error: "Erro ao processar pagamento (QR indisponível)" }, { status: 502 });
    }

    await admin.from("orders").update({
      pagbank_order_id: pbOrder.id,
      status: "pending",
      pix_qr_text: qr.text,
      pix_qr_image_url: pngHref,
      pix_expires_at: qr.expiration_date ?? expiration,
      pagbank_response: pbOrder as unknown as Record<string, unknown>,
    }).eq("id", order.id);

    return NextResponse.json({
      orderId: order.id,
      chargeId: pbOrder.id, // ORDE_ id — the status poll + webhook resolve it as an order
      status: "WAITING",
      pixQrText: qr.text,
      pixQrImageUrl: pngHref,
      pixExpiresAt: qr.expiration_date ?? expiration,
      ccBrand: null,
    });
  }

  // --- Credit card: PagBank Charges API (unchanged flow, now with customer data).
  const chargeReq: PagBankChargeRequest = {
    reference_id: order.id,
    description: product.name,
    amount: { value: chargeAmountCents, currency: "BRL" },
    notification_urls: [webhookUrl],
    customer,
    payment_method: {
      type: "CREDIT_CARD",
      installments,
      capture: true,
      card: {
        encrypted: encryptedCard!,
        holder: { name: cardHolder!, tax_id: cpf },
        store: false,
      },
    },
  };

  let charge;
  try {
    charge = await createCharge(chargeReq);
  } catch (err) {
    console.error("PagBank createCharge failed:", err);
    // Mark order as cancelled so it doesn't linger as pending
    await admin.from("orders").update({ status: "cancelled" }).eq("id", order.id);
    // Release the coupon redemption so the buyer can retry — the order never
    // got off the ground, so this code shouldn't count as used.
    await rollbackCouponRedemption(admin, couponId, couponRedemptionId);
    return NextResponse.json({ error: "Erro ao processar pagamento" }, { status: 502 });
  }

  const ccBrand = charge.payment_method?.card?.brand ?? null;

  // Leave status as 'pending' when PAID; finalizePaidOrder atomically transitions
  // it under WHERE status != 'paid' so a concurrent webhook can't trigger the
  // purchase email twice.
  const willFinalize = charge.status === "PAID";

  await admin.from("orders").update({
    pagbank_charge_id: charge.id,
    status: willFinalize ? "pending" : mapChargeStatus(charge.status),
    cc_installments: installments,
    cc_brand: ccBrand,
    pagbank_response: charge as unknown as Record<string, unknown>,
  }).eq("id", order.id);

  if (willFinalize) {
    await finalizePaidOrder(admin, {
      orderId: order.id,
      userId: user.id,
      cohortId: product.id,
      charge,
    });
  }

  // PagBank saying PAID is not the same as the buyer having access: finalize can
  // bail (amount mismatch, promotion missing, membership upsert failed) and the
  // admin alert it raises is not visible to the customer. Report what is true, so
  // the success screen can never appear over a charge that granted nothing.
  const granted = willFinalize
    ? await buyerHasAccess(admin, user.id, product.id)
    : false;

  return NextResponse.json({
    orderId: order.id,
    chargeId: charge.id,
    status: charge.status,
    granted,
    pixQrText: null,
    pixQrImageUrl: null,
    pixExpiresAt: null,
    ccBrand,
  });
}

// Build the PagBank customer object from billing details. Always carries
// name + email + tax_id (required by the Orders/Pix API). The address block is
// attached only when every PagBank-required subfield is present — a partial
// address makes PagBank 400, and bairro (locality) is optional in our form.
// The customer is the tomador — the student, another person or the paying
// company (razão social + CNPJ, which PagBank accepts as tax_id); the card holder
// stays the person typed on the card.
function buildCustomer(
  billing: BillingDetails,
  email: string | undefined,
  tomador: NfseTomador | null,
): PagBankCustomer {
  const isPj = billing.personType === "pj";
  const customer: PagBankCustomer = tomador
    ? { name: tomador.name, email: tomador.email || email || undefined, tax_id: tomador.document }
    : {
        name: isPj ? billing.companyName : `${billing.firstName} ${billing.lastName}`.trim(),
        email: (isPj && billing.companyEmail) || email || undefined,
        tax_id: isPj ? billing.cnpj : billing.cpf,
      };
  if (
    billing.address && billing.number && billing.neighborhood &&
    billing.city && billing.state && billing.cep
  ) {
    customer.address = {
      street: billing.address,
      number: billing.number,
      locality: billing.neighborhood,
      city: billing.city,
      region_code: billing.state,
      country: "BRA",
      postal_code: billing.cep,
    };
  }
  // Brazilian phones are 10 (landline) or 11 (mobile) digits incl. area code.
  if (billing.phone.length === 10 || billing.phone.length === 11) {
    customer.phones = [{
      country: "55",
      area: billing.phone.slice(0, 2),
      number: billing.phone.slice(2),
      type: billing.phone.length === 11 ? "MOBILE" : "HOME",
    }];
  }
  return customer;
}

function mapChargeStatus(s: string): string {
  switch (s) {
    case "PAID":
    case "AUTHORIZED":
      return "paid";
    case "DECLINED":
      return "declined";
    case "CANCELED":
      return "cancelled";
    case "REFUNDED":
    case "CHARGEBACK":
      return "refunded";
    default:
      return "pending";
  }
}

// Undo a coupon redemption when the payment flow fails downstream — delete the
// redemption row and decrement the counter so the buyer can retry the same code.
// Best-effort: errors are logged but not surfaced (the user's primary error is
// the payment failure, not the cleanup).
async function rollbackCouponRedemption(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: any,
  couponId: number | null,
  redemptionId: number | null,
) {
  if (!redemptionId || !couponId) return;
  const { error: delErr } = await admin
    .from("coupon_redemptions")
    .delete()
    .eq("id", redemptionId);
  if (delErr) {
    console.error("rollbackCouponRedemption: delete failed", redemptionId, delErr);
    return;
  }
  const { error: decErr } = await admin.rpc("decrement_coupon_counter", {
    p_coupon_id: couponId,
  });
  if (decErr) {
    console.error("rollbackCouponRedemption: decrement failed", couponId, decErr);
  }
}

// Release coupon redemptions tied to a set of orders being cancelled (expired or
// superseded pending Pix orders), so an abandoned order doesn't permanently consume
// the buyer's one-use coupon or a global cap slot. Mirrors rollbackCouponRedemption
// but keyed by order id, for the bulk Pix-cleanup paths. Best-effort.
async function releaseRedemptionsForOrders(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: any,
  orderIds: string[],
) {
  if (!orderIds.length) return;
  const { data: reds, error } = await admin
    .from("coupon_redemptions")
    .select("id, coupon_id")
    .in("order_id", orderIds);
  if (error || !reds?.length) return;

  const { error: delErr } = await admin
    .from("coupon_redemptions")
    .delete()
    .in("id", reds.map((r: { id: number }) => r.id));
  if (delErr) {
    console.error("releaseRedemptionsForOrders: delete failed", orderIds, delErr);
    return;
  }
  for (const r of reds as Array<{ coupon_id: number }>) {
    const { error: decErr } = await admin.rpc("decrement_coupon_counter", { p_coupon_id: r.coupon_id });
    if (decErr) console.error("releaseRedemptionsForOrders: decrement failed", r.coupon_id, decErr);
  }
}

async function findReusablePixOrder(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: any,
  userId: string,
  cohortId: number,
  nowIso: string,
) {
  const { data } = await admin
    .from("orders")
    .select("id, pagbank_order_id, pix_qr_text, pix_qr_image_url, pix_expires_at, promotion_id, base_amount_cents, product_id, coupon:coupons(code)")
    .eq("user_id", userId)
    .eq("cohort_id", cohortId)
    .eq("payment_method", "pix")
    .eq("status", "pending")
    .gt("pix_expires_at", nowIso)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!data?.pix_qr_text) return null;

  // Normalized code of the coupon applied to this pending order (null if none) —
  // the caller compares it against the requested code to decide reuse vs supersede.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const couponCode = ((data as any).coupon?.code as string | undefined)?.toUpperCase() ?? null;

  return {
    orderId: data.id,
    chargeId: data.pagbank_order_id, // ORDE_ id — resolved by the status poll
    status: "PENDING",
    pixQrText: data.pix_qr_text,
    pixQrImageUrl: data.pix_qr_image_url,
    pixExpiresAt: data.pix_expires_at,
    couponCode,
    ccBrand: null,
    // Internal — compared by the caller, stripped before the body goes to the client.
    promotionId: (data.promotion_id as number | null) ?? null,
    baseAmountCents: (data.base_amount_cents as number | null) ?? null,
    productId: (data.product_id as number | null) ?? null,
  };
}
