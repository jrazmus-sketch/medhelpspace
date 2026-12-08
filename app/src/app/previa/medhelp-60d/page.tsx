import { Medhelp60SalesView } from "@/components/landing/medhelp60-sales-view";
import { CatalogPreviewBar } from "@/components/admin/catalog-preview-bar";
import { SiteDraftProvider } from "@/components/admin/site-draft-provider";
import { loadPreview, requirePreviewAccess, type PreviewParams } from "@/lib/catalog/preview";
import { medhelp60Only } from "@/lib/catalog/medhelp60-sales";

// Admin preview of the MedHelp 60D sales page. Staff only, never indexed, never cached. Shows a prepared product
// as it WILL be sold (authorized, switch on) at the chosen instant — pre-sale, launch or regular — with the text
// drafts when asked. Nothing public reads this.
export const metadata = { title: "Pré-visualização — MedHelp 60D", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function PreviaMedhelp60Page({ searchParams }: { searchParams: Promise<PreviewParams> }) {
  await requirePreviewAccess();
  const p = await loadPreview(await searchParams);
  const products = medhelp60Only(p.products);
  const bar = (
    <CatalogPreviewBar
      page="medhelp-60d"
      at={p.at}
      atChosen={p.atChosen}
      drafts={p.drafts}
      productCount={products.length}
      siteDrafts={p.siteDrafts}
      productDrafts={p.productDrafts}
      emptyMedhelp60={products.length === 0}
    />
  );
  return (
    <SiteDraftProvider rows={p.siteRows}>
      {products.length > 0 ? (
        <Medhelp60SalesView products={products} whatsappPublished={false} preview={bar} />
      ) : (
        <div className="min-h-screen bg-background">{bar}</div>
      )}
    </SiteDraftProvider>
  );
}
