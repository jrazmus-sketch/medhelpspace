/**
 * Integration scenarios for the AudioCards import against the TEST COPY (127.0.0.1:56322, storage 127.0.0.1:56321).
 * The real actions run with a fake signed-in content admin. Everything that could reach the CDN is replaced:
 * `publishPendingLessonAudio` (which copies a file to Bunny) is mocked by a stand-in that runs the REAL database
 * function (lesson_audio_pending_publish) with an address on a ".invalid" host, so no byte ever leaves the machine.
 * (The only network access is a HEAD/GET of public CDN audio files, to prove an identical audio is "sem alterações".)
 * The state it changes (a lesson's audio address and its history row) is put back at the end; the import log rows stay
 * as history. Run:
 *   node --import ./tests/helpers/alias-hook.mjs --experimental-test-module-mocks scripts/importacao/integracao-audiocards.ts
 */
import { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import postgres from "postgres";
import { zipSync } from "fflate";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "..", "..");
const file = (...p: string[]) => pathToFileURL(path.join(APP, ...p)).href;
for (const line of readFileSync(path.join(APP, ".env.development.local"), "utf8").split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
if (!/^http:\/\/127\.0\.0\.1:56321\/?$/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "") || !/@127\.0\.0\.1:56322\//.test(process.env.DATABASE_URL ?? "")) throw new Error("refusing to run: not the test copy");
const sql = postgres(process.env.DATABASE_URL as string, { max: 1 });
const [editor] = await sql`select id from profiles where role in ('super_admin','content_admin') order by role desc, created_at limit 1`;

const publishCalls: number[] = [];
mock.module(file("src", "lib", "supabase", "server.ts"), {
  namedExports: { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: editor.id } } }) }, from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { role: "super_admin" } }) }) }) }) }) },
});
mock.module(file("node_modules", "next", "cache.js"), { namedExports: { revalidatePath: () => {} } });
const { createAdminClient } = await import("@/lib/supabase/admin");
const { removeProtectedAudio, signedProtectedAudioUrl } = await import("@/lib/content-drafts/draft-audio-server");
// The stand-in for "Publicar áudio": the real database function, a fake address, nothing sent to any CDN.
mock.module(file("src", "actions", "draft-audio.ts"), {
  namedExports: {
    publishPendingLessonAudio: async (lessonId: number) => {
      publishCalls.push(lessonId);
      const admin = createAdminClient();
      const { data: pend } = await admin.from("lesson_audio_pending").select("storage_path").eq("lesson_id", lessonId).maybeSingle();
      if (!pend) return { ok: false, error: "NO_PENDING" };
      const url = `https://teste-importacao.invalid/audiocards/${lessonId}.mp3`;
      const { data } = await admin.rpc("lesson_audio_pending_publish", { p_lesson_id: lessonId, p_new_url: url, p_user: editor.id });
      const res = data as { ok?: boolean; error?: string } | null;
      if (!res?.ok) return { ok: false, error: res?.error ?? "FAILED" };
      await removeProtectedAudio([pend.storage_path as string]);
      return { ok: true, url };
    },
  },
});
const A = await import("@/actions/importacao-audiocards");
const { inspectAudioZip } = await import("@/lib/import/zip-audio");
const { readZipEntry } = await import("@/lib/import/zip-leitor");
const { slugOf } = await import("@/lib/import/audiocards");

