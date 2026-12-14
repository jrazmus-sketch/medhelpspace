// Importação I1 — images of official questions kept in PROTECTED storage until their draft is published (Karina
// 2026-12-11/13). Test environment only. Covers: the pure helpers (format sniffing, the draft reference, references
// inside HTML, signed addresses turned back into references, the CDN name), the server layer run against an in-memory
// stand-in for Supabase Storage + content_drafts and a real local HTTP server in the place of the Bunny zone (store,
// sign, promote, byte check, rollback on every failure, revert, cleanup, refusals), the wiring (publish, discard,
// preview, editor, quick edit, draft write functions) and the schema patch (private bucket, guard trigger, rollback).
// The database behaviour of the guard is run by scripts/questoes-imagens-rascunho-cenarios.js on the test database.

import { test, mock, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  ALLOWED_QUESTION_IMAGE_MIME,
  DRAFT_IMAGE_REF_PREFIX,
  MAX_QUESTION_IMAGE_BYTES,
  QUESTION_IMAGE_BUCKET,
  buildDraftImageRef,
  draftImageRefPageId,
  draftImageRefPath,
  draftImageRefsInText,
  draftQuestionImagePath,
  draftQuestionImagePathsOf,
  draftQuestionImageRefsOf,
  hasStrayDraftImageRef,
  isDraftImageRef,
  mapDraftImageRefsInText,
  mapDraftQuestionImageRefs,
  payloadHasStrayDraftImageRef,
  publishedQuestionImagePath,
  questionImageFolderFor,
  sanitizeQuestionImageStem,
  sniffQuestionImageMime,
  unsignDraftImageText,
  unsignDraftQuestionImages,
} from "@/lib/content-drafts/draft-question-images-shared";
import { normalizePayload, type DraftPayload, type DraftQuestion, type SaveDraftResult } from "@/lib/content-drafts/shared";
import { previewContentFrom } from "@/lib/content-drafts/preview-content";
import type { DraftIO } from "@/lib/content-drafts/quick-edit-save";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const read = (...p: string[]) => readFileSync(path.join(...p), "utf8").split("\r\n").join("\n");
const src = (...p: string[]) => read(SRC, ...p);
const file = (...p: string[]) => pathToFileURL(path.join(ROOT, ...p)).href;
const patch = read(ROOT, "..", "schema-patch-questoes-imagens-rascunho.sql");
const rollback = read(ROOT, "..", "schema-patch-questoes-imagens-rascunho-rollback.sql");

// ── bytes of real (tiny) images ──────────────────────────────────────────────────────────────────────────────────
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const GIF = Buffer.from("R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64");
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("JFIF-fake-jpeg-body")]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x1a, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.from("fake-webp-body")]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

const UUID = "0123abcd-4567-89ef-0123-456789abcdef";
const NOW = 1765500000000;
const PAGE = 77;
const PATH1 = `pagina-${PAGE}/${NOW}-0123abcd456789ef0123456789abcdef-figura-1.png`;
const PATH2 = `pagina-${PAGE}/${NOW + 1}-fedcba9876543210fedcba9876543210-comentario.jpg`;
const REF1 = buildDraftImageRef(PATH1);
const REF2 = buildDraftImageRef(PATH2);

const META = { title: "Revalida 2025.1", slug: "revalida-2025-1", status: "publish" as const, specialty_id: 3, track_id: 4, view: "quiz", content_module_id: null, notes: null };
const answers = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `(${String.fromCharCode(65 + i)}) alt ${i}`, correct: i === 1, feedback: "" }));
function draftWith(over: Partial<DraftQuestion> = {}, extra: DraftQuestion[] = []): DraftPayload {
  return normalizePayload({
    page: META,
    lessons: [],
    questions: [
      { id: null, question: "<p>Enunciado</p>", answers: answers(4), media_url: REF1, explanation_html: `<p>Comentário</p><p><img src="${REF2}" alt="figura"></p>`, ...over },
      ...extra,
    ],
  });
}

// ── pure helpers ─────────────────────────────────────────────────────────────────────────────────────────────────

test("the formats are read from the first bytes: PNG, JPEG, GIF and WebP only", () => {
  assert.equal(sniffQuestionImageMime(PNG), "image/png");
  assert.equal(sniffQuestionImageMime(JPEG), "image/jpeg");
  assert.equal(sniffQuestionImageMime(GIF), "image/gif");
  assert.equal(sniffQuestionImageMime(Buffer.from("GIF87a....")), "image/gif");
  assert.equal(sniffQuestionImageMime(WEBP), "image/webp");
  assert.equal(sniffQuestionImageMime(SVG), null);
  assert.equal(sniffQuestionImageMime(Buffer.from("<html></html>")), null);
  assert.equal(sniffQuestionImageMime(Buffer.alloc(0)), null);
  assert.equal(sniffQuestionImageMime(Buffer.from([0x89, 0x50, 0x4e])), null);
  // the importer's list (ALLOWED_IMAGE_TYPES in lib/import/questoes-oficiais.ts) is exactly what the bucket stores
  assert.deepEqual([...ALLOWED_QUESTION_IMAGE_MIME].sort(), ["image/gif", "image/jpeg", "image/png", "image/webp"]);
  assert.match(src("lib", "import", "questoes-oficiais.ts"), /const ALLOWED_IMAGE_TYPES = \["image\/png", "image\/jpeg", "image\/gif", "image\/webp"\];/);
  assert.equal(MAX_QUESTION_IMAGE_BYTES, 10 * 1024 * 1024);
});

test("the stored name is readable but never trusted: no accents, no path characters, a time and a uuid in front", () => {
  assert.equal(sanitizeQuestionImageStem("Figura 1 (Final).PNG"), "figura-1-final");
  assert.equal(sanitizeQuestionImageStem("../../etc/passwd.png"), "etc-passwd");
  assert.equal(sanitizeQuestionImageStem("Ação ótima.jpeg"), "acao-otima");
  assert.equal(sanitizeQuestionImageStem(""), "figura");
  assert.equal(sanitizeQuestionImageStem("___.png"), "figura");
  assert.equal(draftQuestionImagePath(PAGE, "Figura 1.PNG", "image/png", NOW, UUID), PATH1);
  assert.equal(draftQuestionImagePath(PAGE, "x.jpeg", "image/jpeg", NOW + 1, "fedcba98-7654-3210-fedc-ba9876543210").endsWith(".jpg"), true);
  assert.equal(draftQuestionImagePath(PAGE, "x", "image/gif", NOW, UUID).endsWith(".gif"), true);
  assert.equal(draftQuestionImagePath(PAGE, "x", "image/webp", NOW, UUID).endsWith(".webp"), true);
});

