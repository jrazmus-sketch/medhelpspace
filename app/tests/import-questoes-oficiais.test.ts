/**
 * questoes-oficiais: recognition of the three real layouts, every issue code, and the HTML builder.
 * Documents are synthetic (hand-made blocks, or a .docx built in the test with fflate): no real content in the repo.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import { readDocx, type DocxBlock, type DocxDocument, type DocxImage, type DocxParagraph, type DocxRun, type DocxTable } from "@/lib/import/docx-reader";
import {
  buildOfficialQuestion,
  canonicalSectionTitle,
  withInternalLetter,
  ISSUE_CODES,
  ISSUE_SEVERITY,
  isValidEdition,
  OFFICIAL_SECTION_TITLES,
  officialHeader,
  parseOfficialQuestions,
  TEMPLATE_ID,
  TEMPLATE_VERSION,
  type ImportIssue,
  type ParsedFile,
  type ParsedQuestion,
} from "@/lib/import/questoes-oficiais";

// ───────────────────────────── helpers ─────────────────────────────

const seen = new Set<string>();
const observe = (...lists: (ImportIssue[] | undefined)[]) => {
  for (const l of lists) for (const i of l ?? []) seen.add(i.code);
};
const observeFile = (pf: ParsedFile) => {
  observe(pf.fileErrors, pf.fileWarnings);
  for (const q of pf.questions) observe(q.errors, q.warnings, q.notices);
  return pf;
};

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function img(name = "image1.png", contentType = "image/png", bytes: Uint8Array = PNG): DocxImage {
  return { name, contentType, sha256: sha(bytes), size: bytes.length, bytes };
}

type PExtra = { numbered?: boolean; listFormat?: string | null; images?: DocxImage[]; unsupported?: string[]; styleId?: string | null };
/** A paragraph from runs (strings are plain runs). */
function par(style: string, content: string | (string | DocxRun)[], extra: PExtra = {}): DocxParagraph {
  const runs: DocxRun[] = (Array.isArray(content) ? content : [content]).map((c) => (typeof c === "string" ? { text: c } : c));
  return { kind: "p", index: 0, style, styleId: extra.styleId ?? null, numbered: extra.numbered ?? false, listFormat: extra.listFormat ?? null, runs, text: runs.map((r) => r.text).join(""), images: extra.images ?? [], unsupported: extra.unsupported ?? [] };
}
const b = (text: string): DocxRun => ({ text, bold: true });
const it_ = (text: string): DocxRun => ({ text, italic: true });
const br = (): DocxRun => ({ text: "\n", br: true });

function tbl(rows: (string | DocxParagraph[])[][], nested = false): DocxTable {
  return {
    kind: "table",
    index: 0,
    rows: rows.map((r) => ({ cells: r.map((c) => ({ paragraphs: typeof c === "string" ? [par("Normal", c)] : c, tables: nested ? [tbl([["inner"]])] : [] })) })),
  };
}

function doc(blocks: DocxBlock[], o: Partial<DocxDocument> = {}): DocxDocument {
  const fixed = blocks.map((x, i) => ({ ...x, index: i }) as DocxBlock);
  for (const x of fixed) if (x.kind === "table") for (const r of x.rows) for (const c of r.cells) for (const p of c.paragraphs) p.index = x.index;
  return { blocks: fixed, trackedChanges: 0, tableLayoutRevisions: 0, comments: 0, unsupported: [], ...o } as DocxDocument;
}
const parse = (blocks: DocxBlock[], o?: Partial<DocxDocument>) => observeFile(parseOfficialQuestions(doc(blocks, o)));
const codes = (l: ImportIssue[]) => l.map((i) => i.code);

/** Layout A (the 183 document). */
function layoutA(over: { heading?: string; cat?: string | null; stem?: DocxBlock[]; options?: string[]; answer?: string | null; comment?: DocxBlock[] } = {}): DocxBlock[] {
  const out: DocxBlock[] = [par("heading 1", over.heading ?? "Revalida 2020   ·   Questão 5")];
  if (over.cat !== null) out.push(par("Categoria", over.cat ?? "Pediatria  ·  Constipação Intestinal na Infância"));
  out.push(...(over.stem ?? [par("Corpo", "Uma criança com 6 anos."), par("Corpo", "A provável causa é")]));
  for (const o of over.options ?? ["A)  aganglionose congênita.", "B)  constipação funcional.", "C)  alergia alimentar.", "D)  hipotireoidismo."]) out.push(par("Opcao", o));
  if (over.answer !== null) out.push(par("Resposta", over.answer ?? "✔  Gabarito preliminar do Inep: (B) constipação funcional."));
  out.push(
    ...(over.comment ?? [
      par("Secao", "Comentário"),
      par("Anotacao", "A criança evacuava."),
      par("Secao", "PEGA REVALIDA:"),
      par("Anotacao", "❌  Fezes palpáveis."),
      par("Anotacao", "✔  Início recente."),
      par("Secao", "Resumo-chave"),
      par("Anotacao", "•  Resumo."),
    ]),
  );
  return out;
}

const one = (blocks: DocxBlock[], o?: Partial<DocxDocument>): ParsedQuestion => {
  const pf = parse(blocks, o);
  assert.equal(pf.questions.length, 1, JSON.stringify(pf.fileErrors));
  return pf.questions[0];
};
const built = (q: ParsedQuestion) => {
  const r = buildOfficialQuestion(q);
  observe(r.ok ? [] : r.errors);
  assert.ok(r.ok, JSON.stringify(r.ok ? null : r.errors));
  return r.built;
};

// ───────────────────────────── the three layouts ─────────────────────────────

describe("layout A (183 document): heading, Categoria, Corpo, Opcao, Resposta, Secao, Anotacao", () => {
  it("recognises every part and builds the exact HTML the question pages read", () => {
    const q = one(
      layoutA({
        stem: [par("Corpo", [{ text: "Linha 1 com & e <x>" }, br(), { text: "linha 2" }]), par("Corpo", "Qual é a causa?")],
        comment: [
          par("Secao", "Comentário"),
          par("Anotacao", ["Texto ", b("negrito"), b(" junto"), " e ", b("  "), "fim <b>."]),
          par("Secao", "Análise das alternativas incorretas"),
          par("Anotacao", "(A) Incorreta. Porque sim."),
          par("Secao", "PEGA REVALIDA:"),
          par("Anotacao", "❌  Primeiro."),
          par("Anotacao", "❌  Segundo."),
          par("Anotacao", "✔  Certo."),
          par("Secao", "Resumo-chave"),
          par("Anotacao", "•  Resumo um."),
          par("Anotacao", "•  Resumo dois."),
        ],
      }),
    );
    assert.equal(q.seq, 1);
    assert.equal(q.edition, "2020");
    assert.equal(q.number, 5);
    assert.equal(q.heading, "Revalida 2020   ·   Questão 5");
    assert.deepEqual(q.classification, { area: null, specialty: "Pediatria", topic: "Constipação Intestinal na Infância", secondary: [], raw: "Pediatria  ·  Constipação Intestinal na Infância" });
    assert.deepEqual(q.options.map((o) => o.letter), ["A", "B", "C", "D"]);
    assert.equal(q.options[1].text, "constipação funcional.");
    assert.equal(q.answerLine, "✔  Gabarito preliminar do Inep: (B) constipação funcional.");
    assert.equal(q.letter, "B");
    assert.equal(q.annulled, false);
    assert.deepEqual(q.sections.map((s) => s.title), ["Comentário:", "Análise das alternativas incorretas:", "PEGA REVALIDA:", "Resumo-chave:"]);
    assert.deepEqual([codes(q.errors), codes(q.warnings), codes(q.notices)], [[], [], []]);

    const r = built(q);
    assert.equal(
      r.question,
      '<h3><strong>Questão 5 · Revalida 2020</strong></h3>\n<p>Linha 1 com &amp; e &lt;x&gt;<br />linha 2</p>\n<p>Qual é a causa?</p>',
    );
    assert.deepEqual(r.answers, [
      { text: "<div><strong>(A) aganglionose congênita.</strong></div>", correct: false, feedback: "" },
      { text: "<div><strong>(B) constipação funcional.</strong></div>", correct: true, feedback: "" },
      { text: "<div><strong>(C) alergia alimentar.</strong></div>", correct: false, feedback: "" },
      { text: "<div><strong>(D) hipotireoidismo.</strong></div>", correct: false, feedback: "" },
    ]);
    assert.equal(
      r.explanation_html,
      [
        "<h4>Comentário:</h4>",
        "<p>Texto <strong>negrito junto</strong> e   fim &lt;b&gt;.</p>",
        "<h4>Análise das alternativas incorretas:</h4>",
        "<p>(A) Incorreta. Porque sim.</p>",
        "<h4>PEGA REVALIDA:</h4>",
        '<ul class="pega"><li>Primeiro.</li><li>Segundo.</li></ul>',
        '<ul class="certo"><li>Certo.</li></ul>',
        "<h4>Resumo-chave:</h4>",
        '<ul class="resumo"><li>Resumo um.</li><li>Resumo dois.</li></ul>',
      ].join("\n"),
    );
    assert.equal(r.image, null);
  });

  it("the old answer-line shapes: (X) letter, 'Letra preliminar: X.', a line break inside, annulled", () => {
    const a = one(layoutA({ answer: "✔  Alternativa correta: (D) hipotireoidismo." }));
    assert.deepEqual([a.letter, a.annulled], ["D", false]);
    const b2 = one(layoutA({ answer: "Questão anulada pelo Inep   ·   Letra preliminar: C." }));
    assert.deepEqual([b2.letter, b2.annulled], ["C", true]);
    // Template v2 wording (Karina 2026-12-11, 1a2671650ebba505) and the earlier one: same letter, same annulment.
    for (const answer of [
      "Gabarito: questão anulada pelo Inep — alternativa utilizada internamente para cadastro: (C)",
      "Gabarito: questão anulada pelo Inep — resposta para cadastro: (C)",
    ]) {
      const v = one(layoutA({ answer }));
      assert.deepEqual([v.letter, v.annulled], ["C", true]);
    }
    assert.ok(codes(b2.notices).includes("QUESTION_ANNULLED"));
    const withBreak = layoutA();
    withBreak[withBreak.findIndex((x) => x.kind === "p" && x.style === "Resposta")] = par("Resposta", ["✔  Alternativa correta: (A) aganglionose congênita.", br(), "Após recursos, o Inep alterou a letra de B para A."]);
    const c = one(withBreak);
    assert.deepEqual([c.letter, c.annulled], ["A", false]);
    assert.equal(c.answerLine, "✔  Alternativa correta: (A) aganglionose congênita. Após recursos, o Inep alterou a letra de B para A.");
    const ann = built(a);
    assert.match(ann.question, /^<h3><strong>Questão 5 · Revalida 2020<\/strong><\/h3>/);
    assert.match(built(b2).question, /^<h3><strong>Questão 5 · Revalida 2020 · Anulada<\/strong><\/h3>/);
  });

  it("a table and an image in the stem, kept in order", () => {
    const image = img();
    const q = one(
      layoutA({
        stem: [
          par("Corpo", "Veja o quadro."),
          tbl([["Exame", "Resultado"], ["", ""], ["HBsAg", [par("Normal", "Positivo"), par("Normal", "  "), par("Normal", "(reativo)")] as unknown as string]]),
          par("Normal", "", { images: [image] }),
          par("Corpo", "Qual a conduta?"),
        ],
      }),
    );
    assert.deepEqual(q.stem.map((s) => s.k), ["p", "table", "image", "p"]);
    assert.deepEqual(q.stem[1], { k: "table", rows: [["Exame", "Resultado"], ["HBsAg", "Positivo\n(reativo)"]] });
    const r = built(q);
    assert.equal(
      r.question,
      '<h3><strong>Questão 5 · Revalida 2020</strong></h3>\n<p>Veja o quadro.</p>\n<div class="quiz-table-wrap"><table class="quiz-table"><tr><th>Exame</th><th>Resultado</th></tr><tr><td>HBsAg</td><td>Positivo<br>(reativo)</td></tr></table></div>\n<p>Qual a conduta?</p>',
    );
    assert.deepEqual(r.image, { sha256: sha(PNG), name: "image1.png", contentType: "image/png" });
  });
});

