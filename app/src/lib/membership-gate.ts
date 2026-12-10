import { redirect } from "next/navigation";
import { USE_MOCK_DATA } from "@/lib/mock-data";
import {
  getAuthUser,
  isViewerStaff,
  viewerHasActiveMembership,
  viewerHasModuleAccess,
  viewerIsClinactPerson,
} from "@/lib/viewer";
import { getAccessScope } from "@/lib/access/viewer-access";
import { medhelp60MayOpenPage, medhelp60PageInScope } from "@/lib/access/page-access";
import { MEDHELP60_HOME } from "@/lib/access/content-scope";
import { staffPreviewingCohort } from "@/lib/viewas-server";
import { get60dAccess, MEDHELP_60D_MODULE_ID } from "@/lib/medhelp-60d";

// The answers (who is this, which role, is there a membership) come from
// lib/viewer.ts, memoized per request: the /app layout and the page both call
// requireActiveMembership(), and get60dAccess() asks the same questions — they
// now share one round trip each instead of repeating them.

/**
 * Returns true if the current viewer holds any admin role. Used to gate
 * draft-page visibility: the member-facing content route reads pages with the
 * service-role client (RLS bypassed), so the `status='publish'` filter that RLS
 * would normally apply has to be re-checked in app code — admins see drafts,
 * members never do, even via a direct URL.
 */
export async function isViewerAdmin(): Promise<boolean> {
  if (USE_MOCK_DATA) return true;
  if (!(await getAuthUser())) return false;
  return isViewerStaff();
}

/**
 * May the viewer open a DRAFT page of the member area? Admins, except while they preview a turma with "Visualizando
 * como membro": a student never sees a draft, so the preview does not either (Karina 2026-12-09). Members: never.
 */
export async function mayPreviewDrafts(): Promise<boolean> {
  if (!(await isViewerAdmin())) return false;
  if (USE_MOCK_DATA) return true;
  return !(await staffPreviewingCohort());
}

/**
 * Call this at the top of any content server component that should require
 * an active cohort membership. Admins bypass the gate entirely.
 * No active membership → /loja (the store) so the visitor can buy access.
 * An unlocked-but-not-yet-available module → /app/acesso-encerrado (the user
 * IS a member; the 60D module just hasn't opened yet).
 * Pass contentModuleId to also enforce module-level access (e.g. MedHelp 60D).
 */
export async function requireActiveMembership(contentModuleId?: number | null) {
  if (USE_MOCK_DATA) return;

  const user = await getAuthUser();
  if (!user) redirect("/login");

  if (await isViewerStaff()) {
    // "Visualizando como membro · <turma>" (Karina 2026-12-09): the preview keeps that turma's MedHelp 60D restriction,
    // also on a direct address — the same answer, and the same screen, a student of the turma gets. Every other staff
    // view (normal admin, "unlocked", the 60D-only preview) keeps full access, exactly as before.
    if (
      contentModuleId === MEDHELP_60D_MODULE_ID &&
      (await staffPreviewingCohort()) &&
      !(await get60dAccess()).unlocked
    ) {
      redirect("/app/acesso-encerrado?motivo=modulo-bloqueado");
    }
    return;
  }

  // Includes the launch-condition rollover fallback (see lib/viewer.ts).
  // A ClinAct person without a turma goes back to ClinAct, not to the Revalida
  // store — /app is where every `next`-less login and "início" link lands.
  if (!(await viewerHasActiveMembership())) redirect((await viewerIsClinactPerson()) ? "/clinact/treinar" : "/loja");

  if (contentModuleId) {
    // The buyer is a member, so this lives inside the /app layout (no redirect loop).
    if (!(await viewerHasModuleAccess(contentModuleId))) {
      redirect("/app/acesso-encerrado?motivo=modulo-bloqueado");
    }
  }
}

// ── MedHelp 60D independente (Etapa 2) ────────────────────────────────────────
// Three gates around the unchanged requireActiveMembership(). The viewer's scope (lib/access/viewer-access.ts) is
// 'full' (the whole platform, as before), 'medhelp60' (a 60D-only student: ONLY the MedHelp 60D scope) or 'none'.
// A full or unknown viewer takes EXACTLY the path it always took; only a 60D-only viewer is routed differently, and
// every page a 60D-only viewer is not explicitly given stays refused (fail closed).

/**
 * The gate of the /app layout and of the pages a 60D-only student reaches directly (MedHelp 60D, MemoreCards,
 * Simulados 100Q, Dicas, Revisão, perfil, configurações). Full viewers: requireActiveMembership(), unchanged. A 60D-only
 * student comes in while their enrollment is valid — also BEFORE the opening, so they reach their account and the waiting
 * screen. Everyone else (no valid enrollment, including after the access end): requireActiveMembership(), i.e. the same
 * redirect an expired member gets today.
 */
export async function requireMemberArea() {
  if (USE_MOCK_DATA) return;
  if ((await getAccessScope()) === "medhelp60") {
    if (!(await getAuthUser())) redirect("/login");
    return;
  }
  await requireActiveMembership();
}

/**
 * For every route that belongs to the full preparation (Meu Plano, relatório, busca, Questões, Revalida Up, the
 * specialty hubs…). A 60D-only student is sent to the MedHelp 60D page; everyone else: requireActiveMembership(),
 * unchanged.
 */
export async function requireFullAccess(contentModuleId?: number | null) {
  if (USE_MOCK_DATA) return;
  if ((await getAccessScope()) === "medhelp60") redirect(`${MEDHELP60_HOME}?fora=1`);
  await requireActiveMembership(contentModuleId);
}

/**
 * For a content page opened by its row (/app/[specialty]/[slug], the type hubs of /app/[specialty], the Revisão's
 * ?page=). Full viewers: requireActiveMembership(page.content_module_id), unchanged. A 60D-only student: only a page
 * the scope names (Fórmula MedHelp, MemoreCards, Simulados 100Q, AudioCards — published) and only once their MedHelp 60D
 * is open; anything else goes back to the MedHelp 60D page.
 */
export async function requirePageAccess(page: { id: number; content_module_id: number | null }) {
  if (USE_MOCK_DATA) return;
  if ((await getAccessScope()) !== "medhelp60") return requireActiveMembership(page.content_module_id);
  if (!(await getAuthUser())) redirect("/login");
  // ?fora=1: not part of the intensivo (also before the opening); ?fora=aguarde: an intensivo page not open yet.
  if (!(await medhelp60MayOpenPage(page.id))) {
    redirect(`${MEDHELP60_HOME}?fora=${(await medhelp60PageInScope(page.id)) ? "aguarde" : "1"}`);
  }
}
