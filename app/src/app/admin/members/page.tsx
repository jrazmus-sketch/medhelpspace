import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { MembersClient } from "./members-client";
import {
  EXPIRING_SOON_DAYS,
  type MemberListRow,
  type MembershipStatus,
} from "@/lib/admin/member-detail";
import { enrollmentAccessKind, medhelp60EndsAtIso, pickEnrollment } from "@/lib/admin/member-access";

export const metadata = { title: "Membros" };

const BILLING_ROLES = ["super_admin", "billing_admin"];
// Member management is the support/billing tier's job. content_admin has no
// business with member PII (role matrix in CLAUDE.md), and hiding columns in the
// UI is not enough: the rows are serialized to the browser either way.
const MEMBER_ACCESS_ROLES = ["super_admin", "support_admin", "billing_admin"];
const DAY_MS = 86_400_000;

// Derive the membership lifecycle from the user's cohort window so the table can
// colour a Status pill without per-row work. Mirrors the access logic in
// requireActiveMembership: outside [starts_at, ends_at] there is no live access.
function deriveStatus(
  startsAt: string | null,
  endsAt: string | null,
  nowMs: number,
): MembershipStatus {
  if (!startsAt || !endsAt) return "none";
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  if (nowMs < start) return "scheduled";
  if (nowMs > end) return "expired";
  if (end - nowMs <= EXPIRING_SOON_DAYS * DAY_MS) return "expiring";
  return "active";
}

