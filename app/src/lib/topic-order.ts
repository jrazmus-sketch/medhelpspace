// Alphabetical order of the lists of TOPICS inside each area and specialty (Karina 2026-11-29).
//
// Presentation layer only: the order is decided when a list is shown, from the name the student
// sees. Nothing is stored — nav_items.position, flashcard_items.group_position and lessons.position
// are never rewritten (the free Flashcards deck, the imports and the admin read them). A topic that
// is created or renamed takes its place by itself on the next page view.
//
// Pure and client-safe. Used by: the hub cards (blurb-nav-hub-renderer) and their "Próximo tópico"
// (lib/page-siblings), the groups of a Flashcards deck (flashcard-renderer) and the lessons of a
// MedVoice / AudioCards page (text-lesson-renderer).

/** Accents and capitals are ignored ("Úlcera" sorts under U); numbers inside a name sort as numbers. */
const COLLATOR = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true, ignorePunctuation: false });

export function compareTopicNames(a: string | null | undefined, b: string | null | undefined): number {
  return COLLATOR.compare((a ?? "").trim(), (b ?? "").trim());
}

/**
 * The hubs whose cards are topics (or, inside Outros, areas): the specialty's own hub, Questões,
 * Resumos Narrativos and Fórmula MedHelp. Every other hub keeps the order of its cards — the mini
 * simulados ("Simulado 1, 2, 3…") and any list with a sequence set on purpose.
 */
const ALPHABETICAL_HUB_VIEWS: ReadonlySet<string> = new Set(["hub", "quiz", "resumos", "formula"]);

export function isAlphabeticalHubView(view: string | null | undefined): boolean {
  return view != null && ALPHABETICAL_HUB_VIEWS.has(view);
}

/**
 * A copy of `rows` in alphabetical order of `name`. Stable: two rows with the same name keep the
 * order they came in (the stored position), so the result never depends on chance.
 */
export function sortTopics<T>(rows: readonly T[], name: (row: T) => string | null | undefined): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => compareTopicNames(name(a.row), name(b.row)) || a.index - b.index)
    .map((x) => x.row);
}

/**
 * The same, for a list whose rows may carry an AREA (the AudioCards and Flashcards of Outros, where
 * "Ortopedia" is an area holding topics while "Oftalmologia" is itself the topic). Each row is filed
 * under its area, or under its own name when it has none, so the list reads alphabetically from top
 * to bottom: Oftalmologia, Ortopedia › …, Otorrinolaringologia, Urologia. Inside an area the topics
 * are alphabetical.
 */
export function sortTopicsByArea<T>(
  rows: readonly T[],
  area: (row: T) => string | null | undefined,
  name: (row: T) => string | null | undefined,
): T[] {
  const heading = (row: T) => (area(row) ?? "").trim() || name(row);
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => compareTopicNames(heading(a.row), heading(b.row)) || compareTopicNames(name(a.row), name(b.row)) || a.index - b.index)
    .map((x) => x.row);
}

/** The row after `isCurrent` in the alphabetical list, or null when it is the last one / not in the list. */
export function nextTopic<T>(sorted: readonly T[], isCurrent: (row: T) => boolean): T | null {
  const i = sorted.findIndex(isCurrent);
  return i >= 0 && i < sorted.length - 1 ? sorted[i + 1] : null;
}
