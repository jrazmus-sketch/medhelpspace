/**
 * Lesson import (I2 + I3): what the first tests did not reach — the rich Word reader (continued lists, drawn rules),
 * the MedVoice scripts of the earlier deliveries, the .zip reader, the checks of what the browser sends, the audio
 * and picture rules of the analysis, the templates' download names and the shipped files.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import { readDocx } from "@/lib/import/docx-reader";
import { blocksToHtml, parseHtml, type Block } from "@/lib/import/licoes/modelo";
import { parseLessonsDocument, titleFromFileName } from "@/lib/import/licoes/word-licoes";
import { extractZipEntry, readLessonsFile, sha256Hex } from "@/lib/import/licoes/arquivo-licoes";
import { analyzeFile, type AnalysisInput, type RegLesson, type RegPage, type Registry } from "@/lib/import/licoes/analise-licoes";
import { sanitizeLessonFile } from "@/lib/import/licoes/sanear";
import { LESSON_RESOURCES, LESSON_TEMPLATE_VERSION, type LessonResource } from "@/lib/import/licoes/recursos";
import { allLessonTemplateFiles, lessonTemplateFile, lessonTemplateName, LESSON_TEMPLATE_KINDS } from "@/lib/import/licoes/modelos-arquivos";
import type { LessonFileInput, ParsedLesson } from "@/lib/import/licoes/tipos";
import type { TopicRow } from "@/lib/import/analise-questoes";
import { br, li, makeLessonDocx, p, r } from "./helpers/docx-licoes";

const HEAD = (resource = "Resumos") => p("Chamada", `Modelo MHS-LI · versão 1 · ${resource}`);
const read = (body: string) => readDocx(makeLessonDocx(body), { rich: true });
const html = (l: ParsedLesson) => blocksToHtml(l.blocks);

/** The same .docx with other numbering definitions (the helper's own has no start values). */
function withNumbering(docx: Uint8Array, numberingXml: string): Uint8Array {
  const parts = unzipSync(docx);
  parts["word/numbering.xml"] = strToU8(numberingXml);
  return zipSync(parts);
}

describe("rich Word reader", () => {
  it("a list that continues after a paragraph keeps counting; a list that starts at 3 says so", async () => {
    const body = HEAD() + p("Heading1", "Lição") + li(true, 0, "a") + li(true, 0, "b") + p(null, "entre") + li(true, 0, "c");
    const parsed = parseLessonsDocument(await read(body), "resumos");
    assert.equal(html(parsed.lessons[0]), `<ol><li>a</li><li>b</li></ol><p>entre</p><ol start="3"><li>c</li></ol>`);

    const lvl = `<w:lvl w:ilvl="0"><w:start w:val="5"/><w:numFmt w:val="decimal"/></w:lvl>`;
    const numbering = `<?xml version="1.0"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="2">${lvl}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num></w:numbering>`;
    const doc = await readDocx(withNumbering(makeLessonDocx(HEAD() + p("Heading1", "Lição") + li(true, 0, "x") + li(true, 0, "y")), numbering), { rich: true });
    assert.equal(html(parseLessonsDocument(doc, "resumos").lessons[0]), `<ol start="5"><li>x</li><li>y</li></ol>`);
  });

  it("a rule drawn in Word (---) is a separator, not an unsupported object", async () => {
    const rule = `<w:p><w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><v:rect style="width:0;height:1.5pt" o:hralign="center" o:hrstd="t" o:hr="t" fillcolor="#a0a0a0" stroked="f"/></w:pict></w:r></w:p>`;
    const parsed = parseLessonsDocument(await read(HEAD("Revalida Up") + p("Heading1", "DPOC") + p(null, "antes") + rule + p(null, "depois")), "revalida_up");
    const l = parsed.lessons[0];
    assert.ok(l.blocks.some((b) => b.k === "hr"));
    assert.ok(!l.issues.some((i) => i.code === "UNSUPPORTED_OBJECT"), JSON.stringify(l.issues));
  });
});

