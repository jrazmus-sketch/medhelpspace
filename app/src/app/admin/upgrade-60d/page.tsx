import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { todayKeyBR } from "@/lib/br-date";
import {
  MEDHELP60_UPGRADE_ROLES,
  enrollmentPhase,
  upgradeBlocker,
  type UpgradeClosedReason,
  type UpgradeStatus,
} from "@/lib/medhelp60/upgrade";
import { UpgradeClient, type UpgradeCandidate, type UpgradeRecord } from "./upgrade-client";

// Pessoas → Upgrade do MedHelp 60D (MedHelp 60D independente, Etapa 7 — Karina 2026-12-08, test environment only).
// super_admin only. Reads with the service role AFTER the role check; every change goes through the Server Actions in
// actions/medhelp60-upgrade.ts, which the database re-checks. No price, value or discount is read or shown: the upgrade
// has no financial rule.
export const dynamic = "force-dynamic";
export const metadata = { title: "Upgrade do MedHelp 60D" };

// The MedHelp 60D content module (public.medhelp60_module_id(); the same constant lib/medhelp60/cycle.ts reads).
const MEDHELP60_MODULE_ID = 1;

type Row = Record<string, unknown>;
/** The request time (a dynamic page: read once per request). */
const requestNowMs = () => Date.now();

