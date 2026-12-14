/**
 * flashcards (importação I5): Karina's card layout and the labelled one, the HTML builder, the analysis against a
 * published deck (identity topic -> group -> card by its question), the deck payload and the bilingual issue texts.
 * Documents are synthetic (hand-made blocks): no real content in the repo.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { DocxBlock, DocxDocument, DocxParagraph, DocxRun, DocxTable } from "@/lib/import/docx-reader";
import {
  FC_ISSUE_SEVERITY,
  FC_TEMPLATE_ID,
  FC_TEMPLATE_VERSION,
  buildFcCard,
  fcPlain,
  fcSame,
  parseFlashcards,
  validateFcCard,
  type FcParsedFile,
  type ImportIssue,
  type ParsedFcCard,
} from "@/lib/import/flashcards";
import {
  FC_ANALYSIS_ISSUES,
  analyzeFcFile,
  buildFcDeckPayload,
  fcDistribution,
  fcSelectedByDefault,
  fcSimilarity,
  isFcWritable,
  type FcChoice,
  type FcContext,
  type FcDeckEntry,
  type FcParsedItem,
} from "@/lib/import/analise-flashcards";
import type { DraftPayload } from "@/lib/content-drafts/shared";

// ───────────────────────────── helpers ─────────────────────────────

const seen = new Set<string>();
const observe = (...lists: (ImportIssue[] | undefined)[]) => {
  for (const l of lists) for (const i of l ?? []) seen.add(i.code);
};
function par(style: string, content: string | (string | DocxRun)[], extra: { numbered?: boolean; images?: DocxParagraph["images"]; unsupported?: string[] } = {}): DocxParagraph {
  const runs: DocxRun[] = (Array.isArray(content) ? content : [content]).map((c) => (typeof c === "string" ? { text: c } : c));
  return { kind: "p", index: 0, style, styleId: null, numbered: extra.numbered ?? false, listFormat: null, runs, text: runs.map((r) => r.text).join(""), images: extra.images ?? [], unsupported: extra.unsupported ?? [] };
}
const b = (text: string): DocxRun => ({ text, bold: true });
const em = (text: string): DocxRun => ({ text, italic: true });
const H = (t: string) => par("Heading2", t);
const N = (t: string | (string | DocxRun)[]) => par("Normal", t);
const E = () => par("Normal", "");
function tbl(): DocxTable {
  return { kind: "table", index: 0, rows: [{ cells: [{ paragraphs: [par("Normal", "x")], tables: [] }] }] };
}
function doc(blocks: DocxBlock[], o: Partial<DocxDocument> = {}): DocxDocument {
  const fixed = blocks.map((x, i) => ({ ...x, index: i }) as DocxBlock);
  return { blocks: fixed, trackedChanges: 0, tableLayoutRevisions: 0, comments: 0, unsupported: [], ...o } as DocxDocument;
}
const parse = (blocks: DocxBlock[], o?: Partial<DocxDocument>): FcParsedFile => {
  const pf = parseFlashcards(doc(blocks, o));
  observe(pf.fileIssues);
  for (const c of pf.cards) observe(c.issues);
  return pf;
};
const codes = (l: ImportIssue[]) => l.map((i) => i.code);
const text = (segs: { t: string }[]) => segs.map((s) => s.t).join("");

/** A topic in Karina's delivery layout. */
function topic(spec: string, subject: string, cards: [string, string][], file: string | null = "x.md"): DocxBlock[] {
  const out: DocxBlock[] = [];
  if (file) out.push(H(`===FILE: ${file}===`));
  out.push(H(`specialty: ${spec} subject: ${subject}`));
  cards.forEach(([q, a], i) => out.push(H(`Card ${i + 1}`), N(q), E(), N(a)));
  return out;
}

// ───────────────────────────── the reader ─────────────────────────────

