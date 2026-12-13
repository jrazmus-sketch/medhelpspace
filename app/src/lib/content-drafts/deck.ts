// Flashcards deck drafts (Etapa 4, Karina 2026-12-12). Pure helper shared by the editor and the tests.
import type { DraftCard, DraftGroup } from "./shared";

export type DeckGroupRow = { id: number; label: string; position: number };
export type DeckCardRow = {
  id: number;
  group_id: number | null;
  position: number;
  text: string;
  answer: string;
  image_url: string | null;
  tip: string | null;
};

export type DeckDraft = { groups: DraftGroup[]; cards: DraftCard[] };

/** The published deck in the draft's shape — the same order and values as content_page_snapshot. */
export function toDraftDeck(cards: DeckCardRow[], groups: DeckGroupRow[]): DeckDraft {
  const ordered = [...groups].sort((a, b) => a.position - b.position || a.id - b.id);
  const rank = new Map(ordered.map((g, i) => [g.id, i]));
  return {
    groups: ordered.map((g) => ({ id: g.id, key: String(g.id), label: g.label })),
    cards: cards
      .filter((c) => c.group_id != null && rank.has(c.group_id))
      .sort((a, b) => rank.get(a.group_id!)! - rank.get(b.group_id!)! || a.position - b.position || a.id - b.id)
      .map((c) => ({
        id: c.id,
        group_key: String(c.group_id),
        text: c.text ?? "",
        answer: c.answer ?? "",
        image_url: c.image_url ? c.image_url : null,
        tip: c.tip ? c.tip : null,
      })),
  };
}

