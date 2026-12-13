import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import {
  isMedhelp60ScopePage,
  isMedhelp60ReviewItemAllowed,
  medhelp60Href,
  MEDHELP60_NAV,
  MEDHELP60_OPEN_ROUTES,
  MEDHELP60_HOME,
  MEDHELP_60D_MODULE_ID,
  type ReviewItemPage,
} from "../src/lib/access/content-scope";
import {
  reviewCountsFrom,
  dueBadgeFrom,
  reviewStatsFrom,
  sessionRowsFrom,
  rereadRowsFrom,
  type ScheduleRow,
} from "../src/lib/review/medhelp60-review";
import { parseViewAs, isViewAsValue } from "../src/lib/viewas";
import {
  checkExtensionDate,
  enrollmentAccessKind,
  medhelp60EndKey,
  medhelp60EndsAtIso,
  pickEnrollment,
} from "../src/lib/admin/member-access";

// MedHelp 60D independente — Etapa 2, permissões e segurança (Karina 2026-12-08). The database behaviour (scope,
// allow-list, grants, rollback, completo-students-unchanged) is proven by scripts/60d-etapa2-cenarios.js on the test
// databases; these tests hold the application code to the same rules.
const APP = process.cwd();
const ROOT = path.join(APP, "..");
const SRC = path.join(APP, "src");
const read = (p: string) => readFileSync(p, "utf8").split("\r\n").join("\n");
const src = (rel: string) => read(path.join(SRC, rel));

function walk(dir: string, ext = /\.(ts|tsx)$/): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return walk(p, ext);
    return ext.test(f) ? [p] : [];
  });
}

/** The text of an exported function: from its declaration to its closing brace at column 0. */
function fnBody(source: string, name: string): string {
  const start = source.search(new RegExp(`export (?:async )?function ${name}\\b`));
  assert.ok(start >= 0, `function ${name} not found`);
  const end = source.indexOf("\n}\n", start);
  return end < 0 ? source.slice(start) : source.slice(start, end + 3);
}

/** Source without comments, for "this code never mentions X" checks. */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// ── 1. The scope of a 60D-only student ───────────────────────────────────────

const page = (o: Partial<{ status: string | null; content_module_id: number | null; track_slug: string | null }>) => ({
  status: "publish", content_module_id: null, track_slug: null, ...o,
});

test("scope: published pages of the MedHelp 60D module are in scope", () => {
  assert.equal(isMedhelp60ScopePage(page({ content_module_id: MEDHELP_60D_MODULE_ID })), true);
});

test("scope: published AudioCards pages are in scope (by the track SLUG, not an id)", () => {
  assert.equal(isMedhelp60ScopePage(page({ track_slug: "audiocards" })), true);
  assert.equal(isMedhelp60ScopePage(page({ track_slug: "medvoice" })), false);
  assert.equal(isMedhelp60ScopePage(page({ track_slug: "flashcards" })), false);
});

test("scope: drafts are never in scope, nor an unknown / empty page", () => {
  assert.equal(isMedhelp60ScopePage(page({ status: "draft", content_module_id: 1 })), false);
  assert.equal(isMedhelp60ScopePage(page({ status: "draft", track_slug: "audiocards" })), false);
  assert.equal(isMedhelp60ScopePage(page({ status: null, content_module_id: 1 })), false);
  assert.equal(isMedhelp60ScopePage(null), false);
  assert.equal(isMedhelp60ScopePage(undefined), false);
});

test("scope: every other page is out (ordinary pages, other modules, Revalida Up pages)", () => {
  assert.equal(isMedhelp60ScopePage(page({})), false);
  assert.equal(isMedhelp60ScopePage(page({ content_module_id: 2 })), false);
  assert.equal(isMedhelp60ScopePage(page({ content_module_id: 0 })), false);
});

const rp = (o: Partial<ReviewItemPage>): ReviewItemPage => ({
  slug: "x", status: "publish", view: null, content_module_id: null, ...o,
});

test("Revisão by origin: Fórmula MedHelp (formula view + module 1) is allowed; a formula view outside module 1 is not", () => {
  assert.equal(isMedhelp60ReviewItemAllowed({ itemType: "formula", page: rp({ view: "formula", content_module_id: 1 }) }), true);
  assert.equal(isMedhelp60ReviewItemAllowed({ itemType: "formula", page: rp({ view: "formula", content_module_id: null }) }), false);
  assert.equal(isMedhelp60ReviewItemAllowed({ itemType: "formula", page: rp({ view: "resumos", content_module_id: 1 }) }), false);
});

test("Revisão by origin: MemoreCards = a Revalida Up page WITH cards, or a legacy module-1 deck", () => {
  assert.equal(isMedhelp60ReviewItemAllowed({ itemType: "memorecard", page: rp({ view: "revalida-up" }), hasCards: true }), true);
  assert.equal(isMedhelp60ReviewItemAllowed({ itemType: "memorecard", page: rp({ view: "revalida-up" }), hasCards: false }), false);
  assert.equal(
    isMedhelp60ReviewItemAllowed({ itemType: "memorecard", page: rp({ slug: "cardiologia-memorecards", content_module_id: 1 }) }),
    true,
  );
  assert.equal(
    isMedhelp60ReviewItemAllowed({ itemType: "memorecard", page: rp({ slug: "cardiologia-memorecards", content_module_id: null }) }),
    false,
  );
});