describe("MedVoice scripts of the earlier deliveries", () => {
  const header = p(null, r("MedVoice – A Clínica Fala", { b: true })) + p(null, "MedHelpSpace Revalida") + p(null, r("Bloco 1 – Introdução", { b: true })) + p(null, "fala");
  const HTML = `<p><strong>MedVoice – A Clínica Fala</strong><br /><em>MedHelpSpace Revalida</em></p><p><span class="prose-brand-color"><strong>Bloco 1 – Introdução</strong></span></p><p>fala</p>`;

  it("the title is the file's name; the script's own header stays in the body", async () => {
    assert.equal(titleFromFileName("avc-isquemico-medvoice.md.docx"), "avc isquemico");
    assert.equal(titleFromFileName("Meningites_M.docx"), "Meningites M");
    assert.equal(titleFromFileName(null), null);
    const parsed = parseLessonsDocument(await read(header), "medvoice", { sourceDoc: "avc-isquemico-medvoice.md.docx" });
    const l = parsed.lessons[0];
    assert.equal(parsed.legacy, true);
    assert.equal(l.title, "avc isquemico");
    assert.ok(l.issues.some((i) => i.code === "TITLE_FROM_FILE_NAME"));
    assert.equal(html(l), HTML);
  });

  it("a header typed in ONE paragraph with a line break takes the same form", async () => {
    const one = p(null, r("MedVoice – A Clínica Fala", { b: true }) + br() + r("MedHelpSpace Revalida")) + p(null, r("Bloco 1 – Introdução", { b: true })) + p(null, "fala");
    const l = parseLessonsDocument(await read(one), "medvoice", { sourceDoc: "x-medvoice.docx" }).lessons[0];
    assert.equal(html(l), HTML);
  });

  it("a script whose header is typed in Heading 1 still takes its title from the file name", async () => {
    const h1 = p("Heading1", r("MedVoice – A Clínica Fala", { b: true }) + br() + r("MedHelpSpace Revalida")) + p("Heading2", "Bloco 1 – Introdução") + p(null, "fala");
    const parsed = parseLessonsDocument(await read(h1), "medvoice", { sourceDoc: "pneumonia-medvoice.md.docx" });
    assert.equal(parsed.lessons.length, 1);
    const l = parsed.lessons[0];
    assert.equal(l.title, "pneumonia");
    assert.ok(l.issues.some((i) => i.code === "TITLE_FROM_FILE_NAME"));
    assert.ok(!l.issues.some((i) => i.code === "TITLE_CHANGED"));
    assert.equal(l.blocks[0].k, "p"); // the header is body text, the first block of the lesson
    assert.equal(html(l), HTML); // and the block title typed in Heading 2 is the site's bold brand-colour paragraph
    // a real title in Heading 1 (the template) is still a title
    const real = parseLessonsDocument(await read(HEAD("MedVoice") + p("Heading1", "Pneumonia") + p(null, "fala")), "medvoice", { sourceDoc: "pneumonia-medvoice.md.docx" });
    assert.equal(real.lessons[0].title, "Pneumonia");
  });

  it("with the template's title the file name is not used", async () => {
    const parsed = parseLessonsDocument(await read(HEAD("MedVoice") + p("Heading1", "AVC Isquêmico") + p(null, "fala")), "medvoice", { sourceDoc: "outro.docx" });
    assert.equal(parsed.lessons[0].title, "AVC Isquêmico");
    assert.ok(!parsed.lessons[0].issues.some((i) => i.code === "TITLE_FROM_FILE_NAME"));
  });
});

