/**
 * Meu Plano — how TODAY's list is presented (visual proposal, Karina 2026-11-30, item 2).
 *
 * PURE and client-safe. Presentation only: it never adds, drops, reorders or resizes an activity. The day's
 * activities arrive in plan order (derive.ts); this module only puts the activities of one topic under one
 * heading, at the place where the topic first appears, keeping every activity's own order. Flattening the blocks
 * gives back exactly the list it was given (tested).
 *
 * Fixed blocks — MedHelp 60D, Revisão, mini simulados — have no topic and stay single blocks, in their place.
 */
import type { PlanItem } from "./derive";

export type TopicStatus = "pending" | "in_progress";

export type TopicBlock = {
  type: "topic";
  topicId: number;
  title: string;
  specialtyName: string | null;
  items: PlanItem[];
  /** Sum of the activities' minutes (the same whole minutes the day's total is built from). */
  minutes: number;
  /** "Em andamento" as soon as one of its materials was begun or concluded (derive's topic "started"). */
  status: TopicStatus;
};

export type SingleBlock = { type: "single"; item: PlanItem };

export type DayBlock = TopicBlock | SingleBlock;

/** Groups the day's activities by topic, at the topic's first appearance, keeping the activities' order. */
export function groupDay(items: PlanItem[]): DayBlock[] {
  const blocks: DayBlock[] = [];
  const byTopic = new Map<number, TopicBlock>();
  for (const item of items) {
    if (item.topicId == null) {
      blocks.push({ type: "single", item });
      continue;
    }
    let block = byTopic.get(item.topicId);
    if (!block) {
      block = {
        type: "topic",
        topicId: item.topicId,
        title: item.title,
        specialtyName: item.specialtyName ?? null,
        items: [],
        minutes: 0,
        status: "pending",
      };
      byTopic.set(item.topicId, block);
      blocks.push(block);
    }
    block.items.push(item);
    block.minutes += item.estimatedMinutes;
    if (item.status === "in_progress" || item.topicStarted) block.status = "in_progress";
  }
  return blocks;
}

/** Every activity of the blocks, in order — must equal the list the blocks were built from. */
export function flattenBlocks(blocks: DayBlock[]): PlanItem[] {
  return blocks.flatMap((b) => (b.type === "topic" ? b.items : [b.item]));
}

export function blockMinutes(b: DayBlock): number {
  return b.type === "topic" ? b.minutes : b.item.estimatedMinutes;
}

export function blockRows(b: DayBlock): number {
  return b.type === "topic" ? b.items.length : 1;
}

/** The material's name on a row inside a topic heading. */
export function rowLabel(item: PlanItem): string {
  switch (item.kind) {
    case "quiz": return "Questões";
    case "revalida_up": return "Revalida Up";
    case "flashcards": return "Flashcards";
    case "audio": return "MedVoice";
    default: return item.title;
  }
}

/**
 * The row's detail: the card's subtitle without what the heading and the label already say (the specialty, and
 * the material's own name). Everything else is the subtitle verbatim. Empty → the row shows no detail line.
 */
export function rowDetail(item: PlanItem): string {
  let s = item.subtitle;
  if (item.specialtyName && s.startsWith(`${item.specialtyName} · `)) s = s.slice(item.specialtyName.length + 3);
  else if (item.specialtyName && s === item.specialtyName) s = "";
  const lead =
    item.kind === "flashcards" ? "flashcards" : item.kind === "audio" ? "áudio" : item.kind === "revalida_up" ? "Revalida Up" : null;
  if (lead) {
    if (s === lead) s = "";
    else if (s.startsWith(`${lead} · `)) s = s.slice(lead.length + 3);
    else if (s.startsWith(`${lead}: `)) s = s.slice(lead.length + 2);
  }
  return s;
}

export type VisibleSplit = {
  /** Shown at once, in order. */
  head: DayBlock[];
  /** Behind "Mostrar as outras N atividades". */
  hidden: DayBlock[];
  /** Fixed blocks AFTER the last topic (the mini simulados): always shown, after the hidden part. */
  tail: DayBlock[];
};

export const SPLIT_DEFAULTS = { minGroups: 3, minRows: 6, showAllUpTo: 8 } as const;

/**
 * A long day shows its first topics and keeps the rest one tap away: blocks are shown in order until at least
 * `minGroups` topic headings AND `minRows` rows are on screen. A day of up to `showAllUpTo` activities shows
 * everything. The fixed blocks after the last topic (mini simulados) are never hidden: they hold time reserved
 * apart from the topics. Order is never changed: head + hidden + tail === blocks.
 */
export function visibleSplit(
  blocks: DayBlock[],
  opts: { minGroups: number; minRows: number; showAllUpTo: number } = SPLIT_DEFAULTS,
): VisibleSplit {
  const total = blocks.reduce((n, b) => n + blockRows(b), 0);
  let lastTopic = -1;
  blocks.forEach((b, i) => { if (b.type === "topic") lastTopic = i; });
  const tail = blocks.slice(lastTopic + 1);
  const body = blocks.slice(0, lastTopic + 1);
  if (total <= opts.showAllUpTo) return { head: body, hidden: [], tail };
  let groups = 0;
  let rows = 0;
  let cut = 0;
  while (cut < body.length && (groups < opts.minGroups || rows < opts.minRows)) {
    const b = body[cut];
    if (b.type === "topic") groups++;
    rows += blockRows(b);
    cut++;
  }
  // Never hide a single block alone behind a button: one more row is shorter than the button.
  if (body.length - cut === 1) cut = body.length;
  return { head: body.slice(0, cut), hidden: body.slice(cut), tail };
}

/** What the "show the rest" button says it opens. */
export function hiddenSummary(hidden: DayBlock[]): { activities: number; topics: number; minutes: number } {
  return {
    activities: hidden.reduce((n, b) => n + blockRows(b), 0),
    topics: hidden.filter((b) => b.type === "topic").length,
    minutes: hidden.reduce((n, b) => n + blockMinutes(b), 0),
  };
}

/** "N atividades · M temas" for the day's summary. */
export function daySummaryCounts(items: PlanItem[]): { activities: number; topics: number } {
  return { activities: items.length, topics: new Set(items.filter((i) => i.topicId != null).map((i) => i.topicId)).size };
}
