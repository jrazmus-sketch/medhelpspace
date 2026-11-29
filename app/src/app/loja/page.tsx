import { LojaView } from "@/components/landing/loja-view";
import { getSitePagePublished } from "@/lib/queries/site-sections";
import { WHATSAPP_GATE_KEY } from "@/lib/whatsapp";
import { getCohortsForSale } from "@/lib/queries/cohort-products";
import { getPromoBanner } from "@/lib/cohort-promotions";
import { getStorefrontBenefits } from "@/lib/catalog/benefits";
import { getPriceValidUntil } from "@/lib/catalog/price-sync";

export const metadata = {
  title: "Comprar — MedHelpSpace Revalida",
  description:
    "Escolha sua turma e comece agora. Acesso imediato, garantia de 7 dias.",
};

// Hourly ISR; admin price/sale edits also revalidatePath("/loja") for instant
// refresh (step 5).
export const revalidate = 3600;

// The page only loads the data; the store itself is components/landing/loja-view.tsx, shared
// with the admin preview (/previa/loja).
export default async function LojaPage() {
  const [cohorts, whatsappPublished] = await Promise.all([
    getCohortsForSale(),
    getSitePagePublished(WHATSAPP_GATE_KEY.revalida),
  ]);
  const [promo, benefits, priceValidUntil] = await Promise.all([getPromoBanner(cohorts), getStorefrontBenefits(cohorts), getPriceValidUntil()]);
  return <LojaView cohorts={cohorts} promo={promo} whatsappPublished={whatsappPublished} benefits={benefits} priceValidUntil={priceValidUntil} />;
}
