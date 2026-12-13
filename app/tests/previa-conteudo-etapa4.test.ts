// Pré-visualização nos editores de conteúdo — Etapa 4: Flashcards, AudioCards e armazenamento protegido dos arquivos
// (Karina 2026-12-12, msg 1a26bfcb35ea7fdb). Test environment only. Covers: which decks take a draft, the deck in the
// draft (payload, comparison, preview), the publication route and its refusals, cards never deleted (retired with
// their ids), the free deck protected, existing group names read-only, the AudioCards text preview, and the admin
// strings in both languages. The database behaviour is run by scripts/previa-etapa4-cenarios.js on the test database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  isDraftEligible,
  isFlashcardDeck,
  normalizePayload,
  samePayload,
  snapshotChanges,
  type DraftPayload,
} from "@/lib/content-drafts/shared";
import { previewContentFrom } from "@/lib/content-drafts/preview-content";
import { toDraftDeck } from "@/lib/content-drafts/deck";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const read = (...p: string[]) => readFileSync(path.join(...p), "utf8").split("\r\n").join("\n");
const src = (...p: string[]) => read(SRC, ...p);
const patch = read(ROOT, "..", "schema-patch-previa-conteudo-etapa4.sql");
const rollback = read(ROOT, "..", "schema-patch-previa-conteudo-etapa4-rollback.sql");

const META = { title: "Infectologia — Flashcards", slug: "infectologia-flashcards", status: "publish" as const, specialty_id: 5, track_id: 3, view: null, content_module_id: null, notes: null };

function deckPayload(groups: DraftPayload["groups"], cards: DraftPayload["cards"]): DraftPayload {
  return normalizePayload({ page: META, lessons: [], groups, cards });
}

const GROUPS = [
  { id: 20, label: "Dengue", position: 2 },
  { id: 10, label: "Arboviroses", position: 1 },
];
const ROWS = [
  { id: 103, group_id: 20, position: 1, text: "<p>D1</p>", answer: "<p>R</p>", image_url: "", tip: null },
  { id: 101, group_id: 10, position: 2, text: "<p>A2</p>", answer: "<p>R</p>", image_url: null, tip: "" },
  { id: 100, group_id: 10, position: 1, text: "<p>A1</p>", answer: "<p>R</p>", image_url: "https://x/i.png", tip: "t" },
  { id: 999, group_id: null, position: 1, text: "orphan", answer: "o", image_url: null, tip: null },
];

test("Flashcards decks take a draft; their retirados decks do not", () => {
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: 3, slug: "infectologia-flashcards" }), true);
  assert.equal(isDraftEligible({ type: "h5p-quiz", track_id: 3, slug: "retirados-infectologia-flashcards" }), false);
  assert.equal(isFlashcardDeck({ type: "h5p-quiz", track_id: 3, slug: "infectologia-flashcards" }), true);
  assert.equal(isFlashcardDeck({ type: "h5p-quiz", track_id: 3, slug: "retirados-x" }), false);
  assert.equal(isFlashcardDeck({ type: "h5p-quiz", track_id: null, slug: "q" }), false);
  // AudioCards lessons still do not take a draft: their text is generated from the Flashcards.
  assert.equal(isDraftEligible({ type: "audio-lesson", track_id: 2 }), false);
});

test("the published deck in draft form follows content_page_snapshot: groups by position, cards by group then position", () => {
  const deck = toDraftDeck(ROWS, GROUPS);
  assert.deepEqual(deck.groups, [
    { id: 10, key: "10", label: "Arboviroses" },
    { id: 20, key: "20", label: "Dengue" },
  ]);
  assert.deepEqual(deck.cards.map((c) => c.id), [100, 101, 103]);
  assert.equal(deck.cards[0].image_url, "https://x/i.png");
  assert.equal(deck.cards[1].tip, null); // "" → null, as normalizePayload stores it
  assert.equal(deck.cards[2].image_url, null);
  // A card without a group is not part of the snapshot (the JOIN leaves it out).
  assert.ok(!deck.cards.some((c) => c.id === 999));
  // Opening the editor creates no draft: the published deck compares equal to itself after normalisation.
  assert.ok(samePayload(deckPayload(deck.groups, deck.cards), deckPayload(deck.groups, deck.cards)));
});

