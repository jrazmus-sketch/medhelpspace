import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import crypto from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendTemplateEmail } from "@/lib/email";
import { FUNNEL_SENDER_NAME } from "@/lib/email-render";
import {
  offerCheckoutUrl,
  flashcardsAccessUrl,
  unsubscribeUrl,
  DRIP_FUNNEL,
} from "@/lib/magnet/links";
import { alertCronFailure } from "@/lib/admin/cron-alert";
import { getCouponOfferPause } from "@/lib/cohort-promotions";
import { getFunnelConfig } from "@/lib/cohorts/funnel-config";
import { offeredCoupon } from "@/lib/cohort-promotions-shared";

// Welcome + finish drip for the gift-first flashcards funnel (drip_funnel='flashcards').
// The D0 delivery (magic access link, lead-fc-access) is sent inline at capture
// (chooseFlashcardsCohortAndSend); this cron sends two nurture touches, clock from
// fc_entered_at (turma chosen → got the deck link).
//
// Each step's TEMPLATE is chosen by whether the lead finished the 50-card deck
// (fc_completed_at), evaluated at send time:
//   • FINISHER   → lead-fc-d2 (coupon) then lead-fc-d5 (last call).
//   • NON-FINISHER → lead-fc-finish-1 (come back, no coupon) then lead-fc-finish-2
//     (come back + coupon, magic link). The coupon lands exactly once on every path
//     (finish-2 / d5 both carry it), so a mid-way finisher never misses or doubles it.
// Targets completed_at (not verified) — the address is trusted (we delivered to it),
// so we nurture whether or not they clicked. Mirrors lead-drip's reserve-first claim
// + buyer exclusion. Schedule: app/vercel.json. Auth: Bearer CRON_SECRET.

function greetingFor(firstName?: string | null): string {
  const n = (firstName ?? "").trim();
  return n ? `Oi, ${n}! ` : "Oi! ";
}

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DECK_SIZE = 50;

const STEPS = [
  { step: 1, offsetDays: 1, finished: "lead-fc-d2", unfinished: "lead-fc-finish-1" },
  { step: 2, offsetDays: 3, finished: "lead-fc-d5", unfinished: "lead-fc-finish-2" },
] as const;

