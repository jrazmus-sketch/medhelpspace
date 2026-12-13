/**
 * End-to-end test of the lesson importer's Server Actions (I2 + I3) against the TEST database: analysis → drafts →
 * protected pictures and audio → publication (the editor's own function) → cancel. It runs the real actions in-process
 * (the session is the only thing faked: a content administrator), the real Supabase storage of the test stack, and the
 * isolated stand-in for the Bunny CDN (scripts/armazenamento-teste-audio.js, started and stopped here on port 5491), so
 * nothing is ever written to the production storage zone.
 *
 * TEST ENVIRONMENT ONLY: it refuses any Supabase URL that is not 127.0.0.1. What it publishes it restores afterwards (the
 * lessons of the two pages it touches are put back to their previous content, the versions it created are deleted, its
 * own import rows are deleted) and it checks the pages' snapshots are identical to what they were.
 *
 * Run from app/:
 *   node --env-file=.env.development.local --import ./tests/helpers/alias-hook.mjs --experimental-test-module-mocks --test scripts/importacao/acoes-licoes.test.ts
 */
import { after, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import dns from "node:dns";
import postgres from "postgres";
import { pathToFileURL } from "node:url";

dns.setDefaultResultOrder("ipv4first");

const apiUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
if (!/^http:\/\/127\.0\.0\.1:(56321|55321)\b/.test(apiUrl)) {
  console.error(`test environment only: NEXT_PUBLIC_SUPABASE_URL is ${apiUrl || "(empty)"}`);
  process.exit(2);
}
const PORT = 5491;
const KEY = "chave-de-teste-licoes";
const TMP = path.join(os.tmpdir(), "mhs-acoes-licoes");
mkdirSync(TMP, { recursive: true });
process.env.BUNNY_STORAGE_ENDPOINT = `http://127.0.0.1:${PORT}/teste`;
process.env.BUNNY_CDN_BASE = `http://127.0.0.1:${PORT}/teste`;
process.env.BUNNY_STORAGE_PASSWORD = KEY;
process.env.BUNNY_API_KEY = KEY;

const file = (...p: string[]) => pathToFileURL(path.join(process.cwd(), ...p)).href;
let UID = "";
mock.module(file("src", "lib", "supabase", "server.ts"), {
  namedExports: {
    createClient: async () => {
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "order", "limit"]) chain[m] = () => chain;
      chain.single = async () => ({ data: { role: "super_admin" }, error: null });
      chain.maybeSingle = async () => ({ data: { role: "super_admin" }, error: null });
      return { auth: { getUser: async () => ({ data: { user: { id: UID } } }) }, from: () => chain };
    },
  },
});
mock.module(file("node_modules", "next", "cache.js"), { namedExports: { revalidatePath: () => undefined, revalidateTag: () => undefined } });

const { createAdminClient } = await import("@/lib/supabase/admin");
const actions = await import("@/actions/importacao-licoes");
const { uploadDraftAudio } = await import("@/actions/draft-audio");
const { parseHtml } = await import("@/lib/import/licoes/modelo");
type LessonFileInput = import("@/lib/import/licoes/tipos").LessonFileInput;
type Block = import("@/lib/import/licoes/modelo").Block;

const admin = createAdminClient();
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const importIds: number[] = [];
let fake: ChildProcess | null = null;

type Backup = { pageId: number; lessons: { id: number; title: string; body_html: string | null; audio_url: string | null; position: number }[]; snapshot: unknown; maxVersion: number };
const backups: Backup[] = [];

async function backup(pageId: number): Promise<Backup> {
  const { data: lessons } = await admin.from("lessons").select("id, title, body_html, audio_url, position").eq("page_id", pageId);
  const { data: snap } = await admin.rpc("content_page_snapshot", { p_page_id: pageId });
  const { data: v } = await admin.from("content_versions").select("version").eq("page_id", pageId).order("version", { ascending: false }).limit(1);
  const b: Backup = { pageId, lessons: (lessons ?? []).map((l) => ({ ...l, id: Number(l.id) })), snapshot: snap, maxVersion: v?.[0]?.version ? Number(v[0].version) : 0 };
  backups.push(b);
  return b;
}

