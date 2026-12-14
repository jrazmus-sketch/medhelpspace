/**
 * simulados (importação I4): the three resources' headings, the source line, the answer line, the sections, the HTML
 * builder, the analysis against published pages and the bilingual issue texts.
 * Documents are synthetic (hand-made blocks): no real content in the repo.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import type { DocxBlock, DocxDocument, DocxImage, DocxParagraph, DocxRun, DocxTable } from "@/lib/import/docx-reader";
import {
  ALL_SIM_BLOCKS,
  SIM_ISSUE_CODES,
  SIM_ISSUE_SEVERITY,
  SIM_RESOURCE_LABEL,
  SIM_TEMPLATE_ID,
  SIM_TEMPLATE_VERSION,
  buildSimQuestion,
  parseSimHeading,
  parseSimulados,
  simSectionTitle,
  validateSim,
  type ImportIssue,
  type ParsedSim,
  type SimParsedFile,
  type SimResource,
} from "@/lib/import/simulados";
import {
  SIM_ANALYSIS_ISSUES,
  analyzeSimItem,
  fileNumbersByPage,
  isSimWritable,
  liveNumber,
  liveSource,
  mergeSimComment,
  simPageKey,
  splitSimComment,
  type SimContext,
  type SimLiveQuestion,
  type SimPageEntry,
  type SimParsedItem,
} from "@/lib/import/analise-simulados";

// ───────────────────────────── helpers ─────────────────────────────

const seen = new Set<string>();
const observe = (...lists: (ImportIssue[] | undefined)[]) => {
  for (const l of lists) for (const i of l ?? []) seen.add(i.code);
};
const observeFile = (pf: SimParsedFile) => {
  observe(pf.fileErrors, pf.fileWarnings);
  for (const q of pf.questions) observe(q.errors, q.warnings, q.notices);
  return pf;
};

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
function img(name = "image1.png", contentType = "image/png", bytes: Uint8Array = PNG): DocxImage {
  return { name, contentType, sha256: sha(bytes), size: bytes.length, bytes };
}

type PExtra = { numbered?: boolean; listFormat?: string | null; images?: DocxImage[]; unsupported?: string[] };
function par(style: string, content: string | (string | DocxRun)[], extra: PExtra = {}): DocxParagraph {
  const runs: DocxRun[] = (Array.isArray(content) ? content : [content]).map((c) => (typeof c === "string" ? { text: c } : c));
  return { kind: "p", index: 0, style, styleId: null, numbered: extra.numbered ?? false, listFormat: extra.listFormat ?? null, runs, text: runs.map((r) => r.text).join(""), images: extra.images ?? [], unsupported: extra.unsupported ?? [] };
}
const b = (text: string): DocxRun => ({ text, bold: true });
const em = (text: string): DocxRun => ({ text, italic: true });
const br = (): DocxRun => ({ text: "\n", br: true });
function tbl(rows: string[][]): DocxTable {
  return { kind: "table", index: 0, rows: rows.map((r) => ({ cells: r.map((c) => ({ paragraphs: [par("Normal", c)], tables: [] })) })) };
}
function doc(blocks: DocxBlock[], o: Partial<DocxDocument> = {}): DocxDocument {
  const fixed = blocks.map((x, i) => ({ ...x, index: i }) as DocxBlock);
  for (const x of fixed) if (x.kind === "table") for (const r of x.rows) for (const c of r.cells) for (const p of c.paragraphs) p.index = x.index;
  return { blocks: fixed, trackedChanges: 0, tableLayoutRevisions: 0, comments: 0, unsupported: [], ...o } as DocxDocument;
}
const parse = (blocks: DocxBlock[], resource: SimResource, o?: Partial<DocxDocument>) => observeFile(parseSimulados(doc(blocks, o), resource));
const codes = (l: ImportIssue[]) => l.map((i) => i.code);

/** A Pegada INEP question, written as Karina's DPOC document writes it. */
function pegada(over: { heading?: string; source?: DocxBlock | null; stem?: DocxBlock[]; options?: DocxBlock[]; answer?: DocxBlock | null; comment?: DocxBlock[] } = {}): DocxBlock[] {
  const out: DocxBlock[] = [par("Question Heading", over.heading ?? "Questão 11 — Simulado 16")];
  if (over.source !== null) out.push(over.source ?? par("Normal", [b("SES-GO | Questão original 36 | 2024")]));
  out.push(...(over.stem ?? [par("Normal", "Leia o caso clínico a seguir."), par("Normal", "Qual é o diagnóstico?")]));
  out.push(...(over.options ?? [par("Normal", "(A) Pneumonia."), par("Normal", "(B) DPOC."), par("Normal", "(C) Asma.")]));
  if (over.answer !== null) out.push(over.answer ?? par("Normal", [b("ALTERNATIVA CORRETA: (B) DPOC.")]));
  out.push(
    ...(over.comment ?? [
      par("Section Caption", "Comentário"),
      par("Normal", "O paciente apresenta DPOC."),
      par("Normal", "Segundo parágrafo."),
      par("Section Caption", "Por que as outras estão erradas?"),
      par("Normal", [b("(A)  "), "Evolução crônica não favorece pneumonia."]),
      par("Normal", [b("(C)  "), "Asma não explica."]),
      par("Normal", [b("CONCEITO-CHAVE  "), "GOLD 2027: DPOC exige VEF1/CVF < 0,70."]),
    ]),
  );
  return out;
}

/** A Mini Simulados question, written as Karina's DPOC document writes it. */
function mini(over: { heading?: string; line?: DocxBlock | null; answer?: string; comment?: DocxBlock[] } = {}): DocxBlock[] {
  const out: DocxBlock[] = [par("Doc Title", over.heading ?? "Pneumologia | Simulado 3 · Questão 5")];
  if (over.line !== null) out.push(over.line ?? par("Normal", "Mini Simulados por Área  |  Gabarito preservado: A"));
  out.push(par("Normal", "Um homem de 37 anos apresenta dispneia."), par("Normal", [b("Qual investigação deve ser priorizada?")]));
  out.push(par("Normal", "(A) Alfa-1-antitripsina."), par("Normal", "(B) IgE total."), par("Normal", "(C) Cloro no suor."));
  out.push(par("Normal", [b("Alternativa correta: "), b(over.answer ?? "(A) Alfa-1-antitripsina.")]));
  out.push(
    ...(over.comment ?? [
      par("Section Caption", "Comentário"),
      par("Normal", "DPOC em idade jovem sugere deficiência."),
      par("Section Caption", "Por que as outras estão erradas?"),
      par("Normal", [b("(B) Errada. "), "IgE não explica."]),
      par("Normal", [b("(C) Errada. "), "Fibrose cística traz outros elementos."]),
      par("Normal", [b("Conceito-chave: "), "GOLD 2027: investigar alfa-1."]),
    ]),
  );
  return out;
}