describe(".zip of a MedVoice delivery", () => {
  const sc = (title: string, audio?: string) => HEAD("MedVoice") + p("Heading1", title) + (audio ? p("Categoria", `Áudio: ${audio}`) : "") + p(null, "fala de " + title);
  const mp3 = (n: number) => Uint8Array.from({ length: 64 + n }, (_, i) => (i * 7 + n) & 255);
  const zip = (entries: Record<string, Uint8Array>) => zipSync(entries, { level: 0 });

  it("reads the Word files and the audios, and pairs a one-lesson script with the audio of its name", async () => {
    const bytes = zip({
      "pasta/avc-isquemico-medvoice.md.docx": makeLessonDocx(sc("AVC Isquêmico")),
      "pasta/avc-isquemico_M.mp3": mp3(1),
      "pasta/dois.docx": makeLessonDocx(sc("Um", "um_M.mp3") + sc("Dois", "dois_M.mp3")),
      "pasta/um_M.mp3": mp3(2),
      "pasta/dois_M.mp3": mp3(3),
      "__MACOSX/pasta/._avc-isquemico_M.mp3": mp3(4),
    });
    const res = await readLessonsFile("medvoice", "lote", "entrega.zip", bytes);
    assert.ok(res.ok);
    if (!res.ok) return;
    assert.equal(res.input.lessons.length, 3);
    assert.deepEqual(res.input.audios.map((a) => a.name).sort(), ["avc-isquemico_M.mp3", "dois_M.mp3", "um_M.mp3"]);
    assert.equal(res.input.lessons[0].audioFile, "avc-isquemico_M.mp3");
    assert.equal(res.input.lessons[1].audioFile, "um_M.mp3");
    assert.deepEqual(res.input.lessons.map((l) => l.seq), [1, 2, 3]);
    const a = res.input.audios.find((x) => x.name === "um_M.mp3")!;
    assert.equal(a.sha256, await sha256Hex(mp3(2)));
    assert.equal(a.size, mp3(2).length);
    assert.deepEqual(extractZipEntry(res.zip!.bytes, "pasta/um_M.mp3"), mp3(2));
    assert.ok(!res.zip!.audioNames.some((n) => n.startsWith("__MACOSX")));
  });

  it("refuses an empty zip, a zip with no Word file, and a zip for any other resource", async () => {
    const empty = await readLessonsFile("medvoice", "lote", "x.zip", zip({ "__MACOSX/a": mp3(1) }));
    assert.deepEqual(empty, { ok: false, error: "ZIP_EMPTY" });
    const noDocx = await readLessonsFile("medvoice", "lote", "x.zip", zip({ "a.mp3": mp3(1) }));
    assert.deepEqual(noDocx, { ok: false, error: "ZIP_NO_DOCX" });
    const other = await readLessonsFile("resumos", "lote", "x.zip", zip({ "a.docx": makeLessonDocx(sc("A")) }));
    assert.deepEqual(other, { ok: false, error: "ZIP_NOT_ALLOWED" });
  });

  it("a Word file sent alone is read with its own name for a legacy script", async () => {
    const res = await readLessonsFile("medvoice", "individual", "hemorragia-medvoice.md.docx", makeLessonDocx(p(null, r("MedVoice – A Clínica Fala", { b: true })) + p(null, "MedHelpSpace Revalida") + p(null, "fala")));
    assert.ok(res.ok);
    if (res.ok) {
      assert.equal(res.input.lessons[0].title, "hemorragia");
      assert.equal(res.zip, null);
      assert.equal(res.input.audios.length, 0);
    }
  });
});

describe("what the browser sends: link targets and the block limit", () => {
  const file = (lessons: unknown[]): LessonFileInput =>
    ({ resource: "resumos", mode: "lote", fileName: "a.docx", fileSha256: "a".repeat(64), fileSize: 10, templateVersion: 1, lessons, fileIssues: [], ignored: [], audios: [], images: [] }) as unknown as LessonFileInput;
  const lesson = (seq: number, blocks: unknown[]) => ({ seq, title: `L${seq}`, classification: null, pageName: null, slug: null, audioFile: null, blocks, issues: [], sourceDoc: null });
  const link = (href: string) => [{ k: "p", c: [{ t: "x", m: { href } }] }];

  it("accepts web, mail and site-relative links (also with spaces); refuses every other scheme and //host", () => {
    for (const ok of ["https://example.org/a?b=1", "http://example.org", "mailto:a@b.com", "cardiologia-formula", "Neurologia Memorecards", "/revalida/x", "#topo"]) {
      assert.ok(sanitizeLessonFile(file([lesson(1, link(ok))])), ok);
    }
    for (const bad of ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "vbscript:x", "//evil.example/x", "https://a b.example", "ftp://x", "x\"onclick=\"y"]) {
      assert.equal(sanitizeLessonFile(file([lesson(1, link(bad))])), null, bad);
    }
  });

  it("the 4000-block limit is per lesson, so a long batch is not refused for its size", () => {
    const blocks = Array.from({ length: 3000 }, () => ({ k: "p", c: [{ t: "a" }] }));
    const ok = sanitizeLessonFile(file([lesson(1, blocks), lesson(2, blocks), lesson(3, blocks)]));
    assert.ok(ok && ok !== "TOO_MANY");
    assert.equal(sanitizeLessonFile(file([lesson(1, Array.from({ length: 4001 }, () => ({ k: "p", c: [{ t: "a" }] })))])), null);
  });
});

