import { createAdminClient } from "@/lib/supabase/admin";
import { FlashcardsDetailClient, type FcDeckRow } from "./detalhe-flashcards-client";

// Importação I5 — one Flashcards import: its deck drafts, publication (deck by deck, through the same database
// function the page editor uses), cancel. The history is kept; nothing here is deleted.
export async function FlashcardsDetail({
  imp,
  rows,
}: {
  imp: { id: number; createdAt: string; fileName: string; mode: "individual" | "lote"; status: string; totals: Record<string, number>; templateVersion: number | null };
  rows: { page_id: number | string; draft_created_at: string; draft_revision: number; status: string; published_version: number | null; items: unknown; page: unknown }[];
}) {
  const admin = createAdminClient();
  const decks: FcDeckRow[] = [];
  for (const r of rows) {
    const pageId = Number(r.page_id);
    const page = r.page as { title: string; slug: string; status: string } | null;
    let draft: FcDeckRow["draft"] = "none";
    if (r.status === "rascunho") {
      const { data: d } = await admin.from("content_drafts").select("created_at, revision").eq("page_id", pageId).maybeSingle();
      if (d && new Date(d.created_at as string).getTime() === new Date(r.draft_created_at).getTime()) draft = Number(d.revision) !== Number(r.draft_revision) ? "edited" : "imported";
      else draft = "gone";
    }
    decks.push({
      pageId,
      title: page?.title ?? `#${pageId}`,
      slug: page?.slug ?? "",
      pageStatus: page?.status ?? "",
      status: r.status as FcDeckRow["status"],
      publishedVersion: r.published_version != null ? Number(r.published_version) : null,
      draft,
      items: ((r.items ?? []) as FcDeckRow["items"]).map((i) => ({ ...i, card_id: i.card_id != null ? Number(i.card_id) : null })),
    });
  }
  return <FlashcardsDetailClient imp={imp} decks={decks} />;
}
