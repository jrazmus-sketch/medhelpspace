// Importação I7 — reverting an AudioCards import is now a TWO-STEP operation (Karina 2026-12-14, binding): "Reverter"
// only PREPARES the restoration (nothing changes for the students); the editor listens and CONFIRMS each item (or all of
// them), or cancels the preparation. An AudioCard that had no audio before the import goes back to NO published audio
// (the imported file stays in the history); an audio changed after the import is refused (preparation and confirmation).
// Test environment only. Covers: the pure rules, the REAL Server Actions with their seams stubbed (role gate, which
// database function each action calls, that no action writes `lessons` itself, results returned never thrown), the
// patch text (privileges, lock timeout, compare-and-set inside the transaction, nothing deleted, the old function left
// alone), the screen's wiring and strings in both languages, and the audio-history list that must keep offering the
// imported file after an AudioCard went back to no audio. The database behaviour itself is run by
// scripts/importacao-audio-reversao-cenarios.js on the production copy.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  cleanLessonIds,
  confirmVerdict,
  hasPreviousAudio,
  isRevertPrepared,
  pageStatusOf,
  preparableItems,
  prepareVerdict,
  preparedView,
  revertKindOf,
  revertResultOf,
} from "@/lib/import/reversao-audiocards";
import { earlierAddresses, type AudioHistoryEntry } from "@/lib/content-drafts/shared";
import type { AudioImportItem } from "@/lib/import/tipos-audiocards";

const ROOT = process.cwd();
const read = (...p: string[]) => readFileSync(path.join(...p), "utf8").split("\r\n").join("\n");
const raw = (...p: string[]) => readFileSync(path.join(...p));
const file = (...p: string[]) => pathToFileURL(path.join(ROOT, ...p)).href;
const patchPath = path.join(ROOT, "..", "schema-patch-importacao-audio-reversao.sql");
const patch = read(patchPath);
const rollback = read(ROOT, "..", "schema-patch-importacao-audio-reversao-rollback.sql");
const actionSrc = read(ROOT, "src", "actions", "importacao-audiocards.ts");
const clientSrc = read(ROOT, "src", "app", "admin", "importar", "[id]", "detalhe-audiocards-client.tsx");

// ── stand-ins for the seams the actions reach ───────────────────────────────────────────────────────────────────
const EDITOR = "11111111-2222-3333-4444-555555555555";
let sessionUser: { id: string } | null = { id: EDITOR };
let sessionRole: string | null = "content_admin";
let adminCalls = 0;
let rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
let tablesRead: string[] = [];
let revalidated: string[] = [];
let importRow: { id: number; resource: string; status: string } | null = { id: 7, resource: "audiocards", status: "cancelada" };
let pageRows: { page_id: number; items: unknown[]; updated_at: string; status: string }[] = [];
let rpcAnswer: (fn: string, args: Record<string, unknown>) => { data?: unknown; error?: { message: string } } = () => ({ data: { ok: true } });

mock.module(file("node_modules", "next", "cache.js"), { namedExports: { revalidatePath: (p: string) => void revalidated.push(p) } });
mock.module(file("src", "lib", "supabase", "server.ts"), {
  namedExports: {
    createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: sessionUser } }) },
      from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: sessionRole ? { role: sessionRole } : null }) }) }) }),
    }),
  },
});
mock.module(file("src", "lib", "supabase", "admin.ts"), {
  namedExports: {
    createAdminClient: () => {
      adminCalls++;
      return {
        from: (table: string) => {
          tablesRead.push(table);
          const q: Record<string, unknown> = {};
          q.select = () => q;
          q.eq = () => q;
          q.order = () => Promise.resolve({ data: table === "content_import_pages" ? pageRows : [], error: null });
          q.maybeSingle = async () => ({ data: table === "content_imports" ? importRow : null, error: null });
          return q;
        },
        rpc: async (fn: string, args: Record<string, unknown>) => {
          rpcCalls.push({ fn, args });
          const a = rpcAnswer(fn, args);
          return { data: a.data ?? null, error: a.error ?? null };
        },
      };
    },
  },
});
mock.module(file("src", "lib", "content-drafts", "draft-audio-server.ts"), {
  namedExports: { removeProtectedAudio: async () => undefined, storeProtectedAudio: async () => ({ error: "x" }), validateAudioFile: () => "x" },
});
mock.module(file("src", "actions", "draft-audio.ts"), { namedExports: { publishPendingLessonAudio: async () => ({ ok: false, error: "x" }) } });
const A = await import("@/actions/importacao-audiocards");