test("Revisão by origin: only a question of a Simulado 100Q (simulados + module 1) is allowed; a regular quiz or simulado question is not", () => {
  assert.equal(isMedhelp60ReviewItemAllowed({ itemType: "quiz_question", page: rp({ view: "simulados", content_module_id: 1 }) }), true);
  assert.equal(isMedhelp60ReviewItemAllowed({ itemType: "quiz_question", page: rp({ view: "simulados", content_module_id: null }) }), false);
  assert.equal(isMedhelp60ReviewItemAllowed({ itemType: "quiz_question", page: rp({ view: "quiz", content_module_id: 1 }) }), false);
  assert.equal(isMedhelp60ReviewItemAllowed({ itemType: "quiz_question", page: rp({ view: "quiz", content_module_id: null }) }), false);
});

test("Revisão by origin: flashcards, clinact, unknown types, drafts and missing pages are refused", () => {
  const ok = rp({ view: "formula", content_module_id: 1 });
  for (const itemType of ["flashcard", "clinact_case", "", "whatever"]) {
    assert.equal(isMedhelp60ReviewItemAllowed({ itemType, page: ok }), false, itemType);
  }
  assert.equal(isMedhelp60ReviewItemAllowed({ itemType: "formula", page: rp({ view: "formula", content_module_id: 1, status: "draft" }) }), false);
  assert.equal(isMedhelp60ReviewItemAllowed({ itemType: "formula", page: null }), false);
  assert.equal(isMedhelp60ReviewItemAllowed({ itemType: "quiz_question", page: undefined }), false);
});

// ── 2. Menu and routes ───────────────────────────────────────────────────────

test("menu of a 60D-only student: Início, MedHelp 60D, Revisão, Dicas — in this order, nothing else", () => {
  assert.deepEqual(MEDHELP60_NAV.map((l) => l.label), ["Início", "MedHelp 60D", "Revisão", "Dicas"]);
  assert.deepEqual(MEDHELP60_NAV.map((l) => l.href), ["/app", "/app/medhelp-60d", "/app/revisao", "/app/comecar"]);
});

test("menu: no Meu Plano, Estudar, Buscar or Revalida Up anywhere in the 60D-only menu definition", () => {
  const joined = JSON.stringify(MEDHELP60_NAV);
  for (const banned of ["plano", "Plano", "Estudar", "buscar", "revalida-up", "estudo-por-questoes", "relatorio"]) {
    assert.ok(!joined.includes(banned), banned);
  }
});

test("routes open to a 60D-only student without a page decision", () => {
  assert.deepEqual([...MEDHELP60_OPEN_ROUTES].sort(), [
    "/app/acesso-encerrado", "/app/comecar", "/app/configuracoes", "/app/medhelp-60d", "/app/memorecards",
    "/app/perfil", "/app/revisao", "/app/simulados-100q",
  ]);
  assert.equal(MEDHELP60_HOME, "/app/medhelp-60d");
});

test("medhelp60Href: a link to a refused hub goes to the MedHelp 60D page; allowed and deep links stay", () => {
  assert.equal(medhelp60Href("/app/estudo-por-questoes"), MEDHELP60_HOME);
  assert.equal(medhelp60Href("/app/cardiologia"), MEDHELP60_HOME); // a specialty hub
  assert.equal(medhelp60Href("/app/plano"), MEDHELP60_HOME);
  assert.equal(medhelp60Href("/app/revalida-up"), MEDHELP60_HOME);
  assert.equal(medhelp60Href("/app/simulados-100q"), "/app/simulados-100q");
  assert.equal(medhelp60Href("/app/memorecards"), "/app/memorecards");
  assert.equal(medhelp60Href("/app/audiocards"), "/app/audiocards");
  assert.equal(medhelp60Href("/app/formula-medhelp"), "/app/formula-medhelp");
  assert.equal(medhelp60Href("/app/medhelp-60d"), "/app/medhelp-60d");
  assert.equal(medhelp60Href("/app/cardiologia/algum-tema"), "/app/cardiologia/algum-tema"); // decided from the page row
  assert.equal(medhelp60Href(undefined), undefined);
});

// ── 3. Routes: every /app page decides access on the server ──────────────────

// The access matrix. 'member-area' = open to 60D-only (login check only); 'page' = decided from the page row;
// 'full' = refused to 60D-only (requireFullAccess → /app/medhelp-60d); 'layout' = no own gate, the layout's
// requireMemberArea() applies (own account pages). 'content-staff' = the content preview (Karina 2026-12-10): content
// administrators only, everyone else gets a 404 — a student never reaches it, 60D-only or not.
const ROUTES: Record<string, "member-area" | "page" | "full" | "layout" | "content-staff"> = {
  "page.tsx": "full",
  "[specialty]/page.tsx": "page",
  "[specialty]/[slug]/page.tsx": "page",
  "acesso-encerrado/page.tsx": "member-area",
  "buscar/page.tsx": "full",
  "comecar/page.tsx": "member-area",
  "configuracoes/page.tsx": "layout",
  "estudo-por-questoes/page.tsx": "full",
  "estudo-por-questoes/simulados/[colecao]/page.tsx": "full",
  "medhelp-60d/page.tsx": "member-area",
  "memorecards/page.tsx": "member-area",
  "memorecards/[specialty]/page.tsx": "member-area",
  "perfil/page.tsx": "layout",
  "plano/page.tsx": "full",
  "previa-conteudo/[pageId]/page.tsx": "content-staff",
  "previa-conteudo/memorecards/[topicId]/page.tsx": "content-staff",
  "plano/roteiro/page.tsx": "full",
  "relatorio/page.tsx": "full",
  "revalida-up/page.tsx": "full",
  "revalida-up/[specialty]/page.tsx": "full",
  "revisao/page.tsx": "member-area",
  "revisao/sessao/page.tsx": "page",
  "simulados-100q/page.tsx": "member-area",
};

test("routes: every page under /app is in the access matrix (a new route must be classified)", () => {
  const found = walk(path.join(SRC, "app", "app"), /^page\.tsx$/).map((p) =>
    path.relative(path.join(SRC, "app", "app"), p).split(path.sep).join("/"),
  );
  assert.deepEqual(found.sort(), Object.keys(ROUTES).sort());
});