// ───────────────────────────── analysis rules ─────────────────────────────

let nextId = 5000;
const lessonRow = (title: string, bodyHtml: string, audioUrl: string | null = null): RegLesson => ({ id: nextId++, title, bodyHtml, audioUrl, position: 1 });
const pageRow = (over: Partial<RegPage> & { title: string; lessons: RegLesson[] }): RegPage => ({
  id: nextId++,
  slug: over.title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  status: "publish",
  type: "plain-content",
  eligible: true,
  hasDraft: false,
  in60d: false,
  specialty: "Neurologia",
  area: "Clínica Médica",
  lessonsLoaded: true,
  ...over,
});
const topicRow = (id: number, name: string): TopicRow => ({ id, name, specialty: "Neurologia", area: "Clínica Médica", sourcePageId: null });
const parsedLesson = (over: Partial<ParsedLesson> & { title: string; blocks: Block[] }): ParsedLesson => ({ seq: 1, classification: null, pageName: null, slug: null, audioFile: null, issues: [], sourceDoc: null, ...over });
function run(resource: LessonResource, registry: Registry, lessons: ParsedLesson[], extra: Partial<AnalysisInput> = {}, audios: LessonFileInput["audios"] = [], images: LessonFileInput["images"] = []) {
  const f: LessonFileInput = { resource, mode: "lote", fileName: "x.docx", fileSha256: "0".repeat(64), fileSize: 1, templateVersion: 1, lessons, fileIssues: [], ignored: [], audios, images };
  return analyzeFile({ file: f, registry, choices: new Map(), docImages: new Map(), publishedImages: new Map(), audioSame: new Map(), ...extra });
}
const same = (h: string) => parseHtml(h).blocks;

describe("identification with a shared page title", () => {
  const a = pageRow({ title: "Meningites Resumos", slug: "meningites-resumos", lessons: [lessonRow("Meningites Resumos", "<p>a</p>")] });
  const b = pageRow({ title: "Meningites Resumos", slug: "meningites-resumos-rascunho", status: "draft", lessons: [lessonRow("Meningites Resumos", "<p>b</p>")] });
  const reg: Registry = { pages: [a, b], topics: [], links: new Map() };

  it("a title two pages share is ambiguous; a slug that names one of them settles it", () => {
    const [amb] = run("resumos", reg, [parsedLesson({ title: "Meningites Resumos", pageName: "Meningites Resumos", blocks: same("<p>a</p>") })]);
    assert.equal(amb.status, "conferencia");
    assert.equal(amb.candidates.length, 2);
    const [ok] = run("resumos", reg, [parsedLesson({ title: "Meningites Resumos", pageName: "Meningites Resumos", slug: "meningites-resumos", blocks: same("<p>a</p>") })]);
    assert.equal(ok.page?.id, a.id);
    assert.equal(ok.matchedBy, "slug");
    assert.equal(ok.status, "sem_alteracoes");
  });

  it("two hints that name DIFFERENT pages are still a conflict", () => {
    const x = pageRow({ title: "Asma Resumos", lessons: [lessonRow("Asma Resumos", "<p>x</p>")] });
    const y = pageRow({ title: "DPOC Resumos", lessons: [lessonRow("DPOC Resumos", "<p>y</p>")] });
    const [it] = run("resumos", { pages: [x, y], topics: [], links: new Map() }, [parsedLesson({ title: "Asma Resumos", pageName: "Asma Resumos", slug: y.slug, blocks: same("<p>x</p>") })]);
    assert.equal(it.status, "conferencia");
    assert.equal(it.candidates.length, 2);
  });
});

