// Conferência dos vínculos dos materiais (Karina 2026-12-14, section 6): the pure part — the vocabulary of the
// database view `material_link_check`, the filters of /admin/vinculos, the summary and the row shown to the admin.
// Client-safe: no server imports. The reads are in lib/vinculos-materiais-server.ts, the writes in
// actions/vinculos-materiais.ts (which only calls the database functions of schema-patch-conferencia-vinculos).
//
// Nothing here ever chooses a topic: a link is created only for the topic a person picks, never from a name.

export const RESOURCES = ["resumo", "revalida_up", "flashcards", "audiocard", "medvoice"] as const;
export type Resource = (typeof RESOURCES)[number];

/** The four resources a topic_content row can carry. AudioCards have no link of their own: they follow their Flashcards group. */
export const LINK_RESOURCES = ["resumo", "revalida_up", "flashcards", "medvoice"] as const;
export type LinkResource = (typeof LINK_RESOURCES)[number];

export const STATUSES = [
  "vinculado",
  "aguardando_vinculacao",
  "sem_tema",
  "aguardando_decisao",
  "excecao_intencional",
  "vinculo_inconsistente",
] as const;
export type Status = (typeof STATUSES)[number];

/** The three situations an exception can have (table material_link_exceptions). */
export const EXCEPTION_STATUSES = ["sem_tema", "aguardando_decisao", "excecao_intencional"] as const;
export type ExceptionStatus = (typeof EXCEPTION_STATUSES)[number];

export const ISSUES = ["material_nao_identificado", "material_inexistente", "pagina_divergente", "material_nao_publicado"] as const;
export type Issue = (typeof ISSUES)[number];

/** Technical pending items: someone has to link the material or fix the link. The other situations are decisions. */
export const TECHNICAL_STATUSES: readonly Status[] = ["aguardando_vinculacao", "vinculo_inconsistente"];
export const DECISION_STATUSES: readonly Status[] = ["sem_tema", "aguardando_decisao"];

/** Messages the database functions raise (RAISE EXCEPTION '<CODE>'). Each has a text in both admin locales. */
export const RPC_ERROR_CODES = [
  "TIPO_INVALIDO",
  "MATERIAL_NAO_PUBLICADO",
  "TEMA_INEXISTENTE",
  "VINCULO_EXISTENTE",
  "VINCULO_INEXISTENTE",
  "MESMO_TEMA",
  "MOTIVO_OBRIGATORIO",
  "JUSTIFICATIVA_OBRIGATORIA",
  "SITUACAO_INVALIDA",
  "EXCECAO_INEXISTENTE",
  "INDICACAO_FORA_DO_TEMA",
  "QUESTAO_INEXISTENTE",
  "INDICACAO_INEXISTENTE",
] as const;
export type RpcErrorCode = (typeof RPC_ERROR_CODES)[number];

/** What an action returns when it fails: a database code, or one of the three of the action itself. */
export type VinculoErrorKey = RpcErrorCode | "forbidden" | "invalid" | "failed";

/** The database code inside whatever an error carries ("TEMA_INEXISTENTE" or a message containing it), else null. */
export function rpcErrorCode(error: unknown): RpcErrorCode | null {
  const text = typeof error === "string" ? error : error && typeof error === "object" && "message" in error ? String((error as { message: unknown }).message) : "";
  return RPC_ERROR_CODES.find((c) => text.includes(c)) ?? null;
}

export type CheckTopic = { link_id: number; topic_id: number; topic: string; specialty: string; specialty_id: number };
export type CheckException = { status: ExceptionStatus; justification: string; updated_at: string | null; updated_by: string | null };

/** One row of the view material_link_check, numbers normalised. */
export type CheckRow = {
  direction: "material" | "vinculo";
  resource_type: Resource;
  material_id: number | null;
  title: string | null;
  container: string | null;
  slug: string | null;
  specialty_id: number | null;
  specialty: string | null;
  group_id: number | null;
  status: Status;
  topics: CheckTopic[];
  exception: CheckException | null;
  link_id: number | null;
  issue: Issue | null;
  page_id: number | null;
};