test("a draft reference is not an address: scheme + private bucket + a path the upload creates", () => {
  assert.equal(REF1, `rascunho-imagem:questoes-rascunho/${PATH1}`);
  assert.equal(DRAFT_IMAGE_REF_PREFIX, "rascunho-imagem:");
  assert.equal(QUESTION_IMAGE_BUCKET, "questoes-rascunho");
  assert.equal(isDraftImageRef(REF1), true);
  assert.equal(isDraftImageRef("RASCUNHO-IMAGEM:whatever"), true);
  assert.equal(isDraftImageRef("https://cdn.example/a.png"), false);
  assert.equal(isDraftImageRef(null), false);
  assert.equal(draftImageRefPath(REF1), PATH1);
  assert.equal(draftImageRefPageId(REF1), PAGE);
  assert.equal(draftImageRefPageId(REF2), PAGE);
  // everything else is rejected, never guessed
  for (const bad of [
    "rascunho-imagem:audio-rascunho/" + PATH1, // another bucket
    "rascunho-imagem:" + PATH1, // no bucket
    `rascunho-imagem:questoes-rascunho/pagina-77/../pagina-1/${NOW}-0123abcd456789ef0123456789abcdef-x.png`,
    `rascunho-imagem:questoes-rascunho/pagina-77/${NOW}-0123abcd456789ef0123456789abcdef-x.svg`,
    `rascunho-imagem:questoes-rascunho/pagina-77/${NOW}-0123ABCD456789EF0123456789ABCDEF-x.png`,
    `rascunho-imagem:questoes-rascunho/${PATH1}x`,
    `${REF1} `,
    `rascunho-imagem:questoes-rascunho/${PATH1}?token=abc`,
    "https://x/rascunho-imagem:questoes-rascunho/" + PATH1,
    "",
  ]) {
    assert.equal(draftImageRefPath(bad), null, bad);
  }
  assert.equal(draftImageRefPath(null), null);
  assert.equal(draftImageRefPageId("rascunho-imagem:nope"), null);
});

test("references are found inside HTML, once each shape: well-formed ones only; anything else is 'stray'", () => {
  const html = `<p>a</p><img src="${REF1}"><img src='${REF2}' alt=x><p>${REF1}</p>`;
  assert.deepEqual(draftImageRefsInText(html), [REF1, REF2, REF1]);
  assert.deepEqual(draftImageRefsInText(null), []);
  assert.deepEqual(draftImageRefsInText(""), []);
  assert.equal(hasStrayDraftImageRef(html), false);
  assert.equal(hasStrayDraftImageRef(`<img src="rascunho-imagem:questoes-rascunho/../x.png">`), true);
  assert.equal(hasStrayDraftImageRef(`<img src="RASCUNHO-IMAGEM:questoes-rascunho/${PATH1}">`), true);
  assert.equal(hasStrayDraftImageRef(`<img src="${REF1}x">`), true);
  assert.equal(hasStrayDraftImageRef("<p>texto sem imagem</p>"), false);
  assert.equal(hasStrayDraftImageRef(null), false);
  assert.equal(mapDraftImageRefsInText(html, (r) => (r === REF1 ? "https://cdn/1.png" : null)), `<p>a</p><img src="https://cdn/1.png"><img src='${REF2}' alt=x><p>https://cdn/1.png</p>`);
});

test("a payload's references are listed from the figure, the stem, the alternatives and the comment (distinct, in order)", () => {
  const p = draftWith(
    { question: `<p>Veja <img src="${REF2}"></p>` },
    [{ id: null, question: "<p>Q2</p>", answers: [{ text: `<img src="${REF1}">`, correct: true, feedback: "" }, { text: "b", correct: false, feedback: `<img src="${REF2}">` }], media_url: null, explanation_html: null }],
  );
  assert.deepEqual(draftQuestionImageRefsOf(p), [REF1, REF2]);
  assert.deepEqual(draftQuestionImagePathsOf(p), [PATH1, PATH2]);
  assert.equal(payloadHasStrayDraftImageRef(p), false);
  assert.deepEqual(draftQuestionImageRefsOf(normalizePayload({ page: META, lessons: [] })), []);
  assert.equal(payloadHasStrayDraftImageRef(draftWith({ explanation_html: `<img src="rascunho-imagem:questoes-rascunho/pagina-9/x.png">` })), true);
});

test("mapping the references never mutates the input, returns it as it is when nothing changes, and keeps what it cannot map", () => {
  const p = draftWith();
  const before = JSON.stringify(p);
  const out = mapDraftQuestionImageRefs(p, (r) => (r === REF1 ? "https://cdn/a.png" : r === REF2 ? "https://cdn/b.jpg" : null));
  assert.equal(JSON.stringify(p), before);
  assert.equal(out.questions![0].media_url, "https://cdn/a.png");
  assert.equal(out.questions![0].explanation_html, `<p>Comentário</p><p><img src="https://cdn/b.jpg" alt="figura"></p>`);
  assert.equal(out.questions![0].question, "<p>Enunciado</p>");
  assert.deepEqual(out.questions![0].answers, p.questions![0].answers);
  assert.equal(draftQuestionImageRefsOf(out).length, 0);
  // nothing to map: the very same object
  const plain = normalizePayload({ page: META, lessons: [], questions: [{ id: 1, question: "q", answers: answers(2), media_url: "https://cdn/x.png", explanation_html: "<p>c</p>" }] });
  assert.equal(mapDraftQuestionImageRefs(plain, () => "z"), plain);
  assert.equal(mapDraftQuestionImageRefs(normalizePayload({ page: META, lessons: [] }), () => "z").questions, undefined);
  // a reference that cannot be mapped stays a reference
  const kept = mapDraftQuestionImageRefs(p, () => null);
  assert.equal(kept.questions![0].media_url, REF1);
  // a reference inside an alternative's text or comment is mapped too
  const inAnswer = draftWith({ answers: [{ text: `<img src="${REF1}">`, correct: true, feedback: `<img src="${REF2}">` }] });
  const mapped = mapDraftQuestionImageRefs(inAnswer, (r) => `https://cdn/${r === REF1 ? "1" : "2"}.png`);
  assert.equal(mapped.questions![0].answers[0].text, `<img src="https://cdn/1.png">`);
  assert.equal(mapped.questions![0].answers[0].feedback, `<img src="https://cdn/2.png">`);
});

