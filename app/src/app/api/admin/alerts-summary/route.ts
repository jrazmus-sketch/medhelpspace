import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getNfseBacklog } from "@/lib/admin/nfse";
import { getSupportOpenCount } from "@/lib/admin/support-tickets";
import { getPaymentProblemBacklog } from "@/lib/admin/payment-problems";
import { getModulesUnlockingSoon } from "@/lib/admin/module-unlock";
import { getExhaustedCoupons } from "@/lib/admin/coupons";
import { getAdminAlertsFeed } from "@/lib/admin/alerts-feed";
import { getMembershipsWithoutLevelCount, getMedhelp60NoOfficialDateCount, getMedhelp60SalesSuspendedCount } from "@/lib/admin/access-alerts";

// Live, role-gated nudges for the admin notification bell (polled from the header).
// Returns only the sections the viewer's role may see:
//   - nfse backlog, payment problems, coupons, recent events → super_admin, billing_admin
//   - open tickets                                            → super_admin, support_admin, billing_admin
//   - modules unlocking soon                                  → super_admin, content_admin
//   - enrollments without an access level                     → super_admin, support_admin
//   - MedHelp 60D independente with no official exam date      → super_admin, support_admin
//   - MedHelp 60D independente sale suspended (no official date) → super_admin, billing_admin (they see Produtos)
export const dynamic = "force-dynamic";

const BILLING = ["super_admin", "billing_admin"];
const SUPPORT = ["super_admin", "support_admin", "billing_admin"];
const CONTENT = ["super_admin", "content_admin"];
const ACCESS_LEVEL_ALERT = ["super_admin", "support_admin"];

const EMPTY_RESPONSE = {
  membershipsWithoutLevel: 0,
  medhelp60NoOfficialDate: 0,
  medhelp60SalesSuspended: 0,
  nfseReady: 0,
  nfseAtRisk: 0,
  nfseToCancel: 0,
  nfseToReview: 0,
  supportOpen: 0,
  paymentProblemBacklog: 0,
  modulesUnlockingSoon: [] as Awaited<ReturnType<typeof getModulesUnlockingSoon>>,
  couponsExhausted: [] as Awaited<ReturnType<typeof getExhaustedCoupons>>,
  recentEvents: [] as Awaited<ReturnType<typeof getAdminAlertsFeed>>["items"],
  unseenCount: 0,
};

export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json(EMPTY_RESPONSE);

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  const role = (profile?.role as string) ?? "member";

  const canBilling = BILLING.includes(role);
  const canSupport = SUPPORT.includes(role);
  const canContent = CONTENT.includes(role);
  const canAccessLevelAlert = ACCESS_LEVEL_ALERT.includes(role);

  const [nfse, supportOpen, paymentProblems, modulesUnlockingSoon, couponsExhausted, feed, membershipsWithoutLevel, medhelp60NoOfficialDate, medhelp60SalesSuspended] =
    await Promise.all([
      canBilling ? getNfseBacklog() : Promise.resolve({ ready: 0, atRisk: 0, oldestDays: null, toCancel: 0, toReview: 0 }),
      canSupport ? getSupportOpenCount() : Promise.resolve(0),
      canBilling ? getPaymentProblemBacklog() : Promise.resolve({ count: 0, oldestDays: null }),
      canContent ? getModulesUnlockingSoon() : Promise.resolve([]),
      canBilling ? getExhaustedCoupons() : Promise.resolve([]),
      canBilling ? getAdminAlertsFeed(user.id, role) : Promise.resolve({ items: [], unseenCount: 0 }),
      canAccessLevelAlert ? getMembershipsWithoutLevelCount() : Promise.resolve(0),
      canAccessLevelAlert ? getMedhelp60NoOfficialDateCount() : Promise.resolve(0),
      canBilling ? getMedhelp60SalesSuspendedCount() : Promise.resolve(0),
    ]);

  return NextResponse.json({
    membershipsWithoutLevel,
    medhelp60NoOfficialDate,
    medhelp60SalesSuspended,
    nfseReady: nfse.ready,
    nfseAtRisk: nfse.atRisk,
    nfseToCancel: nfse.toCancel,
    nfseToReview: nfse.toReview,
    supportOpen,
    paymentProblemBacklog: paymentProblems.count,
    modulesUnlockingSoon,
    couponsExhausted,
    recentEvents: feed.items,
    unseenCount: feed.unseenCount,
  });
}