describe("flashcards: Karina's delivery layout", () => {
  it("reads the file marker, the topic line, the cards (question, empty paragraph, answer)", () => {
    const pf = parse(topic("pneumologia", "Asma", [["Qual é a pergunta?", "Esta é a resposta."], ["Outra pergunta?", "Outra resposta."]], "asma.md"));
    assert.equal(pf.cards.length, 2);
    assert.equal(pf.topics.length, 1);
    assert.deepEqual(pf.topics[0], { file: "asma.md", specialty: "pneumologia", subject: "Asma", cards: 2 });
    assert.equal(pf.cards[0].specialty, "pneumologia");
    assert.equal(pf.cards[0].subject, "Asma");
    assert.equal(pf.cards[0].number, 1);
    assert.equal(pf.cards[0].file, "asma.md");
    assert.equal(text(pf.cards[0].front), "Qual é a pergunta?");
    assert.equal(text(pf.cards[0].back), "Esta é a resposta.");
    assert.equal(pf.cards[0].tip, null);
    assert.deepEqual(pf.cards.map((c) => c.seq), [1, 2]);
    assert.deepEqual(pf.fileIssues, []);
    assert.equal(pf.templateVersion, null);
  });

  it("reads several topics (a batch), the file marker being optional, and keeps each card under its topic", () => {
    const pf = parse([...topic("pneumologia", "Asma", [["P1?", "R1"]]), ...topic("cardiologia", "Valvopatias", [["P2?", "R2"], ["P3?", "R3"]], null)]);
    assert.deepEqual(pf.topics.map((t) => [t.specialty, t.subject, t.cards]), [["pneumologia", "Asma", 1], ["cardiologia", "Valvopatias", 2]]);
    assert.equal(pf.cards[2].specialty, "cardiologia");
    assert.equal(pf.cards[2].file, "x.md"); // the marker stays in force until the next one
    assert.deepEqual(pf.cards.map((c) => c.seq), [1, 2, 3]);
  });

  it("reads the specialty and the subject on two lines, and the template line", () => {
    const pf = parse([N(`Modelo ${FC_TEMPLATE_ID} · versão ${FC_TEMPLATE_VERSION} · Flashcards`), H("specialty: pneumologia"), H("subject: Asma"), H("Card 1"), N("P?"), E(), N("R.")]);
    assert.equal(pf.templateId, "MHS-FC");
    assert.equal(pf.templateVersion, 1);
    assert.equal(pf.cards.length, 1);
    assert.equal(pf.cards[0].subject, "Asma");
    assert.deepEqual(pf.fileIssues, []);
  });

  it("an unknown template version is a notice, not a refusal", () => {
    const pf = parse([N("Modelo MHS-FC · versão 9"), ...topic("pneumologia", "Asma", [["P?", "R"]])]);
    assert.deepEqual(codes(pf.fileIssues), ["TEMPLATE_VERSION_UNKNOWN"]);
    assert.equal(pf.cards.length, 1);
  });
});

describe("flashcards: labels, tip and structure", () => {
  it("reads the old Pergunta:/Resposta: labels and Dica:, with several paragraphs per part", () => {
    const pf = parse([
      H("specialty: pneumologia subject: Asma"),
      H("Card 1"),
      N("Pergunta: Qual é a conduta?"),
      N("Resposta: Primeiro parágrafo."),
      N("Segundo parágrafo."),
      N("Dica: lembre do X."),
    ]);
    const c = pf.cards[0];
    assert.equal(text(c.front), "Qual é a conduta?");
    assert.equal(text(c.back), "Primeiro parágrafo.\nSegundo parágrafo.");
    assert.equal(text(c.tip ?? []), "lembre do X.");
    assert.ok(codes(c.issues).includes("LABEL_READ"));
    assert.ok(codes(c.issues).includes("MULTI_PARAGRAPH_JOINED"));
  });

  it("without labels a card has exactly two text paragraphs: one is too few, three are too many", () => {
    const few = parse([H("specialty: a subject: B"), H("Card 1"), N("só a pergunta")]);
    assert.ok(codes(few.cards[0].issues).includes("CARD_TOO_FEW_PARAGRAPHS"));
    assert.ok(codes(few.cards[0].issues).includes("BACK_EMPTY"));
    const many = parse([H("specialty: a subject: B"), H("Card 1"), N("p"), N("r"), N("s")]);
    assert.ok(codes(many.cards[0].issues).includes("CARD_TOO_MANY_PARAGRAPHS"));
  });

  it("text before the first label is an error", () => {
    const pf = parse([H("specialty: a subject: B"), H("Card 1"), N("solto"), N("Pergunta: P?"), N("Resposta: R")]);
    assert.ok(codes(pf.cards[0].issues).includes("CARD_TEXT_BEFORE_LABEL"));
  });

  it("a card with no topic line before it is an error naming the card", () => {
    const pf = parse([H("Card 7"), N("P?"), E(), N("R")]);
    assert.ok(codes(pf.cards[0].issues).includes("TOPIC_MISSING"));
    assert.equal(pf.cards[0].number, 7);
  });

  it("a document with no card says so", () => {
    const pf = parse([N("um título qualquer")]);
    assert.deepEqual(codes(pf.fileIssues), ["NO_CARDS"]);
    assert.equal(pf.ignored.length, 1);
  });

  it("tracked changes refuse the file", () => {
    const pf = parse(topic("a", "B", [["P?", "R"]]), { trackedChanges: 3 });
    assert.ok(codes(pf.fileIssues).includes("TRACKED_CHANGES"));
  });

  it("the blank model's bracketed placeholders are never content", () => {
    const pf = parse(topic("[especialidade]", "[tema]", [["[pergunta do cartão]", "[resposta do cartão]"]]));
    const c = pf.cards[0];
    assert.ok(codes(c.issues).filter((x) => x === "PLACEHOLDER_LEFT").length >= 3);
    const r = buildFcCard(c);
    assert.ok(!r.ok && codes(r.errors).includes("PLACEHOLDER_LEFT"));
  });
});