test("a signed address goes back to its reference (so an autosave never stores an address that expires)", () => {
  const local = `http://127.0.0.1:55321/storage/v1/object/sign/questoes-rascunho/${PATH1}?token=eyJhbGciOi.J9.abc-_def`;
  const remote = `https://abcd.supabase.co/storage/v1/object/sign/questoes-rascunho/${PATH2}?token=aaa.bbb.ccc`;
  assert.equal(unsignDraftImageText(local), REF1);
  assert.equal(unsignDraftImageText(`<p><img src="${remote}" alt="x"></p>`), `<p><img src="${REF2}" alt="x"></p>`);
  assert.equal(unsignDraftImageText(`<img src="${local}&amp;download=1">`), `<img src="${REF1}">`);
  // not ours: another bucket, another path shape, an ordinary address — left exactly as they are
  const other = `http://127.0.0.1:55321/storage/v1/object/sign/audio-rascunho/${PATH1}?token=abc`;
  assert.equal(unsignDraftImageText(other), other);
  const odd = `http://x/storage/v1/object/sign/questoes-rascunho/pagina-1/../x.png?token=abc`;
  assert.equal(unsignDraftImageText(odd), odd);
  assert.equal(unsignDraftImageText("https://cdn/a.png"), "https://cdn/a.png");
  assert.equal(unsignDraftImageText(null), null);
  const signed = draftWith({ media_url: local, explanation_html: `<img src="${remote}">` });
  const back = unsignDraftQuestionImages(signed);
  assert.equal(back.questions![0].media_url, REF1);
  assert.equal(back.questions![0].explanation_html, `<img src="${REF2}">`);
  // a payload with no signed address is returned as it is
  const plain = draftWith();
  assert.equal(unsignDraftQuestionImages(plain), plain);
});

test("the published copy gets a NEW unguessable name under a folder that cannot climb out", () => {
  const a = publishedQuestionImagePath("revalida-2025-1", UUID, "png");
  const b = publishedQuestionImagePath("revalida-2025-1", "fedcba98-7654-3210-fedc-ba9876543210", "png");
  assert.equal(a, "images/questoes/revalida-2025-1/0123abcd456789ef0123456789abcdef.png");
  assert.notEqual(a, b);
  assert.equal(questionImageFolderFor("../../Etc/Passwd"), "etcpasswd");
  assert.equal(questionImageFolderFor("Questões — 2025.1"), "questes20251");
  assert.equal(questionImageFolderFor(""), "pagina");
  assert.equal(publishedQuestionImagePath("../x", UUID, "jpg").includes(".."), false);
  assert.match(publishedQuestionImagePath("Qualquer Página", UUID, "gif"), /^images\/questoes\/[a-z0-9-]+\/[0-9a-f]{32}\.gif$/);
  // the stored private name is not reused: the public name carries no time, no user text
  assert.equal(a.includes(String(NOW)), false);
});

test("the payload normalisation keeps a reference exactly as written (media_url and comment); the preview carries it as it is", () => {
  const p = draftWith();
  assert.equal(p.questions![0].media_url, REF1);
  assert.equal(p.questions![0].explanation_html!.includes(REF2), true);
  const preview = previewContentFrom(p);
  assert.equal(preview.questions![0].media_url, REF1);
});

// ── the server layer, against in-memory Supabase + a real local HTTP server in the Bunny zone's place ─────────────

type FileRec = { bytes: Buffer; contentType: string };
const state = {
  files: new Map<string, FileRec>(), // private bucket, by path
  failUpload: false,
  signCalls: 0,
  failSigning: false,
  drafts: new Map<number, { payload: DraftPayload; revision: number }>(),
  failDraftUpdate: false,
  /** Runs once, right before the next draft update: another writer saving in between. */
  beforeUpdate: null as null | (() => void),
  tokens: 0,
};

function fakeAdmin() {
  const storage = {
    from(bucket: string) {
      assert.equal(bucket, QUESTION_IMAGE_BUCKET, "only the question-image bucket is used");
      return {
        async upload(p: string, body: Buffer, opts: { contentType: string; upsert: boolean }) {
          if (state.failUpload) return { data: null, error: { message: "boom" } };
          if (state.files.has(p) && !opts.upsert) return { data: null, error: { message: "exists" } };
          state.files.set(p, { bytes: Buffer.from(body), contentType: opts.contentType });
          return { data: { path: p }, error: null };
        },
        async download(p: string) {
          const f = state.files.get(p);
          return f ? { data: new Blob([new Uint8Array(f.bytes)], { type: f.contentType }), error: null } : { data: null, error: { message: "not found" } };
        },
        async remove(paths: string[]) {
          for (const p of paths) state.files.delete(p);
          return { data: [], error: null };
        },
        async createSignedUrls(paths: string[], ttl: number) {
          state.signCalls++;
          assert.equal(ttl, 3600, "one hour");
          if (state.failSigning) return { data: null, error: { message: "boom" } };
          return {
            data: paths.map((p) => ({ path: state.files.has(p) ? p : null, error: state.files.has(p) ? null : "missing", signedUrl: state.files.has(p) ? `http://127.0.0.1:55321/storage/v1/object/sign/${bucket}/${p}?token=t${++state.tokens}.x.y` : "" })),
            error: null,
          };
        },
      };
    },
  };
  const from = (table: string) => {
    assert.equal(table, "content_drafts");
    const q: { op: "select" | "update"; patch: Record<string, unknown>; filters: Record<string, unknown> } = { op: "select", patch: {}, filters: {} };
    const rows = () => {
      const d = state.drafts.get(Number(q.filters.page_id));
      return d && (q.filters.revision === undefined || d.revision === q.filters.revision) ? [d] : [];
    };
    const run = () => {
      if (q.op === "select") return { data: rows().map((r) => ({ payload: r.payload, revision: r.revision, page_id: q.filters.page_id })), error: null };
      state.beforeUpdate?.call(null);
      state.beforeUpdate = null;
      if (state.failDraftUpdate) return { data: null, error: { message: "boom" } };
      const hit = rows();
      for (const r of hit) r.payload = q.patch.payload as DraftPayload;
      return { data: hit.map(() => ({ page_id: q.filters.page_id })), error: null };
    };
    const b: Record<string, unknown> = {
      select: () => b,
      update: (patch: Record<string, unknown>) => {
        q.op = "update";
        q.patch = patch;
        return b;
      },
      eq: (k: string, v: unknown) => {
        q.filters[k] = v;
        return b;
      },
      maybeSingle: async () => {
        const r = run().data as unknown as { payload: DraftPayload; revision: number }[];
        return { data: r[0] ?? null, error: null };
      },
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    };
    return b;
  };
  return { storage, from };
}