test("routes: each page calls the gate its classification says", () => {
  for (const [rel, kind] of Object.entries(ROUTES)) {
    const file = `app/app/${rel}`;
    const s = src(file);
    if (kind === "full") {
      assert.match(s, /await requireFullAccess\(/, `${file} must call requireFullAccess`);
      assert.doesNotMatch(s, /requireMemberArea\(/, `${file}: a refused route cannot also be a member-area route`);
    } else if (kind === "member-area") {
      assert.match(s, /await requireMemberArea\(/, `${file} must call requireMemberArea`);
    } else if (kind === "page") {
      assert.match(s, /await requirePageAccess\(|await requireFullAccess\(/, `${file} must decide from the page row`);
    } else if (kind === "content-staff") {
      assert.match(s, /if \(!role \|\| !CONTENT_ROLES\.includes\(role\)\) notFound\(\);/, `${file} must refuse anyone but content staff`);
      assert.match(s, /const CONTENT_ROLES = \["super_admin", "content_admin"\];/, file);
    } else {
      // layout-gated: it must not weaken anything — and it must not call the OLD gate that would let a 60D-only through
      assert.doesNotMatch(s, /requireActiveMembership\(\)/, file);
    }
    assert.doesNotMatch(s, /await requireActiveMembership\(/, `${file}: the old all-or-nothing gate is gone from /app pages`);
  }
});

test("routes: the layout gates with requireMemberArea and hands the scope to both navigation components", () => {
  const s = src("app/app/layout.tsx");
  assert.match(s, /await requireMemberArea\(\)/);
  assert.match(s, /const scope = await getAccessScope\(\)/);
  assert.match(s, /<MemberHeader[^\n]*scope=\{scope\}/);
  assert.match(s, /<MobileNav[^\n]*scope=\{scope\}/);
  assert.match(s, /scope === "medhelp60" \? Promise\.resolve\(null\) : getSiteCompletion/);
});

test("routes: the content page decides from the PAGE ROW and drops Meu Plano parameters for a 60D-only student", () => {
  const s = (src("app/app/[specialty]/[slug]/page.tsx") + src("components/content/content-page-view.tsx"));
  assert.match(s, /await requirePageAccess\(page\)/);
  assert.match(s, /tema=\{only60d \? undefined : tema\}/);
  assert.match(s, /estudo=\{only60d \? undefined : estudo\}/);
  const hub = src("app/app/[specialty]/page.tsx");
  assert.match(hub, /requirePageAccess\(page\)/);
  assert.match(hub, /await requireFullAccess\(\)/, "the specialty hub is refused to a 60D-only student");
});

test("gates: requireFullAccess sends a 60D-only student home; requirePageAccess asks the database (fail closed)", () => {
  const gate = src("lib/membership-gate.ts");
  assert.match(fnBody(gate, "requireFullAccess"), /MEDHELP60_HOME/);
  assert.match(fnBody(gate, "requirePageAccess"), /medhelp60MayOpenPage\(page\.id\)/);
  assert.match(fnBody(gate, "requireMemberArea"), /getAccessScope/);
  const pa = src("lib/access/page-access.ts");
  assert.match(pa, /viewer_medhelp60_can_open_page/);
  assert.match(pa, /return !error && data === true/, "fail closed");
});

test("scope: derived from the enrollments only — staff are 'full' unless previewing; the broadest right wins", () => {
  const va = src("lib/access/viewer-access.ts");
  const body = va.slice(va.indexOf("export const getAccessScope"));
  assert.match(body, /if \(USE_MOCK_DATA\) return "full"/);
  assert.match(body, /isStaffViewingAsMedhelp60\(\)\) return "medhelp60"/);
  assert.match(body, /isViewerStaff\(\)\) return "full"/);
  assert.match(body, /access\.full\) return "full"/);
  assert.match(body, /medhelp60Only \? "medhelp60" : "none"/);
});

// ── 4. APIs and Server Actions refuse on their own ───────────────────────────

test("api/quiz-attempt: a 60D-only student answers only a Simulado 100Q question they may open, on that question's own page", () => {
  const s = src("app/api/quiz-attempt/route.ts");
  const guard = s.slice(s.indexOf('(await getAccessScope()) === "medhelp60"'));
  assert.match(guard, /isSimulado100Page\(/);
  assert.match(guard, /ownPageId !== pageId/);
  assert.match(guard, /medhelp60MayOpenPage\(ownPageId\)/);
  assert.match(guard, /status: 403/);
  assert.match(guard, /studyTopicId = null/, "?tema= / Meu Plano topic is ignored for a 60D-only student");
  // the refusal happens BEFORE anything is written
  assert.ok(s.indexOf('(await getAccessScope()) === "medhelp60"') < s.indexOf('from("quiz_attempts")'));
});

test("api/activity: a 60D-only student leaves a trace only on a page of their scope", () => {
  const s = src("app/api/activity/route.ts");
  assert.match(s, /\(await getAccessScope\(\)\) === "medhelp60" && !\(await medhelp60MayOpenPage\(pageId\)\)/);
  assert.match(s, /status: 403/);
  assert.ok(s.indexOf("medhelp60MayOpenPage") < s.indexOf('.from("profiles")'));
});

test("actions/review: every exported action refuses an item outside the allow-list for a 60D-only student", () => {
  const s = src("actions/review.ts");
  assert.match(fnBody(s, "gradeReviewItem"), /getAccessScope\(\)\) === "medhelp60"[\s\S]*reviewItemAllowedForViewer\(itemType, itemId\)[\s\S]*queued\.suspended/);
  assert.match(fnBody(s, "enrollMemorecardReread"), /reviewItemAllowedForViewer\("memorecard", pageId\)/);
  assert.match(fnBody(s, "suspendReviewItem"), /reviewItemAllowedForViewer\(itemType, itemId\)/);
  assert.match(fnBody(s, "setSimuladoQuestionReviewChoice"), /reviewItemAllowedForViewer\("quiz_question", questionId\)/);
  assert.match(fnBody(s, "setFormulaReviewChoice"), /reviewItemAllowedForViewer\("formula", pageId\)/);
  assert.match(fnBody(s, "completeFormulaReread"), /reviewItemAllowedForViewer\("formula", pageId\)/);
  // they answer with values, never throw
  assert.match(fnBody(s, "setSimuladoQuestionReviewChoice"), /reason: "invalid"/);
});

test("actions/review-mode: 'Concluir revisão' refuses an item outside the allow-list", () => {
  const s = src("actions/review-mode.ts");
  assert.match(fnBody(s, "concludeMemorecardReview"), /reviewItemAllowedForViewer\("memorecard", pageId\)/);
  assert.match(fnBody(s, "concludeFormulaReview"), /reviewItemAllowedForViewer\("formula", pageId\)/);
});

test("review-scope: a full or signed-out viewer is never narrowed; a 60D-only viewer fails closed", () => {
  const s = src("lib/access/review-scope.ts");
  assert.match(s, /!== "medhelp60"\) return true/);
  assert.match(s, /return !error && data === true/);
  assert.match(s, /get60dAccess\(\)\)\.unlocked/);
});

test("actions: flashcards and Meu Plano are closed to a 60D-only student", () => {
  assert.match(src("actions/flashcard-sm2.ts"), /await isLimitedScopeViewer\(\)\) return \{ ok: false, reason: "invalid" \}/);
  assert.match(src("actions/flashcard-attempts.ts"), /getAccessScope\(\)\) === "medhelp60"\) return;/);
  const plan = src("actions/study-plan.ts");
  assert.match(plan.slice(plan.indexOf("async function getUser")), /user && \(await getAccessScope\(\)\) === "medhelp60"\) return null/);
  const settings = src("actions/study-plan-settings.ts");
  assert.match(settings, /\["super_admin", "content_admin"\]\.includes/, "Meu Plano settings are staff-only already");
});