describe("layout B (3 questions): Identificação, Title / Heading 1, Área e tema, Alternativa, Situação, Histórico, Intertítulo", () => {
  const blocksB = (): DocxBlock[] => [
    par("Identificação", "MEDHELPSPACE REVALIDA     /     2020     /     CADERNO 1"),
    par("Title", "Questão 32"),
    par("Área e tema", "Clínica Médica  ·  Infectologia  ·  Covid-19 na gestação"),
    par("Normal", ["Uma gestante com ", it_("swab"), " positivo."]),
    par("Normal", "Para essa paciente, deve-se"),
    par("Alternativa", ["(A)", { text: " " }, "fornecer atestado."]),
    par("Alternativa", "(B) interromper procedimentos."),
    par("Alternativa", "(C) agendar consulta."),
    par("Alternativa", "(D) evitar antitérmicos."),
    par("Situação", "Resposta para cadastro — Questão anulada"),
    par("Histórico", "Gabarito preliminar do Inep: (A). Anulação indicada na reprodução do definitivo."),
    par("Intertítulo", "🟪  Comentário"),
    par("Normal", ["Os sintomas começaram há cinco dias. ", b("Na prova, a letra A")]),
    par("Intertítulo", "Análise das alternativas"),
    par("Normal", "(A) O atestado formaliza o afastamento."),
    par("Intertítulo", "PEGA REVALIDA"),
    par("Lembrete", "❌  Cinco dias não encerram o isolamento."),
    par("Lembrete", "✔  Falta de ar exige avaliação."),
    par("Intertítulo", "Resumo-chave"),
    par("Lembrete", "🟣  O afastamento protege os contatos."),
    par("Identificação", "MEDHELPSPACE REVALIDA     /     2020     /     CADERNO 1"),
    par("heading 1", "Questão 57"),
    par("Área e tema", "Saúde Coletiva  ·  Atenção Básica  ·  Acolhimento"),
    par("Normal", "Em reunião da USF."),
    par("Alternativa", "(A) primeira"),
    par("Alternativa", "(B) segunda"),
    par("Situação", "Resposta para cadastro — Questão anulada"),
    par("Histórico", "Gabarito preliminar do Inep: (B). Anulação."),
    par("Intertítulo", "🟪  Comentário"),
    par("Normal", "Comentário curto."),
    par("Identificação", "MEDHELPSPACE REVALIDA     /     CONFERÊNCIA EDITORIAL"),
    par("heading 1", "Fontes das três questões"),
    par("Intertítulo", "Prova e gabaritos"),
    par("Crédito", "Inep. Revalida 2020, prova objetiva.", { unsupported: ["hyperlink"] }),
    par("Intertítulo", "Questão 32"),
    par("Crédito", "Ministério da Saúde. Manual."),
  ];

  it("edition and booklet from Identificação, letter from Histórico, annulled, appendix ignored", () => {
    const pf = parse(blocksB());
    assert.equal(pf.questions.length, 2);
    const [q1, q2] = pf.questions;
    assert.deepEqual([q1.edition, q1.number, q1.booklet], ["2020", 32, "Caderno 1"]);
    assert.deepEqual([q2.edition, q2.number, q2.booklet], ["2020", 57, "Caderno 1"]);
    assert.deepEqual(q1.classification, { area: "Clínica Médica", specialty: "Infectologia", topic: "Covid-19 na gestação", secondary: [], raw: "Clínica Médica  ·  Infectologia  ·  Covid-19 na gestação" });
    assert.deepEqual(q1.options.map((o) => [o.letter, o.text]), [["A", "fornecer atestado."], ["B", "interromper procedimentos."], ["C", "agendar consulta."], ["D", "evitar antitérmicos."]]);
    assert.deepEqual([q1.letter, q1.annulled], ["A", true]);
    assert.deepEqual([q2.letter, q2.annulled], ["B", true]);
    assert.deepEqual(q1.ignored, [{ what: "historico", text: "Gabarito preliminar do Inep: (A). Anulação indicada na reprodução do definitivo." }]);
    assert.deepEqual(codes(q1.notices).sort(), ["EDITION_FROM_IDENTIFICATION", "LETTER_FROM_HISTORICO", "QUESTION_ANNULLED"]);
    // italic in the stem is reproduced now (Karina 2026-12-11, point 4): no warning
    assert.deepEqual(codes(q1.warnings), []);
    assert.deepEqual(q1.sections.map((s) => s.title), ["Comentário:", "Análise das alternativas:", "PEGA REVALIDA:", "Resumo-chave:"]);
    assert.deepEqual(codes(q2.errors), []);
    // the appendix and the unused last Identificação are information, not questions
    assert.deepEqual(pf.ignoredBlocks.map((x) => x.reason), ["appendix", "appendix", "appendix", "appendix", "appendix", "appendix"]);
    assert.ok(pf.ignoredBlocks.some((x) => x.text === "Fontes das três questões"));
    assert.ok(pf.ignoredBlocks.some((x) => x.text.startsWith("MEDHELPSPACE REVALIDA")));
    assert.ok(!pf.questions.some((q) => q.number === 32 && q.seq > 1), "the 'Questão 32' inter-heading of the appendix is not a question");
    const r = built(q1);
    assert.match(r.question, /^<h3><strong>Questão 32 · Revalida 2020 · Anulada<\/strong><\/h3>\n<p>Uma gestante com <em>swab<\/em> positivo\.<\/p>/);
    assert.equal(
      r.explanation_html,
      [
        "<h4>Comentário:</h4>",
        "<p>Os sintomas começaram há cinco dias. <strong>Na prova, a letra A</strong></p>",
        "<h4>Análise das alternativas:</h4>",
        "<p>(A) O atestado formaliza o afastamento.</p>",
        "<h4>PEGA REVALIDA:</h4>",
        '<ul class="pega"><li>Cinco dias não encerram o isolamento.</li></ul>',
        '<ul class="certo"><li>Falta de ar exige avaliação.</li></ul>',
        "<h4>Resumo-chave:</h4>",
        '<ul class="resumo"><li>O afastamento protege os contatos.</li></ul>',
      ].join("\n"),
    );
  });

  it("the heading's own edition is read, and a disagreement with the Identificação line is an identification error", () => {
    const blocks = blocksB();
    blocks[1] = par("Title", "Revalida 2021   ·   Questão 32");
    const q = parse(blocks).questions[0];
    assert.equal(q.edition, "2021");
    assert.deepEqual(codes(q.errors).includes("EDITION_CONFLICT"), true);
    assert.deepEqual(q.errors.find((w) => w.code === "EDITION_CONFLICT")?.params, { heading: "2021", identification: "2020" });
    assert.ok(!codes(q.notices).includes("EDITION_FROM_IDENTIFICATION"));
  });
});

describe("layout C (DPOC): Heading 1 'Questão N (Revalida E)', BodyText, Option, Correct, Heading 2, Bullet, Summary", () => {
  const blocksC = (): DocxBlock[] => [
    par("Title", "DPOC — Questões revisadas para publicação"),
    par("Meta", "GOLD 2027  •  Revalida 2020, questão 59"),
    par("heading 1", "Questão 59 (Revalida 2020)"),
    par("Body Text", "Uma mulher com 64 anos."),
    par("Body Text", "Qual é o diagnóstico?"),
    par("Option", [b("(A) "), "Asma persistente moderada."]),
    par("Option", [b("(B) "), "Doença pulmonar obstrutiva crônica."]),
    par("Correct", [b("Alternativa correta: "), b("(B) Doença pulmonar obstrutiva crônica.")]),
    par("heading 2", "Comentário"),
    par("Body Text", ["Conforme o ", b("GOLD 2027"), ", a confirmação."]),
    par("heading 2", "PEGA REVALIDA"),
    par("Bullet", [b("✕"), "  VEF₁ reduzido não confirma."]),
    par("Bullet", [b("✓"), "  GOLD 2027: relação inferior a 0,70."]),
    par("Bullet", [b("✓"), "  Turgência jugular sugere comprometimento."]),
    par("heading 2", "Resumo-chave"),
    par("Summary", [b("•  "), "DPOC exige relação inferior a 0,70."]),
    par("Summary", [b("•  "), "Neste caso, a alternativa B."]),
    par("Normal", ""),
    par("heading 1", "Questão 26 (Revalida 2025.1)"),
    par("Body Text", "Homem de 67 anos."),
    par("Option", "(A) sistêmica."),
    par("Option", "(B) inalatória."),
    par("Correct", "Alternativa correta: (A) sistêmica."),
    par("heading 2", "Comentário"),
    par("Body Text", "Exacerbação grave."),
  ];
  it("recognises both questions, the front matter is ignored, ✕ is pega and ✓ is certo, bold marks leave no empty <strong>", () => {
    const pf = parse(blocksC());
    assert.equal(pf.questions.length, 2);
    assert.deepEqual(pf.ignoredBlocks.map((x) => [x.reason, x.text.slice(0, 4)]), [["front_matter", "DPOC"], ["front_matter", "GOLD"]]);
    const [q1, q2] = pf.questions;
    assert.deepEqual([q1.edition, q1.number, q2.edition, q2.number], ["2020", 59, "2025.1", 26]);
    assert.equal(q1.classification.raw, null);
    assert.deepEqual(codes(q1.notices), ["CLASSIFICATION_MISSING"]);
    const r = built(q1);
    assert.equal(
      r.explanation_html,
      [
        "<h4>Comentário:</h4>",
        "<p>Conforme o <strong>GOLD 2027</strong>, a confirmação.</p>",
        "<h4>PEGA REVALIDA:</h4>",
        '<ul class="pega"><li>VEF₁ reduzido não confirma.</li></ul>',
        '<ul class="certo"><li>GOLD 2027: relação inferior a 0,70.</li><li>Turgência jugular sugere comprometimento.</li></ul>',
        "<h4>Resumo-chave:</h4>",
        '<ul class="resumo"><li>DPOC exige relação inferior a 0,70.</li><li>Neste caso, a alternativa B.</li></ul>',
      ].join("\n"),
    );
    assert.ok(!r.explanation_html.includes("<strong></strong>"));
    assert.equal(r.answers[1].correct, true);
    assert.equal(built(q2).question.split("\n")[0], "<h3><strong>Questão 26 · Revalida 2025.1</strong></h3>");
  });
});

