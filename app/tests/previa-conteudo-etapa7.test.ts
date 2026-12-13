// Pré-visualização nos editores de conteúdo — Etapa 7: MemoreCards (importação como rascunho) (Karina 2026-12-12).
// Test environment only. Covers: the draft helpers (what a card entry may be, the private file path, the size and
// type checks), the version history (version N = the set a publication published; 0 = the original), the safety
// guard that keeps a test database from writing to a remote CDN zone, the role gate of every action (behaviour),
// the server code and the patch (private bucket, no policy, service role only, error codes, rollback), that the
// preview records NOTHING (behaviour + source), the admin pages, the sidebar link and the strings in both languages.
// The database behaviour is run by scripts/previa-etapa7-cenarios.js on the test database.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CDN_DRAFT_FOLDER,
  MAX_DRAFT_CARDS,
  MAX_IMAGE_BYTES,
  MEMORECARD_DRAFT_BUCKET,
  ORIGINAL_VERSION,
  PUBLISH_ERROR_KEY,
  RESTORE_ERROR_KEY,
  UPLOAD_ERROR_KEY,
  buildHistory,
  cdnTargetAllowed,
  draftImagePath,
  draftPathsOf,
  imageExtensionFor,
  isAllowedImageMime,
  isNewDraftCard,
  isPublicImageUrl,
  isValidDimension,
  isValidDraftPath,
  memorecardsPreviewRoute,
  normalizeDraftCards,
  publishedAsDraft,
  sameAsPublished,
  sameDraftCards,
  samePublished,
  sanitizeImageStem,
  sniffImageMime,
  toPublishedCards,
  type MemorecardDraftCard,
  type PublishedCard,
  type VersionRow,
} from "@/lib/memorecards-drafts-shared";
import { PREVIEW_HEADER, isPreviewPath } from "@/lib/content-drafts/shared";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const read = (...p: string[]) => readFileSync(path.join(...p), "utf8").split("\r\n").join("\n");
const src = (...p: string[]) => read(SRC, ...p);
const file = (...p: string[]) => pathToFileURL(path.join(ROOT, ...p)).href;
const patch = read(ROOT, "..", "schema-patch-previa-conteudo-etapa7.sql");
const rollback = read(ROOT, "..", "schema-patch-previa-conteudo-etapa7-rollback.sql");

// ── stand-ins for the seams the actions and the Revisão actions reach ───────────────────────────────────────────
let previewHeader: string | null = "1";
let sessionUser: { id: string } | null = null;
let sessionRole: string | null = null;
let clientCalls = 0;
let adminCalls = 0;
let serverLibCalls = 0;

mock.module(file("node_modules", "next", "headers.js"), {
  namedExports: {
    headers: async () => ({ get: (k: string) => (k === PREVIEW_HEADER ? previewHeader : null) }),
    cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }),
  },
});
mock.module(file("node_modules", "next", "cache.js"), {
  namedExports: { revalidatePath: () => undefined, revalidateTag: () => undefined },
});
mock.module(file("src", "lib", "supabase", "server.ts"), {
  namedExports: {
    createClient: async () => {
      clientCalls++;
      return {
        auth: { getUser: async () => ({ data: { user: sessionUser } }) },
        from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: sessionRole ? { role: sessionRole } : null }) }) }) }),
      };
    },
  },
});
mock.module(file("src", "lib", "supabase", "admin.ts"), {
  namedExports: {
    createAdminClient: () => {
      adminCalls++;
      throw new Error("REACHED_ADMIN");
    },
  },
});
mock.module(file("src", "lib", "content-drafts", "draft-audio-server.ts"), {
  namedExports: { deleteCdnCopy: async () => undefined, bunnyConfig: () => null },
});
const serverLibStub = async () => {
  serverLibCalls++;
  throw new Error("REACHED_SERVER_LIB");
};
mock.module(file("src", "lib", "memorecards-drafts-server.ts"), {
  namedExports: {
    loadDraft: serverLibStub,
    loadThemePage: serverLibStub,
    promoteDraftImages: serverLibStub,
    readImageUpload: serverLibStub,
    removeDraftImages: serverLibStub,
    signedDraftImageUrls: serverLibStub,
    storeDraftImage: serverLibStub,
  },
});
// seams of the student-side Revisão actions (as in the Etapas 1+2 test)
mock.module(file("src", "lib", "access", "viewer-access.ts"), { namedExports: { getAccessScope: async () => "full" } });
mock.module(file("src", "lib", "medhelp-60d.ts"), { namedExports: { get60dAccess: async () => ({ unlocked: true }) } });
mock.module(file("src", "lib", "medhelp60", "cycle.ts"), { namedExports: { getD60Cycle: async () => null } });
mock.module(file("src", "lib", "access", "page-access.ts"), { namedExports: { medhelp60MayOpenLesson: async () => true } });
mock.module(file("src", "lib", "review", "queries.ts"), {
  namedExports: { examAheadFor: () => 0, getFormulaRereadDue: async () => null, getMemorecardRereadDue: async () => null },
});
mock.module(file("src", "lib", "access", "review-scope.ts"), { namedExports: { reviewItemAllowedForViewer: async () => true, reviewScopeFor: async () => "full", loadAllowedScheduleRows: async () => [] } });

// ── fixtures ─────────────────────────────────────────────────────────────────────────────────────────────────────
const UUID = "0123abcd-4567-89ef-0123-456789abcdef";
const NEW_PATH = `theme-5/1765500000000-0123abcd456789ef0123456789abcdef-cartao-1.png`;
const kept = (n: number): MemorecardDraftCard => ({ image_url: `https://cdn.example/m/${n}.webp`, width: 800, height: 1000 });
const pub = (n: number): PublishedCard => ({ image_url: `https://cdn.example/m/${n}.webp`, width: 800, height: 1000 });

// ── 1. the draft helpers ───────────────────────────────────────────────────────────────────────────────────────