async function restore(b: Backup) {
  const keep = new Set(b.lessons.map((l) => l.id));
  const { data: now } = await admin.from("lessons").select("id").eq("page_id", b.pageId);
  for (const l of now ?? []) if (!keep.has(Number(l.id))) await admin.from("lessons").delete().eq("id", l.id);
  for (const l of b.lessons) await admin.from("lessons").update({ title: l.title, body_html: l.body_html, audio_url: l.audio_url, position: l.position }).eq("id", l.id);
  await admin.from("content_versions").delete().eq("page_id", b.pageId).gt("version", b.maxVersion);
  await admin.from("content_drafts").delete().eq("page_id", b.pageId);
}

async function storageCount(bucket: string, folder: string): Promise<number> {
  const { data } = await admin.storage.from(bucket).list(folder, { limit: 100 });
  return (data ?? []).length;
}

/** A published page of the resource with ONE lesson, no draft, that the importer accepts. */
async function pickPage(view: "resumos" | "medvoice", skip: number[] = []): Promise<{ id: number; slug: string; title: string; lessonId: number; body: string }> {
  const q = admin.from("pages").select("id, slug, title, type, track_id, lessons(id, body_html)").eq("status", "publish").limit(400);
  const { data } = view === "resumos" ? await q.eq("view", "resumos") : await q.like("title", "% MedVoice");
  for (const p of data ?? []) {
    const ls = (p.lessons ?? []) as { id: number; body_html: string | null }[];
    if (skip.includes(Number(p.id))) continue;
    if (view === "resumos" && (ls.length !== 1 || !ls[0].body_html || ls[0].body_html.length > 60000 || /<img|<figure/.test(ls[0].body_html))) continue;
    if (view === "medvoice" && ls.length < 2) continue;
    const { data: d } = await admin.from("content_drafts").select("page_id").eq("page_id", p.id).maybeSingle();
    if (d) continue;
    const { data: ok } = await admin.rpc("content_page_draft_eligible", { p_type: p.type, p_track_id: p.track_id, p_slug: p.slug });
    if (ok === false) continue;
    return { id: Number(p.id), slug: p.slug as string, title: p.title as string, lessonId: Number(ls[0].id), body: ls[0].body_html ?? "" };
  }
  throw new Error(`no ${view} page to test with`);
}

function fileFor(resource: "resumos" | "medvoice", lessons: LessonFileInput["lessons"], extra: Partial<LessonFileInput> = {}): LessonFileInput {
  return { resource, mode: "lote", fileName: "teste-acoes.docx", fileSha256: sha(Buffer.from(`${Date.now()}-${Math.random()}`)), fileSize: 100, templateVersion: 1, lessons, fileIssues: [], ignored: [], audios: [], images: [], ...extra };
}
const para = (t: string): Block => ({ k: "p", c: [{ t }] });
const lessonOf = (over: Partial<LessonFileInput["lessons"][number]> & { title: string; blocks: Block[] }): LessonFileInput["lessons"][number] => ({ seq: 1, classification: null, pageName: null, slug: null, audioFile: null, issues: [], sourceDoc: null, ...over });

