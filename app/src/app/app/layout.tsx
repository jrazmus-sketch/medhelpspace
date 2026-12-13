import { MemberHeader } from "@/components/layout/member-header";
import { MemberFooter } from "@/components/layout/footer";
import { MobileNav } from "@/components/layout/mobile-nav";
import { AdminBarServer } from "@/components/layout/admin-bar-server";
import { NotificationBellServer } from "@/components/layout/notification-bell-server";
import { CopyGuard } from "@/components/layout/copy-guard";
import { OnboardingProvider } from "@/providers/onboarding-provider";
import { PageDraftProvider } from "@/components/admin/content-draft/page-draft-context";
import { getOnboardingContent } from "@/lib/queries/onboarding-content";
import { get60dAccess } from "@/lib/medhelp-60d";
import { requireMemberArea } from "@/lib/membership-gate";
import { getAccessScope } from "@/lib/access/viewer-access";
import { getDueReviewCount } from "@/lib/review/queries";
import { getSiteCompletion } from "@/lib/progress/site-completion";
import { getMyUnreadSupportCount } from "@/lib/support-data";
import { getAuthUser } from "@/lib/viewer";
import { isPreviewRequest } from "@/lib/content-drafts/preview-request";

export const metadata = { title: { template: "%s | MedHelpSpace", default: "Dashboard" } };

export default async function MemberLayout({ children }: { children: React.ReactNode }) {
  // Single choke point for the whole member area. Unauthenticated → /login,
  // logged-in non-members → /loja, admins bypass. Individual content pages keep
  // their own gates (requireFullAccess / requirePageAccess / requireMemberArea)
  // as defense-in-depth (and for the module-level 60D check). Note:
  // /app/acesso-encerrado renders inside this layout, but it's only reached by
  // actual members (module-locked case), so the membership check here passes and
  // there's no redirect loop.
  // MedHelp 60D independente (Etapa 2): a student whose only valid enrollment is the
  // MedHelp 60D comes in here too, and sees ONLY that scope (menu below, pages by their gates).
  await requireMemberArea();
  const scope = await getAccessScope();

  const { unlocked: show60d } = await get60dAccess();

  // Review due-count for the nav badge (re-evaluated per navigation).
  const user = await getAuthUser();
  const [reviewDueCount, completion, supportUnreadCount] = await Promise.all([
    user ? getDueReviewCount(user.id) : Promise.resolve(0),
    // In mock mode the id is ignored (returns sample data); in real mode a member
    // is always present here because requireMemberArea() ran first. A 60D-only student has no
    // site-completion pill (it counts the whole platform).
    scope === "medhelp60" ? Promise.resolve(null) : getSiteCompletion(user?.id ?? "mock"),
    user ? getMyUnreadSupportCount(user.id) : Promise.resolve(0),
  ]);

  // Editable onboarding strings (site_content) — seeds the OnboardingProvider so
  // coachmarks + the guide render DB-backed, inline-editable copy.
  const onboardingContent = await getOnboardingContent();
  // Content preview (/app/previa-conteudo, Karina 2026-12-10): the page is shown as a student sees it, so the
  // administrator bar (edit mode, "ver como") is left out of the frame.
  const inPreview = await isPreviewRequest();

  return (
    <OnboardingProvider content={onboardingContent} scope={scope}>
      {/* The page on screen tells the administrator bar whether it has an unpublished draft (Etapa 5, Edição rápida). */}
      <PageDraftProvider>
      <div className="no-copy flex min-h-screen flex-col bg-background [overflow-x:clip]">
        <CopyGuard />
        <div className="sticky top-0 z-50">
          {!inPreview && <AdminBarServer />}
          <MemberHeader bellSlot={<NotificationBellServer scope={scope} />} show60d={show60d} reviewDueCount={reviewDueCount} completion={completion} supportUnreadCount={supportUnreadCount} scope={scope} />
        </div>
        {/* pb-16 reserves space above the fixed bottom nav (shown below lg) */}
        <main className="flex-1 pb-16 lg:pb-0">{children}</main>
        <MemberFooter className="hidden lg:block" />
        <MobileNav show60d={show60d} reviewDueCount={reviewDueCount} scope={scope} />
      </div>
      </PageDraftProvider>
    </OnboardingProvider>
  );
}
