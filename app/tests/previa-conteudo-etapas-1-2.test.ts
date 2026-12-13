// Pré-visualização nos editores de conteúdo — Etapas 1 e 2 (Karina 2026-12-10, msg 1a2613b1e88e6181).
// Test environment only. Covers: the shared draft helpers, the server-side refusal of every student-record write on
// the preview path (behaviour + every action), the preview route's gate, the editor's draft flow, Edição rápida never
// writing under a draft, and the publication function's guarantees (in place, retirados, versions, no delete).

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  isDraftEligible,
  isPreviewPath,
  normalizePayload,
  previewRouteFor,
  samePayload,
  snapshotChanges,
  PREVIEW_HEADER,
  type DraftPayload,
} from "@/lib/content-drafts/shared";
import { previewContentFrom } from "@/lib/content-drafts/preview-content";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const read = (...p: string[]) => readFileSync(path.join(...p), "utf8").split("\r\n").join("\n");
const src = (...p: string[]) => read(SRC, ...p);
const file = (...p: string[]) => pathToFileURL(path.join(ROOT, ...p)).href;
const patch = read(ROOT, "..", "schema-patch-previa-conteudo-etapa1.sql");

// ── the preview request, as the proxy marks it ────────────────────────────────
let previewHeader: string | null = "1";
let clientCalls = 0;
mock.module(file("node_modules", "next", "headers.js"), {
  namedExports: {
    headers: async () => ({ get: (k: string) => (k === PREVIEW_HEADER ? previewHeader : null) }),
    cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }),
  },
});
mock.module(file("src", "lib", "supabase", "server.ts"), {
  namedExports: {
    createClient: async () => {
      clientCalls++;
      throw new Error("a preview request must not reach the database");
    },
  },
});

mock.module(file("src", "lib", "access", "viewer-access.ts"), {
  namedExports: { getAccessScope: async () => "full" },
});
mock.module(file("src", "lib", "medhelp-60d.ts"), {
  namedExports: { get60dAccess: async () => ({ unlocked: true }) },
});
mock.module(file("src", "lib", "medhelp60", "cycle.ts"), {
  namedExports: { getD60Cycle: async () => null },
});
mock.module(file("src", "lib", "access", "page-access.ts"), {
  namedExports: { medhelp60MayOpenLesson: async () => true },
});

const payload = (over: Partial<DraftPayload["page"]> = {}, lessons?: DraftPayload["lessons"]): DraftPayload => ({
  page: {
    title: "Amenorreia Revalida Up",
    slug: "amenorreia-revalida-up",
    status: "publish",
    specialty_id: 4,
    track_id: null,
    view: "revalida-up",
    content_module_id: null,
    notes: null,
    ...over,
  },
  lessons: lessons ?? [{ id: 10, title: "Amenorreia", body_html: "<h2>x</h2>", audio_url: null }],
});

// ── 1. shared helpers ─────────────────────────────────────────────────────────

test("Etapa 2 scope: Resumos/Fórmula/RU (plain-content) and MedVoice/text lessons — never AudioCards, quizzes, flashcards or hubs", () => {
  assert.equal(isDraftEligible({ type: "plain-content", track_id: null }), true);
  assert.equal(isDraftEligible({ type: "text-lesson", track_id: 1 }), true); // MedVoice
  assert.equal(isDraftEligible({ type: "text-lesson", track_id: null }), true); // 60D / narrative lessons
  assert.equal(isDraftEligible({ type: "audio-lesson", track_id: 1 }), true);
  assert.equal(isDraftEligible({ type: "text-lesson", track_id: 2 }), false); // AudioCards → Etapa 4
  // Questões joined in Etapa 3 (tests/previa-conteudo-etapa3.test.ts).
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: null }), true);
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: 3 }), true); // Flashcards joined in Etapa 4
  assert.equal(isDraftEligible({ type: "blurb-nav-hub", track_id: null }), false);
});

