import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// "Sair" is an address the browser opens with GET, so it must never run for a request the
// person did not make. Next.js loads every <Link> in advance (and browsers may preload links
// too): a preloaded /auth/signout signed the account out without a click (Karina 2026-11-26 —
// the checkout's "Sair" link ended her admin session while the panel was open in another tab).
// Three guards: a preload request is answered without doing anything, every caller uses a full
// navigation (<a> / window.location, never <Link> or router.push), and the sign-out ends THIS
// browser's session only — another device stays signed in.
function isPreload(request: NextRequest): boolean {
  const h = request.headers;
  const purpose = `${h.get("purpose") ?? ""} ${h.get("sec-purpose") ?? ""}`.toLowerCase();
  return (
    h.has("next-router-prefetch") ||
    h.has("next-router-segment-prefetch") ||
    purpose.includes("prefetch") ||
    purpose.includes("prerender")
  );
}

export async function GET(request: NextRequest) {
  if (isPreload(request)) return new NextResponse(null, { status: 204 });
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  return NextResponse.redirect(new URL("/login", request.url));
}