test("sizes are whole numbers of pixels, 1..32767", () => {
  for (const ok of [1, 800, 32767]) assert.equal(isValidDimension(ok), true, String(ok));
  for (const bad of [0, -1, 32768, 1.5, NaN, Infinity, "800", null, undefined]) assert.equal(isValidDimension(bad), false, String(bad));
});

test("only WebP, PNG and JPEG are accepted, and the file's own bytes decide what it is", () => {
  assert.equal(isAllowedImageMime("image/webp"), true);
  assert.equal(isAllowedImageMime("image/png"), true);
  assert.equal(isAllowedImageMime("image/jpeg"), true);
  for (const bad of ["image/gif", "image/svg+xml", "text/html", "application/pdf", ""]) assert.equal(isAllowedImageMime(bad), false, bad);
  assert.equal(imageExtensionFor("image/jpeg"), "jpg");
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  const jpg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
  const webp = Uint8Array.from([...Buffer.from("RIFF"), 1, 2, 3, 4, ...Buffer.from("WEBPVP8 ")]);
  assert.equal(sniffImageMime(png), "image/png");
  assert.equal(sniffImageMime(jpg), "image/jpeg");
  assert.equal(sniffImageMime(webp), "image/webp");
  // a script or SVG renamed to .png is not an image
  assert.equal(sniffImageMime(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), null);
  assert.equal(sniffImageMime(Buffer.from("<script>alert(1)</script>")), null);
  assert.equal(sniffImageMime(Buffer.from("GIF89a....")), null);
  assert.equal(sniffImageMime(new Uint8Array()), null);
  assert.equal(MAX_IMAGE_BYTES, 10 * 1024 * 1024);
});