describe("a document written in plain Normal paragraphs still works", () => {
  it("heading, stem, options, answer and known section titles recognised by their text", () => {
    const pf = parse([
      par("Normal", "Revalida 2022.1 · Questão 7"),
      par("Normal", "Classificação: Cirurgia Geral · Trauma"),
      par("Normal", "Caderno: 2"),
      par("Normal", "Temas secundários: Emergência; Abdome agudo"),
      par("Normal", "Um paciente chega ao pronto-socorro."),
      par("Normal", "A conduta é"),
      par("Normal", "(A) observar."),
      par("Normal", "(B) operar."),
      par("Normal", "Gabarito: (B)"),
      par("Normal", "🟪 Comentário:"),
      par("Normal", "Operar."),
      par("Normal", "Pega Revalida"),
      par("Normal", "❌  Observar não basta."),
      par("Normal", "Questão 8"),
    ]);
    const q = pf.questions[0];
    assert.deepEqual([q.edition, q.number, q.booklet, q.letter], ["2022.1", 7, "Caderno 2", "B"]);
    assert.deepEqual(q.classification, { area: null, specialty: "Cirurgia Geral", topic: "Trauma", secondary: ["Emergência", "Abdome agudo"], raw: "Cirurgia Geral · Trauma" });
    assert.deepEqual(q.sections.map((s) => s.title), ["Comentário:", "PEGA REVALIDA:"]);
    assert.equal(pf.questions.length, 2, "the next 'Questão 8' paragraph starts a question");
    assert.deepEqual(codes(q.errors), []);
  });
});

describe("the template line", () => {
  it("'Modelo MHS-QO · versão 2' (the current one) is read and consumed", () => {
    assert.equal(TEMPLATE_VERSION, 2);
    const pf = parse([par("Title", "Questões"), par("Normal", `Modelo ${TEMPLATE_ID} · versão ${TEMPLATE_VERSION}`), ...layoutA()]);
    assert.equal(pf.templateVersion, 2);
    assert.deepEqual(pf.fileWarnings, []);
    assert.ok(!pf.ignoredBlocks.some((x) => x.text.startsWith("Modelo")));
  });
  it("version 1 files are still recognised (Karina 2026-12-11, point 2): only an information line", () => {
    const v1 = parse([par("Normal", "Modelo MHS-QO · versão 1"), ...layoutA()]);
    assert.equal(v1.templateVersion, 1);
    assert.deepEqual(v1.fileErrors, []);
    assert.deepEqual(v1.fileWarnings, [{ code: "TEMPLATE_VERSION_PREVIOUS", params: { found: 1, expected: 2 } }]);
    assert.equal(v1.questions.length, 1);
    assert.deepEqual(v1.questions[0].errors, []);
  });
  it("an unknown version is a file warning, another template is a file error", () => {
    const v3 = parse([par("Normal", "Modelo MHS-QO · versão 3"), ...layoutA()]);
    assert.equal(v3.templateVersion, 3);
    assert.deepEqual(v3.fileWarnings, [{ code: "TEMPLATE_VERSION_DIFFERENT", params: { found: 3, expected: 2 } }]);
    const other = parse([par("Normal", "Modelo MHS-RU · versão 1"), ...layoutA()]);
    assert.deepEqual(other.fileErrors, [{ code: "TEMPLATE_MISMATCH", params: { found: "MHS-RU" } }]);
    assert.equal(parse(layoutA()).templateVersion, null);
  });
});

describe("end to end from a .docx built in the test", () => {
  const STYLE_LIST: [string, string][] = [
    ["Normal", "Normal"], ["Title", "Title"], ["Heading1", "heading 1"], ["Heading2", "heading 2"], ["Categoria", "Categoria"], ["Corpo", "Corpo"], ["Opcao", "Opcao"],
    ["Resposta", "Resposta"], ["Secao", "Secao"], ["Anotacao", "Anotacao"],
  ];
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
  const styles = `<w:styles ${NS}>${STYLE_LIST.map(([id, name]) => `<w:style w:type="paragraph" ${id === "Normal" ? 'w:default="1" ' : ""}w:styleId="${id}"><w:name w:val="${name}"/></w:style>`).join("")}</w:styles>`;
  const p = (style: string, inner: string) => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${inner}</w:p>`;
  const r = (text: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const make = (body: string) =>
    zipSync({
      "_rels/.rels": strToU8(`<Relationships xmlns="x"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
      "[Content_Types].xml": strToU8(`<Types xmlns="x"><Default Extension="png" ContentType="image/png"/></Types>`),
      "word/document.xml": strToU8(`<w:document ${NS}><w:body>${body}</w:body></w:document>`),
      "word/styles.xml": strToU8(styles),
      "word/_rels/document.xml.rels": strToU8(`<Relationships xmlns="x"><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>`),
      "word/media/image1.png": PNG,
    });
  it("a layout A document with a figure becomes the expected question, image hash included", async () => {
    const body =
      p("Heading1", r("Revalida 2023.2   ·   Questão 30")) +
      p("Categoria", r("Saúde Coletiva  ·  Atenção Básica")) +
      p("Corpo", r("Observe a figura.")) +
      p("Normal", `<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId5"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`) +
      p("Corpo", r("Qual é a conduta?")) +
      p("Opcao", r("A)  ", "<w:b/>") + r("um", '<w:b w:val="0"/>')) +
      p("Opcao", r("B)  ", "<w:b/>") + r("dois", '<w:b w:val="0"/>')) +
      p("Resposta", r("✔  Alternativa correta: (A) um")) +
      p("Secao", r("Comentário")) +
      p("Anotacao", r("Texto ") + r("forte", "<w:b/>") + r(" fim"));
    const q = parseOfficialQuestions(await readDocx(make(body))).questions[0];
    observe(q.errors, q.warnings, q.notices);
    assert.deepEqual(codes(q.errors), []);
    assert.deepEqual(codes(q.warnings), [], "bold only on the option label is not a formatting warning");
    const out = built(q);
    assert.equal(out.question, "<h3><strong>Questão 30 · Revalida 2023.2</strong></h3>\n<p>Observe a figura.</p>\n<p>Qual é a conduta?</p>");
    assert.deepEqual(out.image, { sha256: sha(PNG), name: "image1.png", contentType: "image/png" });
    assert.equal(out.explanation_html, "<h4>Comentário:</h4>\n<p>Texto <strong>forte</strong> fim</p>");
  });
  it("tracked changes in the file are refused as a file error, nothing is parsed", async () => {
    const body = p("Heading1", r("Revalida 2020   ·   Questão 1")) + p("Corpo", `<w:ins w:id="1" w:author="x">${r("novo")}</w:ins>`);
    const pf = observeFile(parseOfficialQuestions(await readDocx(make(body))));
    assert.deepEqual(pf.fileErrors, [{ code: "TRACKED_CHANGES", params: { count: 1 } }]);
    assert.deepEqual(pf.questions, []);
  });
});

// ───────────────────────────── file-level issues ─────────────────────────────

describe("file level", () => {
  it("TRACKED_CHANGES refuses the whole file", () => {
    const pf = parse(layoutA(), { trackedChanges: 3 });
    assert.deepEqual(pf.fileErrors, [{ code: "TRACKED_CHANGES", params: { count: 3 } }]);
    assert.equal(pf.questions.length, 0);
  });
  it("COMMENTS_IGNORED is a file warning, the questions are still parsed", () => {
    const pf = parse(layoutA(), { comments: 2 });
    assert.deepEqual(pf.fileWarnings, [{ code: "COMMENTS_IGNORED", params: { count: 2 } }]);
    assert.equal(pf.questions.length, 1);
  });
  it("NO_QUESTIONS: an empty file and a file with only front matter", () => {
    assert.deepEqual(parse([]).fileErrors, [{ code: "NO_QUESTIONS" }]);
    const pf = parse([par("Title", "Só texto"), par("Normal", "nada de questões aqui"), tbl([["a", "b"]])]);
    assert.deepEqual(pf.fileErrors, [{ code: "NO_QUESTIONS" }]);
    assert.deepEqual(pf.ignoredBlocks.map((x) => x.reason), ["front_matter", "front_matter", "front_matter"]);
    assert.equal(pf.ignoredBlocks[2].text, "a | b");
  });
});

// ───────────────────────────── item errors ─────────────────────────────

const replaceStyle = (blocks: DocxBlock[], style: string, f: (p: DocxParagraph) => DocxParagraph | null): DocxBlock[] =>
  blocks.flatMap((x) => (x.kind === "p" && x.style === style ? (f(x) ? [f(x) as DocxParagraph] : []) : [x]));

describe("item errors: identification", () => {
  it("EDITION_MISSING: no 'Revalida <year>' in the heading and no Identificação line", () => {
    const q = one(layoutA({ heading: "Questão 5" }));
    assert.deepEqual(q.errors, [{ code: "EDITION_MISSING" }]);
    assert.equal(q.edition, null);
  });
  it("EDITION_INVALID: 'Revalida 2020.3', 'Revalida 99', an Identificação with 2020.3", () => {
    assert.deepEqual(one(layoutA({ heading: "Revalida 2020.3 · Questão 5" })).errors, [{ code: "EDITION_INVALID", params: { value: "2020.3" } }]);
    assert.deepEqual(one(layoutA({ heading: "Revalida 99 · Questão 5" })).errors, [{ code: "EDITION_INVALID", params: { value: "99" } }]);
    const withIdent = one([par("Identificação", "MEDHELPSPACE REVALIDA / 2020.3 / CADERNO 1"), ...layoutA({ heading: "Questão 5" })]);
    assert.deepEqual(withIdent.errors, [{ code: "EDITION_INVALID", params: { value: "2020.3" } }]);
  });
  it("NUMBER_MISSING: a heading with the word Questão and no number", () => {
    assert.deepEqual(one(layoutA({ heading: "Revalida 2020   ·   Questão" })).errors, [{ code: "NUMBER_MISSING" }]);
  });
  it("NUMBER_OUT_OF_RANGE: 0 and 101 (every official exam has questions 1 to 100)", () => {
    assert.deepEqual(one(layoutA({ heading: "Revalida 2020 · Questão 0" })).errors, [{ code: "NUMBER_OUT_OF_RANGE", params: { number: 0 } }]);
    assert.deepEqual(one(layoutA({ heading: "Revalida 2020 · Questão 101" })).errors, [{ code: "NUMBER_OUT_OF_RANGE", params: { number: 101 } }]);
    assert.equal(one(layoutA({ heading: "Revalida 2020 · Questão 100" })).number, 100);
    assert.equal(one(layoutA({ heading: "Revalida 2020 · Questão 05" })).number, 5);
  });
  it("DUPLICATE_IN_FILE: the same edition and number twice flags both", () => {
    const pf = parse([...layoutA(), ...layoutA()]);
    assert.equal(pf.questions.length, 2);
    for (const q of pf.questions) assert.deepEqual(q.errors, [{ code: "DUPLICATE_IN_FILE", params: { edition: "2020", number: 5 } }]);
    assert.equal(parse([...layoutA(), ...layoutA({ heading: "Revalida 2020 · Questão 6" })]).questions.every((q) => q.errors.length === 0), true);
  });
});

