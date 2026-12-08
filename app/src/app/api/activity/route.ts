import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAccessScope } from "@/lib/access/viewer-access";
import { medhelp60MayOpenPage } from "@/lib/access/page-access";

// pageId arrives as a number from PageTracker (JSON.stringify of a numeric prop).
const bodySchema = z.object({
  pageId: z.number().int().positive(),
});

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  const { pageId } = parsed.data;

  // A 60D-only student (MedHelp 60D independente, Etapa 2) leaves a trace only on a page of their scope.
  if ((await getAccessScope()) === "medhelp60" && !(await medhelp60MayOpenPage(pageId))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const admin = createAdminClient();
  const { error } = await admin
    .from("profiles")
    .update({ last_page_id: pageId, last_page_at: new Date().toISOString() })
    .eq("id", user.id);

  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true });
}
