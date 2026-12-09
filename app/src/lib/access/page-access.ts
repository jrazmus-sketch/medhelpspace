import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isMedhelp60ScopePage } from "@/lib/access/content-scope";
import { isStaffViewingAsMedhelp60 } from "@/lib/access/viewer-access";

// May a 60D-only viewer open THIS page? Decided from the page row, never from the URL segment.
//   · a real student → the database's own answer (viewer_medhelp60_can_open_page: the page is in the scope AND the
//     student's 'medhelp_60d' enrollment is open AND its MedHelp 60D is open — AudioCards open together with it);
//   · staff previewing as a 60D-only student → the same scope rule (content-scope.ts, proven equal by the scenarios),
//     with the 60D open.
// Fail closed: any error, a missing page or a draft answers no.

const trackSlugs = cache(async (): Promise<Map<number, string>> => {
  const { data } = await createAdminClient().from("tracks").select("id, slug");
  return new Map((data ?? []).map((t) => [Number(t.id), String(t.slug)]));
});

/**
 * May a 60D-only viewer use this lesson (mark it done, save the audio position)? Its page must be one they may open.
 * `pageId` (when the caller names it) must be the lesson's own page — never trusted as sent.
 */
export async function medhelp60MayOpenLesson(lessonId: number, pageId?: number): Promise<boolean> {
  if (!Number.isInteger(lessonId) || lessonId <= 0) return false;
  const { data: lesson } = await createAdminClient().from("lessons").select("page_id").eq("id", lessonId).maybeSingle();
  if (!lesson) return false;
  const own = Number(lesson.page_id);
  if (pageId != null && own !== Number(pageId)) return false;
  return medhelp60MayOpenPage(own);
}

/**
 * Is this page part of the MedHelp 60D scope at all (whether or not it is open yet)? Only chooses WHICH notice a refused
 * student reads on the MedHelp 60D page ("not part of the intensivo" vs "not open yet"); it never opens anything.
 */
export async function medhelp60PageInScope(pageId: number): Promise<boolean> {
  if (!Number.isInteger(pageId) || pageId <= 0) return false;
  const { data: page } = await createAdminClient()
    .from("pages")
    .select("status, content_module_id, track_id")
    .eq("id", pageId)
    .maybeSingle();
  if (!page) return false;
  const slugs = await trackSlugs();
  return isMedhelp60ScopePage({
    status: page.status as string | null,
    content_module_id: (page.content_module_id as number | null) ?? null,
    track_slug: page.track_id == null ? null : (slugs.get(Number(page.track_id)) ?? null),
  });
}

export async function medhelp60MayOpenPage(pageId: number): Promise<boolean> {
  if (!Number.isInteger(pageId) || pageId <= 0) return false;
  if (await isStaffViewingAsMedhelp60()) {
    const { data: page } = await createAdminClient()
      .from("pages")
      .select("status, content_module_id, track_id")
      .eq("id", pageId)
      .maybeSingle();
    if (!page) return false;
    const slugs = await trackSlugs();
    return isMedhelp60ScopePage({
      status: page.status as string | null,
      content_module_id: (page.content_module_id as number | null) ?? null,
      track_slug: page.track_id == null ? null : (slugs.get(Number(page.track_id)) ?? null),
    });
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("viewer_medhelp60_can_open_page", { p_page_id: pageId });
  return !error && data === true;
}
