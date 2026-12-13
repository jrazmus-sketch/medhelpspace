// Importação I5 — the analysis of a Flashcards file against the published decks (pure: no database, no server
// imports; the server action loads the context). One item = one card of the Word file; it resolves to ONE deck (the
// specialty's `<specialty>-flashcards` page), ONE group (the topic) and ONE card of that group.
//
// Identity (Karina 2026-12-13): topic -> group -> card by its question (the front).
//   - the group is found by the topic's name (accents, case and punctuation ignored); a topic the deck does not have
//     is "precisa de conferência": she picks one of the deck's groups, or leaves the card out. Groups are NEVER created.
//   - the card is the one of that group whose question is the same text. A question that is not found but looks like
//     one of the group's cards ("front changed") is "precisa de conferência": she picks the card it replaces, or "new".
//     A question that looks like none is a new card, appended at the END of its group.
// Absence is never deletion: a card the file does not mention stays exactly as published (the import never retires a
// card), and nothing about the order, the free 50-card deck or the groups changes.

import { FC_ISSUE_SEVERITY, fcPlain, fcSame, type BuiltFc, type ImportIssue, type ParsedFcCard } from "./flashcards";
import { norm } from "./questoes-oficiais";
import { normalizePayload, type DraftCard, type DraftPayload } from "@/lib/content-drafts/shared";

export type FcItemStatus = "novo" | "alterado" | "sem_alteracoes" | "conferencia" | "erro";
export type FcPart = "pergunta" | "resposta" | "dica";

export type FcLiveGroup = { id: number; key: string; label: string; position: number; audiocardLessonId: number | null };
export type FcLiveCard = { id: number; groupKey: string; position: number; text: string; answer: string; tip: string | null; imageUrl: string | null };

export type FcDeckEntry = {
  id: number;
  slug: string;
  title: string;
  status: string;
  specialty: string;
  /** Not a retirados-* deck, a published or draft Flashcards page (track 3). */
  eligible: boolean;
  hasDraft: boolean;
  groups: FcLiveGroup[];
  cards: FcLiveCard[];
  /** Ids of the cards in the free deck (free_flashcard_deck). */
  freeIds: Set<number>;
};

export type FcContext = {
  /** normalised specialty key (slug without "-flashcards", or the specialty's name) → deck. */
  decks: Map<string, FcDeckEntry>;
};

export type FcParsedItem = { parsed: ParsedFcCard; built: BuiltFc | null; buildErrors: ImportIssue[] };

export type FcCandidate = { cardId: number; text: string; answer: string; similarity: number; position: number };

export type FcTarget = {
  pageId: number;
  groupId: number;
  groupKey: string;
  groupLabel: string;
  /** null = a card added to the end of the group. */
  cardId: number | null;
  position: number;
  changed: FcPart[];
  before: { text: string; answer: string; tip: string | null } | null;
  after: { text: string; answer: string; tip: string | null };
  inFreeDeck: boolean;
  skipped: null | "PAGE_HAS_DRAFT" | "PAGE_NOT_ELIGIBLE";
};

export type FcItemAnalysis = {
  seq: number;
  file: string | null;
  specialty: string;
  subject: string;
  number: number | null;
  /** The question as plain text, for the list. */
  front: string;
  status: FcItemStatus;
  issues: { severity: "erro" | "conferencia" | "info"; issue: ImportIssue }[];
  deck: { id: number; slug: string; title: string; status: string } | null;
  group: { id: number; label: string } | null;
  target: FcTarget | null;
  /** What the admin has to pick before the card can be written. */
  needs: null | "group" | "card";
  candidates: FcCandidate[];
  groupCandidates: { id: number; label: string }[];
};

export type FcChoice = { seq: number; include: boolean; groupId?: number | null; cardId?: number | "new" | null };

