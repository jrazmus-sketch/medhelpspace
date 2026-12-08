import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { AnnouncementBar } from "@/components/landing/announcement-bar";
import { LandingNav } from "@/components/landing/landing-nav";
import { LandingFooter } from "@/components/landing/landing-footer";
import { CheckoutClient } from "./checkout-client";
import { getCohortProduct } from "@/lib/queries/cohort-products";
import { getPriceValidUntil } from "@/lib/catalog/price-sync";
import { getInstallmentOptions } from "@/lib/pagbank/api";
import { getActivePromotionForCohort } from "@/lib/cohort-promotions";
import { enrollmentBlockingPurchase } from "@/lib/enrollment/purchase-block";
import { pickPlan } from "@/lib/catalog/installments-shared";
import { medhelp60BlockMessage, medhelp60PurchaseBlock } from "@/lib/catalog/medhelp60-purchase";
import { storeLadder } from "@/lib/catalog/installments";

export const metadata = { title: "Finalizar compra — MedHelpSpace" };

// Always render against live auth + order state. A buyer who generated a Pix QR is
// silently logged in; serving a stale (logged-out) checkout would re-show the signup
// step and collide with their own just-created account.
export const dynamic = "force-dynamic";

export default async function CheckoutPage({
  searchParams,
}: {
  searchParams: Promise<{ cohort?: string; email?: string; cupom?: string }>;
}) {
  const { cohort: cohortSlug, email: prefillEmail, cupom: prefillCoupon } = await searchParams;

  // Unknown or not-for-sale cohort → back to store
  const config = cohortSlug ? await getCohortProduct(cohortSlug) : null;
  if (!config) {
    redirect("/loja");
  }

  // Launch condition on this turma, if open. Shown in the summary; while it runs
  // coupons are closed on the turma, so a ?cupom= from an older email is dropped
  // here rather than auto-applied and refused (the charge route and the DB enforce
  // the same rule).
  // MedHelp 60D independente: no launch condition and no coupon in this stage (the charge route refuses both).
  const medhelp60 = config.productKind === "medhelp_60d";
  const promotion = medhelp60 ? null : await getActivePromotionForCohort(config.slug);
  const couponsBlocked = medhelp60 || (promotion?.blocksCoupons ?? false);

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  // Guest checkout: anonymous visitors see the form with inline signup/login fields.
  // The charge route handles auth in the same POST as the charge itself.

  let userEmail = "";
  let userName = "";
  let alreadyMember = false;
  let enrolledElsewhere: { cohortName: string | null } | null = null;
  let purchaseBlocked: string | null = null;
  let initialBilling: Record<string, string> | null = null;
  let initialPixResult: {
    orderId: string;
    chargeId: string;
    pixQrText: string;
    pixQrImageUrl: string | null;
    pixExpiresAt: string | null;
  } | null = null;

  if (user) {
    // Block only if user has an ACTIVE membership in this specific cohort.
    // An expired membership, or a membership in a different cohort, should not block.
    const now = new Date().toISOString();
    const { data: memberships } = await supabase
      .from("user_cohort_memberships")
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .select("cohort_id, rollover_to_cohort_id, access_level, access_extended_until, cohort:cohorts(slug, name, membership_starts_at, membership_ends_at, test_date)")
      .eq("user_id", user.id);

    // MedHelp 60D independente first, in the charge route's order: the same-edition blocks (existing 60D or
    // regular enrollment, a Plus covering it, a paid order of it), also before the opening — asked of the
    // database. Unknown = refused. It names the real reason: a student of the regular turma of the same edition
    // reads "você já tem a preparação completa…", never "sua matrícula na MedHelp 60D está ativa".
    if (medhelp60 && config.productId != null) {
      const block = await medhelp60PurchaseBlock(createAdminClient(), user.id, config.productId);
      if (block.error) purchaseBlocked = "Não foi possível verificar sua matrícula agora. Tente novamente em instantes.";
      else if (block.reason) purchaseBlocked = medhelp60BlockMessage(block.reason);
    }

    // The 60D shares its edition's turma (orders.cohort_id), so "already a member of this turma" is not its rule:
    // the database's blocks above are.
    alreadyMember = !medhelp60 && (memberships ?? []).some((m) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const c = (m as any).cohort as { slug: string; membership_starts_at: string; membership_ends_at: string } | null;
      // A turma the student will pass to (Revalida Plus second edition, launch condition) is
      // already theirs — the charge route refuses it too.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if (((m as any).rollover_to_cohort_id as number | null) === config.id) return true;
      if (!c) return false;
      return (
        Number((m as { cohort_id: number }).cohort_id) === config.id &&
        c.membership_starts_at <= now &&
        c.membership_ends_at >= now
      );
    });

    // One student, one enrollment: an enrollment in force in ANOTHER turma stops the purchase
    // here (the charge route and the finalizer refuse it too). Upgrades are administrative.
    if (!alreadyMember && !purchaseBlocked) {
      const blocking = enrollmentBlockingPurchase(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (memberships ?? []).map((m: any) => ({
          cohort_id: m.cohort_id as number,
          rollover_to_cohort_id: (m.rollover_to_cohort_id as number | null) ?? null,
          access_level: (m.access_level as string | null) ?? null,
          access_extended_until: (m.access_extended_until as string | null) ?? null,
          cohort: Array.isArray(m.cohort) ? (m.cohort[0] ?? null) : (m.cohort ?? null),
        })),
        config.id,
        now,
      );
      if (blocking) enrolledElsewhere = { cohortName: (blocking.cohort?.name as string | null) ?? null };
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select(
        "display_name, billing_first_name, billing_last_name, billing_cpf, billing_cep, billing_address, billing_number, billing_neighborhood, billing_city, billing_state, billing_phone",
      )
      .eq("id", user.id)
      .single();

    userEmail = user.email ?? "";
    userName = profile?.display_name ?? "";

    // Prefill the billing form for returning buyers (only when we have data).
    if (profile?.billing_cpf) {
      initialBilling = {
        firstName: profile.billing_first_name ?? "",
        lastName: profile.billing_last_name ?? "",
        cpf: profile.billing_cpf ?? "",
        cep: profile.billing_cep ?? "",
        address: profile.billing_address ?? "",
        number: profile.billing_number ?? "",
        neighborhood: profile.billing_neighborhood ?? "",
        city: profile.billing_city ?? "",
        state: profile.billing_state ?? "",
        phone: profile.billing_phone ?? "",
      };
    }

    // Resume a still-valid pending Pix order. If the buyer generated a QR and then
    // navigated away (or hit the browser back button), bring them straight back to
    // the same QR instead of a fresh form — the charge route would reuse this order
    // anyway, and this avoids the signup-step collision entirely.
    if (!alreadyMember && !enrolledElsewhere && !purchaseBlocked) {
      const admin = createAdminClient();
      const nowIso = new Date().toISOString();
      const { data: pending } = await admin
        .from("orders")
        .select("id, pagbank_order_id, pix_qr_text, pix_qr_image_url, pix_expires_at, product_id")
        .eq("user_id", user.id)
        .eq("cohort_id", config.id)
        .eq("payment_method", "pix")
        .eq("status", "pending")
        .gt("pix_expires_at", nowIso)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      // Only the QR of THIS product: a Revalida Plus and the single edition can start on the same turma.
      const sameProduct = pending?.product_id == null || Number(pending.product_id) === (config.productId ?? null);
      if (sameProduct && pending?.pix_qr_text && pending?.pagbank_order_id) {
        initialPixResult = {
          orderId: pending.id as string,
          chargeId: pending.pagbank_order_id as string,
          pixQrText: pending.pix_qr_text as string,
          pixQrImageUrl: (pending.pix_qr_image_url as string | null) ?? null,
          pixExpiresAt: (pending.pix_expires_at as string | null) ?? null,
        };
      }
    }
  }

  // Default installment ladder (mainstream brands) for first paint — refined
  // client-side once the card BIN is known. Tolerate a PagBank outage: the card
  // form falls back to fetching/à-vista if this is empty.
  const initialInstallments = await getInstallmentOptions(config.priceCents).catch(() => []);
  // The next instant this price can change by the clock: the page re-reads itself then (checkout-client).
  const priceValidUntil = await getPriceValidUntil();
  // A product whose cards lead with the instalment ("12x de R$ 196,20"): the summary shows that plan
  // read from the ladder above with the SAME function that fills the store's values (pickPlan), and
  // this fresh answer is stored — so the store and the checkout cannot drift apart for long.
  const headlinePlan = config.headlineInstallments ? pickPlan(initialInstallments, config.headlineInstallments) : null;
  if (config.headlineInstallments && initialInstallments.length > 0) await storeLadder(config.priceCents, initialInstallments);

  return (
    <div className="min-h-screen bg-background">
      <AnnouncementBar immediateAccess={!(medhelp60 && config.medhelp60?.accessScheduled !== false)} />
      <LandingNav embedded />

      <main className="px-5 py-12 md:px-8 md:py-20">
        <div className="mx-auto max-w-4xl">
          <CheckoutClient
            cohortSlug={cohortSlug!}
            cohortName={config.name}
            priceLabel={config.priceLabel}
            compareAtPriceLabel={config.compareAtPriceLabel}
            saleBadge={
              config.saleBadgeLabel && config.discountPercent != null
                ? { label: config.saleBadgeLabel, percent: config.discountPercent, text: config.discountText ?? null }
                : null
            }
            twoEditions={config.secondEdition != null}
            installmentLine={headlinePlan && config.headlineInstallments ? { count: config.headlineInstallments, ...headlinePlan } : null}
            amountCents={config.priceCents}
            priceValidUntil={priceValidUntil}
            isLoggedIn={!!user}
            userEmail={userEmail}
            userName={userName}
            alreadyMember={alreadyMember}
            enrolledElsewhere={enrolledElsewhere}
            pagbankPublicKey={process.env.NEXT_PUBLIC_PAGBANK_PUBLIC_KEY ?? ""}
            initialInstallments={initialInstallments}
            initialBilling={initialBilling}
            initialPixResult={initialPixResult}
            initialEmail={prefillEmail}
            initialCoupon={couponsBlocked ? null : (prefillCoupon ?? null)}
            couponsBlocked={couponsBlocked}
            medhelp60={
              medhelp60
                ? { label: config.saleBadgeLabel, accessText: config.accessText ?? "", note: config.priceNote ?? null }
                : null
            }
            purchaseBlocked={purchaseBlocked}
            launchCondition={
              promotion
                ? {
                    rolloverToCohortName: promotion.rolloverToCohortName,
                    lastDayLabel: promotion.lastDayLabel,
                  }
                : null
            }
          />
        </div>
      </main>

      <LandingFooter />
    </div>
  );
}