test("a stored file name is readable, safe and unguessable: theme / time / 32 random hex / name", () => {
  assert.equal(sanitizeImageStem("Cartão 1 (Final).PNG"), "cartao-1-final");
  assert.equal(sanitizeImageStem("../../etc/passwd.png"), "etc-passwd");
  assert.equal(sanitizeImageStem("###.png"), "card");
  assert.ok(sanitizeImageStem("x".repeat(300) + ".png").length <= 60);
  const p = draftImagePath(5, "Cartão 1.PNG", "image/png", 1765500000000, UUID);
  assert.equal(p, NEW_PATH);
  assert.equal(isValidDraftPath(5, p), true);
  // another theme's file, traversal, a public URL, wrong shape: none is a draft path of theme 5
  assert.equal(isValidDraftPath(6, p), false);
  for (const bad of [
    "theme-5/../theme-6/1765500000000-0123abcd456789ef0123456789abcdef-a.png",
    "/theme-5/1765500000000-0123abcd456789ef0123456789abcdef-a.png",
    "theme-5/1-0123abcd456789ef0123456789abcdef-a.png",
    "theme-5/1765500000000-short-a.png",
    "theme-5/1765500000000-0123abcd456789ef0123456789abcdef-a.gif",
    "theme-5/1765500000000-0123abcd456789ef0123456789abcdef-A.png",
    "https://cdn.example/m/1.webp",
    "",
    null,
    7,
  ]) assert.equal(isValidDraftPath(5, bad as never), false, String(bad));
  assert.equal(MEMORECARD_DRAFT_BUCKET, "memorecards-rascunho");
  assert.match(CDN_DRAFT_FOLDER, /^images\/memorecards\//);
});

test("a published address must be plain http(s), no spaces, never a protected reference", () => {
  assert.equal(isPublicImageUrl("https://cdn.example/m/1.webp"), true);
  assert.equal(isPublicImageUrl("http://127.0.0.1:5480/teste/images/a.png"), true);
  for (const bad of ["", "javascript:alert(1)", "data:image/png;base64,AAA", "//cdn.example/x.png", "https://x/a b.png", "rascunho:theme-5/x.png", `https://x/${"a".repeat(2000)}`, null, 1]) {
    assert.equal(isPublicImageUrl(bad as never), false, String(bad).slice(0, 40));
  }
});

test("a save request is cleaned: new images of THIS theme or kept public addresses, sizes in range, a sensible count", () => {
  const ok = normalizeDraftCards(5, [
    { path: NEW_PATH, width: 1200, height: 1500, filename: "Cartão 1.png", extra: "dropped" },
    { image_url: "https://cdn.example/m/2.webp", width: 800, height: 1000, extra: "dropped" },
  ]);
  assert.deepEqual(ok, [
    { path: NEW_PATH, width: 1200, height: 1500, filename: "Cartão 1.png" },
    { image_url: "https://cdn.example/m/2.webp", width: 800, height: 1000 },
  ]);
  assert.deepEqual(normalizeDraftCards(5, []), []);
  for (const bad of [
    "x",
    null,
    [null],
    ["x"],
    [{ path: NEW_PATH, width: 0, height: 10, filename: "a" }],
    [{ path: NEW_PATH, width: 10, height: 99999, filename: "a" }],
    [{ path: "theme-6/1765500000000-0123abcd456789ef0123456789abcdef-a.png", width: 10, height: 10, filename: "a" }],
    [{ image_url: "javascript:1", width: 10, height: 10 }],
    [{ width: 10, height: 10 }],
    Array.from({ length: MAX_DRAFT_CARDS + 1 }, () => kept(1)),
  ]) assert.equal(normalizeDraftCards(5, bad), null, JSON.stringify(bad).slice(0, 60));
  assert.equal(normalizeDraftCards(5, Array.from({ length: MAX_DRAFT_CARDS }, (_, i) => kept(i)))?.length, MAX_DRAFT_CARDS);
});

test("draft comparison: order matters, a new image is identified by its file, a kept one by its address", () => {
  const a: MemorecardDraftCard[] = [kept(1), { path: NEW_PATH, width: 10, height: 10, filename: "a" }, kept(3)];
  assert.equal(sameDraftCards(a, [...a]), true);
  assert.equal(sameDraftCards(a, [a[1], a[0], a[2]]), false);
  assert.equal(sameDraftCards(a, a.slice(0, 2)), false);
  assert.equal(sameDraftCards([kept(1)], [{ ...kept(1), width: 801 }]), false);
  assert.deepEqual(draftPathsOf(a), [NEW_PATH]);
  assert.equal(isNewDraftCard(a[1]), true);
  assert.equal(isNewDraftCard(a[0]), false);
});

test("the published cards open the editor as 'every card kept'; an untouched draft equals the published set", () => {
  const published = [pub(1), pub(2), pub(3)];
  const draft = publishedAsDraft(published);
  assert.equal(draft.every((c) => !isNewDraftCard(c)), true);
  assert.equal(sameAsPublished(draft, published), true);
  assert.equal(sameAsPublished([draft[1], draft[0], draft[2]], published), false, "a reorder is a change");
  assert.equal(sameAsPublished(draft.slice(0, 2), published), false, "a removal is a change");
  assert.equal(sameAsPublished([...draft, kept(9)], published), false);
  assert.deepEqual(toPublishedCards([{ image_url: "u", width: "10", height: 20, extra: 1 }, null, "x"]), [{ image_url: "u", width: 10, height: 20 }]);
  assert.deepEqual(toPublishedCards(null), []);
  assert.equal(samePublished([pub(1)], [pub(1)]), true);
  assert.equal(samePublished([pub(1)], [pub(2)]), false);
});

// ── 2. the version history ─────────────────────────────────────────────────────────────────────────────────────

const v = (version: number, before: PublishedCard[], after: PublishedCard[], source: VersionRow["source"] = "importacao", from: number | null = null): VersionRow => ({
  version,
  before_cards: before,
  after_cards: after,
  source,
  restored_from: from,
  published_by: "uuid-" + version,
  published_at: `2026-12-1${version}T10:00:00Z`,
});

test("history: version N is the set publication N published; version 0 is the ORIGINAL (what the first publication replaced); newest first", () => {
  const original = [pub(1), pub(2)];
  const rows = [v(1, original, [pub(3), pub(4), pub(5)]), v(2, [pub(3), pub(4), pub(5)], [pub(6)])];
  const h = buildHistory(rows, [pub(6)]);
  assert.deepEqual(h.map((e) => e.version), [2, 1, ORIGINAL_VERSION]);
  assert.deepEqual(h.map((e) => e.kind), ["importacao", "importacao", "original"]);
  assert.deepEqual(h[0].cards, [pub(6)]);
  assert.deepEqual(h[1].cards, [pub(3), pub(4), pub(5)]);
  assert.deepEqual(h[2].cards, original);
  // the published set is version 2: it is the current one and "Restaurar" on it would change nothing
  assert.deepEqual(h.map((e) => e.isCurrent), [true, false, false]);
  assert.deepEqual(h.map((e) => e.sameAsCurrent), [true, false, false]);
  assert.equal(h[2].publishedBy, null);
  assert.equal(h[2].publishedAt, null);
});

test("history: a restore is itself a version, remembers where it came from, and the newest entry equal to the published set is the current one", () => {
  const original = [pub(1), pub(2)];
  const rows = [
    v(1, original, [pub(3)]),
    v(2, [pub(3)], original, "restauracao", 0), // restored the original
  ];
  const h = buildHistory(rows, original);
  assert.deepEqual(h.map((e) => e.version), [2, 1, 0]);
  assert.equal(h[0].kind, "restauracao");
  assert.equal(h[0].restoredFrom, 0);
  // version 2 and the original hold the same set: only the newest one is "current"
  assert.deepEqual(h.map((e) => e.isCurrent), [true, false, false]);
  assert.deepEqual(h.map((e) => e.sameAsCurrent), [true, false, true]);
});

test("history: a theme never published through the editor has no history; one edited by hand since is current nowhere", () => {
  assert.deepEqual(buildHistory([], [pub(1)]), []);
  const h = buildHistory([v(1, [pub(1)], [pub(2)])], [pub(9)]);
  assert.equal(h.some((e) => e.isCurrent), false);
});

// ── 3. a test database must never write to a remote CDN zone ───────────────────────────────────────────────────

test("a LOCAL database refuses a REMOTE storage zone (the work copy's .env files still carry the production zone)", () => {
  const LOCAL_DB = "http://127.0.0.1:55321";
  const REMOTE_ZONE = "https://br.storage.bunnycdn.com/revalida";
  assert.equal(cdnTargetAllowed(LOCAL_DB, REMOTE_ZONE), false);
  assert.equal(cdnTargetAllowed("http://localhost:55321", REMOTE_ZONE), false);
  assert.equal(cdnTargetAllowed(LOCAL_DB, undefined), false, "no zone configured on a test database: refused");
  assert.equal(cdnTargetAllowed(LOCAL_DB, "http://127.0.0.1:5480/teste"), true);
  assert.equal(cdnTargetAllowed(LOCAL_DB, "http://localhost:5480/teste"), true);
  // a real (non-local) database keeps the real zone, as always
  assert.equal(cdnTargetAllowed("https://abc.supabase.co", REMOTE_ZONE), true);
});

// ── 4. the actions: content roles only, first thing (behaviour) ─────────────────────────────────────────────────

function uploadForm(): FormData {
  const fd = new FormData();
  fd.set("topicId", "5");
  fd.set("width", "100");
  fd.set("height", "100");
  fd.set("file", new File([new Uint8Array([1])], "a.png", { type: "image/png" }));
  return fd;
}

async function callAll() {
  const a = await import("@/actions/memorecard-drafts");
  const out: Record<string, unknown> = {};
  const call = async (name: string, fn: () => Promise<unknown>) => {
    try {
      out[name] = await fn();
    } catch (e) {
      out[name] = e instanceof Error ? e.message : String(e);
    }
  };
  await call("upload", () => a.uploadMemorecardDraftImage(uploadForm()));
  await call("save", () => a.saveMemorecardDraft(5, [], 1));
  await call("discard", () => a.discardMemorecardDraft(5, 1));
  await call("publish", () => a.publishMemorecardDraft(5, 1));
  await call("restore", () => a.restoreMemorecardVersion(5, 0));
  return out;
}

test("actions: with no session, or a student, a support or a billing administrator, every one is refused before any database or storage access", async () => {
  for (const [user, role] of [
    [null, null],
    [{ id: "u1" }, null],
    [{ id: "u1" }, "member"],
    [{ id: "u1" }, "support_admin"],
    [{ id: "u1" }, "billing_admin"],
  ] as const) {
    sessionUser = user;
    sessionRole = role;
    adminCalls = 0;
    serverLibCalls = 0;
    const out = await callAll();
    assert.deepEqual(out.upload, { ok: false, error: "forbidden" }, `${role}`);
    for (const k of ["save", "discard", "publish", "restore"]) assert.deepEqual(out[k], { ok: false, error: k === "restore" ? "FAILED" : "FAILED" }, `${role}/${k}`);
    assert.equal(adminCalls, 0, `${role}: no service-role client was created`);
    assert.equal(serverLibCalls, 0, `${role}: no storage or draft access`);
  }
});

test("actions: a content administrator or a super administrator goes on to the service-role client (and only then)", async () => {
  for (const role of ["content_admin", "super_admin"]) {
    sessionUser = { id: "u1" };
    sessionRole = role;
    adminCalls = 0;
    const out = await callAll();
    for (const k of ["upload", "save", "discard", "publish", "restore"]) assert.equal(out[k], "REACHED_ADMIN", `${role}/${k}`);
    assert.equal(adminCalls, 5, role);
  }
});

test("actions: nonsense arguments are refused before the database, even for an administrator", async () => {
  sessionUser = { id: "u1" };
  sessionRole = "super_admin";
  adminCalls = 0;
  const a = await import("@/actions/memorecard-drafts");
  assert.deepEqual(await a.saveMemorecardDraft(0, [], 1), { ok: false, error: "INVALID" });
  assert.deepEqual(await a.saveMemorecardDraft(5, [], -1), { ok: false, error: "INVALID" });
  assert.deepEqual(await a.saveMemorecardDraft(1.5, [], 1), { ok: false, error: "INVALID" });
  assert.deepEqual(await a.discardMemorecardDraft(5, 0), { ok: false, error: "FAILED" });
  assert.deepEqual(await a.publishMemorecardDraft(5, 0), { ok: false, error: "FAILED" });
  assert.deepEqual(await a.restoreMemorecardVersion(5, -1), { ok: false, error: "NO_VERSION" });
  assert.deepEqual(await a.restoreMemorecardVersion(5, 1.5), { ok: false, error: "NO_VERSION" });
  const fd = uploadForm();
  fd.set("width", "0");
  assert.deepEqual(await a.uploadMemorecardDraftImage(fd), { ok: false, error: "bad_size" });
  assert.equal(adminCalls, 0);
});

test("actions: source — a 'use server' file that exports only async functions, each checking the role first", () => {
  const s = src("actions", "memorecard-drafts.ts");
  assert.match(s, /^"use server";/);
  const exports = [...s.matchAll(/^export (\w+)/gm)].map((m) => m[1]);
  assert.deepEqual([...new Set(exports)], ["async"], "only async function exports");
  for (const fn of ["uploadMemorecardDraftImage", "saveMemorecardDraft", "discardMemorecardDraft", "publishMemorecardDraft", "restoreMemorecardVersion"]) {
    const start = s.indexOf(`export async function ${fn}(`);
    assert.ok(start >= 0, fn);
    const body = s.slice(s.indexOf("{\n", s.indexOf("):", start)) + 2);
    assert.match(body.slice(0, 160), /const editor = await requireContentEditor\(\);\s+if \(!editor\) return/, `${fn}: role first`);
  }
  assert.match(s, /const CONTENT_ROLES = \["super_admin", "content_admin"\];/);
  assert.ok(!/throw new Error/.test(s), "expected failures are returned, never thrown (production redacts thrown messages)");
});

test("actions: autosave is a compare-and-set on the revision; a taken revision overwrites nothing", () => {
  const s = src("actions", "memorecard-drafts.ts");
  assert.match(s, /\.update\(\{ cards: clean, revision: expectedRevision \+ 1[^}]*\}\)\s+\.eq\("topic_page_id", topicId\)\s+\.eq\("revision", expectedRevision\)/);
  assert.match(s, /error\.code === "23505"/);
  assert.match(s, /error: d \? "DRAFT_CHANGED" : "NOT_FOUND"/);
  // discard is also a compare-and-set
  assert.match(s, /\.delete\(\)\s+\.eq\("topic_page_id", topicId\)\s+\.eq\("revision", expectedRevision\)/);
});