export const FC_ANALYSIS_ISSUES = {
  SPECIALTY_NOT_FOUND: "erro",
  GROUP_NOT_FOUND: "conferencia",
  FRONT_CHANGED: "conferencia",
  AMBIGUOUS_LIVE: "conferencia",
  PAGE_HAS_DRAFT: "conferencia",
  PAGE_NOT_ELIGIBLE: "conferencia",
  NEW_CARD: "info",
  FREE_DECK_CARD: "info",
  AUDIOCARD_TRANSCRIPT: "info",
  CHOSEN_GROUP: "info",
  CHOSEN_CARD: "info",
  TIP_KEPT: "info",
} as const;
export type FcAnalysisCode = keyof typeof FC_ANALYSIS_ISSUES;

/** Errors that make the item an "erro de identificação" (it cannot be matched). */
export const FC_IDENTIFICATION_ERRORS: readonly string[] = ["TOPIC_MISSING", "SUBJECT_MISSING", "SPECIALTY_NOT_FOUND", "DUPLICATE_IN_FILE"];

export const normName = (s: string | null | undefined): string => norm(s ?? "");

export function fcSeverity(code: string): "erro" | "conferencia" | "info" {
  return (FC_ANALYSIS_ISSUES as Record<string, "erro" | "conferencia" | "info">)[code] ?? (FC_ISSUE_SEVERITY as Record<string, "erro" | "conferencia" | "info">)[code] ?? "conferencia";
}

const words = (s: string) => new Set(norm(s).split(" ").filter(Boolean));

/** Dice coefficient of the two questions' words, 0..1. */
export function fcSimilarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 || y.size === 0) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both += 1;
  return (2 * both) / (x.size + y.size);
}

const CANDIDATE_MIN = 0.5;
const MAX_CANDIDATES = 4;

/** The deck of a specialty as written in the file ("pneumologia", "Cirurgia Geral", "cirurgia-geral"). */
export function findDeck(ctx: FcContext, specialty: string): FcDeckEntry | null {
  return ctx.decks.get(normName(specialty)) ?? null;
}

type Work = {
  item: FcParsedItem;
  deck: FcDeckEntry | null;
  group: FcLiveGroup | null;
  issues: FcItemAnalysis["issues"];
  frontPlain: string;
  card: FcLiveCard | null;
  forceNew: boolean;
  needs: null | "group" | "card";
  candidates: FcCandidate[];
  groupCandidates: { id: number; label: string }[];
  skipItem: boolean;
};

function push(w: Work, code: string, params?: Record<string, string | number>) {
  w.issues.push({ severity: fcSeverity(code), issue: params ? { code, params } : { code } });
}

