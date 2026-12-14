/**
 * docx-reader: unzip, XML tokenizer, paragraphs / runs / tables / images, tracked changes, unsupported objects.
 * Every .docx here is built in the test with fflate (no real content in the repo).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import { DocxReadError, parseXml, readDocx, SOFT_UNSUPPORTED_KINDS, UNSUPPORTED_KINDS, UNSUPPORTED_LABELS, withoutStyleBold, type DocxParagraph, type DocxTable } from "@/lib/import/docx-reader";

// ───────────────────────────── helpers ─────────────────────────────

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
const PNG2 = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADElEQVR42mNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==", "base64"));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:v="urn:schemas-microsoft-com:vml" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"';

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${NS}>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:customStyle="1" w:styleId="Áreaetema"><w:name w:val="Área e tema"/></w:style>
  <w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="ListChild"><w:name w:val="List Child"/><w:basedOn w:val="ListBullet"/></w:style>
  <w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>
  <w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:u w:val="single"/></w:rPr></w:style>
</w:styles>`;

type Opts = { styles?: string | null; rels?: string; media?: Record<string, Uint8Array>; extraParts?: Record<string, string | Uint8Array>; comments?: string; contentTypes?: string };

function makeDocx(body: string, o: Opts = {}): Uint8Array {
  const media = o.media ?? { "word/media/image1.png": PNG };
  const rels =
    o.rels ??
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `<Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>` +
      `<Relationship Id="rId11" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.png"/>` +
      `<Relationship Id="rId12" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="http://example.com/x.png" TargetMode="External"/>` +
      `<Relationship Id="rId13" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/gone.png"/>` +
      `</Relationships>`;
  const parts: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      o.contentTypes ??
        `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}<w:sectPr/></w:body></w:document>`),
    "word/_rels/document.xml.rels": strToU8(rels),
    ...Object.fromEntries(Object.entries(media)),
  };
  if (o.styles !== null) parts["word/styles.xml"] = strToU8(o.styles ?? STYLES);
  if (o.comments) parts["word/comments.xml"] = strToU8(o.comments);
  for (const [k, v] of Object.entries(o.extraParts ?? {})) parts[k] = typeof v === "string" ? strToU8(v) : v;
  return zipSync(parts);
}

const t = (text: string) => `<w:t xml:space="preserve">${text}</w:t>`;
const run = (text: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}${t(text)}</w:r>`;
const para = (inner: string, style?: string, pPrExtra = "") => `<w:p>${style || pPrExtra ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${pPrExtra}</w:pPr>` : ""}${inner}</w:p>`;
const drawing = (rId: string) =>
  `<w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="${rId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

const P = (b: unknown) => b as DocxParagraph;
async function body(inner: string, o?: Opts) {
  return readDocx(makeDocx(inner, o));
}

// ───────────────────────────── tokenizer ─────────────────────────────

describe("parseXml", () => {
  it("keeps namespace prefixes, both quote styles, self-closing tags and the five entities", () => {
    const root = parseXml(`<?xml version="1.0"?><!-- c --><a:r x:y='1' z="2 &amp; 3"><b/><w:t>a &lt; b &gt; c &quot;d&quot; &apos;e&apos; &amp;</w:t></a:r>`);
    assert.equal(root.name, "a:r");
    assert.deepEqual(root.attrs, { "x:y": "1", z: "2 & 3" });
    const [b, tt] = root.children as { name: string; children: unknown[] }[];
    assert.equal(b.name, "b");
    assert.equal(tt.name, "w:t");
    assert.deepEqual(tt.children, [`a < b > c "d" 'e' &`]);
  });
  it("decodes numeric references, decimal and hex, and leaves unknown entities alone", () => {
    const root = parseXml(`<w:t>&#233;&#xE9;&#x1F7EA;&nbsp;&#0;</w:t>`);
    assert.deepEqual(root.children, ["éé🟪&nbsp;�"]);
  });
  it("keeps whitespace-only text inside w:t and drops it between elements", () => {
    const root = parseXml(`<w:p>\n  <w:r><w:t> </w:t></w:r>\n</w:p>`);
    const r = root.children[0] as { children: { children: unknown[] }[] };
    assert.deepEqual(r.children[0].children, [" "]);
    assert.equal(root.children.length, 1);
  });
  it("reads CDATA as text", () => {
    assert.deepEqual(parseXml(`<w:t><![CDATA[a < b]]></w:t>`).children, ["a < b"]);
  });
  it("refuses broken XML with CORRUPT_XML", () => {
    for (const bad of [`<a><b></a>`, `<a>`, `<a b=1></a>`, `<a b="1></a>`, `<!DOCTYPE a [<!ENTITY x "y">]><a/>`, `<a/ >`, ``, `<a></a></b>`, `<!-- never closed`]) {
      assert.throws(() => parseXml(bad), (e: unknown) => e instanceof DocxReadError && e.code === "CORRUPT_XML", bad);
    }
  });
  it("refuses absurd nesting without overflowing the stack", () => {
    const deep = "<a>".repeat(5000) + "</a>".repeat(5000);
    assert.throws(() => parseXml(deep), (e: unknown) => e instanceof DocxReadError && e.code === "CORRUPT_XML");
  });
  it("counts opened elements by name", () => {
    const counts: Record<string, number> = {};
    parseXml(`<w:p><w:r/><w:r/><w:ins/></w:p>`, counts);
    assert.deepEqual(counts, { "w:p": 1, "w:r": 2, "w:ins": 1 });
  });
});

// ───────────────────────────── errors ─────────────────────────────

describe("readDocx: files that are not a Word document", () => {
  const code = (e: unknown) => (e instanceof DocxReadError ? e.code : String(e));
  it("empty / tiny input", async () => {
    await assert.rejects(readDocx(new Uint8Array(0)), (e) => code(e) === "NOT_A_ZIP");
    await assert.rejects(readDocx(new Uint8Array([1, 2, 3])), (e) => code(e) === "NOT_A_ZIP");
  });
  it("plain text and pdf are not zips", async () => {
    await assert.rejects(readDocx(strToU8("hello world, not a zip")), (e) => code(e) === "NOT_A_ZIP");
    await assert.rejects(readDocx(strToU8("%PDF-1.7 ....")), (e) => code(e) === "NOT_A_ZIP");
  });
  it("an old binary .doc / password-protected file (OLE) gets its own code", async () => {
    await assert.rejects(readDocx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])), (e) => code(e) === "OLE_FORMAT");
  });
  it("a truncated zip is CORRUPT_ZIP", async () => {
    const good = makeDocx(para(run("x")));
    await assert.rejects(readDocx(good.slice(0, Math.floor(good.length / 2))), (e) => code(e) === "CORRUPT_ZIP");
    await assert.rejects(readDocx(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6])), (e) => code(e) === "CORRUPT_ZIP");
  });
  it("a zip without word/document.xml is NOT_DOCX", async () => {
    await assert.rejects(readDocx(zipSync({ "xl/workbook.xml": strToU8("<x/>") })), (e) => code(e) === "NOT_DOCX");
  });
  it("a document.xml that is not a Word document is NOT_DOCX", async () => {
    await assert.rejects(readDocx(zipSync({ "word/document.xml": strToU8("<root/>") })), (e) => code(e) === "NOT_DOCX");
  });
  it("broken XML in document.xml is CORRUPT_XML", async () => {
    await assert.rejects(readDocx(zipSync({ "word/document.xml": strToU8(`<w:document ${NS}><w:body><w:p></w:body></w:document>`) })), (e) => code(e) === "CORRUPT_XML");
  });
  it("a DOCTYPE (entity bombs) is refused", async () => {
    await assert.rejects(
      readDocx(zipSync({ "word/document.xml": strToU8(`<!DOCTYPE w:document [<!ENTITY a "aaaa">]><w:document ${NS}><w:body><w:p>&a;</w:p></w:body></w:document>`) })),
      (e) => code(e) === "CORRUPT_XML",
    );
  });
  it("works without styles.xml, rels, content types: style names fall back to the id and Normal", async () => {
    const d = await readDocx(
      zipSync({ "word/document.xml": strToU8(`<w:document ${NS}><w:body>${para(run("a"), "Corpo")}${para(run("b"))}</w:body></w:document>`) }),
    );
    assert.deepEqual(d.blocks.map((b) => P(b).style), ["Corpo", "Normal"]);
  });
  it("follows _rels/.rels when the main part has another name", async () => {
    const parts = {
      "_rels/.rels": strToU8(`<Relationships xmlns="x"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="/word/main.xml"/></Relationships>`),
      "word/main.xml": strToU8(`<w:document ${NS}><w:body>${para(run("custom"))}</w:body></w:document>`),
    };
    const d = await readDocx(zipSync(parts));
    assert.equal(P(d.blocks[0]).text, "custom");
  });
});

// ───────────────────────────── paragraphs and runs ─────────────────────────────

describe("readDocx: paragraphs, styles and text", () => {
  it("resolves style NAMES from styles.xml, default Normal, keeps the style id", async () => {
    const d = await body(para(run("a"), "Heading1") + para(run("b"), "Áreaetema") + para(run("c")) + para(run("d"), "Title") + para(run("e"), "NoSuchStyle"));
    assert.deepEqual(
      d.blocks.map((b) => [P(b).style, P(b).styleId]),
      [["heading 1", "Heading1"], ["Área e tema", "Áreaetema"], ["Normal", null], ["Title", "Title"], ["NoSuchStyle", "NoSuchStyle"]],
    );
    assert.deepEqual(d.blocks.map((b) => b.index), [0, 1, 2, 3, 4]);
  });
  it("text: tab is a space, br and cr are newlines, entities decoded, field codes are not text", async () => {
    const inner =
      `<w:r><w:t>a</w:t><w:tab/><w:t>b &amp; c</w:t><w:br/><w:t>d</w:t><w:cr/><w:t>e</w:t></w:r>` +
      `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
    const p = P((await body(para(inner))).blocks[0]);
    assert.equal(p.text, "a b & c\nd\ne7");
    assert.equal(p.runs.filter((r) => r.br).length, 2);
    assert.deepEqual(p.unsupported, ["field"]);
  });
  it("runs inside hyperlink, smartTag, sdt, fldSimple, ins are text; deleted text is not", async () => {
    const inner =
      `<w:hyperlink r:id="rId9">${run("link ")}</w:hyperlink>` +
      `<w:smartTag w:uri="x" w:element="y">${run("tag ")}</w:smartTag>` +
      `<w:sdt><w:sdtContent>${run("control ")}</w:sdtContent></w:sdt>` +
      `<w:fldSimple w:instr=" DATE ">${run("simple ")}</w:fldSimple>` +
      `<w:ins w:id="1" w:author="x">${run("inserted ")}</w:ins>` +
      `<w:del w:id="2" w:author="x"><w:r><w:delText>deleted</w:delText></w:r></w:del>` +
      `<w:moveFrom w:id="3">${run("moved away")}</w:moveFrom>` +
      `<w:moveTo w:id="4">${run("moved here")}</w:moveTo>`;
    const d = await body(para(inner));
    const p = P(d.blocks[0]);
    assert.equal(p.text, "link tag control simple inserted moved here");
    assert.deepEqual([...p.unsupported].sort(), ["field", "hyperlink"]);
    assert.equal(d.trackedChanges, 4);
  });
  it("a HYPERLINK complex field is reported as a hyperlink, not as a generic field", async () => {
    const inner = `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "http://a.b" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("site")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
    const p = P((await body(para(inner))).blocks[0]);
    assert.equal(p.text, "site");
    assert.deepEqual(p.unsupported, ["hyperlink"]);
  });
  it("non-breaking hyphen is a hyphen, soft hyphen vanishes", async () => {
    const p = P((await body(para(`<w:r><w:t>a</w:t><w:noBreakHyphen/><w:t>b</w:t><w:softHyphen/><w:t>c</w:t></w:r>`))).blocks[0]);
    assert.equal(p.text, "a-bc");
  });
  it("w:sym is reported, never silently dropped", async () => {
    const d = await body(para(`<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>${run("x")}`));
    assert.deepEqual(P(d.blocks[0]).unsupported, ["symbol"]);
    assert.deepEqual(d.unsupported, [{ index: 0, what: "symbol" }]);
  });
  it("the same text split over many runs with the same format is one run", async () => {
    const p = P((await body(para(run("ab") + run("cd") + run("ef", "<w:b/>") + run("gh", "<w:b/>")))).blocks[0]);
    assert.deepEqual(p.runs, [{ text: "abcd" }, { text: "efgh", bold: true }]);
  });
});

describe("readDocx: run formatting", () => {
  it("direct bold / italic / underline / superscript / subscript", async () => {
    const inner =
      run("b", "<w:b/>") + run("i", "<w:i/>") + run("u", '<w:u w:val="single"/>') + run("s", '<w:vertAlign w:val="superscript"/>') + run("x", '<w:vertAlign w:val="subscript"/>') + run("n", "");
    const p = P((await body(para(inner))).blocks[0]);
    assert.deepEqual(p.runs, [{ text: "b", bold: true }, { text: "i", italic: true }, { text: "u", underline: true }, { text: "s", sup: true }, { text: "x", sub: true }, { text: "n" }]);
  });
  it("off values: val 0, false, off; underline none", async () => {
    const inner = run("a", '<w:b w:val="0"/><w:i w:val="false"/><w:u w:val="none"/>') + run("b", '<w:b w:val="off"/>') + run("c", '<w:b w:val="1"/><w:i w:val="true"/>');
    const p = P((await body(para(inner))).blocks[0]);
    assert.deepEqual(p.runs, [{ text: "ab" }, { text: "c", bold: true, italic: true }]);
  });
  it("bCs counts as bold only when w:b is absent", async () => {
    const p = P((await body(para(run("a", "<w:bCs/>") + run("b", '<w:b w:val="0"/><w:bCs/>')))).blocks[0]);
    assert.deepEqual(p.runs, [{ text: "a", bold: true }, { text: "b" }]);
  });
  it("a character style (rStyle) that sets bold or underline applies; direct formatting wins", async () => {
    const inner = run("s", '<w:rStyle w:val="Strong"/>') + run("l", '<w:rStyle w:val="Hyperlink"/>') + run("o", '<w:rStyle w:val="Strong"/><w:b w:val="0"/>');
    const p = P((await body(para(inner))).blocks[0]);
    assert.deepEqual(p.runs, [{ text: "s", bold: true }, { text: "l", underline: true }, { text: "o" }]);
  });
  it("bold coming from the paragraph style of a heading, title or caption is the style's own look and is not read", async () => {
    const styles = STYLES.replace('<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/>', '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:rPr><w:b/></w:rPr>').replace(
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>',
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr>',
    );
    const d = await body(para(run("title"), "Title") + para(run("heading"), "Heading1"), { styles });
    assert.deepEqual(P(d.blocks[0]).runs, [{ text: "title" }]);
    assert.deepEqual(P(d.blocks[1]).runs, [{ text: "heading" }]);
  });
});

// Bold that comes from the paragraph's style (Karina 2026-12-14): read, marked as the paragraph's own look
const BOLD_STYLES = STYLES.replace(
  "</w:styles>",
  `<w:style w:type="paragraph" w:customStyle="1" w:styleId="CorpoNegrito"><w:name w:val="Corpo negrito"/><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:customStyle="1" w:styleId="FilhoNegrito"><w:name w:val="Filho"/><w:basedOn w:val="CorpoNegrito"/></w:style>` +
    `<w:style w:type="paragraph" w:customStyle="1" w:styleId="FilhoPlano"><w:name w:val="Filho plano"/><w:basedOn w:val="CorpoNegrito"/><w:rPr><w:b w:val="0"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:customStyle="1" w:styleId="SecaoNegrito"><w:name w:val="Secao"/><w:basedOn w:val="Heading1"/><w:rPr><w:b/></w:rPr></w:style>` +
    `</w:styles>`,
);
describe("readDocx: bold from the paragraph style", () => {
  it("a body paragraph whose style sets bold is bold, marked styleBold; a style based on it inherits it, a style that turns it off does not", async () => {
    const d = await body(para(run("a ") + run("b"), "CorpoNegrito") + para(run("c"), "FilhoNegrito") + para(run("d"), "FilhoPlano") + para(run("e"), "Normal"), { styles: BOLD_STYLES });
    assert.deepEqual(P(d.blocks[0]).runs, [{ text: "a b", bold: true, styleBold: true }]);
    assert.deepEqual(P(d.blocks[1]).runs, [{ text: "c", bold: true, styleBold: true }]);
    assert.deepEqual(P(d.blocks[2]).runs, [{ text: "d" }]);
    assert.deepEqual(P(d.blocks[3]).runs, [{ text: "e" }]);
  });
  it("direct formatting wins over the paragraph style: a run with its own bold off is plain, a run with its own bold on is plain-bold (no styleBold)", async () => {
    const d = await body(para(run("off", '<w:b w:val="0"/>') + run("on", "<w:b/>") + run("style"), "CorpoNegrito"), { styles: BOLD_STYLES });
    assert.deepEqual(P(d.blocks[0]).runs, [{ text: "off" }, { text: "on", bold: true }, { text: "style", bold: true, styleBold: true }]);
  });
  it("a bold character style inside a bold paragraph style toggles it off, as Word shows it", async () => {
    const d = await body(para(run("x", '<w:rStyle w:val="Strong"/>') + run("y"), "CorpoNegrito"), { styles: BOLD_STYLES });
    assert.deepEqual(P(d.blocks[0]).runs, [{ text: "x" }, { text: "y", bold: true, styleBold: true }]);
  });
  it("every run bold on its own (the whole paragraph selected and Ctrl+B) is bold, never styleBold", async () => {
    const d = await body(para(run("tudo ", "<w:b/>") + run("negrito", "<w:b/><w:i/>")));
    assert.deepEqual(P(d.blocks[0]).runs, [{ text: "tudo ", bold: true }, { text: "negrito", bold: true, italic: true }]);
  });
  it("a document whose default (Normal) style is bold reads every run without its own bold setting as bold", async () => {
    const styles = BOLD_STYLES.replace('<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>', '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:b/></w:rPr>');
    const d = await body(para(run("sem estilo")) + para(run("outro"), "Normal"), { styles });
    assert.deepEqual(P(d.blocks[0]).runs, [{ text: "sem estilo", bold: true, styleBold: true }]);
    assert.deepEqual(P(d.blocks[1]).runs, [{ text: "outro", bold: true, styleBold: true }]);
  });
  it("a style based on a heading is heading-like: its bold is not read, whatever it adds itself", async () => {
    const d = await body(para(run("seção"), "SecaoNegrito"), { styles: BOLD_STYLES });
    assert.deepEqual(P(d.blocks[0]).runs, [{ text: "seção" }]);
  });
  it("the formatting of the paragraph mark (w:pPr/w:rPr) does not format the text, as in Word", async () => {
    const d = await body(para(run("texto"), "", "<w:rPr><w:b/></w:rPr>"));
    assert.deepEqual(P(d.blocks[0]).runs, [{ text: "texto" }]);
  });
  it("table cell paragraphs read the paragraph style bold as well", async () => {
    const tbl = `<w:tbl><w:tr><w:tc>${para(run("cel"), "CorpoNegrito")}</w:tc></w:tr></w:tbl>`;
    const d = await body(tbl, { styles: BOLD_STYLES });
    const cell = (d.blocks[0] as DocxTable).rows[0].cells[0].paragraphs[0];
    assert.deepEqual(cell.runs, [{ text: "cel", bold: true, styleBold: true }]);
  });
  it("withoutStyleBold removes only that bold and merges the runs that become alike", async () => {
    const d = await body(para(run("a") + run("b", "<w:b/>") + run("c"), "CorpoNegrito"), { styles: BOLD_STYLES });
    const runs = P(d.blocks[0]).runs;
    assert.deepEqual(runs, [{ text: "a", bold: true, styleBold: true }, { text: "b", bold: true }, { text: "c", bold: true, styleBold: true }]);
    assert.deepEqual(withoutStyleBold(runs), [{ text: "a" }, { text: "b", bold: true }, { text: "c" }]);
    assert.deepEqual(withoutStyleBold([{ text: "a", bold: true, styleBold: true }, { text: "b", bold: true, styleBold: true }]), [{ text: "ab" }]);
    const plain = [{ text: "x", bold: true }];
    assert.equal(withoutStyleBold(plain), plain);
  });
});

describe("readDocx: automatic lists", () => {
  it("numbered = numPr present (direct), numId 0 is not a list, the style's numbering counts through basedOn", async () => {
    const d = await body(
      para(run("a"), "", '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr>') +
        para(run("b"), "", '<w:numPr><w:numId w:val="0"/></w:numPr>') +
        para(run("c"), "ListBullet") +
        para(run("d"), "ListChild") +
        para(run("e"), "Heading1"),
    );
    assert.deepEqual(d.blocks.map((b) => P(b).numbered), [true, false, true, true, false]);
  });
  it("listFormat comes from numbering.xml (numId → abstractNum → level), null when unknown or not a list", async () => {
    const numbering = `<?xml version="1.0"?><w:numbering ${NS}>` +
      `<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>` +
      `<w:num w:numId="5"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
    const d = await body(
      para(run("a"), "", '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr>') +
        para(run("b"), "", '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="5"/></w:numPr>') +
        para(run("c"), "", '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="9"/></w:numPr>') +
        para(run("d")),
      { extraParts: { "word/numbering.xml": numbering } },
    );
    assert.deepEqual(d.blocks.map((b) => P(b).listFormat), ["bullet", "decimal", null, null]);
  });
});

// ───────────────────────────── tracked changes and comments ─────────────────────────────

describe("readDocx: tracked changes and comments", () => {
  it("a clean file has 0 tracked changes", async () => {
    assert.equal((await body(para(run("clean")))).trackedChanges, 0);
  });
  it("table column-width revisions (w:tblGridChange) are counted apart, not as tracked changes", async () => {
    const d = await body(`<w:tbl><w:tblGrid><w:gridCol w:w="100"/><w:tblGridChange w:id="7"><w:tblGrid><w:gridCol w:w="90"/></w:tblGrid></w:tblGridChange></w:tblGrid><w:tr><w:tc>${para(run("x"))}</w:tc></w:tr></w:tbl>`);
    assert.equal(d.trackedChanges, 0);
    assert.equal(d.tableLayoutRevisions, 1);
  });
  it("counts insertions, deletions, moves and formatting revisions, wherever they are", async () => {
    const d = await body(
      para(`<w:ins w:id="1" w:author="a">${run("x")}</w:ins>`) +
        para(`<w:del w:id="2" w:author="a"><w:r><w:delText>y</w:delText></w:r></w:del>`) +
        para(`<w:r><w:rPr><w:b/><w:rPrChange w:id="3" w:author="a"><w:rPr/></w:rPrChange></w:rPr>${t("z")}</w:r>`) +
        para(run("m"), "", `<w:rPr><w:ins w:id="4" w:author="a"/></w:rPr>`),
    );
    assert.equal(d.trackedChanges, 4);
  });
  it("deleted text never appears as text", async () => {
    const p = P((await body(para(run("keep ") + `<w:del w:id="2" w:author="a"><w:r><w:delText>gone</w:delText></w:r></w:del>`))).blocks[0]);
    assert.equal(p.text, "keep ");
  });
  it("counts review comments from comments.xml, else from the references", async () => {
    const withPart = await body(para(run("a")), { comments: `<w:comments ${NS}><w:comment w:id="0"/><w:comment w:id="1"/></w:comments>` });
    assert.equal(withPart.comments, 2);
    const refs = await body(para(`<w:commentRangeStart w:id="0"/>${run("a")}<w:r><w:commentReference w:id="0"/></w:r>`));
    assert.equal(refs.comments, 1);
    assert.equal((await body(para(run("a")))).comments, 0);
  });
});

// ───────────────────────────── images ─────────────────────────────

describe("readDocx: images", () => {
  it("returns name, content type, size, bytes and the sha256 of the media part", async () => {
    const d = await body(para(drawing("rId10")) + para(drawing("rId10")));
    const imgs = d.blocks.flatMap((b) => P(b).images);
    assert.equal(imgs.length, 2);
    assert.equal(imgs[0].name, "image1.png");
    assert.equal(imgs[0].contentType, "image/png");
    assert.equal(imgs[0].size, PNG.length);
    assert.equal(imgs[0].sha256, sha(PNG));
    assert.deepEqual([...imgs[0].bytes], [...PNG]);
    assert.equal(imgs[1].sha256, imgs[0].sha256);
    assert.deepEqual(d.unsupported, []);
  });
  it("two different images keep their own hash and position", async () => {
    const d = await body(para(drawing("rId10") + drawing("rId11")), { media: { "word/media/image1.png": PNG, "word/media/image2.png": PNG2 } });
    const imgs = P(d.blocks[0]).images;
    assert.deepEqual(imgs.map((i) => i.sha256), [sha(PNG), sha(PNG2)]);
  });
  it("content type falls back to the extension when [Content_Types].xml is silent", async () => {
    const d = await body(para(drawing("rId10")), { contentTypes: `<Types xmlns="x"/>` });
    assert.equal(P(d.blocks[0]).images[0].contentType, "image/png");
  });
  it("a linked (external) image and a missing media part are reported", async () => {
    const d = await body(para(drawing("rId12")) + para(drawing("rId13")) + para(drawing("rId99")));
    assert.deepEqual(d.blocks.map((b) => [P(b).images.length, P(b).unsupported]), [[0, ["linked_image"]], [0, ["missing_image"]], [0, ["missing_image"]]]);
  });
  it("VML pictures (w:pict / v:imagedata) are images too", async () => {
    const d = await body(para(`<w:r><w:pict><v:shape><v:imagedata r:id="rId10"/></v:shape></w:pict></w:r>`));
    assert.equal(P(d.blocks[0]).images.length, 1);
    assert.deepEqual(P(d.blocks[0]).unsupported, []);
  });
  it("mc:AlternateContent is read once: the Fallback copy is not a second image", async () => {
    const choice = `<w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId10"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
    const fallback = `<w:pict><v:shape><v:imagedata r:id="rId10"/></v:shape></w:pict>`;
    const d = await body(para(`<w:r><mc:AlternateContent><mc:Choice Requires="wps">${choice}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent></w:r>`));
    assert.equal(P(d.blocks[0]).images.length, 1);
  });
});

// ───────────────────────────── unsupported ─────────────────────────────

describe("readDocx: what it cannot read as text is reported, never silently lost", () => {
  const kinds = async (inner: string) => P((await body(para(inner))).blocks[0]).unsupported;
  it("text box: reported, and its text is NOT mixed into the paragraph", async () => {
    const d = await body(para(`${run("before ")}<w:r><w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent><w:p>${run("inside the box")}</w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`));
    const p = P(d.blocks[0]);
    assert.equal(p.text, "before ");
    assert.deepEqual(p.unsupported, ["textbox"]);
    assert.deepEqual(d.unsupported, [{ index: 0, what: "textbox" }]);
  });
  it("equation (m:oMath and m:oMathPara): a structured one is reported and lost", async () => {
    assert.deepEqual(await kinds(`<m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>`), ["equation"]);
    assert.deepEqual(await kinds(`<m:oMathPara><m:oMath/></m:oMathPara>`), ["equation"]);
  });
  it("a linear equation (runs only) is read as text, and reported as such (2026.2 Q34)", async () => {
    const d = await body(para(`${run("Fórmula: ")}<m:oMath><m:r><w:rPr><w:rFonts w:ascii="Cambria Math"/></w:rPr><m:t>P≈I×D</m:t></m:r></m:oMath>`));
    assert.equal(P(d.blocks[0]).text, "Fórmula: P≈I×D");
    assert.deepEqual(P(d.blocks[0]).unsupported, ["equation_text"]);
  });
  it("chart, SmartArt, shape without text, embedded object, unknown drawing", async () => {
    assert.deepEqual(await kinds(`<w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="x"><c:chart r:id="rId5"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`), ["chart"]);
    assert.deepEqual(await kinds(`<w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="x"><dgm:relIds xmlns:dgm="d" r:dm="a"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`), ["smartart"]);
    assert.deepEqual(await kinds(`<w:r><w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:spPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`), ["shape"]);
    assert.deepEqual(await kinds(`<w:r><w:pict><v:rect/></w:pict></w:r>`), ["shape"]);
    assert.deepEqual(await kinds(`<w:r><w:object><v:shape><v:imagedata r:id="rId10"/></v:shape></w:object></w:r>`), ["embedded_object"]);
    assert.deepEqual(await kinds(`<w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="mystery"/></a:graphic></wp:inline></w:drawing></w:r>`), ["drawing"]);
  });
  it("footnote and endnote references", async () => {
    assert.deepEqual(await kinds(`<w:r><w:footnoteReference w:id="2"/></w:r>`), ["footnote"]);
    assert.deepEqual(await kinds(`<w:r><w:endnoteReference w:id="3"/></w:r>`), ["endnote"]);
  });
  it("every kind has a label for the UI, soft kinds are a subset", () => {
    assert.deepEqual(Object.keys(UNSUPPORTED_LABELS).sort(), [...UNSUPPORTED_KINDS].sort());
    for (const k of SOFT_UNSUPPORTED_KINDS) assert.ok((UNSUPPORTED_KINDS as readonly string[]).includes(k));
  });
});

// ───────────────────────────── tables and block structure ─────────────────────────────

const tc = (inner: string, pr = "") => `<w:tc>${pr ? `<w:tcPr>${pr}</w:tcPr>` : ""}${inner}</w:tc>`;
const tbl = (rows: string[][]) => `<w:tbl><w:tblPr/>${rows.map((r) => `<w:tr>${r.join("")}</w:tr>`).join("")}</w:tbl>`;

describe("readDocx: tables and block order", () => {
  it("tables keep rows, cells, paragraphs; blocks are numbered in order; cell paragraphs carry the table index", async () => {
    const d = await body(para(run("before")) + tbl([[tc(para(run("h1"))), tc(para(run("h2")) + para(run("h2b")))], [tc(para(run("a"))), tc(para(""))]]) + para(run("after")));
    assert.deepEqual(d.blocks.map((b) => [b.kind, b.index]), [["p", 0], ["table", 1], ["p", 2]]);
    const table = d.blocks[1] as DocxTable;
    assert.equal(table.rows.length, 2);
    assert.deepEqual(table.rows[0].cells.map((c) => c.paragraphs.map((p) => p.text)), [["h1"], ["h2", "h2b"]]);
    assert.equal(table.rows[0].cells[0].paragraphs[0].index, 1);
    assert.equal(table.rows[1].cells[1].paragraphs[0].text, "");
  });
  it("a nested table is kept under its cell", async () => {
    const d = await body(tbl([[tc(para(run("outer")) + tbl([[tc(para(run("inner")))]]))]]));
    const cell = (d.blocks[0] as DocxTable).rows[0].cells[0];
    assert.equal(cell.paragraphs[0].text, "outer");
    assert.equal(cell.tables.length, 1);
    assert.equal(cell.tables[0].rows[0].cells[0].paragraphs[0].text, "inner");
  });
  it("merged cells are reported against the table", async () => {
    const d = await body(tbl([[tc(para(run("wide")), '<w:gridSpan w:val="2"/>')], [tc(para(run("a")), "<w:vMerge/>"), tc(para(run("b")))]]));
    assert.deepEqual(d.unsupported, [{ index: 0, what: "merged_cells" }]);
  });
  it("unsupported objects inside a table cell carry the table's index", async () => {
    const d = await body(para(run("x")) + tbl([[tc(para(`<w:r><w:footnoteReference w:id="1"/></w:r>`))]]));
    assert.deepEqual(d.unsupported, [{ index: 1, what: "footnote" }]);
  });
  it("block-level content controls and customXml are flattened in order", async () => {
    const d = await body(para(run("one")) + `<w:sdt><w:sdtContent>${para(run("two"))}${para(run("three"))}</w:sdtContent></w:sdt>` + `<w:customXml w:element="x">${para(run("four"))}</w:customXml>` + para(run("five")));
    assert.deepEqual(d.blocks.map((b) => P(b).text), ["one", "two", "three", "four", "five"]);
    assert.deepEqual(d.blocks.map((b) => b.index), [0, 1, 2, 3, 4]);
  });
  it("an empty body is an empty document, not an error", async () => {
    const d = await body("");
    assert.deepEqual(d, { blocks: [], trackedChanges: 0, tableLayoutRevisions: 0, comments: 0, unsupported: [] });
  });
  it("a large body reads fast enough for the browser", async () => {
    const inner = Array.from({ length: 4000 }, (_, i) => para(run(`paragraph ${i} `) + run("bold", "<w:b/>"), "Heading1")).join("");
    const t0 = Date.now();
    const d = await body(inner);
    assert.equal(d.blocks.length, 4000);
    assert.ok(Date.now() - t0 < 5000, "took too long");
  });
});