test("the preview path is the only one marked; the route is per page id", () => {
  assert.equal(previewRouteFor(3654), "/app/previa-conteudo/3654");
  assert.equal(isPreviewPath("/app/previa-conteudo/3654"), true);
  assert.equal(isPreviewPath("/app/cirurgia-geral/cirurgia-geral-medvoice"), false);
  assert.equal(isPreviewPath("/app/previa-conteudo-x/1"), false);
  assert.equal(isPreviewPath(null), false);
});

test("payloads compare by content, not key order; empty audio is null", () => {
  const a = payload();
  const b = normalizePayload(JSON.parse(JSON.stringify({ lessons: a.lessons, page: { ...a.page } })) as DraftPayload);
  assert.equal(samePayload(a, b), true);
  const c = normalizePayload(payload({}, [{ id: 10, title: "Amenorreia", body_html: "<h2>x</h2>", audio_url: "" as unknown as null }]));
  assert.equal(c.lessons[0].audio_url, null);
  assert.equal(samePayload(a, payload({ title: "Outro" })), false);
});

test("the published-page-changed comparison names each change, and order", () => {
  const before = payload({}, [
    { id: 1, title: "A", body_html: "<p>a</p>", audio_url: null },
    { id: 2, title: "B", body_html: "<p>b</p>", audio_url: null },
    { id: 3, title: "C", body_html: "<p>c</p>", audio_url: null },
  ]);
  const after = payload({ title: "Novo título" }, [
    { id: 2, title: "B", body_html: "<p>b2</p>", audio_url: null },
    { id: 1, title: "A1", body_html: "<p>a</p>", audio_url: "https://x/a.mp3" },
    { id: 4, title: "D", body_html: "<p>d</p>", audio_url: null },
  ]);
  const ch = snapshotChanges(before, after);
  assert.ok(ch.some((c) => c.kind === "page" && c.field === "title" && c.after === "Novo título"));
  assert.ok(ch.some((c) => c.kind === "lesson" && c.lessonId === 2 && c.field === "body_html"));
  assert.ok(ch.some((c) => c.kind === "lesson" && c.lessonId === 1 && c.field === "title"));
  assert.ok(ch.some((c) => c.kind === "lesson" && c.lessonId === 1 && c.field === "audio_url"));
  assert.ok(ch.some((c) => c.kind === "lesson-added" && c.lessonId === 4));
  assert.ok(ch.some((c) => c.kind === "lesson-removed" && c.lessonId === 3));
  assert.ok(ch.some((c) => c.kind === "order"));
  assert.deepEqual(snapshotChanges(before, before), []);
});

test("preview content: draft lessons in order, new lessons addressable by a negative id", () => {
  const p = previewContentFrom(
    payload({}, [
      { id: 7, title: "Um", body_html: "<p>1</p>", audio_url: null },
      { id: null, title: "Nova", body_html: "<p>n</p>", audio_url: null },
    ]),
  );
  assert.equal(p.title, "Amenorreia Revalida Up");
  assert.deepEqual(p.lessons.map((l) => [l.id, l.position]), [[7, 1], [-2, 2]]);
});

// ── 2. nothing is recorded from the preview — enforced on the server ───────────

test("server: on the preview path a completion, an audio position, a flashcard answer, an error tag and a 60D tick are refused before any database access", async () => {
  previewHeader = "1";
  clientCalls = 0;
  const { recordLessonCompletion } = await import("@/actions/lesson-completions");
  const { saveLessonPosition } = await import("@/actions/lesson-progress");
  const { recordFlashcardAttempt } = await import("@/actions/flashcard-attempts");
  const { setQuizErrorTag } = await import("@/actions/quiz-attempts");
  const { setD60Check } = await import("@/actions/medhelp60");
  await recordLessonCompletion(509, 3654);
  await saveLessonPosition(509, 120);
  await recordFlashcardAttempt(1, "good" as never, "s");
  assert.deepEqual(await setQuizErrorTag("a" as never, null), { ok: false });
  assert.deepEqual(await setD60Check("k", true), { ok: false });
  assert.equal(clientCalls, 0, "no Supabase client was even created");
});

