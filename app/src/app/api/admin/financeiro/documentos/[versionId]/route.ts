import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getFinanceCtx, signedVersionUrl } from "@/lib/financeiro/server";

// Opens (?modo=ver) or downloads (?modo=baixar) one stored Financeiro file version: role check, then a private
// address valid for 5 minutes (plan v3 item 18). Every use is recorded in fin_audit_log.
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ versionId: string }> }) {
  const ctx = await getFinanceCtx();
  if (!ctx) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { versionId } = await params;
  const id = Number(versionId);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const mode = request.nextUrl.searchParams.get("modo") === "baixar" ? "baixar" : "ver";
  const url = await signedVersionUrl(ctx, id, mode);
  if (!url) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.redirect(url, { status: 303, headers: { "Cache-Control": "no-store" } });
}
