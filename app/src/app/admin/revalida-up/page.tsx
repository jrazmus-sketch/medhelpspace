import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

// The Revalida Up-only check (Karina 2026-11-15) became the permanent check of every material's link
// (/admin/vinculos, Karina 2026-12-14). The route stays so old links and bookmarks keep working.
export default function RevalidaUpLinksPage() {
  redirect("/admin/vinculos?recurso=revalida_up");
}