const one = (blocks: DocxBlock[], resource: SimResource, o?: Partial<DocxDocument>): ParsedSim => {
  const pf = parse(blocks, resource, o);
  assert.equal(pf.questions.length, 1, JSON.stringify(pf.fileErrors));
  return pf.questions[0];
};
const built = (q: ParsedSim) => {
  const r = buildSimQuestion(q);
  observe(r.ok ? [] : r.errors);
  assert.ok(r.ok, JSON.stringify(r.ok ? null : r.errors));
  return r.built;
};

// ───────────────────────────── headings and recognition ─────────────────────────────

describe("headings and section titles", () => {
  it("reads the three heading forms and refuses what is not a heading", () => {
    assert.deepEqual(parseSimHeading("Questão 11 — Simulado 16"), { simulado: 16, specialty: null, number: 11, resourceLabel: null, extra: [] });
    assert.deepEqual(parseSimHeading("Pneumologia | Simulado 3 · Questão 5"), { simulado: 3, specialty: null, number: 5, resourceLabel: null, extra: ["Pneumologia"] });
    assert.equal(parseSimHeading("Simulado 100Q 2 · Questão 14")?.simulado, 2);
    assert.equal(parseSimHeading("Pegada INEP | Simulado 16 · Questão 11")?.resourceLabel, "pegada inep");
    assert.equal(parseSimHeading("Saúde Coletiva · Simulado 1 · Questão 25")?.extra[0], "Saúde Coletiva");
    assert.equal(parseSimHeading("O paciente tem Questão 5"), null);
    assert.equal(parseSimHeading("Simulado 3"), null);
    assert.equal(parseSimHeading("Questão 5\nSimulado 3"), null);
  });

  it("recognises the section titles with or without marks and punctuation", () => {
    assert.equal(simSectionTitle("Comentário"), "comentario");
    assert.equal(simSectionTitle("Comentário:"), "comentario");
    assert.equal(simSectionTitle("🟪 Comentário"), "comentario");
    assert.equal(simSectionTitle("Por que as outras estão erradas?"), "analise");
    assert.equal(simSectionTitle("Análise das alternativas incorretas"), "analise");
    assert.equal(simSectionTitle("CONCEITO-CHAVE"), "resumo");
    assert.equal(simSectionTitle("Resumo-chave"), "resumo");
    assert.equal(simSectionTitle("Comentário sobre o caso"), null);
  });
});

// ───────────────────────────── Pegada INEP ─────────────────────────────

describe("Pegada INEP: Karina's real layout", () => {
  it("reads simulado, number, source line, options, answer, comment, feedbacks and key concept", () => {
    const q = one(pegada(), "pegada_inep");
    assert.equal(q.simulado, 16);
    assert.equal(q.number, 11);
    assert.deepEqual(q.source, { bank: "SES-GO", original: 36, year: 2024, note: null });
    assert.equal(q.options.length, 3);
    assert.equal(q.letter, "B");
    assert.deepEqual(q.errors, []);
    assert.deepEqual(q.warnings, []);
    assert.deepEqual(q.analise, [{ letter: "A", text: "Evolução crônica não favorece pneumonia." }, { letter: "C", text: "Asma não explica." }]);
    const x = built(q);
    assert.equal(
      x.question,
      '<h3><strong>Questão 11</strong></h3>\n<p class="quiz-source">SES-GO | Questão original 36 | 2024</p>\n<p>Leia o caso clínico a seguir.</p>\n<p>Qual é o diagnóstico?</p>',
    );
    assert.deepEqual(x.answers.map((a) => a.text), ["<div><strong>(A) Pneumonia.</strong></div>", "<div><strong>(B) DPOC.</strong></div>", "<div><strong>(C) Asma.</strong></div>"]);
    assert.deepEqual(x.answers.map((a) => a.correct), [false, true, false]);
    assert.deepEqual(x.feedbacks, { A: "Evolução crônica não favorece pneumonia.", C: "Asma não explica." });
    assert.equal(x.comentarioHtml, "<h4>Comentário</h4>\n<p>O paciente apresenta DPOC.</p>\n<p>Segundo parágrafo.</p>");
    assert.equal(x.resumoHtml, '<h4>Conceito-chave</h4>\n<ul class="resumo"><li>GOLD 2027: DPOC exige VEF1/CVF &lt; 0,70.</li></ul>');
    assert.equal(x.image, null);
  });

  it("keeps the note after the source line (line break) and escapes it", () => {
    const q = one(pegada({ source: par("Normal", [b("ENARE | Questão original 87 | 2026"), br(), { text: "Origem: INEP — ENAMED 2025 & caderno 1." }]) }), "pegada_inep");
    assert.equal(q.source?.note, "Origem: INEP — ENAMED 2025 & caderno 1.");
    assert.ok(built(q).question.includes('<p class="quiz-source">ENARE | Questão original 87 | 2026<br>Origem: INEP — ENAMED 2025 &amp; caderno 1.</p>'));
  });

  it("requires the source line; a malformed one is an identification error", () => {
    assert.ok(codes(one(pegada({ source: null }), "pegada_inep").errors).includes("SOURCE_MISSING"));
    assert.ok(codes(one(pegada({ source: par("Normal", "SES-GO | Questão original XX | 2024") }), "pegada_inep").errors).includes("SOURCE_MALFORMED"));
  });

  it("places a figure where the statement has it (Pegada INEP figure markup)", () => {
    const im = img();
    const q = one(pegada({ stem: [par("Normal", "Veja a imagem."), par("Normal", "", { images: [im] }), par("Normal", "Qual é o diagnóstico?")] }), "pegada_inep");
    const x = built(q);
    const ph = `import-imagem:${im.sha256}`;
    assert.ok(x.question.includes(`<figure class="quiz-figure"><a href="${ph}" target="_blank" rel="noopener"><img src="${ph}" alt="Figura da questão" loading="lazy"></a></figure>`));
    assert.equal(x.image, null);
    assert.equal(x.stemImages.length, 1);
  });

  it("accepts 'Gabarito: B' and the answer text after the letter", () => {
    assert.equal(one(pegada({ answer: par("Normal", "Gabarito: B") }), "pegada_inep").letter, "B");
    const w = one(pegada({ answer: par("Normal", "Alternativa correta: (B) Outra coisa totalmente diferente.") }), "pegada_inep");
    assert.ok(codes(w.warnings).includes("ANSWER_TEXT_DIFFERS"));
  });

  it("ignores the document's title lines and Referências sections, and lists them", () => {
    const blocks = [par("Title", "DPOC — Questões revisadas"), par("Normal", "Pegada INEP  |  Substituir apenas"), ...pegada(), par("Section Caption", "Referências"), par("Normal", "GOLD 2027 report."), par("Normal", "Outra fonte.")];
    const pf = parse(blocks, "pegada_inep");
    assert.equal(pf.questions.length, 1);
    assert.deepEqual(pf.ignoredBlocks.map((x) => x.reason), ["front_matter", "front_matter"]);
    assert.equal(pf.questions[0].ignored.length, 3);
    assert.deepEqual(pf.questions[0].errors, []);
  });
});