describe("flashcards: what is not text", () => {
  it("lists a table, an image, an automatic list and an unsupported object on the card", () => {
    const img = { name: "i.png", contentType: "image/png", sha256: "a".repeat(64), size: 1, bytes: new Uint8Array([1]) };
    const pf = parse([
      H("specialty: a subject: B"),
      H("Card 1"),
      N("P?"),
      tbl(),
      par("Normal", "R", { numbered: true, images: [img], unsupported: ["textbox"] }),
    ], { unsupported: [{ index: 4, what: "textbox" }] });
    const c = codes(pf.cards[0].issues);
    assert.ok(c.includes("TABLE_IN_CARD"));
    assert.ok(c.includes("IMAGE_NOT_IMPORTED"));
    assert.ok(c.includes("AUTO_LIST"));
    assert.ok(c.includes("UNSUPPORTED_OBJECT"));
  });

  it("ignores Referências and internal sections, and lists them", () => {
    const pf = parse([
      ...topic("a", "B", [["P?", "R"]]),
      N("Referências"),
      N("GOLD 2027. Diretriz."),
      N("Observações internas: não publicar"),
    ]);
    assert.equal(pf.cards.length, 1);
    assert.equal(text(pf.cards[0].back), "R");
    assert.equal(pf.ignored.filter((i) => i.kind === "referencias" || i.kind === "interno").length, 3);
  });

  it("a whole-paragraph bold is reproduced like a partial one (Karina 2026-12-14); every format is kept", () => {
    const pf = parse([
      H("specialty: a subject: B"),
      H("Card 1"),
      N([b("Pergunta toda em negrito?")]),
      E(),
      N(["Resposta com ", b("parte"), " em negrito e ", em("itálico"), "."]),
    ]);
    const c = pf.cards[0];
    assert.deepEqual(codes(c.issues), []);
    assert.deepEqual(c.front, [{ t: "Pergunta toda em negrito?", b: true }]);
    const r = buildFcCard(c);
    assert.ok(r.ok);
    assert.equal(r.ok && r.built.front, "<strong>Pergunta toda em negrito?</strong>");
    assert.equal(r.ok && r.built.back, "Resposta com <strong>parte</strong> em negrito e <em>itálico</em>.");
  });

  it("an answer and a tip entirely in bold, with the labels, keep their bold; the label's own bold is not part of the text", () => {
    const pf = parse([
      H("specialty: a subject: B"),
      H("Card 1"),
      N([b("Pergunta: "), "Qual?"]),
      N([b("Resposta: "), b("Toda em negrito.")]),
      N([b("Dica: Dica toda em negrito.")]),
    ]);
    const c = pf.cards[0];
    assert.deepEqual(c.issues.filter((i) => i.code !== "LABEL_READ"), []);
    const r = buildFcCard(c);
    assert.ok(r.ok);
    assert.equal(r.ok && r.built.front, "Qual?");
    assert.equal(r.ok && r.built.back, "<strong>Toda em negrito.</strong>");
    assert.equal(r.ok && r.built.tip, "<strong>Dica toda em negrito.</strong>");
  });

  it("a bold that comes only from the paragraph's style is the card's bold too", () => {
    const pf = parse([H("specialty: a subject: B"), H("Card 1"), N("Pergunta?"), E(), N([{ text: "Resposta em estilo negrito.", bold: true, styleBold: true }])]);
    const r = buildFcCard(pf.cards[0]);
    assert.ok(r.ok);
    assert.equal(r.ok && r.built.back, "<strong>Resposta em estilo negrito.</strong>");
  });
});