// the Bunny zone: PUT with the access key, GET with it, DELETE; can be told to fail or to keep only half of a file
const zone = {
  files: new Map<string, Buffer>(),
  log: [] as string[],
  failPutNumber: 0 as number, // 1-based number of the PUT that answers 500
  truncate: false,
  puts: 0,
};
const KEY = "chave-de-teste";
const server = http.createServer((req, res) => {
  const p = decodeURIComponent((req.url ?? "").split("?")[0]).replace(/^\/zona\//, "");
  zone.log.push(`${req.method} ${p}`);
  if (req.headers.accesskey !== KEY) {
    res.writeHead(401).end();
    return;
  }
  if (req.method === "PUT") {
    zone.puts++;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (zone.failPutNumber === zone.puts) {
        res.writeHead(500).end();
        return;
      }
      const body = Buffer.concat(chunks);
      zone.files.set(p, zone.truncate ? body.subarray(0, Math.max(1, body.length - 3)) : body);
      res.writeHead(201).end("{}");
    });
    return;
  }
  if (req.method === "GET") {
    const f = zone.files.get(p);
    if (!f) res.writeHead(404).end();
    else res.writeHead(200, { "Content-Length": f.length }).end(f);
    return;
  }
  if (req.method === "DELETE") {
    zone.files.delete(p);
    res.writeHead(200).end();
    return;
  }
  res.writeHead(405).end();
});
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
const PORT = (server.address() as { port: number }).port;
after(() => void server.close());

mock.module(file("src", "lib", "supabase", "admin.ts"), { namedExports: { createAdminClient: () => fakeAdmin() } });
mock.module(file("node_modules", "next", "cache.js"), { namedExports: { revalidatePath: () => undefined } });
const images = await import("@/lib/content-drafts/draft-question-images-server");
const { insertDraft, updateDraft } = await import("@/lib/content-drafts/draft-store");
const { saveQuickEditToDraft } = await import("@/lib/content-drafts/quick-edit-save");

const ENV = ["NEXT_PUBLIC_SUPABASE_URL", "BUNNY_STORAGE_ENDPOINT", "BUNNY_STORAGE_PASSWORD", "BUNNY_API_KEY", "BUNNY_CDN_BASE"] as const;
const savedEnv: Record<string, string | undefined> = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
after(() => {
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});
const ZONE = `http://127.0.0.1:${PORT}/zona`;

beforeEach(() => {
  state.files.clear();
  state.failUpload = false;
  state.signCalls = 0;
  state.failSigning = false;
  state.drafts.clear();
  state.failDraftUpdate = false;
  state.beforeUpdate = null;
  state.tokens = 0;
  zone.files.clear();
  zone.log = [];
  zone.failPutNumber = 0;
  zone.truncate = false;
  zone.puts = 0;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:55321";
  process.env.BUNNY_STORAGE_ENDPOINT = ZONE;
  process.env.BUNNY_STORAGE_PASSWORD = KEY;
  process.env.BUNNY_CDN_BASE = ZONE;
  delete process.env.BUNNY_API_KEY;
});

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** Puts two real files in the private bucket under the paths a draft names and a draft row that points to them. */
function seedDraft(payload?: DraftPayload, page = PAGE, revision = 4) {
  state.files.set(PATH1, { bytes: PNG, contentType: "image/png" });
  state.files.set(PATH2, { bytes: JPEG, contentType: "image/jpeg" });
  state.drafts.set(page, { payload: payload ?? draftWith(), revision });
}

test("storing: the real format decides; a wrong declared type, an unknown format, an empty or oversized file are refused", async () => {
  const ok = await images.storeDraftQuestionImage(PAGE, { bytes: PNG, mime: "image/png", filename: "Figura 1.PNG" });
  assert.ok(ok.ok);
  if (!ok.ok) return;
  assert.equal(ok.mime, "image/png");
  assert.equal(ok.size, PNG.length);
  assert.match(ok.ref, /^rascunho-imagem:questoes-rascunho\/pagina-77\/\d{13}-[0-9a-f]{32}-figura-1\.png$/);
  assert.equal(draftImageRefPath(ok.ref), ok.path);
  assert.deepEqual([...state.files.keys()], [ok.path]);
  assert.equal(state.files.get(ok.path)!.contentType, "image/png");
  assert.deepEqual(state.files.get(ok.path)!.bytes, PNG);

  // no declared type, "image/jpg" and the other formats are fine
  assert.ok((await images.storeDraftQuestionImage(PAGE, { bytes: GIF, filename: "a.gif" })).ok);
  assert.ok((await images.storeDraftQuestionImage(PAGE, { bytes: JPEG, mime: "image/jpg", filename: "a.jpg" })).ok);
  assert.ok((await images.storeDraftQuestionImage(PAGE, { bytes: WEBP, mime: "IMAGE/WEBP", filename: "a.webp" })).ok);
  const before = state.files.size;

  const mismatch = await images.storeDraftQuestionImage(PAGE, { bytes: PNG, mime: "image/jpeg", filename: "a.png" });
  assert.deepEqual(mismatch, { ok: false, error: "bad_mime" });
  assert.deepEqual(await images.storeDraftQuestionImage(PAGE, { bytes: SVG, mime: "image/svg+xml", filename: "a.svg" }), { ok: false, error: "bad_mime" });
  assert.deepEqual(await images.storeDraftQuestionImage(PAGE, { bytes: SVG, mime: "image/png", filename: "a.png" }), { ok: false, error: "bad_mime" });
  assert.deepEqual(await images.storeDraftQuestionImage(PAGE, { bytes: PNG, mime: "image/svg+xml", filename: "a.png" }), { ok: false, error: "bad_mime" });
  assert.deepEqual(await images.storeDraftQuestionImage(PAGE, { bytes: Buffer.alloc(0), filename: "a.png" }), { ok: false, error: "empty_file" });
  const big = Buffer.concat([PNG, Buffer.alloc(MAX_QUESTION_IMAGE_BYTES)]);
  assert.deepEqual(await images.storeDraftQuestionImage(PAGE, { bytes: big, mime: "image/png", filename: "a.png" }), { ok: false, error: "too_large" });
  for (const bad of [0, -1, 1.5, Number.NaN]) {
    assert.deepEqual(await images.storeDraftQuestionImage(bad, { bytes: PNG, filename: "a.png" }), { ok: false, error: "bad_page" });
  }
  assert.equal(state.files.size, before, "a refused image stores nothing");
  state.failUpload = true;
  assert.deepEqual(await images.storeDraftQuestionImage(PAGE, { bytes: PNG, filename: "a.png" }), { ok: false, error: "upload_failed" });
});