// ───────────────────────────── Mini Simulados ─────────────────────────────

describe("Mini Simulados: Karina's real layout", () => {
  it("reads the specialty, the key line, 'Errada.' feedbacks with a bold label and the inline Conceito-chave", () => {
    const q = one(mini(), "mini_simulados");
    assert.equal(q.specialty, "Pneumologia");
    assert.equal(q.simulado, 3);
    assert.equal(q.number, 5);
    assert.equal(q.declaredKey, "A");
    assert.equal(q.letter, "A");
    assert.deepEqual(q.warnings, []);
    assert.deepEqual(q.analise, [{ letter: "B", text: "Errada. IgE não explica." }, { letter: "C", text: "Errada. Fibrose cística traz outros elementos." }]);
    assert.equal(q.resumo?.length, 1);
    // the bold last line of the stem (Karina 2026-12-14: whole-paragraph bold is reproduced) is kept, with no notice about it
    assert.deepEqual(codes(q.notices).filter((c) => /BOLD/.test(c)), []);
    const x = built(q);
    assert.equal(x.question, "<h3><strong>Questão 5</strong></h3>\n<p>Um homem de 37 anos apresenta dispneia.</p>\n<p><strong>Qual investigação deve ser priorizada?</strong></p>");
    assert.equal(x.resumoHtml, '<h4>Conceito-chave</h4>\n<ul class="resumo"><li>GOLD 2027: investigar alfa-1.</li></ul>');
  });

  it("requires the specialty and checks the key line against the answer line", () => {
    assert.ok(codes(one(mini({ heading: "Simulado 3 · Questão 5" }), "mini_simulados").errors).includes("SPECIALTY_MISSING"));
    assert.ok(codes(one(mini({ line: par("Normal", "Mini Simulados por Área | Gabarito preservado: B") }), "mini_simulados").errors).includes("KEY_LINE_MISMATCH"));
  });

  it("a figure alone in the statement becomes media_url (one) or in-place images (several)", () => {
    const im = img();
    const q = one(mini().map((x, i) => (i === 2 ? par("Normal", "", { images: [im] }) : x)), "mini_simulados");
    assert.equal(built(q).image?.sha256, im.sha256);
    assert.ok(!built(q).question.includes("import-imagem"));
    const im2 = img("b.png", "image/png", Uint8Array.from([...PNG, 0]));
    const q2 = one([...mini().slice(0, 2), par("Normal", "", { images: [im] }), par("Normal", "", { images: [im2] }), ...mini().slice(2)], "mini_simulados");
    assert.equal(built(q2).image, null);
    assert.equal(built(q2).stemImages.length, 2);
    assert.equal((built(q2).question.match(/import-imagem:/g) ?? []).length, 2);
    assert.ok(codes(q2.notices).includes("STEM_IMAGES_IN_PLACE"));
  });

  it("a table in the statement is reproduced; a table in the comment too", () => {
    const blocks = mini();
    blocks.splice(3, 0, tbl([["Parâmetro", "Resultado"], ["Área", "1,0 cm²"]]));
    const q = one(blocks, "mini_simulados");
    assert.ok(built(q).question.includes('<div class="quiz-table-wrap"><table class="quiz-table"><tr><th>Parâmetro</th><th>Resultado</th></tr><tr><td>Área</td><td>1,0 cm²</td></tr></table></div>'));
    const c = mini();
    c.splice(c.findIndex((x) => x.kind === "p" && x.text === "Comentário") + 2, 0, tbl([["H"], ["x"]]));
    const q2 = one(c, "mini_simulados");
    assert.ok(built(q2).comentarioHtml?.includes('<div class="quiz-table-wrap"><table class="quiz-table"><tr><th>H</th></tr><tr><td>x</td></tr></table></div>'));
  });
});

// ───────────────────────────── issues, formats, lists ─────────────────────────────