describe("item errors: structure", () => {
  it("STEM_EMPTY", () => {
    assert.deepEqual(codes(one(layoutA({ stem: [] })).errors), ["STEM_EMPTY"]);
  });
  it("several stem figures (Karina 2026-12-13, item 4): in the statement, in document order and position", () => {
    const PNG2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 2]);
    const q = one(layoutA({ stem: [par("Corpo", "Texto."), par("Normal", "", { images: [img()] }), par("Corpo", "Meio."), par("Normal", "", { images: [img("image2.png", "image/png", PNG2)] })] }));
    assert.deepEqual(q.errors, []);
    assert.deepEqual(q.notices.filter((n) => n.code === "STEM_IMAGES_IN_PLACE"), [{ code: "STEM_IMAGES_IN_PLACE", params: { count: 2 } }]);
    const r = buildOfficialQuestion(q);
    assert.ok(r.ok);
    const built = (r as { built: { question: string; image: unknown; stemImages: { sha256: string }[] } }).built;
    assert.equal(built.image, null);
    assert.deepEqual(built.stemImages.map((x) => x.sha256), [sha(PNG), sha(PNG2)]);
    const order = ["Texto.", `import-imagem:${sha(PNG)}`, "Meio.", `import-imagem:${sha(PNG2)}`].map((x) => built.question.indexOf(x));
    assert.ok(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), built.question);
  });
  it("STEM_IMAGES_TOO_MANY: more than 10 figures", () => {
    const many = Array.from({ length: 11 }, (_, i) => par("Normal", "", { images: [img(`image${i}.png`)] }));
    const q = one(layoutA({ stem: [par("Corpo", "Texto."), ...many] }));
    assert.deepEqual(q.errors, [{ code: "STEM_IMAGES_TOO_MANY", params: { count: 11, max: 10 } }]);
    assert.equal(buildOfficialQuestion(q).ok, false);
    observe((buildOfficialQuestion(q) as { errors: ImportIssue[] }).errors);
  });
  it("IMAGE_FORMAT_UNSUPPORTED: an EMF figure", () => {
    const q = one(layoutA({ stem: [par("Corpo", "Texto."), par("Normal", "", { images: [img("image1.emf", "image/x-emf")] })] }));
    assert.deepEqual(q.errors, [{ code: "IMAGE_FORMAT_UNSUPPORTED", params: { name: "image1.emf", contentType: "image/x-emf" } }]);
  });
  it("STEM_AFTER_OPTIONS: text, a table or an image between the options and the answer line", () => {
    const base = layoutA();
    const at = base.findIndex((x) => x.kind === "p" && x.style === "Resposta");
    const withText = [...base.slice(0, at), par("Corpo", "Outro parágrafo do enunciado."), ...base.slice(at)];
    assert.deepEqual(one(withText).errors, [{ code: "STEM_AFTER_OPTIONS", params: { text: "Outro parágrafo do enunciado." } }]);
    assert.deepEqual(one([...base.slice(0, at), tbl([["a"]]), ...base.slice(at)]).errors, [{ code: "STEM_AFTER_OPTIONS", params: { text: "[table]" } }]);
    assert.deepEqual(one([...base.slice(0, at), par("Normal", "", { images: [img()] }), ...base.slice(at)]).errors, [{ code: "STEM_AFTER_OPTIONS", params: { text: "[image]" } }]);
  });
  it("OPTIONS_TOO_FEW", () => {
    const q = one(layoutA({ options: ["A)  única."], answer: "✔  Gabarito: (A)" }));
    assert.deepEqual(q.errors, [{ code: "OPTIONS_TOO_FEW", params: { count: 1 } }]);
    assert.deepEqual(one(layoutA({ options: [], answer: "✔  Gabarito: (A)" })).errors, [{ code: "OPTIONS_TOO_FEW", params: { count: 0 } }]);
  });
  it("OPTIONS_TOO_MANY: a sixth option", () => {
    const q = one(layoutA({ options: ["A) a", "B) b", "C) c", "D) d", "E) e", "F) f"] }));
    assert.deepEqual(q.errors, [{ code: "OPTIONS_TOO_MANY", params: { max: 5 } }]);
    assert.equal(q.options.length, 5);
  });
  it("five options A-E are fine", () => {
    const q = one(layoutA({ options: ["A) a", "B) b", "C) c", "D) d", "E) e"], answer: "Gabarito: (E)" }));
    assert.deepEqual(q.errors, []);
    assert.equal(q.letter, "E");
    assert.equal(built(q).answers[4].correct, true);
  });
  it("OPTION_ORDER: B before A, a repeated letter (reported once)", () => {
    const q = one(layoutA({ options: ["B)  um", "A)  dois", "C)  três", "D)  quatro"], answer: "Gabarito: (B)" }));
    assert.deepEqual(q.errors, [{ code: "OPTION_ORDER", params: { expected: "A", found: "B" } }]);
    assert.deepEqual(one(layoutA({ options: ["A) a", "A) b", "C) c"], answer: "Gabarito: (A)" })).errors, [{ code: "OPTION_ORDER", params: { expected: "B", found: "A" } }]);
  });
  it("OPTION_NO_LETTER: an option-styled paragraph without a letter", () => {
    const q = one(layoutA({ options: ["A)  um", "dois sem letra", "C)  três"], answer: "Gabarito: (A)" }));
    assert.deepEqual(q.errors, [{ code: "OPTION_NO_LETTER", params: { text: "dois sem letra" } }, { code: "OPTION_ORDER", params: { expected: "B", found: "C" } }]);
  });
  it("OPTION_EMPTY: a letter and nothing else", () => {
    const q = one(layoutA({ options: ["A)  um", "B)", "C)  três"], answer: "Gabarito: (A)" }));
    assert.deepEqual(q.errors, [{ code: "OPTION_EMPTY", params: { letter: "B" } }]);
  });
  it("ANSWER_MISSING", () => {
    assert.deepEqual(one(layoutA({ answer: null })).errors, [{ code: "ANSWER_MISSING" }]);
  });
  it("ANSWER_DUPLICATE: two answer-styled lines", () => {
    const base = layoutA();
    const at = base.findIndex((x) => x.kind === "p" && x.style === "Resposta");
    const q = one([...base.slice(0, at + 1), par("Resposta", "✔  Gabarito: (C)"), ...base.slice(at + 1)]);
    assert.deepEqual(q.errors, [{ code: "ANSWER_DUPLICATE" }]);
    assert.equal(q.letter, "B", "the first answer line stands");
  });
  it("ANSWER_LETTER_MISSING and ANSWER_LETTER_NOT_IN_OPTIONS", () => {
    assert.deepEqual(one(layoutA({ answer: "Questão anulada pelo Inep" })).errors, [{ code: "ANSWER_LETTER_MISSING" }]);
    assert.deepEqual(one(layoutA({ answer: "✔  Gabarito: (E)" })).errors, [{ code: "ANSWER_LETTER_NOT_IN_OPTIONS", params: { letter: "E" } }]);
  });
  it("OUT_OF_PLACE: an option-styled or Categoria-styled paragraph after the answer line", () => {
    const withOption = layoutA({ comment: [par("Secao", "Comentário"), par("Opcao", "E) tarde demais"), par("Anotacao", "texto")] });
    assert.deepEqual(one(withOption).errors, [{ code: "OUT_OF_PLACE", params: { role: "option", text: "E) tarde demais" } }]);
    const withCat = layoutA({ comment: [par("Secao", "Comentário"), par("Categoria", "Pediatria · X"), par("Anotacao", "texto")] });
    assert.deepEqual(one(withCat).errors, [{ code: "OUT_OF_PLACE", params: { role: "classification", text: "Pediatria · X" } }]);
  });
  it("TEXT_BEFORE_SECTION: a comment paragraph before the first section title", () => {
    const q = one(layoutA({ comment: [par("Anotacao", "Texto solto."), par("Secao", "Comentário"), par("Anotacao", "ok")] }));
    assert.deepEqual(q.errors, [{ code: "TEXT_BEFORE_SECTION", params: { text: "Texto solto." } }]);
  });
  it("SECTION_UNKNOWN: a section-styled paragraph that is not a known title is never dropped", () => {
    const q = one(layoutA({ comment: [par("Secao", "Comentário"), par("Anotacao", "ok"), par("Secao", "Minha seção inventada"), par("Anotacao", "texto da seção")] }));
    assert.deepEqual(q.errors, [{ code: "SECTION_UNKNOWN", params: { title: "Minha seção inventada" } }]);
    assert.equal(buildOfficialQuestion(q).ok, false, "an item with errors is not built");
    observe((buildOfficialQuestion(q) as { errors: ImportIssue[] }).errors);
  });
  it("TABLE_NOT_ALLOWED in the comment, TABLE_NESTED in the stem", () => {
    const q = one(layoutA({ comment: [par("Secao", "Comentário"), tbl([["a", "b"]]), par("Anotacao", "texto")] }));
    assert.deepEqual(q.errors, [{ code: "TABLE_NOT_ALLOWED", params: { where: "comment" } }]);
    const nested = one(layoutA({ stem: [par("Corpo", "Texto."), tbl([["a"]], true)] }));
    assert.deepEqual(nested.errors, [{ code: "TABLE_NESTED" }]);
  });
  it("IMAGE_NOT_ALLOWED in the comment, in an option, in a table cell", () => {
    const inComment = one(layoutA({ comment: [par("Secao", "Comentário"), par("Anotacao", "texto", { images: [img()] })] }));
    assert.deepEqual(inComment.errors, [{ code: "IMAGE_NOT_ALLOWED", params: { where: "comment" } }]);
    const inOption = layoutA();
    inOption[inOption.findIndex((x) => x.kind === "p" && x.style === "Opcao")] = par("Opcao", "A)  figura", { images: [img()] });
    assert.deepEqual(one(inOption).errors, [{ code: "IMAGE_NOT_ALLOWED", params: { where: "options" } }]);
    const inTable = one(layoutA({ stem: [par("Corpo", "Texto."), tbl([[[par("Normal", "x", { images: [img()] })]]])] }));
    assert.deepEqual(inTable.errors, [{ code: "IMAGE_NOT_ALLOWED", params: { where: "table" } }]);
  });
  it("UNSUPPORTED_OBJECT: a text box, an equation, a footnote in the stem, an option, the comment, the answer line, a table", () => {
    const base = layoutA({
      stem: [par("Corpo", "Texto.", { unsupported: ["textbox"] }), tbl([[[par("Normal", "x", { unsupported: ["shape"] })]]])],
      options: ["A)  um", "B)  dois"],
      answer: "✔  Gabarito: (A)",
      comment: [par("Secao", "Comentário"), par("Anotacao", "texto", { unsupported: ["equation"] })],
    });
    const at = base.findIndex((x) => x.kind === "p" && x.style === "Opcao");
    base[at] = par("Opcao", "A)  um", { unsupported: ["footnote"] });
    const ans = base.findIndex((x) => x.kind === "p" && x.style === "Resposta");
    base[ans] = par("Resposta", "✔  Gabarito: (A)", { unsupported: ["chart"] });
    const q = one(base);
    assert.deepEqual(q.errors.map((e) => e.params), [
      { what: "textbox", where: "stem" },
      { what: "shape", where: "table" },
      { what: "footnote", where: "options" },
      { what: "chart", where: "header" },
      { what: "equation", where: "comment" },
    ]);
    // a paragraph that holds ONLY an unsupported object is not skipped as empty
    const only = one(layoutA({ stem: [par("Corpo", "Texto."), par("Normal", "", { unsupported: ["textbox"] })] }));
    assert.deepEqual(only.errors, [{ code: "UNSUPPORTED_OBJECT", params: { what: "textbox", where: "stem" } }]);
  });
});