// ───────────────────────────── the builder ─────────────────────────────

const card = (over: Partial<ParsedFcCard> = {}): ParsedFcCard => ({
  seq: 1,
  file: null,
  specialty: "pneumologia",
  subject: "Asma",
  number: 1,
  front: [{ t: "Pergunta?" }],
  back: [{ t: "Resposta." }],
  tip: null,
  blockIndex: 0,
  issues: [],
  ...over,
});

describe("flashcards: validation and HTML builder", () => {
  it("escapes & < > and keeps the text word for word", () => {
    const r = buildFcCard(card({ front: [{ t: "PaCO2 < 45 & SpO2 > 90?" }] }));
    assert.ok(r.ok);
    assert.equal(r.ok && r.built.front, "PaCO2 &lt; 45 &amp; SpO2 &gt; 90?");
    assert.equal(fcPlain(r.ok ? r.built.front : ""), "PaCO2 < 45 & SpO2 > 90?");
  });

  it("refuses HTML-looking text, empty parts, over-long parts and control characters", () => {
    const html = buildFcCard(card({ back: [{ t: "veja <script>x</script>" }] }));
    assert.ok(!html.ok && codes(html.errors).includes("HTML_LIKE_TEXT"));
    const empty = buildFcCard(card({ front: [{ t: "  " }] }));
    assert.ok(!empty.ok && codes(empty.errors).includes("FRONT_EMPTY"));
    const long = buildFcCard(card({ front: [{ t: "x".repeat(1500) }] }));
    assert.ok(!long.ok && codes(long.errors).includes("TEXT_TOO_LONG"));
    const ctrl = buildFcCard(card({ back: [{ t: "a\u0001b" }] }));
    assert.ok(!ctrl.ok && codes(ctrl.errors).includes("TEXT_INVALID"));
  });

  it("validateFcCard accepts what the parser produces and refuses anything else", () => {
    const pf = parse(topic("pneumologia", "Asma", [["P?", "R"]]));
    assert.ok(validateFcCard(JSON.parse(JSON.stringify(pf.cards[0]))).value);
    assert.equal(validateFcCard(null).value, null);
    assert.equal(validateFcCard({ ...card(), seq: 0 }).value, null);
    assert.equal(validateFcCard({ ...card(), front: "texto solto" }).value, null);
    assert.equal(validateFcCard({ ...card(), specialty: "a".repeat(500) }).value, null);
    // unknown issue codes sent by the browser are dropped
    const v = validateFcCard({ ...card(), issues: [{ code: "NOPE" }, { code: "AUTO_LIST", params: { number: 1, x: { y: 1 } } }] });
    assert.deepEqual(v.value?.issues, [{ code: "AUTO_LIST", params: { number: 1 } }]);
  });

  it("fcPlain / fcSame: a lone <p> wrapper, entities and spacing are not differences; formats and words are", () => {
    assert.equal(fcPlain("<p>Texto &amp; mais</p>"), "Texto & mais");
    assert.ok(fcSame("<p>Igual.</p>", "Igual."));
    assert.ok(fcSame("Dois  espaços", "Dois espaços"));
    assert.ok(!fcSame("Igual.", "Igual?"));
    assert.ok(!fcSame("Texto", "<strong>Texto</strong>"));
    assert.ok(fcSame("l&#x27;eau", "l'eau"));
    assert.ok(!fcSame(null, "x"));
    assert.ok(fcSame(null, ""));
  });
});

// ───────────────────────────── the analysis ─────────────────────────────

