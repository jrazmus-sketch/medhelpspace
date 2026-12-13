// Pré-visualização nos editores de conteúdo — Etapa 6: histórico de versões e restauração (plano aprovado por Karina,
// autorizado só no ambiente de teste em 2026-12-12). Covers: what a "version" is (the page as that publication
// published it; version 0 = the original), the history list and its texts, the same preview in a version mode that
// reads only, the restore flow (never publishes: it makes a draft), the database function's guarantees and the
// edge cases it decides (retired lessons, questions that left, ineligible versions, answer keys). The database
// behaviour itself is run by scripts/previa-etapa6-cenarios.js on the test databases.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { formatDateTimeBR } from "@/lib/br-date";
import { isDraftEligible, normalizePayload, type DraftPayload } from "@/lib/content-drafts/shared";
import {
  ORIGINAL_VERSION,
  parseVersionParam,
  restoreErrorFrom,
  restoreReportFrom,
  summarizeRestore,
  versionKindOf,
  versionPreviewQuery,
} from "@/lib/content-drafts/versions";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const read = (...p: string[]) => readFileSync(path.join(...p), "utf8").split("\r\n").join("\n");
const src = (...p: string[]) => read(SRC, ...p);
/** The code without its comments, for "this file never does X" checks (a comment may still name X). */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const patch = read(ROOT, "..", "schema-patch-previa-conteudo-etapa6.sql");
const rollback = read(ROOT, "..", "schema-patch-previa-conteudo-etapa6-rollback.sql");

const meta = { title: "Resumo", slug: "resumo", status: "publish" as const, specialty_id: 1, track_id: null, view: "resumos", content_module_id: null, notes: null };
const lesson = (id: number | null, title = `Aula ${id}`, body = `<p>${title}</p>`) => ({ id, title, body_html: body, audio_url: null });
const ans = (correctIdx: number, texts = ["(A) a", "(B) b", "(C) c", "(D) d"]) => texts.map((t, i) => ({ text: t, correct: i === correctIdx, feedback: "" }));
const q = (id: number | null, correctIdx = 0, explanation = "<p>x</p>") => ({
  id,
  question: `<p>Enunciado ${id}</p>`,
  answers: ans(correctIdx),
  media_url: null,
  explanation_html: explanation,
});
const page = (lessons: ReturnType<typeof lesson>[], extra: Partial<DraftPayload> = {}): DraftPayload =>
  normalizePayload({ page: meta, lessons, ...extra });

// ── what a version is ──────────────────────────────────────────────────────────────────────────────────────────

test("?versao is a whole number ≥ 0: anything else is not a version (the preview 404s on it)", () => {
  assert.equal(parseVersionParam("3"), 3);
  assert.equal(parseVersionParam("0"), ORIGINAL_VERSION);
  assert.equal(parseVersionParam(["2", "9"]), 2);
  for (const bad of [undefined, null, "", "-1", "1.5", "abc", "1; drop", "1234567"]) assert.equal(parseVersionParam(bad as string | undefined), null, String(bad));
  assert.equal(versionPreviewQuery(4), "versao=4");
});

test("the kind of a version: edição, restauração da versão N / do original, correção de gabarito em cópia", () => {
  assert.deepEqual(versionKindOf("editor", null), { kind: "editor" });
  assert.deepEqual(versionKindOf("restore", 2), { kind: "restore", from: 2 });
  assert.deepEqual(versionKindOf("restore", 0), { kind: "restore", from: 0 });
  assert.deepEqual(versionKindOf("restore", null), { kind: "restore", from: 0 });
  assert.deepEqual(versionKindOf("gabarito_copia", null), { kind: "gabarito_copia" });
});

test("dates are shown in Brasília time (not the server's UTC)", () => {
  assert.equal(formatDateTimeBR("2026-12-12T02:20:13.098Z"), "11/12/2026 23:20");
  assert.equal(formatDateTimeBR("2026-12-10T21:08:16.155Z"), "10/12/2026 18:08");
  assert.equal(formatDateTimeBR("2026-12-12T03:00:00Z"), "12/12/2026 00:00", "midnight is 00:00, not 24:00");
  assert.equal(formatDateTimeBR(null), "");
  assert.equal(formatDateTimeBR("not a date"), "");
});

