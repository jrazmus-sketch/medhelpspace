/**
 * Importação I1 (Karina 2026-12-11, 1a263313234b1369): the pure analysis of an imported official question against
 * the published base. Every case here is one of her rules: identification by edition + number, "sem alterações"
 * writes nothing, no automatic reclassification, new questions placed only on an unambiguous topic, pages with a
 * draft left out, images kept or held for Etapa 4, archive copies never written.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  ALL_BLOCKS,
  analyzeItem,
  distribution,
  duplicateKeys,
  equivalentHtml,
  isWritable,
  mergeComment,
  splitComment,
  stemSimilarity,
  stemWords,
  mergedStem,
  resolveTopic,
  selectedByDefault,
  classificationLine,
  type AnalysisContext,
  type ExamRow,
  type ParsedItem,
  type QuestionContent,
  type TopicRow,
} from "@/lib/import/analise-questoes";
import type { BuiltQuestion, ParsedQuestion } from "@/lib/import/questoes-oficiais";

// ───────────────────────────── fixtures ─────────────────────────────

const HEADER = (n: number, e: string, annulled = false) =>
  `<h3><strong>Questão ${n} · Revalida ${e}${annulled ? " · Anulada" : ""}</strong></h3>`;
const STEM = "<p>Homem de 62 anos, tabagista, com dispneia progressiva.</p>";
const ANSWERS = (correct = 1): QuestionContent["answers"] =>
  ["Asma", "DPOC", "Bronquiectasia", "Fibrose pulmonar"].map((t, i) => ({ text: t, correct: i === correct, feedback: "" }));
const COMMENT = "<h4>Comentário:</h4>\n<p>Resposta correta: DPOC.</p>";

const TOPICS: TopicRow[] = [
  { id: 10, name: "DPOC", specialty: "Pneumologia", area: "Clínica Médica", sourcePageId: 100 },
  { id: 11, name: "Asma", specialty: "Pneumologia", area: "Clínica Médica", sourcePageId: 101 },
  { id: 12, name: "Tabagismo", specialty: "Pneumologia", area: "Clínica Médica", sourcePageId: 102 },
  // the same name in two specialties: ambiguous without the specialty
  { id: 20, name: "Hipertensão", specialty: "Cardiologia", area: "Clínica Médica", sourcePageId: 200 },
  { id: 21, name: "Hipertensão", specialty: "Obstetrícia", area: "Ginecologia e Obstetrícia", sourcePageId: 201 },
  // a topic without a Questões page: never a destination
  { id: 30, name: "Sem Página", specialty: "Pneumologia", area: "Clínica Médica", sourcePageId: null },
];

function page(id: number, over: Partial<{ eligible: boolean; hasDraft: boolean }> = {}) {
  return { id, slug: `p${id}`, title: `Página ${id}`, status: "published", eligible: true, hasDraft: false, ...over };
}

function live(over: Partial<QuestionContent> = {}): QuestionContent {
  return { question: HEADER(59, "2020") + STEM, answers: ANSWERS(), media_url: null, explanation_html: COMMENT, annulled: false, ...over };
}

function exam(over: Partial<ExamRow> = {}): ExamRow {
  return {
    id: 1,
    edition: "2020",
    number: 59,
    booklet: null,
    annulled: false,
    topicId: 10,
    secondary: [],
    copies: [{ questionId: 5001, pageId: 100, content: live() }],
    ...over,
  };
}

function ctx(exams: ExamRow[] = [exam()], over: Partial<AnalysisContext> = {}): AnalysisContext {
  return {
    exams: new Map(exams.map((e) => [`${e.edition}#${e.number}`, e])),
    topics: TOPICS,
    pages: new Map([100, 101, 102, 200, 201].map((id) => [id, page(id)])),
    imageHashes: new Map(),
    answersRecorded: new Map(),
    // the registry: 2020 and 2026.1 registered (1..100); 2026.2 is the next edition
    editions: new Map([
      ["2020", { max: 100, booklet: null }],
      ["2026.1", { max: 100, booklet: "Caderno 1" }],
    ]),
    today: "2026-12-11",
    ...over,
  };
}

function parsed(over: Partial<ParsedQuestion> = {}): ParsedQuestion {
  return {
    seq: 1,
    blockIndex: 0,
    heading: "Revalida 2020 · Questão 59",
    edition: "2020",
    number: 59,
    booklet: null,
    classification: { area: "Clínica Médica", specialty: "Pneumologia", topic: "DPOC", secondary: [], raw: "Clínica Médica · Pneumologia · DPOC" },
    stem: [],
    options: [],
    answerLine: "Gabarito: (B)",
    letter: "B",
    annulled: false,
    sections: [],
    ignored: [],
    errors: [],
    warnings: [],
    notices: [],
    ...over,
  };
}

function built(over: Partial<BuiltQuestion> = {}): BuiltQuestion {
  const b: BuiltQuestion = { question: HEADER(59, "2020") + STEM, answers: ANSWERS(), explanation_html: COMMENT, image: null, stemImages: [], commentImages: [], ...over };
  if (!over.stemImages && b.image) b.stemImages = [b.image];
  return b;
}

function item(p: Partial<ParsedQuestion> = {}, b: Partial<BuiltQuestion> | null = {}): ParsedItem {
  return { parsed: parsed(p), built: b === null ? null : built(b), buildErrors: [] };
}

const NO_DUP = { duplicateKeys: new Set<string>() };
const codes = (a: { issues: { issue: { code: string } }[] }) => a.issues.map((i) => i.issue.code);

// ───────────────────────────── existing questions ─────────────────────────────

describe("existing official question", () => {
  it("identical content: sem alterações, nothing to write", () => {
    const a = analyzeItem(item(), ctx(), NO_DUP);
    assert.equal(a.status, "sem_alteracoes");
    assert.deepEqual(a.targets[0].changed, []);
    assert.equal(isWritable(a, "ambos"), false);
    assert.equal(selectedByDefault(a, "ambos"), false);
  });

  it("an equivalent spelling (&quot;, line breaks between tags) is not a change", () => {
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live({ question: HEADER(59, "2020") + "<p>Disse &quot;falta de ar&quot;.</p>", explanation_html: "<h4>Comentário:</h4><p>Resposta correta: DPOC.</p>" }) }] });
    const a = analyzeItem(item({}, { question: HEADER(59, "2020") + '<p>Disse "falta de ar".</p>' }), ctx([e]), NO_DUP);
    assert.equal(a.status, "sem_alteracoes");
    assert.ok(equivalentHtml("<p>a</p>\n<p>b</p>", "<p>a</p><p>b</p>"));
  });

  it("the older header style is kept when it says the same thing", () => {
    const older = "<h3><strong>Questão 059 · Revalida 2020</strong></h3>";
    assert.equal(mergedStem(older + STEM, HEADER(59, "2020") + STEM, false, "2020", 59), older + STEM);
    // a different number, or the annulment mark, is never kept
    assert.equal(mergedStem(older + STEM, HEADER(59, "2020", true) + STEM, true, "2020", 59), HEADER(59, "2020", true) + STEM);
  });

  it("a new comment updates the same question in place (same id, only the comment block)", () => {
    const a = analyzeItem(item({}, { explanation_html: "<h4>Comentário:</h4>\n<p>Texto novo GOLD 2027.</p>" }), ctx(), NO_DUP);
    assert.equal(a.status, "alterado");
    assert.equal(a.targets.length, 1);
    assert.equal(a.targets[0].questionId, 5001);
    assert.deepEqual(a.targets[0].changed, ["comentario"]);
    assert.equal(a.targets[0].after.question, live().question);
    assert.ok(selectedByDefault(a, "ambos"));
    assert.ok(isWritable(a, "somente_existentes"));
    assert.equal(isWritable(a, "somente_novos"), false);
  });

  it("only the selected blocks are taken from the document", () => {
    const a = analyzeItem(
      item({}, { question: HEADER(59, "2020") + "<p>Enunciado novo.</p>", explanation_html: "<p>Outro comentário.</p>" }),
      ctx(),
      { ...NO_DUP, blocks: { enunciado: false, alternativas: true, comentario: true, analise: true, pega: true, resumo: true } },
    );
    assert.deepEqual(a.targets[0].changed, ["comentario"]);
    assert.equal(a.targets[0].after.question, live().question);
  });

  it("every copy of the question is a target, each keeping its own id", () => {
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live() }, { questionId: 5002, pageId: 102, content: live() }] });
    const a = analyzeItem(item({}, { explanation_html: "<p>Novo.</p>" }), ctx([e]), NO_DUP);
    assert.deepEqual(a.targets.map((t) => [t.pageId, t.questionId]), [[100, 5001], [102, 5002]]);
  });

  it("a key change is flagged with the answers already recorded", () => {
    const a = analyzeItem(item({ letter: "C" }, { answers: ANSWERS(2) }), ctx(undefined, { answersRecorded: new Map([[5001, 37]]) }), NO_DUP);
    assert.equal(a.status, "alterado");
    assert.ok(a.targets[0].keyChange);
    assert.equal(a.targets[0].answersRecorded, 37);
    assert.ok(codes(a).includes("KEY_CHANGE"));
  });

  it("an annulment mark change is flagged and the header follows it", () => {
    const a = analyzeItem(item({ annulled: true }, { question: HEADER(59, "2020", true) + STEM }), ctx(), NO_DUP);
    assert.ok(a.targets[0].annulChange);
    assert.ok(a.targets[0].after.annulled);
    assert.ok(a.targets[0].after.question.startsWith(HEADER(59, "2020", true)));
    assert.ok(codes(a).includes("ANNULMENT_CHANGE"));
  });

  it("never reclassifies: a different topic in the document is only shown", () => {
    const a = analyzeItem(
      item({ classification: { area: "Clínica Médica", specialty: "Pneumologia", topic: "Asma", secondary: [], raw: null } }, { explanation_html: "<p>Novo.</p>" }),
      ctx(),
      NO_DUP,
    );
    assert.equal(a.classification.result, "diferente");
    assert.equal(a.classification.registered?.topicId, 10);
    assert.ok(codes(a).includes("CLASSIFICATION_DIFFERS"));
    assert.equal(a.status, "alterado"); // information only, the content can still be imported
    assert.equal(a.targets[0].pageId, 100);
  });

  it("the difference is also shown on an item that needs checking", () => {
    const a = analyzeItem(
      item({ classification: { area: "Clínica Médica", specialty: "Pneumologia", topic: "Asma", secondary: [], raw: null } }, { explanation_html: "<p>Resposta preliminar.</p>" }),
      ctx(),
      NO_DUP,
    );
    assert.equal(a.status, "conferencia");
    assert.equal(a.classification.result, "diferente");
    assert.equal(codes(a).filter((c) => c === "CLASSIFICATION_DIFFERS").length, 1);
  });

  it("the document naming one of its secondary topics is not a difference", () => {
    const a = analyzeItem(
      item({ classification: { area: null, specialty: null, topic: "Tabagismo", secondary: [], raw: null } }),
      ctx([exam({ secondary: [12] })]),
      NO_DUP,
    );
    assert.equal(a.classification.result, "secundario");
    assert.equal(codes(a).includes("CLASSIFICATION_DIFFERS"), false);
  });

  it("a different booklet is an identification error (the registration follows Caderno 1)", () => {
    const a = analyzeItem(item({ booklet: "Caderno 2" }), ctx([exam({ booklet: "Caderno 1" })]), NO_DUP);
    assert.equal(a.status, "erro");
    assert.ok(codes(a).includes("BOOKLET_DIFFERS"));
    // a registration without a booklet follows Caderno 1 too
    assert.equal(analyzeItem(item({ booklet: "Caderno 1" }), ctx(), NO_DUP).status, "sem_alteracoes");
    assert.equal(analyzeItem(item({ booklet: "Caderno 3" }), ctx(), NO_DUP).status, "erro");
  });

  it("a page that already has a draft holds the question back (conferência), with a notice", () => {
    const c = ctx();
    c.pages.set(100, page(100, { hasDraft: true }));
    const a = analyzeItem(item({}, { explanation_html: "<p>Novo.</p>" }), c, NO_DUP);
    assert.equal(a.targets[0].skipped, "PAGE_HAS_DRAFT");
    assert.ok(codes(a).includes("PAGE_HAS_DRAFT"));
    assert.equal(a.status, "conferencia");
    assert.equal(isWritable(a, "ambos"), false);
  });

  it("a copy on an archive page is never written", () => {
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live() }, { questionId: 9001, pageId: 900, content: live() }] });
    const c = ctx([e]);
    c.pages.set(900, { ...page(900, { eligible: false }), slug: "questoes-arquivadas" });
    const a = analyzeItem(item({}, { explanation_html: "<p>Novo.</p>" }), c, NO_DUP);
    assert.equal(a.targets.find((t) => t.questionId === 9001)?.skipped, "PAGE_NOT_ELIGIBLE");
    assert.equal(a.targets.find((t) => t.questionId === 5001)?.skipped, null);
    assert.ok(codes(a).includes("COPY_ON_ARCHIVE_PAGE"));
  });
});

// ───────────────────────────── images ─────────────────────────────

describe("images (Etapa 4 protection)", () => {
  const URL = "https://cdn.example/img/q59.png";
  const withImage = (hash: string) => ({ image: { sha256: hash, name: "image1.png", contentType: "image/png" } });

  it("the same image (same sha256) is kept as published", () => {
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live({ media_url: URL }) }] });
    const a = analyzeItem(item({}, withImage("abc")), ctx([e], { imageHashes: new Map([[URL, "abc"]]) }), NO_DUP);
    assert.equal(a.status, "sem_alteracoes");
    assert.equal(a.targets[0].after.media_url, URL);
  });

  it("a new or changed stem figure replaces the published one through the protected storage (Karina 2026-12-13, item 4)", () => {
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live({ media_url: URL }) }] });
    const c = ctx([e], { imageHashes: new Map([[URL, "abc"]]) });
    const a = analyzeItem(item({}, withImage("zzz")), c, NO_DUP);
    assert.equal(a.status, "alterado");
    assert.ok(codes(a).includes("IMAGE_REPLACED"));
    assert.deepEqual(a.blockedBlocks, []);
    assert.deepEqual(a.targets[0].changed, ["enunciado"]);
    assert.equal(a.targets[0].after.media_url, "import-imagem:zzz");
    assert.equal(a.targets[0].before?.media_url, URL); // the earlier figure stays in the earlier version
    assert.ok(isWritable(a, "ambos"));
    // unticking the stem keeps the published figure
    const noStem = { ...ALL_BLOCKS, enunciado: false };
    const b = analyzeItem(item({}, withImage("zzz")), c, { ...NO_DUP, blocks: noStem });
    assert.equal(b.status, "sem_alteracoes");
    assert.equal(b.targets[0].after.media_url, URL);
  });

  it("a figure the published question already has (same sha256) keeps its address in the comment too", () => {
    const CURL = "https://cdn.example/img/c1.png";
    const comment = `<h4>Comentário:</h4>\n<p><img src="${CURL}" alt="" /></p>`;
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live({ explanation_html: comment }) }] });
    const c = ctx([e], { imageHashes: new Map([[CURL, "c1"]]) });
    const same = analyzeItem(item({}, { explanation_html: `<h4>Comentário:</h4>\n<p><img src="import-imagem:c1" alt="" /></p>`, commentImages: [{ sha256: "c1", name: "c.png", contentType: "image/png" }] }), c, NO_DUP);
    assert.equal(same.status, "sem_alteracoes");
    const other = analyzeItem(item({}, { explanation_html: `<h4>Comentário:</h4>\n<p><img src="import-imagem:c2" alt="" /></p>`, commentImages: [{ sha256: "c2", name: "c.png", contentType: "image/png" }] }), c, NO_DUP);
    assert.equal(other.status, "alterado");
    assert.ok(codes(other).includes("IMAGE_REPLACED"));
    assert.ok(other.targets[0].after.explanation_html?.includes("import-imagem:c2"));
  });

  it("a comment block whose published figure the document lacks cannot be imported; the others can", () => {
    const CURL = "https://cdn.example/img/c1.png";
    const comment = `<h4>Comentário:</h4>\n<p>Texto.</p>\n<p><img src="${CURL}" alt="" /></p>`;
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live({ explanation_html: comment }) }] });
    const a = analyzeItem(item({}, { explanation_html: "<h4>Comentário:</h4>\n<p>Texto novo.</p>" }), ctx([e]), NO_DUP);
    assert.equal(a.status, "conferencia");
    assert.ok(codes(a).includes("IMAGE_MISSING_IN_DOCUMENT"));
    assert.deepEqual(a.blockedBlocks, [{ block: "comentario", code: "IMAGE_MISSING_IN_DOCUMENT" }]);
  });

  it("several stem figures: in the statement, in order; a stem media_url published before becomes part of it", () => {
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live({ media_url: URL }) }] });
    const c = ctx([e], { imageHashes: new Map([[URL, "f1"]]) });
    const figs = [{ sha256: "f1", name: "1.png", contentType: "image/png" }, { sha256: "f2", name: "2.png", contentType: "image/png" }];
    const q = HEADER(59, "2020") + `<p>Antes.</p>\n<p><img src="import-imagem:f1" alt="" /></p>\n<p>Meio.</p>\n<p><img src="import-imagem:f2" alt="" /></p>`;
    const a = analyzeItem(item({}, { question: q, image: null, stemImages: figs }), c, NO_DUP);
    const after = a.targets[0].after;
    assert.equal(after.media_url, null);
    assert.ok(after.question.indexOf(URL) < after.question.indexOf("import-imagem:f2")); // f1 kept at its address, in place
    assert.ok(!after.question.includes("import-imagem:f1"));
    assert.ok(codes(a).includes("IMAGE_REPLACED"));
  });

  it("a document without the published image keeps the image", () => {
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live({ media_url: URL }) }] });
    const a = analyzeItem(item(), ctx([e], { imageHashes: new Map([[URL, "abc"]]) }), NO_DUP);
    assert.ok(codes(a).includes("IMAGE_MISSING_IN_DOCUMENT"));
    assert.equal(a.targets[0].after.media_url, URL);
  });

  it("a new question with figures goes to the protected storage: the stem points to the file's image until the write", () => {
    const sha = "a".repeat(64);
    const csha = "b".repeat(64);
    const b = { ...withImage(sha), explanation_html: `<h4>Comentário:</h4>\n<p><img src="import-imagem:${csha}" alt="" /></p>`, commentImages: [{ sha256: csha, name: "c.png", contentType: "image/png" }] };
    const a = analyzeItem(item({ edition: "2026.2", number: 7, heading: "Revalida 2026.2 · Questão 7" }, b), ctx(), NO_DUP);
    assert.equal(a.status, "novo");
    assert.equal(isWritable(a, "ambos"), true);
    assert.deepEqual(a.issues.find((i) => i.issue.code === "IMAGE_PROTECTED")?.issue.params, { count: 2 });
    assert.equal(a.targets[0].after.media_url, `import-imagem:${sha}`);
    assert.ok(a.targets[0].after.explanation_html?.includes(`import-imagem:${csha}`));
  });

  it("a new figure in the comment of a question already published goes to the protected storage (no block)", () => {
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live() }] });
    const csha = "c".repeat(64);
    const b = built({ explanation_html: `<h4>Comentário:</h4>\n<p><img src="import-imagem:${csha}" alt="" /></p>`, commentImages: [{ sha256: csha, name: "c.png", contentType: "image/png" }] });
    const a = analyzeItem({ parsed: parsed(), built: b, buildErrors: [] }, ctx([e]), NO_DUP);
    assert.ok(codes(a).includes("IMAGE_REPLACED"));
    assert.deepEqual(a.blockedBlocks, []);
    assert.ok(a.targets[0].after.explanation_html?.includes(`import-imagem:${csha}`));
    assert.ok(isWritable(a, "ambos"));
  });
});

// ───────────────────────────── new questions ─────────────────────────────

describe("new official question", () => {
  const NEW = { edition: "2026.2", number: 7, heading: "Revalida 2026.2 · Questão 7" };
  const nb = { question: HEADER(7, "2026.2") + STEM };

  it("an unambiguous topic places it on that topic's Questões page", () => {
    const a = analyzeItem(item(NEW, nb), ctx(), NO_DUP);
    assert.equal(a.status, "novo");
    assert.equal(a.newTopicId, 10);
    assert.deepEqual(a.targets.map((t) => [t.pageId, t.questionId]), [[100, null]]);
    assert.ok(selectedByDefault(a, "ambos"));
    assert.ok(isWritable(a, "somente_novos"));
    assert.equal(isWritable(a, "somente_existentes"), false);
  });

  it("secondary topics are recorded only when each names one existing topic", () => {
    const a = analyzeItem(item({ ...NEW, classification: { area: null, specialty: "Pneumologia", topic: "DPOC", secondary: ["Tabagismo", "Inexistente"], raw: null } }, nb), ctx(), NO_DUP);
    assert.deepEqual(a.newSecondaryIds, [12]);
    assert.ok(codes(a).includes("SECONDARY_TOPIC_NOT_FOUND"));
    assert.equal(a.status, "conferencia");
  });

  it("an ambiguous topic waits for her choice, which then places it", () => {
    const cls = { area: null, specialty: null, topic: "Hipertensão", secondary: [], raw: null };
    const a = analyzeItem(item({ ...NEW, classification: cls }, nb), ctx(), NO_DUP);
    assert.equal(a.status, "conferencia");
    assert.ok(codes(a).includes("TOPIC_AMBIGUOUS"));
    assert.deepEqual(a.candidates, [20, 21]);
    assert.equal(a.targets.length, 0);
    const chosen = analyzeItem(item({ ...NEW, classification: cls }, nb), ctx(), { ...NO_DUP, topicOverride: 21 });
    assert.equal(chosen.status, "novo");
    assert.equal(chosen.targets[0].pageId, 201);
  });

  it("the specialty written in the document resolves the same name", () => {
    assert.deepEqual(resolveTopic({ area: null, specialty: "Cardiologia", topic: "hipertensao", }, TOPICS).map((t) => t.id), [20]);
    assert.equal(classificationLine(TOPICS[0]), "Clínica Médica · Pneumologia · DPOC");
  });

  it("no topic of that name: nothing is created, she must choose", () => {
    const a = analyzeItem(item({ ...NEW, classification: { area: null, specialty: null, topic: "Tema Novo Qualquer", secondary: [], raw: null } }, nb), ctx(), NO_DUP);
    assert.equal(a.status, "conferencia");
    assert.ok(codes(a).includes("TOPIC_NOT_FOUND"));
    assert.equal(a.newTopicId, null);
  });

  it("a topic without a Questões page is never a destination", () => {
    const a = analyzeItem(item({ ...NEW, classification: { area: null, specialty: null, topic: "Sem Página", secondary: [], raw: null } }, nb), ctx(), NO_DUP);
    assert.equal(a.status, "conferencia");
    assert.equal(a.newTopicId, null);
    const forced = analyzeItem(item({ ...NEW, classification: { area: null, specialty: null, topic: "Sem Página", secondary: [], raw: null } }, nb), ctx(), { ...NO_DUP, topicOverride: 30 });
    assert.equal(forced.newTopicId, null);
  });

  it("no classification line: conferência", () => {
    const a = analyzeItem(item({ ...NEW, classification: { area: null, specialty: null, topic: null, secondary: [], raw: null } }, nb), ctx(), NO_DUP);
    assert.ok(codes(a).includes("NEW_WITHOUT_CLASSIFICATION"));
  });

  it("a new question needs the stem and the alternatives", () => {
    const a = analyzeItem(item(NEW, nb), ctx(), { ...NO_DUP, blocks: { enunciado: true, alternativas: false, comentario: true, analise: true, pega: true, resumo: true } });
    assert.ok(codes(a).includes("NEW_NEEDS_ALL_BLOCKS"));
    assert.equal(isWritable(a, "ambos"), false);
  });

  it("the destination page with a draft is left out", () => {
    const c = ctx();
    c.pages.set(100, page(100, { hasDraft: true }));
    const a = analyzeItem(item(NEW, nb), c, NO_DUP);
    assert.equal(a.targets[0].skipped, "PAGE_HAS_DRAFT");
    assert.equal(isWritable(a, "ambos"), false);
  });
});

// ───────────────────────────── errors, distribution ─────────────────────────────

describe("errors and distribution", () => {
  it("the same edition + number twice in one file is an error on both", () => {
    const qs = [parsed(), parsed({ seq: 2 }), parsed({ seq: 3, number: 60 })];
    const dup = duplicateKeys(qs);
    assert.deepEqual([...dup], ["2020#59"]);
    const a = analyzeItem(item(), ctx(), { duplicateKeys: dup });
    assert.equal(a.status, "erro");
    assert.ok(codes(a).includes("DUPLICATE_IN_FILE"));
    assert.equal(isWritable(a, "ambos"), false);
  });

  it("an item without edition or number is an identification error", () => {
    const a = analyzeItem(item({ edition: null, number: null }), ctx(), NO_DUP);
    assert.equal(a.status, "erro");
    assert.ok(codes(a).includes("NO_IDENTIFICATION"));
  });

  it("a content error stops the item as 'precisa de conferência' (not identification); ignored lines are information", () => {
    const a = analyzeItem(
      { parsed: parsed({ errors: [{ code: "ANSWER_MISSING" }], ignored: [{ what: "historico", text: "Histórico: revisado" }] }), built: null, buildErrors: [] },
      ctx(),
      NO_DUP,
    );
    assert.equal(a.status, "conferencia");
    assert.equal(isWritable(a, "ambos"), false);
    assert.ok(codes(a).includes("IGNORED_LINE"));
  });

  it("the distribution counts each item under its registered topic", () => {
    const items = [
      analyzeItem(item(), ctx(), NO_DUP),
      analyzeItem(item({}, { explanation_html: "<p>Novo.</p>" }), ctx(), NO_DUP),
      analyzeItem(item({ edition: "2026.2", number: 7 }, { question: HEADER(7, "2026.2") + STEM }), ctx(), NO_DUP),
    ];
    const rows = distribution(items);
    const dpoc = rows.find((r) => r.topicId === 10)!;
    assert.equal(dpoc.counts.sem_alteracoes, 1);
    assert.equal(dpoc.counts.alterado, 1);
    assert.equal(dpoc.counts.novo, 1);
  });
});

// ───────────────────────────── server actions (source) ─────────────────────────────

describe("import actions never publish or write content by themselves", () => {
  // comments stripped: only code is checked
  const src = readFileSync(path.join(process.cwd(), "src/actions/importacao.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const bodies = src.split(/\nexport async function /).slice(1);

  it("every exported action checks the content role first", () => {
    assert.ok(bodies.length >= 5);
    for (const b of bodies) assert.match(b.slice(0, 400), /requireContentEditor\(\)/, b.slice(0, 40));
  });

  it("the role check admits only super_admin and content_admin", () => {
    const roles = src.match(/const CONTENT_ROLES[^;]*;/)?.[0] ?? "";
    assert.match(roles, /super_admin/);
    assert.match(roles, /content_admin/);
    assert.doesNotMatch(roles, /support_admin|billing_admin|member/);
    assert.match(src, /CONTENT_ROLES\.includes\(profile\.role/);
  });

  it("writing an import goes only through content_import_write_page (drafts), never the published tables", () => {
    const write = bodies.find((b) => b.startsWith("writeImportDrafts"))!;
    assert.match(write, /content_import_write_page/);
    assert.doesNotMatch(write, /content_draft_publish/);
    assert.doesNotMatch(src, /from\("(quiz_questions|quiz_answers|exam_questions|pages|lessons|topics)"\)\.(insert|update|delete|upsert)/);
  });

  it("publishing is a separate, explicit action that leaves out pages with a key change", () => {
    const pub = bodies.find((b) => b.startsWith("publishImportPages"))!;
    assert.match(pub, /content_draft_key_changes/);
    assert.match(pub, /content_draft_publish/);
    const others = bodies.filter((b) => !b.startsWith("publishImportPages"));
    for (const b of others) assert.doesNotMatch(b, /content_draft_publish/);
  });
});

// ───────────────────────────── "preliminar" and messages ─────────────────────────────

describe("no published question text says \"preliminar\"", () => {
  it("a selected block with the word is refused; unticking that block lifts it", () => {
    const b = { explanation_html: "<h4>Comentário:</h4>\n<p>Essa foi a resposta preliminar.</p>" };
    const a = analyzeItem(item({}, b), ctx(), NO_DUP);
    assert.equal(a.status, "conferencia");
    assert.equal(isWritable(a, "ambos"), false);
    assert.ok(codes(a).includes("TEXT_PRELIMINAR"));
    const without = analyzeItem(item({}, b), ctx(), { ...NO_DUP, blocks: { enunciado: true, alternativas: true, comentario: false, analise: false, pega: false, resumo: false } });
    assert.equal(without.status, "sem_alteracoes");
  });
});

describe("every issue code has a message in both admin languages", () => {
  const anaSrc = readFileSync(path.join(process.cwd(), "src/lib/import/analise-questoes.ts"), "utf8");
  it("parser, analysis, tokens and read errors", async () => {
    const { ISSUE_CODES } = await import("@/lib/import/questoes-oficiais");
    const { UNSUPPORTED_KINDS } = await import("@/lib/import/docx-reader");
    const analysisCodes = [...anaSrc.matchAll(/(?:code: |err\()"([A-Z0-9_]+)"/g)].map((m) => m[1]);
    const ternaryCodes = [...anaSrc.matchAll(/"([A-Z][A-Z0-9_]{3,})"/g)].map((m) => m[1]).filter((c) => /^(NEW_|TOPIC_|PAGE_|IMAGE_)/.test(c));
    for (const lang of ["pt-BR", "en"]) {
      const d = JSON.parse(readFileSync(path.join(process.cwd(), `src/locales/admin/${lang}.json`), "utf8")).importacao;
      for (const c of [...ISSUE_CODES, ...analysisCodes, ...ternaryCodes]) assert.ok(d.issues[c], `${lang} issues.${c}`);
      for (const k of UNSUPPORTED_KINDS) assert.ok(d.tokens.what[k], `${lang} tokens.what.${k}`);
      for (const k of ["NOT_A_ZIP", "OLE_FORMAT", "CORRUPT_ZIP", "NOT_DOCX", "CORRUPT_XML", "TOO_LARGE", "NO_CRYPTO"]) assert.ok(d.docxErrors[k], `${lang} docxErrors.${k}`);
    }
  });
});

describe("an item in error keeps its registered topic in the distribution", () => {
  it("counted under the registration, not as a divergence of an unknown topic", () => {
    const a = analyzeItem(item({}, { explanation_html: "<p>Resposta preliminar.</p>" }), ctx(), NO_DUP);
    assert.equal(a.status, "conferencia");
    assert.equal(a.classification.registered?.topicId, 10);
    assert.equal(a.classification.result, "igual");
    const row = distribution([a]).find((r) => r.topicId === 10)!;
    assert.equal(row.counts.conferencia, 1);
    assert.equal(row.divergences, 0);
    const dup = analyzeItem(item(), ctx(), { duplicateKeys: new Set(["2020#59"]) });
    assert.equal(distribution([dup]).find((r) => r.topicId === 10)!.counts.erro, 1);
  });
});

// ───────────────────────────── Karina 2026-12-11 (1a2669c2a108ae64): complementary rules ─────────────────────────────

const FULL_COMMENT = [
  "<h4>Comentário:</h4>\n<p>Resposta correta: DPOC.</p>",
  "<h4>Análise das alternativas incorretas:</h4>\n<ul class=\"certo\"><li>(A) Asma: não.</li></ul>",
  "<h4>PEGA REVALIDA:</h4>\n<ul class=\"pega\"><li>Tabagismo + dispneia = DPOC.</li></ul>",
  "<h4>Resumo-chave:</h4>\n<ul class=\"resumo\"><li>Espirometria confirma.</li></ul>",
].join("\n");
const only = (...on: string[]) => ({ enunciado: false, alternativas: false, comentario: false, analise: false, pega: false, resumo: false, ...Object.fromEntries(on.map((b) => [b, true])) });

describe("point 9: the comment is four blocks, each selectable", () => {
  it("splits the comment by its section titles", () => {
    assert.deepEqual(splitComment(FULL_COMMENT).map((x) => x.block), ["comentario", "analise", "pega", "resumo"]);
    // a sub-heading belongs to the block it is in
    assert.deepEqual(splitComment("<h4>Comentário:</h4>\n<p>a</p>\n<h4>Raciocínio do caso:</h4>\n<p>b</p>").map((x) => x.block), ["comentario", "comentario"]);
  });

  it("only the Resumo-chave ticked: only the Resumo-chave changes", () => {
    const newResumo = FULL_COMMENT.replace("Espirometria confirma.", "Espirometria pós-BD confirma.").replace("Resposta correta: DPOC.", "Outro comentário.");
    const r = mergeComment(FULL_COMMENT, newResumo, only("resumo") as never);
    assert.ok(r.html!.includes("Espirometria pós-BD confirma."));
    assert.ok(r.html!.includes("Resposta correta: DPOC."), "the Comentário stays as published");
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live({ explanation_html: FULL_COMMENT }) }] });
    const a = analyzeItem(item({}, { explanation_html: newResumo }), ctx([e]), { ...NO_DUP, blocks: only("resumo") as never });
    assert.deepEqual(a.targets[0].changed, ["resumo"]);
  });

  it("a published block absent from the document is kept and shown, never removed", () => {
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live({ explanation_html: FULL_COMMENT }) }] });
    const docWithoutPega = splitComment(FULL_COMMENT).filter((x) => x.block !== "pega").map((x) => x.html).join("\n").replace("Espirometria confirma.", "Novo resumo.");
    const a = analyzeItem(item({}, { explanation_html: docWithoutPega }), ctx([e]), NO_DUP);
    assert.ok(a.targets[0].after.explanation_html!.includes("Tabagismo + dispneia = DPOC."));
    assert.ok(a.targets[0].after.explanation_html!.includes("Novo resumo."));
    assert.deepEqual(a.issues.filter((i) => i.issue.code === "BLOCK_ABSENT_KEPT").map((i) => i.issue.params?.block), ["pega"]);
    assert.deepEqual(a.targets[0].changed, ["resumo"]);
  });

  it("a block the published comment lacks is inserted in its place", () => {
    const pub = splitComment(FULL_COMMENT).filter((x) => x.block !== "analise").map((x) => x.html).join("\n");
    const r = mergeComment(pub, FULL_COMMENT, ALL_BLOCKS);
    assert.deepEqual(splitComment(r.html).map((x) => x.block), ["comentario", "analise", "pega", "resumo"]);
  });
});

describe("point 4: a selected block at risk of losing information blocks the item", () => {
  it("partial bold in an alternative blocks Alternativas until it is unticked", () => {
    const w = { code: "FORMAT_NOT_REPRODUCED", params: { format: "bold", where: "options", block: "alternativas", text: "(B) DPOC" } };
    const it2 = item({ warnings: [w] }, { explanation_html: "<h4>Comentário:</h4>\n<p>Novo.</p>" });
    const a = analyzeItem(it2, ctx(), NO_DUP);
    assert.equal(a.status, "conferencia");
    assert.deepEqual(a.blockedBlocks, [{ block: "alternativas", code: "FORMAT_NOT_REPRODUCED" }]);
    assert.equal(isWritable(a, "ambos"), false);
    const sel = { ...ALL_BLOCKS, alternativas: false };
    const b = analyzeItem(it2, ctx(), { ...NO_DUP, blocks: sel });
    assert.ok(isWritable(b, "ambos", sel));
    assert.deepEqual(b.targets[0].changed, ["comentario"]);
  });

  it("a risk in a new question stops it (a new question is created whole)", () => {
    const w = { code: "TABLE_MERGED_CELLS", params: { block: "enunciado" } };
    const a = analyzeItem(item({ edition: "2026.2", number: 7, warnings: [w] }, { question: HEADER(7, "2026.2") + STEM }), ctx(), NO_DUP);
    assert.equal(a.status, "conferencia");
    assert.deepEqual(a.importableBlocks, []);
    assert.equal(isWritable(a, "ambos"), false);
  });
});

describe("PEGA REVALIDA without symbols (Karina 2026-12-13, 1a2717409f6ad37b item 4)", () => {
  it("a PEGA line without a symbol holds the PEGA block of a registered question; the other blocks can go", () => {
    const w = { code: "PEGA_UNMARKED", params: { count: 3, block: "pega" } };
    const it2 = item({ warnings: [w] }, { explanation_html: "<h4>Comentário:</h4>\n<p>Novo.</p>" });
    const a = analyzeItem(it2, ctx(), NO_DUP);
    assert.equal(a.status, "conferencia");
    assert.deepEqual(a.blockedBlocks, [{ block: "pega", code: "PEGA_UNMARKED" }]);
    assert.equal(isWritable(a, "ambos"), false);
    const sel = { ...ALL_BLOCKS, pega: false };
    assert.ok(isWritable(analyzeItem(it2, ctx(), { ...NO_DUP, blocks: sel }), "ambos", sel));
  });

  it("a new question with a PEGA line without a symbol is not published", () => {
    const w = { code: "PEGA_UNMARKED", params: { count: 1, block: "pega" } };
    const a = analyzeItem(item({ edition: "2026.2", number: 7, warnings: [w] }, { question: HEADER(7, "2026.2") + STEM }), ctx(), NO_DUP);
    assert.equal(a.status, "conferencia");
    assert.deepEqual(a.importableBlocks, []);
    assert.equal(isWritable(a, "ambos"), false);
  });
});

describe("point 6: identification against the registry", () => {
  const stemP = (text: string) => [{ k: "p" as const, lines: [text] }];
  const Q59 = "Homem de 62 anos, tabagista há 40 anos-maço, com dispneia progressiva aos esforços e tosse produtiva matinal.";
  const Q60 = "Gestante de 28 semanas com cefaleia intensa, escotomas visuais e pressão arterial de 170 por 110 mmHg no pronto-socorro.";
  const liveQ59 = live({ question: HEADER(59, "2020") + `<p>${Q59}</p>` });
  const stems = new Map([["2020", new Map([[59, stemWords(Q59)], [60, stemWords(Q60)]])]]);

  it("a number that does not exist in a registered edition", () => {
    const a = analyzeItem(item({ edition: "2026.1", number: 5 }), ctx(), NO_DUP);
    assert.equal(a.status, "erro");
    assert.ok(codes(a).includes("NUMBER_NOT_IN_EDITION"));
  });

  it("the newest edition sent in parts: a number it does not have yet is new; a complete or older edition still refuses it", () => {
    const partial = (count: number, extra: [string, { max: number; booklet: string | null; count?: number }][] = []) =>
      ctx([exam()], { editions: new Map([["2020", { max: 100, booklet: null, count: 100 }], ["2026.2", { max: count, booklet: null, count }], ...extra]) });
    const q44 = () => item({ edition: "2026.2", number: 44 }, { question: HEADER(44, "2026.2") + STEM });
    const a = analyzeItem(q44(), partial(43), NO_DUP);
    assert.equal(a.status, "novo");
    assert.ok(a.issues.some((i) => i.severity === "info" && i.issue.code === "EDITION_IN_PROGRESS"));
    // complete: the number must exist
    assert.ok(codes(analyzeItem(q44(), partial(100), NO_DUP)).includes("NUMBER_NOT_IN_EDITION"));
    // not the newest edition: refused even if incomplete
    assert.ok(codes(analyzeItem(q44(), partial(43, [["2027.1", { max: 100, booklet: null, count: 100 }]]), NO_DUP)).includes("NUMBER_NOT_IN_EDITION"));
    // unknown count: treated as complete
    assert.ok(codes(analyzeItem(q44(), ctx([exam()], { editions: new Map([["2026.2", { max: 43, booklet: null }]]) }), NO_DUP)).includes("NUMBER_NOT_IN_EDITION"));
    // the duplicate check still applies to the new number
    const words = stemWords("Gestante de 28 semanas com cefaleia intensa escotomas visuais e pressão arterial elevada no pronto-socorro.");
    const dup = analyzeItem(
      item({ edition: "2026.2", number: 44, stem: [{ k: "p", lines: ["Gestante de 28 semanas com cefaleia intensa escotomas visuais e pressão arterial elevada no pronto-socorro."] }] }, { question: HEADER(44, "2026.2") + STEM }),
      { ...partial(43), editionStems: new Map([["2026.2", new Map([[12, words]])]]) },
      NO_DUP,
    );
    assert.ok(codes(dup).includes("STEM_ALREADY_REGISTERED"));
  });

  it("an unregistered edition before the last one, or in the future, is not official", () => {
    for (const ed of ["2025.2", "2027.1"]) {
      const a = analyzeItem(item({ edition: ed, number: 7 }, { question: HEADER(7, ed) + STEM }), ctx(), NO_DUP);
      assert.equal(a.status, "erro", ed);
      assert.ok(codes(a).includes("EDITION_NOT_OFFICIAL"), ed);
    }
  });

  it("a new edition is numbered by Caderno 1", () => {
    const a = analyzeItem(item({ edition: "2026.2", number: 7, booklet: "Caderno 2" }, { question: HEADER(7, "2026.2") + STEM }), ctx(), NO_DUP);
    assert.equal(a.status, "erro");
    assert.ok(codes(a).includes("BOOKLET_DIFFERS"));
  });

  it("the statement must be the registered question; the matching one is named", () => {
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: liveQ59 }] });
    const same = analyzeItem(item({ stem: stemP(Q59) }, { question: HEADER(59, "2020") + `<p>${Q59}</p>` }), ctx([e], { editionStems: stems }), NO_DUP);
    assert.equal(same.status, "sem_alteracoes");
    const other = analyzeItem(item({ stem: stemP(Q60) }), ctx([e], { editionStems: stems }), NO_DUP);
    assert.equal(other.status, "erro");
    assert.deepEqual(other.issues.find((i) => i.issue.code === "STEM_MATCHES_OTHER")?.issue.params, { edition: "2020", number: 59, other: 60 });
    const none = analyzeItem(item({ stem: stemP("Criança de 3 anos com febre há cinco dias, conjuntivite bilateral, língua em framboesa e descamação periungueal.") }), ctx([e], { editionStems: stems }), NO_DUP);
    assert.ok(codes(none).includes("STEM_DOES_NOT_MATCH"));
    // a small transcription correction is still the same question
    assert.ok(stemSimilarity(stemWords(Q59), stemWords(Q59.replace("40 anos-maço", "40 anos/maço"))) > 0.9);
  });

  it("a new question whose statement is already registered is refused (no duplicate registration)", () => {
    const a = analyzeItem(item({ edition: "2026.2", number: 7, stem: stemP(Q60) }, { question: HEADER(7, "2026.2") + `<p>${Q60}</p>` }), ctx(undefined, { editionStems: stems }), NO_DUP);
    assert.equal(a.status, "erro");
    assert.deepEqual(a.issues.find((i) => i.issue.code === "STEM_ALREADY_REGISTERED")?.issue.params, { edition: "2020", number: 60 });
  });

  it("a reused Inep case confirmed in the review as another question is registered as new — only for the match it names", () => {
    const it7 = item({ edition: "2026.2", number: 7, stem: stemP(Q60) }, { question: HEADER(7, "2026.2") + `<p>${Q60}</p>` });
    const c = ctx(undefined, { editionStems: stems });
    const wrong = analyzeItem(it7, c, { ...NO_DUP, distinctFrom: "2020#59" });
    assert.equal(wrong.status, "erro", "a confirmation for another question lifts nothing");
    const ok = analyzeItem(it7, c, { ...NO_DUP, distinctFrom: "2020#60" });
    assert.notEqual(ok.status, "erro");
    assert.ok(!codes(ok).includes("STEM_ALREADY_REGISTERED"));
    assert.deepEqual(ok.issues.find((i) => i.issue.code === "STEM_SIMILAR_CONFIRMED")?.issue.params, { edition: "2020", number: 60 });
  });

  it("an edition conflict in the file is an identification error", () => {
    const a = analyzeItem(item({ errors: [{ code: "EDITION_CONFLICT", params: { heading: "2020", identification: "2021" } }] }), ctx(), NO_DUP);
    assert.equal(a.status, "erro");
  });
});

describe("point 7: an old document never undoes an annulment or an official rectification", () => {
  it("a registered annulment the document lacks blocks Alternativas", () => {
    const e = exam({ annulled: true, copies: [{ questionId: 5001, pageId: 100, content: live({ question: HEADER(59, "2020", true) + STEM, annulled: true }) }] });
    const a = analyzeItem(item({ annulled: false }, { explanation_html: "<h4>Comentário:</h4>\n<p>Novo.</p>" }), ctx([e]), NO_DUP);
    assert.ok(codes(a).includes("ANNULMENT_REVERT"));
    assert.equal(isWritable(a, "ambos"), false);
    assert.equal(a.targets[0].after.annulled, true, "the annulment stays");
    const sel = { ...ALL_BLOCKS, alternativas: false };
    const b = analyzeItem(item({ annulled: false }, { explanation_html: "<h4>Comentário:</h4>\n<p>Novo.</p>" }), ctx([e]), { ...NO_DUP, blocks: sel });
    assert.ok(isWritable(b, "ambos", sel));
    assert.equal(b.targets[0].after.annulled, true);
  });

  it("an official rectification recorded: another key in the document blocks Alternativas", () => {
    const a = analyzeItem(item({}, { answers: ANSWERS(0) }), ctx(undefined, { officialKeyChanged: new Set([5001]) }), NO_DUP);
    assert.ok(codes(a).includes("KEY_REVERT_OFFICIAL"));
    assert.equal(isWritable(a, "ambos"), false);
    assert.equal(a.targets[0].keyChange, false, "the registered key stays");
    // the same key as registered is no problem
    assert.equal(analyzeItem(item(), ctx(undefined, { officialKeyChanged: new Set([5001]) }), NO_DUP).status, "sem_alteracoes");
  });

  it("every copy changes together: one copy's page with a draft holds the whole question", () => {
    const e = exam({ copies: [{ questionId: 5001, pageId: 100, content: live() }, { questionId: 5002, pageId: 101, content: live() }] });
    const c = ctx([e]);
    c.pages.set(101, page(101, { hasDraft: true }));
    const a = analyzeItem(item({}, { explanation_html: "<h4>Comentário:</h4>\n<p>Novo.</p>" }), c, NO_DUP);
    assert.equal(a.status, "conferencia");
    assert.ok(codes(a).includes("PAGE_HAS_DRAFT"));
    assert.equal(isWritable(a, "ambos"), false);
  });
});

describe("new questions keep their whole registration", () => {
  it("a secondary topic that is not found stops the new question", () => {
    const a = analyzeItem(
      item({ edition: "2026.2", number: 7, classification: { area: "Clínica Médica", specialty: "Pneumologia", topic: "DPOC", secondary: ["Inexistente"], raw: "" } }, { question: HEADER(7, "2026.2") + STEM }),
      ctx(),
      NO_DUP,
    );
    assert.ok(codes(a).includes("SECONDARY_TOPIC_NOT_FOUND"));
    assert.equal(isWritable(a, "ambos"), false);
  });
});