test("actions: publication copies new images under NEW names first, undoes the copies on any failure, drops the private files only after success", () => {
  const s = src("actions", "memorecard-drafts.ts");
  const pub = s.slice(s.indexOf("export async function publishMemorecardDraft("), s.indexOf("export async function restoreMemorecardVersion("));
  const iPromote = pub.indexOf("promoteDraftImages(");
  const iRpc = pub.indexOf('admin.rpc("memorecard_draft_publish"');
  const iDrop = pub.indexOf("await dropCopies();");
  const iRemove = pub.indexOf("removeDraftImages(draftPathsOf(draft.cards))");
  assert.ok(iPromote > 0 && iRpc > iPromote && iDrop > iRpc && iRemove > iDrop, "promote → rpc → (failure) dropCopies → (success) removeDraftImages");
  assert.match(pub, /deleteCdnCopy\(remotePath\)/);
  assert.match(pub, /action: "memorecard_draft_published"/);
  assert.match(pub, /draft\.revision !== expectedRevision/);
  assert.match(s, /action: "memorecard_draft_discarded"/);
  assert.match(s, /action: "memorecard_version_restored"/);
  // the three admin writes go through the two database functions, never a direct memorecard_items write
  assert.ok(!/from\("memorecard_items"\)/.test(s));
  assert.ok(!/from\("memorecard_versions"\)/.test(s));
});

