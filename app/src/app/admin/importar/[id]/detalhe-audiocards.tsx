import { createAdminClient } from "@/lib/supabase/admin";
import { signedProtectedAudioUrl } from "@/lib/content-drafts/draft-audio-server";
import type { AudioImportItem } from "@/lib/import/tipos-audiocards";
import { AudiocardsDetailClient, type AcPageRow } from "./detalhe-audiocards-client";

// Importação I5 — one AudioCards import: the audio files it stored (protected, waiting), the published audio of each
// AudioCard for comparison, publication (the same function as "Publicar áudio") and cancel. The signed addresses for the
// stored audio are made here, on the server, for content administrators only (the page is gated), and last one hour.
export async function AudiocardsDetail({
  imp,
  rows,
}: {
  imp: { id: number; createdAt: string; fileName: string; mode: "individual" | "lote"; status: string; totals: Record<string, number>; templateVersion: number | null };
  rows: { page_id: number | string; status: string; items: unknown; page: unknown }[];
}) {
  const admin = createAdminClient();
  const lessonIds = rows.flatMap((r) => ((r.items ?? []) as AudioImportItem[]).map((i) => Number(i.lesson_id)));
  const live = new Map<number, string | null>();
  const pend = new Map<number, string>();
  for (let i = 0; i < lessonIds.length; i += 50) {
    const part = lessonIds.slice(i, i + 50);
    const { data: ls } = await admin.from("lessons").select("id, audio_url").in("id", part);
    for (const l of ls ?? []) live.set(Number(l.id), (l.audio_url as string | null) || null);
    const { data: ps } = await admin.from("lesson_audio_pending").select("lesson_id, storage_path").in("lesson_id", part);
    for (const p of ps ?? []) pend.set(Number(p.lesson_id), p.storage_path as string);
  }
  const pages: AcPageRow[] = [];
  for (const r of rows) {
    const page = r.page as { title: string; slug: string; status: string } | null;
    const items: AcPageRow["items"] = [];
    for (const raw of (r.items ?? []) as AudioImportItem[]) {
      const lessonId = Number(raw.lesson_id);
      let pending: "yes" | "changed" | "missing" | "n/a" = "n/a";
      let pendingUrl: string | null = null;
      if (raw.state === "guardado") {
        const path = pend.get(lessonId);
        pending = !path ? "missing" : path === raw.storage_path ? "yes" : "changed";
        if (pending === "yes") pendingUrl = await signedProtectedAudioUrl(path as string);
      }
      items.push({ ...raw, lesson_id: lessonId, currentUrl: live.get(lessonId) ?? null, pending, pendingUrl });
    }
    pages.push({
      pageId: Number(r.page_id),
      title: page?.title ?? `#${r.page_id}`,
      slug: page?.slug ?? "",
      pageStatus: page?.status ?? "",
      status: r.status as AcPageRow["status"],
      items,
    });
  }
  return <AudiocardsDetailClient imp={imp} pages={pages} />;
}
