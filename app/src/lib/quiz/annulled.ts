// Questões anuladas pelo Inep (Karina 2026-12-11, message 1a2671650ebba505). Pure: client and server.
//
// The "Anulada" mark of an official question is its registration (exam_questions.annulled), shared by every copy
// of the question. The alternative still marked "correct" in the record is the one used internally for the
// registration: it is never shown to the student as the official answer.
//
// Counting (Karina 2026-12-11, message 1a26770f767ffb01, answer 2): an answer given to a question annulled at that
// moment is recorded with quiz_attempts.annulled = true and is_correct = NULL (the database decides it). It counts as
// activity ("questões estudadas"), never as a hit or a miss, and stays out of every percentage's denominator.
// Answers recorded before that rule keep the verdict they were recorded with (no recalculation).

/** Her text, word for word: shown once the student has answered an annulled question. */
export const ANNULLED_NO_KEY_TEXT = "Não há gabarito oficial vigente. Consulte o comentário.";

/** Row shape of a quiz_questions select that embeds `exam:exam_questions(annulled)`. */
type WithExam = { exam?: { annulled?: boolean | null } | { annulled?: boolean | null }[] | null };

/** The record's official registration: annulled (true), not annulled (false), or no registration at all (null). */
export function examAnnulled(row: WithExam): boolean | null {
  const exam = Array.isArray(row.exam) ? row.exam[0] : row.exam;
  if (exam == null) return null;
  return exam.annulled === true;
}

/** The rows with `annulled` set from their official registration, without the embedded `exam`. */
export function withAnnulled<T extends WithExam>(rows: T[]): (Omit<T, "exam"> & { annulled: boolean | null })[] {
  return rows.map(({ exam, ...rest }) => ({ ...rest, annulled: examAnnulled({ exam }) }));
}

const MARK = " · Anulada";
// The heading the official questions open with: <h3><strong>Questão 37 · Revalida 2024.2[ · Anulada]</strong></h3>.
const HEADING = /^(\s*<h3>\s*<strong>)(Questão[^<]*?)(<\/strong>\s*<\/h3>)/;

/**
 * The statement as the student sees it: the "Anulada" mark in the heading follows the registration, so every copy
 * and every page say the same thing. Added when the question is annulled and its heading lacks it; removed when the
 * registration says it is not annulled (an annulment reverted). A record with no official registration (null) and a
 * statement without that heading are returned as they are. Display only: the record is never written.
 */
export function annulledStatement(html: string, annulled: boolean | null | undefined): string {
  const m = HEADING.exec(html ?? "");
  if (!m) return html;
  const title = m[2];
  const marked = /·\s*Anulada\s*$/i.test(title.trim());
  if (annulled && !marked) return html.replace(HEADING, `$1${title.trimEnd()}${MARK}$3`);
  if (annulled === false && marked) return html.replace(HEADING, `$1${title.replace(/\s*·\s*Anulada\s*$/i, "")}$3`);
  return html;
}

// ── Counting ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** A recorded answer's verdict: true = hit, false = miss, null = answer to an annulled question (neither). */
export type AttemptVerdict = boolean | null;

/** Whether a recorded answer counts in the performance (hit or miss). Annulled answers do not. */
export function isScored(a: { is_correct: AttemptVerdict | undefined }): boolean {
  return a.is_correct === true || a.is_correct === false;
}

/** Studied vs valid: every answer is studied; only scored answers are valid for the performance. */
export function scoreCounts(rows: readonly { is_correct: AttemptVerdict | undefined }[]): {
  studied: number;
  valid: number;
  correct: number;
  wrong: number;
  annulled: number;
} {
  let correct = 0;
  let wrong = 0;
  for (const r of rows) {
    if (r.is_correct === true) correct++;
    else if (r.is_correct === false) wrong++;
  }
  return { studied: rows.length, valid: correct + wrong, correct, wrong, annulled: rows.length - correct - wrong };
}

/** correct / valid as a 0–1 ratio, or null when nothing is valid (never shown as 0% or 100%). */
export function ratioOfValid(correct: number, valid: number): number | null {
  return valid > 0 ? correct / valid : null;
}

/** A percentage the way her example writes it: 7/9 → "77,8%", 7/10 → "70%". Null when nothing is valid. */
export function formatPctBR(correct: number, valid: number): string | null {
  const r = ratioOfValid(correct, valid);
  if (r == null) return null;
  return `${(Math.round(r * 1000) / 10).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
}