// ── what must stay as it is ──
async function fingerprint() {
  const one = async (q: Promise<{ h: string | null }[]>) => ((await q)[0]?.h ?? "").slice(0, 12);
  return {
    lessons: await one(sql`select md5(string_agg(concat_ws('|', id, page_id, position, title, body_html, audio_url, audio_unavailable, audio_duration_seconds, audio_added_at), ';' order by id)) h from lessons`),
    items: await one(sql`select md5(string_agg(concat_ws('|', id, page_id, group_id, position, text, answer, tip, image_url), ';' order by id)) h from flashcard_items`),
    groups: await one(sql`select md5(string_agg(concat_ws('|', id, page_id, position, label, audiocard_lesson_id), ';' order by id)) h from flashcard_groups`),
    freeDeck: await one(sql`select md5(string_agg(concat_ws('|', position, flashcard_item_id), ';' order by position)) h from free_flashcard_deck`),
    pages: await one(sql`select md5(string_agg(concat_ws('|', id, slug, status, title), ';' order by id)) h from pages`),
    attempts: await one(sql`select md5(string_agg(id::text, ';' order by id)) h from quiz_attempts`),
    drafts: String((await sql`select count(*) n from content_drafts`)[0].n),
    pending: String((await sql`select count(*) n from lesson_audio_pending`)[0].n),
    objects: String((await sql`select count(*) n from storage.objects where bucket_id = 'audio-rascunho'`)[0].n),
    history: String((await sql`select count(*) n from lesson_audio_history`)[0].n),
  };
}
const before = await fingerprint();
assert.equal(before.pending, "0", "the copy has pending audio from an earlier run: clean it first");
assert.equal(before.objects, "0", "the copy has protected audio objects from an earlier run: clean it first");
const historyMax = Number((await sql`select coalesce(max(id), 0) m from lesson_audio_history`)[0].m);
const touched = new Map<number, { audio_url: string | null; updated_at: Date }>();

const mp3 = (n: number, salt: number) => {
  const b = new Uint8Array(n);
  b[0] = 0xff;
  b[1] = 0xfb;
  b[2] = 0x90;
  for (let i = 4; i < n; i++) b[i] = (i * 7 + salt) & 0xff;
  return b;
};
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

const lessonOf = async (topic: string) => {
  const [r] = await sql`select l.id::int id, l.audio_url, l.updated_at, l.audio_unavailable from flashcard_groups g join lessons l on l.id = g.audiocard_lesson_id join pages lp on lp.id = l.page_id and lp.slug not like 'retirados-%' where g.label = ${topic}`;
  assert.ok(r, `no AudioCard for ${topic}`);
  return r as { id: number; audio_url: string; updated_at: Date; audio_unavailable: boolean };
};
const brad = await lessonOf("Bradiarritmias");
const apend = await lessonOf("Apendicite");
const hernia = await lessonOf("Hérnia");
const ic = await lessonOf("Insuficiência Cardíaca");
for (const l of [brad, apend, hernia, ic]) assert.equal(l.audio_unavailable, false, "pick lessons whose audio is available (a new audio clears the flag)");

// the identical-audio case: the smallest published audio among a few, fetched from the public CDN
const candidates = await sql`select l.id::int id, g.label, l.audio_url from flashcard_groups g join lessons l on l.id = g.audiocard_lesson_id join pages lp on lp.id = l.page_id and lp.slug not like 'retirados-%' where g.label in ('Tuberculose','Asma','Sífilis na Gestação','Choque','Crise Hipertensiva','Dislipidemias') and l.audio_url is not null`;
let same: { label: string; bytes: Uint8Array } | null = null;
let best = Infinity;
for (const c of candidates) {
  try {
    const head = await fetch(c.audio_url as string, { method: "HEAD", signal: AbortSignal.timeout(15000) });
    const len = Number(head.headers.get("content-length"));
    if (head.ok && len > 0 && len < best) {
      best = len;
      same = { label: c.label as string, bytes: new Uint8Array(await (await fetch(c.audio_url as string, { signal: AbortSignal.timeout(60000) })).arrayBuffer()) };
    }
  } catch {
    /* CDN unreachable: the identical-audio scenario is skipped below */
  }
}

