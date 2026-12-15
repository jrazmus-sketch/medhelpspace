import { requireContentAdminPage } from "@/lib/clinact/admin-gate";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  PAGE_SIZE,
  filterRows,
  parseFilters,
  summarize,
  toRowView,
  topicIndicationsFrom,
  type VinculoFilters,
} from "@/lib/vinculos-materiais";
import {
  loadCheckRows,
  loadHistory,
  loadIndications,
  loadPublishedPageIds,
  loadSpecialtiesAndTopics,
  materialTitles,
  topicLabels,
} from "@/lib/vinculos-materiais-server";
import { VinculosClient } from "./vinculos-client";

export const metadata = { title: "Conferência dos vínculos dos materiais" };
export const dynamic = "force-dynamic";

// Conferência dos vínculos dos materiais (Karina 2026-12-14, section 6): a permanent, live check — recomputed on
// every visit by the view material_link_check — of the links between the published study materials and the Meu Plano
// topics, in both directions. It only warns: nothing is ever linked automatically, and a missing link never blocks a
// publication. The edits (link, move, remove, exceptions) are the actions of actions/vinculos-materiais.ts.
// Content administrators only (super_admin, content_admin): anyone else is sent to /admin.
export default async function VinculosPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireContentAdminPage();
  const parsed = parseFilters(await searchParams);
  const admin = createAdminClient();

  const [{ rows, error }, { specialties, topics }] = await Promise.all([loadCheckRows(admin), loadSpecialtiesAndTopics(admin)]);

  // A topic in the URL names its own specialty (the topic select is scoped by it).
  const topicSpecialty = parsed.tema != null ? topics.find((t) => t.id === parsed.tema)?.specialtyId : undefined;
  const filters: VinculoFilters = { ...parsed, especialidade: parsed.especialidade ?? topicSpecialty ?? null };

  const importPages = filters.importacao != null ? new Set(await loadPublishedPageIds(admin, filters.importacao)) : null;
  const summary = summarize(rows);
  const matching = filterRows(rows, filters, importPages);

  const pageCount = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const pg = Math.min(filters.pg, pageCount);
  const slice = matching.slice((pg - 1) * PAGE_SIZE, pg * PAGE_SIZE);

  const ctx = {
    specialtySlugById: new Map(specialties.map((s) => [s.id, s.slug])),
    groupTitleById: new Map(rows.filter((r) => r.direction === "material" && r.resource_type === "flashcards" && r.material_id != null).map((r) => [r.material_id as number, r.title ?? ""])),
  };

  const titles = materialTitles(rows);
  const [history, indications] = await Promise.all([
    loadHistory(admin, { target: filters.historico, materialTitles: titles, topicLabels: topicLabels(topics, specialties) }),
    loadIndications(admin, rows),
  ]);

  return (
    <VinculosClient
      unavailable={error}
      summary={summary}
      filters={{ ...filters, pg }}
      rows={slice.map((r) => toRowView(r, ctx))}
      total={matching.length}
      pageCount={pageCount}
      specialties={specialties.map((s) => ({ id: s.id, name: s.name }))}
      topics={topics}
      history={history}
      topicIndications={topicIndicationsFrom(rows, indications.topics)}
      questionIndications={indications.questions}
      historyTitle={filters.historico ? (titles.get(`${filters.historico.resourceType}:${filters.historico.materialId}`) ?? `#${filters.historico.materialId}`) : null}
    />
  );
}
