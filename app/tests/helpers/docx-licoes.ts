/**
 * A tiny .docx writer for the lesson-import tests (I2 + I3): styles of the MHS-LI template, bullet / number lists with
 * levels, run formatting (bold, italic, underline, colour, highlight, sup / sub, line breaks), hyperlinks, pictures with
 * alternative text. Everything is built in the test with fflate (no real content in the repo).
 */
import { strToU8, zipSync } from "fflate";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

const STYLE_DEFS: [string, string][] = [
  ["Normal", "Normal"],
  ["Title", "Title"],
  ["Heading1", "heading 1"],
  ["Heading2", "heading 2"],
  ["Heading3", "heading 3"],
  ["Heading4", "heading 4"],
  ["Heading5", "heading 5"],
  ["Categoria", "Categoria"],
  ["Chamada", "Chamada"],
  ["Pequeno", "Pequeno"],
  ["Secao", "Secao"],
  ["Quote", "Quote"],
  ["Separador", "Separador"],
  ["Corpo", "Corpo"],
  ["CorpoNegrito", "Corpo negrito"],
];
/** The styles part; `boldStyles` are the style ids whose own look is bold (Word's headings are; so can be a body style). */
const stylesXml = (boldStyles: string[] = []) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${NS}>${STYLE_DEFS.map(
    ([id, name]) =>
      `<w:style w:type="paragraph" ${id === "Normal" ? 'w:default="1" ' : ""}w:styleId="${id}"><w:name w:val="${name}"/>${boldStyles.includes(id) ? "<w:rPr><w:b/></w:rPr>" : ""}</w:style>`,
  ).join("")}</w:styles>`;

const lvls = (fmt: string) => [0, 1, 2].map((i) => `<w:lvl w:ilvl="${i}"><w:numFmt w:val="${fmt}"/></w:lvl>`).join("");
const NUMBERING = `<?xml version="1.0" encoding="UTF-8"?><w:numbering ${NS}><w:abstractNum w:abstractNumId="1">${lvls("bullet")}</w:abstractNum><w:abstractNum w:abstractNumId="2">${lvls("decimal")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num></w:numbering>`;

export type RunOpts = { b?: boolean; i?: boolean; u?: boolean; color?: string; hl?: string; sup?: boolean; sub?: boolean };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function r(text: string, o: RunOpts = {}): string {
  const rPr =
    (o.b ? "<w:b/>" : "") +
    (o.i ? "<w:i/>" : "") +
    (o.u ? '<w:u w:val="single"/>' : "") +
    (o.color ? `<w:color w:val="${o.color}"/>` : "") +
    (o.hl ? `<w:highlight w:val="${o.hl}"/>` : "") +
    (o.sup ? '<w:vertAlign w:val="superscript"/>' : "") +
    (o.sub ? '<w:vertAlign w:val="subscript"/>' : "");
  return `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
}
export const br = (o: RunOpts = {}) => `<w:r>${o.b ? "<w:rPr><w:b/></w:rPr>" : ""}<w:br/></w:r>`;
export const link = (rId: string, text: string) => `<w:hyperlink r:id="${rId}">${r(text, { u: true })}</w:hyperlink>`;
export const pic = (rId: string, alt: string) =>
  `<w:r><w:drawing><wp:inline><wp:docPr id="1" name="Picture" descr="${esc(alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="${rId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

/** A paragraph: `style` is a style id of STYLE_DEFS; inner is run XML (or plain text). */
export function p(style: string | null, inner: string): string {
  const content = inner.startsWith("<") ? inner : r(inner);
  return `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}${content}</w:p>`;
}
/** A list item at `level` (0-based); numbered = decimal, else bullet. */
export function li(numbered: boolean, level: number, inner: string): string {
  const content = inner.startsWith("<") ? inner : r(inner);
  return `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numbered ? 2 : 1}"/></w:numPr></w:pPr>${content}</w:p>`;
}
export function table(rows: string[][]): string {
  return `<w:tbl>${rows.map((row) => `<w:tr>${row.map((c) => `<w:tc><w:p>${c.startsWith("<") ? c : r(c)}</w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
}

export const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));

export function makeLessonDocx(body: string, o: { links?: Record<string, string>; images?: Record<string, Uint8Array>; boldStyles?: string[] } = {}): Uint8Array {
  const images = o.images ?? { rId10: PNG };
  const rels =
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>` +
    Object.keys(images).map((id, n) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${n + 1}.png"/>`).join("") +
    Object.entries(o.links ?? {}).map(([id, url]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${esc(url)}" TargetMode="External"/>`).join("") +
    `</Relationships>`;
  const parts: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}<w:sectPr/></w:body></w:document>`),
    "word/_rels/document.xml.rels": strToU8(rels),
    "word/styles.xml": strToU8(stylesXml(o.boldStyles)),
    "word/numbering.xml": strToU8(NUMBERING),
  };
  Object.values(images).forEach((bytes, n) => (parts[`word/media/image${n + 1}.png`] = bytes));
  return zipSync(parts);
}