test("a database refusal becomes a known code; anything else is a plain failure", () => {
  for (const c of ["NOT_ELIGIBLE", "DRAFT_EXISTS", "NO_VERSION", "SAME_AS_PUBLISHED", "VERSION_NOT_RESTORABLE", "NOTHING_RESTORABLE"]) {
    assert.equal(restoreErrorFrom(c), c);
  }
  assert.equal(restoreErrorFrom("something odd"), "FAILED");
  assert.equal(restoreErrorFrom(undefined), "FAILED");
});

test("the restore report: ids and positions become numbers, unknown places become 'removed'", () => {
  const r = restoreReportFrom({
    lessons_returning: [{ id: "7", title: "Volta" }],
    lessons_recreated: [{ title: "Nova" }],
    questions_skipped: [{ position: "3", id: "55", question: "Q?", where: "archived" }, { position: 4, id: null, question: "R?", where: "whatever" }],
    slug_taken: true,
  });
  assert.deepEqual(r.lessonsReturning, [{ id: 7, title: "Volta" }]);
  assert.deepEqual(r.lessonsRecreated, [{ title: "Nova" }]);
  assert.deepEqual(r.questionsSkipped.map((x) => [x.position, x.id, x.where]), [[3, 55, "archived"], [4, null, "removed"]]);
  assert.equal(r.slugTaken, true);
  assert.deepEqual(restoreReportFrom({}).questionsSkipped, []);
});

// ── what a restore would change (the confirmation's counts) ─────────────────────────────────────────────────────

test("summary: lessons edited / coming back / leaving, fields and order", () => {
  const live = page([lesson(1, "A"), lesson(2, "B"), lesson(3, "C")]);
  const target = page([lesson(2, "B"), lesson(1, "A2"), lesson(9, "Volta"), lesson(null, "Recriada")], { page: { ...meta, title: "Outro", notes: "n" } });
  const s = summarizeRestore(live, target);
  assert.deepEqual(s.pageFields.sort(), ["notes", "title"]);
  assert.equal(s.lessonsEdited, 1, "lesson 1's title and body changed: one lesson");
  assert.equal(s.lessonsAdded, 2, "one lesson back from the retirados page + one recreated (no id)");
  assert.equal(s.lessonsRemoved, 1, "lesson 3 leaves");
  assert.equal(s.reordered, true);
});

test("summary: questions edited / leaving, and the answer-key changes the publication will ask to confirm", () => {
  const live = page([], { questions: [q(1, 0), q(2, 1), q(3, 2, "<p>a</p>")] });
  const target = page([], { questions: [q(1, 2), q(3, 2, "<p>b</p>")] });
  const s = summarizeRestore(live, target);
  assert.equal(s.keyChanges, 1, "question 1: the correct alternative moves from A to C");
  assert.equal(s.questionsEdited, 2, "question 1 (alternatives) and question 3 (comment)");
  assert.equal(s.questionsRemoved, 1, "question 2 is not in the version");
  // only the written letter moved with the alternative (same correct text): not a key change
  const reordered = page([], { questions: [{ ...q(1, 1), answers: [{ text: "(A) b", correct: true, feedback: "" }, { text: "(B) a", correct: false, feedback: "" }] }] });
  const base = page([], { questions: [{ ...q(1, 0), answers: [{ text: "(A) a", correct: false, feedback: "" }, { text: "(B) b", correct: true, feedback: "" }] }] });
  assert.equal(summarizeRestore(base, reordered).keyChanges, 0);
});

test("summary: an annulment mark that changes is counted apart", () => {
  const live = page([], { questions: [{ ...q(1), annulled: false }] });
  const target = page([], { questions: [{ ...q(1), annulled: true }] });
  const s = summarizeRestore(live, target);
  assert.equal(s.annulmentChanges, 1);
  assert.equal(s.questionsEdited, 0);
});

// ── the database function ───────────────────────────────────────────────────────────────────────────────────────