test("storing twice never overwrites: the same file under the same name gets two different paths", async () => {
  const a = await images.storeDraftQuestionImage(PAGE, { bytes: PNG, mime: "image/png", filename: "figura.png" });
  const b = await images.storeDraftQuestionImage(PAGE, { bytes: PNG, mime: "image/png", filename: "figura.png" });
  assert.ok(a.ok && b.ok);
  if (a.ok && b.ok) assert.notEqual(a.path, b.path);
  assert.equal(state.files.size, 2);
});

test("signing: every reference in the questions becomes a one-hour signed address; nothing else is touched", async () => {
  seedDraft();
  const p = draftWith();
  const before = clone(p);
  const out = await images.withSignedDraftQuestionImages(p);
  assert.deepEqual(p, before, "the input is not mutated");
  const q = out.questions![0];
  assert.match(q.media_url!, /^http:\/\/127\.0\.0\.1:55321\/storage\/v1\/object\/sign\/questoes-rascunho\/pagina-77\/.+\.png\?token=/);
  assert.match(q.explanation_html!, /<img src="http:\/\/127\.0\.0\.1:55321\/storage\/v1\/object\/sign\/questoes-rascunho\/pagina-77\/.+\.jpg\?token=[^"]+" alt="figura">/);
  assert.equal(q.question, "<p>Enunciado</p>");
  assert.equal(state.signCalls, 1, "one batch call, not one per image");
  assert.equal(draftQuestionImageRefsOf(out).length, 0);
  // and what the editor then saves goes back to the references
  assert.deepEqual(unsignDraftQuestionImages(out), p);
});

test("signing: a payload without protected images is returned as it is and asks Storage for nothing", async () => {
  const plain = normalizePayload({ page: META, lessons: [], questions: [{ id: 5, question: "q", answers: answers(2), media_url: "https://cdn/a.png", explanation_html: null }] });
  assert.equal(await images.withSignedDraftQuestionImages(plain), plain);
  assert.equal(state.signCalls, 0);
  const lesson = normalizePayload({ page: META, lessons: [{ id: 1, title: "t", body_html: "b", audio_url: null }] });
  assert.equal(await images.withSignedDraftQuestionImages(lesson), lesson);
});

test("signing: an image that cannot be signed stays a reference (the draft is never lost, no wrong address is shown)", async () => {
  seedDraft();
  state.failSigning = true;
  const out = await images.withSignedDraftQuestionImages(draftWith());
  assert.equal(out.questions![0].media_url, REF1);
  assert.equal(out.questions![0].explanation_html!.includes(REF2), true);
  state.failSigning = false;
  state.files.delete(PATH2); // a file that is gone: that one reference stays, the other is signed
  const part = await images.withSignedDraftQuestionImages(draftWith());
  assert.match(part.questions![0].media_url!, /^http:\/\/127\.0\.0\.1:55321\//);
  assert.equal(part.questions![0].explanation_html!.includes(REF2), true);
});

test("publication: every image goes to the zone under a NEW name, byte for byte; the draft names public addresses only", async () => {
  // PATH1 is used twice (the figure and again inside the comment): one copy
  seedDraft(draftWith({ explanation_html: `<p>c</p><img src="${REF2}"><img src="${REF1}">` }));
  const res = await images.promoteDraftQuestionImages(PAGE, "revalida-2025-1", 4);
  assert.ok(res.ok);
  if (!res.ok) return;
  assert.equal(res.promoted.length, 2);
  assert.equal(zone.files.size, 2);
  for (const c of res.promoted) {
    assert.match(c.remotePath, /^images\/questoes\/revalida-2025-1\/[0-9a-f]{32}\.(png|jpg)$/);
    assert.equal(c.url, `${ZONE}/${c.remotePath}`);
    assert.equal(c.remotePath.includes(c.path), false, "the private name is not reused");
    assert.deepEqual(zone.files.get(c.remotePath), c.ref === REF1 ? PNG : JPEG);
    assert.equal(c.bytes, (c.ref === REF1 ? PNG : JPEG).length);
  }
  const stored = state.drafts.get(PAGE)!;
  assert.equal(stored.revision, 4, "same revision: the publication reads this very draft");
  assert.equal(JSON.stringify(stored.payload).includes("rascunho-imagem"), false, "no reference is left in the draft");
  const url1 = res.promoted.find((c) => c.ref === REF1)!.url;
  const url2 = res.promoted.find((c) => c.ref === REF2)!.url;
  assert.equal(stored.payload.questions![0].media_url, url1);
  assert.equal(stored.payload.questions![0].explanation_html, `<p>c</p><img src="${url2}"><img src="${url1}">`);
  assert.equal(state.files.size, 2, "the private files stay until the publication succeeds");
  await res.cleanup();
  assert.equal(state.files.size, 0, "…and go once it did");
  assert.equal(zone.files.size, 2, "the published copies stay");
  // the same name is never produced twice
  assert.notEqual(res.promoted[0].remotePath, res.promoted[1].remotePath);
});

test("publication: the content type sent is the real one (the file's own format, not the stored name)", async () => {
  seedDraft(draftWith({ media_url: REF1, explanation_html: null }));
  const types: string[] = [];
  const orig = globalThis.fetch;
  const spy = mock.method(globalThis, "fetch", (async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") types.push(String((init.headers as Record<string, string>)["Content-Type"]));
    return orig(url, init);
  }) as typeof fetch);
  try {
    const res = await images.promoteDraftQuestionImages(PAGE, "x", 4);
    assert.ok(res.ok);
  } finally {
    spy.mock.restore();
  }
  assert.deepEqual(types, ["image/png"]);
});

