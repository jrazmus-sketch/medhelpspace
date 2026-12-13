import { notFound } from "next/navigation";
import { getViewerRole } from "@/lib/viewer";
import { listMemorecardThemes } from "@/lib/memorecards-drafts-server";
import { MemorecardsListClient } from "./list-client";

export const metadata = { title: "MemoreCards" };
export const dynamic = "force-dynamic";

const CONTENT_ROLES = ["super_admin", "content_admin"];

/** MemoreCards (Karina 2026-12-12, preview Etapa 7): the Revalida Up themes by specialty — content administrators only. */
export default async function MemorecardsAdminPage() {
  const role = await getViewerRole();
  if (!role || !CONTENT_ROLES.includes(role)) notFound();
  const specialties = await listMemorecardThemes();
  return <MemorecardsListClient specialties={specialties} />;
}