const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null);

/** A raw row (PostgREST JSON) → CheckRow; null when it is not a row of the vocabulary above. */
export function toCheckRow(raw: Record<string, unknown>): CheckRow | null {
  const resource = oneOf(RESOURCES, raw.resource_type);
  const status = oneOf(STATUSES, raw.status);
  const direction = raw.direction === "material" || raw.direction === "vinculo" ? raw.direction : null;
  if (!resource || !status || !direction) return null;
  const topics: CheckTopic[] = (Array.isArray(raw.topics) ? raw.topics : []).flatMap((t) => {
    const x = t as Record<string, unknown>;
    const linkId = num(x.link_id);
    const topicId = num(x.topic_id);
    if (linkId == null || topicId == null) return [];
    return [{ link_id: linkId, topic_id: topicId, topic: String(x.topic ?? ""), specialty: String(x.specialty ?? ""), specialty_id: num(x.specialty_id) ?? 0 }];
  });
  const ex = raw.exception as Record<string, unknown> | null | undefined;
  const exStatus = oneOf(EXCEPTION_STATUSES, ex?.status);
  return {
    direction,
    resource_type: resource,
    material_id: num(raw.material_id),
    title: (raw.title as string | null) ?? null,
    container: (raw.container as string | null) ?? null,
    slug: (raw.slug as string | null) ?? null,
    specialty_id: num(raw.specialty_id),
    specialty: (raw.specialty as string | null) ?? null,
    group_id: num(raw.group_id),
    status,
    topics,
    exception: ex && exStatus ? { status: exStatus, justification: String(ex.justification ?? ""), updated_at: (ex.updated_at as string | null) ?? null, updated_by: (ex.updated_by as string | null) ?? null } : null,
    link_id: num(raw.link_id),
    issue: oneOf(ISSUES, raw.issue),
    page_id: num(raw.page_id),
  };
}

// ── Summary ──────────────────────────────────────────────────────────────────────────────────────────────────

export type ResourceSummary = {
  published: number;
  vinculado: number;
  aguardando_vinculacao: number;
  sem_tema: number;
  aguardando_decisao: number;
  excecao_intencional: number;
  /** Links whose material is no longer published, no longer exists or no longer matches (direction 'vinculo'). */
  inconsistent: number;
};

export const emptySummary = (): ResourceSummary => ({
  published: 0, vinculado: 0, aguardando_vinculacao: 0, sem_tema: 0, aguardando_decisao: 0, excecao_intencional: 0, inconsistent: 0,
});

export type Summary = Record<Resource, ResourceSummary>;

/** Totals per resource: every published material counted once under its status; inconsistent links counted apart. */
export function summarize(rows: readonly CheckRow[]): Summary {
  const out = Object.fromEntries(RESOURCES.map((r) => [r, emptySummary()])) as Summary;
  for (const row of rows) {
    const s = out[row.resource_type];
    if (row.direction === "vinculo") {
      s.inconsistent += 1;
      continue;
    }
    s.published += 1;
    if (row.status !== "vinculo_inconsistente") s[row.status] += 1;
  }
  return out;
}

/** Sum over the five resources. */
export function totalOf(summary: Summary): ResourceSummary {
  const t = emptySummary();
  for (const r of RESOURCES) for (const k of Object.keys(t) as (keyof ResourceSummary)[]) t[k] += summary[r][k];
  return t;
}

/** Items someone has to act on (the number the dashboard tile counts). */
export const technicalPendingCount = (s: ResourceSummary): number => s.aguardando_vinculacao + s.inconsistent;

// ── Filters ──────────────────────────────────────────────────────────────────────────────────────────────────

export const PAGE_SIZE = 50;

export type SituacaoFiltro = "nao_vinculados" | "todos" | Status;
const SITUACOES: readonly SituacaoFiltro[] = ["nao_vinculados", "todos", ...STATUSES];

export type HistoryTarget = { resourceType: LinkResource; materialId: number };

