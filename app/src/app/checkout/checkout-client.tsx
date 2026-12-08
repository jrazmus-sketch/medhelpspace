"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronRight, Eye, EyeOff, Lock, ShieldCheck, Tag, X } from "lucide-react";
import { PixDisplay } from "./pix-display";
import { CardForm } from "./card-form";
import { BillingForm } from "./billing-form";
import { EMPTY_TOMADOR } from "@/components/checkout/nota-fiscal-fields";
import {
  formatCep,
  formatCnpj,
  formatCpf,
  formatPhoneBr,
  normalizeNfseTomador,
  resolveCheckoutStudent,
  validateCheckoutStudent,
  validateNfseTomador,
  type BillingDetails,
  type CheckoutStudent,
  type NfseTomador,
  type TomadorType,
} from "@/lib/br";
import type { InstallmentOption } from "@/lib/pagbank/types";
import { trackBeginCheckout, trackPurchase } from "@/lib/analytics/track";
import { metaInitiateCheckout } from "@/lib/meta/pixel";
import { isPriceStale, waitFor } from "@/lib/catalog/price-boundaries";

// Always with the cents ("R$ 196,20", "R$ 2.354,37"): an instalment is never rounded on screen.
function fmtCents(cents: number): string {
  return `R$ ${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtBRL(cents: number): string {
  return `R$ ${(cents / 100).toLocaleString("pt-BR", {
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

type PaymentMethod = "pix" | "credit_card";

interface ChargeResult {
  orderId: string;
  chargeId: string;
  status: string;
  /** Access really exists (membership row), not just PagBank's PAID. */
  granted?: boolean;
  pixQrText: string | null;
  pixQrImageUrl: string | null;
  pixExpiresAt: string | null;
  ccBrand: string | null;
}

interface Props {
  cohortSlug: string;
  cohortName: string;
  priceLabel: string;
  compareAtPriceLabel: string | null;  // struck-through original when the turma is on sale
  /** Named campaign on the price ("BLACK FRIDAY" + 50) — shown above the total. */
  saleBadge?: { label: string; percent: number; text?: string | null } | null;
  /** A Revalida Plus (two editions): the summary does not call it a "Turma". */
  twoEditions?: boolean;
  /** The plan the product's cards lead with ("12x de R$ 196,20"), read from THIS page's live PagBank ladder. */
  installmentLine?: { count: number; installmentCents: number; totalCents: number } | null;
  /** The price this page was rendered with. Sent with the charge, which refuses a
   *  mismatch (a page opened at 23:59 on the campaign's last day, paid after midnight). */
  amountCents: number;
  /** The next instant this price can change by the clock (a campaign ending…); null = none ahead. */
  priceValidUntil?: string | null;
  isLoggedIn: boolean;
  userEmail: string;
  userName: string;
  alreadyMember: boolean;
  /** An enrollment in force in ANOTHER turma: the purchase is not offered (support instead). */
  enrolledElsewhere?: { cohortName: string | null } | null;
  pagbankPublicKey: string;
  initialInstallments: InstallmentOption[];
  initialBilling: Partial<BillingDetails> | null;
  // Prefill from a magnet/drip CTA: the lead's email (powers the §6.5 lead→order
  // match) and a coupon code to auto-apply (the turma welcome code, e.g. REVALIDA5).
  initialEmail?: string;
  initialCoupon?: string | null;
  // A still-valid pending Pix order to resume (buyer generated a QR, then returned).
  initialPixResult: {
    orderId: string;
    chargeId: string;
    pixQrText: string;
    pixQrImageUrl: string | null;
    pixExpiresAt: string | null;
  } | null;
  /** True while this turma's launch condition closes coupons — the coupon field is hidden. */
  couponsBlocked?: boolean;
  /** Open launch condition on this turma (lib/cohort-promotions), shown in the summary. */
  launchCondition?: { rolloverToCohortName: string; lastDayLabel: string } | null;
  /**
   * MedHelp 60D independente: the moment's wording (lib/catalog/medhelp60-moment.ts) — the price label with no
   * percentage, and the access the buyer gets ("Acesso programado." before the opening).
   */
  medhelp60?: { label: string | null; accessText: string; note: string | null } | null;
  /** MedHelp 60D independente: why this buyer cannot buy it (same edition already contracted…). */
  purchaseBlocked?: string | null;
}

type AccountMode = "signup" | "login";
type Step = "account" | "billing" | "payment";

export function CheckoutClient({
  cohortSlug,
  cohortName,
  priceLabel,
  compareAtPriceLabel,
  saleBadge = null,
  twoEditions = false,
  installmentLine = null,
  amountCents,
  priceValidUntil = null,
  isLoggedIn,
  userEmail,
  userName,
  alreadyMember,
  enrolledElsewhere = null,
  pagbankPublicKey,
  initialInstallments,
  initialBilling,
  initialPixResult,
  initialEmail,
  initialCoupon,
  couponsBlocked = false,
  launchCondition = null,
  medhelp60 = null,
  purchaseBlocked = null,
}: Props) {
  const [method, setMethod] = useState<PaymentMethod>("pix");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Seed from a resumed pending Pix order so the QR shows immediately on load.
  const [result, setResult] = useState<ChargeResult | null>(
    initialPixResult
      ? {
          orderId: initialPixResult.orderId,
          chargeId: initialPixResult.chargeId,
          status: "WAITING",
          pixQrText: initialPixResult.pixQrText,
          pixQrImageUrl: initialPixResult.pixQrImageUrl,
          pixExpiresAt: initialPixResult.pixExpiresAt,
          ccBrand: null,
        }
      : null,
  );
  const [paid, setPaid] = useState(false);

  // Guest-checkout state (only relevant when !isLoggedIn)
  const [accountMode, setAccountMode] = useState<AccountMode>("signup");
  const [guestEmail, setGuestEmail] = useState(initialEmail ?? "");
  const [guestPassword, setGuestPassword] = useState("");
  const [showGuestPassword, setShowGuestPassword] = useState(false);
  const [guestName, setGuestName] = useState("");

  // "Dados para a nota fiscal" (Karina 2026-10-28) — the same block as ClinAct:
  // the nota goes to the student (default), another Pessoa Física or a company.
  // Prefilled from the buyer's profile (always the STUDENT's own data, so it
  // seeds the default "Para mim" choice). The card is payment data only.
  const [tomador, setTomador] = useState<NfseTomador>(() => {
    const b = initialBilling ?? {};
    return {
      ...EMPTY_TOMADOR,
      name: `${b.firstName ?? ""} ${b.lastName ?? ""}`.trim(),
      document: formatCpf(b.cpf ?? ""),
      email: userEmail,
      phone: formatPhoneBr(b.phone ?? ""),
      cep: formatCep(b.cep ?? ""),
      street: b.address ?? "",
      number: b.number ?? "",
      neighborhood: b.neighborhood ?? "",
      city: b.city ?? "",
      state: b.state ?? "",
    };
  });
  // The student, asked for apart only when the nota is for someone else.
  const [student, setStudent] = useState<CheckoutStudent>({ name: "", cpf: "" });
  function patchTomador(patch: Partial<NfseTomador>) {
    setTomador((t) => ({ ...t, ...patch }));
  }
  function patchStudent(patch: Partial<CheckoutStudent>) {
    setStudent((s) => ({ ...s, ...patch }));
  }
  const accountEmail = isLoggedIn ? userEmail : guestEmail.trim();

  // Switching who the nota is for never leaves one person's CPF on someone
  // else's nota: leaving "Para mim" carries the student's identity into the
  // student block; coming back restores it from there. The address is kept.
  function chooseTomadorType(type: TomadorType) {
    if (type === tomador.type) return;
    const leavingAluno = tomador.type === "aluno";
    const studentNow = leavingAluno ? { name: tomador.name, cpf: tomador.document } : student;
    if (leavingAluno) setStudent(studentNow);
    const toAluno = type === "aluno";
    patchTomador({
      type,
      name: toAluno ? studentNow.name : "",
      document: toAluno ? studentNow.cpf : "",
      email: toAluno ? accountEmail : "",
    });
  }

  /** First problem in the nota/student data, or null. */
  function validateNota(): string | null {
    const nota = normalizeNfseTomador(tomador);
    const err = validateNfseTomador(nota);
    if (err) return `Dados da compra: ${err}`;
    return validateCheckoutStudent(resolveCheckoutStudent(nota, student));
  }

  // Flow: account → billing → payment. Logged-in users skip the account step.
  const [step, setStep] = useState<Step>(isLoggedIn ? "billing" : "account");

  const steps: Array<{ key: Step; label: string }> = isLoggedIn
    ? [
        { key: "billing", label: "Dados da compra" },
        { key: "payment", label: "Pagamento" },
      ]
    : [
        { key: "account", label: "Conta" },
        { key: "billing", label: "Dados da compra" },
        { key: "payment", label: "Pagamento" },
      ];

  // Coupon state: validated server-side via /api/coupons/validate; actually
  // redeemed only when the buyer submits the charge (atomic RPC in the route).
  const [couponInput, setCouponInput] = useState("");
  const [couponExpanded, setCouponExpanded] = useState(false);
  const [couponLoading, setCouponLoading] = useState(false);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [appliedCoupon, setAppliedCoupon] = useState<{
    code: string;
    discountCents: number;
    finalAmountCents: number;
    isFullDiscount: boolean;
  } | null>(null);

  // ── The price changed while this page was open (Karina 2026-11-29) ─────────
  // The page is re-read the moment its price can change (a campaign ending or starting). When the
  // new value differs from the one the buyer has seen, payment waits until they accept it: nobody
  // confirms a payment at a value they were not shown. The charge route refuses a mismatch too.
  const router = useRouter();
  const [acceptedAmountCents, setAcceptedAmountCents] = useState(amountCents);
  const priceChanged = acceptedAmountCents !== amountCents;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    let refreshedFor: string | null | undefined;
    const check = () => {
      if (cancelled) return;
      if (isPriceStale(priceValidUntil, Date.now())) {
        if (refreshedFor !== priceValidUntil) { refreshedFor = priceValidUntil; router.refresh(); }
        return;
      }
      const wait = waitFor(priceValidUntil, Date.now());
      if (wait != null) timer = setTimeout(check, wait);
    };
    check();
    const onVisible = () => { if (document.visibilityState === "visible") { if (timer) clearTimeout(timer); check(); } };
    document.addEventListener("visibilitychange", onVisible);
    return () => { cancelled = true; if (timer) clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [priceValidUntil, router]);
  function acceptNewPrice() {
    setAcceptedAmountCents(amountCents);
    // A coupon was calculated on the previous value and may no longer apply: it is asked for again.
    setAppliedCoupon(null);
    setCouponError(null);
    setError(null);
  }
  const PRICE_CHANGED_NOTICE = "O valor desta compra mudou. Confira o novo valor e confirme antes de pagar.";

  const effectiveAmountCents = appliedCoupon?.finalAmountCents ?? amountCents;
  const isFullDiscount = appliedCoupon?.isFullDiscount ?? false;

  // `silent`: a code that arrived in the address (an old e-mail link) and is no
  // longer valid is dropped without a message — the buyer never typed it.
  async function applyCoupon(codeArg?: string, silent = false) {
    const code = (codeArg ?? couponInput).trim();
    if (!code) return;
    setCouponLoading(true);
    setCouponError(null);
    try {
      const res = await fetch("/api/coupons/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, cohortSlug }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (!silent) setCouponError(data.error ?? "Cupom inválido");
        return;
      }
      setAppliedCoupon({
        code: data.code,
        discountCents: data.discountCents,
        finalAmountCents: data.finalAmountCents,
        isFullDiscount: data.isFullDiscount,
      });
      setCouponInput("");
      setCouponExpanded(false);
    } catch {
      if (!silent) setCouponError("Erro ao validar cupom.");
    } finally {
      setCouponLoading(false);
    }
  }

  function removeCoupon() {
    setAppliedCoupon(null);
    setCouponInput("");
    setCouponError(null);
  }

  // Auto-apply a coupon arriving from a magnet/drip CTA (?cupom=REVALIDA5).
  // Deferred to a macrotask so the validate fetch's setState isn't called
  // synchronously inside the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!initialCoupon || appliedCoupon) return;
    const id = setTimeout(() => applyCoupon(initialCoupon, true), 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // GA4 `begin_checkout` once per checkout page open (list price, pre-coupon).
  const beginTracked = useRef(false);
  useEffect(() => {
    if (beginTracked.current) return;
    beginTracked.current = true;
    trackBeginCheckout({ turma: cohortSlug, turmaName: cohortName, value: amountCents / 100 });
    // Meta InitiateCheckout — no-op unless the Pixel is loaded (consent etc.).
    metaInitiateCheckout({
      product: "revalida",
      contentId: `revalida_${cohortSlug}`,
      contentName: cohortName,
      value: amountCents / 100,
      turma: cohortSlug,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fire the GA4 `purchase` conversion exactly once when payment is confirmed.
  // Both card-approved and Pix-paid flip `paid`, so this single effect covers
  // both methods. Value is in BRL (reais), post-coupon. A 100%-off enrollment is
  // a "Matrícula gratuita", not a sale (Karina 2026-10-28): no purchase event.
  const purchaseTracked = useRef(false);
  useEffect(() => {
    if (!paid || purchaseTracked.current || isFullDiscount) return;
    purchaseTracked.current = true;
    trackPurchase({
      value: effectiveAmountCents / 100,
      transactionId: result?.orderId,
      method,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paid]);

  function advanceFromAccount() {
    const err = validateGuestFields();
    if (err) {
      setError(err);
      return;
    }
    setError(null);
    // A guest's name and e-mail seed the default "Para mim" nota.
    if (tomador.type === "aluno") {
      setTomador((t) => ({
        ...t,
        name: t.name || guestName.trim(),
        email: t.email || guestEmail.trim(),
      }));
    }
    setStep("billing");
  }

  function advanceFromBilling() {
    const err = validateNota();
    if (err) {
      setError(err);
      return;
    }
    setError(null);
    setStep("payment");
  }

  function validateGuestFields(): string | null {
    if (isLoggedIn) return null;
    if (!guestEmail.trim()) return "Informe seu e-mail.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail.trim())) return "E-mail inválido.";
    if (!guestPassword) return "Informe uma senha.";
    if (accountMode === "signup" && guestPassword.length < 8)
      return "A senha deve ter no mínimo 8 caracteres.";
    return null;
  }

  function buildAuthPayload() {
    if (isLoggedIn) return {};
    return accountMode === "signup"
      ? {
          signup: {
            email: guestEmail.trim(),
            password: guestPassword,
            displayName: guestName.trim() || null,
          },
        }
      : {
          login: {
            email: guestEmail.trim(),
            password: guestPassword,
          },
        };
  }

  function buildBasePayload() {
    const nota = normalizeNfseTomador(tomador);
    return {
      ...buildAuthPayload(),
      ...(appliedCoupon ? { couponCode: appliedCoupon.code } : {}),
      expectedPriceCents: amountCents,
      tomador: nota,
      student: resolveCheckoutStudent(nota, student),
    };
  }

  if (alreadyMember) {
    return (
      <div className="flex flex-col items-center gap-6 py-16 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-brand/10">
          <Check className="h-8 w-8 text-brand" />
        </div>
        <div>
          <h2 className="text-2xl font-extrabold text-foreground">
            Você já tem acesso
          </h2>
          <p className="mt-2 text-foreground/55">
            Sua matrícula na {cohortName} está ativa.
          </p>
        </div>
        <Link
          href="/app"
          className="rounded-xl bg-brand px-8 py-3.5 text-base font-bold text-white shadow-md shadow-brand/20 transition-all hover:bg-brand/85 hover:-translate-y-0.5"
        >
          Ir para o sistema →
        </Link>
      </div>
    );
  }

  if (enrolledElsewhere) {
    return (
      <div className="flex flex-col items-center gap-6 px-2 py-16 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-brand/10">
          <Check className="h-8 w-8 text-brand" />
        </div>
        <div className="max-w-md">
          <h2 className="text-2xl font-extrabold text-foreground">
            Você já tem uma matrícula vigente
          </h2>
          <p className="mt-2 text-foreground/75">
            {enrolledElsewhere.cohortName
              ? `Sua matrícula na ${enrolledElsewhere.cohortName} está em vigor.`
              : "Sua matrícula está em vigor."}{" "}
            Para contratar outra turma, fale com o suporte.
          </p>
        </div>
        <div className="flex w-full max-w-xs flex-col gap-3">
          <Link
            href="/suporte"
            className="rounded-xl bg-brand px-8 py-3.5 text-base font-bold text-white shadow-md shadow-brand/20 transition-all hover:bg-brand/85 hover:-translate-y-0.5"
          >
            Falar com o suporte
          </Link>
          <Link
            href="/app"
            className="rounded-xl border border-border px-8 py-3.5 text-base font-semibold text-foreground transition-colors hover:bg-surface-1"
          >
            Ir para o sistema
          </Link>
        </div>
      </div>
    );
  }

  if (purchaseBlocked) {
    return (
      <div className="flex flex-col items-center gap-6 px-2 py-16 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-brand/10">
          <Check className="h-8 w-8 text-brand" />
        </div>
        <div className="max-w-md">
          <h2 className="text-2xl font-extrabold text-foreground">Compra não disponível</h2>
          <p className="mt-2 text-foreground/75">{purchaseBlocked}</p>
        </div>
        <div className="flex w-full max-w-xs flex-col gap-3">
          <Link
            href="/suporte"
            className="rounded-xl bg-brand px-8 py-3.5 text-base font-bold text-white shadow-md shadow-brand/20 transition-all hover:bg-brand/85 hover:-translate-y-0.5"
          >
            Falar com o suporte
          </Link>
          <Link
            href="/app"
            className="rounded-xl border border-border px-8 py-3.5 text-base font-semibold text-foreground transition-colors hover:bg-surface-1"
          >
            Ir para o sistema
          </Link>
        </div>
      </div>
    );
  }

  if (paid) {
    return (
      <div className="flex flex-col items-center gap-6 py-16 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-brand/10">
          <Check className="h-8 w-8 text-brand" />
        </div>
        <div>
          <h2 className="text-2xl font-extrabold text-foreground">
            {isFullDiscount ? "Matrícula confirmada!" : "Pagamento confirmado!"}
          </h2>
          <p className="mt-2 text-foreground/55">
            Sua matrícula na {cohortName} foi ativada. Bons estudos!
          </p>
        </div>
        <Link
          href="/app"
          className="rounded-xl bg-brand px-8 py-3.5 text-base font-bold text-white shadow-md shadow-brand/20 transition-all hover:bg-brand/85 hover:-translate-y-0.5"
        >
          Entrar no sistema →
        </Link>
      </div>
    );
  }

  // After a Pix charge is created, show QR screen
  if (result && method === "pix" && result.pixQrText) {
    return (
      <PixDisplay
        chargeId={result.chargeId}
        cohortSlug={cohortSlug}
        qrText={result.pixQrText}
        qrImageUrl={result.pixQrImageUrl}
        expiresAt={result.pixExpiresAt}
        onPaid={() => setPaid(true)}
      />
    );
  }

  async function submitPix() {
    if (priceChanged) { setError(PRICE_CHANGED_NOTICE); return; }
    const guestErr = validateGuestFields() ?? validateNota();
    if (guestErr) {
      setError(guestErr);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/pagbank/charge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cohortSlug,
          paymentMethod: "pix",
          ...buildBasePayload(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.priceChanged) router.refresh();
        throw new Error(data.error ?? "Erro ao processar pagamento");
      }
      setResult(data as ChargeResult);
      // A 100%-off coupon is finalized inside the request (no QR): show the
      // confirmation instead of leaving the buyer on the confirm button.
      if ((data as ChargeResult).status === "PAID") setPaid(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro inesperado");
    } finally {
      setLoading(false);
    }
  }

  async function submitCard(params: {
    encryptedCard: string;
    cardHolder: string;
    installments: number;
    cardBin: string;
    holderCpf: string;
  }) {
    if (priceChanged) { setError(PRICE_CHANGED_NOTICE); return; }
    const guestErr = validateGuestFields() ?? validateNota();
    if (guestErr) {
      setError(guestErr);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/pagbank/charge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cohortSlug,
          paymentMethod: "credit_card",
          encryptedCard: params.encryptedCard,
          cardHolder: params.cardHolder,
          installments: params.installments,
          cardBin: params.cardBin,
          cpf: params.holderCpf,
          ...buildBasePayload(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.priceChanged) router.refresh();
        throw new Error(data.error ?? "Erro ao processar pagamento");
      }
      const chargeResult = data as ChargeResult;
      setResult(chargeResult);
      if (chargeResult.status === "PAID" && chargeResult.granted) {
        setPaid(true);
      } else if (chargeResult.status === "PAID") {
        // Charged, but the grant did not land (the API tells us so). Never show the
        // success screen here: the buyer would click "Entrar no sistema" into an
        // account with no access. An admin alert has already been raised, and the
        // webhook/reconcile paths keep retrying the grant.
        setError(
          "Pagamento aprovado, mas a liberação do acesso ainda está sendo concluída. " +
            "Você receberá um e-mail assim que estiver tudo pronto — não é necessário pagar de novo.",
        );
      } else if (chargeResult.status === "DECLINED") {
        setError("Cartão recusado. Verifique os dados e tente novamente.");
      } else {
        setError("Pagamento em análise. Aguarde a confirmação por e-mail.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro inesperado");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-8 md:grid-cols-5 md:gap-12">

      {/* Left: order summary */}
      <div className="md:col-span-2">
        <div className="sticky top-8 rounded-2xl border border-border bg-background p-6 shadow-sm">
          <div className="mb-1 text-xs font-bold uppercase tracking-widest text-foreground/40">
            {medhelp60 ? "Intensivo" : twoEditions ? "Duas edições consecutivas" : "Turma"}
          </div>
          <h1
            className="text-2xl font-extrabold text-foreground"
            style={{ fontFamily: "var(--font-bricolage)" }}
          >
            {cohortName}
          </h1>

          <div className="my-5 border-t border-border" />

          {/* MedHelp 60D: the moment's price label — no struck price, no percentage (Karina 2026-12-08). */}
          {medhelp60?.label && (
            <div
              className="mb-3 text-xs font-semibold uppercase tracking-[0.24em]"
              style={{ fontFamily: "var(--font-geist-mono)", color: "var(--brand-text)" }}
            >
              {medhelp60.label}
            </div>
          )}

          {saleBadge && (
            <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <span
                className="text-xs font-semibold uppercase tracking-[0.24em]"
                style={{ fontFamily: "var(--font-geist-mono)", color: "var(--brand-text)" }}
              >
                {saleBadge.label}
              </span>
              <span
                className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold text-foreground"
                style={{ border: "1.5px solid var(--brand-text)" }}
              >
                {saleBadge.text ?? `${saleBadge.percent}% OFF`}
              </span>
            </div>
          )}

          {appliedCoupon ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between text-sm">
                <span className="text-foreground/55">Subtotal</span>
                <span className="text-foreground/70">{priceLabel}</span>
              </div>
              <div className="flex items-baseline justify-between text-sm">
                <span className="text-brand">Cupom {appliedCoupon.code}</span>
                <span className="text-brand">−{fmtBRL(appliedCoupon.discountCents)}</span>
              </div>
              <div className="mt-1 flex items-baseline justify-between border-t border-border pt-3">
                <span className="text-sm text-foreground/55">Total</span>
                <span
                  className="text-3xl font-extrabold text-foreground"
                  style={{ fontFamily: "var(--font-bricolage)" }}
                >
                  {fmtBRL(effectiveAmountCents)}
                </span>
              </div>
            </div>
          ) : (
            <div className="flex items-baseline justify-between">
              <span className="text-sm text-foreground/55">Total</span>
              <span className="flex items-baseline gap-2">
                {compareAtPriceLabel && (
                  <span className="text-base font-medium text-foreground/40 line-through">
                    {compareAtPriceLabel}
                  </span>
                )}
                <span
                  className="text-3xl font-extrabold text-foreground"
                  style={{ fontFamily: "var(--font-bricolage)" }}
                >
                  {priceLabel}
                </span>
              </span>
            </div>
          )}

          {/* The instalment the store's cards lead with, from this page's own PagBank ladder — with the
              total it adds up to. Without a coupon only: a discount changes the ladder (the card form
              below always lists the plans for the amount really charged). */}
          {installmentLine && !appliedCoupon && (
            <p className="mt-2 text-right text-sm text-foreground/60">
              ou {installmentLine.count}x de {fmtCents(installmentLine.installmentCents)} no cartão
              <span className="block text-xs text-foreground/45">total de {fmtCents(installmentLine.totalCents)} em {installmentLine.count}x</span>
            </p>
          )}

          {medhelp60 && (
            <div className="mt-4 flex flex-col gap-1 text-sm text-foreground/75">
              <p className="font-semibold text-foreground">{medhelp60.accessText}</p>
              {medhelp60.note && <p>{medhelp60.note}</p>}
            </div>
          )}

          {/* Launch condition — what this purchase includes beyond the turma. */}
          {launchCondition && (
            <div className="mt-4 rounded-lg border border-brand/35 bg-brand/[0.06] px-4 py-3">
              <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-brand sm:tracking-widest">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Condição especial de lançamento
              </p>
              {/* Mirrors Karina's banner copy (v2, 2026-09-22). No exam month: INEP has
                  not announced the 2027 dates. */}
              <p className="mt-1.5 text-sm leading-relaxed text-foreground/80">
                Continue até o {launchCondition.rolloverToCohortName}{" "}
                <strong className="font-semibold text-foreground">sem uma nova matrícula</strong>,
                com <strong className="font-semibold text-foreground">dois ciclos do MedHelp 60D</strong>:
                um para cada edição do Revalida. Válido para matrículas até{" "}
                {launchCondition.lastDayLabel}.
              </p>
              {couponsBlocked && (
                <p className="mt-1.5 text-sm text-foreground/60">
                  Cupons de desconto não se aplicam durante a condição especial.
                </p>
              )}
            </div>
          )}

          {/* Coupon input / applied-state — closed while a launch condition runs. */}
          {!couponsBlocked && (
          <div className="mt-4">
            {appliedCoupon ? (
              <div className="flex items-center justify-between rounded-lg border border-brand/30 bg-brand/5 px-3 py-2 text-sm">
                <span className="flex items-center gap-1.5 font-semibold text-brand">
                  <Tag className="h-3.5 w-3.5" />
                  {appliedCoupon.code}
                </span>
                <button
                  type="button"
                  onClick={removeCoupon}
                  className="flex items-center gap-1 text-xs text-foreground/55 hover:text-foreground"
                  aria-label="Remover cupom"
                >
                  <X className="h-3 w-3" />
                  Remover
                </button>
              </div>
            ) : couponExpanded ? (
              <div className="flex flex-col gap-2">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={couponInput}
                    onChange={(e) => {
                      setCouponInput(e.target.value.toUpperCase());
                      setCouponError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") { e.preventDefault(); applyCoupon(); }
                    }}
                    placeholder="REVALIDA20"
                    autoFocus
                    className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm uppercase text-foreground placeholder:text-foreground/30 focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand"
                  />
                  <button
                    type="button"
                    onClick={() => applyCoupon()}
                    disabled={couponLoading || !couponInput.trim()}
                    className="shrink-0 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-brand/85 disabled:opacity-50"
                  >
                    {couponLoading ? "…" : "Aplicar"}
                  </button>
                </div>
                {couponError && (
                  <p className="text-xs text-destructive">{couponError}</p>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setCouponExpanded(true)}
                className="flex w-full items-center gap-2.5 rounded-lg border border-dashed border-brand/45 bg-brand/[0.04] px-4 py-3 text-left text-sm font-semibold text-brand transition-colors hover:border-brand/75 hover:bg-brand/[0.08]"
              >
                <Tag className="h-4 w-4 shrink-0" />
                <span className="flex-1">Tem um cupom de desconto?</span>
                <ChevronRight className="h-4 w-4 shrink-0 text-brand/60" />
              </button>
            )}
          </div>
          )}

          <div className="mt-5 space-y-2">
            {/* The MedHelp 60D alone is not the complete system: its summary does not say so. */}
            {(medhelp60
              ? ["Acesso em todos os dispositivos"]
              : ["Acesso ao sistema completo", "MedHelp 60D incluso", "Acesso em todos os dispositivos"]
            ).map((item) => (
              <div key={item} className="flex items-center gap-2 text-sm text-foreground/60">
                <Check className="h-3.5 w-3.5 shrink-0 text-brand" />
                {item}
              </div>
            ))}
          </div>

          <div className="mt-6 flex items-center gap-2 rounded-lg bg-muted/40 px-3 py-2.5 text-xs text-foreground/50">
            <ShieldCheck className="h-4 w-4 shrink-0 text-brand/60" />
            Garantia incondicional de 7 dias
          </div>
        </div>
      </div>

      {/* Right: payment form */}
      <div className="md:col-span-3">
        <div className="rounded-2xl border border-border bg-background p-6 shadow-sm">

          {priceChanged && (
            <div role="alert" className="mb-5 rounded-xl border border-amber-500/50 bg-amber-500/10 p-4 text-sm text-foreground">
              <p className="font-bold">O valor desta compra mudou</p>
              <p className="mt-1">
                Antes: <span className="line-through">{fmtBRL(acceptedAmountCents)}</span>. Agora:{" "}
                <strong>{fmtBRL(amountCents)}</strong>.
              </p>
              <p className="mt-1 text-foreground/70">Se você tinha aplicado um cupom, aplique-o novamente.</p>
              <button
                type="button"
                onClick={acceptNewPrice}
                className="mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-brand px-4 text-sm font-bold text-white sm:w-auto"
              >
                Continuar com o novo valor
              </button>
            </div>
          )}

          {/* Step indicator */}
          {/* Phones: the label sits UNDER its number, on one line ("Dados da compra" does not fit beside it at 375 px);
              the steps spread evenly, no connector lines. From sm up, number and label side by side, joined by lines. */}
          <div className="mb-6 flex items-center justify-between text-xs font-semibold sm:justify-start sm:gap-3">
            {steps.map((s, i) => (
              <div key={s.key} className="flex items-center sm:flex-1 sm:gap-3 sm:last:flex-none">
                <div className={`flex shrink-0 flex-col items-center gap-1 sm:flex-row sm:gap-2 ${step === s.key ? "text-brand" : "text-foreground/40"}`}>
                  <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] ${
                    step === s.key ? "bg-brand text-white" : "bg-muted text-foreground/40"
                  }`}>{i + 1}</span>
                  <span className="whitespace-nowrap">{s.label}</span>
                </div>
                {i < steps.length - 1 && <div className="hidden h-px flex-1 bg-border sm:block" />}
              </div>
            ))}
          </div>

          {error && (
            <div className="mb-4 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
              {error}
            </div>
          )}

          {/* Step 1: account (guest only) */}
          {step === "account" && !isLoggedIn && (
            <div className="flex flex-col gap-5">
              <div className="flex items-baseline justify-between">
                <h2 className="text-lg font-bold text-foreground">
                  {accountMode === "signup" ? "Criar sua conta" : "Entrar"}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setAccountMode((m) => (m === "signup" ? "login" : "signup"));
                    setError(null);
                  }}
                  className="text-xs font-semibold text-brand hover:underline"
                >
                  {accountMode === "signup" ? "Já tem conta? Entrar" : "Criar conta"}
                </button>
              </div>

              <div className="flex flex-col gap-3">
                {accountMode === "signup" && (
                  <div className="flex flex-col gap-1.5">
                    <label className="text-sm font-medium text-foreground/70">
                      Nome completo
                    </label>
                    <input
                      type="text"
                      autoComplete="name"
                      value={guestName}
                      onChange={(e) => setGuestName(e.target.value)}
                      placeholder="Maria Silva"
                      className="rounded-xl border border-border bg-background px-4 py-3 text-sm text-foreground placeholder:text-foreground/30 focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand"
                    />
                  </div>
                )}

                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-foreground/70">E-mail</label>
                  <input
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    value={guestEmail}
                    onChange={(e) => setGuestEmail(e.target.value)}
                    placeholder="seu@email.com"
                    required
                    className="rounded-xl border border-border bg-background px-4 py-3 text-sm text-foreground placeholder:text-foreground/30 focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-medium text-foreground/70">
                    Senha
                    {accountMode === "signup" && (
                      <span className="ml-1.5 font-normal text-foreground/40">
                        (mínimo 8 caracteres)
                      </span>
                    )}
                  </label>
                  <div className="relative">
                    <input
                      type={showGuestPassword ? "text" : "password"}
                      autoComplete={accountMode === "signup" ? "new-password" : "current-password"}
                      value={guestPassword}
                      onChange={(e) => setGuestPassword(e.target.value)}
                      required
                      className="w-full rounded-xl border border-border bg-background px-4 py-3 pr-12 text-sm text-foreground placeholder:text-foreground/30 focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand"
                    />
                    <button
                      type="button"
                      onClick={() => setShowGuestPassword((v) => !v)}
                      aria-label={showGuestPassword ? "Ocultar senha" : "Mostrar senha"}
                      aria-pressed={showGuestPassword}
                      className="absolute inset-y-0 right-0 flex w-12 items-center justify-center text-foreground/40 transition-colors hover:text-foreground"
                    >
                      {showGuestPassword ? (
                        <EyeOff className="h-5 w-5" aria-hidden="true" />
                      ) : (
                        <Eye className="h-5 w-5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={advanceFromAccount}
                className="w-full rounded-xl bg-brand py-3.5 text-base font-bold text-white shadow-md shadow-brand/20 transition-all hover:bg-brand/85 hover:-translate-y-0.5 active:scale-95"
              >
                Continuar →
              </button>
            </div>
          )}

          {/* Step: billing details (tax / nota fiscal) */}
          {step === "billing" && (
            <div className="flex flex-col gap-6">
              <BillingForm
                tomador={tomador}
                onTomador={patchTomador}
                onTypeChange={chooseTomadorType}
                student={student}
                onStudent={patchStudent}
                accountEmail={accountEmail}
              />
              <button
                type="button"
                onClick={advanceFromBilling}
                className="w-full rounded-xl bg-brand py-3.5 text-base font-bold text-white shadow-md shadow-brand/20 transition-all hover:bg-brand/85 hover:-translate-y-0.5 active:scale-95"
              >
                Continuar para pagamento →
              </button>
            </div>
          )}

          {/* Step: payment */}
          {step === "payment" && (
            <>
              {/* Account + billing summary with edit links */}
              <div className="mb-5 flex flex-col gap-2">
                {!isLoggedIn && (
                  <div className="flex items-center justify-between rounded-xl border border-border bg-muted/20 px-4 py-3 text-sm">
                    <div className="flex min-w-0 items-center gap-2">
                      <Check className="h-4 w-4 shrink-0 text-brand" />
                      <span className="truncate font-medium text-foreground/70">{guestEmail}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => { setStep("account"); setError(null); }}
                      className="shrink-0 text-xs font-semibold text-brand hover:underline"
                    >
                      Editar
                    </button>
                  </div>
                )}
                <div className="flex items-center justify-between rounded-xl border border-border bg-muted/20 px-4 py-3 text-sm">
                  <div className="flex min-w-0 items-center gap-2">
                    <Check className="h-4 w-4 shrink-0 text-brand" />
                    <span className="truncate font-medium text-foreground/70">
                      Nota fiscal:{" "}
                      {tomador.type === "pj"
                        ? `${tomador.name} · CNPJ ${formatCnpj(tomador.document)}`
                        : `${tomador.name} · CPF ${formatCpf(tomador.document)}`}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setStep("billing"); setError(null); }}
                    className="shrink-0 text-xs font-semibold text-brand hover:underline"
                  >
                    Editar
                  </button>
                </div>
              </div>

              {isFullDiscount ? (
                <div className="flex flex-col gap-5">
                  <div className="rounded-xl border border-brand/30 bg-brand/5 px-4 py-4 text-sm text-foreground/70">
                    Seu cupom cobre 100% do valor. Nenhum pagamento será cobrado.
                  </div>
                  <button
                    type="button"
                    onClick={submitPix /* paymentMethod is irrelevant; charge route short-circuits */}
                    disabled={loading}
                    className="w-full rounded-xl bg-brand py-3.5 text-base font-bold text-white shadow-md shadow-brand/20 transition-all hover:bg-brand/85 hover:-translate-y-0.5 active:scale-95 disabled:opacity-60 disabled:pointer-events-none"
                  >
                    {loading ? "Confirmando…" : "Confirmar matrícula gratuita"}
                  </button>
                </div>
              ) : (
                <>
                  {/* Method tabs */}
                  <div className="mb-6 flex rounded-xl border border-border p-1">
                    <button
                      type="button"
                      onClick={() => { setMethod("pix"); setError(null); }}
                      className={`flex-1 rounded-lg py-3 min-h-[44px] text-sm font-semibold transition-colors ${
                        method === "pix"
                          ? "bg-brand text-white shadow-sm"
                          : "text-foreground/60 hover:text-foreground"
                      }`}
                    >
                      Pix
                    </button>
                    <button
                      type="button"
                      onClick={() => { setMethod("credit_card"); setError(null); }}
                      className={`flex-1 rounded-lg py-3 min-h-[44px] text-sm font-semibold transition-colors ${
                        method === "credit_card"
                          ? "bg-brand text-white shadow-sm"
                          : "text-foreground/60 hover:text-foreground"
                      }`}
                    >
                      Cartão de crédito
                    </button>
                  </div>

                  {method === "pix" && (
                    <div className="flex flex-col gap-5">
                      <p className="text-sm text-foreground/60">
                        Gere o QR code e pague pelo app do seu banco. O acesso é
                        liberado automaticamente assim que o pagamento for confirmado.
                      </p>
                      <div className="rounded-xl border border-brand/20 bg-brand/5 px-4 py-3 text-sm text-brand/80">
                        O código Pix expira em <strong>30 minutos</strong>.
                      </div>
                      <button
                        type="button"
                        onClick={submitPix}
                        disabled={loading}
                        className="w-full rounded-xl bg-brand py-3.5 text-base font-bold text-white shadow-md shadow-brand/20 transition-all hover:bg-brand/85 hover:-translate-y-0.5 active:scale-95 disabled:opacity-60 disabled:pointer-events-none"
                      >
                        {loading ? "Gerando QR code…" : "Gerar QR code Pix"}
                      </button>
                    </div>
                  )}

                  {method === "credit_card" && (
                    <CardForm
                      amountCents={effectiveAmountCents}
                      cohortSlug={cohortSlug}
                      cardHolderDefault={isLoggedIn ? userName : guestName}
                      pagbankPublicKey={pagbankPublicKey}
                      loading={loading}
                      initialInstallments={appliedCoupon ? [] : initialInstallments}
                      couponCode={appliedCoupon?.code ?? null}
                      notaCpf={tomador.type === "pj" ? null : tomador.document}
                      onSubmit={submitCard}
                    />
                  )}

                  <div className="mt-6 flex items-center justify-center gap-1.5 text-xs text-foreground/35">
                    <Lock className="h-3 w-3" />
                    Pagamento seguro via PagBank
                  </div>
                </>
              )}
            </>
          )}
        </div>

        {isLoggedIn ? (
          <p className="mt-4 text-center text-xs text-foreground/35">
            Logado como <span className="font-medium">{userEmail}</span>.{" "}
            {/* Full navigation, never <Link>: a preloaded /auth/signout signs the account out. */}
            <a href="/auth/signout" className="underline underline-offset-2 hover:text-foreground/60">
              Sair
            </a>
          </p>
        ) : (
          <p className="mt-4 text-center text-xs text-foreground/35">
            Ao continuar, você aceita os{" "}
            <Link href="/termos" className="underline underline-offset-2 hover:text-foreground/60">
              Termos de uso
            </Link>{" "}
            e a{" "}
            <Link href="/privacidade" className="underline underline-offset-2 hover:text-foreground/60">
              Política de privacidade
            </Link>
            .
          </p>
        )}
      </div>
    </div>
  );
}