test("server: outside the preview the same action goes on to the database as before", async () => {
  previewHeader = null;
  clientCalls = 0;
  const { recordLessonCompletion } = await import("@/actions/lesson-completions");
  await assert.rejects(() => recordLessonCompletion(509, 3654), /must not reach the database/);
  assert.equal(clientCalls, 1);
  previewHeader = "1";
});

const GUARDED: Record<string, string[]> = {
  "lesson-completions.ts": ["recordLessonCompletion"],
  "lesson-progress.ts": ["saveLessonPosition"],
  "review.ts": ["gradeReviewItem", "enrollMemorecardReread", "suspendReviewItem", "setSimuladoQuestionReviewChoice", "setFormulaReviewChoice", "completeFormulaReread"],
  "review-mode.ts": ["concludeMemorecardReview", "concludeFormulaReview"],
  "flashcard-attempts.ts": ["recordFlashcardAttempt"],
  "flashcard-sm2.ts": ["updateFlashcardSM2"],
  "quiz-attempts.ts": ["setQuizErrorTag"],
  "medhelp60.ts": ["setD60Check"],
  "home-notifications.ts": ["setHomeNotificationsHidden"],
  "notifications.ts": ["markNotificationsRead", "markAllNotificationsRead", "dismissNotification"],
  "inline-edit.ts": ["updateScalarField", "updateQuizAnswerField"],
};

test("server: EVERY student-record write action refuses the preview first thing", () => {
  for (const [f, fns] of Object.entries(GUARDED)) {
    const s = src("actions", f);
    for (const fn of fns) {
      const start = s.indexOf(`export async function ${fn}(`);
      assert.ok(start >= 0, `${f}: ${fn}`);
      const bodyStart = s.indexOf("{\n", s.indexOf(")", start)) + 2;
      const firstLines = s.slice(bodyStart, bodyStart + 260);
      assert.match(firstLines, /if \(await isPreviewRequest\(\)\) (return|throw)/, `${f}: ${fn} must refuse the preview first`);
    }
  }
});

test("the proxy marks the preview path (page loads and Server Action posts) and strips the header everywhere else", () => {
  const s = src("proxy.ts");
  assert.match(s, /if \(isPreviewPath\(pathname\)\) request\.headers\.set\(PREVIEW_HEADER, "1"\);\n\s+else request\.headers\.delete\(PREVIEW_HEADER\);/);
  // before the mock-mode early return, so it holds in every mode
  assert.ok(s.indexOf("isPreviewPath(pathname)") < s.indexOf("if (MOCK_MODE) return"));
});