export type VinculoFilters = {
  recurso: Resource | null;
  especialidade: number | null;
  tema: number | null;
  situacao: SituacaoFiltro;
  /** Import number: only the materials on the pages that import published. */
  importacao: number | null;
  /** 1-based page of the list. */
  pg: number;
  /** Show the history of one material only. */
  historico: HistoryTarget | null;
};

type Params = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
const posInt = (v: string | undefined): number | null => (v && /^\d{1,15}$/.test(v) && Number(v) > 0 ? Number(v) : null);

/** The situation shown when the URL names none: what needs attention — or everything when a topic is chosen. */
export const defaultSituacao = (tema: number | null): SituacaoFiltro => (tema != null ? "todos" : "nao_vinculados");

/** The URL's search parameters → filters. Anything unknown falls back to the default (the page never fails on a URL). */
export function parseFilters(sp: Params): VinculoFilters {
  const tema = posInt(first(sp.tema));
  const sit = first(sp.situacao);
  const hist = /^(resumo|revalida_up|flashcards|medvoice):(\d{1,15})$/.exec(first(sp.historico) ?? "");
  return {
    recurso: oneOf(RESOURCES, first(sp.recurso)),
    especialidade: posInt(first(sp.especialidade)),
    tema,
    situacao: (SITUACOES as readonly string[]).includes(sit ?? "") ? (sit as SituacaoFiltro) : defaultSituacao(tema),
    importacao: posInt(first(sp.importacao)),
    pg: posInt(first(sp.pg)) ?? 1,
    historico: hist ? { resourceType: hist[1] as LinkResource, materialId: Number(hist[2]) } : null,
  };
}

/** The query string ("?a=b", or "" when everything is default) of `filters` with `changes` applied. */
export function buildQuery(filters: VinculoFilters, changes: Partial<VinculoFilters> = {}): string {
  const f = { ...filters, ...changes };
  const q = new URLSearchParams();
  if (f.recurso) q.set("recurso", f.recurso);
  if (f.especialidade != null) q.set("especialidade", String(f.especialidade));
  if (f.tema != null) q.set("tema", String(f.tema));
  if (f.situacao !== defaultSituacao(f.tema)) q.set("situacao", f.situacao);
  if (f.importacao != null) q.set("importacao", String(f.importacao));
  if (f.pg > 1) q.set("pg", String(f.pg));
  if (f.historico) q.set("historico", `${f.historico.resourceType}:${f.historico.materialId}`);
  const s = q.toString();
  return s ? `?${s}` : "";
}

const STATUS_RANK: Record<Status, number> = {
  aguardando_vinculacao: 0,
  vinculo_inconsistente: 1,
  sem_tema: 2,
  aguardando_decisao: 3,
  excecao_intencional: 4,
  vinculado: 5,
};
const COLLATOR = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });

/**
 * The rows the filters keep, technical pending items first, then by specialty, container and title.
 * Filtering by topic keeps the materials linked to it; with a topic chosen the specialty only scopes the topic list.
 */
export function filterRows(rows: readonly CheckRow[], f: VinculoFilters, importPages: ReadonlySet<number> | null): CheckRow[] {
  return rows
    .filter((r) => {
      if (f.recurso && r.resource_type !== f.recurso) return false;
      if (f.tema != null) {
        if (!r.topics.some((t) => t.topic_id === f.tema)) return false;
      } else if (f.especialidade != null && r.specialty_id !== f.especialidade) return false;
      if (f.situacao === "nao_vinculados" ? r.status === "vinculado" : f.situacao !== "todos" && r.status !== f.situacao) return false;
      if (importPages && (r.page_id == null || !importPages.has(r.page_id))) return false;
      return true;
    })
    .sort(
      (a, b) =>
        STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
        COLLATOR.compare(a.specialty ?? "", b.specialty ?? "") ||
        COLLATOR.compare(a.container ?? "", b.container ?? "") ||
        COLLATOR.compare(a.title ?? "", b.title ?? ""),
    );
}

// ── The row shown to the admin ───────────────────────────────────────────────────────────────────────────────