describe("MedVoice audio rules", () => {
  const published = lessonRow("AVC Isquêmico", "<p>fala</p>", "https://cdn.example/MedVoice-Audio/v2/neurologia/avc-isquemico-m.mp3");
  const mv = pageRow({ title: "Neurologia MedVoice", type: "text-lesson", lessons: [published, lessonRow("Outra", "<p>o</p>", "https://cdn.example/outra-m.mp3")] });
  const reg: Registry = { pages: [mv], topics: [topicRow(1, "AVC Isquêmico")], links: new Map() };
  const base = { title: "AVC Isquêmico", classification: { line: "Clínica Médica · Neurologia · AVC Isquêmico", area: "Clínica Médica", specialty: "Neurologia", topic: "AVC Isquêmico" }, blocks: same("<p>fala</p>") };

  it("a Word file sent alone that names the lesson's own published audio keeps the published audio (a notice, not an error)", () => {
    const [it] = run("medvoice", reg, [parsedLesson({ ...base, audioFile: "avc-isquemico_M.mp3" })], {}, []);
    assert.ok(it.issues.some((i) => i.code === "AUDIO_NOT_IN_FILE"));
    assert.ok(!it.issues.some((i) => i.code === "AUDIO_MISSING_FILE"));
    assert.equal(it.status, "sem_alteracoes");
    assert.equal(it.audio.state, "none");
  });

  it("an audio that could not be compared is reported and treated as changed", () => {
    const sha = "f".repeat(64);
    const [it] = run("medvoice", reg, [parsedLesson({ ...base, audioFile: "avc-isquemico_M.mp3" })], {}, [{ name: "avc-isquemico_M.mp3", size: 10, sha256: sha }]);
    assert.equal(it.audio.state, "unchecked");
    assert.ok(it.issues.some((i) => i.code === "AUDIO_UNCHECKED"));
    assert.equal(it.audioChanged, true);
    assert.equal(it._write!.audioFile, "avc-isquemico_M.mp3");
  });

  it("an audio that is not an .mp3 blocks the lesson", () => {
    const [it] = run("medvoice", reg, [parsedLesson({ ...base, audioFile: "avc-isquemico_M.wav" })], {}, [{ name: "avc-isquemico_M.wav", size: 10, sha256: "e".repeat(64) }]);
    assert.ok(it.issues.some((i) => i.code === "AUDIO_NOT_MP3"));
    assert.equal(it.writable, false);
  });

  it("a legacy script (title from the file name) never changes the published title and never creates a lesson", () => {
    const withName = parsedLesson({ ...base, title: "avc isquemico", audioFile: "avc-isquemico_M.mp3", issues: [{ code: "TITLE_FROM_FILE_NAME" }] });
    const [it] = run("medvoice", reg, [withName], { audioSame: new Map([[`${published.id}:${"a".repeat(64)}`, true]]) }, [{ name: "avc-isquemico_M.mp3", size: 10, sha256: "a".repeat(64) }]);
    assert.equal(it.titleChanged, false);
    assert.equal(it.status, "sem_alteracoes");
    const [fresh] = run("medvoice", reg, [parsedLesson({ title: "neurite optica", classification: { line: "Clínica Médica · Neurologia · Neurite Óptica", area: "Clínica Médica", specialty: "Neurologia", topic: "Neurite Óptica" }, audioFile: "n_M.mp3", blocks: same("<p>x</p>"), issues: [{ code: "TITLE_FROM_FILE_NAME" }] })], {}, [{ name: "n_M.mp3", size: 10, sha256: "b".repeat(64) }]);
    assert.ok(fresh.issues.some((i) => i.code === "TITLE_NEEDED"));
    assert.equal(fresh.writable, false);
  });
});

