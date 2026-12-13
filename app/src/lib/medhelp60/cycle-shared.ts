// The MedHelp 60D cycle — pure rules (Revalida Plus, etapa 3). Server loader: cycle.ts.

export type CycleMembership = {
  cohortId: number;
  cohortName: string;
  startsAt: string | null;
  endsAt: string | null;
  rolledOverAt: string | null;
  rolledOverFromCohortId: number | null;
};

export type D60Cycle = {
  /** The turma of the current cycle; 0 = the viewer has no turma (staff preview). */
  cohortId: number;
  cohortName: string;
  /** When this cycle began for the student (the passage), or null for a first cycle. */
  startedAt: string | null;
  /** The cycle before this one, when the student passed from another edition. */
  previous: { cohortId: number; cohortName: string; endedAt: string } | null;
};

/**
 * The membership that defines the cycle: the one whose access is open now, else the last one —
 * the same choice every other 60D screen makes (get60dAccess, the schedule loader).
 */
export function pickCycle(rows: CycleMembership[], nowIso: string): D60Cycle {
  const own =
    rows.find((r) => r.startsAt != null && r.endsAt != null && r.startsAt <= nowIso && r.endsAt >= nowIso) ??
    rows[rows.length - 1];
  if (!own) return { cohortId: 0, cohortName: "", startedAt: null, previous: null };
  const passed = own.rolledOverAt != null && own.rolledOverFromCohortId != null;
  return {
    cohortId: own.cohortId,
    cohortName: own.cohortName,
    startedAt: passed ? own.rolledOverAt : null,
    previous: passed
      ? { cohortId: own.rolledOverFromCohortId as number, cohortName: "", endedAt: own.rolledOverAt as string }
      : null,
  };
}

/** Does an answer given at `createdAt` belong to the current cycle? (Everything, in a first cycle.) */
export function inCurrentCycle(cycle: Pick<D60Cycle, "startedAt">, createdAt: string): boolean {
  return cycle.startedAt == null || Date.parse(createdAt) >= Date.parse(cycle.startedAt);
}

export type AttemptRow = { page_id: number; question_id: number; is_correct: boolean | null; created_at: string };

/**
 * Per page: how many distinct questions were answered and how many of them right (the LATEST
 * answer of each question counts), looking only at answers inside [from, to). Either bound may
 * be null (open). Used for the current cycle's cards and for the previous cycle's history.
 */
export function summarizeAttempts(
  attempts: AttemptRow[],
  from: string | null,
  to: string | null,
): Map<number, { answered: number; correct: number }> {
  const lo = from == null ? -Infinity : Date.parse(from);
  const hi = to == null ? Infinity : Date.parse(to);
  const latest = new Map<number, Map<number, { at: number; ok: boolean | null }>>();
  for (const a of attempts) {
    const at = Date.parse(a.created_at);
    if (Number.isNaN(at) || at < lo || at >= hi) continue;
    let page = latest.get(a.page_id);
    if (!page) latest.set(a.page_id, (page = new Map()));
    const seen = page.get(a.question_id);
    if (!seen || at >= seen.at) page.set(a.question_id, { at, ok: a.is_correct });
  }
  const out = new Map<number, { answered: number; correct: number }>();
  for (const [pageId, qs] of latest) {
    let correct = 0;
    for (const q of qs.values()) if (q.ok === true) correct++;
    out.set(pageId, { answered: qs.size, correct });
  }
  return out;
}

/** What the student did in a finished MedHelp 60D cycle — read from what was kept, never recalculated away. */
export type D60CycleHistory = {
  cohortName: string;
  /** Checklist items ticked in that cycle, by kind. */
  checklist: { formula: number; memore: number; simulados: number; correcoes: number; total: number };
  /**
   * The items that edition HAD, by kind — consolidated when the cycle closed and never recalculated
   * (Karina 2026-11-28: "X de Y itens"). Null for a cycle closed before the record existed.
   */
  checklistTotals: { formula: number; memore: number; simulados: number; correcoes: number; total: number } | null;
  /** Simulados 100Q answered in that cycle. */
  simulados: { title: string; answered: number; correct: number; annulled?: number; total: number }[];
};

export function checklistCounts(keys: string[]): D60CycleHistory["checklist"] {
  const n = (prefix: string) => keys.filter((k) => k.startsWith(prefix + ":")).length;
  const c = { formula: n("formula"), memore: n("memore"), simulados: n("sim"), correcoes: n("sim-correcao") };
  return { ...c, total: c.formula + c.memore + c.simulados + c.correcoes };
}

/** A row of medhelp60_cycle_totals: the checklist of a cycle as consolidated at its close. */
export type RecordedChecklist = {
  formula_ticked: number; formula_total: number;
  memore_ticked: number; memore_total: number;
  simulados_ticked: number; simulados_total: number;
  correcoes_ticked: number; correcoes_total: number;
};

/** "X de Y" of a finished cycle, exactly as recorded at its close — nothing here reads today's materials. */
export function recordedChecklist(r: RecordedChecklist): Pick<D60CycleHistory, "checklist" | "checklistTotals"> {
  const n = (v: number) => Math.max(0, Number(v) || 0);
  const ticked = { formula: n(r.formula_ticked), memore: n(r.memore_ticked), simulados: n(r.simulados_ticked), correcoes: n(r.correcoes_ticked) };
  const total = { formula: n(r.formula_total), memore: n(r.memore_total), simulados: n(r.simulados_total), correcoes: n(r.correcoes_total) };
  const sum = (o: typeof ticked) => o.formula + o.memore + o.simulados + o.correcoes;
  return { checklist: { ...ticked, total: sum(ticked) }, checklistTotals: { ...total, total: sum(total) } };
}

/** A row of medhelp60_simulado_results: the result written down when the student answered. */
export type RecordedSimulado = {
  simulado_number: number | null;
  title: string;
  total_questions: number;
  answered: number;
  correct: number;
  /** Answered questions whose latest answer was an annulled answer (Karina 2026-12-11); absent before that rule. */
  annulled?: number | null;
  first_answer_at: string;
  /** Set when the simulado was wholly replaced afterwards: this is the result of the version before. */
  frozen_at: string | null;
};

/** Words added to the title of a result whose simulado was replaced by a new version later. */
export const VERSAO_ANTERIOR = "versão anterior";

/**
 * The Simulados 100Q of a finished cycle, as recorded — in the simulado's order, an older version
 * before the newer one. Numbers are the recorded ones; nothing here reads today's questions.
 */
export function recordedSimulados(rows: RecordedSimulado[]): D60CycleHistory["simulados"] {
  return [...rows]
    .sort(
      (a, b) =>
        (a.simulado_number ?? Infinity) - (b.simulado_number ?? Infinity) ||
        Date.parse(a.first_answer_at) - Date.parse(b.first_answer_at),
    )
    .map((r) => ({
      title: r.frozen_at ? `${r.title} (${VERSAO_ANTERIOR})` : r.title,
      answered: r.answered,
      correct: r.correct,
      ...(r.annulled ? { annulled: r.annulled } : {}),
      total: r.total_questions,
    }));
}