/** The analysis of every card of the file (the cards of one topic share the live cards, so it is done together). */
export function analyzeFcFile(items: FcParsedItem[], ctx: FcContext, choices: Map<number, FcChoice> = new Map()): FcItemAnalysis[] {
  const works: Work[] = items.map((item) => ({
    item,
    deck: null,
    group: null,
    issues: [],
    frontPlain: fcPlain(item.built?.front ?? item.parsed.front.map((s) => s.t).join("")),
    card: null,
    forceNew: false,
    needs: null,
    candidates: [],
    groupCandidates: [],
    skipItem: false,
  }));

  // 1. parser and builder issues, deck and group
  for (const w of works) {
    for (const i of w.item.parsed.issues) w.issues.push({ severity: fcSeverity(i.code), issue: i });
    for (const e of w.item.buildErrors) w.issues.push({ severity: fcSeverity(e.code), issue: e });
    if (w.issues.some((i) => i.issue.code === "TOPIC_MISSING" || i.issue.code === "SUBJECT_MISSING")) {
      w.skipItem = true;
      continue;
    }
    w.deck = findDeck(ctx, w.item.parsed.specialty);
    if (!w.deck) {
      push(w, "SPECIALTY_NOT_FOUND", { specialty: w.item.parsed.specialty });
      w.skipItem = true;
      continue;
    }
    const choice = choices.get(w.item.parsed.seq);
    const byName = w.deck.groups.find((g) => normName(g.label) === normName(w.item.parsed.subject)) ?? null;
    if (byName) w.group = byName;
    else if (choice?.groupId != null) {
      const g = w.deck.groups.find((x) => x.id === choice.groupId) ?? null;
      if (g) {
        w.group = g;
        push(w, "CHOSEN_GROUP", { group: g.label });
      }
    }
    if (!w.group) {
      w.needs = "group";
      w.groupCandidates = [...w.deck.groups]
        .map((g) => ({ id: g.id, label: g.label, s: fcSimilarity(g.label, w.item.parsed.subject) }))
        .sort((a, b) => b.s - a.s || a.label.localeCompare(b.label))
        .map(({ id, label }) => ({ id, label }));
      push(w, "GROUP_NOT_FOUND", { subject: w.item.parsed.subject, deck: w.deck.title });
      w.skipItem = true;
    }
  }

  // 2. duplicates of the same question in the same group of the file
  const seen = new Map<string, Work>();
  for (const w of works) {
    if (w.skipItem || !w.group || !w.deck) continue;
    const key = `${w.deck.id}|${w.group.id}|${w.frontPlain}`;
    const first = seen.get(key);
    if (first) {
      push(w, "DUPLICATE_IN_FILE", { number: w.item.parsed.number ?? 0, first: first.item.parsed.number ?? 0 });
      w.skipItem = true;
    } else seen.set(key, w);
  }

  // 3. the live card of each: the admin's pick first, then the same question
  const taken = new Set<number>();
  const live = (w: Work) => (w.deck && w.group ? w.deck.cards.filter((c) => c.groupKey === w.group!.key) : []);
  for (const w of works) {
    if (w.skipItem || !w.deck || !w.group) continue;
    const c = choices.get(w.item.parsed.seq)?.cardId;
    if (c === "new") w.forceNew = true;
    else if (typeof c === "number") {
      const card = live(w).find((x) => x.id === c);
      if (card && !taken.has(card.id)) {
        w.card = card;
        taken.add(card.id);
        push(w, "CHOSEN_CARD", { card: card.id });
      }
    }
  }
  for (const w of works) {
    if (w.skipItem || !w.deck || !w.group || w.card || w.forceNew || w.issues.some((i) => i.severity === "erro")) continue;
    const same = live(w).filter((x) => fcPlain(x.text) === w.frontPlain);
    const free = same.filter((x) => !taken.has(x.id));
    if (free.length === 1) {
      w.card = free[0];
      taken.add(free[0].id);
    } else if (same.length > 1) {
      w.needs = "card";
      w.candidates = same.map((x) => ({ cardId: x.id, text: fcPlain(x.text), answer: fcPlain(x.answer), similarity: 100, position: x.position }));
      push(w, "AMBIGUOUS_LIVE", { count: same.length });
    }
  }
  // 4. the questions that match no card: a reworded one (pick) or a new card
  const unmatchedBy = new Map<string, Work[]>();
  for (const w of works) {
    if (w.skipItem || !w.deck || !w.group || w.card || w.forceNew || w.needs || w.issues.some((i) => i.severity === "erro")) continue;
    const k = `${w.deck.id}|${w.group.id}`;
    unmatchedBy.set(k, [...(unmatchedBy.get(k) ?? []), w]);
  }
  for (const list of unmatchedBy.values()) {
    const free = live(list[0]).filter((x) => !taken.has(x.id));
    for (const w of list) {
      let cands = free
        .map((x) => ({ cardId: x.id, text: fcPlain(x.text), answer: fcPlain(x.answer), similarity: Math.round(fcSimilarity(x.text, w.frontPlain) * 100), position: x.position }))
        .filter((x) => x.similarity >= CANDIDATE_MIN * 100)
        .sort((a, b) => b.similarity - a.similarity || a.position - b.position)
        .slice(0, MAX_CANDIDATES);
      // one question left over and one card left over: surely the same card, reworded
      if (cands.length === 0 && list.length === 1 && free.length === 1) {
        const x = free[0];
        cands = [{ cardId: x.id, text: fcPlain(x.text), answer: fcPlain(x.answer), similarity: Math.round(fcSimilarity(x.text, w.frontPlain) * 100), position: x.position }];
      }
      if (cands.length) {
        w.needs = "card";
        w.candidates = cands;
        push(w, "FRONT_CHANGED", { count: cands.length });
      } else w.forceNew = true;
    }
  }

  // 5. the targets and the statuses
  const out: FcItemAnalysis[] = [];
  for (const w of works) {
    const p = w.item.parsed;
    const base = {
      seq: p.seq,
      file: p.file,
      specialty: p.specialty,
      subject: p.subject,
      number: p.number,
      front: w.frontPlain || p.front.map((s) => s.t).join("").slice(0, 200),
      deck: w.deck ? { id: w.deck.id, slug: w.deck.slug, title: w.deck.title, status: w.deck.status } : null,
      group: w.group ? { id: w.group.id, label: w.group.label } : null,
      needs: w.needs,
      candidates: w.candidates,
      groupCandidates: w.groupCandidates,
    };
    let target: FcTarget | null = null;
    const built = w.item.built;
    if (!w.skipItem && w.deck && w.group && built && !w.needs && !w.issues.some((i) => i.severity === "erro")) {
      const card = w.card;
      const lastPos = Math.max(0, ...live(w).map((c) => c.position));
      const changed: FcPart[] = [];
      if (card) {
        if (!fcSame(card.text, built.front)) changed.push("pergunta");
        if (!fcSame(card.answer, built.back)) changed.push("resposta");
        if (built.tip != null && !fcSame(card.tip, built.tip)) changed.push("dica");
        else if (built.tip == null && card.tip) push(w, "TIP_KEPT");
      } else {
        changed.push("pergunta", "resposta");
        if (built.tip != null) changed.push("dica");
        push(w, "NEW_CARD", { group: w.group.label });
      }
      const inFree = !!card && w.deck.freeIds.has(card.id);
      target = {
        pageId: w.deck.id,
        groupId: w.group.id,
        groupKey: w.group.key,
        groupLabel: w.group.label,
        cardId: card ? card.id : null,
        position: card ? card.position : lastPos + 1,
        changed,
        before: card ? { text: card.text, answer: card.answer, tip: card.tip } : null,
        after: { text: changed.includes("pergunta") || !card ? built.front : card.text, answer: changed.includes("resposta") || !card ? built.back : card.answer, tip: changed.includes("dica") ? built.tip : card?.tip ?? null },
        inFreeDeck: inFree,
        skipped: w.deck.hasDraft ? "PAGE_HAS_DRAFT" : !w.deck.eligible ? "PAGE_NOT_ELIGIBLE" : null,
      };
      if (changed.length > 0) {
        if (inFree) push(w, "FREE_DECK_CARD");
        if (w.group.audiocardLessonId != null) push(w, "AUDIOCARD_TRANSCRIPT", { group: w.group.label });
      }
      if (target.skipped) push(w, target.skipped);
    }
    const hasErro = w.issues.some((i) => i.severity === "erro");
    const hasConf = w.issues.some((i) => i.severity === "conferencia");
    let status: FcItemStatus;
    if (hasErro) status = "erro";
    else if (w.needs || hasConf || !target) status = "conferencia";
    else if (target.cardId == null) status = "novo";
    else status = target.changed.length === 0 ? "sem_alteracoes" : "alterado";
    out.push({ ...base, status, issues: w.issues, target });
  }
  return out;
}