test("patch: additive — two new functions, no table touched, server only", () => {
  assert.match(patch, /CREATE OR REPLACE FUNCTION public\.content_page_draft_eligible\(p_type text, p_track_id bigint, p_slug text\)/);
  assert.match(patch, /CREATE OR REPLACE FUNCTION public\.content_version_restore_to_draft\(\s*p_page_id bigint, p_version integer, p_user uuid, p_dry_run boolean DEFAULT false\)/);
  assert.doesNotMatch(patch, /CREATE TABLE|ALTER TABLE|DROP TABLE|DROP FUNCTION|CREATE OR REPLACE FUNCTION public\.content_draft_publish|CREATE OR REPLACE FUNCTION public\.content_version_to_draft/);
  assert.doesNotMatch(patch, /GRANT [^;]* TO (anon|authenticated|PUBLIC)/);
  assert.match(patch, /REVOKE ALL ON FUNCTION public\.content_version_restore_to_draft\(bigint, integer, uuid, boolean\) FROM PUBLIC, anon, authenticated;/);
  assert.match(patch, /GRANT EXECUTE ON FUNCTION public\.content_version_restore_to_draft\(bigint, integer, uuid, boolean\) TO service_role;/);
  assert.match(patch, /SET LOCAL lock_timeout = '3s';/);
  assert.match(patch, /^BEGIN;/m);
  assert.match(patch, /^COMMIT;/m);
  assert.match(patch, /schema-patch-previa-conteudo-etapa1\.sql and -etapa3\.sql must be installed first/);
});

test("restore function: writes only a draft (never published rows, never versions), under the page lock, refusing an open draft", () => {
  const fn = patch.slice(patch.indexOf("CREATE OR REPLACE FUNCTION public.content_version_restore_to_draft"), patch.indexOf("REVOKE ALL ON FUNCTION public.content_page_draft_eligible"));
  assert.match(fn, /pg_advisory_xact_lock\(hashtext\('content_draft'\), p_page_id::integer\)/);
  assert.match(fn, /IF EXISTS \(SELECT 1 FROM content_drafts WHERE page_id = p_page_id\) THEN\s+RETURN jsonb_build_object\('ok', false, 'error', 'DRAFT_EXISTS'\)/);
  assert.doesNotMatch(fn, /UPDATE |DELETE FROM|INSERT INTO (lessons|pages|quiz_questions|content_versions|quiz_answer_key_changes)/);
  assert.equal((fn.match(/INSERT INTO content_drafts/g) ?? []).length, 1);
  // a dry run writes nothing
  assert.match(fn, /IF NOT p_dry_run THEN\s+INSERT INTO content_drafts/);
  // the draft's base is the page as published NOW and the draft is marked as a restore
  assert.match(fn, /payload \|\| jsonb_build_object\('restored_from', p_version\), live, 1, p_user, p_user/);
});

test("restore function: version N is the AFTER of publication N; version 0 is the BEFORE of the first one", () => {
  const fn = patch.slice(patch.indexOf("CREATE OR REPLACE FUNCTION public.content_version_restore_to_draft"));
  assert.match(fn, /IF p_version = 0 THEN\s+SELECT \* INTO v FROM content_versions WHERE page_id = p_page_id ORDER BY version LIMIT 1;\s+target := v\.before_snapshot;/);
  assert.match(fn, /target := v\.after_snapshot;/);
  assert.match(patch, /A history entry "v N" is the page as it was PUBLISHED BY publication N = content_versions\.after_snapshot/);
});