/** The thing an action works on: AudioCards act on their Flashcards group; null when there is nothing to act on. */
export type ActionTarget = { resourceType: LinkResource; materialId: number };

export type RowTopic = { linkId: number; topicId: number; label: string };

export type VinculoRowView = {
  key: string;
  direction: "material" | "vinculo";
  resourceType: Resource;
  materialId: number | null;
  title: string;
  container: string | null;
  specialtyId: number | null;
  specialty: string | null;
  status: Status;
  topics: RowTopic[];
  exception: { status: ExceptionStatus; justification: string } | null;
  issue: Issue | null;
  /** For an inconsistent link: the link itself. */
  linkId: number | null;
  target: ActionTarget | null;
  /** AudioCard rows: the title of the Flashcards group the actions work on. */
  groupTitle: string | null;
  siteHref: string | null;
  adminHref: string | null;
};

export const topicLabel = (specialty: string, topic: string): string => `${specialty} › ${topic}`;

/** The member-site address of a material (the same /app/<specialty>/<slug> the page editor uses), with the deep link
 *  to the group (?grupo=) or the lesson (?s=) where the material is one. */
export function siteHrefOf(row: CheckRow, specialtySlug: string | null): string | null {
  if (row.direction !== "material" || !row.slug || !specialtySlug || row.material_id == null) return null;
  const base = `/app/${specialtySlug}/${row.slug}`;
  if (row.resource_type === "flashcards") return `${base}?grupo=${row.material_id}`;
  if (row.resource_type === "medvoice" || row.resource_type === "audiocard") return `${base}?s=${row.material_id}`;
  return base;
}

export function targetOf(row: CheckRow): ActionTarget | null {
  if (row.direction === "vinculo") return row.resource_type === "audiocard" || row.material_id == null ? null : { resourceType: row.resource_type, materialId: row.material_id };
  if (row.resource_type === "audiocard") return row.group_id == null ? null : { resourceType: "flashcards", materialId: row.group_id };
  return row.material_id == null ? null : { resourceType: row.resource_type, materialId: row.material_id };
}

export type RowContext = {
  specialtySlugById: ReadonlyMap<number, string>;
  /** Flashcards group id → its title (to say which group an AudioCard follows). */
  groupTitleById: ReadonlyMap<number, string>;
};

export function toRowView(row: CheckRow, ctx: RowContext): VinculoRowView {
  const target = targetOf(row);
  return {
    key: `${row.direction}:${row.resource_type}:${row.material_id ?? "x"}:${row.link_id ?? ""}`,
    direction: row.direction,
    resourceType: row.resource_type,
    materialId: row.material_id,
    title: row.title ?? (row.material_id != null ? `#${row.material_id}` : "—"),
    container: row.container,
    specialtyId: row.specialty_id,
    specialty: row.specialty,
    status: row.status,
    topics: row.topics.map((t) => ({ linkId: t.link_id, topicId: t.topic_id, label: topicLabel(t.specialty, t.topic) })),
    exception: row.exception ? { status: row.exception.status, justification: row.exception.justification } : null,
    issue: row.issue,
    linkId: row.link_id,
    target,
    groupTitle: row.resource_type === "audiocard" && row.group_id != null ? (ctx.groupTitleById.get(row.group_id) ?? `#${row.group_id}`) : null,
    // an inconsistent link carries the topic's specialty, not the material's: no site address for it
    siteHref: siteHrefOf(row, row.specialty_id != null ? (ctx.specialtySlugById.get(row.specialty_id) ?? null) : null),
    adminHref: row.page_id != null ? `/admin/pages/${row.page_id}/edit` : null,
  };
}

/** pt-BR alphabetical order of two names (accents and capitals ignored). */
export const compareNames = (a: string, b: string): number => COLLATOR.compare(a, b);

// ── History (read in lib/vinculos-materiais-server.ts, shown by the page) ───────────────────────────────────────

export const HISTORY_LIMIT = 100;