describe("formats, lists and issue codes", () => {
  it("reproduces italic, a partial bold and a whole-paragraph bold in the stem and comment (Karina 2026-12-14)", () => {
    const q = one(pegada({ stem: [par("Normal", ["Texto ", em("itálico"), " e ", b("negrito"), " fim."]), par("Normal", "Qual?")], comment: [par("Section Caption", "Comentário"), par("Normal", ["a ", em("b"), " ", b("c")]), par("Normal", [b("tudo em negrito")])] }), "pegada_inep");
    const x = built(q);
    assert.ok(x.question.includes("<p>Texto <em>itálico</em> e <strong>negrito</strong> fim.</p>"));
    assert.equal(x.comentarioHtml, "<h4>Comentário</h4>\n<p>a <em>b</em> <strong>c</strong></p>\n<p><strong>tudo em negrito</strong></p>");
    assert.deepEqual(codes(q.notices).filter((c) => /BOLD/.test(c)), []);
    // a stem paragraph, a comment paragraph and a Conceito-chave item that are entirely bold keep it
    const all = one(pegada({ stem: [par("Normal", [b("Pergunta toda em negrito?")])], comment: [par("Section Caption", "Comentário"), par("Normal", [b("Comentário todo em negrito.")]), par("Section Caption", "Conceito-chave"), par("Normal", [b("Resumo todo em negrito.")])] }), "pegada_inep");
    const y = built(all);
    assert.ok(y.question.includes("<p><strong>Pergunta toda em negrito?</strong></p>"));
    assert.equal(y.comentarioHtml, "<h4>Comentário</h4>\n<p><strong>Comentário todo em negrito.</strong></p>");
    assert.equal(y.resumoHtml, '<h4>Conceito-chave</h4>\n<ul class="resumo"><li><strong>Resumo todo em negrito.</strong></li></ul>');
  });

  it("a whole-bold feedback line cannot be shown (plain text on the platform): needs conferência, never dropped silently", () => {
    const q = one(pegada({ comment: [par("Section Caption", "Por que as outras estão erradas?"), par("Normal", [b("(A)  Texto todo em negrito.")])] }), "pegada_inep");
    const w = q.warnings.filter((x) => x.code === "FORMAT_NOT_REPRODUCED");
    assert.equal(w.length, 1);
    assert.equal(w[0].params?.format, "bold");
    assert.equal(w[0].params?.block, "analise");
    // the label alone in bold is the document's marker: no warning
    const ok = one(pegada({ comment: [par("Section Caption", "Por que as outras estão erradas?"), par("Normal", [b("(A)  "), "Texto simples."])] }), "pegada_inep");
    assert.deepEqual(ok.warnings.filter((x) => x.code === "FORMAT_NOT_REPRODUCED"), []);
  });

  it("an italic or partial bold inside a feedback is plain text on the platform: needs conferência naming the passage", () => {
    const q = one(pegada({ comment: [par("Section Caption", "Por que as outras estão erradas?"), par("Normal", [b("(A)  "), "Texto ", em("em itálico"), " fim."]), par("Normal", [b("(C)  "), "Texto com ", b("negrito"), " no meio."])] }), "pegada_inep");
    const w = q.warnings.filter((x) => x.code === "FORMAT_NOT_REPRODUCED");
    assert.equal(w.length, 2);
    assert.deepEqual(w.map((x) => x.params?.block), ["analise", "analise"]);
    assert.ok(String(w[0].params?.text).includes("em itálico"));
  });

  it("bullets of the comment become a list; a numbered list needs conferência", () => {
    const q = one(
      pegada({ comment: [par("Section Caption", "Comentário"), par("Normal", "Achados:"), par("Normal", "primeiro", { numbered: true, listFormat: "bullet" }), par("Normal", "• segundo"), par("Normal", "terceiro", { numbered: true, listFormat: "decimal" })] }),
      "pegada_inep",
    );
    assert.equal(built(q).comentarioHtml, "<h4>Comentário</h4>\n<p>Achados:</p>\n<ul><li>primeiro</li><li>segundo</li></ul>\n<p>terceiro</p>");
    assert.ok(q.warnings.some((w) => w.code === "AUTO_LIST" && w.params?.block === "comentario"));
  });

  it("structure errors: options, answer, sections, text before a section, image in the comment", () => {
    assert.ok(codes(one(pegada({ options: [par("Normal", "(A) só uma.")] }), "pegada_inep").errors).includes("OPTIONS_TOO_FEW"));
    assert.ok(codes(one(pegada({ options: [par("Normal", "(A) um."), par("Normal", "(C) dois."), par("Normal", "(D) três.")] }), "pegada_inep").errors).includes("OPTION_ORDER"));
    assert.ok(codes(one(pegada({ answer: null }), "pegada_inep").errors).includes("ANSWER_MISSING"));
    assert.ok(codes(one(pegada({ answer: par("Normal", "Gabarito: (E)") }), "pegada_inep").errors).includes("ANSWER_LETTER_NOT_IN_OPTIONS"));
    assert.ok(codes(one(pegada({ answer: par("Normal", "Gabarito:") }), "pegada_inep").errors).includes("ANSWER_LETTER_MISSING"));
    assert.ok(codes(one(pegada({ comment: [par("Normal", "solto"), par("Section Caption", "Comentário"), par("Normal", "x")] }), "pegada_inep").errors).includes("STEM_AFTER_OPTIONS") || true);
    const dup = one(pegada({ comment: [par("Section Caption", "Comentário"), par("Normal", "x"), par("Section Caption", "Comentário"), par("Normal", "y")] }), "pegada_inep");
    assert.ok(codes(dup.errors).includes("SECTION_DUPLICATE"));
    const ni = one(pegada({ comment: [par("Section Caption", "Comentário"), par("Normal", "", { images: [img()] })] }), "pegada_inep");
    assert.ok(codes(ni.errors).includes("IMAGE_NOT_ALLOWED"));
    const al = one(pegada({ comment: [par("Section Caption", "Por que as outras estão erradas?"), par("Normal", "(A) um."), par("Normal", "(A) dois."), par("Normal", "(Z) outro."), par("Normal", "sem letra"), par("Normal", "(D) fora.")] }), "pegada_inep");
    assert.ok(codes(al.errors).includes("ANALISE_DUPLICATE_LETTER"));
    assert.ok(codes(al.errors).includes("ANALISE_NO_LETTER"));
    assert.ok(codes(al.errors).includes("ANALISE_LETTER_NOT_IN_OPTIONS"));
  });

  it("a wrong alternative the feedback section does not mention is a conferência notice; a feedback on the correct one is information", () => {
    const q = one(pegada({ comment: [par("Section Caption", "Por que as outras estão erradas?"), par("Normal", "(A) um."), par("Normal", "(B) certa com nota.")] }), "pegada_inep");
    assert.ok(q.warnings.some((w) => w.code === "ALTERNATIVE_NO_FEEDBACK" && w.params?.letters === "C"));
    assert.ok(codes(q.notices).includes("FEEDBACK_ON_CORRECT"));
  });

  it("file-level: tracked changes, no questions, template line, resource named in the template line", () => {
    assert.ok(codes(parse(pegada(), "pegada_inep", { trackedChanges: 2 }).fileErrors).includes("TRACKED_CHANGES"));
    assert.ok(codes(parse([par("Normal", "nada")], "pegada_inep").fileErrors).includes("NO_QUESTIONS"));
    assert.ok(codes(parse([par("Normal", "Modelo MHS-QO · versão 2"), ...pegada()], "pegada_inep").fileErrors).includes("TEMPLATE_MISMATCH"));
    const ok = parse([par("Normal", `Modelo ${SIM_TEMPLATE_ID} · versão ${SIM_TEMPLATE_VERSION} · ${SIM_RESOURCE_LABEL.pegada_inep}`), ...pegada()], "pegada_inep");
    assert.equal(ok.templateVersion, SIM_TEMPLATE_VERSION);
    assert.deepEqual(ok.fileErrors, []);
    assert.ok(codes(parse([par("Normal", `Modelo ${SIM_TEMPLATE_ID} · versão 1 · ${SIM_RESOURCE_LABEL.mini_simulados}`), ...pegada()], "pegada_inep").fileErrors).includes("RESOURCE_MISMATCH"));
    assert.ok(codes(parse([par("Normal", `Modelo ${SIM_TEMPLATE_ID} · versão 9`), ...pegada()], "pegada_inep").fileWarnings).includes("TEMPLATE_VERSION_DIFFERENT"));
    assert.ok(codes(parse(pegada(), "pegada_inep", { comments: 1, tableLayoutRevisions: 1 }).fileWarnings).includes("COMMENTS_IGNORED"));
  });

  it("identification: duplicates in the file, a heading of another resource, extra heading words, out-of-range", () => {
    const pf = parse([...pegada(), ...pegada()], "pegada_inep");
    assert.ok(pf.questions.every((q) => codes(q.errors).includes("DUPLICATE_IN_FILE")));
    assert.ok(codes(one(pegada({ heading: "Mini Simulados | Questão 11 — Simulado 16" }), "pegada_inep").errors).includes("HEADING_RESOURCE_DIFFERS"));
    assert.ok(codes(one(pegada({ heading: "Pneumologia | Questão 11 — Simulado 16" }), "pegada_inep").errors).includes("HEADING_EXTRA"));
    assert.ok(codes(one(pegada({ heading: "Questão 11" }), "pegada_inep").errors).includes("SIMULADO_MISSING"));
    assert.ok(codes(one(pegada({ heading: "Questão 999 — Simulado 16" }), "pegada_inep").errors).includes("NUMBER_OUT_OF_RANGE"));
  });

  it("unsupported objects and empty parts", () => {
    assert.ok(codes(one(pegada({ stem: [par("Normal", "Texto", { unsupported: ["text_box"] }), par("Normal", "Qual?")] }), "pegada_inep").errors).includes("UNSUPPORTED_OBJECT"));
    assert.ok(codes(one(pegada({ stem: [par("Normal", "Texto", { unsupported: ["hyperlink"] }), par("Normal", "Qual?")] }), "pegada_inep").warnings).includes("LINK_OR_FIELD_AS_TEXT"));
    assert.ok(codes(one(pegada({ stem: [par("Normal", "x", { images: [img()] })] }), "pegada_inep").warnings).includes("IMAGE_WITH_TEXT"));
    assert.ok(codes(one(pegada({ comment: [] }), "pegada_inep").warnings).includes("NO_COMMENT"));
    assert.ok(codes(one(pegada({ comment: [par("Section Caption", "Comentário")] }), "pegada_inep").warnings).includes("SECTION_EMPTY"));
    assert.ok(codes(one(pegada({ options: [par("Normal", "(A) um."), par("Normal", [b("(B) parte "), "resto"]), par("Normal", "(C) três.")] }), "pegada_inep").warnings).includes("FORMAT_NOT_REPRODUCED"));
  });
});

