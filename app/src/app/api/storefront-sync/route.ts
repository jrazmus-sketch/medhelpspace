import { NextResponse } from "next/server";
import { refreshStorefrontIfDue } from "@/lib/catalog/storefront-refresh";

// Public, no input: regenerates the price pages if — and only if — the database says a refresh is
// due (lib/catalog/price-sync.ts claimStorefrontRefresh). Called by the database scheduler right
// after the launch commits (launch_0512_scheduled_tick, via pg_net), so the home page, the sales
// page and the store show the new offer at once even when the launch went in on a later attempt —
// without waiting for a visitor or for the daily 03:01 UTC rebuild. Safe to expose: the caller sends
// nothing that decides anything, a second call finds the claim taken and does nothing, and it is
// the same body every visitor's page already runs (actions/storefront-sync.ts).
// 200 = the claim was checked (refreshed or not); 503 = it could not be, the caller tries again.

export const dynamic = "force-dynamic";

export async function GET() {
  const r = await refreshStorefrontIfDue();
  return NextResponse.json(
    { refreshed: r.refreshed, validUntil: r.validUntil },
    { status: r.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
