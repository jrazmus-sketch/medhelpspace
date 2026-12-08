// MedHelp 60D independente, Etapa 4: what the 60D-only student's home and 60D page say about THEIR schedule — progress,
// what is next, and whether their study time fits the planned load. PURE (no server imports) and built only on the
// schedule that already exists (lib/medhelp60/cronograma.ts): it adds no second planning system, it reads the same
// weeks, the same items and the same load estimates the schedule already shows (Karina 2026-12-08: "O próprio
// cronograma do MedHelp 60D assumirá a função de plano de estudo desses alunos").

import { d60Position, type D60Cronograma, type D60Item, type D60ItemKind } from "./cronograma";

/** The same rule the schedule's week block uses to say "a carga estimada desta semana é maior que o seu tempo semanal". */
export function weekExceeds(weekMinutes: number, weeklyMinutes: number): boolean {
  return weeklyMinutes > 0 && weekMinutes > weeklyMinutes + 0.5;
}

export type AvailabilityFit = {
  /** The student's study time per week (minutes per day × study days). */
  weeklyMinutes: number;
  /** No study day selected: nothing fits. */
  noStudyDay: boolean;
  /** Weeks (1..8) whose estimated load is larger than the weekly study time. */
  overWeeks: number[];
  /** The heaviest week, for the sentence "a semana N pede cerca de …". */
  heaviest: { week: number; minutes: number } | null;
  /** Average load of the weeks that have anything to do (minutes). */
  averageWeekMinutes: number;
  /** The weekly time covers every week. */
  fits: boolean;
};

/**
 * Weekly study time against the planned load of each of the eight weeks. Nothing is removed or moved when it does
 * not fit — the schedule never adapts to the student (Karina's rule, 2026-11-17); the page only says so.
 */
export function availabilityFit(c: D60Cronograma, weeklyMinutes: number): AvailabilityFit {
  const loaded = c.weeks.filter((w) => w.minutes > 0);
  const overWeeks = c.weeks.filter((w) => weekExceeds(w.minutes, weeklyMinutes)).map((w) => w.n);
  const heaviest = loaded.length
    ? loaded.reduce((a, b) => (b.minutes > a.minutes ? b : a))
    : null;
  const noStudyDay = weeklyMinutes <= 0;
  const averageWeekMinutes = loaded.length ? loaded.reduce((s, w) => s + w.minutes, 0) / loaded.length : 0;
  return {
    weeklyMinutes,
    noStudyDay,
    overWeeks: noStudyDay ? loaded.map((w) => w.n) : overWeeks,
    heaviest: heaviest ? { week: heaviest.n, minutes: heaviest.minutes } : null,
    averageWeekMinutes,
    fits: !noStudyDay && overWeeks.length === 0,
  };
}

export type ProgressSummary = {
  done: number;
  total: number;
  /** 0..100, whole percent. */
  pct: number;
  byKind: Record<D60ItemKind, { done: number; total: number }>;
  /** Items whose material is not delivered yet: counted in neither number. */
  pendingMaterials: number;
};

const KINDS: D60ItemKind[] = ["formula", "memore", "sim", "sim-correcao"];

/** Ticked activities of the schedule. A material that is not delivered yet counts in neither number. */
export function progressSummary(c: D60Cronograma, checked: Iterable<string>): ProgressSummary {
  const ticks = new Set(checked);
  const items = c.weeks.flatMap((w) => w.items);
  const byKind = Object.fromEntries(KINDS.map((k) => [k, { done: 0, total: 0 }])) as ProgressSummary["byKind"];
  let done = 0;
  let total = 0;
  let pendingMaterials = 0;
  for (const i of items) {
    if (i.pending) { pendingMaterials++; continue; }
    total++;
    byKind[i.kind].total++;
    if (ticks.has(i.key)) { done++; byKind[i.kind].done++; }
  }
  return { done, total, pct: total === 0 ? 0 : Math.round((done * 100) / total), byKind, pendingMaterials };
}

/**
 * The next activities to do: the first ones still unticked, in the order of the schedule, up to the current week
 * (before the period starts: week 1; in the days after week 8: all of it). Nothing past the exam.
 */
export function nextActivities(c: D60Cronograma, checked: Iterable<string>, todayKey: string, limit = 3): D60Item[] {
  const pos = d60Position(c, todayKey);
  if (pos.phase === "over") return [];
  const ticks = new Set(checked);
  const lastWeek = pos.phase === "week" ? pos.week ?? 1 : pos.phase === "last-days" ? c.weeks.length : 1;
  const out: D60Item[] = [];
  for (const w of c.weeks) {
    if (w.n > lastWeek) break;
    for (const i of w.items) {
      if (i.pending || ticks.has(i.key)) continue;
      out.push(i);
      if (out.length >= limit) return out;
    }
  }
  return out;
}
