// One CaiuNaProva insight = one slide. Authored body_html is uniform:
//   <h2>CaiuNaProva – Tema</h2>
//   <h3>① …</h3> <ul>…✔ clues…</ul> <blockquote>…PADRÃO…</blockquote> <hr>  (×N)
// so we split on <hr> and, per chunk, separate heading / clues / the PADRÃO
// blockquote (hidden behind a reveal in the player).
//
// Tags may carry attributes: the full editor saves dividers as
// <hr class="my-4 border-border">, and a bare-tag match turned a page saved
// through the editor into a single slide (found in the content preview,
// 2026-12-10).
export interface CaiuSlide {
  heading: string;        // <h3>…</h3>
  clues: string;          // the <ul> (+ any stray prose); no heading, no blockquote
  padrao: string | null;  // <blockquote>…</blockquote> or null (e.g. a recap with none)
}

export function splitCaiuNaProva(body: string): CaiuSlide[] {
  const h2 = body.match(/<h2\b[^>]*>[\s\S]*?<\/h2>/i);
  const rest = h2 ? body.slice((h2.index ?? 0) + h2[0].length) : body;
  return rest
    .split(/<hr\b[^>]*>/i)
    .map((c) => c.trim())
    .filter(Boolean)
    .map((chunk) => {
      const heading = (chunk.match(/<h3\b[^>]*>[\s\S]*?<\/h3>/i) ?? [""])[0];
      const padrao = (chunk.match(/<blockquote\b[^>]*>[\s\S]*?<\/blockquote>/i) ?? [null])[0] as
        | string
        | null;
      let clues = chunk;
      if (heading) clues = clues.replace(heading, "");
      if (padrao) clues = clues.replace(padrao, "");
      return { heading, clues: clues.trim(), padrao };
    })
    .filter((s) => s.heading || s.clues);
}