test("restore function: the edge cases — retired lessons return by id, vanished ones are recreated, questions that left never come back", () => {
  const fn = patch.slice(patch.indexOf("CREATE OR REPLACE FUNCTION public.content_version_restore_to_draft"));
  // a lesson on the page's retirados page comes back with its id; no row, or another page's row → a new lesson (id null)
  assert.match(fn, /WHEN retired_page IS NOT NULL AND l\.page_id = retired_page THEN 'return'/);
  assert.match(fn, /WHEN l\.id IS NULL THEN 'recreate'/);
  assert.match(fn, /ELSE 'recreate' END AS kind/);
  assert.match(fn, /item \|\| '\{"id": null\}'::jsonb/);
  // questions: only those still on THIS page; archived / moved / removed are reported and left out
  assert.match(fn, /\(s\.qid IS NULL OR \(q\.id IS NOT NULL AND q\.page_id = p_page_id\)\) AS here/);
  assert.match(fn, /'archived'[\s\S]{0,200}'moved'[\s\S]{0,120}'removed'/);
  // the restore never empties a question page by itself
  assert.match(fn, /IF had_q > 0 AND jsonb_array_length\(new_quest\) = 0 THEN\s+RETURN jsonb_build_object\('ok', false, 'error', 'NOTHING_RESTORABLE'/);
  // nothing to restore
  assert.match(fn, /IF payload IS NOT DISTINCT FROM live THEN\s+RETURN jsonb_build_object\('ok', false, 'error', 'SAME_AS_PUBLISHED'\)/);
  // a version that would make the page ineligible or change its kind
  assert.match(fn, /content_page_draft_eligible\(pg\.type::text, t_track, t_slug\) OR \(target \? 'questions'\) <> \(live \? 'questions'\)/);
  // the answer key is NOT decided here: no key logic, no log table
  assert.doesNotMatch(fn, /quiz_answer_key|exam_questions|KEY_CHANGE/);
});

test("the SQL eligibility twin says what isDraftEligible says", () => {
  const fn = patch.slice(patch.indexOf("CREATE OR REPLACE FUNCTION public.content_page_draft_eligible"), patch.indexOf("-- ── 2."));
  assert.match(fn, /WHEN 'plain-content' THEN true/);
  assert.match(fn, /WHEN 'text-lesson'\s+THEN p_track_id IS DISTINCT FROM 2/);
  assert.match(fn, /WHEN 'audio-lesson'\s+THEN p_track_id IS DISTINCT FROM 2/);
  // Flashcards decks joined in Etapa 4: only the arquivo and retirados pages are left out of h5p-quiz.
  assert.match(fn, /WHEN 'h5p-quiz'\s+THEN coalesce\(p_slug, ''\) <> 'questoes-arquivadas'[\s\S]*<> 'retirados-'/);
  assert.match(fn, /ELSE false/);
  // the TypeScript side, for the same matrix
  assert.equal(isDraftEligible({ type: "plain-content", track_id: null, slug: "x" }), true);
  assert.equal(isDraftEligible({ type: "audio-lesson", track_id: 2, slug: "x" }), false);
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: 3, slug: "x" }), true);
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: 3, slug: "retirados-x" }), false);
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: null, slug: "questoes-arquivadas" }), false);
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: null, slug: "retirados-x" }), false);
  assert.equal(isDraftEligible({ type: "blurb-nav-hub", track_id: null, slug: "x" }), false);
});

test("rollback: removes only the two functions; the Etapa 1 and 3 functions are left alone", () => {
  assert.match(rollback, /DROP FUNCTION IF EXISTS public\.content_version_restore_to_draft\(bigint, integer, uuid, boolean\);/);
  assert.match(rollback, /DROP FUNCTION IF EXISTS public\.content_page_draft_eligible\(text, bigint, text\);/);
  assert.doesNotMatch(rollback, /content_draft_publish|content_version_to_draft|content_versions|content_drafts/);
});

// ── the restore action ──────────────────────────────────────────────────────────────────────────────────────────

