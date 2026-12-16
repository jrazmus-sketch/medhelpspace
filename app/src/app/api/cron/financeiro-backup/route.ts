import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import crypto from "node:crypto";
import { runFinanceBackup } from "@/lib/financeiro/backup";
import { alertCronFailure } from "@/lib/admin/cron-alert";

// Nightly incremental copy of the Financeiro files to the private Bunny zone (plan v3 item 19). A failed or partial
// copy raises the existing "cron_failure" admin alert (bell + e-mail to super_admin / billing_admin).
// Schedule in app/vercel.json. Auth: "Authorization: Bearer <CRON_SECRET>" (sent by Vercel Cron).

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const expected = Buffer.from(`Bearer ${process.env.CRON_SECRET}`, "utf8");
  const actual = Buffer.from(request.headers.get("authorization") ?? "", "utf8");
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const r = await runFinanceBackup();
    if (r.status !== "ok") {
      await alertCronFailure("financeiro-backup", new Error(`cópia ${r.status}: ${r.copied} copiados, ${r.failed} com falha. ${r.errors.slice(0, 3).join(" | ")}`));
    }
    return NextResponse.json({ ok: r.status === "ok", status: r.status, copied: r.copied, failed: r.failed, pending: r.pending });
  } catch (e) {
    await alertCronFailure("financeiro-backup", e);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
