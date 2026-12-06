import { RevalidaView } from "@/components/landing/revalida-view";
import { CatalogPreviewBar } from "@/components/admin/catalog-preview-bar";
import { SiteDraftProvider } from "@/components/admin/site-draft-provider";
import { loadPreview, requirePreviewAccess, type PreviewParams } from "@/lib/catalog/preview";
import { getLandingStats } from "@/lib/landing/stats";

// Admin preview of the sales page under the product catalog (Revalida Plus, etapa 4, part 4).
// Staff only, never indexed, never cached.
export const metadata = { title: "Pré-visualização da página de vendas", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function PreviaRevalidaPage({ searchParams }: { searchParams: Promise<PreviewParams> }) {
  await requirePreviewAccess();
  const [p, stats] = await Promise.all([loadPreview(await searchParams), getLandingStats()]);
  // Inline edits here are DRAFTS (Karina 2026-12-05); with drafts shown, the texts render with them.
  return (
    <SiteDraftProvider rows={p.siteRows}>
      <RevalidaView
        cohorts={p.products}
        stats={stats}
        promo={null}
        whatsappPublished={false}
        benefits={p.benefits}
        preview={
          <CatalogPreviewBar
            page="revalida"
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
