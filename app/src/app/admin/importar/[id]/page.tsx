import { notFound } from "next/navigation";
import { requireContentAdminPage } from "@/lib/clinact/admin-gate";
import { createAdminClient } from "@/lib/supabase/admin";
import { ImportDetailClient, type ImportPageRow } from "./import-detail-client";
import { FlashcardsDetail } from "./detalhe-flashcards";
import { AudiocardsDetail } from "./detalhe-audiocards";

export const metadata = { title: "Importação" };
export const dynamic = "force-dynamic";

// Importação I1 (Karina 2026-12-11): one import — its pages, their drafts, publication (one page, the selected ones
// or every validated one), cancel, and the per-question restore. The history is kept; nothing here is deleted.
export default async function ImportDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireContentAdminPage();
  const { id } = await params;
  const importId = Number(id);
  if (!Number.isInteger(importId)) notFound();
  const admin = createAdminClient();
  const { data: imp } = await admin
    .from("content_imports")
    .select("id, created_at, file_name, file_sha256, mode, status, totals, template_version, closed_at, resource")
    .eq("id", importId)
    .maybeSingle();
  if (!imp) notFound();
  const { data: rows } = await admin
    .from("content_import_pages")
.select("page_id, draft_created_at, draft_revision, status, published_version, items, page:pages(title, slug, status, content_module_id)")
    .eq("import_id", importId)
    .order("page_id");

  const resource = String((imp as { resource?: string }).resource ?? "questoes_oficiais");
  if (resource === "flashcards") {
    return (
      <FlashcardsDetail
        imp={{ id: Number(imp.id), createdAt: imp.created_at as string, fileName: imp.file_name as string, mode: imp.mode as "individual" | "lote", status: imp.status as string, totals: (imp.totals ?? {}) as Record<string, number>, templateVersion: (imp.template_version as number | null) ?? null }}
        rows={(rows ?? []) as unknown as Parameters<typeof FlashcardsDetail>[0]["rows"]}
      />
    );
  }
  if (resource === "audiocards") {
    return (
      <AudiocardsDetail
        imp={{ id: Number(imp.id), createdAt: imp.created_at as string, fileName: imp.file_name as string, mode: imp.mode as "individual" | "lote", status: imp.status as string, totals: (imp.totals ?? {}) as Record<string, number>, templateVersion: (imp.template_version as number | null) ?? null }}
        rows={(rows ?? []) as unknown as Parameters<typeof AudiocardsDetail>[0]["rows"]}
      />
    );
  }
  const isSim = resource === "pegada_inep" || resource === "mini_simulados" || resource === "simulados_100q";
  const pageRows: ImportPageRow[] = [];
  for (const r of rows ?? []) {
    const pageId = Number(r.page_id);
    const page = r.page as unknown as { title: string; slug: string; status: string; content_module_id: number | null } | null;
    let draft: ImportPageRow["draft"] = "none";
    let keyChanges = 0;
    if (r.status === "rascunho") {
      const { data: d } = await admin.from("content_drafts").select("created_at, revision").eq("page_id", pageId).maybeSingle();
      if (d && new Date(d.created_at as string).getTime() === new Date(r.draft_created_at as string).getTime()) {
        // the import's own revision (a "Retirar do rascunho" moves it); any other revision is an edit in the editor
        draft = Number(d.revision) !== Number(r.draft_revision) ? "edited" : "imported";
        const { data: kc } = await admin.rpc("content_draft_key_changes", { p_page_id: pageId });
        keyChanges = Array.isArray(kc) ? kc.length : 0;
      } else {
        draft = "gone";
      }
    }
    // A question the import ADDED gets its id at publication: found in that version as the question that was not in
    // the page before and carries the item's official header.
    let items = ((r.items ?? []) as ImportPageRow["items"]).map((i) => ({ ...i, question_id: i.question_id != null ? Number(i.question_id) : null }));
    if (r.status === "publicada" && r.published_version != null && items.some((i) => i.question_id == null)) {
      const { data: v } = await admin
        .from("content_versions")
        .select("before_snapshot, after_snapshot")
        .eq("page_id", pageId)
        .eq("version", r.published_version)
        .maybeSingle();
      type Snap = { questions?: { id: number | null; question: string }[] };
      const beforeIds = new Set(((v?.before_snapshot as Snap | undefined)?.questions ?? []).map((q) => q.id));
      const added = ((v?.after_snapshot as Snap | undefined)?.questions ?? []).filter((q) => !beforeIds.has(q.id));
      items = items.map((i) => {
        if (i.question_id != null) return i;
        // I4: a Simulados 100Q question has the header "Questão N" only
        const head = isSim
          ? new RegExp(`^<h3><strong>Questão 0*${i.number}</strong></h3>`)
          : new RegExp(`^<h3><strong>Questão 0*${i.number} · Revalida ${String(i.edition).replace(".", "\\.")}( · Anulada)?</strong></h3>`);
        const q = added.find((x) => head.test(x.question));
        return q?.id != null ? { ...i, question_id: Number(q.id) } : i;
      });
    }
    pageRows.push({
      pageId,
      title: page?.title ?? `#${pageId}`,
      slug: page?.slug ?? "",
      pageStatus: page?.status ?? "",
      status: r.status as ImportPageRow["status"],
      publishedVersion: r.published_version != null ? Number(r.published_version) : null,
      draft,
      keyChanges,
      in60d: page?.content_module_id != null,
      items,
    });
  }

  return (
    <ImportDetailClient
      imp={{
        id: Number(imp.id),
        createdAt: imp.created_at as string,
        fileName: imp.file_name as string,
        mode: imp.mode as "individual" | "lote",
        status: imp.status as string,
        totals: (imp.totals ?? {}) as Record<string, number>,
        templateVersion: (imp.template_version as number | null) ?? null,
        resource,
      }}
      pages={pageRows}
    />
  );
}
