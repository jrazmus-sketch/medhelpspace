/**
 * Lesson import (I2 + I3): identification, statuses, the payload of a draft and the check of what the browser sends.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeFile, analyzeItem, audioStem, type AnalysisInput, type RegLesson, type RegPage, type Registry } from "@/lib/import/licoes/analise-licoes";
import { blocksToHtml, parseHtml, type Block } from "@/lib/import/licoes/modelo";
import { buildLessonsPayload, isAlphabetical } from "@/lib/import/licoes/payload-licoes";
import { sanitizeLessonFile } from "@/lib/import/licoes/sanear";
import type { LessonChoice, LessonFileInput, ParsedLesson } from "@/lib/import/licoes/tipos";
import type { LessonResource } from "@/lib/import/licoes/recursos";
import type { TopicRow } from "@/lib/import/analise-questoes";

let nextId = 1000;
function lesson(title: string, html: string, audioUrl: string | null = null): RegLesson {
  return { id: nextId++, title, bodyHtml: html, audioUrl, position: 1 };
}
function page(over: Partial<RegPage> & { title: string; lessons: RegLesson[] }): RegPage {
  return { id: nextId++, slug: over.title.toLowerCase().replace(/[^a-z0-9]+/g, "-"), status: "publish", type: "plain-content", eligible: true, hasDraft: false, in60d: false, specialty: "Pneumologia", area: "Clínica Médica", lessonsLoaded: true, ...over };
}
const topic = (id: number, name: string, specialty = "Pneumologia", area = "Clínica Médica"): TopicRow => ({ id, name, specialty, area, sourcePageId: null });

function parsed(over: Partial<ParsedLesson> & { title: string; blocks: Block[] }): ParsedLesson {
  return { seq: 1, classification: null, pageName: null, slug: null, audioFile: null, issues: [], sourceDoc: null, ...over };
}
const cls = (line: string): ParsedLesson["classification"] => {
  const [area, specialty, topic] = line.split(" · ");
  return { line, area, specialty, topic };
};
function run(resource: LessonResource, registry: Registry, lessons: ParsedLesson[], extra: Partial<AnalysisInput> = {}, audios: LessonFileInput["audios"] = []) {
  const file: LessonFileInput = { resource, mode: "lote", fileName: "x.docx", fileSha256: "0".repeat(64), fileSize: 1, templateVersion: 1, lessons, fileIssues: [], ignored: [], audios, images: [] };
  const input: AnalysisInput = { file, registry, choices: new Map(), docImages: new Map(), publishedImages: new Map(), audioSame: new Map(), ...extra };
  return analyzeFile(input);
}

const BODY = `<h2>Cena 1</h2><p>Texto <strong>forte</strong><br />linha</p><ul><li>a</li><li>b</li></ul>`;
const same = (html: string) => parseHtml(html).blocks;

describe("identification: topic → the resource's page → the lesson", () => {
  const asma = page({ title: "Asma Resumos", lessons: [lesson("Asma Resumos", BODY)] });
  const dpoc = page({ title: "DPOC Resumos", lessons: [lesson("DPOC Resumos", "<p>x</p>")] });
  const reg: Registry = { pages: [asma, dpoc], topics: [topic(1, "Asma"), topic(2, "DPOC")], links: new Map([[1, [{ pageId: asma.id, lessonId: null }]], [2, [{ pageId: dpoc.id, lessonId: null }]]]) };

  it("the ficha's topic finds the page; identical content is 'sem alterações' and writes nothing", () => {
    const [it] = run("resumos", reg, [parsed({ title: "Asma Resumos", classification: cls("Clínica Médica · Pneumologia · Asma"), blocks: same(BODY) })]);
    assert.equal(it.status, "sem_alteracoes");
    assert.equal(it.matchedBy, "topic");
    assert.equal(it.writable, false);
    assert.equal(it._write, null);
  });

  it("a different body is 'existente com alterações' and carries the new body", () => {
    const [it] = run("resumos", reg, [parsed({ title: "Asma Resumos", classification: cls("Clínica Médica · Pneumologia · Asma"), blocks: same(BODY.replace("linha", "outra linha")) })]);
    assert.equal(it.status, "alterado");
    assert.equal(it.bodyChanged, true);
    assert.equal(it.writable, true);
    assert.match(blocksToHtml(it._write!.blocks), /outra linha/);
    assert.ok(it.before.some((l) => l.includes("linha")) && it.after.some((l) => l.includes("outra linha")));
  });

  it("a changed title is a change of the lesson, never a new item", () => {
    const [it] = run("resumos", reg, [parsed({ title: "Asma Brônquica Resumos", classification: cls("Clínica Médica · Pneumologia · Asma"), blocks: same(BODY) })]);
    assert.equal(it.status, "alterado");
    assert.equal(it.titleChanged, true);
    assert.equal(it.lesson?.title, "Asma Resumos");
    assert.equal(it._write!.title, "Asma Brônquica Resumos");
  });

  it("the title without the resource's suffix is the same title", () => {
    const [it] = run("resumos", reg, [parsed({ title: "Asma", classification: cls("Clínica Médica · Pneumologia · Asma"), blocks: same(BODY) })]);
    assert.equal(it.titleChanged, false);
    assert.equal(it.status, "sem_alteracoes");
  });

  it("an unknown topic is an identification error; nothing is created", () => {
    const [it] = run("resumos", reg, [parsed({ title: "Lúpus Resumos", classification: cls("Clínica Médica · Reumatologia · Lúpus"), blocks: same("<p>x</p>") })]);
    assert.equal(it.status, "erro");
    assert.ok(it.issues.some((i) => i.code === "TOPIC_NOT_FOUND"));
    assert.equal(it.page, null);
  });

  it("homonym topics are ambiguous: the admin chooses, then it is analysed", () => {
    const a = page({ title: "Anemia Resumos", lessons: [lesson("Anemia Resumos", "<p>a</p>")], specialty: "Hematologia" });
    const b = page({ title: "Anemia Resumos", lessons: [lesson("Anemia Resumos", "<p>b</p>")], specialty: "Pediatria", slug: "anemia-resumos-ped" });
    const r: Registry = { pages: [a, b], topics: [topic(7, "Anemia", "Hematologia"), topic(8, "Anemia", "Pediatria", "Pediatria")], links: new Map([[7, [{ pageId: a.id, lessonId: null }]], [8, [{ pageId: b.id, lessonId: null }]]]) };
    const [amb] = run("resumos", r, [parsed({ title: "Anemia Resumos", classification: { line: "Anemia", area: null, specialty: null, topic: "Anemia" }, blocks: same("<p>a</p>") })]);
    assert.equal(amb.status, "conferencia");
    assert.equal(amb.candidates.length, 2);
    assert.equal(amb.writable, false);
    const choices = new Map<number, LessonChoice>([[1, { seq: 1, include: true, pageId: b.id, lessonId: null }]]);
    const [chosen] = run("resumos", r, [parsed({ title: "Anemia Resumos", classification: { line: "Anemia", area: null, specialty: null, topic: "Anemia" }, blocks: same("<p>novo</p>") })], { choices });
    assert.equal(chosen.page?.id, b.id);
    assert.equal(chosen.status, "alterado");
  });

  it("an explicit 'Página:' that disagrees with the topic is a conflict, not a guess", () => {
    const [it] = run("resumos", reg, [parsed({ title: "x", pageName: "DPOC Resumos", classification: cls("Clínica Médica · Pneumologia · Asma"), blocks: same("<p>x</p>") })]);
    assert.equal(it.status, "conferencia");
    assert.equal(it.candidates.length, 2);
  });

  it("a page that already has a draft is excluded with a notice", () => {
    const busy = page({ title: "Tosse Resumos", hasDraft: true, lessons: [lesson("Tosse Resumos", "<p>a</p>")] });
    const r: Registry = { pages: [busy], topics: [topic(3, "Tosse")], links: new Map([[3, [{ pageId: busy.id, lessonId: null }]]]) };
    const [it] = run("resumos", r, [parsed({ title: "Tosse Resumos", classification: cls("Clínica Médica · Pneumologia · Tosse"), blocks: same("<p>b</p>") })]);
    assert.ok(it.issues.some((i) => i.code === "PAGE_HAS_DRAFT"));
    assert.equal(it.writable, false);
  });

  it("two items for the same lesson are both refused", () => {
    const items = run("resumos", reg, [
      parsed({ seq: 1, title: "Asma Resumos", classification: cls("Clínica Médica · Pneumologia · Asma"), blocks: same("<p>1</p>") }),
      parsed({ seq: 2, title: "Asma Resumos", classification: cls("Clínica Médica · Pneumologia · Asma"), blocks: same("<p>2</p>") }),
    ]);
    assert.ok(items.every((i) => i.status === "erro" && i.issues.some((x) => x.code === "SAME_LESSON_TWICE")));
  });

  it("a lesson that is only a risk (a highlight) is not writable until the file is fixed", () => {
    const [it] = run("resumos", reg, [parsed({ title: "Asma Resumos", classification: cls("Clínica Médica · Pneumologia · Asma"), blocks: same("<p>x</p>"), issues: [{ code: "HIGHLIGHT_NOT_REPRODUCED", params: { passage: "x" } }] })]);
    assert.equal(it.status, "conferencia");
    assert.equal(it.writable, false);
  });
});

describe("Revalida Up, Fórmula and the 60D", () => {
  const RU = `<h2>CaiuNaProva – DPOC</h2>\n<h3>① a</h3><ul><li><strong>x</strong></li></ul><blockquote><p><strong>PADRÃO DE PROVA:</strong> z</p></blockquote><hr><h3>② b</h3><ul><li>y</li></ul>`;
  it("Revalida Up: the derived separators do not count as a change", () => {
    const p = page({ title: "DPOC Revalida Up", lessons: [lesson("DPOC Revalida Up", RU)] });
    const r: Registry = { pages: [p], topics: [topic(2, "DPOC")], links: new Map([[2, [{ pageId: p.id, lessonId: null }]]]) };
    const [it] = run("revalida_up", r, [parsed({ title: "DPOC Revalida UP", classification: cls("Clínica Médica · Pneumologia · DPOC"), blocks: same(RU.replace("<hr>", "")) })]);
    assert.equal(it.status, "sem_alteracoes");
  });

  it("Fórmula has no topic links: the page is found by its title, and it is flagged as also in the 60D", () => {
    const p = page({ title: "Crise Hipertensiva Fórmula", in60d: true, lessons: [lesson("Crise Hipertensiva Formula", "<p>a</p>")] });
    const r: Registry = { pages: [p], topics: [topic(5, "Crise Hipertensiva", "Cardiologia")], links: new Map() };
    const [it] = run("formula", r, [parsed({ title: "Crise Hipertensiva Fórmula", classification: cls("Clínica Médica · Cardiologia · Crise Hipertensiva"), blocks: same("<p>b</p>") })]);
    assert.equal(it.page?.id, p.id);
    assert.equal(it.titleChanged, false); // accent and suffix do not make a new title
    assert.ok(it.issues.some((i) => i.code === "IN_60D"));
    assert.equal(it.status, "alterado");
  });

  it("a 60D text page: the page and then the lesson by title", () => {
    const a = lesson("Introdução", "<p>1</p>");
    const b = lesson("Como usar", "<p>2</p>");
    const p = page({ title: "MedHelp 60D", in60d: true, type: "text-lesson", lessons: [a, b] });
    const [it] = run("paginas_60d", { pages: [p], topics: [], links: new Map() }, [parsed({ title: "Como usar", pageName: "MedHelp 60D", blocks: same("<p>2 novo</p>") })]);
    assert.equal(it.lesson?.id, b.id);
    assert.equal(it.keptLessons, 1);
    assert.equal(it.status, "alterado");
  });
});

describe("figures", () => {
  const FIG = `<figure class="resumo-figure"><a href="https://cdn/a.webp" target="_blank" rel="noopener"><img src="https://cdn/a.webp" alt="ECG" width="10" height="5" loading="lazy" /></a><figcaption class="resumo-figure-hint">↔ Arraste para ver o traçado · toque para ampliar</figcaption></figure>`;
  const p = page({ title: "Taqui Resumos", lessons: [lesson("Taqui Resumos", `<p>a</p>${FIG}`)] });
  const r: Registry = { pages: [p], topics: [topic(4, "Taqui")], links: new Map([[4, [{ pageId: p.id, lessonId: null }]]]) };
  const doc = (sha: string): ParsedLesson => parsed({ title: "Taqui Resumos", classification: cls("Clínica Médica · Cardiologia · Taqui"), blocks: [...same("<p>a</p>"), { k: "fig", src: `docx:${sha}`, alt: "ECG" }] });

  it("the same picture (same pixels) keeps the published figure: no change", () => {
    const [it] = run("resumos", r, [doc("a".repeat(64))], { docImages: new Map([["a".repeat(64), { hash: "H", width: 10, height: 5 }]]), publishedImages: new Map([["https://cdn/a.webp", { hash: "H", width: 10, height: 5 }]]) });
    assert.equal(it.status, "sem_alteracoes");
    assert.equal(it.figures[0].state, "same");
  });
  it("a different picture is a change, named", () => {
    const [it] = run("resumos", r, [doc("b".repeat(64))], { docImages: new Map([["b".repeat(64), { hash: "OTHER", width: 10, height: 5 }]]), publishedImages: new Map([["https://cdn/a.webp", { hash: "H", width: 10, height: 5 }]]) });
    assert.equal(it.figures[0].state, "changed");
    assert.ok(it.issues.some((i) => i.code === "IMAGE_CHANGED"));
    assert.equal(it.bodyChanged, true);
    assert.equal(it.writable, true);
  });
  it("a picture the server could not read blocks the item", () => {
    const [it] = run("resumos", r, [doc("c".repeat(64))]);
    assert.equal(it.figures[0].state, "unreadable");
    assert.equal(it.writable, false);
  });
});

describe("MedVoice", () => {
  const published = lesson("Infecções Neurológicas", "<p>velho</p>", "https://medhelpspace.b-cdn.net/MedVoice-Audio/v2/neurologia/meningites-m.mp3");
  const other = lesson("AVC Isquêmico", "<p>b</p>", "https://x/avc-isquemico-m.mp3");
  const mv = page({ title: "Neurologia MedVoice", type: "text-lesson", specialty: "Neurologia", lessons: [other, published] });
  const reg: Registry = { pages: [mv], topics: [topic(9, "Infecções Neurológicas", "Neurologia")], links: new Map() };
  const sha = "d".repeat(64);
  const audios = [{ name: "meningites_M.mp3", size: 1234, sha256: sha }];

  it("the delivery's audio file name finds the published lesson, whatever its title in the file", () => {
    assert.equal(audioStem("meningites_M.mp3"), audioStem("https://medhelpspace.b-cdn.net/MedVoice-Audio/v2/neurologia/meningites-m.mp3"));
    const items = run("medvoice", reg, [parsed({ title: "Meningites", audioFile: "meningites_M.mp3", blocks: same("<p>novo</p>") })], { audioSame: new Map([[`${published.id}:${sha}`, true]]) }, audios);
    const it = items[0];
    assert.equal(it.lesson?.id, published.id);
    assert.equal(it.matchedBy, "audio");
    assert.equal(it.audio.state, "same");
    assert.equal(it.keptLessons, 1);
    assert.equal(it.status, "alterado");
  });

  it("the same audio and the same text write nothing; a different audio replaces only the audio", () => {
    const base = { title: "Infecções Neurológicas", classification: cls("Clínica Médica · Neurologia · Infecções Neurológicas"), audioFile: "meningites_M.mp3", blocks: same("<p>velho</p>") };
    const [unchanged] = run("medvoice", reg, [parsed(base)], { audioSame: new Map([[`${published.id}:${sha}`, true]]) }, audios);
    assert.equal(unchanged.status, "sem_alteracoes");
    const [replaced] = run("medvoice", reg, [parsed(base)], { audioSame: new Map([[`${published.id}:${sha}`, false]]) }, audios);
    assert.equal(replaced.audio.state, "replaced");
    assert.equal(replaced.bodyChanged, false);
    assert.equal(replaced.audioChanged, true);
    assert.equal(replaced.status, "alterado");
    assert.equal(replaced._write!.audioFile, "meningites_M.mp3");
  });

  it("an audio file the zip does not hold is named (a Word-only file naming the published audio is a notice instead)", () => {
    const [it] = run("medvoice", reg, [parsed({ title: "Infecções Neurológicas", audioFile: "meningites_M.mp3", blocks: same("<p>velho</p>") })], {}, [{ name: "outro_M.mp3", size: 5, sha256: "9".repeat(64) }]);
    assert.ok(it.issues.some((i) => i.code === "AUDIO_MISSING_FILE"));
    assert.equal(it.writable, false);
    const [wordOnly] = run("medvoice", reg, [parsed({ title: "Infecções Neurológicas", audioFile: "meningites_M.mp3", blocks: same("<p>velho</p>") })], {}, []);
    assert.ok(wordOnly.issues.some((i) => i.code === "AUDIO_NOT_IN_FILE"));
    assert.ok(!wordOnly.issues.some((i) => i.code === "AUDIO_MISSING_FILE"));
  });

  it("a lesson that exists nowhere is NEW only on the specialty's MedVoice page, and needs its audio", () => {
    const [novo] = run("medvoice", reg, [parsed({ title: "Neurite Óptica", classification: cls("Clínica Médica · Neurologia · Neurite Óptica"), audioFile: "neurite_M.mp3", blocks: same("<p>x</p>") })], {}, [{ name: "neurite_M.mp3", size: 10, sha256: "e".repeat(64) }]);
    assert.equal(novo.status, "novo");
    assert.equal(novo.page?.id, mv.id);
    assert.equal(novo.lesson, null);
    assert.ok(novo.issues.some((i) => i.code === "MEDVOICE_LINKS_NOT_CREATED"));
    assert.equal(novo.writable, true);
    const [noAudio] = run("medvoice", reg, [parsed({ title: "Neurite Óptica", classification: cls("Clínica Médica · Neurologia · Neurite Óptica"), blocks: same("<p>x</p>") })]);
    assert.ok(noAudio.issues.some((i) => i.code === "NEW_LESSON_NEEDS_AUDIO"));
    assert.equal(noAudio.writable, false);
    const [nowhere] = run("medvoice", reg, [parsed({ title: "X", classification: cls("Clínica Médica · Dermatologia · X"), blocks: same("<p>x</p>") })]);
    assert.equal(nowhere.status, "erro");
    assert.equal(nowhere.page, null);
  });
});

describe("the draft payload", () => {
  const live = { page: { title: "Neurologia MedVoice", slug: "n", status: "publish" as const, specialty_id: 1, track_id: 1, view: null, content_module_id: null, notes: null }, lessons: [{ id: 1, title: "Alfa", body_html: "a", audio_url: "u1" }, { id: 2, title: "Gama", body_html: "g", audio_url: "u2" }] };
  it("changes only what the edit names; every other lesson and the page stay as they are", () => {
    const { payload } = buildLessonsPayload(live, [{ lessonId: 2, title: null, bodyHtml: null, audioRef: "rascunho-audio:pagina-1/x.mp3" }]);
    assert.deepEqual(payload.lessons[0], live.lessons[0]);
    assert.equal(payload.lessons[1].body_html, "g");
    assert.equal(payload.lessons[1].audio_url, "rascunho-audio:pagina-1/x.mp3");
    assert.deepEqual(payload.page, live.page);
  });
  it("a new lesson goes in alphabetical order when the page is alphabetical, else at the end", () => {
    const sorted = buildLessonsPayload(live, [{ lessonId: null, title: "Beta", bodyHtml: "b", audioRef: "r" }]);
    assert.deepEqual(sorted.payload.lessons.map((l) => l.title), ["Alfa", "Beta", "Gama"]);
    assert.equal(sorted.placement[0].where, "alphabetical");
    const messy = { ...live, lessons: [live.lessons[1], live.lessons[0]] };
    assert.equal(isAlphabetical(messy.lessons.map((l) => l.title)), false);
    const end = buildLessonsPayload(messy, [{ lessonId: null, title: "Beta", bodyHtml: "b", audioRef: "r" }]);
    assert.deepEqual(end.payload.lessons.map((l) => l.title), ["Gama", "Alfa", "Beta"]);
    assert.equal(end.payload.lessons[2].id, null);
  });
});

describe("what the browser sends is checked", () => {
  const base = (blocks: unknown): LessonFileInput =>
    ({ resource: "resumos", mode: "lote", fileName: "a.docx", fileSha256: "a".repeat(64), fileSize: 10, templateVersion: 1, lessons: [{ seq: 1, title: "A", classification: null, pageName: null, slug: null, audioFile: null, blocks, issues: [], sourceDoc: null }], fileIssues: [], ignored: [], audios: [], images: [] }) as unknown as LessonFileInput;
  it("accepts a well-formed model", () => {
    const ok = sanitizeLessonFile(base([{ k: "p", c: [{ t: "a", m: { b: true, color: "brand" } }, { br: true }] }, { k: "fig", src: `docx:${"b".repeat(64)}`, alt: "x" }]));
    assert.ok(ok && ok !== "TOO_MANY");
  });
  it("refuses HTML, raw blocks, foreign figure addresses, odd colours and script links", () => {
    for (const bad of [
      [{ k: "raw", html: "<script>x</script>" }],
      [{ k: "fig", src: "https://evil.example/x.png", alt: "" }],
      [{ k: "p", c: [{ t: "a", m: { color: "red; background:url(x)" } }] }],
      [{ k: "p", c: [{ t: "a", m: { href: "javascript:alert(1)" } }] }],
      [{ k: "p", html: "<b>x</b>" }, { k: "mystery" }],
    ]) assert.equal(sanitizeLessonFile(base(bad)), null, JSON.stringify(bad));
  });
  it("never lets the browser decide the figure's dimensions, address or caption", () => {
    const ok = sanitizeLessonFile(base([{ k: "fig", src: `docx:${"c".repeat(64)}`, alt: "x", w: 99999, href: "https://evil", cap: "<b>" }])) as LessonFileInput;
    assert.deepEqual(ok.lessons[0].blocks[0], { k: "fig", src: `docx:${"c".repeat(64)}`, alt: "x" });
  });
  it("refuses a resource that is not a lesson resource and an oversized batch", () => {
    assert.equal(sanitizeLessonFile({ ...base([]), resource: "questoes_oficiais" } as unknown as LessonFileInput), null);
    const many = { ...base([]), lessons: Array.from({ length: 251 }, (_, i) => ({ ...base([]).lessons[0], seq: i + 1 })) };
    assert.equal(sanitizeLessonFile(many), "TOO_MANY");
  });
});

void analyzeItem;