const DECK_ID = 3799;
function deck(over: Partial<FcDeckEntry> = {}): FcDeckEntry {
  return {
    id: DECK_ID,
    slug: "pneumologia-flashcards",
    title: "Pneumologia Flashcards",
    status: "publish",
    specialty: "Pneumologia",
    eligible: true,
    hasDraft: false,
    groups: [
      { id: 121, key: "121", label: "Abscesso Pulmonar", position: 1, audiocardLessonId: 1593 },
      { id: 184, key: "184", label: "Asma", position: 2, audiocardLessonId: null },
      { id: 90, key: "90", label: "Derrame Pleural", position: 3, audiocardLessonId: null },
    ],
    cards: [
      { id: 1, groupKey: "121", position: 1, text: "Qual apresentação clínica é típica de abscesso pulmonar?", answer: "Febre e tosse produtiva.", tip: null, imageUrl: null },
      { id: 2, groupKey: "184", position: 1, text: "O que sugere asma agravada pelo trabalho?", answer: "Piora no trabalho.", tip: null, imageUrl: null },
      { id: 3, groupKey: "184", position: 2, text: "Quais achados sugerem asma mal controlada?", answer: "<p>Sintomas frequentes.</p>", tip: null, imageUrl: null },
      { id: 4, groupKey: "184", position: 3, text: "O que revisar antes de aumentar a etapa do tratamento?", answer: "Adesão e técnica inalatória.", tip: "Revise primeiro." , imageUrl: null },
      { id: 5, groupKey: "90", position: 1, text: "Qual é o critério de Light?", answer: "Proteína e LDH.", tip: null, imageUrl: null },
    ],
    freeIds: new Set([2]),
    ...over,
  };
}
const ctxOf = (d: FcDeckEntry = deck()): FcContext => {
  const decks = new Map<string, FcDeckEntry>();
  for (const k of ["pneumologia", "Pneumologia"]) decks.set(k.toLowerCase(), d);
  return { decks };
};
const items = (cards: ParsedFcCard[]): FcParsedItem[] =>
  cards.map((parsed) => {
    const r = buildFcCard(parsed);
    return r.ok ? { parsed, built: r.built, buildErrors: [] } : { parsed, built: null, buildErrors: r.errors };
  });
const mk = (seq: number, subject: string, q: string, a: string, over: Partial<ParsedFcCard> = {}): ParsedFcCard => card({ seq, number: seq, subject, front: [{ t: q }], back: [{ t: a }], ...over });
const run = (cards: ParsedFcCard[], choices: FcChoice[] = [], d?: FcDeckEntry) => {
  const out = analyzeFcFile(items(cards), ctxOf(d), new Map(choices.map((c) => [c.seq, c])));
  for (const a of out) observe(a.issues.map((i) => i.issue));
  return out;
};
const codesOf = (a: { issues: { issue: ImportIssue }[] }) => a.issues.map((i) => i.issue.code);

