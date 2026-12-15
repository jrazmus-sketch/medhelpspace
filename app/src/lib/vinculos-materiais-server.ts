import "server-only";

// Conferência dos vínculos dos materiais — the READS of /admin/vinculos and of the import detail (service role: the
// view, the exception table and the history are not readable by anyone else). Called only after the page checked the
// role. Never writes; the writes are actions/vinculos-materiais.ts.

import type { createAdminClient } from "@/lib/supabase/admin";
import {
  HISTORY_LIMIT,
  compareNames,
  toCheckRow,
  topicLabel,
  type CheckRow,
  type HistoryEntry,
  type HistoryTarget,
  type LinkResource,
  type Resource,
  type Status,
  type QuestionIndication,
} from "@/lib/vinculos-materiais";

type Admin = ReturnType<typeof createAdminClient>;

const PAGE = 1000; // PostgREST's row cap

/** Every row of material_link_check (paginated past the 1000-row cap). `error` is true when the view cannot be read. */
export async function loadCheckRows(admin: Admin): Promise<{ rows: CheckRow[]; error: boolean }> {
  const rows: CheckRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("material_link_check")
      .select("direction, resource_type, material_id, title, container, slug, specialty_id, specialty, group_id, status, topics, exception, link_id, issue, page_id")
      .order("direction")
      .order("resource_type")
      .order("material_id")
      .order("link_id")
      .range(from, from + PAGE - 1);
    if (error) return { rows: [], error: true };
    for (const raw of data ?? []) {
      const row = toCheckRow(raw as Record<string, unknown>);
      if (row) rows.push(row);
    }
    if (!data || data.length < PAGE) break;
  }
  return { rows, error: false };
}

export type SpecialtyRow = { id: number; name: string; slug: string };
export type TopicRow = { id: number; name: string; specialtyId: number };

/** The specialties and the topics, alphabetical (the lists the filters and the dialogs offer). */
export async function loadSpecialtiesAndTopics(admin: Admin): Promise<{ specialties: SpecialtyRow[]; topics: TopicRow[] }> {
  const [sp, tp] = await Promise.all([
    admin.from("specialties").select("id, name, slug").order("display_order"),
    admin.from("topics").select("id, name, specialty_id").order("id").range(0, 4999),
  ]);
  const specialties: SpecialtyRow[] = (sp.data ?? []).map((s) => ({ id: Number(s.id), name: String(s.name), slug: String(s.slug) }));
  const topics: TopicRow[] = (tp.data ?? [])
    .map((t) => ({ id: Number(t.id), name: String(t.name), specialtyId: Number(t.specialty_id) }))
    .sort((a, b) => compareNames(a.name, b.name));
  return { specialties, topics };
}

/** The pages an import published (content_import_pages.status = 'publicada'). */
export async function loadPublishedPageIds(admin: Admin, importId: number): Promise<number[]> {
  const { data } = await admin.from("content_import_pages").select("page_id").eq("import_id", importId).eq("status", "publicada");
  return (data ?? []).map((r) => Number(r.page_id));
}

type JsonObj = Record<string, unknown> | null;
const exceptionOf = (j: JsonObj): { status: string; justification: string } | null =>
  j && typeof j.status === "string" ? { status: j.status, justification: String(j.justification ?? "") } : null;

/** The latest HISTORY_LIMIT entries (optionally of one material only), with the people's and topics' names. */
export async function loadHistory(
  admin: Admin,
  opts: { target: HistoryTarget | null; materialTitles: ReadonlyMap<string, string>; topicLabels: ReadonlyMap<number, string> },
): Promise<HistoryEntry[]> {
  let q = admin
    .from("material_link_history")
    .select("id, at, actor, source, action, resource_type, material_id, topic_id, link_id, reason, before, after")
    .order("at", { ascending: false })
    .order("id", { ascending: false })
    .limit(HISTORY_LIMIT);
  if (opts.target) q = q.eq("resource_type", opts.target.resourceType).eq("material_id", opts.target.materialId);
  const { data } = await q;
  const rows = data ?? [];

  const actorIds = [...new Set(rows.map((r) => r.actor as string | null).filter((a): a is string => !!a))];
  const names = new Map<string, string>();
  if (actorIds.length) {
    const { data: ps } = await admin.from("profiles").select("id, display_name").in("id", actorIds);
    for (const p of ps ?? []) if (p.display_name) names.set(String(p.id), String(p.display_name));
  }

  return rows.map((r) => {
    const before = (r.before ?? null) as JsonObj;
    const after = (r.after ?? null) as JsonObj;
    const resourceType = String(r.resource_type);
    const materialId = r.material_id != null ? Number(r.material_id) : null;
    const topicId = r.topic_id != null ? Number(r.topic_id) : null;
    const fromTopicId = before && before.topic_id != null ? Number(before.topic_id) : null;
    const labelOf = (id: number | null) => (id == null ? null : (opts.topicLabels.get(id) ?? `#${id}`));
    const isLinkResource = ["resumo", "revalida_up", "flashcards", "medvoice"].includes(resourceType);
    return {
      id: Number(r.id),
      at: String(r.at),
      actorName: r.actor ? (names.get(String(r.actor)) ?? null) : null,
      source: String(r.source),
      action: String(r.action),
      resourceType,
      materialId,
      materialTitle: materialId != null ? (opts.materialTitles.get(`${resourceType}:${materialId}`) ?? null) : null,
      topicLabel: labelOf(topicId),
      fromTopicLabel: r.action === "vinculo_alterado" && fromTopicId != null && fromTopicId !== topicId ? labelOf(fromTopicId) : null,
      reason: (r.reason as string | null) ?? null,
      exceptionBefore: exceptionOf(before),
      exceptionAfter: exceptionOf(after),
      target: isLinkResource && materialId != null ? { resourceType: resourceType as LinkResource, materialId } : null,
    };
  });
}