export async function GET(request: NextRequest) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const expected = Buffer.from(`Bearer ${process.env.CRON_SECRET}`, "utf8");
  const actual = Buffer.from(request.headers.get("authorization") ?? "", "utf8");
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const admin = createAdminClient();

  try {
    const now = Date.now();

    // Active leads this sequence owns, oldest entry first, with more steps to send.
    //
    // Selected by `drip_funnel`, NOT by `source`. source is first-touch and never
    // overwritten, so a lead another magnet captured who later claimed the deck kept
    // their original source and this cron never saw them — two prod rows finished the
    // 50 cards and received nothing. Clock is fc_entered_at for the same reason:
    // completed_at is shared with the other funnels and gets overwritten by them.
    const { data: leads } = await admin
      .from("leads")
      .select("id, email, drip_step, fc_entered_at, target_cohort, first_name, result_token, unsubscribe_token, fc_completed_at, fc_progress")
      .eq("drip_status", "active")
      .eq("drip_funnel", DRIP_FUNNEL.flashcards)
      .not("fc_entered_at", "is", null)
      .lt("drip_step", STEPS[STEPS.length - 1].step)
      .order("fc_entered_at", { ascending: true })
      .limit(300);

    if (!leads || leads.length === 0) {
      return NextResponse.json({ ok: true, sent: 0, note: "no active flashcards leads due" });
    }

    // Buyer exclusion backstop (mirrors lead-drip): never email someone who bought.
    const { data: memberUsers } = await admin.from("user_cohort_memberships").select("user_id");
    const memberIds = [...new Set((memberUsers ?? []).map((r) => r.user_id as string))];
    let excluded = new Set<string>();
    if (memberIds.length) {
      const { data: memberEmails } = await admin.from("profiles").select("email").in("id", memberIds);
      excluded = new Set(
        (memberEmails ?? [])
          .map((r) => (r.email as string | null)?.toLowerCase())
          .filter((e): e is string => Boolean(e)),
      );
    }

    let sent = 0;
    let skippedBuyer = 0;
    let skippedClaimed = 0;
    let failed = 0;
    let heldForPromotion = 0;
    const couponPause = await getCouponOfferPause();
    const funnel = await getFunnelConfig();

    for (const lead of leads) {
      const email = (lead.email as string).toLowerCase();
      if (excluded.has(email)) {
        skippedBuyer++;
        continue;
      }

      const currentStep = lead.drip_step as number;
      const nextStep = STEPS.find((s) => s.step === currentStep + 1);
      if (!nextStep) continue;

      const elapsedDays = Math.floor(
        (now - new Date(lead.fc_entered_at as string).getTime()) / 86_400_000,
      );
      if (elapsedDays < nextStep.offsetDays) continue; // not due yet

      const cohort = (lead.target_cohort as string | null) ?? funnel.defaultCohort;

      // Template branches on whether they finished the 50-card deck (at send time).
      const finished = lead.fc_completed_at != null;
      const kind = finished ? nextStep.finished : nextStep.unfinished;

      // Launch condition: while coupons are closed on this turma, an email whose copy
      // SHOWS the coupon waits (no claim — it goes out after the window), and every
      // other email drops the code from its checkout link. See lib/cohort-promotions.
      const welcome = offeredCoupon(funnel.flashcards, cohort, couponPause.paused);
      if (!welcome && (await couponPause.templateShowsCoupon(kind))) {
        heldForPromotion++;
        continue;
      }
      const answered = lead.fc_progress
        ? Object.keys(lead.fc_progress as Record<string, unknown>).length
        : 0;
      const cardsLeft = Math.max(1, DECK_SIZE - answered);

      const vars: Record<string, string> = {
        greeting: greetingFor(lead.first_name as string | null),
        coupon: welcome?.code ?? "",
        couponPercent: welcome ? `${welcome.percent}%` : "",
        cardsLeft: String(cardsLeft),
        checkoutUrl: offerCheckoutUrl({
          email,
          coupon: welcome?.code ?? null,
          cohort,
          utmCampaign: kind,
        }),
        accessUrl: flashcardsAccessUrl((lead.result_token as string) ?? ""),
        unsubscribeUrl: unsubscribeUrl((lead.unsubscribe_token as string) ?? ""),
      };

      // Reserve-first conditional claim: advance drip_step only if it still matches
      // what we read, so overlapping runs can't double-send. Reverted on send failure.
      const { data: claimed, error: claimErr } = await admin
        .from("leads")
        .update({ drip_step: nextStep.step, last_emailed_at: new Date().toISOString() })
        .eq("id", lead.id)
        .eq("drip_step", currentStep)
        .select("id");
      if (claimErr) {
        console.error("flashcards-drip claim failed", lead.id, claimErr);
        failed++;
        continue;
      }
      if (!claimed || claimed.length === 0) {
        skippedClaimed++;
        continue;
      }

      let res: { ok: boolean; reason?: string };
      try {
        res = await sendTemplateEmail({
          kind,
          to: email,
          vars,
          fromName: FUNNEL_SENDER_NAME,
        });
      } catch (e) {
        res = { ok: false, reason: e instanceof Error ? e.message : String(e) };
      }

      if (res.ok) {
        sent++;
      } else {
        console.error("flashcards-drip send failed", lead.id, res.reason);
        const { error: revertErr } = await admin
          .from("leads")
          .update({ drip_step: currentStep })
          .eq("id", lead.id)
          .eq("drip_step", nextStep.step);
        if (revertErr) console.error("flashcards-drip revert failed", lead.id, revertErr);
        failed++;
      }
    }

    return NextResponse.json({ ok: true, sent, failed, skippedBuyer, skippedClaimed, heldForPromotion, scanned: leads.length });
  } catch (err) {
    await alertCronFailure("flashcards-drip", err);
    return NextResponse.json({ error: "cron_failed" }, { status: 500 });
  }
}
