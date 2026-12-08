import { notFound } from "next/navigation";
import { Medhelp60SalesView } from "@/components/landing/medhelp60-sales-view";
import { getMedhelp60ForSale } from "@/lib/queries/cohort-products";
import { getSitePagePublished } from "@/lib/queries/site-sections";
import { WHATSAPP_GATE_KEY } from "@/lib/whatsapp";
import { getPriceValidUntil } from "@/lib/catalog/price-sync";

// MedHelp 60D independente — its own sales page (Karina 2026-12-08, Etapa 4 §4). It EXISTS only while a MedHelp 60D
// product is on sale: published, authorized by Karina (super_admin) and the general switch on — the same rule as
// the store and the checkout (getMedhelp60ForSale). Before that the address answers 404: hidden and unavailable,
// not even an empty page. Staff see it at /previa/medhelp-60d. Not in the sitemap, the menus or the funnels.
export const metadata = {
  title: "MedHelp 60D — Intensivo de Reta Final | MedHelpSpace Revalida",
  description: "Preparação estratégica para a reta final do Revalida INEP.",
};

// Hourly ISR, like the store; the price pages are also regenerated at every price boundary (storefront-refresh).
export const revalidate = 3600;

export default async function Medhelp60SalesPage() {
  const [products, whatsappPublished, priceValidUntil] = await Promise.all([
    getMedhelp60ForSale(),
    getSitePagePublished(WHATSAPP_GATE_KEY.revalida),
    getPriceValidUntil(),
  ]);
  if (products.length === 0) notFound();
  return <Medhelp60SalesView products={products} whatsappPublished={whatsappPublished} priceValidUntil={priceValidUntil} />;
}