export default async function Upgrade60dPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !(MEDHELP60_UPGRADE_ROLES as readonly string[]).includes(profile.role as string)) redirect("/admin");

  const [{ data: rows60 }, { data: recs }] = await Promise.all([
    admin
      .from("user_cohort_memberships")
      .select("user_id, cohort_id, source_order_id, rollover_to_cohort_id, access_extended_until")
      .eq("access_level", "medhelp_60d"),
    admin
      .from("medhelp60_upgrades")
      .select("id, user_id, cohort_id, origin_order_id, upgrade_order_id, phase_at_upgrade, reason, performed_by, performed_at, status, closed_at, closed_by, closed_reason, closed_note, closed_by_order_id")
      .order("performed_at", { ascending: false })
      .limit(200),
  ]);
  const candidates60 = (rows60 ?? []) as Row[];
  const records = (recs ?? []) as Row[];

  const studentIds = [...new Set([...candidates60, ...records].map((r) => r.user_id as string))];
  const actorIds = records.flatMap((r) => [r.performed_by, r.closed_by]).filter((x): x is string => typeof x === "string");
  const peopleIds = [...new Set([...studentIds, ...actorIds])];
  const cohortIdsFromRows = [...candidates60, ...records].map((r) => Number(r.cohort_id));

  const [{ data: people }, { data: allRows }, { data: orders }] = await Promise.all([
    peopleIds.length
      ? admin.from("profiles").select("id, display_name, email").in("id", peopleIds)
      : Promise.resolve({ data: [] as Row[] }),
    studentIds.length
      ? admin.from("user_cohort_memberships")
          .select("user_id, cohort_id, access_level, rollover_to_cohort_id, access_extended_until")
          .in("user_id", studentIds)
      : Promise.resolve({ data: [] as Row[] }),
    studentIds.length
      ? admin.from("orders").select("id, user_id, cohort_id, status, product_id, created_at").in("user_id", studentIds)
      : Promise.resolve({ data: [] as Row[] }),
  ]);
  const enrollments = (allRows ?? []) as Row[];
  const orderRows = (orders ?? []) as Row[];
  const cohortIds = [...new Set([...cohortIdsFromRows, ...enrollments.map((r) => Number(r.cohort_id))])];
  const productIds = [...new Set(orderRows.map((o) => o.product_id).filter((x) => x != null).map(Number))];

  const [{ data: cohorts }, { data: unlocks }, { data: releases }, { data: products }, { data: sources }] = await Promise.all([
    cohortIds.length
      ? admin.from("cohorts").select("id, name, test_date, date_confirmed, membership_starts_at, membership_ends_at").in("id", cohortIds)
      : Promise.resolve({ data: [] as Row[] }),
    cohortIds.length
      ? admin.from("cohort_module_access").select("cohort_id, unlock_date").eq("content_module_id", MEDHELP60_MODULE_ID).in("cohort_id", cohortIds)
      : Promise.resolve({ data: [] as Row[] }),
    studentIds.length
      ? admin.from("module_access_releases").select("user_id, cohort_id").eq("content_module_id", MEDHELP60_MODULE_ID).in("user_id", studentIds)
      : Promise.resolve({ data: [] as Row[] }),
    productIds.length
      ? admin.from("revalida_products").select("id, kind").in("id", productIds)
      : Promise.resolve({ data: [] as Row[] }),
    studentIds.length
      ? admin.from("user_cohort_memberships").select("source_order_id").in("user_id", studentIds).not("source_order_id", "is", null)
      : Promise.resolve({ data: [] as Row[] }),
  ]);

  const person = new Map(((people ?? []) as Row[]).map((p) => [p.id as string, p]));
  const nameOf = (id: string | null | undefined) => {
    const p = id ? person.get(id) : null;
    return { name: ((p?.display_name as string | null) ?? null), email: ((p?.email as string | null) ?? null) };
  };
  const cohort = new Map(((cohorts ?? []) as Row[]).map((c) => [Number(c.id), c]));
  const unlock = new Map(((unlocks ?? []) as Row[]).map((u) => [Number(u.cohort_id), (u.unlock_date as string | null) ?? null]));
  const released = new Set(((releases ?? []) as Row[]).map((r) => `${r.user_id}:${r.cohort_id}`));
  const kind = new Map(((products ?? []) as Row[]).map((p) => [Number(p.id), p.kind as string]));
  const order = new Map(orderRows.map((o) => [o.id as string, o]));
  const linkedOrders = new Set([
    ...records.map((r) => r.upgrade_order_id).filter((x): x is string => typeof x === "string"),
    ...((sources ?? []) as Row[]).map((s) => s.source_order_id as string),
  ]);
  const todayKey = todayKeyBR();
  const nowMs = requestNowMs();
  const phaseOf = (r: Row) => {
    const c = cohort.get(Number(r.cohort_id));
    return enrollmentPhase({
      todayKey,
      examDate: (c?.test_date as string | null) ?? null,
      examConfirmed: c?.date_confirmed === true,
      extendedUntil: (r.access_extended_until as string | null) ?? null,
      unlockDate: unlock.get(Number(r.cohort_id)) ?? null,
      released: released.has(`${r.user_id}:${r.cohort_id}`),
    });
  };
  const openNow = (r: Row) => {
    if (r.rollover_to_cohort_id != null) return true;
    if (r.access_level === "medhelp_60d") return phaseOf(r) !== "ended";
    if (r.access_level !== "completo") return false;
    const c = cohort.get(Number(r.cohort_id));
    const starts = Date.parse(String(c?.membership_starts_at ?? ""));
    const ends = Date.parse(String(c?.membership_ends_at ?? ""));
    return Number.isFinite(starts) && Number.isFinite(ends) && starts <= nowMs && nowMs <= ends;
  };

  const candidates: UpgradeCandidate[] = candidates60.map((r) => {
    const userId = r.user_id as string;
    const cohortId = Number(r.cohort_id);
    const c = cohort.get(cohortId);
    const origin = r.source_order_id ? order.get(r.source_order_id as string) : undefined;
    const originPaid = !!origin && origin.status === "paid" && kind.get(Number(origin.product_id)) === "medhelp_60d";
    const phase = phaseOf(r);
    const endsMs = Date.parse(String(c?.membership_ends_at ?? ""));
    return {
      userId,
      ...nameOf(userId),
      cohortId,
      cohortName: (c?.name as string | null) ?? `#${cohortId}`,
      examDate: (c?.test_date as string | null) ?? null,
      dateConfirmed: c?.date_confirmed === true,
      unlockDate: unlock.get(cohortId) ?? null,
      phase,
      originOrder: origin ? { id: origin.id as string, status: origin.status as string, createdAt: origin.created_at as string } : null,
      blocker: upgradeBlocker({
        phase,
        originOrderPaid: originPaid,
        hasPassage: r.rollover_to_cohort_id != null,
        editionEnded: !Number.isFinite(endsMs) || endsMs <= nowMs,
        otherEnrollmentInForce: enrollments.some((x) => x.user_id === userId && Number(x.cohort_id) !== cohortId && openNow(x)),
      }),
      // An order the student already PAID for this edition, not a 60D order, not linked anywhere — today none exists:
      // no financial rule creates one. Listed so the link is visible when one does.
      upgradeOrders: orderRows
        .filter((o) => o.user_id === userId && Number(o.cohort_id) === cohortId && o.status === "paid"
          && kind.get(Number(o.product_id)) !== "medhelp_60d" && !linkedOrders.has(o.id as string))
        .map((o) => ({ id: o.id as string, createdAt: o.created_at as string })),
    };
  });

  const levelNow = new Map(enrollments.map((e) => [`${e.user_id}:${e.cohort_id}`, (e.access_level as string | null) ?? null]));
  const upgrades: UpgradeRecord[] = records.map((r) => {
    const cohortId = Number(r.cohort_id);
    return {
      id: Number(r.id),
      userId: r.user_id as string,
      ...nameOf(r.user_id as string),
      cohortId,
      cohortName: (cohort.get(cohortId)?.name as string | null) ?? `#${cohortId}`,
      status: r.status as UpgradeStatus,
      phaseAtUpgrade: r.phase_at_upgrade as "before_opening" | "during_access",
      reason: r.reason as string,
      performedAt: r.performed_at as string,
      performedBy: nameOf(r.performed_by as string),
      originOrderId: r.origin_order_id as string,
      originOrderStatus: (order.get(r.origin_order_id as string)?.status as string | undefined) ?? null,
      upgradeOrderId: (r.upgrade_order_id as string | null) ?? null,
      closedAt: (r.closed_at as string | null) ?? null,
      closedBy: r.closed_by ? nameOf(r.closed_by as string) : null,
      closedReason: (r.closed_reason as UpgradeClosedReason | null) ?? null,
      closedNote: (r.closed_note as string | null) ?? null,
      closedByOrderId: (r.closed_by_order_id as string | null) ?? null,
      levelNow: levelNow.get(`${r.user_id}:${r.cohort_id}`) ?? null,
    };
  });

  return <UpgradeClient candidates={candidates} upgrades={upgrades} />;
}
