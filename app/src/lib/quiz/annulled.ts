// Questões anuladas pelo Inep (Karina 2026-12-11, message 1a2671650ebba505). Pure: client and server.
//
// The "Anulada" mark of an official question is its registration (exam_questions.annulled), shared by every copy
// of the question. The alternative still marked "correct" in the record is the one used internally for the
// registration: it is never shown to the student as the official answer. Counting is NOT changed here (an answer
// keeps the result it is recorded with today); only the presentation.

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