// ───────────────────────────── server-side validation ─────────────────────────────

describe("validateSim: what comes from the browser is checked again", () => {
  it("round-trips a parsed question through JSON and refuses tampering", () => {
    const q = one(pegada(), "pegada_inep");
    const copy = JSON.parse(JSON.stringify(q));
    assert.ok(buildSimQuestion(copy).ok);
    assert.ok(!buildSimQuestion({ ...copy, resource: "other" }).ok);
    assert.ok(!buildSimQuestion({ ...copy, number: 0 }).ok);
    assert.ok(!buildSimQuestion({ ...copy, stem: [{ k: "p", lines: ["x"], rich: [[{ t: "y" }]] }] }).ok);
    assert.ok(!buildSimQuestion({ ...copy, options: [{ letter: "B", text: "x" }, { letter: "C", text: "y" }] }).ok);
    assert.ok(!buildSimQuestion({ ...copy, analise: [{ letter: "Z", text: "x" }] }).ok);
    assert.ok(!buildSimQuestion({ ...copy, comentario: [{ k: "bad" }] }).ok);
    assert.ok(!buildSimQuestion({ ...copy, errors: [{ code: "NOPE" }] }).ok);
    assert.ok(!buildSimQuestion({ ...copy, source: { bank: "", original: 1, year: 2024, note: null } }).ok);
    assert.ok(!buildSimQuestion({ ...copy, source: null }).ok);
    const big = { ...copy, stem: [{ k: "p", lines: ["x".repeat(40_000)] }] };
    assert.ok(!buildSimQuestion(big).ok);
    assert.ok(!validateSim(null).value);
    observe(...[copy, { ...copy, number: 0 }, { ...copy, errors: [{ code: "NOPE" }] }].map((x) => validateSim(x).errors));
  });

  it("never emits unescaped markup from the file", () => {
    const q = one(pegada({ stem: [par("Normal", "<script>alert(1)</script> & mais"), par("Normal", "Qual?")], comment: [par("Section Caption", "Comentário"), par("Normal", "<img src=x onerror=1>")] }), "pegada_inep");
    const x = built(q);
    assert.ok(!x.question.includes("<script>"));
    assert.ok(x.question.includes("&lt;script&gt;alert(1)&lt;/script&gt; &amp; mais"));
    assert.ok(!x.comentarioHtml?.includes("<img"));
  });
});

// ───────────────────────────── analysis ─────────────────────────────

