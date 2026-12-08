// Revalida Up — the internal heading of a page ("CaiuNaProva – <assunto>", the first <h2> of the text).
// Pure and client-safe. Karina 2026-11-30 (Q6): the page title is the MAIN theme of the classification, the
// internal heading is the specific subject of that material — the default (slides) reading mode shows it too,
// except when it only repeats the page title.

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&nbsp;": " ",
  "&ndash;": "–",
  "&mdash;": "—",
  "&quot;": '"',
  "&#39;": "'",
  "&lt;": "<",
  "&gt;": ">",
};

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:amp|nbsp|ndash|mdash|quot|#39|lt|gt);/g, (e) => ENTITIES[e] ?? e)
    .replace(/\s+/g, " ")
    .trim();
}

/** Text of the first <h2> of the body ("CaiuNaProva – Doença Falciforme"), or null when the text has none. */
export function revalidaUpInternalHeading(bodyHtml: string | null | undefined): string | null {
  const m = (bodyHtml ?? "").match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i);
  if (!m) return null;
  const text = plainText(m[1]);
  return text || null;
}

// Accents, capitals, punctuation and spacing never make two names different.
function comparable(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The subject named by the heading, without the series name ("CaiuNaProva – X" → "X"). */
export function revalidaUpHeadingSubject(heading: string): string {
  return heading.replace(/^\s*caiu\s*na\s*prova\s*[–—:-]*\s*/i, "").trim();
}

/** The theme named by the page title, without the resource name ("X Revalida Up" → "X"). */
export function revalidaUpTitleTheme(pageTitle: string): string {
  return pageTitle.replace(/\s*revalida\s*up\s*$/i, "").trim();
}

/**
 * The heading to print above the slides, or null when there is nothing to add: no heading in the text, or a
 * heading whose subject is the page title itself (no duplicated titles).
 */
export function revalidaUpHeadingToShow(
  bodyHtml: string | null | undefined,
  pageTitle: string | null | undefined,
): string | null {
  const heading = revalidaUpInternalHeading(bodyHtml);
  if (!heading) return null;
  const subject = comparable(revalidaUpHeadingSubject(heading));
  if (!subject) return null;
  if (subject === comparable(revalidaUpTitleTheme(pageTitle ?? ""))) return null;
  return heading;
}
