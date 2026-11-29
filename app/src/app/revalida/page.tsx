import type { Metadata } from "next";
import { RevalidaView } from "@/components/landing/revalida-view";
import { getSitePagePublished } from "@/lib/queries/site-sections";
import { WHATSAPP_GATE_KEY } from "@/lib/whatsapp";
import { getCohortsForSale } from "@/lib/queries/cohort-products";
import { getPromoBanner } from "@/lib/cohort-promotions";
import { getLandingStats } from "@/lib/landing/stats";
import { getStorefrontBenefits } from "@/lib/catalog/benefits";
import { getPriceValidUntil } from "@/lib/catalog/price-sync";

// The Revalida sales page lives at /revalida since the MedHelpSpace home page
// (/, the two-product chooser) took the root (Karina 2026-11-05). Its share card
// is spelled out in full: Next does NOT deep-merge openGraph/twitter, and the
// root layout's defaults point at "/", not here.
const TITLE = "MedHelpSpace Revalida — Sistema de Aprovação";
const DESCRIPTION =
  "O sistema feito só para o Revalida: questões comentadas, resumos narrativos, MedVoice, flashcards com repetição espaçada e um plano que se monta sozinho. Uma compra, sem mensalidade.";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: "/revalida" },
  openGraph: {
    siteName: "MedHelpSpace",
    title: "MedHelpSpace Revalida",
    description: DESCRIPTION,
    // og:url deliberately omitted — same reasoning as simulado-revalida/page.tsx.
    locale: "pt_BR",
    type: "website",
    images: [
      {
        url: "https://www.medhelpspace.com.br/og-image.png",
        width: 1200,
        height: 630,
        alt: "MedHelpSpace Revalida",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "MedHelpSpace Revalida",
    description: DESCRIPTION,
    images: ["https://www.medhelpspace.com.br/og-image.png"],
  },
};

// Hourly ISR: storefront pricing is re-read at most once an hour (so a sale that
// auto-closes drops within the hour). Admin price/sale edits also call
// revalidatePath("/revalida") for instant refresh (step 5).
export const revalidate = 3600;

// The page only loads the data; the page itself is components/landing/revalida-view.tsx, shared
// with the admin preview (/previa/revalida).
export default async function LandingPage() {
  // site_content is provided by the root layout's SiteContentProvider, so every
  // <SiteText> below is wired without a local provider here.
  const [cohorts, stats, whatsappPublished] = await Promise.all([
    getCohortsForSale(),
    getLandingStats(),
    getSitePagePublished(WHATSAPP_GATE_KEY.revalida),
  ]);
  const [promo, benefits, priceValidUntil] = await Promise.all([getPromoBanner(cohorts), getStorefrontBenefits(cohorts), getPriceValidUntil()]);
  return <RevalidaView cohorts={cohorts} stats={stats} promo={promo} whatsappPublished={whatsappPublished} benefits={benefits} priceValidUntil={priceValidUntil} />;
}