test("publication that fails halfway publishes nothing: the first copy is deleted and the draft is untouched", async () => {
  seedDraft();
  const draftBefore = clone(state.drafts.get(PAGE)!.payload);
  zone.failPutNumber = 2; // the second image cannot be written
  const res = await images.promoteDraftQuestionImages(PAGE, "revalida-2025-1", 4);
  assert.deepEqual(res, { ok: false, error: "FAILED" });
  assert.equal(zone.files.size, 0, "the copy that was made is deleted");
  assert.deepEqual(state.drafts.get(PAGE)!.payload, draftBefore);
  assert.equal(state.files.size, 2, "the private files are untouched");
  assert.ok(zone.log.some((l) => l.startsWith("DELETE images/questoes/")));
});

test("publication: a copy that does not match the file byte for byte is refused and removed", async () => {
  seedDraft();
  zone.truncate = true;
  const res = await images.promoteDraftQuestionImages(PAGE, "revalida-2025-1", 4);
  assert.deepEqual(res, { ok: false, error: "FAILED" });
  assert.equal(zone.files.size, 0);
  assert.equal(JSON.stringify(state.drafts.get(PAGE)!.payload).includes("rascunho-imagem"), true, "the draft still names the private images");
});

test("publication: a file missing from the private bucket, or not an image, stops it (after deleting what was copied)", async () => {
  seedDraft();
  state.files.delete(PATH2);
  assert.deepEqual(await images.promoteDraftQuestionImages(PAGE, "x", 4), { ok: false, error: "FAILED" });
  assert.equal(zone.files.size, 0);
  state.files.set(PATH2, { bytes: SVG, contentType: "image/jpeg" }); // whatever the bucket holds, only a real image goes out
  assert.deepEqual(await images.promoteDraftQuestionImages(PAGE, "x", 4), { ok: false, error: "FAILED" });
  assert.equal(zone.files.size, 0);
});

test("publication: the draft changed meanwhile → nothing is kept; no draft → NO_DRAFT; another revision → DRAFT_CHANGED", async () => {
  assert.deepEqual(await images.promoteDraftQuestionImages(PAGE, "x", 4), { ok: false, error: "NO_DRAFT" });
  seedDraft();
  assert.deepEqual(await images.promoteDraftQuestionImages(PAGE, "x", 3), { ok: false, error: "DRAFT_CHANGED" });
  assert.equal(zone.files.size, 0);
  // the revision moves between reading the draft and writing the rewritten one: the copies are deleted
  state.beforeUpdate = () => {
    state.drafts.get(PAGE)!.revision = 5;
  };
  assert.deepEqual(await images.promoteDraftQuestionImages(PAGE, "x", 4), { ok: false, error: "DRAFT_CHANGED" });
  assert.equal(zone.files.size, 0);
  assert.equal(state.files.size, 2);
});

test("publication: a reference to ANOTHER page's image, or a malformed one, is refused before anything is copied", async () => {
  const foreign = buildDraftImageRef(`pagina-12/${NOW}-0123abcd456789ef0123456789abcdef-x.png`);
  seedDraft(draftWith({ media_url: foreign }));
  assert.deepEqual(await images.promoteDraftQuestionImages(PAGE, "x", 4), { ok: false, error: "FAILED" });
  assert.equal(zone.puts, 0);
  seedDraft(draftWith({ explanation_html: `<img src="rascunho-imagem:questoes-rascunho/pagina-77/../pagina-1/${NOW}-0123abcd456789ef0123456789abcdef-x.png">` }));
  assert.deepEqual(await images.promoteDraftQuestionImages(PAGE, "x", 4), { ok: false, error: "FAILED" });
  assert.equal(zone.puts, 0);
  seedDraft(draftWith({ media_url: "RASCUNHO-IMAGEM:questoes-rascunho/pagina-77/x.png" }));
  assert.deepEqual(await images.promoteDraftQuestionImages(PAGE, "x", 4), { ok: false, error: "FAILED" });
  assert.equal(zone.puts, 0);
  assert.equal(state.files.size, 2, "no private file was touched");
});

test("publication: no storage zone, or a local database pointed at a remote zone, writes nothing", async () => {
  seedDraft();
  delete process.env.BUNNY_STORAGE_ENDPOINT;
  assert.deepEqual(await images.promoteDraftQuestionImages(PAGE, "x", 4), { ok: false, error: "FAILED" });
  process.env.BUNNY_STORAGE_ENDPOINT = "https://storage.bunnycdn.com/zona-de-producao";
  let called = 0;
  const spy = mock.method(globalThis, "fetch", (async () => {
    called++;
    throw new Error("must not be called");
  }) as typeof fetch);
  try {
    assert.deepEqual(await images.promoteDraftQuestionImages(PAGE, "x", 4), { ok: false, error: "FAILED" });
  } finally {
    spy.mock.restore();
  }
  assert.equal(called, 0, "a test database never reaches the production zone");
  assert.equal(zone.puts, 0);
  assert.equal(JSON.stringify(state.drafts.get(PAGE)!.payload).includes("rascunho-imagem"), true);
});

test("publication: a draft without protected images passes untouched and needs no storage zone", async () => {
  delete process.env.BUNNY_STORAGE_ENDPOINT;
  const plain = normalizePayload({ page: META, lessons: [], questions: [{ id: 5, question: "q", answers: answers(2), media_url: "https://cdn/a.png", explanation_html: "<p>c</p>" }] });
  state.drafts.set(PAGE, { payload: plain, revision: 4 });
  const res = await images.promoteDraftQuestionImages(PAGE, "x", 4);
  assert.ok(res.ok);
  if (res.ok) {
    assert.deepEqual(res.promoted, []);
    await res.revert();
    await res.cleanup();
  }
  assert.deepEqual(state.drafts.get(PAGE)!.payload, plain);
});

test("revert (the publication itself failed): the draft is put back and the copies are deleted; if it cannot be put back the copies stay", async () => {
  seedDraft();
  const draftBefore = clone(state.drafts.get(PAGE)!.payload);
  const res = await images.promoteDraftQuestionImages(PAGE, "revalida-2025-1", 4);
  assert.ok(res.ok);
  if (!res.ok) return;
  assert.equal(zone.files.size, 2);
  await res.revert();
  assert.deepEqual(state.drafts.get(PAGE)!.payload, draftBefore);
  assert.equal(zone.files.size, 0);
  assert.equal(state.files.size, 2, "the private files are still there for the next attempt");

  // a second attempt works from the same private files and makes NEW names
  const again = await images.promoteDraftQuestionImages(PAGE, "revalida-2025-1", 4);
  assert.ok(again.ok);
  assert.equal(zone.files.size, 2);
  // the draft cannot be put back (the database fails): the copies are kept, because the draft names them
  state.failDraftUpdate = true;
  if (again.ok) await again.revert();
  assert.equal(zone.files.size, 2);
});

