import { LandingNav } from "@/components/landing/landing-nav";
import { HeroSection } from "@/components/landing/hero-section";
import { IdentityBand } from "@/components/landing/identity-band";
import { ProblemSection } from "@/components/landing/problem-section";
import { StatsNumbers } from "@/components/landing/stats-numbers";
import { SystemShowcase } from "@/components/landing/system-showcase";
import { RevisaoSection } from "@/components/landing/revisao-section";
import { PlanoSection } from "@/components/landing/plano-section";
import { DesktopShowcase } from "@/components/landing/desktop-showcase";
import { SixtyDSection } from "@/components/landing/sixty-d-section";
import { FounderSection } from "@/components/landing/founder-section";
import { PricingCTA } from "@/components/landing/pricing-cta";
import { FaqSection } from "@/components/landing/faq-section";
import { LandingFooter } from "@/components/landing/landing-footer";
import { StickyCTABar } from "@/components/landing/sticky-cta-bar";
import { WhatsAppButton } from "@/components/marketing/whatsapp-button";
import { LandingEvents } from "@/components/analytics/landing-events";
import { turmasPhrase } from "@/lib/cohorts/funnel-config-shared";

import type { CohortProduct } from "@/types/supabase";
import type { PromoBannerData } from "@/components/landing/promo-banner";
import type { StorefrontBenefits } from "@/lib/catalog/benefits-shared";
import { PriceSync } from "@/components/landing/price-sync";
import type { getLandingStats } from "@/lib/landing/stats";

/**
 * The Revalida sales page, as a view: the public page (/revalida) and the admin preview
 * (/previa/revalida) render THIS with their own data, so what is previewed is what is published.
 */
export function RevalidaView({
  cohorts,
  stats,
  promo,
  whatsappPublished,
  benefits = null,
  preview = null,
  priceValidUntil = null,
}: {
  cohorts: CohortProduct[];
  stats: Awaited<ReturnType<typeof getLandingStats>>;
  promo: PromoBannerData | null;
  whatsappPublished: boolean;
  benefits?: StorefrontBenefits | null;
  /** Shown above everything on the preview page; null on the public page. */
  preview?: React.ReactNode;
  /** The next instant a price on this page can change by the clock; null = none ahead. */
  priceValidUntil?: string | null;
}) {
  // The TURMAS on sale, each once: a catalog product has its own name ("Revalida Plus 2027") and a
  // Plus shares its first turma with the single edition.
  const turmaNames = [...new Set(cohorts.map((c) => c.firstEdition?.name ?? c.name))];
  return (
    <PriceSync validUntil={priceValidUntil}>
    <div className="min-h-screen" style={{ background: "var(--lp-base)" }}>
      {preview}
      <div className="lp-grain" aria-hidden="true" />
      <LandingNav />
      <main>
        <HeroSection />
        <IdentityBand />
        <ProblemSection />
        <StatsNumbers stats={stats} />
        <SystemShowcase stats={stats} />
        <SixtyDSection turmas={turmasPhrase(turmaNames, " / ")} />
        <RevisaoSection />
        <PlanoSection />
        <DesktopShowcase />
        <FounderSection />
        <PricingCTA cohorts={cohorts} promo={promo} benefits={benefits} />
        <FaqSection turmas={turmasPhrase(turmaNames)} />
      </main>
      <LandingFooter />
      <StickyCTABar />
      <WhatsAppButton product="revalida" published={whatsappPublished} />
      {/* GA4 funnel: view_<section>_section + scroll_25/50/75/90 (Karina 2026-09-30) */}
      {!preview && <LandingEvents />}
    </div>
    </PriceSync>
  );
}