/** Topic id → "Specialty › Topic" (for the history). */
export function topicLabels(topics: readonly TopicRow[], specialties: readonly SpecialtyRow[]): Map<number, string> {
  const spec = new Map(specialties.map((s) => [s.id, s.name]));
  return new Map(topics.map((t) => [t.id, topicLabel(spec.get(t.specialtyId) ?? "?", t.name)]));
}

/** `${resource}:${material id}` → title, for the history. Flashcards are titled by their group. */
export function materialTitles(rows: readonly CheckRow[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of rows) {
    if (r.material_id == null || !r.title || r.resource_type === "audiocard") continue;
    const key = `${r.resource_type}:${r.material_id}`;
    if (!m.has(key)) m.set(key, r.container && r.resource_type !== "resumo" && r.resource_type !== "revalida_up" ? `${r.container} · ${r.title}` : r.title);
  }
  return m;
}

// ── The import detail ("Vínculos com o Meu Plano") ──────────────────────────────────────────────────────────────

/** The check's resource of each import resource that publishes study materials (others have no Meu Plano link). */
export const IMPORT_LINK_RESOURCES: Readonly<Record<string, Resource>> = {
  resumos: "resumo",
  revalida_up: "revalida_up",
  medvoice: "medvoice",
  flashcards: "flashcards",
  audiocards: "audiocard",
};

export type ImportLinkRow = { key: string; title: string; container: string | null; status: Status };
export type ImportLinkStatus = { resource: Resource; publishedPages: number; materials: number; pending: ImportLinkRow[] };

/**
 * The materials on the pages an import PUBLISHED (content_import_pages.status = 'publicada', matched on page_id) and
 * which of them are not linked. The publication is never held back by a missing link; this only lists them.
 */
export async function loadImportLinkStatus(admin: Admin, importId: number, importResource: string): Promise<ImportLinkStatus | null> {
  const resource = IMPORT_LINK_RESOURCES[importResource];
  if (!resource) return null;
  const pageIds = await loadPublishedPageIds(admin, importId);
  const found: CheckRow[] = [];
  for (let i = 0; i < pageIds.length; i += 100) {
    const { data } = await admin
      .from("material_link_check")
      .select("direction, resource_type, material_id, title, container, slug, specialty_id, specialty, group_id, status, topics, exception, link_id, issue, page_id")
      .eq("direction", "material")
      .eq("resource_type", resource)
      .in("page_id", pageIds.slice(i, i + 100));
    for (const raw of data ?? []) {
      const row = toCheckRow(raw as Record<string, unknown>);
      if (row) found.push(row);
    }
  }
  return {
    resource,
    publishedPages: pageIds.length,
    materials: found.length,
    pending: found
      .filter((r) => r.status !== "vinculado")
      .sort((a, b) => compareNames(`${a.container ?? ""} ${a.title ?? ""}`, `${b.container ?? ""} ${b.title ?? ""}`))
      .map((r) => ({ key: `${r.resource_type}:${r.material_id}`, title: r.title ?? `#${r.material_id}`, container: r.container, status: r.status })),
  };
}

/** The Revisão indications (Karina 2026-12-15): per topic (raw) and per exam question (with labels). */
export async function loadIndications(
  admin: Admin,
  rows: readonly CheckRow[],
): Promise<{ topics: { topicId: number; pageId: number; justification: string }[]; questions: QuestionIndication[] }> {
  const { data, error } = await admin
    .from("review_material_indications")
    .select("scope, topic_id, exam_question_id, page_id, justification")
    .order("id")
    .range(0, PAGE - 1);
  if (error) return { topics: [], questions: [] };
  const all = data ?? [];
  const topics = all
    .filter((r) => r.scope === "tema" && r.topic_id != null)
    .map((r) => ({ topicId: Number(r.topic_id), pageId: Number(r.page_id), justification: String(r.justification) }));
  const q = all.filter((r) => r.scope === "questao" && r.exam_question_id != null);
  const examIds = q.map((r) => Number(r.exam_question_id));
  const { data: exams } = examIds.length
    ? await admin.from("exam_questions").select("id, edition, number").in("id", examIds)
    : { data: [] as { id: number; edition: string; number: number }[] };
  const examLabel = new Map((exams ?? []).map((e) => [Number(e.id), `Revalida ${e.edition} · Q${e.number}`]));
  const resumoTitle = new Map(
    rows.filter((r) => r.direction === "material" && r.resource_type === "resumo" && r.material_id != null).map((r) => [r.material_id as number, r.title ?? ""]),
  );
  const questions: QuestionIndication[] = q.map((r) => {
    const pageId = Number(r.page_id);
    const examQuestionId = Number(r.exam_question_id);
    return {
      examQuestionId,
      label: examLabel.get(examQuestionId) ?? `#${examQuestionId}`,
      pageId,
      pageTitle: resumoTitle.get(pageId) ?? `#${pageId}`,
      justification: String(r.justification),
      ok: resumoTitle.has(pageId) && examLabel.has(examQuestionId),
    };
  });
  return { topics, questions };
}