test("a discarded draft's private images are removed by path (the same list the discard action uses)", async () => {
  seedDraft();
  const paths = draftQuestionImagePathsOf(state.drafts.get(PAGE)!.payload);
  assert.deepEqual(paths, [PATH1, PATH2]);
  await images.removeDraftQuestionImages(paths);
  assert.equal(state.files.size, 0);
  await images.removeDraftQuestionImages([]); // nothing to do, nothing asked of Storage
});

// ── the draft's write functions never store an address that expires ──────────────────────────────────────────────

test("saving what the editor holds (signed addresses) stores the references, in the first save and in later ones", async () => {
  const signedPayload = clone(draftWith());
  signedPayload.questions![0].media_url = `http://127.0.0.1:55321/storage/v1/object/sign/questoes-rascunho/${PATH1}?token=abc.def.ghi`;
  signedPayload.questions![0].explanation_html = `<p>c</p><img src="http://127.0.0.1:55321/storage/v1/object/sign/questoes-rascunho/${PATH2}?token=abc.def.ghi">`;
  const rows: { payload?: DraftPayload }[] = [];
  const admin = {
    from: () => ({
      insert: async (row: { payload: DraftPayload }) => {
        rows.push(row);
        return { error: null };
      },
      update: (row: { payload: DraftPayload }) => {
        rows.push(row);
        const c = { eq: () => c, select: async () => ({ data: [{ revision: 2 }], error: null }) };
        return c;
      },
    }),
  };
  await insertDraft(admin as never, PAGE, signedPayload, {}, "u1", "now");
  await updateDraft(admin as never, PAGE, signedPayload, 1, "u1", "now");
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.equal(r.payload!.questions![0].media_url, REF1);
    assert.equal(r.payload!.questions![0].explanation_html, `<p>c</p><img src="${REF2}">`);
  }
  assert.equal(JSON.stringify(signedPayload).includes("token="), true, "the caller's payload is not mutated");
});

test("a quick edit of a comment that holds a figure: the signed address the page showed is read as its reference", async () => {
  const stored = draftWith({ id: 31, explanation_html: `<p>Comentário</p><img src="${REF2}">` });
  const state2 = { draft: { payload: clone(stored), revision: 3 }, written: null as DraftPayload | null };
  const io: DraftIO = {
    async readDraft() {
      return { payload: clone(state2.draft.payload), revision: state2.draft.revision };
    },
    async readSnapshot() {
      return clone(stored);
    },
    async insert(): Promise<SaveDraftResult> {
      throw new Error("not expected");
    },
    async update(_p, payload, rev, _u, now): Promise<SaveDraftResult> {
      assert.equal(rev, 3);
      state2.written = clone(payload);
      return { ok: true, revision: rev + 1, savedAt: now };
    },
  };
  const signed = `http://127.0.0.1:55321/storage/v1/object/sign/questoes-rascunho/${PATH2}?token=a.b.c`;
  const r = await saveQuickEditToDraft(
    PAGE,
    "h5p-quiz",
    { kind: "question", questionId: 31, field: "explanation_html", value: `<p>Comentário revisado</p><img src="${signed}">`, expectedBefore: `<p>Comentário</p><img src="${signed}">` },
    "u1",
    io,
  );
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(state2.written!.questions![0].explanation_html, `<p>Comentário revisado</p><img src="${REF2}">`);
  assert.equal(JSON.stringify(state2.written).includes("token="), false);
});

// ── wiring ───────────────────────────────────────────────────────────────────────────────────────────────────────

test("the server layer is server-only; the student side never imports it", () => {
  assert.match(src("lib", "content-drafts", "draft-question-images-server.ts"), /^import "server-only";/);
  assert.doesNotMatch(src("lib", "content-drafts", "draft-question-images-shared.ts"), /server-only|createAdminClient|process\.env/);
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name) && !name.startsWith("draft-question-images-") && /draft-question-images/.test(readFileSync(full, "utf8"))) offenders.push(path.relative(SRC, full).split(path.sep).join("/"));
    }
  };
  walk(SRC);
  // the only places that know about the protected question images: the layer itself, the publish / discard action, the
  // draft write functions (unsigning), the administrators' editor and preview pages, the quick-edit overlay and the
  // Word import (stores the figures of new questions, promotes them at its group publication), the lesson import
  // (stores the figures of Resumos, Revalida Up, Fórmula and 60D pages in the same protected storage; its analysis and
  // loader only use the shared size/type checks) and the simulado import (I4, through actions/importacao-simulados.ts
  // and lib/import/server-comum.ts, which reads the size limit)
  assert.deepEqual(offenders.sort(), [
    "actions/content-drafts.ts",
    "actions/importacao-licoes.ts",
    "actions/importacao-simulados.ts",
    "actions/importacao.ts",
    "app/admin/pages/[id]/edit/page.tsx",
    "app/app/previa-conteudo/[pageId]/page.tsx",
    "lib/content-drafts/draft-store.ts",
    "lib/content-drafts/quick-edit-save.ts",
    "lib/content-drafts/quick-edit-view.ts",
    "lib/import/licoes/analise-licoes.ts",
    "lib/import/licoes/registro-server.ts",
    "lib/import/server-comum.ts",
  ]);
  // the student's own pages and renderers hold no reference to the module
  for (const f of ["components/content/quiz-renderer.tsx", "components/content/quiz-player.tsx", "components/content/content-page-view.tsx", "app/app/[specialty]/[slug]/page.tsx"]) {
    assert.doesNotMatch(src(f), /draft-question-images|rascunho-imagem/, f);
  }
});