const reset = () => {
  sessionUser = { id: EDITOR };
  sessionRole = "content_admin";
  adminCalls = 0;
  rpcCalls = [];
  tablesRead = [];
  revalidated = [];
  importRow = { id: 7, resource: "audiocards", status: "cancelada" };
  pageRows = [];
  rpcAnswer = () => ({ data: { ok: true } });
};

const item = (over: Partial<AudioImportItem> & { lesson_id: number }): AudioImportItem => ({
  seq: over.lesson_id,
  topic: `Tema ${over.lesson_id}`,
  file: `tema-${over.lesson_id}-A.mp3`,
  size: 1000,
  sha256: null,
  change: "atualizada",
  state: "publicado",
  storage_path: null,
  uploaded_at: null,
  previous_url: `https://cdn.example/${over.lesson_id}-antes.mp3`,
  new_url: `https://cdn.example/${over.lesson_id}-importado.mp3`,
  error: null,
  ...over,
});

// ── the pure rules ───────────────────────────────────────────────────────────────────────────────────────────────

test("an AudioCard 'had audio before' only when the previous address is a real address", () => {
  assert.equal(hasPreviousAudio({ previous_url: "https://cdn.example/a.mp3" }), true);
  for (const none of [null, "", "   "]) {
    assert.equal(hasPreviousAudio({ previous_url: none }), false);
    assert.equal(revertKindOf({ previous_url: none }), "no_audio");
  }
  assert.equal(revertKindOf({ previous_url: "https://cdn.example/a.mp3" }), "previous");
});

test("PREPARE: only a published audio that the lesson still plays; the kind says what will come back", () => {
  const withPrev = item({ lesson_id: 1 });
  const noPrev = item({ lesson_id: 2, previous_url: null, change: "nova" });
  assert.deepEqual(prepareVerdict(withPrev, withPrev.new_url), { ok: true, kind: "previous" });
  assert.deepEqual(prepareVerdict(noPrev, noPrev.new_url), { ok: true, kind: "no_audio" }, "no previous audio is no longer a refusal: it goes back to no audio");
  assert.deepEqual(prepareVerdict(withPrev, "https://cdn.example/outro.mp3"), { ok: false, reason: "CHANGED_AFTER" });
  assert.deepEqual(prepareVerdict(withPrev, null), { ok: false, reason: "CHANGED_AFTER" }, "audio removed by someone else after the import");
  assert.deepEqual(prepareVerdict({ ...withPrev, state: "reversao_pendente" }, withPrev.new_url), { ok: false, reason: "ALREADY_PREPARED" });
  for (const state of ["planejado", "guardado", "descartado", "mantido", "falhou", "revertido"] as const) {
    assert.deepEqual(prepareVerdict({ ...withPrev, state }, withPrev.new_url), { ok: false, reason: "NOT_PUBLISHED" }, state);
  }
  assert.deepEqual(prepareVerdict({ ...withPrev, new_url: null }, null), { ok: false, reason: "NOT_PUBLISHED" });
});