test("actions: lessons — a 60D-only student records only a lesson of a page they may open", () => {
  const c = src("actions/lesson-completions.ts");
  assert.match(c, /medhelp60MayOpenLesson\(lessonId, pageId\)/);
  assert.match(src("actions/lesson-progress.ts"), /medhelp60MayOpenLesson\(lessonId\)/);
  const pa = src("lib/access/page-access.ts");
  assert.match(pa, /own !== Number\(pageId\)\) return false/, "the page sent must be the lesson's own page");
});

test("actions/medhelp60 (checklist) is unchanged by Etapa 2", () => {
  assert.doesNotMatch(src("actions/medhelp60.ts"), /getAccessScope|medhelp60MayOpen/);
});

// ── 5. Revisão of a 60D-only student: counters and lists from allowed rows only ─

const row = (o: Partial<ScheduleRow>): ScheduleRow => ({
  item_type: "quiz_question", item_id: 1, specialty_id: null, ease_factor: 2.5, interval_days: 1, repetitions: 0,
  lapses: 0, due_date: "2026-12-08", last_reviewed_at: null, suspended: false, ...o,
});
const TODAY = "2026-12-08";

test("Revisão counters: due, wrong and suspended are counted from the given (allowed) rows", () => {
  const rows = [
    row({ item_id: 1 }),
    row({ item_id: 2, due_date: "2026-12-20", repetitions: 2 }),
    row({ item_id: 3, suspended: true }),
    row({ item_type: "formula", item_id: 9 }),
  ];
  assert.deepEqual(reviewCountsFrom(rows, TODAY), { dueTotal: 2, dueFlashcards: 0, dueQuiz: 1, wrongTotal: 2 });
  assert.deepEqual(reviewStatsFrom(rows, TODAY), { scheduled: 3, dueToday: 2, overdue: 0, wrong: 2, mastered: 0 });
});

test("Revisão badge: re-reads count only with an exam ahead, and not at all while the 60D re-reads are paused", () => {
  const rows = [row({ item_id: 1 }), row({ item_type: "memorecard", item_id: 2 }), row({ item_type: "formula", item_id: 3 })];
  assert.equal(dueBadgeFrom(rows, TODAY, "2027-01-20", false), 3);
  assert.equal(dueBadgeFrom(rows, TODAY, null, false), 2, "a Fórmula re-read needs an exam ahead");
  assert.equal(dueBadgeFrom(rows, TODAY, "2027-01-20", true), 1, "paused: only the questions");
});

test("Revisão session: 'due' = due rows oldest first; 'wrong' = last answer wrong; re-reads are listed separately", () => {
  const rows = [
    row({ item_id: 1, due_date: "2026-12-07" }),
    row({ item_id: 2, due_date: "2026-12-05" }),
    row({ item_id: 3, due_date: "2026-12-30", repetitions: 0 }),
    row({ item_id: 4, due_date: "2026-12-30", repetitions: 3 }),
    row({ item_type: "formula", item_id: 8, due_date: "2026-12-06" }),
  ];
  assert.deepEqual(sessionRowsFrom(rows, "due", TODAY).map((r) => r.item_id), [2, 1]);
  assert.deepEqual(sessionRowsFrom(rows, "wrong", TODAY).map((r) => r.item_id).sort(), [1, 2, 3]);
  assert.deepEqual(rereadRowsFrom(rows, "formula", TODAY).map((r) => r.item_id), [8]);
  assert.deepEqual(rereadRowsFrom(rows, "memorecard", TODAY), []);
});