// ───────────────────────────── warnings and notices ─────────────────────────────

describe("warnings and notices", () => {
  it("CLASSIFICATION_PARTS: one part, four parts", () => {
    const one1 = one(layoutA({ cat: "Só um" }));
    assert.deepEqual(one1.warnings, [{ code: "CLASSIFICATION_PARTS", params: { count: 1 } }]);
    assert.deepEqual(one1.classification, { area: null, specialty: null, topic: null, secondary: [], raw: "Só um" });
    assert.deepEqual(one(layoutA({ cat: "A · B · C · D" })).warnings, [{ code: "CLASSIFICATION_PARTS", params: { count: 4 } }]);
    assert.equal(one(layoutA({ cat: "A › B › C" })).classification.topic, "C");
  });
  it("CLASSIFICATION_DUPLICATE and CLASSIFICATION_MISSING", () => {
    const base = layoutA();
    base.splice(2, 0, par("Categoria", "Outra · Linha"));
    assert.deepEqual(codes(one(base).warnings), ["CLASSIFICATION_DUPLICATE"]);
    assert.deepEqual(codes(one(layoutA({ cat: null })).notices), ["CLASSIFICATION_MISSING"]);
  });
  it("AUTO_LIST: a Word numbered paragraph without a literal mark, in the stem and in the comment", () => {
    const q = one(layoutA({ stem: [par("Corpo", "Item do enunciado.", { numbered: true })], comment: [par("Secao", "Comentário"), par("Anotacao", "Primeiro passo", { numbered: true }), par("Anotacao", "•  já tem marca", { numbered: true })] }));
    assert.deepEqual(q.warnings, [
      { code: "AUTO_LIST", params: { where: "stem", text: "Item do enunciado.", block: "enunciado" } },
      { code: "AUTO_LIST", params: { where: "comment", text: "Primeiro passo", block: "comentario" } },
    ]);
  });
  it("bold, italic, underline, superscript and subscript are reproduced in the stem and the comment; partial bold in an option is FORMAT_NOT_REPRODUCED with its passage (Karina 2026-12-11, point 4)", () => {
    const sup: DocxRun = { text: "2", sup: true };
    const sub: DocxRun = { text: "2", sub: true };
    const base = layoutA({
      stem: [par("Corpo", ["a ", b("negrito"), " ", it_("itálico"), " ", it_("outro itálico")]), par("Corpo", [{ text: "sub", underline: true }, sub])],
      comment: [par("Secao", "Comentário"), par("Anotacao", ["m", sup, " ", b("negrito vale"), it_(" it")]), par("Anotacao", [it_("de novo")])],
    });
    base[base.findIndex((x) => x.kind === "p" && x.style === "Opcao")] = par("Opcao", [b("A)  "), "metade ", b("negrito")]);
    const q = one(base);
    assert.deepEqual(q.warnings, [{ code: "FORMAT_NOT_REPRODUCED", params: { format: "bold", where: "options", block: "alternativas", text: "(A) negrito" } }]); // the bold passage itself
    const r = built(q);
    assert.match(r.question, /<p>a <strong>negrito<\/strong> <em>itálico<\/em> <em>outro itálico<\/em><\/p>/);
    assert.match(r.question, /<p><u>sub<\/u><sub>2<\/sub><\/p>/);
    assert.match(r.explanation_html, /<p>m<sup>2<\/sup> <strong>negrito vale<\/strong><em> it<\/em><\/p>/);
    assert.match(r.explanation_html, /<p><em>de novo<\/em><\/p>/);
  });
  it("bold on a whole option (or only on its label) is not a formatting warning, bold in the comment is reproduced, tables ignore bold", () => {
    const base = layoutA({ stem: [par("Corpo", "x"), tbl([[[par("Normal", [b("Cabeçalho")])]]])], comment: [par("Secao", "Comentário"), par("Anotacao", [b("tudo em negrito")])] });
    base[base.findIndex((x) => x.kind === "p" && x.style === "Opcao")] = par("Opcao", [b("A)  inteira em negrito")]);
    assert.deepEqual(one(base).warnings, []);
  });
  it("whole-paragraph bold, also the one that comes only from the paragraph style, is reproduced in the stem and the comment (I1 already did for direct bold)", () => {
    const sb = (text: string): DocxRun => ({ text, bold: true, styleBold: true });
    const q = one(
      layoutA({
        stem: [par("Corpo", [b("Pergunta toda em negrito?")]), par("Corpo", [sb("Estilo em negrito.")]), par("Corpo", ["Parte ", b("negrito"), "."])],
        comment: [par("Secao", "Comentário"), par("Anotacao", [b("Comentário todo em negrito.")]), par("Anotacao", [sb("Comentário em estilo negrito.")]), par("Anotacao", "Texto simples.")],
      }),
    );
    assert.deepEqual(q.warnings, []);
    const r = built(q);
    assert.match(r.question, /<p><strong>Pergunta toda em negrito\?<\/strong><\/p>\n<p><strong>Estilo em negrito\.<\/strong><\/p>\n<p>Parte <strong>negrito<\/strong>\.<\/p>/);
    assert.match(r.explanation_html, /<p><strong>Comentário todo em negrito\.<\/strong><\/p>\n<p><strong>Comentário em estilo negrito\.<\/strong><\/p>\n<p>Texto simples\.<\/p>/);
  });
  it("a sentence written in a section style by accident keeps no bold of that style, and a bold of its own", () => {
    const sentence = "Esta frase longa foi marcada com estilo de seção no Word, mas é um parágrafo do comentário.";
    const sb = (text: string): DocxRun => ({ text, bold: true, styleBold: true });
    const q = one(layoutA({ comment: [par("Secao", "Comentário"), par("Anotacao", "Texto."), par("Secao", [sb(sentence)]), par("Secao", [b(sentence + " Outra.")])] }));
    assert.deepEqual(codes(q.errors), []);
    const r = built(q);
    assert.match(r.explanation_html, new RegExp(`<p>Texto\\.</p>\\n<p>${sentence.replace(/\./g, "\\.")}</p>\\n<p><strong>${sentence.replace(/\./g, "\\.")} Outra\\.</strong></p>`));
  });
  it("LINK_OR_FIELD_AS_TEXT: hyperlink, field (text kept) and TABLE_MERGED_CELLS", () => {
    const q = one(
      layoutA({
        stem: [par("Corpo", "Texto.", { unsupported: ["hyperlink"] }), tbl([["a", "b"]])],
        comment: [par("Secao", "Comentário"), par("Anotacao", "com campo", { unsupported: ["field"] })],
      }),
      { unsupported: [{ index: 3, what: "merged_cells" }] },
    );
    assert.deepEqual(q.warnings, [
      { code: "LINK_OR_FIELD_AS_TEXT", params: { what: "hyperlink", where: "stem", block: "enunciado" } },
      { code: "TABLE_MERGED_CELLS", params: { block: "enunciado" } },
      { code: "LINK_OR_FIELD_AS_TEXT", params: { what: "field", where: "comment", block: "comentario" } },
    ]);
  });
  it("references and internal sections are never published and never block (Karina 2026-12-11, point 3)", () => {
    const q = one(
      layoutA({
        comment: [
          par("Secao", "Comentário"),
          par("Anotacao", "Conforme o GOLD 2027, a espirometria confirma."),
          par("Secao", "Referências"),
          par("Anotacao", "GOLD 2027 Report. Global Initiative for Chronic Obstructive Lung Disease."),
          tbl([["Fonte", "Ano"]]),
          par("Secao", "Resumo-chave"),
          par("Anotacao", "Espirometria confirma."),
          par("Normal", "Relatório de auditoria"),
          par("Anotacao", "Conferido em 10/12 por Karina."),
        ],
      }),
    );
    assert.deepEqual(q.errors, []);
    assert.deepEqual(q.warnings, []);
    assert.deepEqual(q.ignored.map((x) => x.what), ["referencias", "referencias", "referencias", "interno", "interno"]); // title, text, table; title, text
    const r = built(q);
    assert.match(r.explanation_html, /Conforme o GOLD 2027, a espirometria confirma\./);
    assert.match(r.explanation_html, /<h4>Resumo-chave:<\/h4>/);
    assert.doesNotMatch(r.explanation_html, /Global Initiative|Fonte|auditoria|Conferido/);
    assert.doesNotMatch(r.explanation_html, /Referências/);
  });
  it("TABLE_EMPTY: a table with no text is dropped with a warning", () => {
    const q = one(layoutA({ stem: [par("Corpo", "Texto."), tbl([["", ""], ["  ", ""]])] }));
    assert.deepEqual(q.warnings, [{ code: "TABLE_EMPTY" }]);
    assert.deepEqual(q.stem.map((s) => s.k), ["p"]);
  });
  it("IMAGE_WITH_TEXT: a figure and text in the same paragraph (the figure goes first, as the old parser did)", () => {
    const q = one(layoutA({ stem: [par("Corpo", "Legenda junto da figura.", { images: [img()] })] }));
    assert.deepEqual(q.warnings, [{ code: "IMAGE_WITH_TEXT", params: { block: "enunciado" } }]);
    assert.deepEqual(q.stem.map((s) => s.k), ["image", "p"]);
  });
  it("NO_COMMENT and SECTION_EMPTY", () => {
    assert.deepEqual(one(layoutA({ comment: [] })).warnings, [{ code: "NO_COMMENT" }]);
    assert.deepEqual(one(layoutA({ comment: [par("Secao", "Comentário"), par("Anotacao", "ok"), par("Secao", "PEGA REVALIDA")] })).warnings, [{ code: "SECTION_EMPTY", params: { title: "PEGA REVALIDA:", block: "pega" } }]);
    assert.equal(built(one(layoutA({ comment: [] }))).explanation_html, "");
  });
  it("EDITION_FROM_IDENTIFICATION, LETTER_FROM_HISTORICO, QUESTION_ANNULLED are notices, not warnings", () => {
    const q = one([
      par("Identificação", "MEDHELPSPACE REVALIDA / 2021 / CADERNO 2"),
      ...layoutA({ heading: "Questão 9", answer: "Resposta para cadastro — Questão anulada" }).slice(0),
    ].flatMap((x) => (x.kind === "p" && x.style === "Resposta" ? [x, par("Histórico", "Gabarito preliminar do Inep: (C).")] : [x])));
    assert.deepEqual([q.edition, q.booklet, q.letter, q.annulled], ["2021", "Caderno 2", "C", true]);
    assert.deepEqual(codes(q.notices).sort(), ["EDITION_FROM_IDENTIFICATION", "LETTER_FROM_HISTORICO", "QUESTION_ANNULLED"]);
    assert.deepEqual(q.warnings, []);
    assert.deepEqual(q.errors, []);
  });
  it("a Histórico line is never published: not in the stem, not in the comment, listed in 'ignored'", () => {
    const base = layoutA();
    const at = base.findIndex((x) => x.kind === "p" && x.style === "Resposta");
    const q = one([...base.slice(0, at + 1), par("Histórico", "Gabarito preliminar do Inep: (B). Nota interna."), ...base.slice(at + 1)]);
    assert.deepEqual(q.ignored, [{ what: "historico", text: "Gabarito preliminar do Inep: (B). Nota interna." }]);
    assert.ok(!JSON.stringify(built(q)).includes("Nota interna"));
    const textBased = layoutA();
    textBased.splice(at + 1, 0, par("Normal", "Histórico: letra preliminar B."));
    assert.deepEqual(one(textBased).ignored.map((x) => x.what), ["historico"]);
    // but a comment paragraph that merely starts with the word is comment text
    const inComment = one(layoutA({ comment: [par("Secao", "Comentário"), par("Anotacao", "Histórico familiar positivo para asma.")] }));
    assert.deepEqual(inComment.ignored, []);
    assert.match(built(inComment).explanation_html, /Histórico familiar positivo/);
  });
});