// ── the delivery ──
const content: Record<string, Uint8Array> = {
  "entrega/bradiarritmias_A.mp3": mp3(2000, 1),
  "entrega/cirurgia-geral__apendicite-A.mp3": mp3(3000, 2),
  "entrega/hernias_A.mp3": mp3(1500, 3),
  "entrega/insuficiencia-cardiaca_A.mp3": mp3(1200, 4),
  "entrega/cardiologia__insuficiencia-cardiaca-A.mp3": mp3(1300, 5),
  "entrega/zzz-inexistente_A.mp3": mp3(900, 6),
  "entrega/notas.txt": new TextEncoder().encode("não é áudio"),
  "__MACOSX/entrega/._bradiarritmias_A.mp3": new Uint8Array(20),
};
if (same) content[`entrega/${slugOf(same.label)}_A.mp3`] = same.bytes;
const zipBlob = new Blob([zipSync(content) as BlobPart]);
const ins = await inspectAudioZip(zipBlob);
assert.deepEqual(ins.ignored.map((g) => g.reason).sort(), ["not_mp3", "system"], "the __MACOSX entry and the text file are left out and listed");
const seqOf = (p: string) => ins.files.find((f) => f.path === p)!.seq;
const input = (mode: "individual" | "lote" = "lote") => ({ fileName: "entrega.zip", fileSha256: ins.manifestSha, fileSize: zipBlob.size, mode, files: ins.files, ignored: ins.ignored });
const created: { importId: number }[] = [];
const storagePaths: string[] = [];