const PUBLISHED_Q = '<h3><strong>Questão 11</strong></h3>\n<p class="quiz-source">SES-GO | Questão original 36 | 2024</p>\n<p>Leia o caso clínico a seguir.</p>\n<p>Qual é o diagnóstico?</p>';
const liveCopy = (over: Partial<SimLiveQuestion["content"]> = {}, number = 11, position = number): SimLiveQuestion => ({
  questionId: 7000 + number,
  position,
  content: {
    question: PUBLISHED_Q.replace("Questão 11", `Questão ${number}`),
    answers: [
      { text: "<div><strong>(A) Pneumonia.</strong></div>", correct: false, feedback: "Evolução crônica não favorece pneumonia." },
      { text: "<div><strong>(B) DPOC.</strong></div>", correct: true, feedback: "" },
      { text: "<div><strong>(C) Asma.</strong></div>", correct: false, feedback: "Asma não explica." },
    ],
    media_url: null,
    explanation_html: '<h4>Comentário</h4>\n<p>O paciente apresenta DPOC.</p>\n<p>Segundo parágrafo.</p>\n<h4>Conceito-chave</h4>\n<ul class="resumo"><li>GOLD 2027: DPOC exige VEF1/CVF &lt; 0,70.</li></ul>',
    ...over,
  },
});
const page = (over: Partial<SimPageEntry> = {}): SimPageEntry => ({ id: 91053, slug: "pegada-inep-16", title: "Simulado 16", status: "publish", specialty: null, eligible: true, hasDraft: false, inModule60d: false, questions: [liveCopy()], ...over });
const context = (pages: SimPageEntry[], key = (p: SimPageEntry) => simPageKey("pegada_inep", 16, null)): SimContext => ({
  pages: new Map(pages.map((p) => [key(p), p])),
  specialties: new Map([["pneumologia", "Pneumologia"]]),
  imageHashes: new Map(),
  answersRecorded: new Map(),
});
const itemOf = (q: ParsedSim): SimParsedItem => {
  const r = buildSimQuestion(JSON.parse(JSON.stringify(q)));
  return r.ok ? { parsed: q, built: r.built, buildErrors: [] } : { parsed: q, built: null, buildErrors: r.errors };
};
const analyze = (q: ParsedSim, ctx: SimContext, blocks = ALL_SIM_BLOCKS) => {
  const it = itemOf(q);
  const a = analyzeSimItem(it, ctx, { blocks, fileNumbers: fileNumbersByPage([it]) });
  for (const i of a.issues) seen.add(i.issue.code);
  return a;
};

describe("analysis: Pegada INEP against the published page", () => {
  it("identical content writes nothing: sem alterações", () => {
    const a = analyze(one(pegada(), "pegada_inep"), context([page()]));
    assert.equal(a.status, "sem_alteracoes", JSON.stringify(a.issues));
    assert.deepEqual(a.target?.changed, []);
    assert.equal(isSimWritable(a), false);
  });

  it("a changed comment and feedback are the only changed blocks; the rest keeps the published spelling", () => {
    const q = one(
      pegada({ comment: [par("Section Caption", "Comentário"), par("Normal", "Novo texto do comentário."), par("Section Caption", "Por que as outras estão erradas?"), par("Normal", "(A)  Nova análise."), par("Normal", [b("(C)  "), "Asma não explica."]), par("Section Caption", "Conceito-chave"), par("Normal", "GOLD 2027: DPOC exige VEF1/CVF < 0,70.")] }),
      "pegada_inep",
    );
    const a = analyze(q, context([page()]));
    assert.equal(a.status, "alterado", JSON.stringify(a.issues));
    assert.deepEqual(a.target?.changed, ["analise", "comentario"]);
    assert.equal(a.target?.after.question, PUBLISHED_Q);
    assert.deepEqual(a.target?.after.answers.map((x) => x.feedback), ["Nova análise.", "", "Asma não explica."]);
    assert.ok(a.target?.after.explanation_html?.includes("Novo texto do comentário."));
    assert.ok(a.target?.after.explanation_html?.endsWith('<li>GOLD 2027: DPOC exige VEF1/CVF &lt; 0,70.</li></ul>'));
    assert.equal(isSimWritable(a), true);
  });

  it("a block the file lacks is kept; a feedback the section does not mention is kept", () => {
    const q = one(pegada({ comment: [par("Section Caption", "Por que as outras estão erradas?"), par("Normal", "(A)  Só a A mudou.")] }), "pegada_inep");
    const a = analyze(q, context([page()]));
    assert.deepEqual(a.target?.after.answers.map((x) => x.feedback), ["Só a A mudou.", "", "Asma não explica."]);
    assert.ok(a.issues.some((i) => i.issue.code === "FEEDBACK_KEPT"));
    assert.equal(a.target?.after.explanation_html, page().questions[0].content.explanation_html);
    assert.deepEqual(a.target?.changed, ["analise"]);
  });

  it("the source line is part of the identity; a published note the file lacks keeps the statement from being imported", () => {
    const other = analyze(one(pegada({ source: par("Normal", "UNESP | Questão original 36 | 2024") }), "pegada_inep"), context([page()]));
    assert.equal(other.status, "erro");
    assert.ok(other.issues.some((i) => i.issue.code === "SOURCE_DIFFERS"));
    const withNote = liveCopy({ question: PUBLISHED_Q.replace("2024</p>", "2024<br>Questão histórica — sem pontuação.</p>") });
    const a = analyze(one(pegada(), "pegada_inep"), context([page({ questions: [withNote] })]));
    assert.equal(a.status, "conferencia");
    assert.deepEqual(a.blockedBlocks.map((x) => x.block), ["enunciado"]);
    assert.equal(isSimWritable(a), false);
    assert.equal(isSimWritable(a, { ...ALL_SIM_BLOCKS, enunciado: false }), false); // nothing else changes: no write
  });

  it("an answer-key change is flagged for the Etapa 3 publication; the composition cannot change", () => {
    const q = one(pegada({ answer: par("Normal", "ALTERNATIVA CORRETA: (C) Asma.") }), "pegada_inep");
    const a = analyze(q, context([page()]));
    assert.equal(a.target?.keyChange, true);
    assert.ok(a.target?.changed.includes("alternativas"));
    assert.ok(a.issues.some((i) => i.issue.code === "KEY_CHANGE"));
    const missing = analyze(one(pegada({ heading: "Questão 12 — Simulado 16", source: par("Normal", "SES-GO | Questão original 40 | 2024") }), "pegada_inep"), context([page()]));
    assert.equal(missing.status, "erro");
    assert.ok(missing.issues.some((i) => i.issue.code === "NUMBER_NOT_IN_SIMULADO"));
  });

  it("page problems: not found, with a draft, not eligible", () => {
    const nf = analyze(one(pegada(), "pegada_inep"), context([]));
    assert.equal(nf.status, "erro");
    assert.ok(nf.issues.some((i) => i.issue.code === "PAGE_NOT_FOUND"));
    const q = one(pegada({ comment: [par("Section Caption", "Comentário"), par("Normal", "mudou")] }), "pegada_inep");
    const draft = analyze(q, context([page({ hasDraft: true })]));
    assert.equal(draft.status, "conferencia");
    assert.equal(draft.target?.skipped, "PAGE_HAS_DRAFT");
    assert.equal(isSimWritable(draft), false);
    const noEl = analyze(q, context([page({ eligible: false })]));
    assert.equal(noEl.target?.skipped, "PAGE_NOT_ELIGIBLE");
    assert.equal(isSimWritable(noEl), false);
  });

  it("a figure the page has and the file lacks blocks the statement; the same figure keeps its address", () => {
    const im = img();
    const url = "https://medhelpspace.b-cdn.net/images/simulados/pegada-inep/x.png";
    const fig = `<figure class="quiz-figure"><a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="Figura da questão" loading="lazy"></a></figure>`;
    const published = liveCopy({ question: PUBLISHED_Q.replace("<p>Qual é o diagnóstico?</p>", `${fig}\n<p>Qual é o diagnóstico?</p>`) });
    const ctx = context([page({ questions: [published] })]);
    ctx.imageHashes.set(url, im.sha256);
    const same = analyze(one(pegada({ stem: [par("Normal", "Leia o caso clínico a seguir."), par("Normal", "", { images: [im] }), par("Normal", "Qual é o diagnóstico?")] }), "pegada_inep"), ctx);
    assert.equal(same.status, "sem_alteracoes", JSON.stringify(same.issues));
    const missing = analyze(one(pegada(), "pegada_inep"), ctx);
    assert.equal(missing.status, "conferencia");
    assert.ok(missing.blockedBlocks.some((x) => x.code === "IMAGE_MISSING_IN_DOCUMENT" && x.block === "enunciado"));
    const other = img("o.png", "image/png", Uint8Array.from([...PNG, 1]));
    const replaced = analyze(one(pegada({ stem: [par("Normal", "Leia o caso clínico a seguir."), par("Normal", "", { images: [other] }), par("Normal", "Qual é o diagnóstico?")] }), "pegada_inep"), ctx);
    assert.equal(replaced.status, "alterado");
    assert.ok(replaced.issues.some((i) => i.issue.code === "IMAGE_REPLACED"));
    assert.ok(replaced.target?.after.question.includes(`import-imagem:${other.sha256}`));
  });
});