// ───────────────────────────── builder ─────────────────────────────

describe("builder: comment HTML (same rules as build_import.py explanation(), plus ✕ and ✓)", () => {
  const html = (comment: DocxBlock[]) => built(one(layoutA({ comment }))).explanation_html;
  it("every mark: ❌ ✕ pega, ✔ ✅ ✓ certo, • resumo in Resumo-chave else plain, ● plain, 🟣 resumo; a kind change closes the list", () => {
    assert.equal(
      html([
        par("Secao", "Comentário"),
        par("Anotacao", "• solto 1"),
        par("Anotacao", "● solto 2"),
        par("Anotacao", "texto no meio"),
        par("Anotacao", "❌ a"),
        par("Anotacao", "✕ b"),
        par("Anotacao", "✔ c"),
        par("Anotacao", "✅ d"),
        par("Anotacao", "✓ e"),
        par("Anotacao", "❌️ f"),
        par("Secao", "Resumo-chave:"),
        par("Anotacao", "• r1"),
        par("Anotacao", "🟣 r2"),
        par("Anotacao", "● p1"),
      ]),
      [
        "<h4>Comentário:</h4>",
        "<ul><li>solto 1</li><li>solto 2</li></ul>",
        "<p>texto no meio</p>",
        '<ul class="pega"><li>a</li><li>b</li></ul>',
        '<ul class="certo"><li>c</li><li>d</li><li>e</li></ul>',
        '<ul class="pega"><li>f</li></ul>',
        "<h4>Resumo-chave:</h4>",
        '<ul class="resumo"><li>r1</li><li>r2</li></ul>',
        "<ul><li>p1</li></ul>",
      ].join("\n"),
    );
  });
  it("a section title always closes the open list; the same kind after a title opens a new list", () => {
    assert.equal(
      html([par("Secao", "PEGA REVALIDA"), par("Anotacao", "❌ a"), par("Secao", "Resumo-chave"), par("Anotacao", "❌ b")]),
      ['<h4>PEGA REVALIDA:</h4>', '<ul class="pega"><li>a</li></ul>', "<h4>Resumo-chave:</h4>", '<ul class="pega"><li>b</li></ul>'].join("\n"),
    );
  });
  it("bold: adjacent bold runs merged, whitespace-only bold not wrapped, a line break splits bold, bold mark runs vanish", () => {
    assert.equal(
      html([
        par("Secao", "Comentário"),
        par("Anotacao", ["a", b("x"), b("y"), b(" "), "c", b("p"), br(), b("q"), "  "]),
        par("Anotacao", [b("❌  "), b("tudo forte")]),
        par("Anotacao", [b("✔"), "   texto"]),
        par("Anotacao", [b("  "), "•  depois do espaço"]),
      ]),
      [
        "<h4>Comentário:</h4>",
        "<p>a<strong>xy </strong>c<strong>p</strong><br /><strong>q</strong></p>",
        '<ul class="pega"><li><strong>tudo forte</strong></li></ul>',
        '<ul class="certo"><li>texto</li></ul>',
        "<ul><li>depois do espaço</li></ul>",
      ].join("\n"),
    );
  });
  it("escapes & < > and nothing else (no quotes)", () => {
    assert.equal(html([par("Secao", "Comentário"), par("Anotacao", `"aspas" & <script>alert('x')</script> 5 > 3`)]), '<h4>Comentário:</h4>\n<p>"aspas" &amp; &lt;script&gt;alert(\'x\')&lt;/script&gt; 5 &gt; 3</p>');
  });
  it("a line break inside a comment paragraph is <br />, a paragraph with only breaks is dropped", () => {
    assert.equal(html([par("Secao", "Comentário"), par("Anotacao", ["um", br(), "dois"]), par("Anotacao", [br(), br()])]), "<h4>Comentário:</h4>\n<p>um<br />dois</p>");
  });
  it("legacy sub-headings found in production are known titles; unknown ones are an error; case and accents are forgiven for the title only", () => {
    assert.equal(canonicalSectionTitle("🟪  Comentário"), "Comentário:");
    assert.equal(canonicalSectionTitle("COMENTARIO"), "Comentário:");
    assert.equal(canonicalSectionTitle("Análise das alternativas incorretas:"), "Análise das alternativas incorretas:");
    assert.equal(canonicalSectionTitle("analise das demais alternativas"), "Análise das demais alternativas:");
    assert.equal(canonicalSectionTitle("RESUMO-CHAVE:"), "Resumo-chave:");
    assert.equal(canonicalSectionTitle("Raciocínio do caso"), "Raciocínio do caso:");
    assert.equal(canonicalSectionTitle("Conduta adequada:"), "Conduta adequada:");
    assert.equal(canonicalSectionTitle("PEGA REVALIDIDA"), null, "a typo present in 10 old comments is not enshrined");
    assert.equal(canonicalSectionTitle("Qualquer outra coisa"), null);
    assert.equal(canonicalSectionTitle(""), null);
    assert.ok(OFFICIAL_SECTION_TITLES.length >= 130);
    assert.ok(OFFICIAL_SECTION_TITLES.every((t) => t.endsWith(":")));
  });
});