try {
  // ── 1. analysis (writes nothing) ──
  console.log("1. analysis");
  const r1 = await A.analyzeAudioImport(input());
  assert.ok(r1.ok);
  const by = (p: string) => r1.items.find((a) => a.path === p)!;
  assert.equal(by("entrega/bradiarritmias_A.mp3").status, "alterado");
  assert.equal(by("entrega/bradiarritmias_A.mp3").lesson?.lessonId, brad.id);
  assert.equal(by("entrega/cirurgia-geral__apendicite-A.mp3").lesson?.lessonId, apend.id);
  assert.equal(by("entrega/hernias_A.mp3").status, "conferencia");
  assert.equal(by("entrega/hernias_A.mp3").needs, "lesson");
  assert.ok(by("entrega/hernias_A.mp3").candidates.some((c) => c.lessonId === hernia.id), "Hérnia is offered for hernias_A.mp3");
  assert.equal(by("entrega/insuficiencia-cardiaca_A.mp3").status, "erro");
  assert.equal(by("entrega/cardiologia__insuficiencia-cardiaca-A.mp3").status, "erro");
  assert.equal(by("entrega/zzz-inexistente_A.mp3").status, "conferencia");
  assert.ok(!r1.items.some((a) => a.path.endsWith("notas.txt")), "a file that is not an MP3 is not an item");
  assert.ok(r1.lessons.length >= 190, "every AudioCard is offered for the pick");
  if (same) {
    const s = by(`entrega/${slugOf(same.label)}_A.mp3`);
    assert.equal(s.status, "sem_alteracoes", "an audio identical to the published one is 'sem alterações'");
    console.log("   identical published audio:", same.label, "->", s.status);
  } else console.log("   (CDN not reachable: the identical-audio scenario was skipped)");
  assert.deepEqual(await fingerprint(), before, "analysis wrote nothing");
  const m = await A.analyzeAudioImport(input("individual"));
  assert.ok(!m.ok && m.error === "MODE_MISMATCH");
  const bad = await A.analyzeAudioImport({ ...input(), fileSha256: "nope" });
  assert.ok(!bad.ok && bad.error === "INVALID_INPUT");

  // ── 2. the pick: hernias_A.mp3 -> Hérnia ──
  console.log("2. pick");
  const hSeq = seqOf("entrega/hernias_A.mp3");
  const r2 = await A.analyzeAudioImport(input(), [{ seq: hSeq, include: true, lessonId: hernia.id }]);
  assert.ok(r2.ok);
  const h2 = r2.items.find((a) => a.seq === hSeq)!;
  assert.equal(h2.status, "alterado");
  assert.equal(h2.lesson?.lessonId, hernia.id);

  // ── 3. start + upload one by one ──
  console.log("3. start and upload");
  const picks = [
    { seq: seqOf("entrega/bradiarritmias_A.mp3"), include: true },
    { seq: seqOf("entrega/cirurgia-geral__apendicite-A.mp3"), include: true },
    { seq: hSeq, include: true, lessonId: hernia.id },
    { seq: seqOf("entrega/insuficiencia-cardiaca_A.mp3"), include: true }, // an error: must not be written
    { seq: seqOf("entrega/zzz-inexistente_A.mp3"), include: true }, // needs a pick: must not be written
  ];
  const started = await A.startAudioImport(input(), picks);
  assert.ok(started.ok);
  created.push({ importId: started.importId });
  assert.equal(started.queue.length, 3);
  assert.equal(started.skippedItems.length, 2, "the chosen file with an error and the chosen file that needs a pick were left out");
  assert.deepEqual(await fingerprint(), before, "starting an import stores nothing and changes nothing");
  const [imp] = await sql`select resource, status, mode, totals from content_imports where id = ${started.importId}`;
  assert.equal(imp.resource, "audiocards");
  assert.equal(imp.status, "aberta");
  const planned = await sql`select page_id::int, status, items from content_import_pages where import_id = ${started.importId} order by page_id`;
  assert.equal(planned.reduce((n, p) => n + (p.items as unknown[]).length, 0), 3);
  assert.ok(planned.every((p) => p.status === "rascunho" && (p.items as { state: string }[]).every((i) => i.state === "planejado")));

  const send = async (seq: number, bytes: Uint8Array, name: string, type = "audio/mpeg") => {
    const body = new FormData();
    body.set("importId", String(started.importId));
    body.set("seq", String(seq));
    body.set("file", new File([bytes as BlobPart], name, { type }));
    return A.uploadAudioImportFile(body);
  };
  const bytesOf = async (p: string) => readZipEntry(zipBlob, ins.entries.get(seqOf(p))!);
  const bSeq = seqOf("entrega/bradiarritmias_A.mp3");
  // a file that is not the one the analysis saw: same size, other bytes
  const tampered = mp3(2000, 99);
  const t1 = await send(bSeq, tampered, "bradiarritmias_A.mp3");
  assert.deepEqual(t1, { ok: false, error: "FILE_CHANGED" });
  const t2 = await send(bSeq, mp3(2001, 1), "bradiarritmias_A.mp3");
  assert.deepEqual(t2, { ok: false, error: "FILE_CHANGED" });
  const t3 = await send(bSeq, await bytesOf("entrega/bradiarritmias_A.mp3"), "bradiarritmias_A.mp3", "text/plain");
  assert.deepEqual(t3, { ok: false, error: "BAD_FILE" });
  assert.equal((await sql`select count(*) n from lesson_audio_pending`)[0].n, "0", "nothing was stored by the refused uploads");
  const [notPlanned] = [await send(seqOf("entrega/insuficiencia-cardiaca_A.mp3"), mp3(1200, 4), "insuficiencia-cardiaca_A.mp3")];
  assert.deepEqual(notPlanned, { ok: false, error: "NOT_PLANNED" });
  // now the right ones (a refused file may be sent again)
  for (const q of started.queue) {
    const res = await send(q.seq, await bytesOf(q.path), path.basename(q.path));
    assert.deepEqual(res, { ok: true, lessonId: q.lessonId }, `upload of ${q.path}`);
  }
  assert.deepEqual(await send(bSeq, await bytesOf("entrega/bradiarritmias_A.mp3"), "bradiarritmias_A.mp3"), { ok: false, error: "NOT_PLANNED" }, "a stored file is not sent twice");

  const after3 = await fingerprint();
  assert.equal(after3.lessons, before.lessons, "no published audio changed: lessons identical");
  assert.equal(after3.pending, "3");
  assert.equal(after3.objects, "3");
  for (const k of ["items", "groups", "freeDeck", "pages", "attempts", "drafts", "history"] as const) assert.equal(after3[k], before[k], `${k} untouched by the upload`);
  const stored = await sql`select p.lesson_id::int lesson_id, p.storage_path, p.filename, p.size_bytes::int size, p.mime from lesson_audio_pending p order by p.lesson_id`;
  for (const s of stored) storagePaths.push(s.storage_path as string);
  assert.deepEqual(stored.map((s) => s.lesson_id).sort(), [brad.id, apend.id, hernia.id].sort());
  const items3 = (await sql`select items from content_import_pages where import_id = ${started.importId}`).flatMap((r) => r.items as { state: string; lesson_id: number; storage_path: string; sha256: string; change: string; previous_url: string }[]);
  assert.ok(items3.every((i) => i.state === "guardado" && i.change === "atualizada" && i.previous_url && i.storage_path));
  // the protected audio plays through a signed address, and is the file that was sent
  const url = await signedProtectedAudioUrl(storagePaths[0]);
  assert.ok(url);
  const played = new Uint8Array(await (await fetch(url as string)).arrayBuffer());
  const storedItem = items3.find((i) => i.storage_path === storagePaths[0])!;
  assert.equal(sha(played), storedItem.sha256, "the stored audio is exactly the file of the zip");
  assert.equal((await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/audio-rascunho/${storagePaths[0]}`)).ok, false, "the bucket is private");

  // ── 4. a second look at the same zip: what waits is not written over ──
  console.log("4. same zip again");
  const r4 = await A.analyzeAudioImport(input());
  assert.ok(r4.ok);
  assert.equal(r4.items.find((a) => a.seq === bSeq)!.status, "conferencia");
  assert.ok(r4.items.find((a) => a.seq === bSeq)!.issues.some((i) => i.issue.code === "PENDING_EXISTS"));
  assert.equal(r4.previousImports[0]?.id, started.importId, "the earlier import of this zip is reported");
  const sameZipBefore = (await sql`select count(*) n from content_imports where file_sha256 = ${ins.manifestSha}`)[0].n;
  const again = await A.startAudioImport(input(), [{ seq: bSeq, include: true }]);
  assert.ok(!again.ok && again.error === "NOTHING_SELECTED");
  assert.equal((await sql`select count(*) n from content_imports where file_sha256 = ${ins.manifestSha}`)[0].n, sameZipBefore, "a refused start opens no import");

  // ── 5. one stored audio is withdrawn; another is replaced behind the import's back ──
  console.log("5. discard one, replace another");
  const d = await A.discardAudioImportItem(started.importId, hernia.id);
  assert.deepEqual(d, { ok: true });
  assert.equal((await sql`select count(*) n from lesson_audio_pending where lesson_id = ${hernia.id}`)[0].n, "0");
  assert.equal((await sql`select count(*) n from storage.objects where bucket_id = 'audio-rascunho'`)[0].n, "2");
  assert.deepEqual(await A.discardAudioImportItem(started.importId, hernia.id), { ok: false, error: "NOT_STORED" });
  const apendPath = stored.find((s) => s.lesson_id === apend.id)!.storage_path as string;
  await sql`update lesson_audio_pending set storage_path = 'aula-0/outra-pessoa.mp3' where lesson_id = ${apend.id}`;
  const pubChanged = await A.publishAudioImport(started.importId, [apend.id]);
  assert.ok(pubChanged.ok && pubChanged.items[0].result === "PENDING_CHANGED");
  assert.deepEqual(publishCalls, [], "nothing published yet");
  assert.equal((await fingerprint()).lessons, before.lessons);

  // ── 6. publication of one (the CDN stand-in), the rest untouched ──
  console.log("6. publish one");
  const nothing = await A.publishAudioImport(started.importId, [hernia.id, 999999]);
  assert.ok(nothing.ok && nothing.items.every((i) => i.result === "NOT_STORED"));
  touched.set(brad.id, { audio_url: brad.audio_url, updated_at: brad.updated_at });
  const pub = await A.publishAudioImport(started.importId, [brad.id]);
  assert.ok(pub.ok);
  assert.equal(pub.items[0].result, "ok");
  assert.deepEqual(publishCalls, [brad.id]);
  const [nowBrad] = await sql`select audio_url from lessons where id = ${brad.id}`;
  assert.equal(nowBrad.audio_url, `https://teste-importacao.invalid/audiocards/${brad.id}.mp3`);
  const hist = await sql`select previous_url, new_url, source from lesson_audio_history where id > ${historyMax} and lesson_id = ${brad.id}`;
  assert.equal(hist.length, 1);
  assert.equal(hist[0].previous_url, brad.audio_url, "the previous address is in the history (so it can be restored)");
  assert.equal(hist[0].source, "audio_pendente");
  const [other] = await sql`select count(*) n from lessons where audio_url like '%teste-importacao.invalid%'`;
  assert.equal(other.n, "1", "only the published lesson changed");
  const row6 = (await sql`select status, items from content_import_pages where import_id = ${started.importId} order by page_id`).flatMap((r) => (r.items as { lesson_id: number; state: string; new_url: string; previous_url: string }[]).map((i) => ({ ...i, page: r.status })));
  const b6 = row6.find((i) => i.lesson_id === brad.id)!;
  assert.equal(b6.state, "publicado");
  assert.equal(b6.previous_url, brad.audio_url);
  assert.equal(b6.new_url, nowBrad.audio_url);
  const twice = await A.publishAudioImport(started.importId, [brad.id]);
  assert.ok(twice.ok && twice.items[0].result === "NOT_STORED", "publishing twice is refused");
  assert.deepEqual(publishCalls, [brad.id], "and the publication function ran once");

  // ── 7. cancel: what the import stored and nobody replaced goes; what was replaced stays; what is live is not touched ──
  console.log("7. cancel");
  const c = await A.cancelAudioImport(started.importId);
  assert.ok(c.ok);
  assert.deepEqual(c.ok && c.discarded, [], "nothing left to discard");
  assert.deepEqual(c.ok && c.kept, [apend.id], "the replaced pending audio is kept, never discarded");
  assert.equal((await sql`select count(*) n from lesson_audio_pending where lesson_id = ${apend.id}`)[0].n, "1");
  const [impAfter] = await sql`select status from content_imports where id = ${started.importId}`;
  assert.equal(impAfter.status, "cancelada");
  assert.deepEqual(await A.cancelAudioImport(started.importId), { ok: false, error: "IMPORT_CLOSED" });
  const states = (await sql`select items from content_import_pages where import_id = ${started.importId}`).flatMap((r) => r.items as { lesson_id: number; state: string }[]);
  assert.deepEqual(Object.fromEntries(states.map((i) => [i.lesson_id, i.state])), { [brad.id]: "publicado", [apend.id]: "mantido", [hernia.id]: "descartado" });
  const pageStatuses = (await sql`select status from content_import_pages where import_id = ${started.importId} order by page_id`).map((r) => r.status);
  assert.ok(pageStatuses.every((s) => s === "publicada" || s === "cancelada" || s === "rascunho"));

  // ── 7b. I7 revert of the import (works on a closed import), in TWO steps (Karina 2026-12-14): prepare, then confirm ──
  console.log("7b. revert the import's published audio: prepare, cancel, confirm");
  const importedUrl = nowBrad.audio_url as string;
  const liveOf = async () => (await sql`select audio_url from lessons where id = ${brad.id}`)[0].audio_url as string | null;
  const stateOf = async () =>
    (await sql`select items from content_import_pages where import_id = ${started.importId}`).flatMap((r) => r.items as { lesson_id: number; state: string }[]).find((i) => i.lesson_id === brad.id)!.state;
  await sql`update lessons set audio_url = 'https://teste-importacao.invalid/outro.mp3' where id = ${brad.id}`; // changed after the import
  const rvChanged = await A.prepareAudioImportRevert(started.importId);
  assert.ok(rvChanged.ok);
  assert.deepEqual(rvChanged.ok && rvChanged.items, [{ lessonId: brad.id, result: "CHANGED_AFTER" }], "an audio changed after the import is refused at preparation");
  assert.equal(await liveOf(), "https://teste-importacao.invalid/outro.mp3");
  await sql`update lessons set audio_url = ${importedUrl} where id = ${brad.id}`;
  const rv = await A.prepareAudioImportRevert(started.importId);
  assert.ok(rv.ok);
  assert.deepEqual(rv.ok && rv.items, [{ lessonId: brad.id, result: "ok", kind: "previous" }]);
  assert.equal(await liveOf(), importedUrl, "PREPARING changes nothing for the students: the AudioCard still plays the imported audio");
  assert.equal(await stateOf(), "reversao_pendente");
  const cn = await A.cancelAudioImportRevert(started.importId, [brad.id]);
  assert.deepEqual(cn.ok && cn.items, [{ lessonId: brad.id, result: "ok" }]);
  assert.equal(await liveOf(), importedUrl, "cancelling the preparation changes nothing either");
  assert.equal(await stateOf(), "publicado");
  const cfNotPrepared = await A.confirmAudioImportRevert(started.importId, [brad.id]);
  assert.deepEqual(cfNotPrepared.ok && cfNotPrepared.items, [{ lessonId: brad.id, result: "NOT_PREPARED" }]);
  assert.equal(await liveOf(), importedUrl, "confirming something that was not prepared changes nothing (NOT_PREPARED)");
  assert.equal((await A.prepareAudioImportRevert(started.importId)).ok, true);
  await sql`update lessons set audio_url = 'https://teste-importacao.invalid/outro.mp3' where id = ${brad.id}`; // changed after the preparation
  const cfChanged = await A.confirmAudioImportRevert(started.importId, [brad.id]);
  assert.deepEqual(cfChanged.ok && cfChanged.items, [{ lessonId: brad.id, result: "CHANGED_AFTER" }], "an audio changed after the preparation is refused at confirmation too");
  assert.equal(await liveOf(), "https://teste-importacao.invalid/outro.mp3");
  await sql`update lessons set audio_url = ${importedUrl} where id = ${brad.id}`;
  assert.equal((await A.prepareAudioImportRevert(started.importId)).ok, true);
  const cf = await A.confirmAudioImportRevert(started.importId, [brad.id]);
  assert.ok(cf.ok);
  assert.deepEqual(cf.ok && cf.items, [{ lessonId: brad.id, result: "ok", kind: "previous" }]);
  assert.equal(await liveOf(), brad.audio_url, "after the CONFIRMATION the AudioCard plays its earlier audio again");
  const rvHist = await sql`select previous_url, new_url, source from lesson_audio_history where id > ${historyMax} and lesson_id = ${brad.id} order by id`;
  assert.equal(rvHist.at(-1)!.source, "restauracao");
  assert.equal(rvHist.at(-1)!.previous_url, importedUrl, "the imported address stays in the history (the revert can be undone)");
  const rvItems = (await sql`select status, items from content_import_pages where import_id = ${started.importId}`).flatMap((r) => (r.items as { lesson_id: number; state: string }[]).map((i) => ({ ...i, page: r.status })));
  const rvB = rvItems.find((i) => i.lesson_id === brad.id)!;
  assert.equal(rvB.state, "revertido");
  assert.equal(rvB.page, "publicada", "the import's history still shows the page as published by it");
  const rvAgain = await A.prepareAudioImportRevert(started.importId);
  assert.deepEqual(rvAgain, { ok: true, items: [] }, "reverting twice changes nothing");
  const cfAgain = await A.confirmAudioImportRevert(started.importId, [brad.id]);
  assert.deepEqual(cfAgain.ok && cfAgain.items, [{ lessonId: brad.id, result: "NOT_PREPARED" }], "confirming twice changes nothing");
  assert.equal((await sql`select count(*) n from lesson_audio_pending where lesson_id = ${brad.id}`)[0].n, "0");

  // ── 8. a second import, cancelled whole ──
  console.log("8. second import, cancelled");
  const second = await A.startAudioImport(input(), [{ seq: seqOf("entrega/cirurgia-geral__apendicite-A.mp3"), include: true }]);
  assert.ok(!second.ok && second.error === "NOTHING_SELECTED", "the replaced pending audio of Apendicite blocks a new one");
  await sql`delete from lesson_audio_pending where lesson_id = ${apend.id}`; // put the stand-in's change back
  await removeProtectedAudio([apendPath]);
  const s2 = await A.startAudioImport(input(), [{ seq: hSeq, include: true, lessonId: hernia.id }, { seq: seqOf("entrega/cirurgia-geral__apendicite-A.mp3"), include: true }]);
  assert.ok(s2.ok);
  created.push({ importId: s2.importId });
  for (const q of s2.queue) {
    const body = new FormData();
    body.set("importId", String(s2.importId));
    body.set("seq", String(q.seq));
    body.set("file", new File([(await bytesOf(q.path)) as BlobPart], path.basename(q.path), { type: "audio/mpeg" }));
    assert.ok((await A.uploadAudioImportFile(body)).ok);
  }
  assert.equal((await sql`select count(*) n from lesson_audio_pending`)[0].n, "2");
  const fin = await A.finishAudioImport(s2.importId);
  assert.deepEqual(fin, { ok: true, stored: 2, failed: 0 });
  const c2 = await A.cancelAudioImport(s2.importId);
  assert.ok(c2.ok && c2.discarded.length === 2 && c2.kept.length === 0);
  assert.equal((await sql`select count(*) n from lesson_audio_pending`)[0].n, "0");
  assert.equal((await sql`select count(*) n from storage.objects where bucket_id = 'audio-rascunho'`)[0].n, "0", "the protected files are gone");
  const closedBody = new FormData();
  closedBody.set("importId", String(s2.importId));
  closedBody.set("seq", String(s2.queue[0].seq));
  closedBody.set("file", new File([(await bytesOf(s2.queue[0].path)) as BlobPart], "x.mp3", { type: "audio/mpeg" }));
  assert.deepEqual(await A.uploadAudioImportFile(closedBody), { ok: false, error: "IMPORT_CLOSED" }, "a cancelled import takes no more audio");
  console.log("all scenarios passed");
} finally {
  // ── put back what the stand-in publication changed, then compare everything with the start ──
  await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`; // no updated_at / audio_unavailable triggers while restoring
    for (const [id, was] of touched) await tx`update lessons set audio_url = ${was.audio_url}, updated_at = ${was.updated_at} where id = ${id}`;
    await tx`delete from lesson_audio_history where id > ${historyMax}`;
  });
  const left = await sql`select storage_path from lesson_audio_pending`;
  if (left.length) {
    await sql`delete from lesson_audio_pending`;
    await removeProtectedAudio(left.map((l) => l.storage_path as string));
  }
  const objs = await sql`select name from storage.objects where bucket_id = 'audio-rascunho'`;
  if (objs.length) await removeProtectedAudio(objs.map((o) => o.name as string));
}
const end = await fingerprint();
assert.deepEqual(end, before, "the copy is exactly as it was (published audio, text, groups, free deck, pages, attempts, drafts, pending audio, storage, history)");
console.log("state after: identical to the start", JSON.stringify(end));
console.log("import log rows kept as history:", created.map((c) => `#${c.importId}`).join(", "));
await sql.end();