export default async function MembersPage() {
  const [supabase, admin] = [await createClient(), createAdminClient()];

  const { data: { user } } = await supabase.auth.getUser();
  const { data: currentProfile } = user
    ? await admin.from("profiles").select("role").eq("id", user.id).single()
    : { data: null };
  const currentUserRole = (currentProfile?.role as string) ?? "member";
  if (!MEMBER_ACCESS_ROLES.includes(currentUserRole)) redirect("/admin");
  const canSeeBilling = BILLING_ROLES.includes(currentUserRole);

  const [{ data: profiles }, { data: memberships }, { data: cohorts }, { data: paidOrders }, { data: products }] =
    await Promise.all([
      admin
        .from("profiles")
        .select("id, email, display_name, role, created_at")
        .order("created_at", { ascending: false }),
      admin
        .from("user_cohort_memberships")
        .select("user_id, cohort_id, product_id, rollover_to_cohort_id, access_level, access_extended_until"),
      admin
        .from("cohorts")
        .select("id, name, slug, membership_starts_at, membership_ends_at, test_date")
        .order("id"),
      // Lifetime paid = sum of paid orders. Only the paid rows are needed for the
      // column total; the drawer fetches the full per-user order history on open.
      // Revenue never leaves the server for a non-billing admin.
      canSeeBilling
        ? admin.from("orders").select("user_id, amount_cents").eq("status", "paid")
        : Promise.resolve({ data: [] as { user_id: string; amount_cents: number }[] }),
      admin.from("revalida_products").select("id, kind, name, first_cohort_id, second_cohort_id"),
    ]);

  const userIds = (profiles ?? []).map((p) => p.id as string);
  // One round-trip for everyone's last study activity, instead of N×2 queries.
  const { data: activity } = userIds.length
    ? await admin.rpc("get_last_activity_per_user", { user_ids: userIds })
    : { data: [] };

  const cohortById = new Map(
    (cohorts ?? []).map((c) => [
      c.id as number,
      {
        name: c.name as string,
        startsAt: c.membership_starts_at as string,
        endsAt: c.membership_ends_at as string,
        testDate: (c.test_date as string | null) ?? null,
      },
    ]),
  );
  // One enrollment speaks for each person (normally they have exactly one). With several, the broadest right wins
  // (completo > MedHelp 60D > no level); for a person with a single row — every regular / Plus student — this is
  // that row, as before.
  const enrollmentByUser = new Map<
    string,
    {
      cohortId: number;
      productId: number | null;
      rolloverTo: number | null;
      level: unknown;
      extendedUntil: string | null;
    }
  >();
  {
    const grouped = new Map<string, NonNullable<ReturnType<typeof enrollmentByUser.get>>[]>();
    for (const m of memberships ?? []) {
      const list = grouped.get(m.user_id as string) ?? [];
      list.push({
        cohortId: m.cohort_id as number,
        productId: (m.product_id as number | null) ?? null,
        rolloverTo: (m.rollover_to_cohort_id as number | null) ?? null,
        level: m.access_level,
        extendedUntil: (m.access_extended_until as string | null) ?? null,
      });
      grouped.set(m.user_id as string, list);
    }
    for (const [uid, list] of grouped) {
      const row = pickEnrollment(list);
      if (row) enrollmentByUser.set(uid, row);
    }
  }
  const cohortByUser = new Map([...enrollmentByUser].map(([uid, e]) => [uid, e.cohortId]));
  const membershipByUser = new Map(
    [...enrollmentByUser].map(([uid, e]) => [uid, { productId: e.productId, rolloverTo: e.rolloverTo }]),
  );
  const productById = new Map((products ?? []).map((p) => [p.id as number, p]));
  const plusProducts = (products ?? []).filter((p) => p.kind === "revalida_plus");
  const lastActiveByUser = new Map<string, string>(
    ((activity ?? []) as { user_id: string; last_activity: string }[]).map((a) => [
      a.user_id,
      a.last_activity,
    ]),
  );
  const paidByUser = new Map<string, number>();
  for (const o of paidOrders ?? []) {
    const uid = o.user_id as string;
    paidByUser.set(uid, (paidByUser.get(uid) ?? 0) + (o.amount_cents as number));
  }

  const nowMs = Date.now();

  const rows: MemberListRow[] = (profiles ?? []).map((p) => {
    const cohortId = cohortByUser.get(p.id as string) ?? null;
    const cohort = cohortId != null ? cohortById.get(cohortId) : undefined;
    const ms = membershipByUser.get(p.id as string);
    const product = ms?.productId != null ? productById.get(ms.productId) : undefined;
    const isPlus = product?.kind === "revalida_plus";
    const next = ms?.rolloverTo != null ? cohortById.get(ms.rolloverTo) : undefined;
    const enrollment = enrollmentByUser.get(p.id as string);
    const accessKind = enrollment ? enrollmentAccessKind(enrollment.level) : null;
    // A Plus membership waiting for its passage is open until the SECOND turma's access ends
    // (membership_is_open in the database) — the status pill must say the same.
    // A MedHelp 60D independente enrollment is open through GREATEST(the turma's exam date, the admin's extension)
    // (medhelp60_membership_is_open), not through the turma's window; with neither date it is closed.
    const endsAt =
      accessKind === "medhelp_60d"
        ? medhelp60EndsAtIso(cohort?.testDate ?? null, enrollment?.extendedUntil ?? null)
        : isPlus && next
          ? next.endsAt
          : (cohort?.endsAt ?? null);
    return {
      id: p.id as string,
      email: p.email as string,
      display_name: p.display_name as string | null,
      role: p.role as string,
      created_at: p.created_at as string,
      cohort_id: cohortId,
      cohortName: cohort?.name ?? null,
      membershipStartsAt: cohort?.startsAt ?? null,
      membershipEndsAt: endsAt,
      // An enrollment WITHOUT a level gives no access, whatever the turma's window says; a MedHelp 60D enrollment
      // does not wait for the turma's start (the database only looks at its end date).
      status:
        accessKind === "none"
          ? "none"
          : deriveStatus(accessKind === "medhelp_60d" ? new Date(0).toISOString() : (cohort?.startsAt ?? null), endsAt, nowMs),
      plus: isPlus ? { productName: product!.name as string, nextCohortName: next?.name ?? null } : null,
      plusUpgradeOptions:
        !isPlus && cohortId != null && ms?.rolloverTo == null
          ? plusProducts
              .filter((pp) => pp.first_cohort_id === cohortId)
              .map((pp) => ({ id: pp.id as number, name: pp.name as string }))
          : [],
      lastActiveAt: lastActiveByUser.get(p.id as string) ?? null,
      lifetimePaidCents: paidByUser.get(p.id as string) ?? 0,
      accessKind,
      accessExtendedUntil: accessKind === "medhelp_60d" ? (enrollment?.extendedUntil ?? null) : null,
    };
  });

  return (
    <MembersClient
      rows={rows}
      cohorts={(cohorts ?? []).map((c) => ({ id: c.id as number, name: c.name as string }))}
      currentUserRole={currentUserRole}
      currentUserId={user?.id ?? ""}
      canSeeBilling={canSeeBilling}
    />
  );
}
