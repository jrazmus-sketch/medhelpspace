// What a 60D-only student (access level 'medhelp_60d') may open — the PURE half of schema-patch-60d-etapa2-permissoes.sql.
// No imports on purpose: the browser (menus), the server gate, the tests and scripts/60d-etapa2-cenarios.js all load
// this very file, so the rule is written once on this side and the scenarios prove it equals the database's.
//
// Karina's scope (2026-12-08): Fórmula MedHelp, MemoreCards, the 7 Simulados 100Q, AudioCards (complementary, free use,
// not in the schedule, not in the spaced review), the 60D cronograma, Revisão restricted by ORIGIN, and Dicas.
// Nothing contracted only by the intensive is released before the opening, AudioCards included.
// The database function medhelp60_page_in_scope() is the authority; this mirror exists for the menus, the staff
// "ver como aluno do MedHelp 60D" preview and the parity test.

/** What the viewer may open: the whole platform, only the MedHelp 60D scope, or nothing (no valid enrollment). */
export type AccessScope = "full" | "medhelp60" | "none";

/** The MedHelp 60D module (pages.content_module_id) — slug 'medhelp-60d'. */
export const MEDHELP_60D_MODULE_ID = 1;
/** The AudioCards track is told apart by its SLUG, never by an id. */
export const AUDIOCARDS_TRACK_SLUG = "audiocards";

export type ScopePage = {
  status: string | null;
  content_module_id: number | null;
  /** The slug of the page's track (tracks.slug), or null when the page has none. */
  track_slug: string | null;
};

/**
 * Is this page inside a 60D-only student's scope? Published pages of the MedHelp 60D module, and published AudioCards
 * pages. Anything else — Questões, Resumos, Revalida Up pages, Flashcards, MedVoice, ClinAct — is out. Mirrors
 * medhelp60_page_in_scope().
 */
export function isMedhelp60ScopePage(p: ScopePage | null | undefined): boolean {
  if (!p || p.status !== "publish") return false;
  return p.content_module_id === MEDHELP_60D_MODULE_ID || p.track_slug === AUDIOCARDS_TRACK_SLUG;
}

// ── Revisão by ORIGIN ────────────────────────────────────────────────────────

export type ReviewItemPage = {
  slug: string;
  status: string | null;
  view: string | null;
  content_module_id: number | null;
};

/**
 * The Revisão of a 60D-only student contains only: Fórmula items the student marked "Quero revisar", MemoreCards
 * (automatic) and the wrong Simulado 100Q questions the student selected. Restricted by the ORIGIN of the material, not
 * by its type alone — a Revalida Up page is not a MemoreCards deck unless it has cards, and a question is allowed only
 * when its own page is a Simulado 100Q. Mirrors medhelp60_review_item_allowed(); every other type (flashcards, ordinary
 * questions, unknown) is refused.
 *
 *  - formula       → `page` is the item's page
 *  - memorecard    → `page` is the deck's page; `hasCards` = it has MemoreCards cards (v2 themes)
 *  - quiz_question → `page` is the page the QUESTION belongs to
 */
export function isMedhelp60ReviewItemAllowed(item: {
  itemType: string;
  page: ReviewItemPage | null | undefined;
  hasCards?: boolean;
}): boolean {
  const p = item.page;
  if (!p || p.status !== "publish") return false;
  switch (item.itemType) {
    case "formula":
      return p.view === "formula" && p.content_module_id === MEDHELP_60D_MODULE_ID;
    case "memorecard":
      return (
        (p.view === "revalida-up" && item.hasCards === true) ||
        (p.content_module_id === MEDHELP_60D_MODULE_ID && /(^|-)memorecards$/.test(p.slug))
      );
    case "quiz_question":
      return p.view === "simulados" && p.content_module_id === MEDHELP_60D_MODULE_ID;
    default:
      return false;
  }
}

// ── Menu and routes ──────────────────────────────────────────────────────────

export type ScopeNavLink = { key: string; href: string; label: string; exact?: boolean };

/** The whole menu of a 60D-only student: Início, MedHelp 60D (also before the opening), Revisão, Dicas. */
export const MEDHELP60_NAV: readonly ScopeNavLink[] = [
  { key: "inicio", href: "/app", label: "Início", exact: true },
  { key: "medhelp60", href: "/app/medhelp-60d", label: "MedHelp 60D" },
  { key: "revisao", href: "/app/revisao", label: "Revisão" },
  { key: "dicas", href: "/app/comecar", label: "Dicas" },
];

/**
 * Routes of /app a 60D-only student reaches WITHOUT a page decision (their own gate is requireMemberArea). The
 * content routes /app/[specialty] and /app/[specialty]/[slug] are decided from the page row (requirePageAccess).
 * Every other /app route is refused (requireFullAccess → /app/medhelp-60d).
 */
export const MEDHELP60_OPEN_ROUTES: readonly string[] = [
  "/app/medhelp-60d",
  "/app/memorecards",
  "/app/simulados-100q",
  "/app/comecar",
  "/app/perfil",
  "/app/configuracoes",
  "/app/acesso-encerrado",
  "/app/revisao",
];

/** Top-level destinations (one segment under /app) a 60D-only student's links may point to. */
const MEDHELP60_TOP_LEVEL = new Set<string>([
  ...MEDHELP60_OPEN_ROUTES.map((r) => r.slice("/app/".length)),
  "audiocards",
  "formula-medhelp",
]);

/** The place a refused destination sends a 60D-only student to. */
export const MEDHELP60_HOME = "/app/medhelp-60d";

/**
 * A link that leads to a destination refused to a 60D-only student (e.g. a breadcrumb to a specialty hub) is sent to
 * the MedHelp 60D page instead. Only single-segment /app destinations can be judged without the database; deeper
 * addresses are pages whose access is decided from the page row.
 */
export function medhelp60Href(href: string | undefined): string | undefined {
  if (!href) return href;
  const m = /^\/app\/([^/?#]+)(?:[?#].*)?$/.exec(href);
  if (!m) return href;
  return MEDHELP60_TOP_LEVEL.has(m[1]) ? href : MEDHELP60_HOME;
}
