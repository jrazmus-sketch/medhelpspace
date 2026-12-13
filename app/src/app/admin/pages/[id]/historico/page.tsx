import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { getViewerRole } from "@/lib/viewer";
import { isDraftEligible } from "@/lib/content-drafts/shared";
import { loadHistory } from "@/lib/content-drafts/versions-server";
import { HistoryClient } from "./history-client";

export const metadata = { title: "Histórico de versões" };
export const dynamic = "force-dynamic";

const CONTENT_ROLES = ["super_admin", "content_admin"];

/**
 * Version history of a draft-eligible page (Karina's plan, Etapa 6): every publication made with the Editor completo
 * is kept; here they are listed newest first, each opening in the SAME preview (/admin/pages/[id]/previa?versao=N),
 * where it can be restored — as a draft, never straight to the published page.
 */
export default async function PageHistoryPage({ params }: { params: Promise<{ id: string }> }) {
  const role = await getViewerRole();
  if (!role || !CONTENT_ROLES.includes(role)) notFound();
  const { id } = await params;
  const pageId = Number(id);
  if (!Number.isInteger(pageId) || pageId <= 0) notFound();

  const admin = createAdminClient();
  const { data: page } = await admin.from("pages").select("id, title, type, track_id, slug").eq("id", pageId).maybeSingle();
  if (!page || !isDraftEligible(page as { type: string; track_id: number | null; slug: string })) notFound();

  const [entries, { data: draft }] = await Promise.all([
    loadHistory(admin, pageId),
    admin.from("content_drafts").select("revision").eq("page_id", pageId).maybeSingle(),
  ]);

  return <HistoryClient pageId={pageId} title={page.title as string} entries={entries} hasDraft={!!draft} />;
}
