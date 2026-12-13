// Pré-visualização nos editores de conteúdo — Etapa 5: Edição rápida (Karina 2026-12-10, plan approved; authorised for the
// test environment 2026-12-12). "A Edição rápida passa a gravar no rascunho da página, com os três botões na barra de
// administrador. Validação: aluno continua vendo o publicado; rascunho compartilhado com o Editor completo."
//
// Covers: which fields go to the draft and which keep their direct save; the rules of one quick edit on a draft payload
// (conflict, letters, locks of the official questions); the read-modify-write loop against an in-memory draft table
// (creates, updates, concurrent saves, no-op); what an administrator in quick-edit mode sees; the administrator bar's
// three buttons; and that the student route never reads a draft. The database behaviour itself (publication in place,
// discard, the Editor completo's view of the same row) is run by scripts/previa-etapa5-cenarios.js on the local database.

import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  applyBodyTitleRule,
  applyQuickEdit,
  DRAFT_FIELDS,
  draftBarFigures,
  isDraftField,
  overlayLessons,
  overlayCards,
  overlayPageTitle,
  overlayQuestions,
  startPayload,
  type QuickEdit,
} from "@/lib/content-drafts/quick-edit";
import type { DraftIO } from "@/lib/content-drafts/quick-edit-save";
import { FakeDb, type Row } from "./helpers/fake-supabase";
import { normalizePayload, samePayload, type DraftAnswer, type DraftPayload, type SaveDraftResult } from "@/lib/content-drafts/shared";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const read = (...p: string[]) => readFileSync(path.join(...p), "utf8").split("\r\n").join("\n");
const src = (...p: string[]) => read(SRC, ...p);
const file = (...p: string[]) => pathToFileURL(path.join(ROOT, ...p)).href;

// ── stand-in Supabase for the Server Actions (the REAL actions/inline-edit.ts runs against it) ─────────────────────
let db = new FakeDb();
let signedIn: string | null = null;
const revalidated: string[] = [];
mock.module(file("src", "lib", "supabase", "server.ts"), { namedExports: { createClient: async () => db.client(signedIn) } });
mock.module(file("src", "lib", "supabase", "admin.ts"), { namedExports: { createAdminClient: () => db.client() } });
mock.module(file("node_modules", "next", "cache.js"), { namedExports: { revalidatePath: (p: string) => void revalidated.push(p) } });
// (dynamic: the mocks above must be in place before these modules load)
const { saveQuickEditToDraft } = await import("@/lib/content-drafts/quick-edit-save");
const { updateScalarField, updateQuizAnswerField } = await import("@/actions/inline-edit");
const { insertDraft, updateDraft } = await import("@/lib/content-drafts/draft-store");

// ── fixtures ──────────────────────────────────────────────────────────────────

const meta = (over: Partial<DraftPayload["page"]> = {}): DraftPayload["page"] => ({
  title: "Hipertensão",
  slug: "hipertensao",
  status: "publish",
  specialty_id: 7,
  track_id: null,
  view: "resumos",
  content_module_id: null,
  notes: null,
  ...over,
});

/** A single-body page (Resumos, Fórmula, Revalida Up): one lesson whose title is the page's. */
function plain(): DraftPayload {
  return normalizePayload({
    page: meta(),
    lessons: [{ id: 11, title: "Hipertensão", body_html: "<p>Texto publicado</p>", audio_url: null }],
  });
}

/** A text-lesson page (MedVoice, Objetivas comentadas): several lessons with their own titles. */
function lessons(): DraftPayload {
  return normalizePayload({
    page: meta({ title: "Objetivas", slug: "objetivas", view: null }),
    lessons: [
      { id: 21, title: "Aula 1", body_html: "<p>Um</p>", audio_url: "https://cdn/1.mp3" },
      { id: 22, title: "Aula 2", body_html: "<p>Dois</p>", audio_url: null },
    ],
  });
}

const answers = (texts: string[], correct: number) => texts.map((t, i) => ({ text: t, correct: i === correct, feedback: `f${i}` }));