describe("flashcards: analysis", () => {
  it("the same question and answer is 'sem alterações' (a lone <p> wrapper is not a difference) and writes nothing", () => {
    const [a, b2] = run([mk(1, "Asma", "O que sugere asma agravada pelo trabalho?", "Piora no trabalho."), mk(2, "Asma", "Quais achados sugerem asma mal controlada?", "Sintomas frequentes.")]);
    assert.equal(a.status, "sem_alteracoes");
    assert.equal(b2.status, "sem_alteracoes");
    assert.equal(a.target?.cardId, 2);
    assert.deepEqual(a.target?.changed, []);
    assert.equal(isFcWritable(a), false);
    assert.equal(isFcWritable(b2), false);
  });

  it("same question, other answer: 'alterado', only the answer, in the same card", () => {
    const [a] = run([mk(1, "Asma", "Quais achados sugerem asma mal controlada?", "Sintomas frequentes e despertares noturnos.")]);
    assert.equal(a.status, "alterado");
    assert.deepEqual(a.target?.changed, ["resposta"]);
    assert.equal(a.target?.cardId, 3);
    assert.equal(a.target?.position, 2);
    assert.ok(isFcWritable(a) && fcSelectedByDefault(a));
  });

  it("the tip: kept when the file has none, changed when it brings another", () => {
    const [kept] = run([mk(1, "Asma", "O que revisar antes de aumentar a etapa do tratamento?", "Adesão e técnica inalatória.")]);
    assert.equal(kept.status, "sem_alteracoes");
    assert.ok(codesOf(kept).includes("TIP_KEPT"));
    const [changed] = run([mk(1, "Asma", "O que revisar antes de aumentar a etapa do tratamento?", "Adesão e técnica inalatória.", { tip: [{ t: "Outra dica." }] })]);
    assert.equal(changed.status, "alterado");
    assert.deepEqual(changed.target?.changed, ["dica"]);
  });

  it("a topic is found ignoring case, accents and punctuation", () => {
    const [a] = run([mk(1, "abscesso  pulmonar!", "Qual apresentação clínica é típica de abscesso pulmonar?", "Febre e tosse produtiva.")]);
    assert.equal(a.status, "sem_alteracoes");
    assert.equal(a.group?.id, 121);
  });

  it("a reworded question is 'conferência' with the similar cards as candidates, never decided alone", () => {
    const [a] = run([mk(1, "Asma", "O que sugere asma agravada pelo trabalho em um paciente?", "Piora com exposição.")]);
    assert.equal(a.status, "conferencia");
    assert.equal(a.needs, "card");
    assert.ok(codesOf(a).includes("FRONT_CHANGED"));
    assert.equal(a.candidates[0].cardId, 2);
    assert.ok(a.candidates[0].similarity >= 50);
    assert.equal(a.target, null);
    assert.equal(isFcWritable(a), false);
  });

  it("picking the candidate replaces its question and answer in the same card; picking 'new' adds a card", () => {
    const base = mk(1, "Asma", "O que sugere asma agravada pelo trabalho em um paciente?", "Piora com exposição.");
    const [picked] = run([base], [{ seq: 1, include: true, cardId: 2 }]);
    assert.equal(picked.status, "alterado");
    assert.equal(picked.target?.cardId, 2);
    assert.deepEqual(picked.target?.changed, ["pergunta", "resposta"]);
    assert.ok(picked.target?.inFreeDeck);
    assert.ok(codesOf(picked).includes("FREE_DECK_CARD"));
    const [fresh] = run([base], [{ seq: 1, include: true, cardId: "new" }]);
    assert.equal(fresh.status, "novo");
    assert.equal(fresh.target?.cardId, null);
    assert.equal(fresh.target?.position, 4);
  });

  it("a question like no card is a new one, appended at the end of its group; absent cards are left alone", () => {
    const out = run([mk(1, "Asma", "Qual é a duração mínima do uso de corticoide oral?", "Cinco a sete dias."), mk(2, "Asma", "Quando indicar biológico na asma grave?", "Quando persiste descontrolada.")]);
    assert.deepEqual(out.map((a) => a.status), ["novo", "novo"]);
    assert.deepEqual(out.map((a) => a.target?.position), [4, 4]); // both land after the last card; the payload keeps the file's order
    const dist = fcDistribution(out, ctxOf());
    assert.equal(dist.length, 1);
    assert.equal(dist[0].absent, 3); // the three published cards of the group the file does not mention
  });

  it("two cards left over (one question, one card) with no similar words are still offered as 'reworded'", () => {
    const [a] = run([mk(1, "Derrame Pleural", "Como diferenciar exsudato de transudato?", "Pelos critérios.")]);
    assert.equal(a.status, "conferencia");
    assert.equal(a.candidates.length, 1);
    assert.equal(a.candidates[0].cardId, 5);
  });

  it("a topic that is not a group of the deck: the admin picks one of the deck's groups; nothing is created", () => {
    const c = mk(1, "Tosse crônica", "Qual é a conduta?", "Investigar.");
    const [a] = run([c]);
    assert.equal(a.status, "conferencia");
    assert.equal(a.needs, "group");
    assert.ok(codesOf(a).includes("GROUP_NOT_FOUND"));
    assert.deepEqual(a.groupCandidates.map((g) => g.id).sort(), [121, 184, 90].sort());
    assert.equal(a.target, null);
    const [r] = run([c], [{ seq: 1, include: true, groupId: 184 }]);
    assert.equal(r.group?.id, 184);
    assert.ok(codesOf(r).includes("CHOSEN_GROUP"));
    assert.equal(r.status, "novo");
    assert.equal(r.target?.groupId, 184);
    // a group that is not the deck's is ignored
    const [bad] = run([c], [{ seq: 1, include: true, groupId: 99999 }]);
    assert.equal(bad.needs, "group");
  });

  it("a specialty without a deck is an identification error", () => {
    const [a] = run([mk(1, "Asma", "P?", "R", { specialty: "astrologia" })]);
    assert.equal(a.status, "erro");
    assert.ok(codesOf(a).includes("SPECIALTY_NOT_FOUND"));
  });

  it("the same question twice in a topic of the file: the second is an error", () => {
    const [a, b2] = run([mk(1, "Asma", "Quais achados sugerem asma mal controlada?", "Sintomas frequentes e outros."), mk(2, "Asma", "Quais achados sugerem asma mal controlada?", "Outra resposta.")]);
    assert.equal(a.status, "alterado");
    assert.equal(b2.status, "erro");
    assert.ok(codesOf(b2).includes("DUPLICATE_IN_FILE"));
  });

  it("a deck with a draft in progress is never written (the card stays out, with a notice)", () => {
    const [a] = run([mk(1, "Asma", "Quais achados sugerem asma mal controlada?", "Outra.")], [], deck({ hasDraft: true }));
    assert.equal(a.status, "conferencia");
    assert.equal(a.target?.skipped, "PAGE_HAS_DRAFT");
    assert.equal(isFcWritable(a), false);
    const [n] = run([mk(1, "Asma", "Quais achados sugerem asma mal controlada?", "Outra.")], [], deck({ eligible: false }));
    assert.equal(n.target?.skipped, "PAGE_NOT_ELIGIBLE");
  });

  it("a group with an AudioCard says its transcript is regenerated (the audio is untouched)", () => {
    const [a] = run([mk(1, "Abscesso Pulmonar", "Qual apresentação clínica é típica de abscesso pulmonar?", "Outra resposta.")]);
    assert.ok(codesOf(a).includes("AUDIOCARD_TRANSCRIPT"));
    const [s] = run([mk(1, "Abscesso Pulmonar", "Qual apresentação clínica é típica de abscesso pulmonar?", "Febre e tosse produtiva.")]);
    assert.ok(!codesOf(s).includes("AUDIOCARD_TRANSCRIPT"));
  });

  it("two published cards with the same question: the admin picks", () => {
    const d = deck();
    d.cards.push({ id: 6, groupKey: "184", position: 4, text: "Quais achados sugerem asma mal controlada?", answer: "Outro", tip: null, imageUrl: null });
    const [a] = run([mk(1, "Asma", "Quais achados sugerem asma mal controlada?", "Sintomas frequentes.")], [], d);
    assert.equal(a.needs, "card");
    assert.ok(codesOf(a).includes("AMBIGUOUS_LIVE"));
    const [p] = run([mk(1, "Asma", "Quais achados sugerem asma mal controlada?", "Sintomas frequentes.")], [{ seq: 1, include: true, cardId: 6 }], d);
    assert.equal(p.target?.cardId, 6);
  });

  it("a card with a parse or build error is an error and writes nothing", () => {
    const [a] = run([mk(1, "Asma", "P?", "R", { issues: [{ code: "TABLE_IN_CARD", params: { number: 1, count: 1 } }] })]);
    assert.equal(a.status, "erro");
    assert.equal(isFcWritable(a), false);
    const [c] = run([mk(1, "Asma", "Quais achados sugerem asma mal controlada?", "Outra.", { issues: [{ code: "IMAGE_NOT_IMPORTED", params: { number: 1, count: 1 } }] })]);
    assert.equal(c.status, "conferencia");
    assert.equal(isFcWritable(c), true);
    assert.equal(fcSelectedByDefault(c), false);
  });

  it("similarity counts words in common", () => {
    assert.equal(fcSimilarity("a b c", "a b c"), 1);
    assert.equal(fcSimilarity("a b", "c d"), 0);
    assert.ok(fcSimilarity("Qual o tratamento da asma?", "Qual o tratamento inicial da asma grave?") > 0.6);
  });
});