/** Can this card be written to the deck's draft? (the admin still has to select it.) */
export function isFcWritable(a: FcItemAnalysis): boolean {
  if (a.status === "erro" || a.status === "sem_alteracoes") return false;
  if (a.issues.some((i) => i.severity === "erro")) return false;
  if (a.needs || !a.target || a.target.skipped) return false;
  return a.target.changed.length > 0;
}

/** Selected from the start: new or changed cards with nothing left to decide. */
export const fcSelectedByDefault = (a: FcItemAnalysis): boolean => (a.status === "novo" || a.status === "alterado") && isFcWritable(a);

export type FcDistributionRow = {
  key: string;
  title: string;
  counts: Record<FcItemStatus, number>;
  pageId: number | null;
  /** Published cards of the group the file does not mention (they stay as they are). */
  absent: number;
};

/** One row per group of the file, with the count of each status and the published cards the file leaves alone. */
export const fcRowKey = (a: Pick<FcItemAnalysis, "group" | "deck" | "specialty" | "subject">): string => (a.group && a.deck ? `g${a.group.id}` : `x${normName(a.specialty)}|${normName(a.subject)}`);

export function fcDistribution(items: FcItemAnalysis[], ctx: FcContext): FcDistributionRow[] {
  const rows = new Map<string, FcDistributionRow & { mentioned: Set<number>; live: number }>();
  for (const a of items) {
    const key = fcRowKey(a);
    let r = rows.get(key);
    if (!r) {
      r = {
        key,
        title: a.deck ? `${a.deck.title} · ${a.group?.label ?? a.subject}` : `${a.specialty} · ${a.subject}`,
        counts: { novo: 0, alterado: 0, sem_alteracoes: 0, conferencia: 0, erro: 0 },
        pageId: a.deck?.id ?? null,
        absent: 0,
        mentioned: new Set<number>(),
        live: 0,
      };
      if (a.group && a.deck) {
        const deck = findDeck(ctx, a.specialty);
        const groupKey = deck?.groups.find((g) => g.id === a.group!.id)?.key;
        r.live = deck && groupKey ? deck.cards.filter((c) => c.groupKey === groupKey).length : 0;
      }
      rows.set(key, r);
    }
    r.counts[a.status] += 1;
    if (a.target?.cardId != null) r.mentioned.add(a.target.cardId);
    for (const c of a.candidates) if (a.needs && c.similarity >= 100) r.mentioned.add(c.cardId);
  }
  return [...rows.values()].map(({ mentioned, live, ...r }) => ({ ...r, absent: Math.max(0, live - mentioned.size) }));
}

