import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { isViewerStaff } from "@/lib/viewer";
import { VIEWAS_COOKIE, parseViewAs, type ViewAsMode } from "@/lib/viewas";

/**
 * The view-as mode of a STAFF viewer, or null for everyone else. The cookie is an admin preview tool: a member can
 * write any cookie by hand, so it is honoured only for staff (the same rule as get60dAccess).
 */
export const getStaffViewAs = cache(async (): Promise<ViewAsMode | null> =>
  (await isViewerStaff()) ? parseViewAs((await cookies()).get(VIEWAS_COOKIE)?.value) : null,
);

/**
 * Is a staff viewer previewing a turma ("Visualizando como membro · <turma>")? While it is on, the member pages apply
 * that turma's restrictions to them as to a common student (Karina 2026-12-09): the MedHelp 60D pages follow the turma's
 * opening, and drafts are not shown. Leaving the preview gives the normal admin access back at once.
 */
export async function staffPreviewingCohort(): Promise<boolean> {
  return (await getStaffViewAs())?.type === "cohort";
}