describe("builder: header, input validation (it also runs on the server, on JSON from the browser)", () => {
  const good = () => JSON.parse(JSON.stringify(one(layoutA()))) as ParsedQuestion;
  const refuses = (mutate: (q: Record<string, unknown>) => void, code: string, params?: Record<string, string | number>) => {
    const q = good() as unknown as Record<string, unknown>;
    mutate(q);
    const r = buildOfficialQuestion(q as unknown as ParsedQuestion);
    assert.equal(r.ok, false, `expected a refusal for ${code}`);
    const errors = (r as { errors: ImportIssue[] }).errors;
    observe(errors);
    const hit = errors.find((e) => e.code === code);
    assert.ok(hit, `${code} not in ${JSON.stringify(errors)}`);
    if (params) assert.deepEqual(hit.params, params);
  };
  it("officialHeader", () => {
    assert.equal(officialHeader("2020", 5, false), "<h3><strong>Questão 5 · Revalida 2020</strong></h3>");
    assert.equal(officialHeader("2022.1", 99, true), "<h3><strong>Questão 99 · Revalida 2022.1 · Anulada</strong></h3>");
    assert.equal(officialHeader("2020<", 5, false), "<h3><strong>Questão 5 · Revalida 2020&lt;</strong></h3>");
    assert.equal(isValidEdition("2025.2"), true);
    assert.equal(isValidEdition("2025.3"), false);
    assert.equal(isValidEdition("25"), false);
  });
  it("a good question is accepted; the result is JSON-serialisable and independent of the input", () => {
    const r = buildOfficialQuestion(good());
    assert.ok(r.ok);
    assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
  });
  it("refuses what the parser already refused (errors attached to the item)", () => {
    refuses((q) => { q.errors = [{ code: "SECTION_UNKNOWN", params: { title: "x" } }]; }, "SECTION_UNKNOWN", { title: "x" });
  });
  it("refuses a non-object, a missing edition/number, a bad edition, a bad number", () => {
    const r = buildOfficialQuestion(null as unknown as ParsedQuestion);
    assert.deepEqual(r, { ok: false, errors: [{ code: "INPUT_INVALID", params: { field: "question" } }] });
    assert.equal(buildOfficialQuestion("x" as unknown as ParsedQuestion).ok, false);
    assert.equal(buildOfficialQuestion([] as unknown as ParsedQuestion).ok, false);
    refuses((q) => { q.edition = null; }, "EDITION_MISSING");
    refuses((q) => { q.edition = "2020\"><script>"; }, "EDITION_INVALID");
    refuses((q) => { q.edition = 2020; }, "EDITION_INVALID");
    refuses((q) => { q.number = null; }, "NUMBER_MISSING");
    refuses((q) => { q.number = 0; }, "NUMBER_OUT_OF_RANGE", { number: 0 });
    refuses((q) => { q.number = 151; }, "NUMBER_OUT_OF_RANGE", { number: 151 });
    refuses((q) => { q.number = 5.5; }, "NUMBER_OUT_OF_RANGE");
    refuses((q) => { q.number = "5"; }, "NUMBER_OUT_OF_RANGE");
    refuses((q) => { q.annulled = "no"; }, "INPUT_INVALID", { field: "annulled" });
  });
  it("refuses bad options and letters", () => {
    refuses((q) => { q.options = "x"; }, "INPUT_INVALID", { field: "options" });
    refuses((q) => { q.options = [{ letter: "A", text: "só uma" }]; }, "OPTIONS_TOO_FEW", { count: 1 });
    refuses((q) => { q.options = ["A", "B", "C", "D", "E", "F"].map((letter) => ({ letter, text: "x" })); }, "OPTIONS_TOO_MANY", { max: 5 });
    refuses((q) => { q.options = [{ letter: "B", text: "x" }, { letter: "A", text: "y" }]; }, "OPTION_ORDER", { expected: "A", found: "B" });
    refuses((q) => { q.options = [{ letter: "A", text: "x" }, { letter: "B", text: "   " }]; }, "OPTION_EMPTY", { letter: "B" });
    refuses((q) => { q.options = [{ letter: "A", text: "x" }, { letter: "B", text: 7 }]; }, "INPUT_INVALID", { field: "options.text" });
    refuses((q) => { q.options = [{ letter: "A", text: "x" }, null]; }, "INPUT_INVALID", { field: "options" });
    refuses((q) => { q.letter = null; }, "ANSWER_LETTER_MISSING");
    refuses((q) => { q.letter = "E"; }, "ANSWER_LETTER_NOT_IN_OPTIONS", { letter: "E" });
    refuses((q) => { q.letter = "AB"; }, "ANSWER_LETTER_NOT_IN_OPTIONS");
    refuses((q) => { q.letter = "a"; }, "ANSWER_LETTER_NOT_IN_OPTIONS");
  });
  it("refuses a bad stem: wrong shapes, no text, two images, a bad hash or content type", () => {
    refuses((q) => { q.stem = "x"; }, "INPUT_INVALID", { field: "stem" });
    refuses((q) => { q.stem = [{ k: "p", lines: [] }]; }, "INPUT_INVALID", { field: "stem.lines" });
    refuses((q) => { q.stem = [{ k: "p", lines: [3] }]; }, "INPUT_INVALID", { field: "stem.lines" });
    refuses((q) => { q.stem = [{ k: "nope" }]; }, "INPUT_INVALID", { field: "stem.k" });
    refuses((q) => { q.stem = [{ k: "table", rows: [] }]; }, "INPUT_INVALID", { field: "stem.table" });
    refuses((q) => { q.stem = [{ k: "table", rows: [[1]] }]; }, "INPUT_INVALID", { field: "stem.table" });
    refuses((q) => { q.stem = [{ k: "image", name: "a.png", sha256: sha(PNG), contentType: "image/png", size: 3 }]; }, "STEM_EMPTY");
    const image = { k: "image", name: "a.png", sha256: sha(PNG), contentType: "image/png", size: 3 };
    refuses((q) => { q.stem = [{ k: "p", lines: ["x"] }, ...Array.from({ length: 11 }, () => image)]; }, "STEM_IMAGES_TOO_MANY", { count: 11, max: 10 });
    refuses((q) => { q.stem = [{ k: "p", lines: ["x"] }, { ...image, sha256: "ZZ" }]; }, "INPUT_INVALID", { field: "image.sha256" });
    refuses((q) => { q.stem = [{ k: "p", lines: ["x"] }, { ...image, contentType: "text/html" }]; }, "IMAGE_FORMAT_UNSUPPORTED");
    refuses((q) => { q.stem = [{ k: "p", lines: ["x"] }, { ...image, size: -1 }]; }, "INPUT_INVALID", { field: "image.size" });
    refuses((q) => { q.stem = Array.from({ length: 301 }, () => ({ k: "p", lines: ["x"] })); }, "INPUT_TOO_LARGE", { field: "stem" });
  });
  it("refuses unknown section titles and bad paragraphs; accepts every canonical title", () => {
    refuses((q) => { q.sections = [{ title: "<h1>x</h1>", paras: [] }]; }, "SECTION_UNKNOWN");
    refuses((q) => { q.sections = [{ title: "comentário:", paras: [] }]; }, "SECTION_UNKNOWN");
    refuses((q) => { q.sections = "x"; }, "INPUT_INVALID", { field: "sections" });
    refuses((q) => { q.sections = [{ title: "Comentário:", paras: [{ runs: "x" }] }]; }, "INPUT_INVALID", { field: "paras" });
    refuses((q) => { q.sections = [{ title: "Comentário:", paras: [{ runs: [{ t: 5 }] }] }]; }, "INPUT_INVALID", { field: "runs.t" });
    refuses((q) => { q.sections = [{ title: "Comentário:", paras: [{ runs: [null] }] }]; }, "INPUT_INVALID", { field: "runs" });
    for (const title of OFFICIAL_SECTION_TITLES) {
      const q = good();
      q.sections = [{ title, paras: [{ runs: [{ t: "x" }] }] }];
      assert.equal(buildOfficialQuestion(q).ok, true, title);
    }
  });
  it("refuses oversized input (one run, one option, the total)", () => {
    refuses((q) => { q.options = [{ letter: "A", text: "x".repeat(30_001) }, { letter: "B", text: "y" }]; }, "INPUT_TOO_LARGE", { field: "options.text" });
    refuses((q) => { q.sections = [{ title: "Comentário:", paras: [{ runs: [{ t: "x".repeat(30_001) }] }] }]; }, "INPUT_TOO_LARGE", { field: "runs.t" });
    refuses((q) => { q.sections = [{ title: "Comentário:", paras: Array.from({ length: 601 }, () => ({ runs: [{ t: "x" }] })) }]; }, "INPUT_TOO_LARGE", { field: "paras" });
    refuses((q) => { q.sections = Array.from({ length: 41 }, () => ({ title: "Comentário:", paras: [] })); }, "INPUT_TOO_LARGE", { field: "sections" });
    refuses((q) => { q.sections = [{ title: "Comentário:", paras: Array.from({ length: 20 }, () => ({ runs: [{ t: "x".repeat(25_000) }] })) }]; }, "INPUT_TOO_LARGE", { field: "total" });
  });
  it("escapes everything it writes: HTML in the stem, options, table cells and the comment", () => {
    const q = good();
    q.stem = [{ k: "p", lines: ["<img src=x onerror=alert(1)>", "a & b"] }, { k: "table", rows: [["<th>", "&"], ["<td>", "x\ny"]] }];
    q.options = [{ letter: "A", text: "</strong><script>" }, { letter: "B", text: "ok" }];
    q.sections = [{ title: "Comentário:", paras: [{ runs: [{ t: "<b>", b: true }, { t: "&", br: true }, { t: "<i>" }] }] }];
    const r = buildOfficialQuestion(q);
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.equal(r.built.question, '<h3><strong>Questão 5 · Revalida 2020</strong></h3>\n<p>&lt;img src=x onerror=alert(1)&gt;<br />a &amp; b</p>\n<div class="quiz-table-wrap"><table class="quiz-table"><tr><th>&lt;th&gt;</th><th>&amp;</th></tr><tr><td>&lt;td&gt;</td><td>x<br>y</td></tr></table></div>');
    assert.equal(r.built.answers[0].text, "<div><strong>(A) &lt;/strong&gt;&lt;script&gt;</strong></div>");
    assert.equal(r.built.explanation_html, "<h4>Comentário:</h4>\n<p><strong>&lt;b&gt;</strong><br />&lt;i&gt;</p>");
    const everything = JSON.stringify(r.built);
    for (const raw of ["<script", "<img", "<b>", "<i>", "</strong><script"]) assert.ok(!everything.includes(raw), `raw ${raw} leaked`);
  });
});

// ───────────────────────────── MHS-QO template lines ─────────────────────────────

describe("the MHS-QO template's Categoria lines", () => {
  it("'Caderno: 1' and 'Temas secundários: A; B' in the Categoria style are not a second classification", () => {
    const blocks = layoutA();
    blocks.splice(2, 0, par("Categoria", "Caderno: 1"), par("Categoria", "Temas secundários: Queimadura Química Ocular; Trauma Ocular"));
    const q = one(blocks);
    assert.equal(q.booklet, "Caderno 1");
    assert.deepEqual(q.classification.secondary, ["Queimadura Química Ocular", "Trauma Ocular"]);
    assert.equal(q.classification.topic, "Constipação Intestinal na Infância");
    assert.ok(!codes(q.warnings).includes("CLASSIFICATION_DUPLICATE"));
  });
});

// ───────────────────────────── the 2026.2 "caderno comentado" ─────────────────────────────

/** Layout of Karina's 2026.2 files: the edition only in the document title, "Questão N" headings, a bold
 *  "Especialidade / Tema | Inep, p. N" line, "(X)" options and "■  Comentário"-style section titles. */
function caderno(questions: DocxBlock[][]): DocxBlock[] {
  return [
    par("Normal", [b("MEDHELPSPACE REVALIDA")]),
    par("Title", [b("Revalida 2026.2")]),
    par("Normal", "Primeira etapa · Prova objetiva · Caderno 01 regular"),
    par("heading 2", [b("Gabarito rápido")]),
    tbl([["Nº / resp.", "Nº / resp."], ["1 B", "2 C"]]),
    ...questions.flat(),
  ];
}
function q26(over: { number?: number; cls?: string; answer?: DocxBlock[]; comment?: DocxBlock[] } = {}): DocxBlock[] {
  return [
    par("heading 1", [b(`Questão ${over.number ?? 12}`)]),
    par("Normal", [b(over.cls ?? "Pneumologia / Tuberculose  |  Inep, p. 3")]),
    par("Normal", "Homem de 42 anos com tosse."),
    par("Normal", "(A) Na UBS atual."),
    par("Normal", "(B) Na UBS de origem."),
    par("Normal", "(C) No Consultório na Rua."),
    par("Normal", "(D) Em hospital."),
    ...(over.answer ?? [par("Normal", [b("✔  Alternativa correta: (A) Na UBS atual.")])]),
    ...(over.comment ?? [par("heading 2", [b("■  Comentário")]), par("Normal", "Texto do comentário.")]),
  ];
}