test("CONFIRM: only what was prepared, and only while the lesson still plays the imported audio", () => {
  const prepared = item({ lesson_id: 1, state: "reversao_pendente" });
  assert.deepEqual(confirmVerdict(prepared, prepared.new_url), { ok: true, kind: "previous" });
  assert.deepEqual(confirmVerdict(prepared, "https://cdn.example/trocado-depois.mp3"), { ok: false, reason: "CHANGED_AFTER" });
  assert.deepEqual(confirmVerdict({ ...prepared, state: "publicado" }, prepared.new_url), { ok: false, reason: "NOT_PREPARED" }, "nothing takes effect without a preparation");
  assert.deepEqual(confirmVerdict({ ...prepared, state: "revertido" }, prepared.new_url), { ok: false, reason: "NOT_PREPARED" }, "and never twice");
});

test("the screen's view of a prepared item: the audio playing now, the one that returns (or none), whether confirming would be refused", () => {
  const prev = item({ lesson_id: 1, state: "reversao_pendente" });
  const none = item({ lesson_id: 2, state: "reversao_pendente", previous_url: null, change: "nova" });
  assert.deepEqual(preparedView(prev, prev.new_url), { kind: "previous", importedUrl: prev.new_url, returnsToUrl: prev.previous_url, canConfirm: true });
  assert.deepEqual(preparedView(none, none.new_url), { kind: "no_audio", importedUrl: none.new_url, returnsToUrl: null, canConfirm: true });
  assert.equal(preparedView(prev, "https://cdn.example/trocado.mp3").canConfirm, false);
  assert.equal(isRevertPrepared(prev), true);
  assert.equal(isRevertPrepared({ state: "publicado" }), false);
});

test("'Reverter' offers only the audios it could prepare", () => {
  const rows = [
    { ...item({ lesson_id: 1 }), currentUrl: "https://cdn.example/1-importado.mp3" }, // ok
    { ...item({ lesson_id: 2, previous_url: null }), currentUrl: "https://cdn.example/2-importado.mp3" }, // ok, no previous
    { ...item({ lesson_id: 3 }), currentUrl: "https://cdn.example/3-trocado.mp3" }, // changed after the import
    { ...item({ lesson_id: 4, state: "reversao_pendente" }), currentUrl: "https://cdn.example/4-importado.mp3" }, // already prepared
    { ...item({ lesson_id: 5, state: "revertido" }), currentUrl: "https://cdn.example/5-antes.mp3" },
  ];
  assert.deepEqual(preparableItems(rows).map((r) => r.lesson_id), [1, 2]);
});

test("the page's import status treats a prepared revert like a published audio", () => {
  assert.equal(pageStatusOf([{ state: "reversao_pendente" }]), "publicada");
  assert.equal(pageStatusOf([{ state: "revertido" }, { state: "descartado" }]), "publicada");
  assert.equal(pageStatusOf([{ state: "guardado" }, { state: "reversao_pendente" }]), "rascunho");
  assert.equal(pageStatusOf([{ state: "descartado" }]), "cancelada");
});

test("the database's answer becomes a result; an error or an unknown answer is a failure, never success", () => {
  assert.deepEqual(revertResultOf(5, { ok: true, kind: "no_audio" }, false), { lessonId: 5, result: "ok", kind: "no_audio" });
  assert.deepEqual(revertResultOf(5, { ok: true, kind: "previous", url: "x" }, false), { lessonId: 5, result: "ok", kind: "previous" });
  assert.deepEqual(revertResultOf(5, { ok: true }, false), { lessonId: 5, result: "ok" });
  for (const e of ["CHANGED_AFTER", "NOT_PUBLISHED", "ALREADY_PREPARED", "NOT_PREPARED", "NOT_IN_HISTORY", "ALREADY_CURRENT", "NOT_FOUND"]) {
    assert.deepEqual(revertResultOf(5, { ok: false, error: e }, false), { lessonId: 5, result: e });
  }
  assert.deepEqual(revertResultOf(5, { ok: false, error: "SOMETHING_NEW" }, false), { lessonId: 5, result: "FAILED" });
  assert.deepEqual(revertResultOf(5, null, false), { lessonId: 5, result: "FAILED" });
  assert.deepEqual(revertResultOf(5, { ok: true }, true), { lessonId: 5, result: "FAILED" }, "a database error wins over a stray ok");
});