before(async () => {
  const { data } = await admin.from("profiles").select("id").eq("role", "super_admin").limit(1);
  UID = data?.[0]?.id as string;
  assert.ok(UID, "a super_admin profile is needed");
  const dir = path.join(TMP, "bunny");
  mkdirSync(dir, { recursive: true });
  fake = spawn(process.execPath, [path.join(process.cwd(), "..", "scripts", "armazenamento-teste-audio.js"), "--port", String(PORT), "--dir", dir, "--key", KEY], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    const up = await fetch(`http://127.0.0.1:${PORT}/`).then(() => true, () => false);
    if (up) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the stand-in storage did not start");
});

after(async () => {
  for (const b of backups.reverse()) await restore(b);
  // the service role cannot delete the import log (it is a history on purpose): the test's own rows go through the
  // database connection of the same test stack, never any other
  if (importIds.length) {
    const dbUrl = `postgresql://postgres:postgres@127.0.0.1:${apiUrl.includes(":56321") ? 56322 : 55322}/postgres`;
    const sql = postgres(dbUrl, { max: 1 });
    try {
      await sql`delete from content_import_pages where import_id = any(${importIds}::bigint[])`;
      await sql`delete from content_imports where id = any(${importIds}::bigint[]) and file_name = 'teste-acoes.docx'`;
    } finally {
      await sql.end();
    }
  }
  if (fake) fake.kill();
  for (const b of backups) {
    const { data: snap } = await admin.rpc("content_page_snapshot", { p_page_id: b.pageId });
    assert.deepEqual(snap, b.snapshot, `page ${b.pageId} is back to what it was`);
  }
});

describe("Resumos: analysis, drafts, second analysis, cancel", () => {
  it("writes only a draft; the page with a draft is then left out; cancel discards it", async () => {
    const pg = await pickPage("resumos");
    const b = await backup(pg.id);
    const blocks = [...parseHtml(pg.body).blocks, para("Teste de importação (automático).")];
    const input = fileFor("resumos", [lessonOf({ title: "x", slug: pg.slug, blocks })]);

    const an = await actions.analyzeLessons(input, []);
    assert.ok(an.ok);
    if (!an.ok) return;
    assert.equal(an.items[0].page?.id, pg.id);
    assert.equal(an.items[0].status, "alterado");
    assert.equal(an.items[0].writable, true);

    const w = await actions.writeLessonDrafts(input, [{ seq: 1, include: true, pageId: null, lessonId: null }], [], []);
    assert.ok(w.ok, JSON.stringify(w));
    if (!w.ok) return;
    importIds.push(w.importId);
    assert.deepEqual(w.pages.map((p) => p.result), ["ok"]);
    const { data: lesson } = await admin.from("lessons").select("body_html").eq("id", pg.lessonId).single();
    assert.equal(lesson?.body_html, pg.body, "the published lesson is untouched");
    const { data: draft } = await admin.from("content_drafts").select("payload").eq("page_id", pg.id).single();
    assert.match(JSON.stringify(draft?.payload), /Teste de importação \(automático\)/);

    const again = await actions.analyzeLessons(input, []);
    assert.ok(again.ok);
    if (again.ok) {
      assert.ok(again.items[0].issues.some((i) => i.code === "PAGE_HAS_DRAFT"));
      assert.equal(again.items[0].writable, false);
      assert.equal(again.previousImports[0]?.id, w.importId, "the same file is recognised as imported before, and allowed again");
    }
    const second = await actions.writeLessonDrafts(input, [{ seq: 1, include: true, pageId: null, lessonId: null }], [], []);
    assert.equal(second.ok, false);

    const notMine = await actions.publishLessonImportPages(w.importId, [pg.id + 1000000]);
    assert.ok(notMine.ok && notMine.pages[0].result === "NO_DRAFT");

    const c = await actions.cancelLessonImport(w.importId);
    assert.ok(c.ok && c.discarded.includes(pg.id), JSON.stringify(c));
    const { data: gone } = await admin.from("content_drafts").select("page_id").eq("page_id", pg.id);
    assert.equal(gone?.length, 0);
    const closed = await actions.cancelLessonImport(w.importId);
    assert.equal(closed.ok, false);
    const noPublish = await actions.publishLessonImportPages(w.importId, [pg.id]);
    assert.ok(noPublish.ok && noPublish.pages[0].result === "NO_DRAFT", "a cancelled import publishes nothing");
    await restore(b);
  });

  it("a figure waits in protected storage, is copied to the CDN at publication, and the cancel path removes it", async () => {
    const pg = await pickPage("resumos");
    const b = await backup(pg.id);
    const imgSha = sha(PNG);
    const blocks: Block[] = [...parseHtml(pg.body).blocks, { k: "fig", src: `docx:${imgSha}`, alt: "Figura de teste" }];
    const input = fileFor("resumos", [lessonOf({ title: "x", slug: pg.slug, blocks })], { images: [{ sha256: imgSha, contentType: "image/png", name: "fig.png", size: PNG.length }] });
    const images = [{ sha256: imgSha, contentType: "image/png", name: "fig.png", data: PNG.toString("base64") }];

    const an = await actions.analyzeLessons(input, [], images);
    assert.ok(an.ok);
    if (!an.ok) return;
    assert.equal(an.items[0].figures[0].state, "new");
    assert.equal(an.items[0].writable, true);

    // first import: cancelled — the protected picture must go
    const before1 = await storageCount("questoes-rascunho", `pagina-${pg.id}`);
    const w1 = await actions.writeLessonDrafts(input, [{ seq: 1, include: true, pageId: null, lessonId: null }], images, []);
    assert.ok(w1.ok, JSON.stringify(w1));
    if (!w1.ok) return;
    importIds.push(w1.importId);
    assert.equal(await storageCount("questoes-rascunho", `pagina-${pg.id}`), before1 + 1);
    const { data: d1 } = await admin.from("content_drafts").select("payload").eq("page_id", pg.id).single();
    assert.match(JSON.stringify(d1?.payload), /rascunho-imagem:/);
    const c1 = await actions.cancelLessonImport(w1.importId);
    assert.ok(c1.ok);
    assert.equal(await storageCount("questoes-rascunho", `pagina-${pg.id}`), before1, "the cancel removed the protected picture");

    // second import: published
    const w2 = await actions.writeLessonDrafts({ ...input, fileSha256: sha(Buffer.from("segundo")) }, [{ seq: 1, include: true, pageId: null, lessonId: null }], images, []);
    assert.ok(w2.ok, JSON.stringify(w2));
    if (!w2.ok) return;
    importIds.push(w2.importId);
    const pub = await actions.publishLessonImportPages(w2.importId, [pg.id]);
    assert.ok(pub.ok, JSON.stringify(pub));
    if (!pub.ok) return;
    assert.equal(pub.pages[0].result, "ok", JSON.stringify(pub.pages));
    const { data: after } = await admin.from("lessons").select("id, body_html").eq("page_id", pg.id);
    assert.equal(after?.length, 1);
    assert.equal(Number(after![0].id), pg.lessonId, "same lesson id: updated in place");
    assert.match(after![0].body_html ?? "", new RegExp(`http://127\\.0\\.0\\.1:${PORT}/teste/images/resumos/importacao/`));
    assert.doesNotMatch(after![0].body_html ?? "", /rascunho-imagem:/);
    assert.match(after![0].body_html ?? "", /resumo-figure/);
    assert.equal(await storageCount("questoes-rascunho", `pagina-${pg.id}`), before1, "the protected copy left the private bucket");
    const [page] = (await admin.from("content_import_pages").select("status, published_version").eq("import_id", w2.importId).eq("page_id", pg.id)).data ?? [];
    assert.equal(page?.status, "publicada");
    const files = readdirSync(path.join(TMP, "bunny"), { recursive: true }).map(String);
    assert.ok(files.some((f) => /images[\\/]resumos[\\/]importacao/.test(f)), "the stand-in storage received the picture");
    await restore(b);
  });
});

describe("MedVoice: a new lesson with its audio", () => {
  it("the audio is uploaded to protected storage, named by the draft, and copied to the CDN only at publication", async () => {
    const pg = await pickPage("medvoice");
    const b = await backup(pg.id);
    const specialty = pg.title.replace(/ MedVoice$/, "");
    const mp3 = Buffer.concat([Buffer.from("ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000"), Buffer.alloc(2048, 0x55)]);
    const audioName = "licao-de-teste-importacao_M.mp3";
    const input = fileFor("medvoice", [lessonOf({ title: "Lição de teste da importação", classification: { line: `Clínica Médica · ${specialty} · Teste`, area: "Clínica Médica", specialty, topic: "Teste" }, audioFile: audioName, blocks: [para("Fala de teste.")] })], {
      audios: [{ name: audioName, size: mp3.length, sha256: sha(mp3) }],
    });
    const an = await actions.analyzeLessons(input, []);
    assert.ok(an.ok);
    if (!an.ok) return;
    const item = an.items[0];
    assert.equal(item.status, "novo", JSON.stringify(item.issues));
    assert.equal(item.page?.id, pg.id);
    assert.equal(item.audio.state, "new");
    assert.equal(item.writable, true);

    const fd = new FormData();
    fd.set("pageId", String(pg.id));
    fd.set("file", new File([mp3], audioName, { type: "audio/mpeg" }));
    const up = await uploadDraftAudio(fd);
    assert.ok(up.ok, JSON.stringify(up));
    if (!up.ok) return;
    assert.match(up.ref, new RegExp(`^rascunho-audio:pagina-${pg.id}/`));

    const w = await actions.writeLessonDrafts(input, [{ seq: 1, include: true, pageId: null, lessonId: null }], [], [{ seq: 1, ref: up.ref, filename: up.filename }]);
    assert.ok(w.ok, JSON.stringify(w));
    if (!w.ok) return;
    importIds.push(w.importId);
    const { data: draft } = await admin.from("content_drafts").select("payload").eq("page_id", pg.id).single();
    const lessons = (draft?.payload as { lessons: { id: number | null; title: string; audio_url: string | null }[] }).lessons;
    const added = lessons.filter((l) => l.id == null);
    assert.equal(added.length, 1);
    assert.equal(added[0].audio_url, up.ref);
    const { data: published } = await admin.from("lessons").select("id").eq("page_id", pg.id);
    assert.equal(published?.length, b.lessons.length, "nothing published yet");

    const pub = await actions.publishLessonImportPages(w.importId, [pg.id]);
    assert.ok(pub.ok && pub.pages[0].result === "ok", JSON.stringify(pub));
    const { data: after } = await admin.from("lessons").select("id, title, audio_url, position").eq("page_id", pg.id).order("position");
    assert.equal(after?.length, b.lessons.length + 1);
    const created = after!.find((l) => l.title === "Lição de teste da importação")!;
    assert.match(created.audio_url ?? "", new RegExp(`^http://127\\.0\\.0\\.1:${PORT}/teste/`));
    assert.ok(!(created.audio_url ?? "").includes("rascunho-audio:"));
    assert.ok(b.lessons.every((l) => after!.some((a) => Number(a.id) === l.id && a.audio_url === l.audio_url)), "the other lessons keep id and audio");
    const order = (xs: { id: number | string; position: number }[]) => [...xs].sort((x, y) => x.position - y.position).map((x) => Number(x.id));
    assert.deepEqual(order(after!.filter((a) => Number(a.id) !== Number(created.id))), order(b.lessons), "the other lessons keep their relative order (the new one is placed beside them)");
    assert.equal(await storageCount("audio-rascunho", `pagina-${pg.id}`), 0, "the protected audio left the private bucket");
    const served = await fetch(created.audio_url as string);
    assert.equal(served.status, 200);
    assert.equal((await served.arrayBuffer()).byteLength, mp3.length);
    await restore(b);
  });

  it("an audio uploaded and never used is removed when nothing is written", async () => {
    const pg = await pickPage("medvoice");
    const before0 = await storageCount("audio-rascunho", `pagina-${pg.id}`);
    const mp3 = Buffer.concat([Buffer.from("ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000"), Buffer.alloc(512, 0x33)]);
    const fd = new FormData();
    fd.set("pageId", String(pg.id));
    fd.set("file", new File([mp3], "sobra_M.mp3", { type: "audio/mpeg" }));
    const up = await uploadDraftAudio(fd);
    assert.ok(up.ok);
    if (!up.ok) return;
    assert.equal(await storageCount("audio-rascunho", `pagina-${pg.id}`), before0 + 1);
    const input = fileFor("medvoice", [lessonOf({ title: "X", blocks: [para("x")] })]);
    const w = await actions.writeLessonDrafts(input, [], [], [{ seq: 1, ref: up.ref, filename: up.filename }]);
    assert.equal(w.ok, false);
    assert.equal(await storageCount("audio-rascunho", `pagina-${pg.id}`), before0, "the unused upload was removed");
    assert.equal(existsSync(TMP), true);
  });
});