describe("the 2026.2 caderno comentado", () => {
  it("takes the edition and booklet from the document, the classification from the page line, and ignores the front matter", () => {
    const pf = parse(caderno([q26(), q26({ number: 13, cls: "Saúde Coletiva / Atenção Básica  |  Prova, p. 4" })]));
    assert.deepEqual(pf.fileErrors, []);
    assert.equal(pf.questions.length, 2);
    const [a, c] = pf.questions;
    assert.deepEqual([a.edition, a.number, a.booklet, c.number], ["2026.2", 12, "Caderno 1", 13]);
    assert.deepEqual([a.classification.specialty, a.classification.topic], ["Pneumologia", "Tuberculose"]);
    assert.deepEqual([c.classification.specialty, c.classification.topic], ["Saúde Coletiva", "Atenção Básica"]);
    assert.deepEqual(codes(a.errors), []);
    assert.ok(codes(a.notices).includes("EDITION_FROM_DOCUMENT"));
    assert.ok(a.ignored.some((i) => i.what === "pagina"), "the page line is not published");
    const out = built(a);
    assert.equal(out.question, "<h3><strong>Questão 12 · Revalida 2026.2</strong></h3>\n<p>Homem de 42 anos com tosse.</p>");
    assert.equal(out.explanation_html, "<h4>Comentário:</h4>\n<p>Texto do comentário.</p>");
  });

  it("a disregarded question keeps its official letter, is not annulled, and its note opens the comment", () => {
    const q = one(caderno([q26({
      answer: [par("Normal", [b("✔  Alternativa correta: (A*) Na UBS atual.")]), par("Normal", "*Questão desconsiderada do cálculo dos resultados por desajuste ao modelo estatístico.")],
    })]));
    assert.deepEqual(codes(q.errors), []);
    assert.equal(q.letter, "A");
    assert.equal(q.annulled, false);
    assert.equal(q.disregarded, true);
    assert.deepEqual(q.notices.find((n) => n.code === "QUESTION_DISREGARDED"), { code: "QUESTION_DISREGARDED", params: { letter: "A" } });
    const out = built(q);
    assert.ok(!out.question.includes("Anulada"));
    assert.ok(out.explanation_html.startsWith("<h4>Comentário:</h4>\n<p>*Questão desconsiderada do cálculo dos resultados por desajuste ao modelo estatístico.</p>\n<p>Texto do comentário.</p>"));
  });

  it("an annulled question with no letter: refused until the internal letter is chosen in the review", () => {
    const q = one(caderno([q26({ number: 26, answer: [par("Normal", [b("Questão anulada pelo Inep.")])] })]));
    assert.equal(q.annulled, true);
    assert.equal(q.letter, null);
    assert.deepEqual(codes(q.errors), ["ANSWER_LETTER_MISSING"]);
    assert.equal(withInternalLetter(q, "E"), q, "a letter that is not an option changes nothing");
    assert.equal(withInternalLetter(q, null), q);
    const chosen = withInternalLetter(q, "C");
    assert.notEqual(chosen, q);
    assert.equal(q.letter, null, "the parsed question is not mutated");
    observe(chosen.notices);
    assert.deepEqual(codes(chosen.errors), []);
    assert.deepEqual(chosen.notices.at(-1), { code: "ANNULLED_LETTER_CHOSEN", params: { letter: "C" } });
    const out = built(chosen);
    assert.equal(out.question.split("\n")[0], "<h3><strong>Questão 26 · Revalida 2026.2 · Anulada</strong></h3>");
    assert.deepEqual(out.answers.map((x) => x.correct), [false, false, true, false]);
    // a question that has its letter is never touched
    const normal = one(caderno([q26()]));
    assert.equal(withInternalLetter(normal, "B"), normal);
  });

  it("section titles with marks, the PEGA callout table, unmarked PEGA lines, bullets, references and a heading-styled sentence", () => {
    const sentence = "Esta frase longa foi marcada com estilo de título no Word, mas é um parágrafo do comentário.";
    const q = one(caderno([q26({
      comment: [
        par("heading 2", [b("■  Questão 12 | Comentário")]),
        par("Normal", "Texto."),
        par("heading 2", sentence),
        tbl([[[par("Normal", [b("PEGA REVALIDA")]), par("Normal", "✘  Erro comum."), par("Normal", "✔  Conduta certa.")]]]),
        par("heading 2", "Resumo-chave"),
        par("Normal", "Ponto um.", { numbered: true, listFormat: "bullet" }),
        par("heading 2", "Referências brasileiras"),
        par("Normal", "Ministério da Saúde. Guia.", { numbered: true, listFormat: "decimal" }),
      ],
    })]));
    assert.deepEqual(codes(q.errors), []);
    assert.deepEqual(codes(q.warnings), []);
    assert.ok(codes(q.notices).includes("HEADING_STYLE_AS_TEXT"));
    assert.ok(q.ignored.some((i) => i.what === "referencias"), "references are not published");
    const out = built(q);
    assert.equal(
      out.explanation_html,
      `<h4>Comentário:</h4>\n<p>Texto.</p>\n<p>${sentence}</p>\n<h4>PEGA REVALIDA:</h4>\n<ul class="pega"><li>Erro comum.</li></ul>\n<ul class="certo"><li>Conduta certa.</li></ul>\n<h4>Resumo-chave:</h4>\n<ul class="resumo"><li>Ponto um.</li></ul>`,
    );
    const plain = one(caderno([q26({ comment: [par("heading 2", "Comentário"), par("Normal", "Texto."), par("heading 2", "PEGA REVALIDA"), par("Normal", "Erro sem marca."), par("Normal", "Acerto sem marca.")] })]));
    // a PEGA line without a symbol is a risk of the PEGA block (Karina 2026-12-13): never given a symbol by position
    assert.deepEqual(plain.warnings.find((n) => n.code === "PEGA_UNMARKED"), { code: "PEGA_UNMARKED", params: { count: 2, block: "pega" } });
    assert.ok(!plain.notices.some((n) => n.code === "PEGA_UNMARKED"));
    assert.ok(built(plain).explanation_html.endsWith("<h4>PEGA REVALIDA:</h4>\n<p>Erro sem marca.</p>\n<p>Acerto sem marca.</p>"));
    // every symbol form of the Word documents is recognised; a bullet is not a PEGA symbol
    for (const [a, b] of [["❌", "✅"], ["✘", "✔"], ["✕", "✓"], ["❌", "✔"]]) {
      const ok = one(caderno([q26({ comment: [par("heading 2", "Comentário"), par("Normal", "Texto."), par("heading 2", "PEGA REVALIDA"), par("Normal", `${a}\tErro.`), par("Normal", `${b}\tAcerto.`)] })]));
      assert.ok(!ok.warnings.some((n) => n.code === "PEGA_UNMARKED"), `${a}/${b}`);
      assert.ok(built(ok).explanation_html.endsWith('<h4>PEGA REVALIDA:</h4>\n<ul class="pega"><li>Erro.</li></ul>\n<ul class="certo"><li>Acerto.</li></ul>'), `${a}/${b}`);
    }
    const dot = one(caderno([q26({ comment: [par("heading 2", "Comentário"), par("Normal", "Texto."), par("heading 2", "PEGA REVALIDA"), par("Normal", "❌ Erro."), par("Normal", "• Acerto?")] })]));
    assert.deepEqual(dot.warnings.find((n) => n.code === "PEGA_UNMARKED"), { code: "PEGA_UNMARKED", params: { count: 1, block: "pega" } });
  });

  it("a figure of the comment in its own paragraph becomes an <img> placeholder; with text beside it, it is refused", () => {
    const pic = img("image9.png");
    const q = one(caderno([q26({ comment: [par("heading 2", "Comentário"), par("Normal", "Veja a figura."), par("Normal", "", { images: [pic] }), par("Normal", "Fim.")] })]));
    assert.deepEqual(codes(q.errors), []);
    assert.deepEqual(q.notices.find((n) => n.code === "IMAGE_IN_COMMENT"), { code: "IMAGE_IN_COMMENT", params: { count: 1 } });
    const out = built(JSON.parse(JSON.stringify(q)));
    assert.equal(out.explanation_html, `<h4>Comentário:</h4>\n<p>Veja a figura.</p>\n<p><img src="import-imagem:${pic.sha256}" alt="" /></p>\n<p>Fim.</p>`);
    assert.deepEqual(out.commentImages, [{ sha256: pic.sha256, name: "image9.png", contentType: "image/png" }]);
    const mixed = one(caderno([q26({ comment: [par("heading 2", "Comentário"), par("Normal", "Texto ao lado", { images: [pic] })] })]));
    assert.ok(codes(mixed.errors).includes("IMAGE_NOT_ALLOWED"));
  });

  it("an inline equation read as text is a notice; table column-width revisions are a file warning", () => {
    const q = one(caderno([q26({ comment: [par("heading 2", "Comentário"), par("Normal", "P≈I×D", { unsupported: ["equation_text"] })] })]));
    assert.ok(codes(q.notices).includes("EQUATION_AS_TEXT"));
    assert.deepEqual(codes(q.errors), []);
    const pf = parse(caderno([q26()]), { tableLayoutRevisions: 3 });
    assert.deepEqual(pf.fileWarnings, [{ code: "TABLE_LAYOUT_REVISIONS", params: { count: 3 } }]);
    assert.equal(pf.questions.length, 1);
  });
});

// ───────────────────────────── catalogue ─────────────────────────────

describe("the issue catalogue", () => {
  it("every code has a severity and the list is the key set", () => {
    assert.deepEqual([...ISSUE_CODES].sort(), Object.keys(ISSUE_SEVERITY).sort());
    for (const c of ISSUE_CODES) {
      assert.match(c, /^[A-Z][A-Z0-9_]*$/);
      assert.ok(["fileError", "fileWarning", "error", "warning", "notice"].includes(ISSUE_SEVERITY[c]), c);
    }
  });
  it("every code of the catalogue was produced by a test above, with the severity it is filed under", () => {
    const missing = ISSUE_CODES.filter((c) => !seen.has(c));
    assert.deepEqual(missing, [], `codes never exercised: ${missing.join(", ")}`);
  });
  it("issues land in the list that matches their severity", () => {
    const pf = parse([...layoutA({ heading: "Questão 5", cat: "Só um", answer: null }), par("Normal", "")]);
    const q = pf.questions[0];
    for (const e of q.errors) assert.equal(ISSUE_SEVERITY[e.code as keyof typeof ISSUE_SEVERITY], "error", e.code);
    for (const w of q.warnings) assert.equal(ISSUE_SEVERITY[w.code as keyof typeof ISSUE_SEVERITY], "warning", w.code);
    for (const n of q.notices) assert.equal(ISSUE_SEVERITY[n.code as keyof typeof ISSUE_SEVERITY], "notice", n.code);
    const file = parse([], { trackedChanges: 1, comments: 1 });
    for (const e of file.fileErrors) assert.equal(ISSUE_SEVERITY[e.code as keyof typeof ISSUE_SEVERITY], "fileError", e.code);
    for (const w of file.fileWarnings) assert.equal(ISSUE_SEVERITY[w.code as keyof typeof ISSUE_SEVERITY], "fileWarning", w.code);
  });
});