test("lesson ids from the browser: whole numbers, no repeats, stable order; anything else is refused", () => {
  assert.deepEqual(cleanLessonIds([9, 3, 3, 7]), [3, 7, 9]);
  assert.deepEqual(cleanLessonIds([1.5, -2, 0, "4", null, 6]), [6]);
  assert.equal(cleanLessonIds("1"), null);
  assert.equal(cleanLessonIds(undefined), null);
  assert.equal(cleanLessonIds(Array.from({ length: 1001 }, (_, i) => i + 1)), null);
});

// ── the real Server Actions ──────────────────────────────────────────────────────────────────────────────────────

test("only content editors can prepare, confirm or cancel: anyone else is refused before the database is reached", async () => {
  const calls = [
    () => A.prepareAudioImportRevert(7),
    () => A.confirmAudioImportRevert(7, [1]),
    () => A.cancelAudioImportRevert(7, [1]),
  ];
  for (const [user, role] of [[null, null], [{ id: EDITOR }, "member"], [{ id: EDITOR }, "support_admin"], [{ id: EDITOR }, "billing_admin"], [{ id: EDITOR }, null]] as const) {
    for (const call of calls) {
      reset();
      sessionUser = user;
      sessionRole = role;
      assert.deepEqual(await call(), { ok: false, error: "FORBIDDEN" }, `${String(role)}`);
      assert.equal(adminCalls, 0, "the database client was never created");
      assert.equal(rpcCalls.length, 0);
    }
  }
  for (const role of ["content_admin", "super_admin"]) {
    reset();
    sessionRole = role;
    assert.equal((await A.cancelAudioImportRevert(7, [1])).ok, true, role);
  }
});

test("PREPARE calls only the prepare function, once per published item, as the signed-in editor — and never reads or writes lessons", async () => {
  reset();
  pageRows = [
    {
      page_id: 100,
      status: "publicada",
      updated_at: "2026-12-14T10:00:00Z",
      items: [
        item({ lesson_id: 11 }),
        item({ lesson_id: 12, previous_url: null, change: "nova" }),
        item({ lesson_id: 13, state: "guardado", new_url: null }),
        item({ lesson_id: 14, state: "revertido" }),
        item({ lesson_id: 15, state: "reversao_pendente" }),
      ],
    },
  ];
  rpcAnswer = (_fn, args) => (args.p_lesson_id === 11 ? { data: { ok: true, kind: "previous" } } : { data: { ok: true, kind: "no_audio" } });
  const res = await A.prepareAudioImportRevert(7);
  assert.deepEqual(res, {
    ok: true,
    items: [
      { lessonId: 11, result: "ok", kind: "previous" },
      { lessonId: 12, result: "ok", kind: "no_audio" },
    ],
  });
  assert.deepEqual(rpcCalls.map((c) => c.fn), Array(2).fill("content_import_audio_revert_prepare"));
  assert.deepEqual(rpcCalls.map((c) => c.args), [
    { p_import_id: 7, p_lesson_id: 11, p_user: EDITOR },
    { p_import_id: 7, p_lesson_id: 12, p_user: EDITOR },
  ]);
  assert.ok(!tablesRead.includes("lessons"), "preparing never touches lessons from the application");
  assert.ok(!rpcCalls.some((c) => /restore|confirm/.test(c.fn)), "and never calls a function that changes the audio");
});