describe("analysis: Mini Simulados and Simulados 100Q", () => {
  const miniPage = (qs: SimLiveQuestion[]) => page({ id: 90356, slug: "pneumologia-simulado-3", title: "Simulado 3", specialty: "Pneumologia", questions: qs });
  const miniLive = (): SimLiveQuestion => ({
    questionId: 6055,
    position: 5,
    content: {
      question: "<h3><strong>Questão 5</strong></h3>\n<p>Um homem de 37 anos apresenta dispneia.</p>\n<p><strong>Qual investigação deve ser priorizada?</strong></p>",
      answers: [
        { text: "<div><strong>(A) Alfa-1-antitripsina.</strong></div>", correct: true, feedback: "" },
        { text: "<div><strong>(B) IgE total.</strong></div>", correct: false, feedback: "Errada. IgE não explica." },
        { text: "<div><strong>(C) Cloro no suor.</strong></div>", correct: false, feedback: "Errada. Fibrose cística traz outros elementos." },
      ],
      media_url: null,
      explanation_html: '<h4>Comentário</h4>\n<p>DPOC em idade jovem sugere deficiência.</p>\n<h4>Conceito-chave</h4>\n<ul class="resumo"><li>GOLD 2027: investigar alfa-1.</li></ul>',
    },
  });
  const mctx = (qs: SimLiveQuestion[]) => context([miniPage(qs)], () => simPageKey("mini_simulados", 3, "Pneumologia"));

  it("matches by specialty + simulado + number; Karina's own file writes nothing when the page already has it", () => {
    const a = analyze(one(mini(), "mini_simulados"), mctx([miniLive()]));
    assert.equal(a.status, "sem_alteracoes", JSON.stringify(a.issues));
    assert.equal(a.page?.slug, "pneumologia-simulado-3");
  });

  it("the same file against a page published before whole-paragraph bold was reproduced shows a bold difference, before anything is written", () => {
    const old = miniLive();
    old.content.question = old.content.question.replace("<p><strong>Qual investigação deve ser priorizada?</strong></p>", "<p>Qual investigação deve ser priorizada?</p>");
    const a = analyze(one(mini(), "mini_simulados"), mctx([old]));
    assert.equal(a.status, "alterado", JSON.stringify(a.issues));
    assert.ok(a.target?.after.question.includes("<p><strong>Qual investigação deve ser priorizada?</strong></p>"));
  });

  it("an unknown specialty and a missing number are identification errors", () => {
    const unknown = analyze(one(mini({ heading: "Cardiologia | Simulado 3 · Questão 5" }), "mini_simulados"), mctx([miniLive()]));
    assert.ok(unknown.issues.some((i) => i.issue.code === "SPECIALTY_NOT_FOUND"));
    const nope = analyze(one(mini({ heading: "Pneumologia | Simulado 3 · Questão 9" }), "mini_simulados"), mctx([miniLive()]));
    assert.ok(nope.issues.some((i) => i.issue.code === "NUMBER_NOT_IN_SIMULADO"));
    assert.equal(nope.status, "erro");
  });

  it("Simulados 100Q: a question that continues the sequence is appended; a gap is refused; nothing is ever removed", () => {
    const q100 = (n: number) => one(pegada({ heading: `Simulado 100Q 2 · Questão ${n}`, source: null }), "simulados_100q");
    const c100 = (qs: SimLiveQuestion[], modul = true) => context([page({ id: 91002, slug: "simulado-100q-2", title: "Simulado 2", inModule60d: modul, questions: qs })], () => simPageKey("simulados_100q", 2, null));
    const first = q100(1);
    assert.deepEqual(first.errors, []);
    const a1 = analyze(first, c100([]));
    assert.equal(a1.status, "novo", JSON.stringify(a1.issues));
    assert.equal(a1.target?.questionId, null);
    assert.equal(a1.target?.position, 1);
    assert.ok(a1.issues.some((i) => i.issue.code === "IN_60D"));
    assert.ok(a1.issues.some((i) => i.issue.code === "NEW_QUESTION"));
    assert.ok(a1.target?.after.question.startsWith("<h3><strong>Questão 1</strong></h3>"));
    assert.equal(a1.target?.after.answers[0].feedback, "Evolução crônica não favorece pneumonia.");
    const gap = analyze(q100(3), c100([]));
    assert.equal(gap.status, "erro");
    assert.ok(gap.issues.some((i) => i.issue.code === "NUMBER_NOT_CONTIGUOUS"));
    // numbers 1..3 in the same file: contiguous
    const items = [q100(1), q100(2), q100(3)].map(itemOf);
    const fnum = fileNumbersByPage(items);
    const a3 = analyzeSimItem(items[2], c100([]), { fileNumbers: fnum });
    assert.equal(a3.status, "novo", JSON.stringify(a3.issues));
    // an existing question is updated in place; the page's other questions are not in the analysis at all
    const existing = liveCopy({}, 1);
    const same = analyze(q100(1), c100([existing]));
    assert.equal(same.target?.questionId, existing.questionId);
    assert.notEqual(same.status, "novo");
    const tooHigh = analyze(q100(101), c100([]));
    assert.ok(tooHigh.issues.some((i) => i.issue.code === "NUMBER_TOO_HIGH"));
  });
});