// ── 5. the server code ──────────────────────────────────────────────────────────────────────────────────────────

test("server: private bucket, signed addresses for one hour, files checked by their bytes, a remote zone refused on a test database", () => {
  const s = src("lib", "memorecards-drafts-server.ts");
  assert.match(s, /^import "server-only";/);
  assert.match(s, /const SIGNED_URL_SECONDS = 60 \* 60;/);
  assert.match(s, /createSignedUrls\(paths, SIGNED_URL_SECONDS\)/);
  assert.match(s, /upload\(path, upload\.bytes, \{ contentType: upload\.mime, upsert: false \}\)/);
  assert.match(s, /sniffImageMime\(bytes\)/);
  assert.match(s, /declared !== real/);
  assert.match(s, /file\.size > MAX_IMAGE_BYTES/);
  assert.match(s, /cdnTargetAllowed\(/);
  // a published file is never overwritten: new unguessable names
  assert.match(s, /crypto\.randomUUID\(\)\.replace\(\/-\/g, ""\)/);
  assert.match(s, /\$\{CDN_DRAFT_FOLDER\}\/\$\{topicId\}\/\$\{Date\.now\(\)\}-\$\{uuid32\(\)\}-/);
  assert.ok(!/getPublicUrl/.test(s), "the private bucket has no public address");
  // paging past PostgREST's 1000-row cap in the admin list
  assert.match(s, /\.range\(/);
});

test("the one change to an existing server module is an export: bunnyConfig", () => {
  assert.match(src("lib", "content-drafts", "draft-audio-server.ts"), /^export function bunnyConfig\(\)/m);
});

// ── 6. the patch ───────────────────────────────────────────────────────────────────────────────────────────────

test("patch: a private bucket, two tables with row security and no policy, nothing for students", () => {
  assert.match(patch, /VALUES \('memorecards-rascunho', 'memorecards-rascunho', false, 10485760, ARRAY\['image\/webp', 'image\/png', 'image\/jpeg'\]\)/);
  assert.match(patch, /ALTER TABLE public\.memorecard_drafts ENABLE ROW LEVEL SECURITY;/);
  assert.match(patch, /REVOKE ALL ON public\.memorecard_drafts FROM anon, authenticated;/);
  assert.match(patch, /GRANT SELECT, INSERT, UPDATE, DELETE ON public\.memorecard_drafts TO service_role;/);
  assert.match(patch, /ALTER TABLE public\.memorecard_versions ENABLE ROW LEVEL SECURITY;/);
  assert.match(patch, /REVOKE ALL ON public\.memorecard_versions FROM anon, authenticated, service_role;/);
  assert.match(patch, /GRANT SELECT ON public\.memorecard_versions TO service_role;/, "history is read-only for the service role: only the functions write it");
  assert.ok(!/CREATE POLICY/i.test(patch));
  assert.match(patch, /topic_page_id bigint\s+PRIMARY KEY REFERENCES public\.pages\(id\) ON DELETE CASCADE/);
  assert.match(patch, /UNIQUE \(topic_page_id, version\)/);
  assert.match(patch, /source\s+text\s+NOT NULL CHECK \(source IN \('importacao', 'restauracao'\)\)/);
  assert.match(patch, /CHECK \(\(source = 'restauracao'\) = \(restored_from IS NOT NULL\)\)/);
  // history survives a theme's deletion order: no foreign key from it
  assert.ok(!/memorecard_versions[\s\S]{0,400}REFERENCES public\.pages/.test(patch.slice(patch.indexOf("CREATE TABLE IF NOT EXISTS public.memorecard_versions"), patch.indexOf("ALTER TABLE public.memorecard_versions"))));
});

test("patch: additive and idempotent; it changes no existing table, column or policy", () => {
  assert.match(patch, /^BEGIN;$/m);
  assert.match(patch, /^COMMIT;$/m);
  assert.match(patch, /SET LOCAL lock_timeout = '3s';/);
  assert.ok(!/ALTER TABLE (public\.)?memorecard_items/i.test(patch), "the published table keeps its shape");
  assert.ok(!/DROP (TABLE|COLUMN|POLICY|TRIGGER)/i.test(patch));
  assert.ok(!/ALTER TABLE public\.(pages|specialties|review_schedule|quiz_|flashcard)/i.test(patch));
  for (const m of patch.matchAll(/CREATE TABLE ([^\n(]+)\(/g)) assert.match(m[1], /IF NOT EXISTS/);
  for (const m of patch.matchAll(/CREATE (?:OR REPLACE )?FUNCTION/g)) assert.ok(m[0].includes("OR REPLACE"));
});

test("patch: the two public functions are SECURITY DEFINER, pinned to public, and reachable only by the service role; the helpers by nobody", () => {
  for (const fn of ["memorecard_draft_publish(bigint, integer, uuid, jsonb)", "memorecard_version_restore(bigint, integer, uuid)"]) {
    assert.ok(patch.includes(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`), fn);
    assert.ok(patch.includes(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role;`), fn);
  }
  for (const fn of ["memorecard_dim(jsonb)", "memorecard_cards_of(bigint)", "memorecard_known_urls(bigint)", "memorecard_clean_cards(jsonb)", "memorecard_apply_cards(bigint, jsonb)"]) {
    assert.ok(patch.includes(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated, service_role;`), fn);
    assert.ok(!patch.includes(`GRANT EXECUTE ON FUNCTION public.${fn}`), fn);
  }
  const defs = patch.split("CREATE OR REPLACE FUNCTION").slice(1);
  assert.equal(defs.length, 7);
  for (const d of defs) assert.match(d.slice(0, 400), /SET search_path = public/);
  for (const name of ["memorecard_draft_publish", "memorecard_version_restore", "memorecard_apply_cards"]) {
    const d = defs.find((x) => x.trimStart().startsWith(`public.${name}(`));
    assert.ok(d && /SECURITY DEFINER/.test(d.slice(0, 400)), name);
  }
});

test("patch: every refusal the editor knows is returned by the functions, and every one has an admin string", () => {
  for (const code of ["NO_DRAFT", "DRAFT_CHANGED", "NOT_A_THEME", "INVALID", "NO_CHANGE", "DRAFT_EXISTS", "NO_VERSION", "SAME_AS_PUBLISHED"]) {
    assert.ok(patch.includes(`'error', '${code}'`), code);
  }
  for (const code of Object.keys(PUBLISH_ERROR_KEY).filter((c) => !["FAILED", "STORAGE_NOT_CONFIGURED", "UPLOAD_FAILED"].includes(c))) assert.ok(patch.includes(`'${code}'`), code);
  for (const code of Object.keys(RESTORE_ERROR_KEY).filter((c) => c !== "FAILED")) assert.ok(patch.includes(`'${code}'`), code);
});

test("patch: the publication refuses an address the theme has not had, so a published file is never swapped for another", () => {
  assert.match(patch, /IF u = ANY \(known\) THEN/, "a NEW image may not reuse an address the theme already had");
  assert.match(patch, /memorecard_known_urls/);
  assert.match(patch, /count|jsonb_array_length/);
  assert.match(patch, /pg\.view::text/, "only a Revalida Up theme page");
  assert.match(patch, /'revalida-up'/);
  assert.match(patch, /pg_advisory_xact_lock\(hashtext\('memorecard_draft'\), p_topic::integer\)/);
});

test("patch: the published rows are replaced IN PLACE by position (ids kept), never deleted and reinserted", () => {
  const apply = patch.slice(patch.indexOf("CREATE OR REPLACE FUNCTION public.memorecard_apply_cards"), patch.indexOf("CREATE OR REPLACE FUNCTION public.memorecard_draft_publish"));
  assert.match(apply, /UPDATE memorecard_items m/);
  assert.match(apply, /INSERT INTO memorecard_items \(topic_page_id, position, image_url, width, height\)/);
  assert.match(apply, /DELETE FROM memorecard_items WHERE topic_page_id = p_topic AND position > n_new;/);
  assert.ok(!/DELETE FROM memorecard_items WHERE topic_page_id = p_topic;/.test(apply), "no whole-theme delete");
  assert.ok(!/TRUNCATE/i.test(patch));
});

test("rollback: refuses while a draft exists, drops only the drafts and the functions, keeps the history and the bucket", () => {
  assert.match(rollback, /rollback refused: a MemoreCards draft exists/);
  assert.match(rollback, /to_regclass\('public\.memorecard_drafts'\)/);
  assert.match(rollback, /DROP TABLE IF EXISTS public\.memorecard_drafts;/);
  assert.ok(!/DROP TABLE[^;]*memorecard_versions/i.test(rollback), "the version history is kept");
  assert.ok(!/memorecard_items/.test(rollback.replace(/--[^\n]*/g, "")), "the published rows are never touched");
  assert.ok(!/DELETE FROM storage|storage\.objects/i.test(rollback.replace(/--[^\n]*/g, "")));
  for (const fn of ["memorecard_version_restore(bigint, integer, uuid)", "memorecard_draft_publish(bigint, integer, uuid, jsonb)", "memorecard_apply_cards(bigint, jsonb)", "memorecard_clean_cards(jsonb)", "memorecard_known_urls(bigint)", "memorecard_cards_of(bigint)", "memorecard_dim(jsonb)"]) {
    assert.ok(rollback.includes(`DROP FUNCTION IF EXISTS public.${fn};`), fn);
  }
});

// ── 7. the preview records NOTHING ──────────────────────────────────────────────────────────────────────────────

test("preview: the student routes that would record something refuse on the preview path, before any database access", async () => {
  previewHeader = "1";
  clientCalls = 0;
  sessionUser = { id: "u1" };
  sessionRole = "super_admin";
  const { enrollMemorecardReread } = await import("@/actions/review");
  const { concludeMemorecardReview } = await import("@/actions/review-mode");
  await enrollMemorecardReread(5, 2);
  assert.deepEqual(await concludeMemorecardReview(5), { ok: false, reason: "invalid" });
  assert.equal(clientCalls, 0, "no Supabase client was even created");
  // the same call outside the preview goes on to the database as before
  previewHeader = null;
  await enrollMemorecardReread(5, 2).catch(() => undefined); // the stand-in client is not a full one: only that it was reached matters
  assert.equal(clientCalls, 1, "outside the preview the action runs as before");
  previewHeader = "1";
});

test("preview: the address is a preview path, so the proxy marks every request on it", () => {
  assert.equal(memorecardsPreviewRoute(5), "/app/previa-conteudo/memorecards/5");
  assert.equal(isPreviewPath(memorecardsPreviewRoute(5)), true);
  assert.equal(isPreviewPath("/app/memorecards/cardiologia"), false);
  assert.equal(isPreviewPath("/admin/memorecards/5/previa"), false, "the admin frame itself is a normal admin page");
  const proxy = src("proxy.ts");
  assert.match(proxy, /if \(isPreviewPath\(pathname\)\) request\.headers\.set\(PREVIEW_HEADER, "1"\);\n\s+else request\.headers\.delete\(PREVIEW_HEADER\);/);
});

test("preview: the viewer, shown there, writes nothing — no enrolment, no address rewrite, no request of its own", () => {
  const viewer = src("components", "content", "memorecards-viewer.tsx");
  const fullscreen = src("components", "content", "memorecards-fullscreen.tsx");
  // the only write the viewer can make (Revisão re-read enrolment) is skipped in preview
  const enrol = viewer.slice(viewer.indexOf("// Reaching a theme's last card"), viewer.indexOf("// Warm the neighbours"));
  assert.match(enrol, /if \(preview\) return;[^\n]*\n[\s\S]*enrollMemorecardReread\(/, "the preview return comes before the enrolment");
  // the address rewrite would clash with ?tema=claro|escuro
  const addr = viewer.slice(viewer.indexOf("// Keep ?tema="), viewer.indexOf("// Reaching a theme's last card"));
  assert.match(addr, /if \(preview\) return;\n\s+const url = new URL\(window\.location\.href\);/);
  // every action the viewer imports is the guarded enrolment, and the review conclusion is reachable only with `review`
  assert.deepEqual([...viewer.matchAll(/from "@\/actions\/([\w-]+)"/g)].map((m) => m[1]), ["review"]);
  assert.ok(!/\bfetch\(/.test(viewer));
  assert.ok(!/@\/actions|\bfetch\(|supabase/i.test(fullscreen));
  // the guarded student-record actions refuse the preview first thing (the behaviour is tested above)
  assert.match(src("actions", "review.ts"), /export async function enrollMemorecardReread\([\s\S]{0,400}?if \(await isPreviewRequest\(\)\) return;/);
  assert.match(src("actions", "review-mode.ts"), /export async function concludeMemorecardReview\([^)]*\)[^{]*\{\n\s+\/\/[^\n]*\n\s+if \(await isPreviewRequest\(\)\) return \{ ok: false, reason: "invalid" \};/);
});

test("preview route: administrators only, the SAME viewer inside PreviewModeProvider and PreviewGuard, never given a review, no write of any kind", () => {
  const s = src("app", "app", "previa-conteudo", "memorecards", "[topicId]", "page.tsx");
  assert.match(s, /const CONTENT_ROLES = \["super_admin", "content_admin"\];/);
  assert.ok(s.indexOf("notFound()") < s.indexOf("createAdminClient()"), "the role is checked before anything is read");
  assert.match(s, /if \(!role \|\| !CONTENT_ROLES\.includes\(role\)\) notFound\(\);/);
  assert.match(s, /<PreviewModeProvider>[\s\S]*<PreviewGuard \/>[\s\S]*<MemorecardsViewer specialty=\{specialty\} themes=\{themes\} initialSlug=\{theme\.slug\} \/>/);
  assert.ok(!/\breview=/.test(s), "no review mode: nothing to conclude");
  assert.match(s, /import \{ MemorecardsViewer \} from "@\/components\/content\/memorecards-viewer";/);
  assert.match(s, /robots: \{ index: false, follow: false \}/);
  assert.ok(!/\.(insert|update|upsert|delete)\(|\.rpc\(|\.storage\b[^\n]*\.(upload|remove)/.test(s), "read-only");
  assert.match(s, /signedDraftImageUrls\(draftPathsOf\(draft\.cards\)\)/, "an unpublished image is shown only through a signed address");
  assert.ok(!/getPublicUrl/.test(s));
});

test("the /app layout still hides the admin bar on the preview path (nothing of the admin shows inside the frame)", () => {
  const layout = src("app", "app", "layout.tsx");
  assert.match(layout, /isPreviewRequest|isPreviewPath|PREVIEW/);
});

// ── 8. the admin pages ──────────────────────────────────────────────────────────────────────────────────────────

test("admin pages: each checks the content role on the server and reads through the service role only after that", () => {
  for (const p of [
    ["app", "admin", "memorecards", "page.tsx"],
    ["app", "admin", "memorecards", "[topicId]", "page.tsx"],
    ["app", "admin", "memorecards", "[topicId]", "previa", "page.tsx"],
  ]) {
    const s = src(...p);
    assert.match(s, /super_admin/, p.join("/"));
    assert.match(s, /content_admin/, p.join("/"));
    assert.match(s, /redirect\(|notFound\(/, p.join("/"));
  }
});

test("editor: autosave with a conflict stop, flush on hide and unload, destructive steps behind a confirmation, 44px targets", () => {
  const s = src("app", "admin", "memorecards", "[topicId]", "editor-client.tsx");
  assert.match(s, /const AUTOSAVE_MS = 900;/);
  assert.match(s, /saveMemorecardDraft\(topicId, itemsRef\.current\.map\(\(i\) => i\.card\), revisionRef\.current\)/);
  assert.match(s, /addEventListener\("visibilitychange"/);
  assert.match(s, /addEventListener\("beforeunload"/);
  assert.match(s, /"conflict"/);
  // the three destructive steps are confirmed
  assert.equal((s.match(/<ConfirmDialog/g) ?? []).length, 2, "remove all, discard");
  assert.match(s, /<PublishMemorecardDialog/);
  assert.match(s, /discardMemorecardDraft\(/);
  // no tap target under 44px: every button of every MemoreCards admin screen carries min-h-11
  for (const f of [
    ["app", "admin", "memorecards", "[topicId]", "editor-client.tsx"],
    ["app", "admin", "memorecards", "[topicId]", "history-section.tsx"],
    ["app", "admin", "memorecards", "[topicId]", "previa", "preview-frame-client.tsx"],
    ["components", "admin", "memorecards", "confirm-dialog.tsx"],
  ]) {
    const buttons = src(...f).split("<button").slice(1);
    assert.ok(buttons.length > 0, f.join("/"));
    for (const b of buttons) assert.match(b.split("</button>")[0].slice(0, 900), /min-h-11/, `${f.join("/")}: ${b.slice(0, 80).replace(/\s+/g, " ")}`);
  }
  // limits are read from the shared module, not copied
  assert.match(s, /MAX_IMAGE_BYTES/);
  assert.match(s, /ALLOWED_IMAGE_MIME/);
  assert.match(s, /MAX_DRAFT_CARDS/);
  // a draft is always created explicitly (revision 1), never autosaved at revision 0
  assert.match(s, /createFromPublished/);
  assert.match(s, /createEmpty/);
});

test("history: every restore asks first, and is unavailable while a draft exists or when it would change nothing", () => {
  const s = src("app", "admin", "memorecards", "[topicId]", "history-section.tsx");
  assert.match(s, /<ConfirmDialog/);
  assert.match(s, /restoreMemorecardVersion\(/);
  assert.match(s, /historyBlockedDraft/);
  assert.match(s, /sameAsCurrent/);
  const page = src("app", "admin", "memorecards", "[topicId]", "page.tsx");
  assert.match(page, /buildHistory\(/);
});

test("publish dialog: names how many cards are replaced and added, asks, and never closes on a refusal without saying why", () => {
  const s = src("components", "admin", "memorecards", "publish-memorecard-dialog.tsx");
  assert.match(s, /publishMemorecardDraft\(/);
  assert.match(s, /PUBLISH_ERROR_KEY\[/);
  assert.match(s, /publishBodyReplaced/);
  assert.match(s, /publishBodyNew/);
  const c = src("components", "admin", "memorecards", "confirm-dialog.tsx");
  assert.match(c, /Escape/);
  assert.match(c, /min-h-11/);
});

test("the preview frame: 1280 / 820 / 390, light and dark, the admin-only banner and the note that the original stays published", () => {
  const s = src("app", "admin", "memorecards", "[topicId]", "previa", "preview-frame-client.tsx");
  for (const w of ["1280", "820", "390"]) assert.match(s, new RegExp(w));
  assert.match(s, /claro/);
  assert.match(s, /escuro/);
  assert.match(s, /memorecardsPreviewRoute\(/);
  assert.match(s, /<iframe/);
  assert.match(s, /previewAdminOnly/);
  assert.match(s, /previewNote/);
  assert.match(s, /previewBack/);
});

test("the sidebar link shows for the two content roles only", () => {
  const s = src("components", "layout", "admin-header.tsx");
  assert.match(s, /\{ href: "\/admin\/memorecards", label: t\("nav\.memorecards"\), show: isSuperAdmin\(\) \|\| isContentAdmin\(\) \}/);
});

// ── 9. strings ──────────────────────────────────────────────────────────────────────────────────────────────────

test("every admin string the MemoreCards pages use exists in pt-BR and en, with the plural forms", () => {
  const pt = JSON.parse(src("locales", "admin", "pt-BR.json"));
  const en = JSON.parse(src("locales", "admin", "en.json"));
  assert.equal(typeof pt.nav.memorecards, "string");
  assert.equal(typeof en.nav.memorecards, "string");
  const used = new Set<string>();
  const dirs = [
    ["app", "admin", "memorecards", "page.tsx"],
    ["app", "admin", "memorecards", "list-client.tsx"],
    ["app", "admin", "memorecards", "[topicId]", "page.tsx"],
    ["app", "admin", "memorecards", "[topicId]", "editor-client.tsx"],
    ["app", "admin", "memorecards", "[topicId]", "history-section.tsx"],
    ["app", "admin", "memorecards", "[topicId]", "previa", "page.tsx"],
    ["app", "admin", "memorecards", "[topicId]", "previa", "preview-frame-client.tsx"],
    ["components", "admin", "memorecards", "confirm-dialog.tsx"],
    ["components", "admin", "memorecards", "publish-memorecard-dialog.tsx"],
  ];
  for (const d of dirs) for (const m of src(...d).matchAll(/\bt\(\s*["'`]memorecardsAdmin\.([A-Za-z0-9_]+)["'`]/g)) used.add(m[1]);
  // keys reached through the error / notice maps
  for (const k of [...Object.values(PUBLISH_ERROR_KEY), ...Object.values(RESTORE_ERROR_KEY), ...Object.values(UPLOAD_ERROR_KEY)]) used.add(k);
  assert.ok(used.size > 60, `expected many keys, found ${used.size}`);
  for (const k of used) {
    // a plural key has _one / _other
    const ok = (d: Record<string, Record<string, unknown>>) => typeof d.memorecardsAdmin[k] === "string" || (typeof d.memorecardsAdmin[`${k}_one`] === "string" && typeof d.memorecardsAdmin[`${k}_other`] === "string");
    assert.ok(ok(pt), `pt-BR memorecardsAdmin.${k}`);
    assert.ok(ok(en), `en memorecardsAdmin.${k}`);
  }
  // the two languages carry exactly the same keys
  assert.deepEqual(Object.keys(pt.memorecardsAdmin).sort(), Object.keys(en.memorecardsAdmin).sort());
  // the interpolations match across languages
  for (const k of Object.keys(pt.memorecardsAdmin)) {
    const vars = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort().join(",");
    assert.equal(vars(pt.memorecardsAdmin[k]), vars(en.memorecardsAdmin[k]), `placeholders of ${k}`);
  }
});

test("adding the strings replaced no earlier key (no top-level key was assigned wholesale)", () => {
  const pt = JSON.parse(src("locales", "admin", "pt-BR.json"));
  const en = JSON.parse(src("locales", "admin", "en.json"));
  for (const d of [pt, en]) {
    assert.equal(typeof d.nav.flashcards, "string");
    assert.equal(typeof d.pageEdit.draft.keyCopiesTitle, "string");
    assert.equal(typeof d.flashcardEditor.addCard, "string");
  }
  // Karina's published wording of the explicit promises, as she approved them
  assert.match(pt.memorecardsAdmin.previewAdminOnly, /Visível apenas ao administrador/);
  assert.match(pt.memorecardsAdmin.previewNote, /O conteúdo original continua publicado\. Nenhuma alteração está visível aos alunos\./);
});