test("PREPARE reports the refusals of the database (audio changed after the import) and a database error as FAILED, item by item", async () => {
  reset();
  pageRows = [{ page_id: 100, status: "publicada", updated_at: "x", items: [item({ lesson_id: 21 }), item({ lesson_id: 22 }), item({ lesson_id: 23 })] }];
  rpcAnswer = (_fn, args) =>
    args.p_lesson_id === 21 ? { data: { ok: false, error: "CHANGED_AFTER" } } : args.p_lesson_id === 22 ? { error: { message: "boom" } } : { data: { ok: true, kind: "previous" } };
  const errors = console.error;
  console.error = () => undefined;
  try {
    assert.deepEqual(await A.prepareAudioImportRevert(7), {
      ok: true,
      items: [
        { lessonId: 21, result: "CHANGED_AFTER" },
        { lessonId: 22, result: "FAILED" },
        { lessonId: 23, result: "ok", kind: "previous" },
      ],
    });
  } finally {
    console.error = errors;
  }
});

test("CONFIRM calls only the confirm function for the lessons named, once each, and revalidates the audio screens only when something changed", async () => {
  reset();
  rpcAnswer = (_fn, args) => (args.p_lesson_id === 32 ? { data: { ok: false, error: "CHANGED_AFTER" } } : { data: { ok: true, kind: args.p_lesson_id === 33 ? "no_audio" : "previous" } });
  const res = await A.confirmAudioImportRevert(7, [33, 31, 32, 31]);
  assert.deepEqual(res, {
    ok: true,
    items: [
      { lessonId: 31, result: "ok", kind: "previous" },
      { lessonId: 32, result: "CHANGED_AFTER" },
      { lessonId: 33, result: "ok", kind: "no_audio" },
    ],
  });
  assert.deepEqual(rpcCalls.map((c) => c.fn), Array(3).fill("content_import_audio_revert_confirm"));
  assert.ok(rpcCalls.every((c) => c.args.p_import_id === 7 && c.args.p_user === EDITOR));
  assert.ok(!tablesRead.includes("lessons"), "the application never writes lessons: the database function does, with the compare-and-set");
  assert.ok(revalidated.includes("/admin/pages") && revalidated.includes("/admin/importar/7"));

  reset();
  rpcAnswer = () => ({ data: { ok: false, error: "CHANGED_AFTER" } });
  await A.confirmAudioImportRevert(7, [1]);
  assert.ok(!revalidated.includes("/admin/pages"), "nothing changed, so the page editor is not refreshed");
});

test("CONFIRM and CANCEL refuse a bad lesson list or an import that is not an AudioCards import, without calling the database functions", async () => {
  for (const call of [(i: number, l: unknown) => A.confirmAudioImportRevert(i, l as number[]), (i: number, l: unknown) => A.cancelAudioImportRevert(i, l as number[])]) {
    reset();
    assert.deepEqual(await call(7, "1,2"), { ok: false, error: "NOT_FOUND" });
    assert.deepEqual(await call(7, undefined), { ok: false, error: "NOT_FOUND" });
    assert.equal(rpcCalls.length, 0);
    reset();
    importRow = { id: 7, resource: "flashcards", status: "aberta" };
    assert.deepEqual(await call(7, [1]), { ok: false, error: "NOT_FOUND" });
    reset();
    importRow = null;
    assert.deepEqual(await call(7, [1]), { ok: false, error: "NOT_FOUND" });
    assert.equal(rpcCalls.length, 0);
  }
  reset();
  assert.deepEqual(await A.prepareAudioImportRevert(Number.NaN), { ok: false, error: "NOT_FOUND" });
});

test("CANCEL calls only the cancel function: no lesson changes", async () => {
  reset();
  const res = await A.cancelAudioImportRevert(7, [41, 42]);
  assert.deepEqual(res, { ok: true, items: [{ lessonId: 41, result: "ok" }, { lessonId: 42, result: "ok" }] });
  assert.deepEqual(rpcCalls.map((c) => c.fn), Array(2).fill("content_import_audio_revert_cancel"));
  assert.ok(!tablesRead.includes("lessons"));
  assert.ok(!revalidated.includes("/admin/pages"), "no audio changed");
});

