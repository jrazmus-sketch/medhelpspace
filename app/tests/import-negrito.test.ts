/**
 * Whole-paragraph bold in every Word importer (Karina 2026-12-14): "the bold applied to a whole paragraph is not
 * reproduced during the import ... preserve the partial highlights and the paragraphs entirely in bold". Built from real
 * .docx bytes (fflate), through the reader and the parsers, so what is proved is what the editor's file would give:
 *   - a paragraph whose every run is bold on its own (Ctrl+B on the selection),
 *   - a paragraph that is bold because of its Word paragraph style,
 *   - and that the structural paragraphs (headings, section titles, labels, quote blocks) keep their handling.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readDocx } from "@/lib/import/docx-reader";
import { parseLessonsDocument } from "@/lib/import/licoes/word-licoes";
import { blocksToHtml } from "@/lib/import/licoes/modelo";
import { LESSON_RESOURCES, type LessonResource } from "@/lib/import/licoes/recursos";
import { buildSimQuestion, parseSimulados, type SimResource } from "@/lib/import/simulados";
import { buildFcCard, parseFlashcards } from "@/lib/import/flashcards";
import type { ParsedLesson } from "@/lib/import/licoes/tipos";
import { br, li, makeLessonDocx, p, r, table } from "./helpers/docx-licoes";

// Word's own heading and quote styles are bold, so are the template's label styles (Categoria, Secao) and the body style
// that carries bold ("Corpo negrito"): the structural ones must not leak that bold into the content
const BOLD_STYLES = ["Heading1", "Heading2", "Heading3", "Secao", "Categoria", "Quote", "CorpoNegrito"];
const read = (body: string) => readDocx(makeLessonDocx(body, { boldStyles: BOLD_STYLES }), { rich: true });
const html = (l: ParsedLesson) => blocksToHtml(l.blocks);

const LABEL: Record<LessonResource, string> = { resumos: "Resumos", revalida_up: "Revalida Up", formula: "Fórmula MedHelp", paginas_60d: "Páginas 60D", medvoice: "MedVoice" };
const HEAD = (res: LessonResource) => p("Chamada", `Modelo MHS-LI · versão 1 · ${LABEL[res]}`);

describe("lessons: a paragraph entirely in bold", () => {
  const BODY =
    p("Heading1", "Lição de teste") +
    p("Categoria", "Clínica Médica · Cardiologia · Arritmias") +
    p("Heading2", "Seção A") +
    p("Secao", "Seção B") +
    p(null, r("Tudo em negrito, run a run.", { b: true })) +
    p(null, r("Primeira parte ", { b: true }) + r("e segunda parte, ", { b: true, i: true }) + r("todas em negrito.", { b: true })) +
    p("CorpoNegrito", "Negrito pelo estilo do parágrafo.") +
    p(null, r("Parcial ") + r("negrito", { b: true }) + r(" fim.")) +
    li(false, 0, r("Item todo em negrito", { b: true })) +
    li(false, 0, "Item simples") +
    table([[r("Cabeçalho", { b: true }), "B"], [r("Célula toda em negrito", { b: true }), "Célula normal"]]) +
    p("Quote", "Citação do estilo bold");

  for (const resource of LESSON_RESOURCES) {
    it(`${LABEL[resource]}: the whole-bold paragraphs keep their bold, the structure is untouched`, async () => {
      const parsed = parseLessonsDocument(await read(HEAD(resource) + BODY), resource);
      assert.equal(parsed.lessons.length, 1);
      const l = parsed.lessons[0];
      assert.deepEqual(l.issues.filter((i) => !["LEGACY_LAYOUT"].includes(i.code)), []);
      assert.equal(l.classification?.topic, "Arritmias");
      // headings and section titles: no <strong> from the style; body: direct whole bold and style bold are <strong>
      const out = html(l);
      assert.ok(out.startsWith("<h2>Seção A</h2><h2>Seção B</h2>"), out);
      assert.ok(out.includes("<p><strong>Tudo em negrito, run a run.</strong></p>"), out);
      assert.ok(out.includes("<p><strong>Primeira parte </strong><strong><em>e segunda parte, </em></strong><strong>todas em negrito.</strong></p>"), out);
      assert.ok(out.includes("<p><strong>Negrito pelo estilo do parágrafo.</strong></p>"), out);
      assert.ok(out.includes("<p>Parcial <strong>negrito</strong> fim.</p>"), out);
      assert.ok(out.includes("<ul><li><strong>Item todo em negrito</strong></li><li>Item simples</li></ul>"), out);
      assert.ok(out.includes("<td><strong>Célula toda em negrito</strong></td><td>Célula normal</td>"), out);
      assert.ok(out.endsWith("<blockquote><p>Citação do estilo bold</p></blockquote>"), out);
    });
  }

  it("MedVoice: a block title typed all in bold, or bold by the style, is still the site's one bold brand-colour paragraph; the narration all in bold keeps it", async () => {
    const body =
      HEAD("medvoice") +
      p("Heading1", "AVC Isquêmico") +
      p(null, r("Bloco 1 – Introdução", { b: true })) +
      p(null, r("Fala toda em negrito.", { b: true })) +
      p("CorpoNegrito", "Bloco 2 – Fisiopatologia") +
      p(null, "Fala simples.");
    const l = parseLessonsDocument(await read(body), "medvoice").lessons[0];
    assert.equal(
      html(l),
      `<p><span class="prose-brand-color"><strong>Bloco 1 – Introdução</strong></span></p><p><strong>Fala toda em negrito.</strong></p>` +
        `<p><span class="prose-brand-color"><strong>Bloco 2 – Fisiopatologia</strong></span></p><p>Fala simples.</p>`,
    );
  });

  it("Revalida Up: the PADRÃO DE PROVA block keeps its label in bold and nothing more, a Quote paragraph takes no bold from its style, an insight all in bold keeps it", async () => {
    const body =
      HEAD("revalida_up") +
      p("Heading1", "Tema Up") +
      p("Heading3", "① Insight") +
      p(null, r("Insight todo em negrito.", { b: true })) +
      p(null, "PADRÃO DE PROVA: dispneia → DPOC") +
      p("Quote", "Citação do estilo.");
    const l = parseLessonsDocument(await read(body), "revalida_up").lessons[0];
    assert.equal(html(l), "<h3>① Insight</h3><p><strong>Insight todo em negrito.</strong></p><blockquote><p><strong>PADRÃO DE PROVA:</strong> dispneia → DPOC</p></blockquote><blockquote><p>Citação do estilo.</p></blockquote>");
  });

  it("Fórmula MedHelp: the header paragraph (title in bold with a line break, line in italic) is as before; a body paragraph all in bold keeps it", async () => {
    const body =
      HEAD("formula") +
      p("Heading1", "Crise Hipertensiva") +
      p("Heading2", "Crise Hipertensiva") +
      p(null, r("CRISE HIPERTENSIVA", { b: true }) + br({ b: true }) + r("Fórmula MedHelp – Decisão Treinada | MedHelpSpace Revalida", { i: true })) +
      p(null, r("O que fazer? ✔", { b: true }));
    const l = parseLessonsDocument(await read(body), "formula").lessons[0];
    assert.equal(html(l), "<h2>Crise Hipertensiva</h2><p><strong>CRISE HIPERTENSIVA</strong><br /><em>Fórmula MedHelp – Decisão Treinada | MedHelpSpace Revalida</em></p><p><strong>O que fazer? ✔</strong></p>");
  });
});

// ───────────────────────────── simulados (Pegada INEP, Mini Simulados, Simulados 100Q) ─────────────────────────────

const simDocx = (body: string) => makeLessonDocx(body, { boldStyles: BOLD_STYLES });
function simBody(resource: SimResource, stem: string, comment: string): string {
  const heading = resource === "mini_simulados" ? "Pneumologia | Simulado 3 · Questão 5" : resource === "simulados_100q" ? "Simulado 100Q 2 · Questão 14" : "Questão 11 — Simulado 16";
  return (
    p("Heading1", heading) +
    (resource === "mini_simulados" ? p(null, "Mini Simulados por Área  |  Gabarito preservado: B") : "") +
    (resource === "pegada_inep" ? p(null, r("SES-GO | Questão original 36 | 2024", { b: true })) : "") +
    stem +
    p(null, "(A) Pneumonia.") +
    p(null, "(B) DPOC.") +
    p(null, "(C) Asma.") +
    p(null, r("Alternativa correta: (B) DPOC.", { b: true })) +
    comment
  );
}

describe("simulados: a paragraph entirely in bold", () => {
  for (const resource of ["pegada_inep", "mini_simulados", "simulados_100q"] as const) {
    it(`${resource}: the stem, the comment and the Conceito-chave keep a whole-paragraph bold, direct or from the style; no notice about it`, async () => {
      const stem =
        p(null, "Leia o caso clínico a seguir.") +
        p(null, r("Qual é o diagnóstico?", { b: true })) +
        p("CorpoNegrito", "Escolha uma alternativa.");
      const comment =
        p("Secao", "Comentário") +
        p(null, "O paciente apresenta DPOC.") +
        p(null, r("Parágrafo todo em negrito.", { b: true })) +
        p("CorpoNegrito", "Parágrafo em negrito pelo estilo.") +
        p("Secao", "Por que as outras estão erradas?") +
        p(null, r("(A)  ", { b: true }) + r("Evolução crônica não favorece pneumonia.")) +
        p(null, r("(C)  ", { b: true }) + r("Asma não explica.")) +
        p("Secao", "Conceito-chave") +
        p(null, r("GOLD 2027: item todo em negrito.", { b: true }));
      const file = parseSimulados(await readDocx(simDocx(simBody(resource, stem, comment)), { rich: false }), resource);
      assert.deepEqual(file.fileErrors, []);
      assert.equal(file.questions.length, 1);
      const q = file.questions[0];
      assert.deepEqual(q.errors, []);
      assert.deepEqual([...q.warnings, ...q.notices].filter((i) => /BOLD/.test(i.code)), []);
      const res = buildSimQuestion(q);
      assert.ok(res.ok, JSON.stringify(res.ok ? null : res.errors));
      if (!res.ok) return;
      const x = res.built;
      assert.ok(x.question.includes("<p>Leia o caso clínico a seguir.</p>\n<p><strong>Qual é o diagnóstico?</strong></p>\n<p><strong>Escolha uma alternativa.</strong></p>"), x.question);
      assert.equal(x.comentarioHtml, "<h4>Comentário</h4>\n<p>O paciente apresenta DPOC.</p>\n<p><strong>Parágrafo todo em negrito.</strong></p>\n<p><strong>Parágrafo em negrito pelo estilo.</strong></p>");
      assert.equal(x.resumoHtml, '<h4>Conceito-chave</h4>\n<ul class="resumo"><li><strong>GOLD 2027: item todo em negrito.</strong></li></ul>');
    });
  }

  it("the structural paragraphs of the file (heading, section titles, answer line) never become bold content", async () => {
    const file = parseSimulados(await readDocx(simDocx(simBody("pegada_inep", p(null, "Pergunta?"), p("Secao", "Comentário") + p(null, "Texto."))), { rich: false }), "pegada_inep");
    const res = buildSimQuestion(file.questions[0]);
    assert.ok(res.ok);
    if (!res.ok) return;
    assert.equal(res.built.comentarioHtml, "<h4>Comentário</h4>\n<p>Texto.</p>");
    // the heading, the source line (bold in the file) and the answer line are the platform's own structure
    assert.ok(res.built.question.startsWith('<h3><strong>Questão 11</strong></h3>\n<p class="quiz-source">SES-GO | Questão original 36 | 2024</p>\n<p>Pergunta?</p>'), res.built.question);
  });

  it("a feedback line entirely in bold cannot be shown (plain text on the platform): flagged for review before publication, never dropped silently", async () => {
    const comment = p("Secao", "Por que as outras estão erradas?") + p(null, r("(A)  Evolução crônica não favorece pneumonia.", { b: true })) + p(null, r("(C)  ", { b: true }) + r("Asma não explica."));
    const file = parseSimulados(await readDocx(simDocx(simBody("pegada_inep", p(null, "Pergunta?"), comment)), { rich: false }), "pegada_inep");
    const w = file.questions[0].warnings.filter((i) => i.code === "FORMAT_NOT_REPRODUCED");
    assert.equal(w.length, 1);
    assert.equal(w[0].params?.format, "bold");
    assert.equal(w[0].params?.block, "analise");
    assert.match(String(w[0].params?.text), /^\(A\)/);
  });
});

// ───────────────────────────── flashcards ─────────────────────────────

describe("flashcards: a question, answer or tip entirely in bold", () => {
  it("keeps the whole-bold question (direct run bold) and the whole-bold answer (paragraph style); the tip and the plain card are as before", async () => {
    const body =
      p("Heading2", "specialty: pneumologia subject: Asma") +
      p("Heading2", "Card 1") +
      p(null, r("Qual a primeira linha na crise de asma?", { b: true })) +
      p(null, "") +
      p("CorpoNegrito", "Beta-2 agonista inalatório de curta ação.") +
      p("Heading2", "Card 2") +
      p(null, "Pergunta simples?") +
      p(null, "") +
      p(null, r("Resposta com ") + r("parte", { b: true }) + r(" em negrito."));
    const doc = await readDocx(makeLessonDocx(body, { boldStyles: BOLD_STYLES }));
    const pf = parseFlashcards(doc);
    assert.equal(pf.cards.length, 2);
    for (const c of pf.cards) assert.deepEqual(c.issues, []);
    const one = buildFcCard(pf.cards[0]);
    assert.ok(one.ok);
    assert.equal(one.ok && one.built.front, "<strong>Qual a primeira linha na crise de asma?</strong>");
    assert.equal(one.ok && one.built.back, "<strong>Beta-2 agonista inalatório de curta ação.</strong>");
    const two = buildFcCard(pf.cards[1]);
    assert.ok(two.ok);
    assert.equal(two.ok && two.built.front, "Pergunta simples?");
    assert.equal(two.ok && two.built.back, "Resposta com <strong>parte</strong> em negrito.");
  });
});