test("publication order: audio, then question images; a failure puts back images first, then audio; success cleans both", () => {
  const s = src("actions", "content-drafts.ts");
  assert.match(s, /import \{ promoteDraftQuestionImages, removeDraftQuestionImages \} from "@\/lib\/content-drafts\/draft-question-images-server";/);
  const audio = s.indexOf("const audio = await promoteDraftAudio(");
  const imgs = s.indexOf("const images = await promoteDraftQuestionImages(pageId, page.slug, expectedRevision);");
  const publish = s.indexOf("const result = await publishLessonDraft(");
  assert.ok(audio > 0 && imgs > audio && publish > imgs, "audio → images → publish");
  const tail = s.slice(publish, s.indexOf("async function publishLessonDraft"));
  assert.match(tail, /if \(result\.ok\) \{\s*await audio\.cleanup\(\);\s*await images\.cleanup\(\);\s*\} else \{[\s\S]*await images\.revert\(\);\s*await audio\.revert\(\);/);
  // a refusal by the images puts the audio copy back too
  assert.match(s.slice(imgs, publish), /if \(!images\.ok\) \{\s*await audio\.revert\(\);\s*return \{ ok: false, error: images\.error \};/);
});

test("discarding a draft removes its protected question images with the audio", () => {
  const s = src("actions", "content-drafts.ts");
  const discard = s.slice(s.indexOf("export async function discardContentDraft"), s.indexOf("export async function getDraftKeyChanges"));
  assert.match(discard, /await removeProtectedAudio\(draftAudioPathsOf\(/);
  assert.match(discard, /await removeDraftQuestionImages\(draftQuestionImagePathsOf\(before\.payload as DraftPayload\)\);/);
  // only when the draft really was deleted at the revision the editor saw
  assert.match(discard, /if \(deleted && deleted\.length > 0 && before && \(before\.revision as number\) === expectedRevision\) \{[\s\S]*removeDraftQuestionImages/);
});

test("preview, Editor completo and the quick-edit overlay sign the images; the preview signs only a DRAFT, never a past version", () => {
  const preview = src("app", "app", "previa-conteudo", "[pageId]", "page.tsx");
  assert.match(preview, /payload = await withSignedDraftAudio\(normalizePayload\(draft\.payload as DraftPayload\)\);\n\s*\/\/[^\n]*\n\s*payload = await withSignedDraftQuestionImages\(payload\);/);
  assert.match(preview, /getViewerRole\(\)[\s\S]*notFound\(\)/, "administrators only");
  const editPage = src("app", "admin", "pages", "[id]", "edit", "page.tsx");
  assert.match(editPage, /const mayOpenDraftImages = viewerRole === "super_admin" \|\| viewerRole === "content_admin";/);
  assert.match(editPage, /payload: mayOpenDraftImages \? await withSignedDraftQuestionImages\(clean\) : clean,/);
  const view = src("lib", "content-drafts", "quick-edit-view.ts");
  assert.match(view, /const payload = await withSignedDraftQuestionImages\(normalizePayload\(d\.payload as DraftPayload\)\)/);
  // the overlay is only built after the role check
  assert.ok(view.indexOf("CONTENT_ROLES.includes(role)") < view.indexOf("withSignedDraftQuestionImages("));
  // the write functions unsign
  const store = src("lib", "content-drafts", "draft-store.ts");
  assert.equal((store.match(/unsignDraftQuestionImages\(payload\)/g) ?? []).length, 2);
  assert.match(src("lib", "content-drafts", "quick-edit-save.ts"), /unsignDraftImageText\(rawEdit\.value\)[\s\S]*unsignDraftImageText\(rawEdit\.expectedBefore\)/);
});

test("the test hook stands in for `server-only` and the fake storage zone serves GIF like the CDN", () => {
  assert.match(read(ROOT, "tests", "helpers", "alias-hook.mjs"), /specifier === "server-only"/);
  assert.match(read(ROOT, "..", "scripts", "armazenamento-teste-audio.js"), /gif: 'image\/gif'/);
});

// ── the schema patch ─────────────────────────────────────────────────────────────────────────────────────────────

test("patch: a private image-only 10 MB bucket, no storage policy, and a trigger that refuses a draft reference", () => {
  assert.match(patch, /INSERT INTO storage\.buckets \(id, name, public, file_size_limit, allowed_mime_types\)\s*VALUES \('questoes-rascunho', 'questoes-rascunho', false, 10485760, ARRAY\['image\/png', 'image\/jpeg', 'image\/gif', 'image\/webp'\]\)/);
  assert.match(patch, /ON CONFLICT \(id\) DO UPDATE\s*SET public = false/);
  assert.doesNotMatch(patch, /CREATE POLICY|ON storage\.objects/i, "no storage policy: service role + signed addresses only");
  assert.match(patch, /CREATE OR REPLACE FUNCTION public\.quiz_questions_refuse_draft_image_ref\(\)/);
  assert.match(patch, /RAISE EXCEPTION 'DRAFT_IMAGE_NOT_PUBLISHED'/);
  assert.match(patch, /DROP TRIGGER IF EXISTS quiz_questions_refuse_draft_image_ref ON public\.quiz_questions;/);
  assert.match(patch, /BEFORE INSERT OR UPDATE OF question, answers, media_url, explanation_html ON public\.quiz_questions/);
  // the trigger watches every column a reference could be written to
  for (const col of ["NEW.media_url ILIKE 'rascunho-imagem:%'", "NEW.question ILIKE '%rascunho-imagem:%'", "NEW.explanation_html ILIKE '%rascunho-imagem:%'", "NEW.answers::text ILIKE '%rascunho-imagem:%'"]) {
    assert.equal(patch.split(col).length - 1, 2, `${col} in the function and in the WHEN clause`);
  }
  // additive and quick: nothing is rewritten, the lock wait is short, one transaction
  assert.match(patch, /^BEGIN;\nSET LOCAL lock_timeout = '3s';/m);
  assert.match(patch, /COMMIT;\s*$/);
  assert.doesNotMatch(patch, /\bUPDATE public\.|\bDELETE FROM\b|\bALTER TABLE\b|\bDROP TABLE\b/);
  // the reference scheme in the SQL is the one the app writes
  assert.equal(DRAFT_IMAGE_REF_PREFIX, "rascunho-imagem:");
});

test("rollback: refuses while a draft still names a protected image; drops only the guard; keeps the bucket", () => {
  assert.match(rollback, /payload::text ILIKE ''%rascunho-imagem:%''/);
  assert.match(rollback, /RAISE EXCEPTION 'rollback refused/);
  assert.match(rollback, /DROP TRIGGER IF EXISTS quiz_questions_refuse_draft_image_ref ON public\.quiz_questions;/);
  assert.match(rollback, /DROP FUNCTION IF EXISTS public\.quiz_questions_refuse_draft_image_ref\(\);/);
  assert.doesNotMatch(rollback, /storage\.buckets|DROP TABLE|DELETE FROM/);
});

test("the student's question pages are fed by sanitised HTML whose allowed schemes exclude the draft scheme", () => {
  const s = src("lib", "sanitize.ts");
  assert.match(s, /allowedSchemes: \["http", "https", "mailto", "data"\]/);
  assert.doesNotMatch(s, /rascunho/);
});
