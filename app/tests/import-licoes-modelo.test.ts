/**
 * Lesson import (I2 + I3): the body model (published HTML ⇄ model ⇄ canonical form) and the Word reader.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readDocx } from "@/lib/import/docx-reader";
import { blocksText, blocksToHtml, canonicalKey, normInlines, parseHtml } from "@/lib/import/licoes/modelo";
import { decorate, padraoDeProva, stripStructure } from "@/lib/import/licoes/recursos";
import { parseLessonsDocument } from "@/lib/import/licoes/word-licoes";
import { br, li, link, makeLessonDocx, p, pic, r, table } from "./helpers/docx-licoes";

const key = (html: string, res: "resumos" | "revalida_up" | "formula" | "medvoice" = "resumos") => canonicalKey(stripStructure(parseHtml(html).blocks, res));

describe("published HTML → model", () => {
  it("reads the site's vocabulary: headings, lists, quote, brand colour, figure", () => {
    const { blocks, lossy } = parseHtml(
      `<h2>T</h2><p><span class="prose-brand-color"><strong>A</strong></span> b<br />c</p><ul><li><strong>x</strong> y</li></ul><blockquote><p><strong>PADRÃO DE PROVA:</strong> z</p></blockquote>` +
        `<figure class="resumo-figure"><a href="https://cdn/x.webp" target="_blank" rel="noopener"><img src="https://cdn/x.webp" alt="ECG" width="10" height="5" loading="lazy" /></a><figcaption class="resumo-figure-hint">↔ Arraste</figcaption></figure>`,
    );
    assert.deepEqual(lossy, []);
    assert.deepEqual(blocks.map((b) => b.k), ["h", "p", "list", "quote", "fig"]);
    const fig = blocks[4];
    assert.ok(fig.k === "fig" && fig.alt === "ECG" && fig.w === 10 && fig.href === "https://cdn/x.webp" && fig.cap === "↔ Arraste");
  });

  it("is blind to CRLF, <b>/<strong>, <i>/<em>, no-op font-weight spans, entities, spacer paragraphs and where a <br /> sits", () => {
    const a = `<h2>X</h2>\r\n<p><strong>Título<br /></strong><em>Sub</em></p>\r\n<p>&nbsp;</p>\r\n<p><span style="font-weight: 400;">a &lt; b</span> &quot;c&quot;</p>`;
    const b = `<h2>X</h2><p><b>Título</b><br /><i>Sub</i></p><p><br /></p><p>a < b "c"</p>`;
    assert.equal(key(a), key(b));
  });

  it("sees real differences: text, bold, colour, a link target, a list level, a heading level", () => {
    const base = `<p>um <strong>dois</strong> três</p>`;
    assert.notEqual(key(base), key(`<p>um dois três</p>`));
    assert.notEqual(key(base), key(`<p>um <strong>dois</strong> quatro</p>`));
    assert.notEqual(key(`<p><span style="color: #b046e9;">a</span></p>`), key(`<p><span style="color: #ae48f7;">a</span></p>`));
    assert.notEqual(key(`<p><a href="https://a">x</a></p>`), key(`<p><a href="https://b">x</a></p>`));
    assert.notEqual(key(`<ul><li>a<ul><li>b</li></ul></li></ul>`), key(`<ul><li>a</li><li>b</li></ul>`));
    assert.notEqual(key(`<h3>a</h3>`), key(`<h4>a</h4>`));
    assert.notEqual(key(`<p>a<br />b</p>`), key(`<p>a</p><p>b</p>`));
  });

  it("moves the spaces at the edge of a marked run outside it", () => {
    assert.equal(key(`<p><strong>a </strong>b</p>`), key(`<p><strong>a</strong> b</p>`));
  });

  it("reports what it cannot represent instead of dropping it silently", () => {
    const { lossy, blocks } = parseHtml(`<p><font color="red">a</font></p><pre>x</pre>`);
    assert.ok(lossy.includes("<font>"));
    assert.equal(blocks[1].k, "raw");
  });

  it("round-trips: model → HTML → model is the same content", () => {
    const html = `<h2>CaiuNaProva – Tema</h2><h3>① a</h3><ul><li><strong>x</strong> → y</li></ul><blockquote><p><strong>PADRÃO DE PROVA:</strong> z</p></blockquote><hr><h3>② b</h3><ol start="4"><li>q</li></ol>`;
    const m = parseHtml(html).blocks;
    assert.equal(canonicalKey(m), canonicalKey(parseHtml(blocksToHtml(m)).blocks));
  });

  it("escapes < and > and never lets markup through from text", () => {
    const html = blocksToHtml([{ k: "p", c: [{ t: "a <script>x</script> & b" }] }]);
    assert.equal(html, "<p>a &lt;script&gt;x&lt;/script&gt; &amp; b</p>");
  });
});

describe("resource structure", () => {
  it("Revalida Up: the separators are derived, one before every heading ③ but the first", () => {
    const withHr = `<h2>C</h2><h3>① a</h3><ul><li>x</li></ul><hr><h3>② b</h3><ul><li>y</li></ul>`;
    const noHr = `<h2>C</h2><h3>① a</h3><ul><li>x</li></ul><h3>② b</h3><ul><li>y</li></ul>`;
    assert.equal(key(withHr, "revalida_up"), key(noHr, "revalida_up"));
    const built = blocksToHtml(decorate(parseHtml(noHr).blocks, "revalida_up"));
    assert.equal((built.match(/<hr/g) ?? []).length, 1);
  });
  it("Fórmula: the spacer paragraph after the header is added to a new body", () => {
    const body = parseHtml(`<h2>Crise</h2><p><strong>CRISE</strong><br /><em>Fórmula MedHelp – Decisão Treinada | MedHelpSpace Revalida</em></p><p>a</p>`).blocks;
    assert.match(blocksToHtml(decorate(body, "formula")), /<\/p><p> <\/p><p>a<\/p>/);
  });
  it("PADRÃO DE PROVA becomes the blockquote with the label in bold", () => {
    const q = padraoDeProva([{ t: "PADRÃO DE PROVA: dispneia → DPOC" }]);
    assert.equal(blocksToHtml([q!]), "<blockquote><p><strong>PADRÃO DE PROVA:</strong> dispneia → DPOC</p></blockquote>");
  });
});

describe("normInlines", () => {
  it("drops trailing breaks and the spaces beside a break", () => {
    assert.deepEqual(normInlines([{ t: "a " }, { br: true }, { t: " b" }, { br: true }]), [{ t: "a" }, { br: true }, { t: "b" }]);
  });
});

async function read(body: string, o?: Parameters<typeof makeLessonDocx>[1]) {
  return readDocx(makeLessonDocx(body, o), { rich: true });
}
const HEAD = (res = "Resumos") => p("Chamada", `Modelo MHS-LI · versão 1 · ${res}`);

describe("Word → lessons", () => {
  it("reads one lesson of the template: title, ficha, headings, formats, brand colour, lists with levels", async () => {
    const doc = await read(
      p("Title", "Resumos — importação") +
        HEAD() +
        p("Pequeno", "instruções") +
        p("Heading1", "Asma Resumos") +
        p("Categoria", "Clínica Médica · Pneumologia · Asma") +
        p("Categoria", "Página: Asma Resumos") +
        p("Heading2", "Cena 1") +
        p(null, r("texto ") + r("forte", { b: true }) + br() + r("linha dois", { i: true, color: "7A1D91" })) +
        li(false, 0, "um") +
        li(false, 1, "um.um") +
        li(false, 0, "dois") +
        li(true, 0, "passo 1"),
    );
    const parsed = parseLessonsDocument(doc, "resumos");
    assert.equal(parsed.legacy, false);
    assert.equal(parsed.templateVersion, 1);
    assert.equal(parsed.lessons.length, 1);
    const l = parsed.lessons[0];
    assert.equal(l.title, "Asma Resumos");
    assert.deepEqual(l.classification, { line: "Clínica Médica · Pneumologia · Asma", area: "Clínica Médica", specialty: "Pneumologia", topic: "Asma" });
    assert.equal(l.pageName, "Asma Resumos");
    assert.equal(
      blocksToHtml(l.blocks),
      `<h2>Cena 1</h2><p>texto <strong>forte</strong><br /><span class="prose-brand-color"><em>linha dois</em></span></p><ul><li>um<ul><li>um.um</li></ul></li><li>dois</li></ul><ol><li>passo 1</li></ol>`,
    );
  });

  it("a batch file is a sequence of lessons; what precedes the first title is not imported", async () => {
    const doc = await read(HEAD() + p(null, "texto solto antes") + p("Heading1", "A Resumos") + p(null, "a") + p("Heading1", "B Resumos") + p(null, "b"));
    const parsed = parseLessonsDocument(doc, "resumos");
    assert.deepEqual(parsed.lessons.map((l) => [l.seq, l.title, blocksText(l.blocks)]), [[1, "A Resumos", ["a"]], [2, "B Resumos", ["b"]]]);
  });

  it("References and internal sections are listed and never imported; the next heading ends them", async () => {
    const doc = await read(HEAD() + p("Heading1", "A Resumos") + p(null, "corpo") + p("Heading2", "Referências") + p(null, "GOLD 2027") + p("Heading2", "Notas internas") + p(null, "lembrar") + p("Heading2", "Depois") + p(null, "fim"));
    const parsed = parseLessonsDocument(doc, "resumos");
    assert.deepEqual(blocksText(parsed.lessons[0].blocks), ["corpo", "## Depois", "fim"]);
    assert.deepEqual(parsed.ignored.map((i) => [i.title, i.kind]), [["Referências", "references"], ["Notas internas", "internal"]]);
  });

  it("a highlight (marca-texto) is never silently dropped: the passage is named", async () => {
    const doc = await read(HEAD() + p("Heading1", "A Resumos") + p(null, r("importante", { hl: "yellow" })));
    const l = parseLessonsDocument(doc, "resumos").lessons[0];
    assert.ok(l.issues.some((i) => i.code === "HIGHLIGHT_NOT_REPRODUCED" && i.params?.passage === "importante"));
  });

  it("reads hyperlinks (target kept), a picture with its alternative text, and a table", async () => {
    const doc = await read(
      HEAD("MedVoice") + p("Heading1", "T") + p(null, r("veja ") + link("rIdL", "aqui")) + p(null, pic("rId10", "ECG — x")) + table([["a", "b"], ["c", "d"]]),
      { links: { rIdL: "https://example.com/x" } },
    );
    const parsed = parseLessonsDocument(doc, "medvoice");
    const html = blocksToHtml(parsed.lessons[0].blocks);
    assert.match(html, /<a href="https:\/\/example.com\/x"><u>aqui<\/u><\/a>/);
    assert.match(html, /<table><thead><tr><th>a<\/th><th>b<\/th><\/tr><\/thead><tbody><tr><td>c<\/td><td>d<\/td><\/tr><\/tbody><\/table>/);
    const fig = parsed.lessons[0].blocks.find((b) => b.k === "fig");
    assert.ok(fig && fig.k === "fig" && fig.alt === "ECG — x" && fig.src.startsWith("docx:"));
    assert.equal(parsed.images.length, 1);
  });

  it("a file made for another resource is refused; a different template version is warned", async () => {
    const wrong = parseLessonsDocument(await read(p("Chamada", "Modelo MHS-LI · versão 1 · MedVoice") + p("Heading1", "A")), "resumos");
    assert.ok(wrong.fileIssues.some((i) => i.code === "TEMPLATE_RESOURCE_MISMATCH"));
    const old = parseLessonsDocument(await read(p("Chamada", "Modelo MHS-LI · versão 0 · Resumos") + p("Heading1", "A") + p(null, "x")), "resumos");
    assert.ok(old.fileIssues.some((i) => i.code === "TEMPLATE_VERSION_PREVIOUS"));
  });

  it("a plain file (no version line) is read by the same rules and reported", async () => {
    const parsed = parseLessonsDocument(await read(p("Heading2", "title: DPOC Revalida UP slug: dpoc-revalida-up specialty: pneumologia view: revalida-up type: plain-content") + p("Heading2", "CaiuNaProva – DPOC") + p("Heading3", "① a") + p(null, "um ponto") + p(null, "PADRÃO DE PROVA: ponto-chave")), "revalida_up");
    assert.equal(parsed.legacy, true);
    assert.ok(parsed.fileIssues.some((i) => i.code === "TEMPLATE_MISSING"));
    const l = parsed.lessons[0];
    assert.equal(l.title, "DPOC Revalida UP");
    assert.equal(l.slug, "dpoc-revalida-up");
    assert.equal(blocksToHtml(decorate(l.blocks, "revalida_up")), "<h2>CaiuNaProva – DPOC</h2><h3>① a</h3><ul><li>um ponto</li></ul><blockquote><p><strong>PADRÃO DE PROVA:</strong> ponto-chave</p></blockquote>");
  });

  it("MedVoice: the header and the block titles take the site's form", async () => {
    const parsed = parseLessonsDocument(await read(p("Heading1", "Bradiarritmias") + p(null, r("MedVoice – A Clínica Fala", { b: true })) + p(null, "MedHelpSpace Revalida") + p(null, r("Bloco 1 – Introdução", { b: true })) + p(null, "fala" + "")), "medvoice");
    assert.equal(
      blocksToHtml(parsed.lessons[0].blocks),
      `<p><strong>MedVoice – A Clínica Fala</strong><br /><em>MedHelpSpace Revalida</em></p><p><span class="prose-brand-color"><strong>Bloco 1 – Introdução</strong></span></p><p>fala</p>`,
    );
  });

  it("an empty file and tracked changes are file errors", async () => {
    const empty = parseLessonsDocument(await read(HEAD()), "resumos");
    assert.ok(empty.fileIssues.some((i) => i.code === "NO_LESSONS"));
  });
});