// ───────────────────────────── the deck's draft ─────────────────────────────

describe("flashcards: the deck payload", () => {
  const live: DraftPayload = {
    page: { slug: "pneumologia-flashcards", title: "Pneumologia Flashcards", status: "publish" } as DraftPayload["page"],
    lessons: [],
    groups: [
      { id: 121, key: "121", label: "Abscesso Pulmonar" },
      { id: 184, key: "184", label: "Asma" },
      { id: 90, key: "90", label: "Derrame Pleural" },
    ],
    cards: deck().cards.map((c) => ({ id: c.id, group_key: c.groupKey, text: c.text, answer: c.answer, image_url: null, tip: c.tip })),
  };

  it("changes cards in place and appends new ones at the end of their group; groups, ids and the other cards stay", () => {
    const out = run([
      mk(1, "Asma", "Quais achados sugerem asma mal controlada?", "Sintomas e despertares."),
      mk(2, "Asma", "Pergunta nova um?", "Resposta nova um."),
      mk(3, "Abscesso Pulmonar", "Pergunta nova dois?", "Resposta nova dois."),
      mk(4, "Derrame Pleural", "Pergunta nova três?", "Resposta nova três.", { tip: [{ t: "Dica." }] }),
      mk(5, "Asma", "Pergunta nova quatro?", "Resposta nova quatro."),
      mk(6, "Abscesso Pulmonar", "Pergunta nova cinco?", "Resposta nova cinco."),
      mk(7, "Derrame Pleural", "Pergunta nova seis?", "Resposta nova seis."),
    ]).filter(isFcWritable);
    assert.equal(out.length, 7);
    const p = buildFcDeckPayload(live, out);
    assert.deepEqual(p.groups, live.groups);
    assert.deepEqual(
      p.cards!.map((c) => [c.id, c.group_key]),
      [[1, "121"], [null, "121"], [null, "121"], [2, "184"], [3, "184"], [4, "184"], [null, "184"], [null, "184"], [5, "90"], [null, "90"], [null, "90"]],
    );
    // the existing cards that are not changed are byte for byte the published ones
    assert.deepEqual(p.cards!.filter((c) => c.id === 1 || c.id === 2 || c.id === 4 || c.id === 5), live.cards!.filter((c) => [1, 2, 4, 5].includes(c.id as number)));
    assert.equal(p.cards!.find((c) => c.id === 3)!.answer, "Sintomas e despertares.");
    // new cards in the order of the file, with the tip when the file had one
    assert.deepEqual(p.cards!.filter((c) => c.id == null).map((c) => c.text), ["Pergunta nova dois?", "Pergunta nova cinco?", "Pergunta nova um?", "Pergunta nova quatro?", "Pergunta nova três?", "Pergunta nova seis?"]);
    assert.equal(p.cards!.find((c) => c.text === "Pergunta nova três?")!.tip, "Dica.");
    // the input is not mutated
    assert.equal(live.cards!.length, 5);
  });

  it("a card that is not on the deck refuses the draft", () => {
    const [a] = run([mk(1, "Asma", "Quais achados sugerem asma mal controlada?", "Outra.")]);
    const stale = { ...live, cards: live.cards!.filter((c) => c.id !== 3) };
    assert.throws(() => buildFcDeckPayload(stale, [a]));
  });
});