export type HistoryEntry = {
  id: number;
  at: string;
  actorName: string | null;
  source: string;
  action: string;
  resourceType: string;
  materialId: number | null;
  materialTitle: string | null;
  topicLabel: string | null;
  /** A topic change: the topic before and after. */
  fromTopicLabel: string | null;
  reason: string | null;
  /** An exception's situation and justification (before / after). */
  exceptionBefore: { status: string; justification: string } | null;
  exceptionAfter: { status: string; justification: string } | null;
  /** The material, to filter the history by it. */
  target: HistoryTarget | null;
};

// ── Input checks shared by the actions ───────────────────────────────────────────────────────────────────────

export const MAX_TEXT = 2000;
export const isId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
export const isLinkResource = (v: unknown): v is LinkResource => typeof v === "string" && (LINK_RESOURCES as readonly string[]).includes(v);
export const isExceptionStatus = (v: unknown): v is ExceptionStatus => typeof v === "string" && (EXCEPTION_STATUSES as readonly string[]).includes(v);
/** A reason or justification: text, trimmed, at most MAX_TEXT characters. `null` when it is not text or too long. */
export function cleanText(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s.length <= MAX_TEXT ? s : null;
}

// ── Material indicated in Revisão (Karina 2026-12-15, 1a27746febf5f7fa) ─────────────────────────────────────────
// "A seleção do material apresentado na Revisão deve respeitar a pertinência pedagógica, e não simplesmente a ordem
// de vinculação dos Resumos." Per topic (one of its own Resumos) and per exam question (any published Resumo).

export const INDICATION_SCOPES = ["tema", "questao"] as const;
export type IndicationScope = (typeof INDICATION_SCOPES)[number];
export const isIndicationScope = (v: unknown): v is IndicationScope => typeof v === "string" && (INDICATION_SCOPES as readonly string[]).includes(v);

export type ResumoOption = { pageId: number; title: string };
/** A topic with more than one published Resumo: the Resumos (in link order) and the one indicated in Revisão. */
export type TopicIndication = {
  topicId: number;
  label: string;
  resumos: ResumoOption[];
  indicated: { pageId: number; justification: string } | null;
};
/** An exam question whose Revisão indicates a Resumo of its own choosing. */
export type QuestionIndication = { examQuestionId: number; label: string; pageId: number; pageTitle: string; justification: string; ok: boolean };

/**
 * The topics with more than one published Resumo linked, from the check rows (each Resumo row lists its topics in link
 * order), joined to the indications. Sorted by label.
 */
export function topicIndicationsFrom(
  rows: readonly CheckRow[],
  indications: readonly { topicId: number; pageId: number; justification: string }[],
): TopicIndication[] {
  const byTopic = new Map<number, { label: string; resumos: (ResumoOption & { linkId: number })[] }>();
  for (const r of rows) {
    if (r.direction !== "material" || r.resource_type !== "resumo" || r.material_id == null) continue;
    for (const t of r.topics) {
      const cur = byTopic.get(t.topic_id) ?? { label: topicLabel(t.specialty, t.topic), resumos: [] };
      cur.resumos.push({ pageId: r.material_id, title: r.title ?? `#${r.material_id}`, linkId: t.link_id });
      byTopic.set(t.topic_id, cur);
    }
  }
  const ind = new Map(indications.map((i) => [i.topicId, i]));
  const out: TopicIndication[] = [];
  for (const [topicId, v] of byTopic) {
    if (v.resumos.length < 2) continue;
    const resumos = v.resumos.sort((a, b) => a.linkId - b.linkId).map(({ pageId, title }) => ({ pageId, title }));
    const i = ind.get(topicId);
    out.push({ topicId, label: v.label, resumos, indicated: i ? { pageId: i.pageId, justification: i.justification } : null });
  }
  return out.sort((a, b) => compareNames(a.label, b.label));
}

/** A topic indication is pending when the topic has more than one Resumo and none is indicated (or the indicated one is no longer among them). */
export const indicationPending = (t: TopicIndication): boolean =>
  !t.indicated || !t.resumos.some((r) => r.pageId === t.indicated!.pageId);