test("Revisão queries: a 60D-only student's lists go through the allow-list (no 'Pontos fracos', no remediation)", () => {
  const q = src("lib/review/queries.ts");
  assert.match(q, /loadAllowedScheduleRows/);
  assert.match(q, /reviewCountsFrom|dueBadgeFrom|reviewStatsFrom|sessionRowsFrom|rereadRowsFrom/);
  assert.match(fnBody(q, "getWeakAreaForReview"), /medhelp60/, "no weak areas for a 60D-only student");
  assert.match(fnBody(q, "getPageReviewItems"), /only60d/);
});

// ── 6. Navigation ────────────────────────────────────────────────────────────

test("navigation: the header and the mobile nav show only the 60D menu to a 60D-only student", () => {
  const h = src("components/layout/member-header.tsx");
  assert.match(h, /MEDHELP60_NAV\.map/);
  assert.match(h, /scope = "full"/);
  assert.match(h, /const only60d = scope === "medhelp60"/);
  assert.match(h, /only60d \? \(\s*<Medhelp60Nav/, "the reduced menu replaces the personal cluster and the Estudar menu");
  assert.match(h, /!only60d && !!completion/, "no site-completion pill");
  assert.match(h, /\{!only60d && \(\s*<Link\s+href="\/app\/buscar"/, "no search icon");
  assert.match(h, /\{!only60d && \(\s*<DropdownMenuItem onClick=\{\(\) => router\.push\("\/app\/plano"\)\}/, "no Meu Plano in the profile menu");
  // the account links stay
  for (const keep of ["/app/perfil", "/app/configuracoes", "/suporte", "handleSignOut"]) assert.ok(h.includes(keep), keep);
  const m = src("components/layout/mobile-nav.tsx");
  const early = m.slice(m.indexOf('if (scope === "medhelp60")'), m.indexOf("return (\n    <nav", m.indexOf('if (scope === "medhelp60")') + 10));
  assert.match(early, /MEDHELP60_NAV\.map/);
  assert.doesNotMatch(early, /MobileEstudarSheet|\/app\/plano/);
});

test("navigation: MedHelp 60D is always visible to a 60D-only student (not tied to the unlock)", () => {
  const h = src("components/layout/member-header.tsx");
  const nav = h.slice(h.indexOf("function Medhelp60Nav"), h.indexOf("function EstudarMenu"));
  assert.doesNotMatch(nav, /show60d/);
  assert.ok(MEDHELP60_NAV.some((l) => l.key === "medhelp60"));
});

test("announcements: a turma targets only 'completo' enrollments", () => {
  const a = src("lib/announcements.ts");
  assert.match(a, /\.eq\("user_id", userId\)\s*\.eq\("access_level", "completo"\)/);
});

test("lifecycle cron: Meu Plano emails, nudges, milestones and the review notice skip 60D-only students; the 60D-unlock step skips 60D-only (Etapa 6: the 60D-only release has its own e-mail)", () => {
  const c = src("app/api/cron/lifecycle-notifications/route.ts");
  assert.match(c.slice(c.indexOf("async function getActiveStudents")), /\.eq\("access_level", "completo"\)/);
  assert.equal((c.match(/excludeRollingOver: true, completoOnly: true/g) ?? []).length, 2, "both expiry steps");
  assert.match(c, /if \(opts\.completoOnly\) query = query\.eq\("access_level", "completo"\)/);
  const unlock = c.slice(c.indexOf("[1/8] 60D unlock"), c.indexOf("[2/8]"));
  // Etapa 6: the regular "60d-unlock" mail/notification reads every member EXCEPT the 60D-only ones (a 60D-only student gets
  // the dedicated "60d-ind-release" e-mail from step 3b, so the two never both reach the same person).
  assert.match(unlock, /getCohortMembers\(cohort\.id, \{ exclude60dOnly: true \}\)/, "the 60D-unlock step skips the 60D-only enrollments");
  assert.doesNotMatch(unlock, /completoOnly/);
});

test("readers of an enrollment ignore a row with no access level (no valid enrollment)", () => {
  for (const [file, what] of [
    ["lib/review/queries.ts", "examAheadFor"],
    ["actions/review.ts", "exam reads"],
    ["lib/medhelp60/cronograma-server.ts", "examOf"],
    ["lib/medhelp60/cycle.ts", "getD60Cycle"],
    ["lib/study-plan/fetch.ts", "study-plan exam date"],
  ] as const) {
    assert.match(src(file), /\.not\("access_level", "is", null\)/, `${file} (${what})`);
  }
  assert.equal((src("actions/review.ts").match(/\.not\("access_level", "is", null\)/g) ?? []).length, 2);
});

// ── 7. View as "aluno do MedHelp 60D" ────────────────────────────────────────

test("view-as: the cookie values are a closed list", () => {
  assert.deepEqual(parseViewAs("medhelp60"), { type: "medhelp60" });
  assert.deepEqual(parseViewAs("unlocked"), { type: "unlocked" });
  assert.deepEqual(parseViewAs("cohort:revalida-2027-1"), { type: "cohort", slug: "revalida-2027-1" });
  assert.deepEqual(parseViewAs("garbage"), { type: "admin" });
  assert.deepEqual(parseViewAs(undefined), { type: "admin" });
  for (const ok of ["admin", "unlocked", "medhelp60", "cohort:revalida-2027-1", "cohort:a"]) assert.equal(isViewAsValue(ok), true, ok);
  for (const bad of ["", "medhelp", "MEDHELP60", "cohort:", "cohort:../x", "cohort:a b", "cohort:a;b", 1, null, undefined, "x".repeat(200)]) {
    assert.equal(isViewAsValue(bad), false, String(bad));
  }
});

test("view-as: setViewAs refuses a value outside the whitelist and an unknown turma", () => {
  const a = src("actions/admin.ts");
  const f = fnBody(a, "setViewAs");
  assert.match(f, /await requireAdmin\(\)/);
  assert.match(f, /!isViewAsValue\(mode\)\) return \{ ok: false \}/);
  assert.match(f, /\.from\("cohorts"\)[\s\S]*\.eq\("slug", mode\.slice\("cohort:"\.length\)\)[\s\S]*if \(!cohort\) return \{ ok: false \}/);
});

test("view-as: honoured only for staff (a member's hand-written cookie is ignored), in every reader", () => {
  const va = src("lib/access/viewer-access.ts");
  assert.match(va, /\(await isViewerStaff\(\)\)\s*\?\s*parseViewAs\(/);
  const d60 = src("lib/medhelp-60d.ts");
  assert.match(d60, /isViewerStaff\(\)\)\s*\?\s*parseViewAs/);
  assert.match(d60, /viewas\.type === "medhelp60"\) return \{ unlocked: true, daysUntilUnlock: 0, nextCycle: null \}/);
  assert.match(src("app/app/page.tsx"), /\(await isViewerStaff\(\)\)\s*\?\s*parseViewAs/);
});

test("view-as: the admin bar offers 'Aluno do MedHelp 60D' and labels it", () => {
  const b = src("components/layout/admin-bar.tsx");
  assert.match(b, /handleSetViewAs\("medhelp60"\)/);
  assert.match(b, /currentMode\.type === "medhelp60"/);
  assert.match(b, /"Aluno do MedHelp 60D"/);
});

// ── 8. The commercial switch never grants or removes a right ─────────────────

test("the general switch is read by NO access or permission code", () => {
  const offenders = walk(SRC)
    .filter((p) => /medhelp60_independente_ativo|isMedhelp60IndependenteAtivo/.test(read(p)))
    .map((p) => path.relative(SRC, p).split(path.sep).join("/"));
  // Its own definition, and — since Etapa 3 — the COMMERCIAL code that shows / sells the product (catalog, store,
  // admin switch). No access, permission, member-area or content code reads it.
  const COMMERCIAL = [
    "actions/catalog-admin.ts", "app/admin/produtos/page.tsx", "app/admin/produtos/produtos-client.tsx",
    "lib/catalog/storefront-shared.ts", "lib/catalog/storefront.ts",
  ];
  assert.deepEqual(offenders.filter((p) => !COMMERCIAL.includes(p)), ["lib/access/viewer-access.ts"], "only its own definition and the commercial code mention it");
  for (const p of offenders) assert.ok(!/^(app\/app\/|app\/api\/(?!pagbank)|lib\/membership-gate|lib\/review\/|lib\/medhelp)/.test(p), p);
  const va = src("lib/access/viewer-access.ts");
  for (const name of ["getViewerAccess", "getAccessScope", "isStaffViewingAsMedhelp60"]) {
    const start = va.indexOf(`export const ${name}`);
    const end = va.indexOf("\nexport ", start + 10);
    assert.doesNotMatch(code(va.slice(start, end < 0 ? undefined : end)), /independente_ativo|isMedhelp60IndependenteAtivo\(\)/, name);
  }
  const sql = read(path.join(ROOT, "schema-patch-60d-etapa2-permissoes.sql"));
  assert.doesNotMatch(sql.replace(/^--.*$/gm, ""), /independente_ativo/);
});

// ── 9. The schema patch ──────────────────────────────────────────────────────

const patch = read(path.join(ROOT, "schema-patch-60d-etapa2-permissoes.sql"));
const rollback = read(path.join(ROOT, "schema-patch-60d-etapa2-permissoes-rollback.sql"));

test("patch: four new functions, in one transaction, additive (no table is touched)", () => {
  for (const f of [
    "medhelp60_page_in_scope(p_page_id bigint)",
    "viewer_medhelp60_can_open_page(p_page_id bigint)",
    "medhelp60_review_item_allowed(p_item_type text, p_item_id bigint)",
    "medhelp60_review_schedule_rows(p_user_id uuid)",
  ]) {
    assert.ok(patch.includes(`CREATE OR REPLACE FUNCTION public.${f}`), f);
  }
  assert.match(patch, /^BEGIN;$/m);
  assert.match(patch, /^COMMIT;$/m);
  assert.match(patch, /NOTIFY pgrst, 'reload schema'/);
  const code = patch.replace(/^--.*$/gm, "");
  assert.doesNotMatch(code, /\b(ALTER TABLE|DROP TABLE|DROP COLUMN|UPDATE public\.|DELETE FROM|INSERT INTO|CREATE TABLE|CREATE POLICY|TRUNCATE)\b/i);
});

test("patch: grants — only the viewer-bound function is callable by the browser; nothing by anon", () => {
  assert.match(patch, /REVOKE ALL ON FUNCTION public\.medhelp60_page_in_scope\(bigint\) FROM PUBLIC, anon, authenticated;/);
  assert.match(patch, /GRANT EXECUTE ON FUNCTION public\.medhelp60_page_in_scope\(bigint\) TO service_role;/);
  assert.match(patch, /REVOKE ALL ON FUNCTION public\.viewer_medhelp60_can_open_page\(bigint\) FROM PUBLIC, anon;/);
  assert.match(patch, /GRANT EXECUTE ON FUNCTION public\.viewer_medhelp60_can_open_page\(bigint\) TO authenticated, service_role;/);
  assert.match(patch, /REVOKE ALL ON FUNCTION public\.medhelp60_review_item_allowed\(text, bigint\) FROM PUBLIC, anon, authenticated;/);
  assert.match(patch, /REVOKE ALL ON FUNCTION public\.medhelp60_review_schedule_rows\(uuid\) FROM PUBLIC, anon, authenticated;/);
  assert.doesNotMatch(patch, /GRANT EXECUTE[^;]*\bTO\b[^;]*\banon\b/);
});

test("patch: the viewer function considers ONLY the 'medhelp_60d' branch, open enrollment AND open module", () => {
  const fn = patch.slice(patch.indexOf("FUNCTION public.viewer_medhelp60_can_open_page"), patch.indexOf("-- ── 3."));
  assert.match(fn, /ucm\.access_level = 'medhelp_60d'/);
  assert.match(fn, /medhelp60_membership_is_open\(ucm\.cohort_id, ucm\.access_extended_until\)/);
  assert.match(fn, /a\.unlock_date <= public\.br_today\(\)/);
  assert.match(fn, /module_access_releases/);
  assert.match(fn, /ucm\.user_id = auth\.uid\(\)/);
});

test("patch: the allow-list names exactly formula / memorecard / quiz_question and refuses everything else", () => {
  const fn = patch.slice(patch.indexOf("FUNCTION public.medhelp60_review_item_allowed"), patch.indexOf("-- ── 4."));
  assert.match(fn, /WHEN 'formula'/);
  assert.match(fn, /WHEN 'memorecard'/);
  assert.match(fn, /WHEN 'quiz_question'/);
  assert.match(fn, /ELSE false/);
  assert.match(fn, /p\.view = 'simulados' AND p\.content_module_id = public\.medhelp60_module_id\(\)/);
  assert.doesNotMatch(fn, /'flashcard'/);
});

test("rollback: REFUSED while a MedHelp 60D enrollment exists — a reversal keeps the Etapa 2 gates (Karina 2026-12-08 20:44Z)", () => {
  assert.match(rollback, /ROLLBACK_REFUSED/);
  assert.match(rollback, /access_level IN \(''medhelp_60d''\)/);
  assert.ok(rollback.indexOf("ROLLBACK_REFUSED") < rollback.indexOf("DROP FUNCTION"), "the guard runs before any drop");
});

test("rollback: drops exactly the four functions and nothing else", () => {
  const drops = rollback.match(/DROP FUNCTION IF EXISTS public\.\w+\([^)]*\);/g) ?? [];
  assert.equal(drops.length, 4);
  assert.doesNotMatch(rollback.replace(/^--.*$/gm, ""), /\b(DROP TABLE|DROP COLUMN|ALTER TABLE|DELETE FROM|UPDATE)\b/i);
});

test("the scenario script refuses any host that is not local and rolls everything back", () => {
  const s = read(path.join(ROOT, "scripts", "60d-etapa2-cenarios.js"));
  assert.match(s, /\["127\.0\.0\.1", "localhost"\]\.includes\(host\)/);
  assert.match(s, /process\.exit\(2\)/);
  assert.match(s, /throw new Rollback\(\)/);
  assert.doesNotMatch(code(s), /--prod|\.env\.local|DATABASE_URL/);
  assert.match(s, /zz-60d-et2-/);
});

// ── 10. Admin: access level, extension, alert ────────────────────────────────

test("extension date: empty clears; a real date today or later is accepted; the past and nonsense are refused", () => {
  const today = "2026-12-08";
  assert.deepEqual(checkExtensionDate(null, today), { ok: true, value: null });
  assert.deepEqual(checkExtensionDate("", today), { ok: true, value: null });
  assert.deepEqual(checkExtensionDate("2026-12-08", today), { ok: true, value: "2026-12-08" });
  assert.deepEqual(checkExtensionDate("2027-03-01", today), { ok: true, value: "2027-03-01" });
  for (const bad of ["2026-12-07", "2025-01-01", "2026-02-30", "2026-13-01", "2026-12-8", "08/12/2026", "2026-12-08T10:00", 20261208, {}, "abc"]) {
    assert.deepEqual(checkExtensionDate(bad, today), { ok: false }, String(bad));
  }
});

test("60D end date = GREATEST(exam date, extension); with neither there is none", () => {
  assert.equal(medhelp60EndKey("2027-01-10", null), "2027-01-10");
  assert.equal(medhelp60EndKey("2027-01-10", "2027-02-01"), "2027-02-01");
  assert.equal(medhelp60EndKey("2027-01-10", "2026-12-01"), "2027-01-10");
  assert.equal(medhelp60EndKey("2027-01-10T00:00:00+00:00", null), "2027-01-10");
  assert.equal(medhelp60EndKey(null, "2027-02-01"), "2027-02-01");
  assert.equal(medhelp60EndKey(null, null), null);
  assert.equal(medhelp60EndsAtIso(null, null), null);
  // 23:59:59 on the last open day, Brazil time (UTC-3 in January → 02:59:59 UTC of the next day)
  assert.equal(medhelp60EndsAtIso("2027-01-10", null), "2027-01-11T02:59:59.000Z");
});

test("access level labels: completo / medhelp_60d / no level", () => {
  assert.equal(enrollmentAccessKind("completo"), "completo");
  assert.equal(enrollmentAccessKind("medhelp_60d"), "medhelp_60d");
  assert.equal(enrollmentAccessKind(null), "none");
  assert.equal(enrollmentAccessKind(undefined), "none");
  assert.equal(enrollmentAccessKind("whatever"), "none");
});

test("members list: with several enrollments the broadest right speaks; with one it is that one", () => {
  assert.equal(pickEnrollment([]), null);
  const one = { level: "completo", id: 1 };
  assert.equal(pickEnrollment([one]), one);
  const a = { level: "medhelp_60d", id: 2 };
  const b = { level: "completo", id: 3 };
  const c = { level: null, id: 4 };
  assert.equal(pickEnrollment([a, b, c]), b);
  assert.equal(pickEnrollment([c, a]), a);
  assert.equal(pickEnrollment([c]), c);
});

test("setAccessExtendedUntil: member-access role, 60D rows only, valid date, audit with before/after, values not throws", () => {
  const a = src("actions/admin.ts");
  const f = fnBody(a, "setAccessExtendedUntil");
  assert.match(f, /requireMemberAccessRole\(\)/);
  assert.match(f, /error: "forbidden"/);
  assert.match(f, /checkExtensionDate\(date, todayKeyBR\(\)\)/);
  assert.match(f, /access_level !== "medhelp_60d"\) return \{ ok: false, error: "not_60d" \}/);
  assert.match(f, /\.eq\("access_level", "medhelp_60d"\)/, "the update itself is limited to 60D rows");
  assert.match(f, /writeAuditLog\(actorId, "membership_access_extended", userId, \{[\s\S]*before,[\s\S]*after: check\.value/);
  assert.match(f, /revalidatePath\("\/admin\/members"\)/);
  assert.doesNotMatch(f, /throw /);
});

test("assignMemberToCohort: refuses (HAS_60D) a member who holds a MedHelp 60D enrollment — no exception path", () => {
  const f = fnBody(src("actions/admin.ts"), "assignMemberToCohort");
  assert.match(f, /error: "HAS_60D"/);
  assert.match(f, /rows\.some\(\(r\) => r\.access_level === "medhelp_60d"\)\) return \{ ok: false, error: "HAS_60D" \}/);
  const refusal = f.indexOf(`return { ok: false, error: "HAS_60D" }`);
  assert.ok(refusal > 0 && refusal < f.indexOf("!opts?.confirmProtected"), "refused before the protected-membership path");
  assert.ok(refusal < f.indexOf(`.delete().eq("user_id", userId)`), "refused before anything is deleted");
  const c = src("app/admin/members/members-client.tsx");
  assert.equal((c.match(/HAS_60D/g) ?? []).length, 2, "both callers handle it");
});

test("admin alert: enrollments without an access level, for super_admin and support_admin, linking to Membros", () => {
  const route = src("app/api/admin/alerts-summary/route.ts");
  assert.match(route, /ACCESS_LEVEL_ALERT = \["super_admin", "support_admin"\]/);
  assert.match(route, /getMembershipsWithoutLevelCount/);
  assert.match(src("lib/admin/access-alerts.ts"), /rpc\("memberships_without_access_level"\)/);
  const bell = src("components/layout/admin-bell.tsx");
  assert.match(bell, /href="\/admin\/members"/);
  assert.match(bell, /adminBell\.membershipsWithoutLevel/);
  const page = src("app/admin/members/page.tsx");
  assert.match(page, /access_level, access_extended_until/);
  assert.match(page, /accessKind === "none"\s*\?\s*"none"/, "an enrollment with no level has no 'active' status");
  assert.match(page, /medhelp60EndsAtIso\(/);
});

// ── 11. i18n: every new admin string exists in BOTH languages, same keys ─────

const locale = (l: string) => JSON.parse(read(path.join(SRC, "locales", "admin", `${l}.json`)));
const leafKeys = (o: unknown, prefix = ""): string[] =>
  o && typeof o === "object"
    ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => leafKeys(v, prefix ? `${prefix}.${k}` : k))
    : [prefix];
const get = (o: unknown, p: string): unknown => p.split(".").reduce((x: unknown, k) => (x as Record<string, unknown> | undefined)?.[k], o);

test("i18n: members.access has the same keys in pt-BR and en, all non-empty", () => {
  const pt = locale("pt-BR");
  const en = locale("en");
  assert.deepEqual(leafKeys(pt.members.access).sort(), leafKeys(en.members.access).sort());
  for (const l of [pt, en]) for (const k of leafKeys(l.members.access)) assert.ok(String(get(l.members.access, k)).length > 2, k);
  for (const key of ["adminBell.membershipsWithoutLevel", "auditLog.actions.membership_access_extended"]) {
    assert.ok(typeof get(pt, key) === "string" && typeof get(en, key) === "string", key);
  }
});

test("i18n: every members.access / adminBell key the screens use exists in both languages", () => {
  const files = [
    "app/admin/members/members-client.tsx",
    "components/admin/member-detail-drawer.tsx",
    "components/admin/member-access-pill.tsx",
    "components/layout/admin-bell.tsx",
  ];
  const used = new Set<string>();
  for (const f of files) {
    const s = src(f);
    for (const m of s.matchAll(/["'`]((?:members\.access|adminBell)\.[A-Za-z0-9_.]+)["'`]/g)) used.add(m[1]);
  }
  assert.ok(used.size >= 10, `found ${used.size} keys`);
  for (const l of ["pt-BR", "en"]) {
    const d = locale(l);
    for (const k of used) assert.equal(typeof get(d, k), "string", `${l}: ${k}`);
  }
  // the error codes the drawer maps (members.access.errors.<code>) all have a message
  for (const code of ["forbidden", "invalid_date", "not_found", "not_60d", "failed", "has60d"]) {
    for (const l of ["pt-BR", "en"]) assert.equal(typeof get(locale(l), `members.access.errors.${code}`), "string", `${l}: ${code}`);
  }
});

test("i18n: the locale files still parse and keep their top-level sections (no key was assigned wholesale)", () => {
  const pt = locale("pt-BR");
  const en = locale("en");
  for (const k of ["members", "auditLog", "adminBell", "errors", "common"]) {
    assert.ok(k in pt && k in en, k);
    assert.ok(Object.keys(pt[k]).length > 3, `${k} lost keys`);
  }
  assert.ok(existsSync(path.join(SRC, "locales", "admin", "pt-BR.json")));
});