test("restore action: content roles only, eligible page, a draft — never a publication; every result is returned, not thrown", () => {
  const full = src("actions", "content-versions.ts");
  const a = code(full);
  assert.match(full, /^"use server";/);
  assert.match(a, /const CONTENT_ROLES = \["super_admin", "content_admin"\];/);
  assert.match(a, /const editor = await requireContentEditor\(\);\n\s+if \(!editor\) return \{ ok: false, error: "NOT_ALLOWED" \};/);
  assert.match(a, /isDraftEligible\(page as/);
  assert.match(a, /"content_version_restore_to_draft", \{[\s\S]{0,160}p_dry_run: false/);
  assert.doesNotMatch(a, /content_draft_publish|\.from\("lessons"\)|\.from\("pages"\)\s*\.(update|insert|delete)|\.from\("quiz_questions"\)/);
  assert.doesNotMatch(a, /\bthrow\b/, "Server Action errors are redacted in production: results are returned");
  assert.match(a, /action: "content_version_restored_to_draft"/);
  // only async exports in a "use server" file
  const exported = [...a.matchAll(/^export (async )?(function|const|type|class) (\w+)/gm)];
  assert.ok(exported.length > 0 && exported.every((m) => m[1] === "async " && m[2] === "function"), "only async functions are exported");
});

test("the restore dialog calls the action and sends the editor to the Editor completo (the draft is published from there)", () => {
  const d = src("components", "admin", "content-draft", "restore-dialog.tsx");
  assert.match(d, /const res = await restoreContentVersion\(pageId, version\);/);
  assert.match(d, /window\.location\.assign\(`\/admin\/pages\/\$\{pageId\}\/edit`\)/);
  assert.match(d, /RESTORE_ERROR_TEXT\[res\.error\]/);
  assert.doesNotMatch(d, /publishContentDraft/);
  // every refusal has its own admin text, in both languages (the dialog and the frame show them)
  const v = src("lib", "content-drafts", "versions.ts");
  const table = v.slice(v.indexOf("export const RESTORE_ERROR_TEXT"), v.indexOf("const KNOWN_ERRORS"));
  const codes = ["NOT_ALLOWED", "NOT_ELIGIBLE", "DRAFT_EXISTS", "NO_VERSION", "SAME_AS_PUBLISHED", "VERSION_NOT_RESTORABLE", "NOTHING_RESTORABLE", "FAILED"];
  for (const e of codes) assert.match(table, new RegExp(`${e}: "error\\w+"`), `an error text for ${e}`);
  const pt = JSON.parse(src("locales", "admin", "pt-BR.json")).pageEdit.history;
  for (const m of table.matchAll(/: "(error\w+)"/g)) assert.ok(m[1] in pt, m[1]);
  assert.match(src("app", "admin", "pages", "[id]", "previa", "preview-frame-client.tsx"), /RESTORE_ERROR_TEXT\[version\.plan\.error\]/);
});

// ── the history page and the version preview ────────────────────────────────────────────────────────────────────

test("history page: content roles only, draft-eligible pages only, newest first with the original last", () => {
  const p = src("app", "admin", "pages", "[id]", "historico", "page.tsx");
  const gate = p.indexOf("if (!role || !CONTENT_ROLES.includes(role)) notFound();");
  assert.ok(gate > 0 && gate < p.indexOf("createAdminClient()"), "the service-role client is created after the role check");
  assert.match(p, /const CONTENT_ROLES = \["super_admin", "content_admin"\];/);
  assert.match(p, /if \(!page \|\| !isDraftEligible\(page as/);
  const server = src("lib", "content-drafts", "versions-server.ts");
  assert.match(server, /\.order\("version", \{ ascending: false \}\)/);
  assert.match(server, /version: ORIGINAL_VERSION,\n\s+kind: \{ kind: "original" \}/);
  assert.match(server, /formatDateTimeBR\(r\.published_at\)/);
  assert.match(server, /current: i === 0 && newestIsCurrent/);
  // the loaders only read
  assert.doesNotMatch(server, /\.insert\(|\.update\(|\.delete\(|\.upsert\(/);
});

test("history list: every row opens the SAME preview (?versao=N); the empty state says when the history starts", () => {
  const c = src("app", "admin", "pages", "[id]", "historico", "history-client.tsx");
  assert.match(c, /href=\{`\/admin\/pages\/\$\{pageId\}\/previa\?versao=\$\{e\.version\}`\}/);
  assert.match(c, /data-testid="history-empty"/);
  assert.match(c, /e\.when/);
  assert.match(c, /e\.author/);
  assert.match(c, /hasDraft &&/, "the open-draft note");
  const pt = JSON.parse(src("locales", "admin", "pt-BR.json")).pageEdit.history;
  assert.equal(pt.empty, "O histórico começa na primeira publicação feita com o novo editor. Ainda não há versões guardadas desta página.");
  assert.equal(pt.tabHistory, "Histórico de versões");
  assert.equal(pt.kindRestore, "Restauração da versão {{from}}");
  assert.equal(pt.kindGabarito, "Correção de gabarito em cópia");
});

test("the editor offers the history only on draft pages, saving what is on screen before leaving; a restored draft says so", () => {
  const e = src("app", "admin", "pages", "[id]", "edit", "edit-client.tsx");
  assert.match(e, /\{draftEligible && \(\n\s+<EditorTabs\n\s+pageId=\{page\.id\}\n\s+active="edit"/);
  assert.match(e, /async function openHistory\(\) \{\n\s+const ok = await saveNow\(\);\n\s+if \(!ok\) return;/);
  assert.match(e, /router\.push\(`\/admin\/pages\/\$\{page\.id\}\/historico`\)/);
  assert.match(e, /const restoredFrom = draftEligible && hasDraft \? draft\?\.payload\.restored_from \?\? null : null;/);
  assert.match(e, /data-testid="restored-banner"/);
  // a restored draft's mark comes from the database only: the browser's autosave can neither set nor drop it
  const a = src("actions", "content-drafts.ts");
  assert.match(a, /const \{ restored_from: _ignored, \.\.\.clean \} = normalizePayload\(payload\);/);
  assert.match(a, /const next: DraftPayload = restoredFrom != null \? \{ \.\.\.clean, restored_from: restoredFrom \} : clean;/);
});

test("the version preview is the same route and the same view, in a mode that only READS", () => {
  const s = src("app", "app", "previa-conteudo", "[pageId]", "page.tsx");
  const gate = s.indexOf("if (!role || !CONTENT_ROLES.includes(role)) notFound();");
  assert.ok(gate > 0);
  assert.ok(gate < s.indexOf("parseVersionParam(search.versao)"), "the version is read only after the gate");
  assert.match(s, /if \(search\.versao != null && versionNumber == null\) notFound\(\);/);
  assert.match(s, /if \(versionNumber != null && !past\) notFound\(\);/);
  assert.match(s, /payload = past\.payload;/);
  // still the one student view, in preview mode, with no edit mode and the guard
  assert.match(s, /<PreviewModeProvider>\n\s+<EditModeProvider initialEnabled=\{false\}>\n\s+<PreviewGuard \/>\n\s+<ContentPageView/);
  // nothing is written from this route: no inserts, updates, deletes, upserts, actions or rpc other than the snapshot
  assert.doesNotMatch(s, /\.insert\(|\.update\(|\.delete\(|\.upsert\(|from "@\/actions/);
  assert.deepEqual([...s.matchAll(/\.rpc\("(\w+)"/g)].map((m) => m[1]), ["content_page_snapshot"]);
  // the past version is read from the versions table by the read-only loader
  const loader = src("lib", "content-drafts", "versions-server.ts");
  assert.deepEqual([...loader.matchAll(/\.rpc\("(\w+)"/g)].map((m) => m[1]).sort(), ["content_page_snapshot", "content_page_snapshot", "content_version_restore_to_draft"]);
  assert.match(loader, /p_dry_run: true/, "the frame's plan is the database's dry run");
  assert.doesNotMatch(loader, /p_dry_run: false/);
});

test("preview frame, version mode: past-version banner, nothing recorded, Restaurar esta versão / Voltar, no publish button", () => {
  const f = src("app", "admin", "pages", "[id]", "previa", "preview-frame-client.tsx");
  assert.match(f, /\?tema=\$\{tema\}\$\{version \? `&\$\{versionPreviewQuery\(version\.number\)\}` : ""\}/);
  assert.match(f, /data-testid="version-banner"/);
  assert.match(f, /t\("pageEdit\.history\.previewNote"\)/);
  assert.match(f, /router\.push\(version \? historyHref : editHref\)/);
  const actions = f.slice(f.indexOf("{version ? ("), f.indexOf("{restoring && version"));
  assert.ok(actions.indexOf('t("pageEdit.history.restoreThis")') > 0, "the version frame offers Restaurar esta versão");
  assert.ok(actions.indexOf('t("pageEdit.draft.publish")') > actions.indexOf(") : ("), "Salvar e publicar only in the draft branch");
  assert.ok(actions.indexOf('t("pageEdit.history.restoreThis")') < actions.indexOf(") : ("), "…and not in the version branch");
  assert.match(f, /disabled=\{!version\.plan\.ok\}/, "no restore when the database says there is nothing to restore / a draft is open");
  // the frame of a version never opens the publication dialog
  assert.match(f, /\{publishing && revision != null && \(/);
  const p = src("app", "admin", "pages", "[id]", "previa", "page.tsx");
  assert.match(p, /revision=\{null\}/);
  assert.match(p, /if \(versao != null && versionNumber == null\) notFound\(\);/);
  const pt = JSON.parse(src("locales", "admin", "pt-BR.json")).pageEdit.history;
  assert.equal(pt.restoreThis, "Restaurar esta versão");
  assert.equal(pt.back, "Voltar");
  assert.equal(pt.previewNote, "Esta pré-visualização não registra nada e não muda o que os alunos veem. A página publicada continua como está.");
  assert.match(pt.previewBanner, /versão anterior/);
});

test("the draft's existing preview frame is unchanged when there is no ?versao", () => {
  const f = src("app", "admin", "pages", "[id]", "previa", "preview-frame-client.tsx");
  assert.match(f, /\{!version && \(\n\s+<p className="mt-4 flex items-start gap-2 text-sm text-muted-foreground">\n\s+<Info/);
  assert.match(f, /t\("pageEdit\.draft\.frameBack"\)/);
  assert.match(f, /disabled=\{revision == null \|\| draftChanged\}/);
});

// ── texts ───────────────────────────────────────────────────────────────────────────────────────────────────────

test("admin texts: every history key exists in Portuguese and English, none is empty, every key the code uses exists", () => {
  const pt = JSON.parse(src("locales", "admin", "pt-BR.json")).pageEdit.history as Record<string, string>;
  const en = JSON.parse(src("locales", "admin", "en.json")).pageEdit.history as Record<string, string>;
  assert.deepEqual(Object.keys(en).sort(), Object.keys(pt).sort());
  for (const [k, v] of Object.entries(pt)) assert.ok(v.trim().length > 0, `pt-BR ${k}`);
  for (const [k, v] of Object.entries(en)) assert.ok(v.trim().length > 0, `en ${k}`);
  // placeholders agree between the two languages
  for (const k of Object.keys(pt)) {
    const ph = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort().join(",");
    assert.equal(ph(en[k]), ph(pt[k]), `placeholders of ${k}`);
  }
  const files = [
    ["app", "admin", "pages", "[id]", "historico", "history-client.tsx"],
    ["app", "admin", "pages", "[id]", "previa", "preview-frame-client.tsx"],
    ["app", "admin", "pages", "[id]", "edit", "edit-client.tsx"],
  ];
  const used = new Set<string>();
  for (const f of [...files, ["components", "admin", "content-draft", "restore-dialog.tsx"], ["components", "admin", "content-draft", "editor-tabs.tsx"]]) {
    for (const m of src(...f).matchAll(/pageEdit\.history\.(\w+)/g)) used.add(m[1]);
  }
  // keys built from a lookup table (the refusal texts)
  for (const m of src("lib", "content-drafts", "versions.ts").matchAll(/: "(error\w+)"/g)) used.add(m[1]);
  for (const k of used) assert.ok(k in pt, `pageEdit.history.${k} is defined`);
  // the texts that name the editor's buttons match the buttons' own labels
  const draft = JSON.parse(src("locales", "admin", "pt-BR.json")).pageEdit.draft;
  assert.ok(pt.restoreBody.includes(`“${draft.preview}”`) && pt.restoreBody.includes(`“${draft.publish}”`) && pt.restoreBody.includes(`“${draft.cancel}”`));
  const enDraft = JSON.parse(src("locales", "admin", "en.json")).pageEdit.draft;
  assert.ok(en.restoreBody.includes(`“${enDraft.preview}”`) && en.restoreBody.includes(`“${enDraft.publish}”`) && en.restoreBody.includes(`“${enDraft.cancel}”`));
});

test("no admin text is hard-coded in the new screens (Portuguese strings go through the locale files)", () => {
  for (const f of [
    ["app", "admin", "pages", "[id]", "historico", "history-client.tsx"],
    ["components", "admin", "content-draft", "restore-dialog.tsx"],
    ["components", "admin", "content-draft", "editor-tabs.tsx"],
  ]) {
    const s = src(...f);
    const jsxText = [...s.matchAll(/>([^<>{}\n]*[A-Za-zÀ-ú]{3,}[^<>{}\n]*)</g)].map((m) => m[1].trim()).filter(Boolean);
    assert.deepEqual(jsxText, [], f.join("/"));
  }
});

test("the restore script means the same thing by 'version N' as the screen", () => {
  const s = read(ROOT, "..", "scripts", "restaurar-versao-conteudo.js");
  assert.match(s, /content_version_restore_to_draft\(\$\{pageId\}, \$\{VERSION\}, \$\{admin\.id\}, false\)/);
  assert.doesNotMatch(s, /content_version_to_draft\(/);
  assert.match(s, /after_snapshot AS target/);
  assert.match(s, /before_snapshot AS target FROM content_versions WHERE page_id = \$\{pageId\} ORDER BY version LIMIT 1/);
});
