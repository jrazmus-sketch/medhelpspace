// Importação I2 + I3 — what the detail screen of a lesson import reads (server side): the pages of the import, whether
// each draft is still the import's own, and the lessons it wrote. Never publishes or writes anything.

import type { createAdminClient } from "@/lib/supabase/admin";
import type { ImportedLessonLog, LessonImportPageRow } from "@/lib/import/licoes/tipos";

type Admin = ReturnType<typeof createAdminClient>;

export async function loadLessonImportPages(admin: Admin, importId: number): Promise<LessonImportPageRow[]> {
  const { data: rows } = await admin
    .from("content_import_pages")
    .select("page_id, draft_created_at, draft_revision, status, published_version, items, page:pages(title, slug, status)")
    .eq("import_id", importId)
    .order("page_id");
  const out: LessonImportPageRow[] = [];
  for (const r of rows ?? []) {
    const pageId = Number(r.page_id);
    const page = r.page as unknown as { title: string; slug: string; status: string } | null;
    let draft: LessonImportPageRow["draft"] = "none";
    if (r.status === "rascunho") {
      const { data: d } = await admin.from("content_drafts").select("created_at, revision").eq("page_id", pageId).maybeSingle();
      if (d && new Date(d.created_at as string).getTime() === new Date(r.draft_created_at as string).getTime()) {
        // the import's own revision; any other revision is an edit made in the editor afterwards
        draft = Number(d.revision) !== Number(r.draft_revision) ? "edited" : "imported";
      } else {
        draft = "gone";
      }
    }
    out.push({
      pageId,
      title: page?.title ?? `#${pageId}`,
      slug: page?.slug ?? "",
      pageStatus: page?.status ?? "",
      status: r.status as LessonImportPageRow["status"],
      publishedVersion: r.published_version != null ? Number(r.published_version) : null,
      draft,
      items: ((r.items ?? []) as ImportedLessonLog[]).map((i) => ({ ...i, lesson_id: i.lesson_id != null ? Number(i.lesson_id) : null })),
    });
  }
  return out;
}