/** A Questões page: q 31 official-looking (letters in the texts), q 32 an ordinary one. */
function quiz(): DraftPayload {
  return normalizePayload({
    page: meta({ title: "Cardiologia", slug: "cardiologia-questoes", view: "quiz" }),
    lessons: [],
    questions: [
      { id: 31, question: "<p>Enunciado 31</p>", answers: answers(["(A) um", "(B) dois", "(C) três", "(D) quatro"], 1), media_url: null, explanation_html: "<p>Comentário 31</p>" },
      { id: 32, question: "<p>Enunciado 32</p>", answers: answers(["a", "b", "c", "d"], 0), media_url: null, explanation_html: null },
    ],
  });
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** An in-memory content_drafts table with the same contract as the two real write functions (insert 23505, CAS update). */
function memoryIO(snapshot: DraftPayload, initial?: { payload: DraftPayload; revision: number }) {
  const state = {
    draft: initial ? { payload: clone(initial.payload), revision: initial.revision } : (null as { payload: DraftPayload; revision: number } | null),
    inserts: 0,
    updates: 0,
    snapshotReads: 0,
    /** Runs once, right before the next write: another writer saving between our read and our write. */
    beforeWrite: null as null | (() => void),
  };
  const writeGate = () => {
    const f = state.beforeWrite;
    state.beforeWrite = null;
    f?.();
  };
  const io: DraftIO = {
    async readDraft() {
      return state.draft ? { payload: clone(state.draft.payload), revision: state.draft.revision } : null;
    },
    async readSnapshot() {
      state.snapshotReads++;
      return clone(snapshot);
    },
    async insert(_pageId, payload, _base, _userId, now): Promise<SaveDraftResult> {
      writeGate();
      if (state.draft) return { ok: false, error: "DRAFT_CHANGED", revision: state.draft.revision };
      state.draft = { payload: clone(payload), revision: 1 };
      state.inserts++;
      return { ok: true, revision: 1, savedAt: now };
    },
    async update(_pageId, payload, expectedRevision, _userId, now): Promise<SaveDraftResult> {
      writeGate();
      if (!state.draft) return { ok: false, error: "NOT_FOUND" };
      if (state.draft.revision !== expectedRevision) return { ok: false, error: "DRAFT_CHANGED", revision: state.draft.revision };
      state.draft = { payload: clone(payload), revision: expectedRevision + 1 };
      state.updates++;
      return { ok: true, revision: expectedRevision + 1, savedAt: now };
    },
  };
  return { io, state };
}

const title = (value: string, expectedBefore: string): QuickEdit => ({ kind: "page-title", value, expectedBefore });
const lessonEdit = (lessonId: number, field: "title" | "body_html", value: string, expectedBefore: string): QuickEdit => ({ kind: "lesson", lessonId, field, value, expectedBefore });
const questionEdit = (questionId: number, field: "question" | "explanation_html", value: string, expectedBefore: string): QuickEdit => ({ kind: "question", questionId, field, value, expectedBefore });
const answerEdit = (questionId: number, answerIdx: number, field: "text" | "feedback", value: string, expectedBefore: string): QuickEdit => ({ kind: "answer", questionId, answerIdx, field, value, expectedBefore });

// ── which fields go to the draft ──────────────────────────────────────────────

test("the draft holds exactly the five fields of a page's text; everything else keeps its direct save", () => {
  assert.deepEqual([...DRAFT_FIELDS].sort(), [
    "lessons.body_html",
    "lessons.title",
    "pages.title",
    "quiz_questions.explanation_html",
    "quiz_questions.question",
  ]);
  for (const [t, f] of [
    ["nav_items", "label"],
    ["specialties", "name"],
    ["study_types", "label"],
    ["study_types", "description"],
    ["simulado_sections", "label"],
    ["site_content", "value"],
    ["editable_pages", "title"],
    ["editable_pages", "body_html"],
    ["flashcard_items", "text"],
    ["flashcard_items", "answer"],
  ]) {
    assert.equal(isDraftField(t, f), false, `${t}.${f} stays a direct save`);
  }
  assert.equal(isDraftField("lessons", "audio_url"), false);
  assert.equal(isDraftField("quiz_questions", "answers"), false, "alternatives go through the answer edit, never as a scalar");
});

// ── one quick edit on a draft payload ─────────────────────────────────────────

test("page title: changes the draft's title and the single-body page's body title with it (the editor's own rule)", () => {
  const r = applyQuickEdit(plain(), title("Hipertensão arterial", "Hipertensão"), "plain-content");
  assert.ok(r.ok);
  assert.equal(r.payload.page.title, "Hipertensão arterial");
  assert.equal(r.payload.lessons[0].title, "Hipertensão arterial");
  assert.equal(r.before, "Hipertensão");
  // On a page with several lessons the lessons keep their own titles.
  const t = applyQuickEdit(lessons(), title("Objetivas comentadas", "Objetivas"), "text-lesson");
  assert.ok(t.ok);
  assert.deepEqual(t.payload.lessons.map((l) => l.title), ["Aula 1", "Aula 2"]);
});

test("lesson title and text: only that lesson's field changes; the rest of the payload is untouched", () => {
  const base = lessons();
  const a = applyQuickEdit(base, lessonEdit(22, "body_html", "<p>Dois, revisado</p>", "<p>Dois</p>"), "text-lesson");
  assert.ok(a.ok);
  assert.equal(a.payload.lessons[1].body_html, "<p>Dois, revisado</p>");
  assert.equal(a.payload.lessons[1].title, "Aula 2");
  assert.deepEqual(a.payload.lessons[0], base.lessons[0]);
  assert.deepEqual(a.payload.page, base.page);
  const b = applyQuickEdit(base, lessonEdit(21, "title", "Aula Um", "Aula 1"), "text-lesson");
  assert.ok(b.ok);
  assert.equal(b.payload.lessons[0].title, "Aula Um");
  assert.equal(b.payload.lessons[0].audio_url, "https://cdn/1.mp3", "the audio is not a quick-edit field and is kept");
});

test("a single-body page's body title is edited as the page title, never on its own", () => {
  const r = applyQuickEdit(plain(), lessonEdit(11, "title", "Outro", "Hipertensão"), "plain-content");
  assert.deepEqual(r, { ok: false, error: "NOT_EDITABLE" });
  // The body text of the same page is a normal edit.
  assert.ok(applyQuickEdit(plain(), lessonEdit(11, "body_html", "<p>Novo</p>", "<p>Texto publicado</p>"), "plain-content").ok);
});

test("question statement, comment and alternatives: one field each; the key and the alternatives' order never move", () => {
  const base = quiz();
  const s = applyQuickEdit(base, questionEdit(32, "question", "<p>Novo enunciado</p>", "<p>Enunciado 32</p>"), "h5p-quiz");
  assert.ok(s.ok);
  assert.equal(s.payload.questions![1].question, "<p>Novo enunciado</p>");
  assert.deepEqual(s.payload.questions![0], base.questions![0]);

  const c = applyQuickEdit(base, questionEdit(32, "explanation_html", "<p>Agora há comentário</p>", ""), "h5p-quiz");
  assert.ok(c.ok, "a question that had no comment (null) starts from the empty string the screen shows");
  assert.equal(c.payload.questions![1].explanation_html, "<p>Agora há comentário</p>");
  const cleared = applyQuickEdit(base, questionEdit(31, "explanation_html", "", "<p>Comentário 31</p>"), "h5p-quiz");
  assert.ok(cleared.ok);
  assert.equal(cleared.payload.questions![0].explanation_html, null, "an emptied comment is stored as null, like the editor's");

  const t = applyQuickEdit(base, answerEdit(32, 2, "text", "cê", "c"), "h5p-quiz");
  assert.ok(t.ok);
  assert.deepEqual(t.payload.questions![1].answers.map((a) => a.text), ["a", "b", "cê", "d"]);
  assert.deepEqual(t.payload.questions![1].answers.map((a) => a.correct), [true, false, false, false]);
  const f = applyQuickEdit(base, answerEdit(32, 0, "feedback", "porque sim", "f0"), "h5p-quiz");
  assert.ok(f.ok);
  assert.equal(f.payload.questions![1].answers[0].feedback, "porque sim");
  assert.equal(f.payload.questions![1].answers[0].correct, true);
});

test("conflict: the draft holds another value for the field → nothing is applied", () => {
  assert.deepEqual(applyQuickEdit(plain(), title("X", "Outro título"), "plain-content"), { ok: false, error: "FIELD_CHANGED" });
  assert.deepEqual(applyQuickEdit(lessons(), lessonEdit(21, "body_html", "<p>X</p>", "<p>Velho</p>"), "text-lesson"), { ok: false, error: "FIELD_CHANGED" });
  assert.deepEqual(applyQuickEdit(quiz(), questionEdit(31, "question", "<p>X</p>", "<p>Velho</p>"), "h5p-quiz"), { ok: false, error: "FIELD_CHANGED" });
  assert.deepEqual(applyQuickEdit(quiz(), answerEdit(32, 1, "text", "x", "velho"), "h5p-quiz"), { ok: false, error: "FIELD_CHANGED" });
});

test("an item the draft does not have is NOT_FOUND (removed in the Editor completo, or never there)", () => {
  assert.deepEqual(applyQuickEdit(lessons(), lessonEdit(99, "title", "x", "y"), "text-lesson"), { ok: false, error: "NOT_FOUND" });
  assert.deepEqual(applyQuickEdit(quiz(), questionEdit(99, "question", "x", "y"), "h5p-quiz"), { ok: false, error: "NOT_FOUND" });
  assert.deepEqual(applyQuickEdit(quiz(), answerEdit(31, 9, "text", "x", ""), "h5p-quiz"), { ok: false, error: "NOT_FOUND" });
  assert.deepEqual(applyQuickEdit(lessons(), answerEdit(31, 0, "text", "x", ""), "text-lesson"), { ok: false, error: "NOT_FOUND" }, "a lesson page has no questions");
});

test("official question: a letter written in an alternative must stay the letter shown (the publication's own rule)", () => {
  // Writing the letter of ANOTHER position into alternative B is refused, with the position and the letter.
  const r = applyQuickEdit(quiz(), answerEdit(31, 1, "text", "(C) dois", "(B) dois"), "h5p-quiz");
  assert.deepEqual(r, { ok: false, error: "LETTER_MISMATCH", position: 1, letters: ["B"] });
  // Fixing the wording while keeping the letter is fine.
  assert.ok(applyQuickEdit(quiz(), answerEdit(31, 1, "text", "(B) dois, corrigido", "(B) dois"), "h5p-quiz").ok);
  // A mismatch that was already there is not "introduced" by an unrelated edit of the same alternative's text.
  const broken = quiz();
  broken.questions![0].answers[2].text = "(D) três";
  assert.ok(applyQuickEdit(broken, answerEdit(31, 2, "text", "(D) três, ajustado", "(D) três"), "h5p-quiz").ok);
  // The statement and the comment carry no letters: unaffected.
  assert.ok(applyQuickEdit(quiz(), questionEdit(31, "question", "<p>(C) qualquer</p>", "<p>Enunciado 31</p>"), "h5p-quiz").ok);
});

test("a quick edit never adds, removes or moves an alternative, and never touches the key", () => {
  const base = quiz();
  for (const edit of [
    answerEdit(31, 0, "text", "(A) um, novo", "(A) um"),
    answerEdit(31, 3, "feedback", "novo", "f3"),
    questionEdit(31, "question", "<p>Outro</p>", "<p>Enunciado 31</p>"),
    questionEdit(31, "explanation_html", "<p>Outro</p>", "<p>Comentário 31</p>"),
  ]) {
    const r = applyQuickEdit(base, edit, "h5p-quiz");
    assert.ok(r.ok);
    const q = r.payload.questions![0];
    assert.equal(q.answers.length, base.questions![0].answers.length);
    assert.deepEqual(q.answers.map((a) => a.correct), base.questions![0].answers.map((a) => a.correct));
    assert.equal(q.annulled, base.questions![0].annulled);
  }
});

// ── starting a draft ──────────────────────────────────────────────────────────

test("a draft started by a quick edit has the Editor completo's shape (so opening it there is not a change)", () => {
  // A single-body page whose body title had drifted from the page title: the editor would rewrite it on open.
  const drifted = normalizePayload({ ...plain(), lessons: [{ id: 11, title: "Título antigo do corpo", body_html: "<p>x</p>", audio_url: null }] });
  const started = startPayload(drifted, "plain-content");
  assert.equal(started.lessons[0].title, "Hipertensão");
  assert.equal(applyBodyTitleRule(started, "plain-content"), started, "idempotent");
  // Other page types are left as they are.
  assert.equal(startPayload(lessons(), "text-lesson").lessons[0].title, "Aula 1");
  assert.ok(samePayload(startPayload(quiz(), "h5p-quiz"), quiz()));
});

// ── the read-modify-write loop ────────────────────────────────────────────────

test("the first quick edit creates the draft from the published page; the next ones update it", async () => {
  const { io, state } = memoryIO(lessons());
  const first = await saveQuickEditToDraft(5, "text-lesson", lessonEdit(21, "title", "Aula Um", "Aula 1"), "u1", io);
  assert.ok(first.ok && first.changed);
  assert.equal(first.revision, 1);
  assert.equal(state.inserts, 1);
  assert.equal(state.snapshotReads, 1);
  assert.equal(state.draft!.payload.lessons[0].title, "Aula Um");
  assert.equal(state.draft!.payload.lessons[1].title, "Aula 2", "everything else is the published page");

  const second = await saveQuickEditToDraft(5, "text-lesson", lessonEdit(22, "body_html", "<p>Dois!</p>", "<p>Dois</p>"), "u1", io);
  assert.ok(second.ok && second.changed);
  assert.equal(second.revision, 2);
  assert.equal(state.updates, 1);
  assert.equal(state.snapshotReads, 1, "the published page is read only for the first save");
  assert.equal(state.draft!.payload.lessons[0].title, "Aula Um", "the first edit is kept");
  assert.equal(state.draft!.payload.lessons[1].body_html, "<p>Dois!</p>");
});

test("saving the same text again creates no draft and spends no revision", async () => {
  const { io, state } = memoryIO(lessons());
  const r = await saveQuickEditToDraft(5, "text-lesson", lessonEdit(21, "title", "Aula 1", "Aula 1"), "u1", io);
  assert.ok(r.ok && !r.changed);
  assert.equal(state.draft, null);
  assert.equal(state.inserts + state.updates, 0);
  // Same on an existing draft.
  const { io: io2, state: s2 } = memoryIO(lessons(), { payload: lessons(), revision: 4 });
  const r2 = await saveQuickEditToDraft(5, "text-lesson", lessonEdit(21, "title", "Aula 1", "Aula 1"), "u1", io2);
  assert.ok(r2.ok && !r2.changed && r2.revision === 4);
  assert.equal(s2.updates, 0);
});

test("the Editor completo changed ANOTHER field meanwhile: it is kept and the quick edit lands on top", async () => {
  const { io, state } = memoryIO(lessons(), { payload: lessons(), revision: 3 });
  // Between our read and our write the editor autosaves a new text for lesson 22 (revision 3 → 4).
  state.beforeWrite = () => {
    const p = clone(state.draft!.payload);
    p.lessons[1].body_html = "<p>Dois, no Editor completo</p>";
    state.draft = { payload: p, revision: 4 };
  };
  const r = await saveQuickEditToDraft(5, "text-lesson", lessonEdit(21, "title", "Aula Um", "Aula 1"), "u1", io);
  assert.ok(r.ok && r.changed);
  assert.equal(r.revision, 5, "applied on top of revision 4");
  assert.equal(state.draft!.payload.lessons[0].title, "Aula Um");
  assert.equal(state.draft!.payload.lessons[1].body_html, "<p>Dois, no Editor completo</p>", "the editor's save is not lost");
});

test("the Editor completo changed the SAME field meanwhile: nothing is written, the editor is told", async () => {
  const { io, state } = memoryIO(lessons(), { payload: lessons(), revision: 3 });
  state.beforeWrite = () => {
    const p = clone(state.draft!.payload);
    p.lessons[0].title = "Aula do editor";
    state.draft = { payload: p, revision: 4 };
  };
  const r = await saveQuickEditToDraft(5, "text-lesson", lessonEdit(21, "title", "Aula Um", "Aula 1"), "u1", io);
  assert.deepEqual(r, { ok: false, error: "FIELD_CHANGED" });
  assert.equal(state.draft!.payload.lessons[0].title, "Aula do editor", "the other writer's value stands");
  assert.equal(state.draft!.revision, 4);
});

test("two first saves at once: the second sees the first one's draft and applies on top (no 23505 reaches the editor)", async () => {
  const { io, state } = memoryIO(lessons());
  state.beforeWrite = () => {
    const p = lessons();
    p.lessons[1].title = "Aula Dois";
    state.draft = { payload: p, revision: 1 };
  };
  const r = await saveQuickEditToDraft(5, "text-lesson", lessonEdit(21, "title", "Aula Um", "Aula 1"), "u1", io);
  assert.ok(r.ok && r.changed);
  assert.deepEqual(state.draft!.payload.lessons.map((l) => l.title), ["Aula Um", "Aula Dois"]);
  assert.equal(state.draft!.revision, 2);
});

test("the draft was discarded between the read and the write: the edit starts again from the published page", async () => {
  const { io, state } = memoryIO(lessons(), { payload: lessons(), revision: 2 });
  state.beforeWrite = () => {
    state.draft = null;
  };
  const r = await saveQuickEditToDraft(5, "text-lesson", lessonEdit(21, "title", "Aula Um", "Aula 1"), "u1", io);
  assert.ok(r.ok && r.changed);
  assert.equal(state.draft!.revision, 1);
  assert.equal(state.draft!.payload.lessons[0].title, "Aula Um");
});

test("a draft that cannot be read, or a page that is gone, is a failure the editor is told about", async () => {
  const broken: DraftIO = {
    async readDraft() {
      throw new Error("db down");
    },
    async readSnapshot() {
      return null;
    },
    async insert() {
      return { ok: false, error: "FAILED" };
    },
    async update() {
      return { ok: false, error: "FAILED" };
    },
  };
  assert.deepEqual(await saveQuickEditToDraft(5, "text-lesson", lessonEdit(21, "title", "x", "Aula 1"), "u1", broken), { ok: false, error: "FAILED" });
  const { io } = memoryIO(lessons());
  io.readSnapshot = async () => null;
  assert.deepEqual(await saveQuickEditToDraft(5, "text-lesson", lessonEdit(21, "title", "x", "Aula 1"), "u1", io), { ok: false, error: "FAILED" });
});

test("a draft restored from a version keeps its mark; a refused edit writes nothing", async () => {
  const restored = { ...lessons(), restored_from: 3 };
  const { io, state } = memoryIO(lessons(), { payload: restored, revision: 2 });
  const stale = await saveQuickEditToDraft(5, "text-lesson", lessonEdit(21, "title", "x", "Outra coisa"), "u1", io);
  assert.deepEqual(stale, { ok: false, error: "FIELD_CHANGED" });
  assert.equal(state.updates, 0);
  const ok = await saveQuickEditToDraft(5, "text-lesson", lessonEdit(21, "title", "Aula Um", "Aula 1"), "u1", io);
  assert.ok(ok.ok);
  assert.equal(state.draft!.payload.restored_from, 3);
});

test("official question through the loop: a letter mismatch is refused and nothing is written", async () => {
  const { io, state } = memoryIO(quiz());
  const r = await saveQuickEditToDraft(8, "h5p-quiz", answerEdit(31, 0, "text", "(B) um", "(A) um"), "u1", io);
  assert.deepEqual(r, { ok: false, error: "LETTER_MISMATCH", position: 1, letters: ["A"] });
  assert.equal(state.draft, null);
});

// ── what an administrator in Edição rápida mode sees ──────────────────────────

test("the overlay puts the draft's values over the published rows by id; structure and order stay the published ones", () => {
  const draft = lessons();
  draft.lessons[0].title = "Aula Um";
  draft.lessons = [draft.lessons[1], draft.lessons[0]]; // the draft re-ordered them: the page shows the published order
  const published = [
    { id: 21, title: "Aula 1", body_html: "<p>Um</p>", position: 1 },
    { id: 22, title: "Aula 2", body_html: "<p>Dois</p>", position: 2 },
    { id: 23, title: "Aula 3", body_html: null, position: 3 },
  ];
  const seen = overlayLessons(published, draft);
  assert.deepEqual(seen.map((l) => [l.id, l.title, l.position]), [[21, "Aula Um", 1], [22, "Aula 2", 2], [23, "Aula 3", 3]]);
  assert.equal(seen[2], published[2], "a row the draft does not have is left as published");
  assert.equal(overlayLessons(published, null), published, "no draft → the very same rows");
  assert.equal(overlayLessons(published, undefined), published);
});

test("the overlay of questions carries the statement, the alternatives (with the key) and the comment", () => {
  const draft = quiz();
  draft.questions![1].question = "<p>Enunciado novo</p>";
  draft.questions![1].answers[3].text = "dê";
  const published = [
    { id: 31, question: "<p>Enunciado 31</p>", answers: quiz().questions![0].answers, media_url: null, explanation_html: "<p>Comentário 31</p>", slug: "a" },
    { id: 32, question: "<p>Enunciado 32</p>", answers: quiz().questions![1].answers, media_url: null, explanation_html: null, slug: "b" },
    { id: 33, question: "<p>Fora do rascunho</p>", answers: [], media_url: null, explanation_html: null, slug: "c" },
  ];
  const seen = overlayQuestions(published, draft);
  assert.equal(seen[1].question, "<p>Enunciado novo</p>");
  assert.equal(seen[1].answers[3].text, "dê");
  assert.equal(seen[1].slug, "b", "fields the draft does not hold are the published row's");
  assert.equal(seen[2], published[2]);
  assert.equal(overlayQuestions(published, lessons()), published, "a lesson page's draft has no questions");
  assert.equal(overlayPageTitle("Publicado", null), "Publicado");
  assert.equal(overlayPageTitle("Publicado", lessons()), "Objetivas");
});

test("the bar's figures are the editor's own: status change, lessons and questions the draft removes", () => {
  const live = lessons();
  const none = draftBarFigures(live, lessons());
  assert.deepEqual(none, { statusChange: null, removedTitles: [], removedQuestions: 0 });
  const gone = lessons();
  gone.lessons = [gone.lessons[0]];
  gone.page.status = "draft";
  assert.deepEqual(draftBarFigures(live, gone), { statusChange: "draft", removedTitles: ["Aula 2"], removedQuestions: 0 });
  const q = quiz();
  const dropped = quiz();
  dropped.questions = [dropped.questions![0]];
  assert.equal(draftBarFigures(q, dropped).removedQuestions, 1);
});

// ── the Server Action: who goes to the draft, who is saved directly ───────────

test("the Server Action sends the draft fields of a draft-eligible page to the draft and everything else directly", () => {
  const code = src("actions", "inline-edit.ts");
  // every field of DRAFT_FIELDS is still an allowed scalar field (nothing was added to or removed from the allow-list)
  for (const key of DRAFT_FIELDS) {
    if (key.startsWith("quiz_questions.answers")) continue;
    assert.ok(code.includes(`"${key}"`), `${key} is in the allow-list`);
  }
  assert.match(code, /if \(isDraftField\(table, field\)\) \{\s+const target = await draftTarget\(table, id\);\s+if \(target\) \{/);
  assert.match(code, /const target = await draftTarget\("quiz_questions", questionId\);\s+if \(target\) \{/);
  // the draft branch comes BEFORE the direct read-modify-write, which is unchanged for every other field
  assert.ok(code.indexOf("isDraftField(table, field)") < code.indexOf('.from(table)\n    .select(field)'));
  assert.ok(code.indexOf("saveToDraft(") < code.indexOf("edit_flashcard_card"));
  // direct saves of a page that (against the rule) has a draft are still refused, never written under it
  assert.match(code, /if \(await pageHasDraft\(table, id\)\) return \{ ok: false, error: "PAGE_HAS_DRAFT" \};/);
  assert.match(code, /if \(await pageHasDraft\("quiz_questions", questionId\)\) return \{ ok: false, error: "PAGE_HAS_DRAFT" \};/);
  // the preview refuses before anything else, and only the content tier may edit
  assert.ok(code.indexOf("PREVIEW_READ_ONLY") < code.indexOf("await requireAdmin()"));
  assert.match(code, /\["super_admin", "content_admin"\]\.includes\(profile\.role as string\)/);
});

test("the Server Action refuses a stale editor and writes the audit entry with the draft's page and revision", () => {
  const code = src("actions", "inline-edit.ts");
  assert.match(code, /if \(typeof edit\.expectedBefore !== "string"\) return \{ ok: false, error: "FIELD_CHANGED" \};/);
  assert.match(code, /saveQuickEditToDraft\(target\.pageId, target\.pageType, edit, actorId\)/);
  assert.match(code, /if \(saved\.changed\) \{\s+await writeAudit\(actorId, \{[\s\S]*?draft: true,\s+page_id: target\.pageId,\s+revision: saved\.revision,/);
  // errors are RETURNED (thrown messages are redacted in production)
  assert.match(code, /if \(isPlain && cleanValue\.length === 0\) return \{ ok: false, error: "EMPTY" \};/);
  assert.match(code, /if \(linked\) return \{ ok: false, error: "GENERATED", label: linked\.label as string \};/);
  // a draft write needs no cache bust: the published page does not change
  const draftBranch = code.slice(code.indexOf("async function saveToDraft"), code.indexOf("export async function updateScalarField"));
  assert.ok(!draftBranch.includes("revalidatePath"));
});

test("the quick edit and the Editor completo write the draft through the SAME two functions", () => {
  const editor = src("actions", "content-drafts.ts");
  const quick = src("lib", "content-drafts", "quick-edit-save.ts");
  const store = src("lib", "content-drafts", "draft-store.ts");
  assert.match(editor, /return insertDraft\(admin, pageId, clean, base, editor\.userId, now\)/);
  assert.match(editor, /return updateDraft\(admin, pageId, next, expectedRevision, editor\.userId, now\)/);
  assert.match(quick, /insertDraft\(admin, pageId, payload, base, userId, now\)/);
  assert.match(quick, /updateDraft\(admin, pageId, payload, expectedRevision, userId, now\)/);
  // first save = INSERT (never overwrites a draft that appeared meanwhile); later saves = compare-and-set on the revision
  assert.match(store, /error\.code === "23505"/);
  assert.match(store, /\.eq\("revision", expectedRevision\)/);
  // the base of a new draft is the published page read on the server
  assert.match(quick, /rpc\("content_page_snapshot", \{ p_page_id: pageId \}\)/);
});

// ── the editor on the page ────────────────────────────────────────────────────

test("EditableText sends what it started from, keeps the editor open on a conflict and offers the Editor completo", () => {
  const code = src("components", "admin", "editable-text.tsx");
  assert.match(code, /original \?\? undefined/);
  assert.match(code, /if \(!res\.ok\) \{/);
  assert.match(code, /FIELD_CHANGED/);
  assert.match(code, /Salvo no rascunho/);
  assert.match(code, /\/admin\/pages\/\$\{res\.pageId\}\/edit/);
  // the conflict message says what happened (pt-BR, staff-only chrome)
  assert.match(code, /Este texto foi alterado no rascunho da página/);
});

test("official questions and Meu Plano topic views: the inline editor never offers an edit the draft cannot hold", () => {
  const player = src("components", "content", "quiz-player.tsx");
  assert.match(player, /const editLocked = question != null && question\.page_id != null && question\.page_id !== pageId;/);
  assert.equal((player.match(/readOnly=\{editLocked\}/g) ?? []).length, 5, "statement, alternative, two feedbacks and the comment");
  // there is no way to add, remove, move an alternative or flip the key from the page: only text / feedback edits exist
  const action = src("actions", "inline-edit.ts");
  assert.match(action, /field: "text" \| "feedback",/);
});

// ── the student never sees a draft; the administrator sees it only in quick-edit mode ─────────────────────────────

test("the student route never reads a draft; the page view gives it to an administrator only", () => {
  const route = src("app", "app", "[specialty]", "[slug]", "page.tsx");
  assert.ok(!route.includes("content_drafts"));
  assert.ok(!route.includes("loadAdminDraftView"));
  assert.ok(!route.includes("quick-edit"));

  const view = src("lib", "content-drafts", "quick-edit-view.ts");
  assert.match(view, /if \(!isDraftEligible\(page\)\) return null;/);
  assert.match(view, /const CONTENT_ROLES = \["super_admin", "content_admin"\];/);
  assert.match(view, /if \(!role \|\| !CONTENT_ROLES\.includes\(role\)\) return null;/);
  assert.match(view, /\(await getStaffViewAs\(\)\)\?\.type !== "admin"\) return null;/);
  assert.match(view, /overlay: parseEditMode\(\(await cookies\(\)\)\.get\(EDIT_MODE_COOKIE\)\?\.value\)/);
  assert.match(view, /\.from\("content_drafts"\)\.select\("payload, revision"\)\.eq\("page_id", page\.id\)\.maybeSingle\(\)/);

  const page = src("components", "content", "content-page-view.tsx");
  assert.match(page, /const draftView = preview \? null : await loadAdminDraftView\(page\);/);
  assert.match(page, /const quickDraft: DraftPayload \| undefined = draftView\?\.overlay \? draftView\.payload : undefined;/);
  assert.match(page, /value=\{overlayPageTitle\(page\.title, quickDraft\)\}/);
  assert.match(page, /<PageDraftRegistrar state=\{draftView\.bar\} \/>/);
});

test("every renderer overlays the draft over the published rows only when it is given one", () => {
  for (const f of ["text-lesson-renderer.tsx", "plain-content-renderer.tsx", "revalida-up-renderer.tsx", "quiz-renderer.tsx"]) {
    const code = src("components", "content", f);
    assert.match(code, /draftView\??: DraftPayload/, `${f} takes the optional draft`);
    assert.match(code, /overlay(Lessons|Questions)\(/, `${f} overlays by id`);
  }
  // the preview route is a different mechanism and does not pass through the overlay
  const preview = src("app", "app", "previa-conteudo", "[pageId]", "page.tsx");
  assert.ok(!preview.includes("loadAdminDraftView"));
});

// ── the administrator bar: three buttons, the same publish dialog ─────────────────────────────────────────────────

test("the bar shows 'Alterações não publicadas' with the editor's three buttons and its own publish dialog", () => {
  const strip = src("components", "layout", "admin-draft-strip.tsx");
  assert.match(strip, /Alterações não publicadas/);
  assert.match(strip, /Cancelar alterações/);
  assert.match(strip, /Pré-visualizar/);
  assert.match(strip, /Salvar e publicar/);
  assert.match(strip, /router\.push\(`\/admin\/pages\/\$\{state\.pageId\}\/previa`\)/);
  assert.match(strip, /import \{ PublishDialog, type PublishOutcome \} from "@\/components\/admin\/content-draft\/publish-dialog";/);
  assert.match(strip, /<PublishDialog\s+pageId=\{state\.pageId\}\s+revision=\{state\.revision\}\s+statusChange=\{state\.statusChange\}\s+removedTitles=\{state\.removedTitles\}\s+questionPage=\{state\.questionPage\}\s+removedQuestions=\{state\.removedQuestions\}/);
  assert.match(strip, /discardContentDraft\(state\.pageId, state\.revision\)/);
  // cancelling asks first and says the published page does not change
  assert.match(strip, /Descartar as alterações\?/);
  assert.match(strip, /O conteúdo publicado não muda\./);
  // nothing reimplemented: the answer-key rules live in the dialog and in content_draft_publish
  assert.ok(!/KEY_COPIES_BLOCKED|KEY_CHANGE_UNCONFIRMED|key_decisions/.test(strip));
});

test("the strip is wired into the administrator bar and the page layout, and moves the sticky offset with it", () => {
  const bar = src("components", "layout", "admin-bar.tsx");
  assert.match(bar, /<AdminDraftStrip onHeight=\{setStripH\} \/>/);
  assert.ok((bar.match(/<AdminDraftStrip /g) ?? []).length >= 2, "both the collapsed and the full bar");
  assert.match(bar, /stripH/);
  const layout = src("app", "app", "layout.tsx");
  assert.match(layout, /<PageDraftProvider>/);
  const ctx = src("components", "admin", "content-draft", "page-draft-context.tsx");
  assert.match(ctx, /export function PageDraftRegistrar/);
  assert.match(ctx, /return \(\) => set\?\.\(null\);/);
});

test("the strip is staff-only chrome: only the administrator bar mounts it", () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && read(p).includes("admin-draft-strip") && !/admin-bar\.tsx$|admin-draft-strip\.tsx$/.test(p)) offenders.push(p);
    }
  };
  walk(SRC);
  assert.deepEqual(offenders, []);
});

// ── the REAL Server Actions against a stand-in database ───────────────────────────────────────────────────────────

const ADMIN = "00000000-0000-0000-0000-0000000000a1"; // super_admin
const CONTENT = "00000000-0000-0000-0000-0000000000a2"; // content_admin
const SUPPORT = "00000000-0000-0000-0000-0000000000a3"; // support_admin

const pageRow = (over: Row): Row => ({ status: "publish", specialty_id: 7, track_id: null, view: null, content_module_id: null, notes: null, ...over });

/** The published page as content_page_snapshot(page) answers it, built from the stand-in's own rows. */
function snapshotOf(pageId: number): DraftPayload {
  const p = db.find("pages", { id: pageId })[0] as Row;
  const out: DraftPayload = {
    page: { title: p.title, slug: p.slug, status: p.status, specialty_id: p.specialty_id, track_id: p.track_id, view: p.view, content_module_id: null, notes: null } as DraftPayload["page"],
    lessons: db.find("lessons", { page_id: pageId }).map((l) => ({ id: l.id as number, title: l.title as string, body_html: l.body_html as string, audio_url: null })),
  };
  if (p.type === "h5p-quiz" && p.track_id === 3) {
    // a Flashcards deck: its groups and cards (one group is enough here)
    out.groups = [{ id: 1, key: "1", label: "Grupo" }] as DraftPayload["groups"];
    out.cards = db.find("flashcard_items", { page_id: pageId }).map((c) => ({
      id: c.id as number, group_key: "1", text: c.text as string, answer: c.answer as string, image_url: null, tip: null,
    })) as DraftPayload["cards"];
  } else if (p.type === "h5p-quiz") {
    out.questions = db.find("quiz_questions", { page_id: pageId }).map((q) => ({
      id: q.id as number,
      question: q.question as string,
      answers: q.answers as DraftAnswer[],
      media_url: null,
      explanation_html: (q.explanation_html as string | null) ?? null,
    }));
  }
  return normalizePayload(out);
}

function seedDb() {
  db = new FakeDb().unique("content_drafts", ["page_id"]);
  db.seed("profiles", [
    { id: ADMIN, role: "super_admin" },
    { id: CONTENT, role: "content_admin" },
    { id: SUPPORT, role: "support_admin" },
  ]);
  db.seed("pages", [
    pageRow({ id: 5, type: "text-lesson", slug: "objetivas", title: "Objetivas" }),
    pageRow({ id: 6, type: "plain-content", slug: "hipertensao", title: "Hipertensão", view: "resumos" }),
    pageRow({ id: 8, type: "h5p-quiz", slug: "cardiologia-questoes", title: "Cardiologia", view: "quiz" }),
    pageRow({ id: 9, type: "hub", slug: "hub", title: "Hub" }),
  ]);
  db.seed("lessons", [
    { id: 21, page_id: 5, title: "Aula 1", body_html: "<p>Um</p>" },
    { id: 22, page_id: 5, title: "Aula 2", body_html: "<p>Dois</p>" },
    { id: 11, page_id: 6, title: "Hipertensão", body_html: "<p>Texto publicado</p>" },
  ]);
  const q = quiz().questions!;
  db.seed("quiz_questions", q.map((x) => ({ id: x.id, page_id: 8, question: x.question, answers: x.answers, explanation_html: x.explanation_html })));
  db.seed("nav_items", [{ id: 1, label: "Questões" }]);
  db.rpcHandlers.content_page_snapshot = (args) => snapshotOf(args.p_page_id as number);
}

/** Every published row the quick edit must not touch while it writes to the draft. */
const publishedRows = () =>
  JSON.stringify(["pages", "lessons", "quiz_questions", "nav_items"].map((t) => db.rows(t)));
const audit = () => db.rows("admin_audit_log");
const draftOf = (pageId: number) => db.find("content_drafts", { page_id: pageId })[0] as { payload: DraftPayload; revision: number; base: unknown; created_by: string } | undefined;

beforeEach(() => {
  seedDb();
  signedIn = ADMIN;
  revalidated.length = 0;
});

test("ACTION: a lesson title edit creates the page's draft; the published rows are byte-identical; one audit entry", async () => {
  const before = publishedRows();
  const r = await updateScalarField("lessons", 21, "title", "Aula Um", undefined, "Aula 1");
  assert.deepEqual(r, { ok: true, draft: true, pageId: 5, revision: 1, changed: true });
  assert.equal(publishedRows(), before, "pages, lessons, questions and menus did not change");
  for (const t of ["pages", "lessons", "quiz_questions"]) assert.equal(db.writesTo(t).length, 0, `no write to ${t}`);
  const d = draftOf(5)!;
  assert.equal(d.revision, 1);
  assert.equal(d.created_by, ADMIN);
  assert.equal(d.payload.lessons[0].title, "Aula Um");
  assert.equal(d.payload.lessons[1].title, "Aula 2");
  assert.ok(samePayload(d.base as DraftPayload, snapshotOf(5)), "the base is the published page the draft started from");
  assert.equal(audit().length, 1);
  assert.equal(audit()[0].action, "inline_edit");
  assert.deepEqual(audit()[0].details, { table: "lessons", id: 21, field: "title", before: "Aula 1", after: "Aula Um", draft: true, page_id: 5, revision: 1 });
  assert.deepEqual(revalidated, [], "the student pages are not refreshed: they did not change");
});

test("ACTION: the second edit updates the SAME draft row (revision 2); the page title and the text are both kept", async () => {
  await updateScalarField("lessons", 21, "title", "Aula Um", undefined, "Aula 1");
  const r = await updateScalarField("pages", 5, "title", "Objetivas comentadas", undefined, "Objetivas");
  assert.deepEqual(r, { ok: true, draft: true, pageId: 5, revision: 2, changed: true });
  assert.equal(db.rows("content_drafts").length, 1, "one draft per page");
  const d = draftOf(5)!;
  assert.equal(d.payload.page.title, "Objetivas comentadas");
  assert.equal(d.payload.lessons[0].title, "Aula Um");
  assert.equal(db.find("pages", { id: 5 })[0].title, "Objetivas", "the published title did not change");
  assert.equal(audit().length, 2);
});

test("ACTION: a single-body page: the page title edit also sets the body's title in the draft (the editor's rule)", async () => {
  const r = await updateScalarField("pages", 6, "title", "Hipertensão arterial", undefined, "Hipertensão");
  assert.ok(r.ok && r.draft);
  const d = draftOf(6)!;
  assert.equal(d.payload.page.title, "Hipertensão arterial");
  assert.equal(d.payload.lessons[0].title, "Hipertensão arterial");
  assert.equal(db.find("lessons", { id: 11 })[0].title, "Hipertensão");
  // the body's own title cannot be edited separately
  const t = await updateScalarField("lessons", 11, "title", "Outro", undefined, "Hipertensão arterial");
  assert.deepEqual(t, { ok: false, error: "NOT_EDITABLE", position: undefined, letters: undefined });
});

test("ACTION: a question's statement, comment and alternatives go to the draft; the official letter rule holds", async () => {
  const before = publishedRows();
  const s = await updateScalarField("quiz_questions", 31, "question", "<p>Enunciado 31 revisado</p>", undefined, "<p>Enunciado 31</p>");
  assert.ok(s.ok && s.draft && s.pageId === 8 && s.revision === 1);
  const c = await updateScalarField("quiz_questions", 31, "explanation_html", "<p>Comentário novo</p>", undefined, "<p>Comentário 31</p>");
  assert.ok(c.ok && c.draft && c.revision === 2);
  const a = await updateQuizAnswerField(31, 1, "text", "(B) dois, corrigido", "(B) dois");
  assert.ok(a.ok && a.draft && a.revision === 3);
  const f = await updateQuizAnswerField(31, 2, "feedback", "porque sim", "f2");
  assert.ok(f.ok && f.draft && f.revision === 4);
  assert.equal(publishedRows(), before, "the published questions did not change");
  const q = draftOf(8)!.payload.questions![0];
  assert.equal(q.question, "<p>Enunciado 31 revisado</p>");
  assert.equal(q.explanation_html, "<p>Comentário novo</p>");
  assert.equal(q.answers[1].text, "(B) dois, corrigido");
  assert.equal(q.answers[2].feedback, "porque sim");
  assert.deepEqual(q.answers.map((x) => x.correct), [false, true, false, false], "the key did not move");
  assert.equal(q.answers.length, 4);

  // the letter of another position is refused and nothing is written
  const revBefore = draftOf(8)!.revision;
  const bad = await updateQuizAnswerField(31, 1, "text", "(C) dois", "(B) dois, corrigido");
  assert.deepEqual(bad, { ok: false, error: "LETTER_MISMATCH", position: 1, letters: ["B"] });
  assert.equal(draftOf(8)!.revision, revBefore);
  assert.equal(audit().length, 4);
});

test("ACTION: a stale editor (or one that sends no starting value) is refused and nothing is written", async () => {
  const stale = await updateScalarField("lessons", 21, "title", "X", undefined, "Outro texto");
  assert.deepEqual(stale, { ok: false, error: "FIELD_CHANGED", position: undefined, letters: undefined });
  const none = await updateScalarField("lessons", 21, "title", "X");
  assert.equal(none.ok, false);
  assert.ok(!none.ok && none.error === "FIELD_CHANGED");
  const noneAnswer = await updateQuizAnswerField(31, 0, "text", "(A) x");
  assert.ok(!noneAnswer.ok && noneAnswer.error === "FIELD_CHANGED");
  assert.equal(db.rows("content_drafts").length, 0);
  assert.equal(audit().length, 0);
});

test("ACTION: saving the same text again creates no draft and no audit entry", async () => {
  const r = await updateScalarField("lessons", 21, "title", "Aula 1", undefined, "Aula 1");
  assert.deepEqual(r, { ok: true, draft: true, pageId: 5, revision: 0, changed: false });
  assert.equal(db.rows("content_drafts").length, 0);
  assert.equal(audit().length, 0);
});

test("ACTION: an empty title is refused (returned, not thrown)", async () => {
  const r = await updateScalarField("lessons", 21, "title", "   ", undefined, "Aula 1");
  assert.deepEqual(r, { ok: false, error: "EMPTY" });
  assert.equal(db.rows("content_drafts").length, 0);
});

test("ACTION: the Editor completo's draft is shared — the quick edit lands on top of it, or stops on the same field", async () => {
  // the editor already saved a draft (revision 3): a new text for lesson 22 and a new page title
  const mine = snapshotOf(5);
  mine.lessons[1].body_html = "<p>Dois, no Editor completo</p>";
  mine.page.title = "Objetivas (editor)";
  db.seed("content_drafts", [{ page_id: 5, payload: mine, base: snapshotOf(5), revision: 3, created_by: CONTENT, updated_by: CONTENT }]);

  // another field: applied on top, the editor's changes are kept, the revision moves on
  const ok = await updateScalarField("lessons", 21, "title", "Aula Um", undefined, "Aula 1");
  assert.deepEqual(ok, { ok: true, draft: true, pageId: 5, revision: 4, changed: true });
  const d = draftOf(5)!;
  assert.equal(d.payload.lessons[0].title, "Aula Um");
  assert.equal(d.payload.lessons[1].body_html, "<p>Dois, no Editor completo</p>");
  assert.equal(d.payload.page.title, "Objetivas (editor)");
  assert.equal(d.created_by, CONTENT, "the row is the editor's: only the revision and the updater move");

  // the same field the editor changed, from a screen that still shows the published text: a conflict
  const conflict = await updateScalarField("lessons", 22, "body_html", "<p>Dois, rápido</p>", undefined, "<p>Dois</p>");
  assert.ok(!conflict.ok && conflict.error === "FIELD_CHANGED");
  assert.equal(draftOf(5)!.payload.lessons[1].body_html, "<p>Dois, no Editor completo</p>");
  assert.equal(draftOf(5)!.revision, 4);
  // …and from a screen that shows the draft (admin in quick-edit mode): it goes through
  const fromDraft = await updateScalarField("lessons", 22, "body_html", "<p>Dois, rápido</p>", undefined, "<p>Dois, no Editor completo</p>");
  assert.ok(fromDraft.ok && fromDraft.draft && fromDraft.revision === 5);
});

test("ACTION: navigation names, menus, study types, site texts and pages that take no draft keep their DIRECT save", async () => {
  const nav = await updateScalarField("nav_items", 1, "label", "Questões comentadas");
  assert.deepEqual(nav, { ok: true, draft: false });
  assert.equal(db.find("nav_items", { id: 1 })[0].label, "Questões comentadas");
  assert.equal(db.rows("content_drafts").length, 0, "no draft was created");
  assert.deepEqual(audit()[0].details, { table: "nav_items", id: 1, field: "label", before: "Questões", after: "Questões comentadas" });
  assert.ok(revalidated.includes("/app"), "the member pages are refreshed, as before");

  // a page the app never gives a draft (a hub): its title is a direct save, expectedBefore not needed
  const hub = await updateScalarField("pages", 9, "title", "Hub novo");
  assert.deepEqual(hub, { ok: true, draft: false });
  assert.equal(db.find("pages", { id: 9 })[0].title, "Hub novo");
  assert.equal(db.rows("content_drafts").length, 0);
});

test("ACTION: a direct save never writes under a draft (a page that takes none but has one anyway)", async () => {
  db.seed("content_drafts", [{ page_id: 9, payload: snapshotOf(9), base: snapshotOf(9), revision: 1, created_by: ADMIN, updated_by: ADMIN }]);
  const r = await updateScalarField("pages", 9, "title", "Hub novo");
  assert.deepEqual(r, { ok: false, error: "PAGE_HAS_DRAFT" });
  assert.equal(db.find("pages", { id: 9 })[0].title, "Hub");
});

test("ACTION: a Flashcards card whose deck has a draft is edited IN that draft (by id), never on the published card", async () => {
  db.seed("pages", [pageRow({ id: 12, type: "h5p-quiz", slug: "cardio-flashcards", title: "Cardio", track_id: 3 })]);
  db.seed("flashcard_items", [
    { id: 701, page_id: 12, text: "<p>Frente</p>", answer: "<p>Verso</p>" },
    { id: 702, page_id: 12, text: "<p>Outra</p>", answer: "<p>Outro verso</p>" },
  ]);
  const deckDraft = normalizePayload({
    page: meta({ title: "Cardio", slug: "cardio-flashcards", track_id: 3, view: null }),
    lessons: [],
    groups: [{ id: 1, key: "1", label: "Grupo" }],
    cards: [
      { id: 701, group_key: "1", text: "<p>Frente</p>", answer: "<p>Verso</p>", image_url: null, tip: null },
      { id: 702, group_key: "1", text: "<p>Outra (rascunho)</p>", answer: "<p>Outro verso</p>", image_url: null, tip: null },
    ],
  } as DraftPayload);
  db.seed("content_drafts", [{ page_id: 12, payload: deckDraft, base: deckDraft, revision: 3, created_by: ADMIN, updated_by: ADMIN }]);
  const before = JSON.stringify(db.rows("flashcard_items"));

  const r = await updateScalarField("flashcard_items", 701, "answer", "<p>Verso revisado</p>", "editorial", "<p>Verso</p>");
  assert.deepEqual(r, { ok: true, draft: true, pageId: 12, revision: 4, changed: true });
  assert.equal(JSON.stringify(db.rows("flashcard_items")), before, "the published cards did not change");
  assert.equal(draftOf(12)!.payload.cards![0].answer, "<p>Verso revisado</p>");
  assert.equal(draftOf(12)!.payload.cards![1].text, "<p>Outra (rascunho)</p>", "the Editor completo's change is kept");

  // the Editor completo changed that card's front: the quick edit started from the published text is refused
  const stale = await updateScalarField("flashcard_items", 702, "text", "<p>X</p>", "editorial", "<p>Outra</p>");
  assert.ok(!stale.ok && stale.error === "FIELD_CHANGED");
  assert.equal(draftOf(12)!.revision, 4);

  // a card the draft removed is NOT_FOUND, never written to the published row
  const row = db.find("content_drafts", { page_id: 12 })[0] as Row;
  row.payload = { ...(row.payload as DraftPayload), cards: [(row.payload as DraftPayload).cards![0]] };
  const gone = await updateScalarField("flashcard_items", 702, "text", "<p>X</p>", "editorial", "<p>Outra (rascunho)</p>");
  assert.ok(!gone.ok && gone.error === "NOT_FOUND");
  assert.equal(JSON.stringify(db.rows("flashcard_items")), before);
});

test("ACTION: a Flashcards card of a deck with NO draft starts a draft (Karina 2026-12-13): never published by the quick edit", async () => {
  db.seed("pages", [
    pageRow({ id: 13, type: "h5p-quiz", slug: "pneumo-flashcards", title: "Pneumo", track_id: 3 }),
    pageRow({ id: 14, type: "h5p-quiz", slug: "retirados-pneumo-flashcards", title: "Retirados", track_id: 3, status: "draft" }),
  ]);
  db.seed("flashcard_items", [
    { id: 801, page_id: 13, text: "<p>Frente</p>", answer: "<p>Verso</p>" },
    { id: 802, page_id: 13, text: "<p>Outra</p>", answer: "<p>Outro verso</p>" },
    { id: 803, page_id: 14, text: "<p>Retirado</p>", answer: "<p>R</p>" },
  ]);
  const before = JSON.stringify(db.rows("flashcard_items").filter((c) => c.page_id === 13));
  assert.equal(draftOf(13), undefined);
  const r = await updateScalarField("flashcard_items", 801, "text", "<p>Frente corrigida</p>", "editorial", "<p>Frente</p>");
  assert.ok(r.ok && r.draft && r.pageId === 13 && r.revision === 1, JSON.stringify(r));
  assert.equal(JSON.stringify(db.rows("flashcard_items").filter((c) => c.page_id === 13)), before, "students keep the published cards");
  const d = draftOf(13)!;
  assert.equal(d.payload.cards!.find((c) => c.id === 801)!.text, "<p>Frente corrigida</p>");
  assert.equal(d.payload.cards!.find((c) => c.id === 802)!.text, "<p>Outra</p>", "the other cards start as published");
  // a second quick edit goes into the same draft
  const r2 = await updateScalarField("flashcard_items", 802, "answer", "<p>Verso 2</p>", undefined, "<p>Outro verso</p>");
  assert.ok(r2.ok && r2.draft && r2.revision === 2);
  // a retirados deck takes no draft (never republished): its direct save is unchanged
  db.rpcHandlers.edit_flashcard_card = (a) => {
    (db.find("flashcard_items", { id: a.p_item_id as number })[0] as Row)[a.p_field as string] = a.p_value;
    return null;
  };
  const r3 = await updateScalarField("flashcard_items", 803, "text", "<p>Retirado 2</p>", undefined, "<p>Retirado</p>");
  assert.ok(r3.ok && !r3.draft);
  assert.equal(draftOf(14), undefined);
  // the player no longer asks the change type at the quick edit: it is chosen at "Salvar e publicar"
  assert.doesNotMatch(src("components", "content", "flashcard-player.tsx"), /askChangeKind/);
});

test("the deck overlay shows the draft's front and back over the published cards, by id", () => {
  const rows = [{ id: 1, text: "a", answer: "b", tip: "t" }, { id: 2, text: "c", answer: "d", tip: null }];
  const draft = normalizePayload({
    page: meta(), lessons: [], groups: [{ id: 1, key: "1", label: "G" }],
    cards: [{ id: 2, group_key: "1", text: "C", answer: "D", image_url: null, tip: null }],
  } as DraftPayload);
  assert.deepEqual(overlayCards(rows, draft), [rows[0], { id: 2, text: "C", answer: "D", tip: null }]);
  assert.equal(overlayCards(rows, undefined), rows);
  assert.match(src("components", "content", "content-page-view.tsx"), /<FlashcardRenderer[\s\S]*?draftView=\{draftView\}/);
});

test("ACTION: only the content tier edits, and a student's preview request is refused (nothing is written)", async () => {
  signedIn = SUPPORT;
  await assert.rejects(updateScalarField("lessons", 21, "title", "X", undefined, "Aula 1"), /Sem permissão/);
  signedIn = null;
  await assert.rejects(updateScalarField("lessons", 21, "title", "X", undefined, "Aula 1"), /Não autenticado/);
  signedIn = CONTENT;
  const r = await updateScalarField("lessons", 21, "title", "Aula Um", undefined, "Aula 1");
  assert.ok(r.ok && r.draft, "a content administrator may");
  assert.equal(db.rows("content_drafts").length, 1);
  // a field outside the allow-list is still refused
  await assert.rejects(updateScalarField("pages", 5, "slug", "x"), /Campo não editável/);
});

test("DRAFT STORE: the first save is an INSERT that never overwrites; later saves compare the revision", async () => {
  const client = db.client() as never;
  const p = snapshotOf(5);
  const first = await insertDraft(client, 5, p, p, ADMIN, "2026-12-12T00:00:00Z");
  assert.deepEqual(first, { ok: true, revision: 1, savedAt: "2026-12-12T00:00:00Z" });
  const again = await insertDraft(client, 5, { ...p, page: { ...p.page, title: "Outro" } }, p, CONTENT, "2026-12-12T00:00:01Z");
  assert.deepEqual(again, { ok: false, error: "DRAFT_CHANGED", revision: 1 });
  assert.equal(draftOf(5)!.payload.page.title, "Objetivas", "the existing draft was not overwritten");
  const stale = await updateDraft(client, 5, p, 7, ADMIN, "2026-12-12T00:00:02Z");
  assert.deepEqual(stale, { ok: false, error: "DRAFT_CHANGED", revision: 1 });
  const ok = await updateDraft(client, 5, { ...p, page: { ...p.page, title: "Novo" } }, 1, ADMIN, "2026-12-12T00:00:03Z");
  assert.deepEqual(ok, { ok: true, revision: 2, savedAt: "2026-12-12T00:00:03Z" });
  assert.equal(draftOf(5)!.payload.page.title, "Novo");
  const gone = await updateDraft(client, 99, p, 1, ADMIN, "2026-12-12T00:00:04Z");
  assert.deepEqual(gone, { ok: false, error: "NOT_FOUND", revision: undefined });
});
