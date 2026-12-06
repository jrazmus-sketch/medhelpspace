import { LojaView } from "@/components/landing/loja-view";
import { CatalogPreviewBar } from "@/components/admin/catalog-preview-bar";
import { SiteDraftProvider } from "@/components/admin/site-draft-provider";
import { loadPreview, requirePreviewAccess, type PreviewParams } from "@/lib/catalog/preview";

// Admin preview of the store under the product catalog (Revalida Plus, etapa 4, part 4). Staff
// only, never indexed, never cached. The launch-condition banner is left out: it belongs to a
// turma and is previewed on the public store while it runs.
export const metadata = { title: "Pré-visualização da loja", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function PreviaLojaPage({ searchParams }: { searchParams: Promise<PreviewParams> }) {
  await requirePreviewAccess();
  const p = await loadPreview(await searchParams);
  // Inline edits here are DRAFTS (Karina 2026-12-05); with drafts shown, the texts render with them.
  return (
    <SiteDraftProvider rows={p.siteRows}>
      <LojaView
        cohorts={p.products}
        promo={null}
        whatsappPublished={false}
        benefits={p.benefits}
        preview={
          <CatalogPreviewBar
            page="loja"
            at={p.at}
            atChosen={p.atChosen}
            drafts={p.drafts}
            productCount={p.products.length}
            siteDrafts={p.siteDrafts}
            productDrafts={p.productDrafts}
          />
        }
      />
    </SiteDraftProvider>
  );
}