test("client: the components rendered in the preview skip their writes", () => {
  const checks: [string, RegExp][] = [
    ["lesson-complete-button.tsx", /if \(!preview\) recordLessonCompletion\(/],
    ["lesson-sidebar.tsx", /if \(!preview\) recordLessonCompletion\(/],
    ["page-complete-footer.tsx", /if \(!preview\) recordLessonCompletion\(/],
    ["page-complete-footer.tsx", /if \(preview \|\| !rereadDue/],
    ["page-complete-footer.tsx", /if \(preview\) return; \/\/ content preview/],
    ["revalida-up-slides.tsx", /if \(!preview\) recordLessonCompletion\(/],
    ["audio-player-engine.ts", /if \(!previewRef\.current\) saveLessonPosition\(lessonIdRef\.current, now\)/],
    ["audio-player-engine.ts", /if \(!previewRef\.current\) saveLessonPosition\(lessonIdRef\.current, audio\.currentTime\)/],
    ["quiz-player.tsx", /if \(!USE_MOCK_DATA && !preview\) \{/],
    ["flashcard-player.tsx", /if \(preview\) return;\n\s+writes\.current/],
    ["memorecards-viewer.tsx", /if \(preview\) return; \/\/ content preview/],
  ];
  for (const [f, re] of checks) assert.match(src("components", "content", f), re, f);
  assert.match(src("components", "layout", "voltar-button.tsx"), /if \(preview\) \{\n\s+window\.dispatchEvent\(new CustomEvent\("mhs:preview-blocked"\)\);\n\s+return;/);
});

// ── 3. the preview route ───────────────────────────────────────────────────────

test("preview route: content administrators only (everyone else, a student with the link included, gets a 404)", () => {
  const s = src("app", "app", "previa-conteudo", "[pageId]", "page.tsx");
  const gate = s.indexOf("if (!role || !CONTENT_ROLES.includes(role)) notFound();");
  assert.ok(gate > 0);
  assert.match(s, /const CONTENT_ROLES = \["super_admin", "content_admin"\];/);
  assert.ok(gate < s.indexOf('from("content_drafts")'), "the draft is read only after the gate");
  assert.match(s, /if \(!page \|\| !isDraftEligible\(page\)\) notFound\(\);/);
  assert.match(s, /robots: \{ index: false, follow: false \}/);
  // the same view as the student page, in preview mode, with no edit mode and the guard
  assert.match(s, /<PreviewModeProvider>\n\s+<EditModeProvider initialEnabled=\{false\}>\n\s+<PreviewGuard \/>\n\s+<ContentPageView/);
  assert.match(s, /search=\{\{ s: search\.s(, grupo: search\.grupo)? \}\}/, "no review, Revisão-session or Meu Plano context reaches the preview");
});

test("preview view: no visit tracking, titles not editable; the student route never reads a draft", () => {
  const v = src("components", "content", "content-page-view.tsx");
  assert.match(v, /\{!preview && <PageTracker pageId=\{page\.id\} \/>\}/);
  assert.match(v, /readOnly=\{!!preview\}/);
  const route = src("app", "app", "[specialty]", "[slug]", "page.tsx");
  assert.doesNotMatch(route, /content_drafts|preview=/);
  assert.match(route, /<ContentPageView page=\{page\} specialty=\{specialty\} search=\{search\} only60d=\{only60d\} \/>/);
  // the renderers read no viewer data in the preview
  for (const f of ["plain-content-renderer.tsx", "revalida-up-renderer.tsx", "text-lesson-renderer.tsx"]) {
    assert.match(src("components", "content", f), /if \(!USE_MOCK_DATA && !preview\) \{/, f);
  }
});

test("preview frame: the admin bar is left out; light/dark is applied without saving the admin's preference", () => {
  assert.match(src("app", "app", "layout.tsx"), /\{!inPreview && <AdminBarServer \/>\}/);
  const tp = src("components", "theme", "theme-provider.tsx");
  assert.match(tp, /const r = previewForcedTheme\(pathname\) \?\? \(locked \? "dark" : resolve\(theme\)\);/);
  assert.doesNotMatch(tp.slice(tp.indexOf("function previewForcedTheme"), tp.indexOf("function applyClass")), /localStorage/);
  const init = read(ROOT, "public", "theme-init.js");
  assert.match(init, /p\.indexOf\("\/app\/previa-conteudo\/"\) === 0/);
});

test("preview frame: Karina's texts, the three widths and both themes", () => {
  const pt = JSON.parse(src("locales", "admin", "pt-BR.json")).pageEdit.draft;
  assert.equal(pt.frameAdminOnly, "Visível apenas ao administrador");
  assert.equal(pt.frameNote, "O conteúdo original continua publicado. Nenhuma alteração está visível aos alunos.");
  assert.equal(pt.frameBack, "Voltar à edição");
  assert.equal(pt.publish, "Salvar e publicar");
  assert.equal(pt.preview, "Pré-visualizar");
  assert.equal(pt.cancel, "Cancelar alterações");
  assert.equal(pt.statusSaving, "Salvando rascunho...");
  assert.equal(pt.statusSaved, "Rascunho salvo");
  assert.equal(pt.statusUnpublished, "Alterações não publicadas");
  const en = JSON.parse(src("locales", "admin", "en.json")).pageEdit.draft;
  assert.deepEqual(Object.keys(en).sort(), Object.keys(pt).sort());
  const frame = src("app", "admin", "pages", "[id]", "previa", "preview-frame-client.tsx");
  for (const w of ["width: 1280", "width: 820", "width: 390"]) assert.ok(frame.includes(w), w);
  assert.match(frame, /\?tema=\$\{tema\}/);
});

// ── 4. editor: autosave to the draft; Edição rápida never writes under it ───────

test("editor: lesson pages autosave to the draft and offer Cancelar / Pré-visualizar / Salvar e publicar; other pages keep their Save", () => {
  const e = src("app", "admin", "pages", "[id]", "edit", "edit-client.tsx");
  assert.match(e, /const r = await saveContentDraft\(page\.id, payload, revisionRef\.current\);/);
  assert.match(e, /r\.error === "DRAFT_CHANGED" \|\| r\.error === "NOT_FOUND" \? "conflict" : "error"/);
  assert.match(e, /const r = await discardContentDraft\(page\.id, revisionRef\.current\);/);
  assert.match(e, /router\.push\(`\/admin\/pages\/\$\{page\.id\}\/previa`\)/);
  assert.match(e, /\{!draftEligible && <div className="sticky bottom-4/);
  assert.match(e, /window\.addEventListener\("beforeunload", onBeforeUnload\)/);
  // the old direct writes run only for pages outside the draft flow
  const direct = e.slice(e.indexOf("async function handleSaveAll()"), e.indexOf("function pendingHeadingChanges"));
  assert.match(direct, /updateLessons\(/);
  assert.match(e, /if \(draftEligible\) \{\n\s+void startPublish\(\);\n\s+return;\n\s+\}/);
  const page = src("app", "admin", "pages", "[id]", "edit", "page.tsx");
  assert.match(page, /from\("content_drafts"\)/);
});

test("save is compare-and-set on the revision (two tabs never overwrite each other) and the base is read on the server", () => {
  // Since Etapa 5 the Editor completo's autosave and the Edição rápida write through the same two functions
  // (lib/content-drafts/draft-store.ts), so neither can overwrite the other.
  const a = src("actions", "content-drafts.ts");
  const store = src("lib", "content-drafts", "draft-store.ts");
  assert.match(store, /\.eq\("page_id", pageId\)\n\s+\.eq\("revision", expectedRevision\)/);
  assert.match(a, /admin\.rpc\("content_page_snapshot", \{ p_page_id: pageId \}\)/);
  assert.doesNotMatch(a, /base: payload|base: clean/);
  assert.match(store, /if \(error\.code === "23505"\)/);
  assert.match(a, /return insertDraft\(admin, pageId, clean, base, editor\.userId, now\);/);
  assert.match(a, /return updateDraft\(admin, pageId, next, expectedRevision, editor\.userId, now\);/);
});

test("the old direct saves refuse a page that has a draft; Edição rápida writes INTO it (Etapa 5)", () => {
  const ie = src("actions", "inline-edit.ts");
  // The direct path keeps its guard (a page that takes no draft in the app cannot have one; defense in depth) ...
  assert.match(ie, /if \(await pageHasDraft\(table, id\)\) return \{ ok: false, error: "PAGE_HAS_DRAFT" \};/);
  // ... checked before any direct write or audit
  assert.ok(ie.indexOf("pageHasDraft(table, id)") < ie.indexOf("await writeAudit(user.id, {\n    table,"));
  // ... and the draft fields of a draft-eligible page go to the draft instead (tests/previa-conteudo-etapa5.test.ts)
  assert.match(ie, /if \(isDraftField\(table, field\)\) \{\n\s+const target = await draftTarget\(table, id\);/);
  assert.match(src("components", "admin", "editable-text.tsx"), /if \(!res\.ok\) \{/);
  const adm = src("actions", "admin.ts");
  assert.match(adm, /export async function updateLessons[\s\S]{0,140}if \(await pageHasContentDraft\(pageId\)\) throw new Error\("PAGE_HAS_DRAFT"\);/);
  assert.match(adm, /export async function savePageBody[\s\S]{0,140}if \(await pageHasContentDraft\(pageId\)\) throw new Error\("PAGE_HAS_DRAFT"\);/);
  assert.match(adm, /export async function updatePageMetadata[\s\S]{0,140}if \(await pageHasContentDraft\(pageId\)\) return \{ ok: false as const, error: "PAGE_HAS_DRAFT" as const \};/);
});

// ── 5. publication (schema patch) ──────────────────────────────────────────────

test("patch: only new tables and functions, server-only, nothing granted to the browser", () => {
  assert.match(patch, /CREATE TABLE IF NOT EXISTS public\.content_drafts/);
  assert.match(patch, /CREATE TABLE IF NOT EXISTS public\.content_versions/);
  assert.match(patch, /ALTER TABLE public\.content_drafts ENABLE ROW LEVEL SECURITY;/);
  assert.match(patch, /ALTER TABLE public\.content_versions ENABLE ROW LEVEL SECURITY;/);
  assert.match(patch, /REVOKE ALL ON public\.content_drafts FROM anon, authenticated;/);
  assert.doesNotMatch(patch, /ALTER TABLE public\.(lessons|pages)\b/);
  assert.doesNotMatch(patch, /GRANT [^;]* TO (anon|authenticated)/);
  assert.match(patch, /SET LOCAL lock_timeout = '3s';/);
});

test("publish: one transaction, stale revision and unseen published changes stop it, lessons updated in place, removed ones retired — never deleted", () => {
  const fn = patch.slice(patch.indexOf("CREATE OR REPLACE FUNCTION public.content_draft_publish"), patch.indexOf("-- ── 5."));
  assert.match(fn, /pg_advisory_xact_lock\(hashtext\('content_draft'\), p_page_id::integer\)/);
  assert.match(fn, /IF d\.revision <> p_revision THEN/);
  assert.match(fn, /IF live IS DISTINCT FROM coalesce\(p_accept_live, d\.base\) THEN/);
  assert.match(fn, /retired_slug := 'retirados-' \|\| pg\.slug;/);
  assert.match(fn, /INSERT INTO content_versions/);
  assert.doesNotMatch(fn, /DELETE FROM lessons|DELETE FROM pages/);
  assert.match(fn, /DELETE FROM content_drafts WHERE page_id = p_page_id;/);
  // a generated AudioCard keeps its title and transcript (single source)
  assert.match(fn, /IF generated THEN[\s\S]{0,260}audio_url = nullif\(item ->> 'audio_url', ''\)/);
  // restore goes through a draft, never straight to the published rows
  const restore = patch.slice(patch.indexOf("CREATE OR REPLACE FUNCTION public.content_version_to_draft"));
  assert.match(restore, /INSERT INTO content_drafts/);
  assert.doesNotMatch(restore.slice(0, restore.indexOf("$$;")), /UPDATE lessons|UPDATE pages/);
});

test("Revalida Up: a page saved by the full editor keeps one slide per theme (<hr class> and attributes accepted)", async () => {
  const { splitCaiuNaProva } = await import("@/lib/revalida-up-split");
  const seed =
    "<h2>CaiuNaProva – Tema</h2>\n<h3>① A</h3>\n<ul><li>a</li></ul>\n<blockquote><p>PA</p></blockquote>\n<hr>\n<h3>② B</h3>\n<ul><li>b</li></ul>\n<blockquote><p>PB</p></blockquote>\n<hr>";
  const editor =
    '<h2>CaiuNaProva – Tema</h2><h3>① A</h3><ul><li>a</li></ul><blockquote><p>PA</p></blockquote><hr class="my-4 border-border"><h3 style="color: x">② B</h3><ul><li>b</li></ul><blockquote class="q"><p>PB</p></blockquote><hr/>';
  for (const html of [seed, editor]) {
    const slides = splitCaiuNaProva(html);
    assert.equal(slides.length, 2);
    assert.match(slides[0].heading, /① A/);
    assert.match(slides[1].heading, /② B/);
    assert.match(slides[1].padrao ?? "", /PB/);
    assert.doesNotMatch(slides[1].clues, /<h3|<blockquote/);
  }
  // <header>/<hra…> are not dividers
  assert.equal(splitCaiuNaProva("<h3>A</h3><p><header>x</header></p>").length, 1);
});

// ── final checks before production (Karina 2026-12-10, msg 1a2618fdc7cdc981) ──────────────────────────────────
test("final checks 3: Pré-visualizar and Salvar e publicar save the latest state first and stop when the save fails", () => {
  const e = src("app", "admin", "pages", "[id]", "edit", "edit-client.tsx");
  const saveNow = e.slice(e.indexOf("const saveNow = useCallback("), e.indexOf("}, [currentPayload, runSave]);"));
  assert.match(saveNow, /clearTimeout\(autosaveTimerRef\.current\)/);
  assert.match(saveNow, /latestRef\.current = currentPayload;/);
  assert.match(saveNow, /return runSave\(\);/);
  for (const fn of ["async function openPreview()", "async function startPublish()"]) {
    const body = e.slice(e.indexOf(fn), e.indexOf(fn) + 400);
    assert.match(body, /const ok = await saveNow\(\);\n\s+if \(!ok\) return;/, fn);
  }
  // one save at a time: a save in progress is awaited before the next one starts
  assert.match(e, /const runSave = useCallback\(async \(\): Promise<boolean> => \{\n\s+while \(inFlightRef\.current\) await inFlightRef\.current;/);
});

test("final checks 3: Cancelar alterações cancels the pending autosave and no save starts while discarding", () => {
  const e = src("app", "admin", "pages", "[id]", "edit", "edit-client.tsx");
  const discard = e.slice(e.indexOf("async function confirmDiscard()"), e.indexOf("async function startPublish()"));
  const on = discard.indexOf("discardingRef.current = true;");
  assert.ok(on >= 0 && on < discard.indexOf("clearTimeout(autosaveTimerRef.current)"));
  assert.ok(discard.indexOf("clearTimeout(autosaveTimerRef.current)") < discard.indexOf("while (inFlightRef.current) await inFlightRef.current;"));
  // a discard that fails gives the editor back
  assert.match(discard, /else \{\n\s+discardingRef\.current = false;/);
  // runSave refuses to start once discarding
  assert.match(e, /while \(inFlightRef\.current\) await inFlightRef\.current;\n\s+if \(discardingRef\.current\) return false;/);
  // the autosave timer is the one the editor can cancel
  assert.match(e, /autosaveTimerRef\.current = timer;/);
});

test("final checks: opening a single-body page whose stored body title differs from the page title creates no draft", () => {
  const e = src("app", "admin", "pages", "[id]", "edit", "edit-client.tsx");
  const pub = e.slice(e.indexOf("const publishedPayload"), e.indexOf("const [hasDraft, setHasDraft]"));
  assert.match(pub, /title: showBody && i === 0 \? page\.title\.trim\(\) \|\| page\.title : l\.title/);
  assert.match(pub, /showBody && lessons\.length === 0/);
  assert.match(pub, /\[page, originalStatus, lessons, showBody(, questionDraft, publishedQuestions)?(, deckDraft, publishedDeck)?\]/);
});

test("final checks 1: an audio upload is a new file under an unguessable name; the storage base is configurable for the isolated test", () => {
  const a = src("actions", "admin.ts");
  assert.match(a, /const BUNNY_CDN_BASE = \(process\.env\.BUNNY_CDN_BASE \|\| "https:\/\/medhelpspace\.b-cdn\.net"\)/);
  assert.match(a, /admin-audio\/\$\{pageSlug\}\/\$\{Date\.now\(\)\}-\$\{globalThis\.crypto\.randomUUID\(\)\.replace\(\/-\/g, ""\)\}-\$\{filename\}/);
  const store = read(ROOT, "..", "scripts", "armazenamento-teste-audio.js");
  assert.match(store, /AccessKey/);
});