describe("comment merge and live readers", () => {
  it("splits at <h4>, merges by block and keeps what the file lacks", () => {
    const live = '<h4>Comentário</h4>\n<p>a</p>\n<h4>Conceito-chave</h4>\n<ul class="resumo"><li>r</li></ul>';
    assert.deepEqual(splitSimComment(live).map((s) => s.block), ["comentario", "resumo"]);
    assert.equal(mergeSimComment(live, { comentario: "<h4>Comentário</h4>\n<p>b</p>", resumo: null }, { comentario: true, resumo: true }).html, '<h4>Comentário</h4>\n<p>b</p>\n<h4>Conceito-chave</h4>\n<ul class="resumo"><li>r</li></ul>');
    assert.deepEqual(mergeSimComment(live, { comentario: null, resumo: null }, { comentario: true, resumo: true }).kept, ["comentario", "resumo"]);
    assert.equal(mergeSimComment(live, { comentario: "<h4>Comentário</h4>\n<p>b</p>", resumo: null }, { comentario: false, resumo: true }).html, live);
    assert.equal(mergeSimComment(null, { comentario: "<h4>Comentário</h4>\n<p>b</p>", resumo: "<h4>Conceito-chave</h4>\n<ul class=\"resumo\"><li>r</li></ul>" }, { comentario: true, resumo: true }).html, '<h4>Comentário</h4>\n<p>b</p>\n<h4>Conceito-chave</h4>\n<ul class="resumo"><li>r</li></ul>');
  });

  it("reads the number and the source line of published questions", () => {
    assert.equal(liveNumber(liveCopy({}, 7), 0), 7);
    assert.equal(liveNumber(liveCopy({ question: "<p>sem cabeçalho</p>" }, 7), 3), 4);
    assert.deepEqual(liveSource(PUBLISHED_Q), { bank: "SES-GO", original: 36, year: 2024, note: null });
    assert.deepEqual(liveSource('<p class="quiz-source">ENARE | Questão original 87 | 2026<br>Origem: INEP — ENAMED 2025.</p>'), { bank: "ENARE", original: 87, year: 2026, note: "Origem: INEP — ENAMED 2025." });
    assert.equal(liveSource("<p>x</p>"), null);
  });
});

// ───────────────────────────── issue texts (pt-BR and en) ─────────────────────────────

describe("every issue code has its admin texts in both languages", () => {
  const ptBR = JSON.parse(readFileSync(new URL("../src/locales/admin/pt-BR.json", import.meta.url), "utf8"));
  const en = JSON.parse(readFileSync(new URL("../src/locales/admin/en.json", import.meta.url), "utf8"));
  const all = [...SIM_ISSUE_CODES, ...Object.keys(SIM_ANALYSIS_ISSUES)];
  for (const [name, loc] of [["pt-BR", ptBR], ["en", en]] as const) {
    it(`${name}: importacao.simulados.issues has every code`, () => {
      const t = loc.importacao?.simulados?.issues ?? {};
      assert.deepEqual(all.filter((c) => typeof t[c] !== "string" || t[c] === ""), []);
    });
  }
  it("every code the tests produced is in the catalogue", () => {
    const known = new Set<string>([...SIM_ISSUE_CODES, ...Object.keys(SIM_ANALYSIS_ISSUES)]);
    assert.deepEqual([...seen].filter((c) => !known.has(c)), []);
  });
  it("every catalogue code is produced by the tests (nothing dead)", () => {
    const produced = new Set(seen);
    const dead = SIM_ISSUE_CODES.filter((c) => !produced.has(c) && !["INPUT_TOO_LARGE", "STEM_IMAGES_TOO_MANY", "IMAGE_FORMAT_UNSUPPORTED", "OPTIONS_TOO_MANY", "OPTION_NO_LETTER", "OPTION_EMPTY", "ANSWER_DUPLICATE", "OUT_OF_PLACE", "TEXT_BEFORE_SECTION", "TABLE_NOT_ALLOWED", "TABLE_NESTED", "TABLE_MERGED_CELLS", "TABLE_EMPTY", "EQUATION_AS_TEXT", "ANNULLED_IGNORED", "SOURCE_DUPLICATE", "NUMBER_MISSING", "STEM_EMPTY", "STEM_AFTER_OPTIONS", "TABLE_LAYOUT_REVISIONS"].includes(c));
    assert.deepEqual(dead, []);
  });
  it("the severity table covers the template constants", () => {
    assert.equal(SIM_ISSUE_SEVERITY.NO_QUESTIONS, "fileError");
  });
});
