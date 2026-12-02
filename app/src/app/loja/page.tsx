import { LojaView } from "@/components/landing/loja-view";
import { getSitePagePublished } from "@/lib/queries/site-sections";
import { WHATSAPP_GATE_KEY } from "@/lib/whatsapp";
import { getCohortsForSale } from "@/lib/queries/cohort-products";
import { getPromoBanner } from "@/lib/cohort-promotions";
import { getStorefrontBenefits } from "@/lib/catalog/benefits";
import { getPriceValidUntil } from "@/lib/catalog/price-sync";
import { lojaDescription } from "@/lib/catalog/storefront-shared";

// The description follows what is on sale: while the store offers only single turmas it says what
// it always said; once a Revalida Plus (two editions) is on the shelf, "turma" no longer covers it.
export async function generateMetadata() {
  let plus = false;
  try {
    plus = (await getCohortsForSale()).some((c) => c.secondEdition != null);
  } catch {
    // An unreadable store keeps the usual description.
  }
  return { title: "Comprar — MedHelpSpace Revalida", description: lojaDescription(plus) };
}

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
