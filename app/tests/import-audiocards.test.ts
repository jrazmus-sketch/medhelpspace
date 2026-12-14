/**
 * audiocards (importação I5): the file names of Karina's deliveries, the zip reader (central directory, stored and
 * deflated entries, zip64, corrupt or encrypted entries), the analysis against the published AudioCards (topic ->
 * lesson, picks, pending audio, duplicates, identical audio) and the bilingual issue texts.
 * Zips are built here from synthetic bytes: no real audio in the repo.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { zipSync } from "fflate";
import { isOwnCdnUrl, PUBLIC_CDN_ORIGIN } from "@/lib/import/cdn-proprio";
import { crc32, listZip, readZipEntry, ZipReadError } from "@/lib/import/zip-leitor";
import { inspectAudioZip, sha256OfBytes, ZipEmptyError } from "@/lib/import/zip-audio";
import { ignoredReason, looksLikeMp3, manifestText, parseAudioName, slugOf, MAX_AUDIO_FILE_BYTES, type AudioFileInput } from "@/lib/import/audiocards";
import {
  AUDIO_ANALYSIS_ISSUES,
  analyzeAudioFiles,
  audioDistribution,
  audioSelectedByDefault,
  isAudioWritable,
  topicSimilarity,
  type AudioChoice,
  type AudioContext,
  type AudioLessonEntry,
} from "@/lib/import/analise-audiocards";

// ───────────────────────────── helpers ─────────────────────────────

const MP3 = (n = 64) => {
  const b = new Uint8Array(n);
  b[0] = 0xff;
  b[1] = 0xfb;
  b[2] = 0x90;
  for (let i = 4; i < n; i++) b[i] = (i * 7) & 0xff;
  return b;
};

const lesson = (id: number, topic: string, specialty: string, extra: Partial<AudioLessonEntry> = {}): AudioLessonEntry => ({
  lessonId: id,
  topic,
  slug: slugOf(topic),
  specialty,
  specialtySlug: slugOf(specialty),
  pageId: 100 + (id % 10),
  pageSlug: `${slugOf(specialty)}-audiocards`,
  pageTitle: `AudioCards ${specialty}`,
  audioUrl: `https://cdn.example/${slugOf(topic)}-A.mp3`,
  pending: null,
  ...extra,
});

const LESSONS: AudioLessonEntry[] = [
  lesson(1, "Bradiarritmias", "Cardiologia"),
  lesson(2, "Insuficiência Cardíaca", "Cardiologia"),
  lesson(3, "Choque", "Emergência"),
  lesson(4, "Choque", "Cirurgia Geral"), // the same topic in two specialties
  lesson(5, "Puerpério", "Obstetrícia"),
  lesson(6, "Hepatite A", "Infectologia"),
  lesson(7, "Hepatite", "Gastroenterologia"),
  lesson(8, "Pancreatite", "Cirurgia Geral", { audioUrl: null }), // no audio yet
  lesson(9, "Asma", "Pneumologia", { pending: { filename: "asma-nova.mp3", uploadedAt: "2026-12-12T10:00:00Z" } }),
];

let seq = 0;
const file = (path: string, over: Partial<AudioFileInput> = {}): AudioFileInput => ({
  seq: seq++,
  path,
  size: 1000,
  sha256: "a".repeat(64),
  mp3: true,
  readable: true,
  ...over,
});
const analyze = (files: AudioFileInput[], choices: AudioChoice[] = [], compare?: AudioContext["compare"]) =>
  analyzeAudioFiles(files, { lessons: LESSONS, compare }, new Map(choices.map((c) => [c.seq, c])));
const codes = (a: { issues: { issue: { code: string } }[] }) => a.issues.map((i) => i.issue.code);

// A hand-made zip, to be able to write what fflate does not (zip64, flags): stored entries only.
function buildZip(entries: { name: string; data: Uint8Array; flags?: number; method?: number }[], opts: { zip64?: boolean; comment?: string } = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const enc = new TextEncoder();
  const u16 = (v: number) => new Uint8Array([v & 0xff, (v >> 8) & 0xff]);
  const u32 = (v: number) => new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
  const u64 = (v: number) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
    return b;
  };
  const cat = (...xs: Uint8Array[]) => {
    const out = new Uint8Array(xs.reduce((n, x) => n + x.length, 0));
    let p = 0;
    for (const x of xs) {
      out.set(x, p);
      p += x.length;
    }
    return out;
  };
  for (const e of entries) {
    const name = enc.encode(e.name);
    const flags = e.flags ?? 0x800;
    const method = e.method ?? 0;
    const crc = crc32(e.data);
    const local = cat(u32(0x04034b50), u16(20), u16(flags), u16(method), u16(0), u16(0), u32(crc), u32(e.data.length), u32(e.data.length), u16(name.length), u16(0), name, e.data);
    const extra = opts.zip64 ? cat(u16(0x0001), u16(24), u64(e.data.length), u64(e.data.length), u64(offset)) : new Uint8Array(0);
    const big = opts.zip64 ? 0xffffffff : 0;
    central.push(
      cat(
        u32(0x02014b50), u16(45), u16(20), u16(flags), u16(method), u16(0), u16(0), u32(crc),
        u32(opts.zip64 ? big : e.data.length), u32(opts.zip64 ? big : e.data.length),
        u16(name.length), u16(extra.length), u16(0), u16(0), u16(0), u32(0), u32(opts.zip64 ? big : offset), name, extra,
      ),
    );
    parts.push(local);
    offset += local.length;
  }
  const cd = cat(...central);
  const comment = enc.encode(opts.comment ?? "");
  const tail: Uint8Array[] = [];
  if (opts.zip64) {
    const rec = cat(u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(entries.length), u64(entries.length), u64(cd.length), u64(offset));
    tail.push(rec, cat(u32(0x07064b50), u32(0), u64(offset + cd.length), u32(1)));
  }
  tail.push(cat(u32(0x06054b50), u16(0), u16(0), u16(opts.zip64 ? 0xffff : entries.length), u16(opts.zip64 ? 0xffff : entries.length), u32(opts.zip64 ? 0xffffffff : cd.length), u32(opts.zip64 ? 0xffffffff : offset), u16(comment.length), comment));
  return cat(...parts, cd, ...tail);
}

// ───────────────────────────── names ─────────────────────────────

describe("audiocards: file names", () => {
  it("the audio letter after _ or -, the specialty prefix and the folder", () => {
    assert.deepEqual(parseAudioName("bradiarritmias_A.mp3"), { base: "bradiarritmias_A.mp3", folder: null, extension: "mp3", prefix: null, letter: "A", topic: "bradiarritmias", slugs: ["bradiarritmias", "bradiarritmias-a"] });
    const p = parseAudioName("obstetricia__puerperio_A.mp3");
    assert.equal(p.prefix, "obstetricia");
    assert.equal(p.topic, "puerperio");
    const q = parseAudioName("clinica-medica/cardiologia/insuficiencia-cardiaca-A.mp3");
    assert.equal(q.folder, "cardiologia");
    assert.equal(q.slugs[0], "insuficiencia-cardiaca");
  });
  it("a topic that really ends in A is looked up as written too; an upper-case extension counts", () => {
    const p = parseAudioName("hepatite-A.MP3");
    assert.equal(p.extension, "mp3");
    assert.deepEqual(p.slugs, ["hepatite", "hepatite-a"]);
    assert.deepEqual(parseAudioName("choque.mp3").slugs, ["choque"]);
    assert.equal(parseAudioName("choque").extension, "");
    assert.equal(parseAudioName("nefrologia__disturbios.A.mp3").slugs[0], "disturbios"); // a typo seen in a real delivery
  });
  it("what the operating systems add to a zip is ignored but listed", () => {
    assert.equal(ignoredReason("cardiologia/"), "folder");
    assert.equal(ignoredReason("__MACOSX/cardiologia/._x_A.mp3"), "system");
    assert.equal(ignoredReason("pasta/.DS_Store"), "system");
    assert.equal(ignoredReason("Thumbs.db"), "system");
    assert.equal(ignoredReason("cardiologia/x_A.mp3"), null);
    assert.equal(ignoredReason("cardiologia/bradiarritmias_A.docx"), "not_mp3"); // the Word files that travel with the audio
    assert.equal(ignoredReason("notas.txt"), "not_mp3");
  });
  it("an MP3 is told by its ID3 tag or an MPEG frame, not by its name", () => {
    assert.equal(looksLikeMp3(Uint8Array.from([0x49, 0x44, 0x33, 3, 0])), true);
    assert.equal(looksLikeMp3(MP3()), true);
    assert.equal(looksLikeMp3(Uint8Array.from([0, 0, 0xff, 0xfb, 0x90])), true);
    assert.equal(looksLikeMp3(Uint8Array.from([0xff, 0xf1, 0x50, 0x80])), false); // AAC/ADTS
    assert.equal(looksLikeMp3(Uint8Array.from([0x50, 0x4b, 3, 4])), false); // a zip
    assert.equal(looksLikeMp3(new Uint8Array(0)), false);
  });
  it("the zip's fingerprint does not depend on the order of its entries", () => {
    const a = manifestText([{ name: "b.mp3", size: 2, crc32: 7 }, { name: "a.mp3", size: 1, crc32: 255 }]);
    const b = manifestText([{ name: "a.mp3", size: 1, crc32: 255 }, { name: "b.mp3", size: 2, crc32: 7 }]);
    assert.equal(a, b);
    assert.match(a, /^a\.mp3\t1\t000000ff\nb\.mp3\t2\t00000007$/);
  });
});

// ───────────────────────────── zip ─────────────────────────────

describe("audiocards: zip reader", () => {
  it("lists a zip made by a common tool (deflated and stored) and reads the entries back", async () => {
    const a = MP3(5000);
    const b = Uint8Array.from({ length: 3000 }, (_, i) => i & 0xff);
    const zip = zipSync({ "cardiologia/": [new Uint8Array(0), { level: 0 }], "cardiologia/bradiarritmias_A.mp3": [a, { level: 6 }], "choque_A.mp3": [b, { level: 0 }] });
    const blob = new Blob([zip as BlobPart]);
    const list = await listZip(blob);
    assert.deepEqual(list.map((e) => e.name).sort(), ["cardiologia/", "cardiologia/bradiarritmias_A.mp3", "choque_A.mp3"]);
    assert.equal(list.find((e) => e.name === "cardiologia/")!.isDirectory, true);
    const e1 = list.find((e) => e.name === "cardiologia/bradiarritmias_A.mp3")!;
    const e2 = list.find((e) => e.name === "choque_A.mp3")!;
    assert.equal(e1.size, 5000);
    assert.equal(e1.method, 8);
    assert.equal(e2.method, 0);
    assert.deepEqual(await readZipEntry(blob, e1), a);
    assert.deepEqual(await readZipEntry(blob, e2), b);
  });
  it("reads a hand-made zip with a comment and UTF-8 names, and a zip64 one", async () => {
    const data = MP3(300);
    const plain = new Blob([buildZip([{ name: "puerpério_A.mp3", data }], { comment: "feito à mão" }) as BlobPart]);
    const l1 = await listZip(plain);
    assert.equal(l1[0].name, "puerpério_A.mp3");
    assert.deepEqual(await readZipEntry(plain, l1[0]), data);
    const big = new Blob([buildZip([{ name: "a_A.mp3", data }, { name: "b_A.mp3", data: MP3(40) }], { zip64: true }) as BlobPart]);
    const l2 = await listZip(big);
    assert.deepEqual(l2.map((e) => [e.name, e.size]), [["a_A.mp3", 300], ["b_A.mp3", 40]]);
    assert.deepEqual(await readZipEntry(big, l2[1]), MP3(40));
  });
  it("refuses what is not a zip, a truncated one, a damaged entry, an encrypted entry and an unknown method", async () => {
    await assert.rejects(() => listZip(new Blob(["not a zip at all, just text"])), (e: unknown) => e instanceof ZipReadError && e.code === "NOT_A_ZIP");
    await assert.rejects(() => listZip(new Blob([new Uint8Array(5)])), (e: unknown) => e instanceof ZipReadError && e.code === "NOT_A_ZIP");
    const raw = buildZip([{ name: "a_A.mp3", data: MP3(200) }]);
    await assert.rejects(() => listZip(new Blob([raw.subarray(0, raw.length - 30) as BlobPart])), (e: unknown) => e instanceof ZipReadError);
    const damaged = raw.slice();
    damaged[60] ^= 0xff; // inside the stored data
    const blob = new Blob([damaged as BlobPart]);
    const [entry] = await listZip(blob);
    await assert.rejects(() => readZipEntry(blob, entry), (e: unknown) => e instanceof ZipReadError && e.code === "ENTRY_CORRUPT");
    const enc = await listZip(new Blob([buildZip([{ name: "a_A.mp3", data: MP3(50), flags: 0x801 }]) as BlobPart]));
    assert.equal(enc[0].encrypted, true);
    await assert.rejects(() => readZipEntry(new Blob([]), enc[0]), (e: unknown) => e instanceof ZipReadError && e.code === "ENTRY_ENCRYPTED");
    await assert.rejects(() => readZipEntry(new Blob([]), { ...enc[0], encrypted: false, method: 12 }), (e: unknown) => e instanceof ZipReadError && e.code === "ENTRY_METHOD");
  });
  it("the CRC-32 is the standard one", () => {
    assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  });
});

describe("audiocards: what the browser reads from the zip", () => {
  it("lists the audio entries, leaves out what the system adds, hashes and checks each one", async () => {
    const a = MP3(900);
    const fake = new TextEncoder().encode("this is not audio at all");
    const zip = zipSync({
      "entrega/": [new Uint8Array(0), { level: 0 }],
      "entrega/bradiarritmias_A.mp3": a,
      "entrega/choque_A.mp3": fake,
      "entrega/notas.txt": new TextEncoder().encode("oi"),
      "__MACOSX/entrega/._bradiarritmias_A.mp3": new Uint8Array(10),
      "entrega/.DS_Store": new Uint8Array(5),
    });
    const seen: string[] = [];
    const r = await inspectAudioZip(new Blob([zip as BlobPart]), (_d, _t, current) => seen.push(current));
    assert.deepEqual(r.files.map((f) => f.path).sort(), ["entrega/bradiarritmias_A.mp3", "entrega/choque_A.mp3"]);
    assert.deepEqual(r.ignored.map((g) => g.reason).sort(), ["folder", "not_mp3", "system", "system"]);
    const byPath = new Map(r.files.map((f) => [f.path, f]));
    assert.equal(byPath.get("entrega/bradiarritmias_A.mp3")!.sha256, await sha256OfBytes(a));
    assert.equal(byPath.get("entrega/bradiarritmias_A.mp3")!.mp3, true);
    assert.equal(byPath.get("entrega/choque_A.mp3")!.mp3, false); // named .mp3, but not audio
    assert.equal(seen.length, 2);
    assert.deepEqual(r.files.map((f) => f.seq), [0, 1]);
    assert.match(r.manifestSha, /^[0-9a-f]{64}$/);
    // the same content in another order has the same fingerprint
    const again = await inspectAudioZip(new Blob([zipSync({ "entrega/notas.txt": new TextEncoder().encode("oi"), "entrega/choque_A.mp3": fake, "entrega/bradiarritmias_A.mp3": a }) as BlobPart]));
    assert.equal(again.manifestSha, r.manifestSha);
  });
  it("a zip with no audio entry says so; a damaged entry is unreadable but does not stop the others", async () => {
    await assert.rejects(() => inspectAudioZip(new Blob([zipSync({ "__MACOSX/x": new Uint8Array(3) }) as BlobPart])), (e: unknown) => e instanceof ZipEmptyError);
    await assert.rejects(() => inspectAudioZip(new Blob([zipSync({ "a.docx": new Uint8Array(3), "b.wav": new Uint8Array(3) }) as BlobPart])), (e: unknown) => e instanceof ZipEmptyError, "no MP3 at all");
    const raw = buildZip([{ name: "a_A.mp3", data: MP3(200) }, { name: "b_A.mp3", data: MP3(200) }]);
    const damaged = raw.slice();
    damaged[60] ^= 0xff; // inside the first entry's data
    const r = await inspectAudioZip(new Blob([damaged as BlobPart]));
    assert.deepEqual(r.files.map((f) => f.readable), [false, true]);
  });
});

// ───────────────────────────── analysis ─────────────────────────────

describe("audiocards: analysis", () => {
  it("a topic found by its name is 'alterado' (audio exists) or 'novo' (none yet); nothing else is created", () => {
    const [a, b] = analyze([file("bradiarritmias_A.mp3"), file("pancreatite-A.mp3")]);
    assert.equal(a.status, "alterado");
    assert.equal(a.lesson?.lessonId, 1);
    assert.equal(a.lesson?.pageSlug, "cardiologia-audiocards");
    assert.equal(b.status, "novo");
    assert.ok(isAudioWritable(a) && isAudioWritable(b));
    assert.ok(audioSelectedByDefault(a));
  });
  it("accents, case and separators do not matter; the specialty prefix narrows", () => {
    const [a, b] = analyze([file("Insuficiencia_Cardiaca_A.MP3"), file("obstetricia__puerperio_A.mp3")]);
    assert.equal(a.lesson?.lessonId, 2);
    assert.equal(b.lesson?.lessonId, 5);
  });
  it("a topic in two specialties needs a pick, unless the prefix or the folder says which", () => {
    const [none, pre, folder, mismatch] = analyze([
      file("choque_A.mp3"),
      file("cirurgia-geral__choque_A.mp3"),
      file("emergencia/choque_A.mp3"),
      file("cardiologia__choque_A.mp3"),
    ]);
    assert.equal(none.status, "conferencia");
    assert.equal(none.needs, "lesson");
    assert.deepEqual(none.candidates.map((c) => c.lessonId).sort(), [3, 4]);
    assert.ok(codes(none).includes("AMBIGUOUS_TOPIC"));
    assert.equal(pre.lesson?.lessonId, 4);
    assert.equal(pre.status, "alterado");
    assert.equal(folder.lesson?.lessonId, 3);
    assert.ok(codes(folder).includes("FOLDER_USED"));
    assert.equal(mismatch.status, "conferencia"); // Cardiologia has no "Choque": never guessed
    assert.ok(codes(mismatch).includes("SPECIALTY_MISMATCH"));
    assert.equal(isAudioWritable(mismatch), false);
  });
  it("a prefix that is not a specialty is reported, and the topic still decides", () => {
    const [a] = analyze([file("cirugia-geral__pancreatite-A.mp3")]);
    assert.equal(a.lesson?.lessonId, 8);
    assert.ok(codes(a).includes("SPECIALTY_PREFIX_UNKNOWN"));
  });
  it("a topic that really ends in A and the same name without it are both offered", () => {
    const [a] = analyze([file("hepatite-A.mp3")]);
    assert.equal(a.status, "conferencia");
    assert.deepEqual(a.candidates.map((c) => c.lessonId).sort(), [6, 7]);
  });
  it("an unknown topic offers the closest AudioCards and is never created", () => {
    const [a] = analyze([file("insuficiencia-cardiaca-congestiva_A.mp3"), file("zzz_A.mp3")]);
    assert.equal(a.status, "conferencia");
    assert.equal(a.needs, "lesson");
    assert.equal(a.candidates[0].lessonId, 2);
    assert.ok(codes(a).includes("TOPIC_NOT_FOUND"));
    assert.equal(isAudioWritable(a), false);
  });
  it("the admin's pick resolves a file; an id that does not exist is ignored", () => {
    const f = [file("zzz_A.mp3"), file("yyy_A.mp3")];
    const [a, b] = analyze(f, [{ seq: f[0].seq, include: true, lessonId: 1 }, { seq: f[1].seq, include: true, lessonId: 999 }]);
    assert.equal(a.status, "alterado");
    assert.equal(a.lesson?.lessonId, 1);
    assert.ok(codes(a).includes("CHOSEN_LESSON"));
    assert.equal(b.status, "conferencia");
  });
  it("an AudioCard that already has a new audio waiting is not written over", () => {
    const [a] = analyze([file("asma_A.mp3")]);
    assert.equal(a.status, "conferencia");
    assert.ok(codes(a).includes("PENDING_EXISTS"));
    assert.equal(a.pending?.filename, "asma-nova.mp3");
    assert.equal(isAudioWritable(a), false);
  });
  it("two files for one AudioCard are both an error", () => {
    const [a, b] = analyze([file("bradiarritmias_A.mp3"), file("cardiologia__bradiarritmias-A.mp3")]);
    assert.equal(a.status, "erro");
    assert.equal(b.status, "erro");
    assert.ok(codes(a).includes("DUPLICATE_IN_FILE"));
  });
  it("a MedVoice recording (..._M.mp3) is never taken for an AudioCard", () => {
    const [a, b] = analyze([file("bradiarritmias_M.mp3"), file("cardiologia/bradiarritmias_A.mp3")]);
    assert.equal(a.status, "erro");
    assert.deepEqual(codes(a), ["WRONG_AUDIO_KIND"]);
    assert.equal(b.status, "alterado");
    assert.equal(parseAudioName("choque_M.mp3").letter, "M");
    assert.equal(parseAudioName("choque_A.mp3").letter, "A");
    assert.equal(parseAudioName("choque.mp3").letter, null);
  });
  it("what is not an MP3, is empty, too large, unreadable or has no topic is an error that names the file", () => {
    const r = analyze([
      file("notas.txt"),
      file("bradiarritmias_A.mp3", { mp3: false }),
      file("choque_A.mp3", { size: 0 }),
      file("asma_A.mp3", { size: MAX_AUDIO_FILE_BYTES + 1 }),
      file("pancreatite_A.mp3", { readable: false, sha256: null }),
      file("_A.mp3"),
    ]);
    assert.deepEqual(r.map((x) => x.status), ["erro", "erro", "erro", "erro", "erro", "erro"]);
    assert.deepEqual(r.map((x) => codes(x)[0]), ["NOT_MP3_EXTENSION", "NOT_MP3_CONTENT", "EMPTY_FILE", "TOO_LARGE", "UNREADABLE", "TOPIC_EMPTY"]);
    assert.ok(r.every((x) => !isAudioWritable(x)));
  });
  it("an audio identical to the published one is 'sem alterações' and writes nothing; an unchecked one is flagged", () => {
    const f = [file("bradiarritmias_A.mp3"), file("insuficiencia-cardiaca_A.mp3"), file("pancreatite_A.mp3")];
    const compare: AudioContext["compare"] = new Map([[1, "same"], [2, "unknown"], [8, "same"]]);
    const [a, b, c] = analyze(f, [], compare);
    assert.equal(a.status, "sem_alteracoes");
    assert.equal(isAudioWritable(a), false);
    assert.equal(audioSelectedByDefault(a), false);
    assert.equal(b.status, "alterado");
    assert.ok(codes(b).includes("COMPARE_UNAVAILABLE"));
    assert.equal(c.status, "novo"); // no published audio: nothing to be identical to
  });
  it("lessons the zip does not mention are not in the result at all (absence is never deletion)", () => {
    const r = analyze([file("bradiarritmias_A.mp3")]);
    assert.equal(r.length, 1);
    const rows = audioDistribution(r);
    assert.deepEqual(rows.map((x) => x.specialty), ["Cardiologia"]);
    assert.equal(rows[0].counts.alterado, 1);
  });
  it("similarity is about the words of the topic", () => {
    assert.equal(topicSimilarity("Insuficiência Cardíaca", "insuficiencia cardiaca"), 1);
    assert.ok(topicSimilarity("Choque", "Choque Séptico") > 0.5);
    assert.equal(topicSimilarity("", "x"), 0);
    assert.equal(topicSimilarity("hernias", "Hérnia"), 1); // plural and accent
    assert.equal(topicSimilarity("pancreatites", "Pancreatite"), 1);
    assert.ok(topicSimilarity("trauma", "Trauma Atendimento Inicial") >= 0.6);
    assert.ok(topicSimilarity("sepse", "Choque") < 0.4);
  });
});

// ───────────────────────────── texts ─────────────────────────────

describe("audiocards: texts in both languages", () => {
  const load = (f: string) => JSON.parse(readFileSync(new URL(`../src/locales/admin/${f}.json`, import.meta.url), "utf8")).importacao.audiocards as Record<string, Record<string, unknown>>;
  const pt = load("pt-BR");
  const en = load("en");
  const flat = (o: unknown, p = ""): Record<string, string> =>
    typeof o === "string" ? { [p]: o } : Object.entries(o as Record<string, unknown>).reduce((acc, [k, v]) => ({ ...acc, ...flat(v, p ? `${p}.${k}` : k) }), {});
  const ph = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort().join(",");

  it("every issue code has a text in both languages, with the same placeholders", () => {
    for (const code of Object.keys(AUDIO_ANALYSIS_ISSUES)) {
      assert.equal(typeof pt.issues[code], "string", `pt-BR issue ${code}`);
      assert.equal(typeof en.issues[code], "string", `en issue ${code}`);
      assert.equal(ph(pt.issues[code] as string), ph(en.issues[code] as string), `placeholders of ${code}`);
    }
  });
  it("both languages have the same keys and the same placeholders everywhere", () => {
    const a = flat(pt);
    const b = flat(en);
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort());
    for (const k of Object.keys(a)) assert.equal(ph(a[k]), ph(b[k]), k);
  });
});

describe("the site's own CDN (published audio is compared with the document's byte for byte)", () => {
  const STAND_IN = "https://test-zone.example.net/";
  it("accepts the public zone even when BUNNY_CDN_BASE points at the test environment's stand-in zone", () => {
    assert.equal(isOwnCdnUrl(`${PUBLIC_CDN_ORIGIN}/AudioCards-Audio/v2/pediatria/asma-A.mp3`, STAND_IN), true);
    assert.equal(isOwnCdnUrl(`${PUBLIC_CDN_ORIGIN}/a.mp3`, undefined), true);
  });
  it("accepts the configured zone, and nothing else", () => {
    assert.equal(isOwnCdnUrl("https://test-zone.example.net/x/y.mp3", STAND_IN), true);
    assert.equal(isOwnCdnUrl("https://test-zone.example.net/x/y.mp3", undefined), false);
    assert.equal(isOwnCdnUrl("https://evil.example.com/x.mp3", STAND_IN), false);
    assert.equal(isOwnCdnUrl("https://medhelpspace.b-cdn.net.evil.com/x.mp3", STAND_IN), false);
    assert.equal(isOwnCdnUrl("ftp://medhelpspace.b-cdn.net/x.mp3", STAND_IN), false);
    assert.equal(isOwnCdnUrl("not a url", STAND_IN), false);
  });
  it("the import's helper uses it", () => {
    const s = readFileSync(new URL("../src/lib/import/server-comum.ts", import.meta.url), "utf8");
    assert.match(s, /export function isOwnCdn\(url: string\): boolean \{\s+return isOwnCdnUrl\(url\);/);
  });
});
