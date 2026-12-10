import { createAdminClient } from "@/lib/supabase/admin";
import { requirePageAccess, mayPreviewDrafts } from "@/lib/membership-gate";
import { getAccessScope } from "@/lib/access/viewer-access";
import { ContentPageView, type ContentPageSearch } from "@/components/content/content-page-view";
import { notFound, redirect } from "next/navigation";
import { legacyMemorecardsHref } from "@/lib/memorecards-shared";

export default async function ContentPage({
  params,
  searchParams,
}: {
  params: Promise<{ specialty: string; slug: string }>;
  searchParams: Promise<ContentPageSearch>;
}) {
  const { slug, specialty } = await params;
  const search = await searchParams;
  const admin = createAdminClient();

  const { data: page } = await admin
    .from("pages")
    .select("id, title, type, slug, view, track_id, specialty_id, content_module_id, status, parent_id")
    .eq("slug", slug)
    .single();

  if (!page) notFound();

  // Drafts are admin-only. The query above uses the service-role client (RLS
  // bypassed), so members would otherwise see a draft via its direct URL even
  // though it never appears in any navigation. Treat it as not-found for them.
  if (page.status !== "publish" && !(await mayPreviewDrafts())) notFound();

  // The legacy MemoreCards pages (the hub + 18 per-specialty decks, H5P shells
  // and plain-content alike) were replaced by MemoreCards v2. Old links, bookmarks
  // and Revisão entries land on the new section, which does its own 60D check.
  const legacyMemorecards = legacyMemorecardsHref(page.slug, page.content_module_id);
  if (legacyMemorecards) redirect(legacyMemorecards);

  // Full viewers: requireActiveMembership(page.content_module_id), unchanged. A 60D-only student: only a page their
  // scope names (decided from the PAGE ROW, never from the URL's specialty/slug), and only once their MedHelp 60D is open.
  await requirePageAccess(page);
  const only60d = (await getAccessScope()) === "medhelp60";

  // The page body is shared with the content preview (components/content/content-page-view.tsx). This route always
  // renders the PUBLISHED rows: an Editor-completo draft is never read here.
  return <ContentPageView page={page} specialty={specialty} search={search} only60d={only60d} />;
}