/**
 * One deck's draft: the published deck with the imported cards replaced in place (same ids, same order) or appended
 * at the end of their group. Groups, other cards and every position stay exactly as published.
 */
export function buildFcDeckPayload(live: DraftPayload, entries: FcItemAnalysis[]): DraftPayload {
  const groups = live.groups ?? [];
  const cards: DraftCard[] = (live.cards ?? []).map((c) => ({ ...c }));
  const rank = (key: string) => groups.findIndex((g) => g.key === key);
  const fresh: { seq: number; key: string; card: DraftCard }[] = [];
  for (const a of entries) {
    const t = a.target!;
    const g = groups.find((x) => x.id === t.groupId);
    if (!g) throw new Error(`group ${t.groupId} not on deck ${live.page.slug}`);
    if (t.cardId != null) {
      const i = cards.findIndex((c) => c.id === t.cardId);
      if (i < 0 || cards[i].group_key !== g.key) throw new Error(`card ${t.cardId} not on deck ${live.page.slug}`);
      if (t.changed.includes("pergunta")) cards[i].text = t.after.text;
      if (t.changed.includes("resposta")) cards[i].answer = t.after.answer;
      if (t.changed.includes("dica")) cards[i].tip = t.after.tip;
    } else fresh.push({ seq: a.seq, key: g.key, card: { id: null, group_key: g.key, text: t.after.text, answer: t.after.answer, image_url: null, tip: t.after.tip } });
  }
  // new cards: at the end of their group's run, in the order of the file; nothing else moves
  for (const f of fresh.sort((x, y) => x.seq - y.seq)) {
    let at = -1;
    cards.forEach((c, i) => {
      if (rank(c.group_key) <= rank(f.key)) at = i;
    });
    cards.splice(at + 1, 0, f.card);
  }
  return normalizePayload({ ...live, cards });
}