describe("pictures", () => {
  const p1 = pageRow({ title: "Taqui Resumos", lessons: [lessonRow("Taqui Resumos", "<p>a</p>")] });
  const reg: Registry = { pages: [p1], topics: [topicRow(4, "Taqui")], links: new Map([[4, [{ pageId: p1.id, lessonId: null }]]]) };
  it("a figure over the accepted size is named and blocks the lesson", () => {
    const sha = "9".repeat(64);
    const [it] = run(
      "resumos",
      reg,
      [parsedLesson({ title: "Taqui Resumos", classification: { line: "Taqui", area: null, specialty: null, topic: "Taqui" }, blocks: [...same("<p>a</p>"), { k: "fig", src: `docx:${sha}`, alt: "ECG" }] })],
      { docImages: new Map([[sha, { hash: "H", width: 10, height: 5 }]]) },
      [],
      [{ sha256: sha, contentType: "image/png", name: "ecg.png", size: 50 * 1024 * 1024 }],
    );
    assert.ok(it.issues.some((i) => i.code === "IMAGE_TOO_LARGE"));
    assert.equal(it.figures[0].state, "unreadable");
    assert.equal(it.writable, false);
  });
});

// ───────────────────────────── templates ─────────────────────────────

describe("downloads of the lesson templates", () => {
  it("every resource has the five downloads, mapped to files that exist", () => {
    const dir = path.join(process.cwd(), "src", "content", "importacao");
    assert.equal(allLessonTemplateFiles().length, LESSON_RESOURCES.length * LESSON_TEMPLATE_KINDS.length);
    for (const f of allLessonTemplateFiles()) assert.ok(existsSync(path.join(dir, f)), f);
    assert.equal(lessonTemplateFile(lessonTemplateName("medvoice", "modelo-lote")), `modelo-medvoice-lote-v${LESSON_TEMPLATE_VERSION}.docx`);
    assert.equal(lessonTemplateFile(lessonTemplateName("formula", "guia")), `guia-formula-medhelp-v${LESSON_TEMPLATE_VERSION}.docx`);
    assert.equal(lessonTemplateFile("licoes-paginas_60d-exemplo-individual"), `exemplo-paginas-60d-individual-v${LESSON_TEMPLATE_VERSION}.docx`);
  });

  it("any other name, and a path, is refused", () => {
    for (const bad of ["licoes-outro-guia", "licoes-resumos-modelo", "licoes-resumos-guia/../x", "../licoes-resumos-guia", "modelo-individual", "licoes-resumos-guia.docx"]) assert.equal(lessonTemplateFile(bad), null, bad);
  });

  it("each template file is read as its own resource, with the current version line", async () => {
    const dir = path.join(process.cwd(), "src", "content", "importacao");
    const { readFile } = await import("node:fs/promises");
    for (const resource of LESSON_RESOURCES) {
      for (const kind of ["modelo-individual", "modelo-lote", "exemplo-individual", "exemplo-lote"] as const) {
        const bytes = new Uint8Array(await readFile(path.join(dir, lessonTemplateFile(lessonTemplateName(resource, kind))!)));
        const res = await readLessonsFile(resource, kind.endsWith("individual") ? "individual" : "lote", `${kind}.docx`, bytes);
        assert.ok(res.ok, `${resource} ${kind}`);
        if (!res.ok) continue;
        assert.equal(res.input.templateVersion, LESSON_TEMPLATE_VERSION, `${resource} ${kind}`);
        assert.ok(!res.input.fileIssues.some((i) => i.code === "TEMPLATE_RESOURCE_MISMATCH" || i.code === "TEMPLATE_MISSING"), `${resource} ${kind}`);
        if (kind.startsWith("exemplo")) assert.ok(res.input.lessons.length >= 1, `${resource} ${kind}`);
        if (kind === "exemplo-individual") assert.equal(res.input.lessons.length, 1, `${resource} ${kind}`);
        // no lesson of a shipped file carries a risk the importer would stop at
        for (const l of res.input.lessons) assert.ok(!l.issues.some((i) => ["HIGHLIGHT_NOT_REPRODUCED", "UNSUPPORTED_OBJECT", "TABLE_MERGED_CELLS"].includes(i.code)), `${resource} ${kind}: ${JSON.stringify(l.issues)}`);
      }
    }
  });
});