test("normalizePayload keeps the deck and normalises empty fields", () => {
  const p = deckPayload(
    [{ id: null, key: "n1", label: "Novo tema" }],
    [{ id: null, group_key: "n1", text: "<p>F</p>", answer: "<p>V</p>", image_url: "", tip: "" }],
  );
  assert.deepEqual(p.groups, [{ id: null, key: "n1", label: "Novo tema" }]);
  assert.deepEqual(p.cards, [{ id: null, group_key: "n1", text: "<p>F</p>", answer: "<p>V</p>", image_url: null, tip: null }]);
  // Pages without a deck carry no groups/cards keys.
  const lesson = normalizePayload({ page: META, lessons: [] });
  assert.ok(!("groups" in lesson) && !("cards" in lesson));
});

test("snapshotChanges names card edits, additions, retirements, group moves, new groups and the order", () => {
  const base = toDraftDeck(ROWS, GROUPS);
  const before = deckPayload(base.groups, base.cards);
  const after = deckPayload(
    [...base.groups, { id: 30, key: "30", label: "Zika" }],
    [
      { ...base.cards[1] }, // order changed (101 before 100)
      { ...base.cards[0], answer: "<p>R2</p>" },
      { ...base.cards[2], group_key: "10" }, // 103 moves Dengue → Arboviroses
      { id: 104, group_key: "30", text: "z", answer: "z", image_url: null, tip: null },
    ],
  );
  const del = deckPayload(base.groups, base.cards.slice(0, 2));
  const kinds = snapshotChanges(before, after);
  assert.ok(kinds.some((c) => c.kind === "card" && c.cardId === 100 && c.field === "answer"));
  assert.ok(kinds.some((c) => c.kind === "card" && c.cardId === 103 && c.field === "group" && c.before === "Dengue" && c.after === "Arboviroses"));
  assert.ok(kinds.some((c) => c.kind === "card-added" && c.cardId === 104 && c.groupLabel === "Zika"));
  assert.ok(kinds.some((c) => c.kind === "group-added" && c.groupId === 30));
  assert.ok(kinds.some((c) => c.kind === "order"));
  assert.ok(snapshotChanges(before, del).some((c) => c.kind === "card-removed" && c.cardId === 103 && c.groupLabel === "Dengue"));
  assert.deepEqual(snapshotChanges(before, before), []);
});

test("the preview shows the draft's deck; new cards get negative ids and nothing is read from study records", () => {
  const p = deckPayload(
    [{ id: 10, key: "10", label: "Arboviroses" }],
    [{ id: null, group_key: "10", text: "<p>novo</p>", answer: "<p>r</p>", image_url: null, tip: null }],
  );
  const preview = previewContentFrom(p);
  assert.deepEqual(preview.deck?.groups, p.groups);
  const renderer = src("components", "content", "flashcard-renderer.tsx");
  assert.match(renderer, /const deck = preview\?\.deck;/);
  assert.match(renderer, /id: c\.id \?\? --tmp/);
  // With a deck draft no review_schedule / flashcard_attempts query runs, and the links stay in the preview route.
  assert.match(renderer, /if \(deck\) \{\n\s+\/\/ Preview: every card is shown as new[^\n]*\n\s+dueTodayCount = cards\.length;\n\s+\} else if \(!USE_MOCK_DATA\)/);
  assert.match(renderer, /const basePath = deck \? previewRouteFor\(pageId\)/);
  assert.match(src("app", "app", "previa-conteudo", "[pageId]", "page.tsx"), /search=\{\{ s: search\.s, grupo: search\.grupo \}\}/);
  assert.match(src("components", "content", "content-page-view.tsx"), /planUnits=\{planUnits\}\n\s+preview=\{preview\}\n\s+draftView=\{draftView\}\n\s+\/>\n\s+\);\n\s+return \(\n\s+<QuizRenderer/);
});