// ───────────────────────────── the texts ─────────────────────────────

describe("flashcards: bilingual texts", () => {
  const ptBR = JSON.parse(readFileSync(new URL("../src/locales/admin/pt-BR.json", import.meta.url), "utf8")).importacao;
  const en = JSON.parse(readFileSync(new URL("../src/locales/admin/en.json", import.meta.url), "utf8")).importacao;
  const allCodes = [...Object.keys(FC_ISSUE_SEVERITY), ...Object.keys(FC_ANALYSIS_ISSUES)];

  it("every code has an admin text in Portuguese and English, with the same placeholders", () => {
    for (const code of allCodes) {
      const p = ptBR.flashcards.issues[code];
      const e = en.flashcards.issues[code];
      assert.ok(p && e, code);
      const ph = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort().join(",");
      assert.equal(ph(p), ph(e), code);
    }
    assert.deepEqual(Object.keys(ptBR.flashcards.issues).filter((c) => !allCodes.includes(c)), []);
  });

  it("the two languages have the same keys under importacao.flashcards", () => {
    const keys = (o: unknown, pre = ""): string[] => (o && typeof o === "object" ? Object.entries(o).flatMap(([k, v]) => keys(v, `${pre}${k}.`)) : [pre]);
    assert.deepEqual(keys(ptBR.flashcards).sort(), keys(en.flashcards).sort());
  });

  it("the tokens used by the issues exist", () => {
    for (const w of ["front", "back", "tip", "topic"]) assert.ok(ptBR.flashcards.tokens.where[w] && en.flashcards.tokens.where[w]);
  });

  it("every code the tests above provoked is in the catalogue", () => {
    for (const c of seen) assert.ok(allCodes.includes(c), c);
  });
});
