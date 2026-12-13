import "server-only";
import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { getViewerRole } from "@/lib/viewer";
import { EDIT_MODE_COOKIE, parseEditMode } from "@/lib/edit-mode";
import { getStaffViewAs } from "@/lib/viewas-server";
import { draftBarFigures, type PageDraftBarState } from "./quick-edit";
import { withSignedDraftQuestionImages } from "./draft-question-images-server";
import { isDraftEligible, isQuestionPage, normalizePayload, type DraftPayload } from "./shared";

const CONTENT_ROLES = ["super_admin", "content_admin"];

/**
 * What the student page (components/content/content-page-view.tsx) knows about the page's draft, for an administrator
 * only (Etapa 5, Karina 2026-12-10):
 *  - `bar`: the administrator bar shows "Alterações não publicadas" with the three buttons while the page has a draft;
 *  - `overlay`: with Edição rápida ON, the editable fields show the draft's values (so a quick edit sticks on screen).
 * A student, a support / billing administrator, an administrator viewing as a student, a page that takes no draft and a
 * page with no draft all get null: the page is exactly the published one. The student route itself never reads a draft.
 */
export type AdminDraftView = { bar: PageDraftBarState; payload: DraftPayload; overlay: boolean };

export async function loadAdminDraftView(page: {
  id: number;
  type: string;
  track_id: number | null;
  slug: string;
}): Promise<AdminDraftView | null> {
  if (!isDraftEligible(page)) return null;
  const role = await getViewerRole();
  if (!role || !CONTENT_ROLES.includes(role)) return null;
  // "Ver como": the bar then shows the amber "Visualizando como" strip and the page must be the member's own. (The
  // cookie is honoured for staff only — the shared reader, like every other member-facing page.)
  if ((await getStaffViewAs())?.type !== "admin") return null;

  const admin = createAdminClient();
  const { data: d, error } = await admin.from("content_drafts").select("payload, revision").eq("page_id", page.id).maybeSingle();
  if (error || !d) return null;
  // A question image not yet published is shown through a signed address (one hour); a quick edit sends it back as a
  // reference (saveQuickEditToDraft), so no expiring address is ever stored in the draft.
  const payload = await withSignedDraftQuestionImages(normalizePayload(d.payload as DraftPayload));

  // The published page now: what the publish dialog needs (status change, lessons / questions the draft removes).
  const { data: live } = await admin.rpc("content_page_snapshot", { p_page_id: page.id });
  const figures = live
    ? draftBarFigures(normalizePayload(live as DraftPayload), payload)
    : { statusChange: null, removedTitles: [] as string[], removedQuestions: 0 };

  return {
    bar: { pageId: page.id, revision: d.revision as number, questionPage: isQuestionPage(page), ...figures },
    payload,
    overlay: parseEditMode((await cookies()).get(EDIT_MODE_COOKIE)?.value),
  };
}