test("the old immediate revert is gone, and no revert action writes audio itself", () => {
  assert.ok(!("revertAudioImport" in A), "revertAudioImport no longer exists");
  for (const name of ["prepareAudioImportRevert", "confirmAudioImportRevert", "cancelAudioImportRevert"]) assert.equal(typeof (A as Record<string, unknown>)[name], "function");
  const revertCode = actionSrc.slice(actionSrc.indexOf("export async function prepareAudioImportRevert") - 600);
  assert.ok(!/lesson_audio_restore/.test(revertCode), "the immediate restore function is not called from the import any more");
  assert.ok(!/from\("lessons"\)\s*\.(update|insert|delete|upsert)/.test(revertCode));
  assert.ok(!/from\("lesson_audio_history"\)/.test(revertCode));
  assert.ok(!/storage|removeProtectedAudio|deleteCdnCopy|\.remove\(/.test(revertCode), "no file is ever deleted by a revert");
});

// ── the patch ────────────────────────────────────────────────────────────────────────────────────────────────────

const fn = (name: string) => {
  const start = patch.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(start >= 0, name);
  return patch.slice(start, patch.indexOf("$$;", patch.indexOf("AS $$", start)) + 3);
};

test("the patch: additive, one short transaction, LF, service_role only", () => {
  assert.ok(!raw(patchPath).includes(13), "LF line endings only");
  assert.ok(!raw(path.join(ROOT, "..", "schema-patch-importacao-audio-reversao-rollback.sql")).includes(13));
  assert.match(patch, /^BEGIN;\nSET LOCAL lock_timeout = '3s';/m);
  assert.match(patch, /\nCOMMIT;\s*$/);
  for (const f of ["content_import_audio_item_index(jsonb, bigint)", "content_import_audio_revert_prepare(bigint, bigint, uuid)", "content_import_audio_revert_cancel(bigint, bigint, uuid)", "content_import_audio_revert_confirm(bigint, bigint, uuid)"]) {
    assert.ok(patch.includes(`REVOKE ALL ON FUNCTION public.${f} FROM PUBLIC, anon, authenticated;`), `revoke ${f}`);
    assert.ok(patch.includes(`GRANT EXECUTE ON FUNCTION public.${f} TO service_role;`), `grant ${f}`);
  }
  assert.ok(!/GRANT[^;]*\b(anon|authenticated|PUBLIC)\b/.test(patch.replace(/--.*$/gm, "").replace(/REVOKE[^;]*;/g, "")), "nothing is granted to anon, authenticated or public");
  for (const f of ["prepare", "cancel", "confirm"]) assert.match(fn(`content_import_audio_revert_${f}`), /SECURITY DEFINER\s+SET search_path = public/);
});

test("the patch leaves the live functions alone and deletes nothing", () => {
  assert.ok(!/FUNCTION public\.lesson_audio_restore\(/.test(patch.replace(/--.*$/gm, "")), "lesson_audio_restore is not redefined");
  assert.ok(!/FUNCTION public\.lesson_audio_pending_publish\(/.test(patch.replace(/--.*$/gm, "")));
  const code = patch.replace(/--.*$/gm, "");
  assert.ok(!/\bDELETE\s+FROM\b|\bTRUNCATE\b|\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b/i.test(code), "no delete, truncate or drop of data");
  assert.ok(!/storage\.(objects|buckets)/i.test(code), "no storage object is touched");
});

test("the patch: the compare-and-set is INSIDE the confirm transaction, with the lesson row locked", () => {
  const confirm = fn("content_import_audio_revert_confirm");
  const lock = confirm.indexOf("FROM public.lessons WHERE id = p_lesson_id FOR UPDATE");
  const compare = confirm.indexOf("cur IS DISTINCT FROM newu");
  const write = confirm.indexOf("UPDATE public.lessons SET audio_url");
  assert.ok(lock > 0 && compare > lock && write > compare, "lock, then compare, then write");
  assert.match(confirm, /FOR UPDATE OF cip/, "the import's log row is locked too");
  assert.match(confirm, /'CHANGED_AFTER'/);
  // with a previous audio -> its address; without -> NULL, and the history keeps the imported address
  assert.match(confirm, /UPDATE public\.lessons SET audio_url = prev WHERE id = p_lesson_id;[\s\S]*'restauracao'/);
  assert.match(confirm, /UPDATE public\.lessons SET audio_url = NULL WHERE id = p_lesson_id;[\s\S]*VALUES \(p_lesson_id, cur, NULL, 'reversao_sem_audio', p_user\)/);
  // one transaction: audio, history, import log and audit log together (no COMMIT or second statement outside the function)
  assert.match(confirm, /INSERT INTO public\.lesson_audio_history[\s\S]*UPDATE public\.content_import_pages[\s\S]*INSERT INTO public\.admin_audit_log/);
});

test("the patch: prepare and cancel never write lessons or the history", () => {
  for (const f of ["prepare", "cancel"]) {
    const body = fn(`content_import_audio_revert_${f}`);
    assert.ok(!/UPDATE public\.lessons|INSERT INTO public\.lesson_audio_history/.test(body), f);
  }
  const prepare = fn("content_import_audio_revert_prepare");
  assert.match(prepare, /cur IS DISTINCT FROM newu THEN RETURN jsonb_build_object\('ok', false, 'error', 'CHANGED_AFTER'\)/, "the same protection at preparation");
});

test("the patch: the history accepts 'went back to no audio' only in its own form, and the rollback refuses to lose it", () => {
  assert.match(patch, /ALTER COLUMN new_url DROP NOT NULL/);
  assert.match(patch, /CHECK \(source IN \('audio_pendente', 'restauracao', 'reversao_sem_audio'\)\)/);
  assert.match(patch, /CHECK \(\(new_url IS NULL\) = \(source = 'reversao_sem_audio'\)\)/);
  assert.match(rollback, /RAISE EXCEPTION 'ROLLBACK_REFUSED/);
  assert.ok(!/\bDELETE\s+FROM\b|\bTRUNCATE\b/i.test(rollback.replace(/--.*$/gm, "")), "the rollback deletes no history");
  assert.match(rollback, /^BEGIN;\nSET LOCAL lock_timeout = '3s';/m);
  assert.ok(!/^SET LOCK_TIMEOUT|^SET lock_timeout/im.test(rollback), "no session-level setting");
});

// ── the audio history keeps offering the imported file ───────────────────────────────────────────────────────────

test("after an AudioCard went back to no audio, the audio history still lists the imported file (so 'Restaurar' can bring it back)", () => {
  const I = "https://cdn.example/importado.mp3";
  const P = "https://cdn.example/anterior.mp3";
  const h = (id: number, previousUrl: string | null, newUrl: string | null, source: AudioHistoryEntry["source"]): AudioHistoryEntry => ({ id, previousUrl, newUrl, source, changedAt: `2026-12-14T1${id}:00:00Z` });
  // no audio before the import: publication (nothing -> I), then the revert (I -> nothing); newest first
  const none = [h(2, I, null, "reversao_sem_audio"), h(1, null, I, "audio_pendente")];
  assert.deepEqual(earlierAddresses(none, null), [I]);
  // restored from the history: it is the current audio again, and nothing else is offered
  assert.deepEqual(earlierAddresses([h(3, null, I, "restauracao"), ...none], I), []);
  // a previous audio existed: the import's own publication offers both
  assert.deepEqual(earlierAddresses([h(1, P, I, "audio_pendente")], I), [P]);
  assert.deepEqual(earlierAddresses([h(2, I, P, "restauracao"), h(1, P, I, "audio_pendente")], P), [I]);
});

// ── the screen and its strings ───────────────────────────────────────────────────────────────────────────────────

test("the screen: 'Reverter' prepares; only the confirmation dialog confirms; the audio is shown before the choice", () => {
  assert.ok(!/revertAudioImport\b/.test(clientSrc), "the old immediate action is not used");
  assert.match(clientSrc, /onClick=\{prepareRevert\}/);
  assert.ok(!/prepareRevert\(\)[\s\S]{0,40}confirmAudioImportRevert/.test(clientSrc), "preparing never confirms");
  // the confirm action is reachable only from the dialog's button, and the dialog is opened by the row / "confirm all" buttons
  assert.equal((clientSrc.match(/confirmRevert\(/g) ?? []).length, 2, "defined once, called once (from the dialog)");
  assert.equal((clientSrc.match(/setConfirm\(\{ kind: "revert-confirm"/g) ?? []).length, 2, "one per item and one for all");
  assert.equal((clientSrc.match(/setConfirm\(\{ kind: "revert-cancel"/g) ?? []).length, 2);
  // each prepared item: the imported audio and the audio that returns (or the explicit "no audio" box)
  assert.match(clientSrc, /src=\{v\.importedUrl\}/);
  assert.match(clientSrc, /src=\{v\.returnsToUrl\}/);
  assert.match(clientSrc, /data-testid="audio-revert-no-audio"/);
  assert.match(clientSrc, /disabled=\{pending \|\| !v\.canConfirm\}/, "a refused item cannot be confirmed from the screen");
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|text-(red|green|blue)-\d/.test(clientSrc), "semantic color tokens only");
});

const locale = (name: string) => JSON.parse(read(ROOT, "src", "locales", "admin", `${name}.json`)) as { importacao: { audiocards: Record<string, Record<string, unknown>> } };
const flat = (o: Record<string, unknown>, prefix = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? flat(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`]));

test("strings: every revert key the screen uses exists in pt-BR and en, with the same keys in both", () => {
  const pt = locale("pt-BR").importacao.audiocards;
  const en = locale("en").importacao.audiocards;
  assert.deepEqual(flat(pt.revert).sort(), flat(en.revert).sort());
  assert.deepEqual(flat(pt.states).sort(), flat(en.states).sort());
  const used = [...clientSrc.matchAll(/importacao\.audiocards\.revert\.([A-Za-z.]+)/g)].map((m) => m[1]).filter((k) => !k.endsWith("."));
  const has = (tree: Record<string, unknown>, key: string) => {
    const parts = key.split(".");
    let node: unknown = tree;
    for (const p of parts) {
      if (!node || typeof node !== "object") return false;
      const o = node as Record<string, unknown>;
      node = p in o ? o[p] : ["zero", "one", "other"].some((s) => `${p}_${s}` in o) ? "plural" : undefined;
      if (node === undefined) return false;
    }
    return true;
  };
  for (const k of new Set(used)) {
    assert.ok(has(pt.revert, k), `pt-BR revert.${k}`);
    assert.ok(has(en.revert, k), `en revert.${k}`);
  }
  // every answer the database can give has a sentence, plus what was done
  for (const k of ["prepared", "restored", "restoredNone", "cancelled", "CHANGED_AFTER", "NOT_PUBLISHED", "ALREADY_PREPARED", "NOT_PREPARED", "NOT_IN_HISTORY", "ALREADY_CURRENT", "NOT_FOUND", "FAILED"]) {
    assert.ok(typeof (pt.revert.result as Record<string, unknown>)[k] === "string", `pt-BR result.${k}`);
    assert.ok(typeof (en.revert.result as Record<string, unknown>)[k] === "string", `en result.${k}`);
  }
  for (const s of ["reversao_pendente", "revertido", "revertido_sem_audio"]) {
    assert.ok(typeof pt.states[s] === "string" && typeof en.states[s] === "string", `states.${s}`);
  }
  // the old promise ("keeps the imported audio", "immediate") is gone from the explanation
  assert.ok(!/imediata|mantém o áudio importado/i.test(JSON.stringify(pt.revert)));
  assert.match(String(pt.revert.noAudioBox), /sem áudio/i);
  assert.match(String(pt.revert.noAudioBox), /histórico/i);
});
