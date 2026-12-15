import { notFound } from "next/navigation";
import { requireContentAdminPage } from "@/lib/clinact/admin-gate";
import { createAdminClient } from "@/lib/supabase/admin";
import { ImportDetailClient, type ImportPageRow } from "./import-detail-client";
import { RevertSection } from "./revert-section";
import { loadRevertRows } from "@/lib/import/reversao-server";
import { revertGroups } from "@/lib/import/reversao";
import { themeTitle } from "@/lib/memorecards-shared";
import { MemorecardsImportSummary } from "./memorecards-summary";
import { isLessonResource } from "@/lib/import/licoes/recursos"; // I2 + I3
import { LicoesDetalhe } from "./licoes-detalhe";
import { loadLessonImportPages } from "./licoes-detalhe-dados";
import { FlashcardsDetail } from "./detalhe-flashcards";
import { AudiocardsDetail } from "./detalhe-audiocards";
import { VinculosImportacao } from "./vinculos-importacao"; // links with Meu Plano (Karina 2026-12-14)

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
    .select("id, resource, created_at, file_name, file_sha256, mode, status, totals, template_version, closed_at")
    .eq("id", importId)
    .maybeSingle();
  if (!imp) notFound();

  // I6: a MemoreCards import — its drafts are in each theme's own editor (memorecard_drafts)
  if (imp.resource === "memorecards") {
    const totals = (imp.totals ?? {}) as { ignorados?: number; rascunhos?: { topic_id: number; folder: string; kept: number; added: number; removed: number }[] };
    const list = totals.rascunhos ?? [];
    const ids = list.map((r) => Number(r.topic_id));
    const [{ data: pages }, { data: drafts }] = await Promise.all([
      admin.from("pages").select("id, title").in("id", ids.length ? ids : [0]),
      admin.from("memorecard_drafts").select("topic_page_id").in("topic_page_id", ids.length ? ids : [0]),
    ]);
    const titles = new Map((pages ?? []).map((p) => [Number(p.id), themeTitle(p.title as string)]));
    const open = new Set((drafts ?? []).map((d) => Number(d.topic_page_id)));
    return (
      <div className="mx-auto max-w-5xl">
        <MemorecardsImportSummary
          imp={{ id: Number(imp.id), createdAt: imp.created_at as string, fileName: imp.file_name as string, skipped: Number(totals.ignorados) || 0 }}
          themes={list.map((r) => ({
            topicId: Number(r.topic_id),
            title: titles.get(Number(r.topic_id)) ?? r.folder,
            folder: r.folder,
            kept: r.kept,
            added: r.added,
            removed: r.removed,
            hasDraft: open.has(Number(r.topic_id)),
          }))}
        />
      </div>
    );
  }
  // I2 + I3: the lesson resources (Resumos, Revalida Up, Fórmula MedHelp, 60D text pages, MedVoice)
  if (isLessonResource(imp.resource)) {
    // I7: the same whole-import revert as the questions (each page back to its version before the import, as a draft)
    const lessonRevert = await loadRevertRows(admin, importId);
    const lessonGroups = revertGroups(lessonRevert);
    const lessonGroupOf = new Map(lessonGroups.flatMap((g) => g.map((p) => [p, g] as const)));
    return (
      <div className="space-y-6">
      <LicoesDetalhe
        imp={{
          id: Number(imp.id),
          createdAt: imp.created_at as string,
          fileName: imp.file_name as string,
          resource: imp.resource,
          mode: imp.mode as "individual" | "lote",
          status: imp.status as string,
          totals: (imp.totals ?? {}) as Record<string, number>,
          templateVersion: (imp.template_version as number | null) ?? null,
        }}
        pages={await loadLessonImportPages(admin, importId)}
      />
      <div className="mx-auto max-w-5xl">
        <RevertSection
          importId={importId}
          rows={lessonRevert.map((r) => ({ pageId: r.pageId, title: r.title, state: r.state, version: r.version, keyChanges: r.keyChanges, group: lessonGroupOf.get(r.pageId) ?? [r.pageId] }))}
        />
      </div>
      <div className="mx-auto max-w-5xl">
        <VinculosImportacao importId={importId} resource={String(imp.resource)} />
      </div>
      </div>
    );
  }
  const { data: rows } = await admin
    .from("content_import_pages")
.select("page_id, draft_created_at, draft_revision, status, published_version, items, page:pages(title, slug, status, content_module_id)")
    .eq("import_id", importId)
    .order("page_id");

  const resource = String((imp as { resource?: string }).resource ?? "questoes_oficiais");
  if (resource === "flashcards") {
    // I7: each deck the import published goes back, as a draft, to its version before the import
    const deckRevert = await loadRevertRows(admin, importId);
    return (
      <div className="space-y-6">
        <FlashcardsDetail
          imp={{ id: Number(imp.id), createdAt: imp.created_at as string, fileName: imp.file_name as string, mode: imp.mode as "individual" | "lote", status: imp.status as string, totals: (imp.totals ?? {}) as Record<string, number>, templateVersion: (imp.template_version as number | null) ?? null }}
          rows={(rows ?? []) as unknown as Parameters<typeof FlashcardsDetail>[0]["rows"]}
        />
        <div className="mx-auto max-w-5xl">
          <RevertSection
            importId={importId}
            rows={deckRevert.map((r) => ({ pageId: r.pageId, title: r.title, state: r.state, version: r.version, keyChanges: 0, group: [r.pageId] }))}
          />
        </div>
        <div className="mx-auto max-w-5xl">
          <VinculosImportacao importId={importId} resource={resource} />
        </div>
      </div>
    );
  }
  if (resource === "audiocards") {
    return (
      <div className="space-y-6">
        <AudiocardsDetail
          imp={{ id: Number(imp.id), createdAt: imp.created_at as string, fileName: imp.file_name as string, mode: imp.mode as "individual" | "lote", status: imp.status as string, totals: (imp.totals ?? {}) as Record<string, number>, templateVersion: (imp.template_version as number | null) ?? null }}
          rows={(rows ?? []) as unknown as Parameters<typeof AudiocardsDetail>[0]["rows"]}
        />
        <div className="mx-auto max-w-5xl">
          <VinculosImportacao importId={importId} resource={resource} />
        </div>
      </div>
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

  // I7: reverting the whole import (pages it published, unchanged since)
  const revertRows = await loadRevertRows(admin, importId);
  const groups = revertGroups(revertRows);
  const groupOf = new Map(groups.flatMap((g) => g.map((p) => [p, g] as const)));

  return (
    <div className="mx-auto max-w-5xl space-y-6">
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
    <RevertSection
      importId={importId}
      rows={revertRows.map((r) => ({ pageId: r.pageId, title: r.title, state: r.state, version: r.version, keyChanges: r.keyChanges, group: groupOf.get(r.pageId) ?? [r.pageId] }))}
    />
    </div>
  );
}