test("a deck draft is published only through content_flashcard_draft_publish, with its refusals mapped", () => {
  const actions = src("actions", "content-drafts.ts");
  assert.match(actions, /if \(isFlashcardDeck\(page\)\) return publishDeckDraft\(/);
  assert.match(actions, /rpc\("content_flashcard_draft_publish"/);
  for (const code of ["FREE_DECK_CARD", "INVALID_GROUP", "INVALID_CARD", "GROUP_REMOVED", "BASE_CHANGED"]) {
    assert.ok(actions.includes(`"${code}"`), code);
  }
  // The kind of change is from the closed list; anything else is recorded as not stated (null → nao_esclarecida).
  assert.match(actions, /FLASHCARD_CHANGE_KINDS\.includes\(changeKind\) \? changeKind : null/);
  // The AudioCards preview runs the database function that applies the draft and undoes it.
  assert.match(actions, /rpc\("content_flashcard_draft_audiocards"/);
  assert.match(patch, /RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'content_flashcard_preview_rollback'/);
});

test("cards are never deleted: the editor no longer calls updateFlashcards, which no longer deletes", () => {
  const editor = src("app", "admin", "pages", "[id]", "edit", "flashcard-editor.tsx");
  assert.doesNotMatch(editor, /updateFlashcards/);
  const admin = src("actions", "admin.ts");
  const body = admin.slice(admin.indexOf("export async function updateFlashcards"), admin.indexOf("// ── View As"));
  assert.doesNotMatch(body, /\.delete\(\)/);
  // The patch writes cards in place and retires removed ones to retirados-*; it never deletes a card.
  assert.doesNotMatch(patch, /DELETE FROM (public\.)?flashcard_items/i);
  assert.match(patch, /'retirados-' \|\| pg\.slug/);
});

test("the free deck is protected in the editor and in the database", () => {
  const editor = src("app", "admin", "pages", "[id]", "edit", "flashcard-editor.tsx");
  assert.match(editor, /const locked = card\.id != null && free\.has\(card\.id\);/);
  assert.match(editor, /disabled=\{locked\}/);
  assert.match(editor, /c\.uid !== uid \|\| \(c\.id != null && free\.has\(c\.id\)\)/);
  assert.match(patch, /FROM free_flashcard_deck d WHERE d\.flashcard_item_id = ANY \(retired\)/);
  assert.match(src("app", "admin", "pages", "[id]", "edit", "page.tsx"), /from\("free_flashcard_deck"\)\.select\("flashcard_item_id"\)/);
});

test("an existing group's name is shown, not edited (navigation names follow topics.name); new groups get a name", () => {
  const editor = src("app", "admin", "pages", "[id]", "edit", "flashcard-editor.tsx");
  assert.match(editor, /\{isNew && !readOnly \? \(/);
  assert.match(editor, /t\("flashcardEditor\.groupReadOnly"\)/);
  assert.match(patch, /'INVALID_GROUP'/);
});

test("the database functions are reachable only by the service role; the rollback refuses while a deck draft exists", () => {
  for (const fn of ["content_flashcard_draft_publish(bigint, integer, uuid, jsonb, text)", "content_flashcard_draft_audiocards(bigint)"]) {
    assert.ok(patch.includes(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`), fn);
    assert.ok(patch.includes(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role;`), fn);
  }
  assert.ok(!patch.includes("GRANT EXECUTE ON FUNCTION public.content_flashcard_apply"));
  assert.match(rollback, /payload \? 'cards'/);
});

test("every new admin string exists in pt-BR and en", () => {
  const pt = JSON.parse(src("locales", "admin", "pt-BR.json"));
  const en = JSON.parse(src("locales", "admin", "en.json"));
  const fc = ["readOnly", "retiredNote", "newGroupBadge", "newGroupLabel", "removeNewGroup", "groupReadOnly", "groupReadOnlyHint", "freeDeckLocked", "freeDeckBadge", "retire", "moveToGroup"];
  const dr = [
    "errorFreeDeckCard", "errorInvalidCard", "errorInvalidGroup", "errorGroupRemoved", "changeCard", "cardField_text", "cardField_answer",
    "cardField_image_url", "cardField_tip", "cardField_group", "changeCardAdded", "changeCardRemoved", "changeGroupAdded", "changeOrderCards",
    "cardsRetired", "audiocardsLoading", "audiocardsNone", "audiocardsChanged", "audiocardsAudioNote", "cardKindLabel", "cardKindUnspecified",
    "cardKindEditorial", "cardKindClinical", "cardKindHint",
  ];
  for (const k of fc) for (const d of [pt, en]) assert.equal(typeof d.flashcardEditor[k], "string", `flashcardEditor.${k}`);
  for (const k of dr) for (const d of [pt, en]) assert.equal(typeof d.pageEdit.draft[k], "string", `pageEdit.draft.${k}`);
  // The earlier keys are still there (no top-level key was replaced wholesale).
  assert.equal(typeof pt.pageEdit.draft.keyCopiesTitle, "string");
  assert.equal(typeof pt.flashcardEditor.addCard, "string");
});

// ── Protected audio ─────────────────────────────────────────────────────────────────────────────────────────────

test("a draft audio reference names only a path the upload creates", async () => {
  const { draftAudioPath, isDraftAudioRef, DRAFT_AUDIO_PREFIX } = await import("@/lib/content-drafts/shared");
  const ok = `${DRAFT_AUDIO_PREFIX}pagina-12/1765500000000-0123456789abcdef0123456789abcdef-aula-1.mp3`;
  assert.equal(draftAudioPath(ok), "pagina-12/1765500000000-0123456789abcdef0123456789abcdef-aula-1.mp3");
  assert.equal(isDraftAudioRef("https://medhelpspace.b-cdn.net/x.mp3"), false);
  for (const bad of [`${DRAFT_AUDIO_PREFIX}../x.mp3`, `${DRAFT_AUDIO_PREFIX}/pagina-1/1-x.mp3`, `${DRAFT_AUDIO_PREFIX}pagina-1/x.mp3`]) {
    assert.equal(draftAudioPath(bad), null, bad);
  }
});

test("publishing a draft page copies its protected audio to the CDN first, and undoes the copy if the publication fails", () => {
  const actions = src("actions", "content-drafts.ts");
  assert.match(
    actions,
    // (importação I1 adds the protected question images between the audio and the publication: tests/questoes-imagens-rascunho.test.ts)
    /const audio = await promoteDraftAudio\(pageId, page\.slug, expectedRevision\);\n\s+if \(!audio\.ok\) return \{ ok: false, error: audio\.error \};[\s\S]*const result = await publishLessonDraft\([^)]*\);\n\s+if \(result\.ok\) \{\n\s+await audio\.cleanup\(\);[\s\S]*await audio\.revert\(\);/,
  );
  const server = src("lib", "content-drafts", "draft-audio-server.ts");
  assert.match(server, /^import "server-only";/);
  // The draft is rewritten only at the revision the editor confirmed (never over a newer save).
  assert.match(server, /\.update\(\{ payload: rewritten \}\)\n\s+\.eq\("page_id", pageId\)\n\s+\.eq\("revision", revision\)/);
  assert.match(server, /createSignedUrl\(path, SIGNED_URL_SECONDS\)/);
  assert.match(server, /const SIGNED_URL_SECONDS = 60 \* 60;/);
  // A discarded draft takes its protected audio with it.
  assert.match(actions, /await removeProtectedAudio\(draftAudioPathsOf\(/);
  // And the database refuses a reference in lessons, whatever writes it.
  assert.match(patch, /CREATE TRIGGER lessons_refuse_draft_audio_ref\n\s+BEFORE INSERT OR UPDATE OF audio_url ON public\.lessons/);
});

test("the preview plays a protected audio through a signed address; the editor never shows it as public", () => {
  assert.match(src("app", "app", "previa-conteudo", "[pageId]", "page.tsx"), /payload = await withSignedDraftAudio\(normalizePayload\(draft\.payload as DraftPayload\)\);/);
  const edit = src("app", "admin", "pages", "[id]", "edit", "edit-client.tsx");
  assert.match(edit, /draftPageId=\{draftEligible \? page\.id : undefined\}/);
  assert.match(edit, /\{lesson\.audio_url && <LessonAudioPreview url=\{lesson\.audio_url\} \/>\}/);
  // AudioCards (no draft): the pending audio panel instead of a direct upload.
  assert.match(edit, /\{!draftEligible && lesson\.id !== null && lessonAudio\[lesson\.id\] \? \(\n\s+\/\/ AudioCards[^\n]*\n\s+<PendingAudioPanel/);
  const actions = src("actions", "draft-audio.ts");
  assert.match(actions, /^"use server";/);
  // A "use server" file exports only async functions.
  assert.doesNotMatch(actions, /^export (const|type|let|\{)/m);
  for (const fn of ["uploadDraftAudio", "getDraftAudioUrl", "uploadPendingLessonAudio", "publishPendingLessonAudio", "discardPendingLessonAudio", "restoreLessonAudio"]) {
    assert.match(actions, new RegExp(`export async function ${fn}\\(`), fn);
    // every one checks the content role first
    const body = actions.slice(actions.indexOf(`export async function ${fn}(`));
    assert.match(body.slice(0, 400), /requireContentEditor\(\)/, fn);
  }
});

test("protected audio strings exist in pt-BR and en", () => {
  const pt = JSON.parse(src("locales", "admin", "pt-BR.json"));
  const en = JSON.parse(src("locales", "admin", "en.json"));
  for (const d of [pt, en]) {
    assert.equal(typeof d.audioUpload.hintProtected, "string");
    assert.equal(typeof d.audioUpload.button, "string");
    for (const k of ["draftLabel", "publishedLabel", "noPublished", "pendingLabel", "pendingHint", "confirmPublish", "back", "publish", "discard", "upload", "replacePending", "historyTitle", "historyWhen", "restore", "published", "publishFailed", "restored", "restoreFailed"]) {
      assert.equal(typeof d.protectedAudio[k], "string", k);
    }
  }
});
