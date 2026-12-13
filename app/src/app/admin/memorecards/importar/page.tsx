import { notFound } from "next/navigation";
import { getViewerRole } from "@/lib/viewer";
import { MemorecardsImportClient } from "./import-client";

export const metadata = { title: "Importar MemoreCards" };
export const dynamic = "force-dynamic";

const CONTENT_ROLES = ["super_admin", "content_admin"];

/**
 * Importação I6 (Karina 2026-12-13, test environment): a .zip of MemoreCards images — folder = theme, file name =
 * order — becomes one DRAFT per theme. Publication, preview and restoration stay in /admin/memorecards/[topicId].
 */
export default async function MemorecardsImportPage() {
  const role = await getViewerRole();
  if (!role || !CONTENT_ROLES.includes(role)) notFound();
  return <MemorecardsImportClient />;
}
